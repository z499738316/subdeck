import * as audit from './audit.js';
import { authenticateMcpRequest, touchMcpToken } from '../../../mcp-tokens.js';
import { db } from '../../../db.js';
import * as mcpServer from '../../../mcp-server.js';
import * as mcp from '../../../mcp.js';
import { callUpstreamTool, UpstreamError } from '../../../mcp-upstream.js';
import { createAiToolContext, executeAiTool } from '../../ai-tools/service.js';
import { clientIp, parseMcpPath, resolveMcpEndpoint } from './paths.js';
import * as rate from './rate-limit.js';
import {
  rpcTools,
  MCP_BODY_LIMIT,
  rpcError,
  rpcResult,
  rpcInternalError,
  sendRpc,
  sendRpcError,
} from './rpc.js';
import { registerMcpStream, unregisterMcpStream } from './streams.js';
import { createToolsCall } from './tools-call.js';
import { createToolsList } from './tools-list.js';
import { createMessages } from './messages.js';

const external = {
  db,
  mcpServer,
  mcp,
  tokens: { touchMcpToken },
  callUpstreamTool,
  UpstreamError,
  createAiToolContext,
  executeAiTool,
};
const rpc = {
  ...rpcTools,
  MCP_BODY_LIMIT,
  rpcError,
  rpcResult,
  rpcInternalError,
  sendRpc,
  sendRpcError,
};
const list = createToolsList(external);
const calls = createToolsCall({ audit, rate, rpc, list }, external);
const handleRpcMessage = createMessages({ rpc, list, calls });

function readRequestBody(req) {
  return (async () => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MCP_BODY_LIMIT) {
        const err = new Error('payload_too_large');
        err.code = 'payload_too_large';
        throw err;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  })();
}

function denyEndpoint(res, endpoint, authReason = '') {
  const builtin = endpoint?.builtin;
  const reason = authReason || (builtin ? 'server_disabled' : 'endpoint_disabled');
  sendRpcError(res, 403, -32003, builtin ? 'Server disabled' : 'Endpoint disabled', reason);
}

function handleMcpSse(res, parsed, endpoint, token) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: endpoint\ndata: ${parsed.path}\n\n`);
  registerMcpStream(token.id, res, { endpointType: endpoint.type, endpointId: endpoint.id });
  const heartbeat = setInterval(() => {
    try {
      res.write(': keep-alive\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  res.on('close', () => {
    clearInterval(heartbeat);
    unregisterMcpStream(token.id, res);
  });
}

function authorizeMcpEndpoint(req, res, endpoint) {
  const ip = clientIp(req);
  const auth = authenticateMcpRequest(req);
  if (!auth.ok) {
    audit.auditDenied(
      { endpoint, token: null, ip, userAgent: req.headers['user-agent'] || '' },
      { reason: auth.reason, method: req.method },
    );
    sendRpcError(
      res,
      401,
      -32001,
      'Unauthorized',
      'unauthorized',
      {},
      { 'WWW-Authenticate': 'Bearer' },
    );
    return null;
  }
  const token = auth.token;
  if (String(token.endpoint_type) !== endpoint.type || Number(token.endpoint_id) !== endpoint.id) {
    audit.auditDenied(
      { endpoint, token, ip, userAgent: req.headers['user-agent'] || '' },
      { reason: 'token_endpoint_mismatch', method: req.method },
    );
    sendRpcError(res, 403, -32003, 'Token endpoint mismatch', 'token_endpoint_mismatch');
    return null;
  }
  if (!endpoint.enabled) {
    denyEndpoint(res, endpoint);
    return null;
  }
  return {
    endpoint,
    token,
    ip,
    userAgent: req.headers['user-agent'] || '',
    timeoutSeconds: endpoint.row?.transport ? calls.decodeTimeout(endpoint.row) : 60,
  };
}

async function handleMcpPost(req, res, ctx) {
  const contentType = String(req.headers['content-type'] || '');
  if (!/^application\/json\b/i.test(contentType)) {
    sendRpcError(res, 415, -32700, 'Unsupported Media Type', 'unsupported_media_type');
    return;
  }
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MCP_BODY_LIMIT) {
    sendRpcError(res, 413, -32600, 'Payload Too Large', 'payload_too_large');
    return;
  }
  let raw;
  try {
    raw = await readRequestBody(req);
  } catch (err) {
    if (err?.code === 'payload_too_large') {
      sendRpcError(res, 413, -32600, 'Payload Too Large', 'payload_too_large');
      return;
    }
    throw err;
  }
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    sendRpcError(res, 200, -32700, 'Parse error', 'parse_error');
    return;
  }
  if (Array.isArray(message)) {
    sendRpcError(res, 400, -32600, 'Invalid Request', 'invalid_request');
    return;
  }
  const handled = await handleRpcMessage(message, ctx).catch((err) =>
    rpcInternalError(err, message?.method),
  );
  if (handled.notification) {
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  if (handled.error) {
    const headers = {};
    if (handled.retryAfter) headers['Retry-After'] = String(handled.retryAfter);
    sendRpc(res, handled.status || 200, handled.error, headers);
    return;
  }
  sendRpc(res, 200, handled.result);
}

export async function handleMcpEndpoint(req, res, pathname) {
  const parsed = parseMcpPath(pathname);
  if (!parsed) {
    sendRpcError(res, 404, -32004, 'Endpoint not found', 'endpoint_not_found');
    return;
  }
  const { endpoint, error } = resolveMcpEndpoint(parsed);
  if (!endpoint || error) {
    sendRpcError(res, 404, -32004, 'Endpoint not found', 'endpoint_not_found');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.writeHead(405, {
      Allow: 'GET, POST',
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(rpcError(-32600, 'Method Not Allowed', 'method_not_allowed')));
    return;
  }
  const ctx = authorizeMcpEndpoint(req, res, endpoint);
  if (!ctx) return;
  if (req.method === 'GET') {
    handleMcpSse(res, parsed, endpoint, ctx.token);
    return;
  }
  await handleMcpPost(req, res, ctx);
}

export { parseMcpPath, resolveMcpEndpoint } from './paths.js';
export {
  MCP_ENDPOINT_RATE_PER_MINUTE,
  MCP_IP_RATE_PER_MINUTE,
  MCP_NETWORK_TOOL_RATE_PER_MINUTE,
  MCP_TOOL_RATE_PER_MINUTE,
  resetMcpRateLimits,
} from './rate-limit.js';
export { MCP_BODY_LIMIT, rpcInternalError } from './rpc.js';
export {
  broadcastAllToolsChanged,
  broadcastToolsChanged,
  closeAllMcpStreams,
  closeMcpStreamsForEndpoint,
  closeMcpStreamsForToken,
  registerMcpStream,
  unregisterMcpStream,
} from './streams.js';
