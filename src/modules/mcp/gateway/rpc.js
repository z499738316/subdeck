import { MCP_TOOLS_PAGE_SIZE } from '../../mcp-server/core/constants.js';
import { errText, moduleLogger } from '../../../infra/logger.js';

export const MCP_BODY_LIMIT = 1024 * 1024;
const MCP_TOOL_RESULT_DEFAULT_CHARS = 20000;
const MCP_TOOL_RESULT_FETCH_CHARS = 64000;

export function rpcError(code, message, errorCode, extra = {}) {
  return {
    jsonrpc: '2.0',
    error: { code, message, data: { error_code: errorCode, ...extra } },
  };
}

const LOG_MODULE = 'mcp-gateway';
const gatewayLogger = moduleLogger(LOG_MODULE);
export function rpcInternalError(err, method = '', logger = gatewayLogger) {
  moduleLogger(LOG_MODULE, logger).error('处理请求失败', {
    method: String(method ?? '').slice(0, 64),
    error: errText(err),
  });
  return { error: rpcError(-32603, 'Internal error', 'internal_error') };
}

export function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

export function sendRpc(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export function sendRpcError(
  res,
  status,
  code,
  message,
  errorCode,
  { extra = {}, headers = {} } = {},
) {
  sendRpc(res, status, rpcError(code, message, errorCode, extra), headers);
}

export function pageTools(tools, cursor) {
  let offset = 0;
  if (cursor !== undefined && cursor !== null && cursor !== '') {
    try {
      offset = Number(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    } catch {
      offset = -1;
    }
    if (!Number.isInteger(offset) || offset < 0) {
      return { error: rpcError(-32602, 'Invalid cursor', 'invalid_cursor') };
    }
  }
  if (offset > tools.length) {
    return { error: rpcError(-32602, 'Invalid cursor', 'invalid_cursor') };
  }
  const page = tools.slice(offset, offset + MCP_TOOLS_PAGE_SIZE);
  const next =
    offset + MCP_TOOLS_PAGE_SIZE < tools.length
      ? Buffer.from(String(offset + MCP_TOOLS_PAGE_SIZE)).toString('base64url')
      : '';
  return { page, nextCursor: next };
}

export function parseToolScope(row) {
  try {
    const parsed = JSON.parse(row.tool_scope || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function toolScopeAllows(scope, name) {
  return !scope.length || scope.includes(name);
}

function requiredArgumentsError(args, required) {
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') return `缺少参数 ${key}`;
  }
  return '';
}

function unknownArgumentsError(args, properties) {
  for (const key of Object.keys(args)) {
    if (!(key in properties)) return `未知参数 ${key}`;
  }
  return '';
}

function argumentValueError(tool, key, value, definition) {
  if (definition.type === 'string' && typeof value !== 'string') return `参数 ${key} 必须是字符串`;
  if (definition.type === 'integer' && !Number.isInteger(value)) return `参数 ${key} 必须是整数`;
  if (definition.type === 'object' && (typeof value !== 'object' || Array.isArray(value))) {
    return `参数 ${key} 必须是对象`;
  }
  if (definition.type === 'array' && !Array.isArray(value)) return `参数 ${key} 必须是数组`;
  // RG-20：validate_resource 的未知 kind 交给工具返回 unsupported_kind。
  const skipEnum = tool.name === 'validate_resource' && key === 'kind';
  if (definition.enum && !skipEnum && !definition.enum.includes(value)) {
    return `参数 ${key} 不在允许范围`;
  }
  if (definition.type === 'integer') {
    if (definition.minimum !== undefined && value < definition.minimum) {
      return `参数 ${key} 小于最小值`;
    }
    if (definition.maximum !== undefined && value > definition.maximum) {
      return `参数 ${key} 大于最大值`;
    }
  }
  return '';
}

function validateToolArguments(tool, args) {
  const schema = tool.inputSchema || {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments 必须是对象';
  const properties = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const requiredError = requiredArgumentsError(args, required);
  if (requiredError) return requiredError;
  const unknownError = unknownArgumentsError(args, properties);
  if (unknownError) return unknownError;
  for (const [key, definition] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    const valueError = argumentValueError(tool, key, value, definition);
    if (valueError) return valueError;
  }
  return '';
}

function truncateToolResult(tool, result) {
  const limit =
    tool.name === 'fetch_raw' || tool.name === 'fetch_url'
      ? MCP_TOOL_RESULT_FETCH_CHARS
      : MCP_TOOL_RESULT_DEFAULT_CHARS;
  if (result && typeof result.content === 'string' && result.content.length > limit) {
    return { ...result, content: result.content.slice(0, limit), truncated: true };
  }
  const serialized = JSON.stringify(result);
  if (serialized.length <= limit) return result;
  return {
    ok: result?.ok !== false,
    truncated: true,
    data: serialized.slice(0, limit),
    notice: `结果超过 ${limit} 字符，已截断；请缩小请求范围后重试。`,
  };
}

export const rpcTools = {
  rpcError,
  pageTools,
  parseToolScope,
  toolScopeAllows,
  validateToolArguments,
  truncateToolResult,
};
