/**
 * MCP 网关：资源直连 `/mcp/s/<slug>`、聚合 `/mcp/g/<slug>` 与 `/mcp` 别名。
 *
 * 客户端协议固定 Streamable HTTP + JSON-RPC 2.0（无状态），上游传输由
 * mcp-upstream.js 处理。鉴权顺序：端点存在性 → Token → 端点绑定 → 启停。
 */
import { db } from './db.js';
import { recordAuditLog } from './logs.js';
import { resolveClientIp } from './client-ip.js';
import {
  BUILTIN_SERVER_ID,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_VERSION,
  MCP_TOOL_CALL_MAX_TIMEOUT_MS,
  MCP_TOOL_CALL_TIMEOUT_MS,
  MCP_TOOLS_PAGE_SIZE,
  builtinToolDescriptor,
  getBuiltinToolState,
  getEffectiveTools,
  getMcpBuiltinEnabled,
} from './mcp-server.js';
import {
  authenticateMcpRequest,
  touchMcpToken,
} from './mcp-tokens.js';
import {
  decodeMcpConfig,
  ensureAggregationServerTools,
  ensureResourceTools,
  getAggregationBySlug,
  getAggregationServerBySlug,
  getMcpResourceBySlug,
  getToolCache,
  isToolCacheStale,
  upstreamRow,
} from './mcp.js';
import { callUpstreamTool, UpstreamError } from './mcp-upstream.js';
import { executeAiTool, createAiToolContext } from './modules/ai-tools/service.js';

export const MCP_BODY_LIMIT = 1024 * 1024;
export const MCP_IP_RATE_PER_MINUTE = 120;
export const MCP_ENDPOINT_RATE_PER_MINUTE = 300;
export const MCP_TOOL_RATE_PER_MINUTE = 60;
export const MCP_NETWORK_TOOL_RATE_PER_MINUTE = 30;
const MCP_TOOL_RESULT_DEFAULT_CHARS = 20000;
const MCP_TOOL_RESULT_FETCH_CHARS = 64000;

function nowIso() {
  return new Date().toISOString();
}

function clientIp(req) {
  return resolveClientIp(req);
}

/* ------------------------------- 路径解析 ------------------------------- */

export function parseMcpPath(pathname) {
  const path = String(pathname || '');
  if (path === '/mcp') return { type: 'resource', slug: 'subdeck', path, alias: true };
  const resource = /^\/mcp\/s\/([^/]+)$/.exec(path);
  if (resource) return { type: 'resource', slug: resource[1], path, alias: false };
  const aggregation = /^\/mcp\/g\/([^/]+)$/.exec(path);
  if (aggregation) return { type: 'aggregation', slug: aggregation[1], path, alias: false };
  return null;
}

/**
 * 解析端点；返回 { endpoint, error }。
 * endpoint: { type, id, slug, name, path, builtin, row, enabled }
 */
export function resolveMcpEndpoint(parsed) {
  if (!parsed) return { endpoint: null, error: 'endpoint_not_found' };
  if (parsed.type === 'resource' && parsed.slug === 'subdeck') {
    return {
      endpoint: {
        type: 'resource',
        id: BUILTIN_SERVER_ID,
        slug: 'subdeck',
        name: 'subdeck',
        path: parsed.path,
        builtin: true,
        enabled: getMcpBuiltinEnabled(),
        directEnabled: true,
      },
    };
  }
  if (parsed.type === 'resource') {
    const row = getMcpResourceBySlug(parsed.slug);
    if (!row) return { endpoint: null, error: 'endpoint_not_found' };
    return {
      endpoint: {
        type: 'resource',
        id: Number(row.id),
        slug: row.slug,
        name: row.name,
        path: parsed.path,
        builtin: false,
        enabled: Boolean(row.enabled) && Boolean(row.direct_enabled),
        directEnabled: Boolean(row.direct_enabled),
        row,
      },
    };
  }
  const row = getAggregationBySlug(parsed.slug);
  if (!row) return { endpoint: null, error: 'endpoint_not_found' };
  return {
    endpoint: {
      type: 'aggregation',
      id: Number(row.id),
      slug: row.slug,
      name: row.name,
      path: parsed.path,
      builtin: false,
      enabled: Boolean(row.enabled),
      directEnabled: true,
      row,
    },
  };
}

/* ------------------------------- 限流 ------------------------------- */

const rateBuckets = new Map();

function consumeBucket(key, limit, windowMs = 60000) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfter: 0 };
}

function consumeRateLimit({ ip, endpoint, token, toolName, network }) {
  const checks = [
    { key: `ip:${ip || 'unknown'}`, limit: MCP_IP_RATE_PER_MINUTE, scope: 'ip' },
    {
      key: `endpoint:${endpoint.type}:${endpoint.id}`,
      limit: MCP_ENDPOINT_RATE_PER_MINUTE,
      scope: 'endpoint',
    },
    {
      key: `token:${token.id}`,
      limit: Math.min(600, Math.max(1, Number(token.rate_limit) || 60)),
      scope: 'token',
    },
    {
      key: `tool:${endpoint.type}:${endpoint.id}:${toolName}`,
      limit: network ? MCP_NETWORK_TOOL_RATE_PER_MINUTE : MCP_TOOL_RATE_PER_MINUTE,
      scope: 'tool',
    },
  ];
  for (const check of checks) {
    const result = consumeBucket(check.key, check.limit);
    if (!result.ok) {
      return { ok: false, scope: check.scope, retryAfter: result.retryAfter };
    }
  }
  return { ok: true };
}

/** 测试用：清空限流桶。 */
export function resetMcpRateLimits() {
  rateBuckets.clear();
}

/* ------------------------------- SSE ------------------------------- */

const streamsByToken = new Map();
const allStreams = new Set();

function endpointKey(type, id) {
  return `${type}:${id}`;
}

export function registerMcpStream(tokenId, res, { endpointType, endpointId }) {
  if (!streamsByToken.has(tokenId)) streamsByToken.set(tokenId, new Set());
  const entry = { res, endpointKey: endpointKey(endpointType, endpointId) };
  streamsByToken.get(tokenId).add(entry);
  allStreams.add(entry);
  res.on('close', () => {
    streamsByToken.get(tokenId)?.delete(entry);
    allStreams.delete(entry);
  });
  return entry;
}

export function unregisterMcpStream(tokenId, res) {
  for (const entry of [...(streamsByToken.get(tokenId) || [])]) {
    if (entry.res === res) {
      streamsByToken.get(tokenId).delete(entry);
      allStreams.delete(entry);
    }
  }
}

function writeSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* 连接已断开 */
  }
}

function notifyStreams(predicate, payload) {
  let sent = 0;
  for (const entry of [...allStreams]) {
    if (!predicate(entry)) continue;
    writeSse(entry.res, 'message', payload);
    sent += 1;
  }
  return sent;
}

/** 只通知指定端点已连接的客户端。 */
export function broadcastToolsChanged(endpointType, endpointId) {
  const key = endpointKey(endpointType, endpointId);
  return notifyStreams(
    (entry) => entry.endpointKey === key,
    { jsonrpc: '2.0', method: 'notifications/tools/list_changed' }
  );
}

export function broadcastAllToolsChanged() {
  return notifyStreams(
    () => true,
    { jsonrpc: '2.0', method: 'notifications/tools/list_changed' }
  );
}

export function closeMcpStreamsForToken(tokenId, reason = 'token_revoked') {
  const set = streamsByToken.get(tokenId);
  if (!set) return 0;
  const count = set.size;
  for (const entry of [...set]) {
    writeSse(entry.res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
    allStreams.delete(entry);
  }
  set.clear();
  return count;
}

export function closeMcpStreamsForEndpoint(endpointType, endpointId, reason = 'endpoint_disabled') {
  const key = endpointKey(endpointType, endpointId);
  let closed = 0;
  for (const entry of [...allStreams]) {
    if (entry.endpointKey !== key) continue;
    writeSse(entry.res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
    allStreams.delete(entry);
    for (const set of streamsByToken.values()) set.delete(entry);
    closed += 1;
  }
  return closed;
}

export function closeAllMcpStreams() {
  for (const entry of [...allStreams]) {
    writeSse(entry.res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason: 'server_disabled' },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
  }
  allStreams.clear();
  streamsByToken.clear();
}

/* ----------------------------- JSON-RPC ----------------------------- */

function rpcError(code, message, errorCode, extra = {}) {
  return {
    jsonrpc: '2.0',
    error: { code, message, data: { error_code: errorCode, ...extra } },
  };
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function sendRpc(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendRpcError(res, status, code, message, errorCode, extra = {}, headers = {}) {
  sendRpc(res, status, rpcError(code, message, errorCode, extra), headers);
}

function pageTools(tools, cursor) {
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
  const next = offset + MCP_TOOLS_PAGE_SIZE < tools.length
    ? Buffer.from(String(offset + MCP_TOOLS_PAGE_SIZE)).toString('base64url')
    : '';
  return { page, nextCursor: next };
}

function parseToolScope(row) {
  try {
    const parsed = JSON.parse(row.tool_scope || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toolScopeAllows(scope, name) {
  return !scope.length || scope.includes(name);
}

function validateToolArguments(tool, args) {
  const schema = tool.inputSchema || {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments 必须是对象';
  const properties = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') return `缺少参数 ${key}`;
  }
  for (const key of Object.keys(args)) {
    if (!(key in properties)) return `未知参数 ${key}`;
  }
  for (const [key, definition] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    if (definition.type === 'string' && typeof value !== 'string') return `参数 ${key} 必须是字符串`;
    if (definition.type === 'integer' && !Number.isInteger(value)) return `参数 ${key} 必须是整数`;
    if (definition.type === 'object' && (typeof value !== 'object' || Array.isArray(value))) {
      return `参数 ${key} 必须是对象`;
    }
    if (definition.type === 'array' && !Array.isArray(value)) return `参数 ${key} 必须是数组`;
    // RG-20：validate_resource 的未知 kind 交给工具返回 unsupported_kind，
    // 不在参数校验阶段退化成 invalid_arguments。
    const skipEnum = tool.name === 'validate_resource' && key === 'kind';
    if (definition.enum && !skipEnum && !definition.enum.includes(value)) {
      return `参数 ${key} 不在允许范围`;
    }
    if (definition.type === 'integer') {
      if (definition.minimum !== undefined && value < definition.minimum) return `参数 ${key} 小于最小值`;
      if (definition.maximum !== undefined && value > definition.maximum) return `参数 ${key} 大于最大值`;
    }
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

function redactAuditText(value) {
  return String(value ?? '')
    .replace(/([?&](?:token|key|secret|password|access_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(
      /((?:api[_-]?key|authorization|cookie|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi,
      '$1[REDACTED]'
    )
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]');
}

function describeArgsForAudit(args) {
  const value = args && typeof args === 'object' ? args : {};
  const summary = {};
  for (const key of ['url', 'query', 'resource_id', 'slug', 'kind', 'type', 'keyword']) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') {
      summary[key] = redactAuditText(value[key]).slice(0, 200);
    }
  }
  return { keys: Object.keys(value).slice(0, 12), summary };
}

function auditDetail(ctx, extra = {}) {
  return {
    endpointType: ctx.endpoint.type,
    endpointId: ctx.endpoint.id,
    endpointSlug: ctx.endpoint.slug,
    token: ctx.token.name,
    tokenId: ctx.token.id,
    ...extra,
  };
}

function auditCall(ctx, detail) {
  recordAuditLog({
    action: 'mcp.call',
    targetType: 'mcp',
    targetId: ctx.endpoint.id,
    targetName: ctx.endpoint.slug,
    detail: auditDetail(ctx, detail),
    username: `mcp:${ctx.token.name}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
  });
}

function auditDenied(ctx, detail) {
  recordAuditLog({
    action: 'mcp.denied',
    targetType: 'mcp',
    targetId: ctx.endpoint?.id ?? 0,
    targetName: ctx.endpoint?.slug || 'unknown',
    detail: {
      token: ctx.token?.name || '',
      tokenId: ctx.token?.id || 0,
      endpointType: ctx.endpoint?.type || '',
      endpointId: ctx.endpoint?.id ?? 0,
      endpointSlug: ctx.endpoint?.slug || '',
      ...detail,
    },
    username: `mcp:${ctx.token?.name || 'unknown'}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
  });
}

function auditRateLimited(ctx, detail) {
  recordAuditLog({
    action: 'mcp.rate_limited',
    targetType: 'mcp',
    targetId: ctx.endpoint.id,
    targetName: ctx.endpoint.slug,
    detail: auditDetail(ctx, detail),
    username: `mcp:${ctx.token.name}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
  });
}

function initializeResult(endpoint) {
  const name =
    endpoint.builtin
      ? 'subdeck'
      : endpoint.type === 'aggregation'
        ? `subdeck-g-${endpoint.slug}`
        : `subdeck-s-${endpoint.slug}`;
  return {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name, version: MCP_SERVER_VERSION },
  };
}

/* ---------------------------- 工具列表 ---------------------------- */

function resourceToolPrefs(serverId) {
  const map = new Map();
  for (const row of db
    .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
    .all(Number(serverId))) {
    map.set(row.tool_name, Boolean(row.enabled));
  }
  return map;
}

function upstreamToolDescriptor(tool) {
  return {
    name: tool.name,
    title: tool.title || tool.name,
    description: tool.description || '',
    inputSchema:
      tool.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {} },
    annotations:
      tool.annotations && typeof tool.annotations === 'object' ? tool.annotations : {},
  };
}

async function listBuiltinTools(ctx) {
  const scope = parseToolScope(ctx.token);
  const tools = getEffectiveTools({
    profile: ctx.token.profile,
    toolScope: scope,
  }).map(builtinToolDescriptor);
  return paginate(tools, ctx.params?.cursor);
}

async function listResourceTools(ctx) {
  const row = ctx.endpoint.row;
  const cache = await ensureResourceTools(ctx.endpoint.id, {
    force: Boolean(ctx.forceRefresh),
  });
  const prefs = resourceToolPrefs(ctx.endpoint.id);
  const scope = parseToolScope(ctx.token);
  const tools = [];
  for (const tool of cache?.tools || []) {
    if (!(prefs.get(tool.name) === true)) continue;
    if (!toolScopeAllows(scope, tool.name)) continue;
    tools.push(upstreamToolDescriptor(tool));
  }
  void row;
  return paginate(tools, ctx.params?.cursor);
}

async function listAggregationTools(ctx) {
  const aggregationId = ctx.endpoint.id;
  const members = db
    .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND enabled = 1 ORDER BY slug ASC')
    .all(aggregationId);
  const prefRows = db
    .prepare('SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?')
    .all(aggregationId);
  const prefs = new Map(
    prefRows.map((row) => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)])
  );
  const scope = parseToolScope(ctx.token);
  const tools = [];
  await Promise.all(
    members.map(async (member) => {
      const cache = await ensureAggregationServerTools(aggregationId, member.id, {
        force: Boolean(ctx.forceRefresh),
      });
      for (const tool of cache?.tools || []) {
        const key = `${member.id}:${tool.name}`;
        if (!(prefs.get(key) === true)) continue;
        const name = `${member.slug}__${tool.name}`;
        if (!toolScopeAllows(scope, name)) continue;
        const descriptor = upstreamToolDescriptor(tool);
        descriptor.name = name;
        descriptor.title = `${member.slug}__${descriptor.title}`;
        tools.push(descriptor);
      }
    })
  );
  tools.sort((left, right) => left.name.localeCompare(right.name));
  return paginate(tools, ctx.params?.cursor);
}

function paginate(tools, cursor) {
  const result = pageTools(tools, cursor);
  if (result.error) return { error: result.error };
  return {
    result: result.nextCursor
      ? { tools: result.page, nextCursor: result.nextCursor }
      : { tools: result.page },
  };
}

/* ---------------------------- 工具调用 ---------------------------- */

async function executeBuiltinCall(ctx, name, args) {
  const state = getBuiltinToolState(name, {
    profile: ctx.token.profile,
    toolScope: parseToolScope(ctx.token),
  });
  if (!state) {
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const { tool, reason } = state;
  if (reason) {
    auditDenied(ctx, {
      tool: name,
      upstreamTool: name,
      reason,
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason }),
    };
  }
  const validation = validateToolArguments(tool, args);
  if (validation) {
    auditDenied(ctx, {
      tool: name,
      upstreamTool: name,
      reason: 'invalid_arguments',
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32602, 'Invalid arguments', 'invalid_arguments', { error: validation }),
    };
  }
  const rate = consumeRateLimit({
    ip: ctx.ip,
    endpoint: ctx.endpoint,
    token: ctx.token,
    toolName: name,
    network: tool.risk === 'network',
  });
  if (!rate.ok) {
    auditRateLimited(ctx, { tool: name, upstreamTool: name, scope: rate.scope, retryAfter: rate.retryAfter });
    return {
      error: rpcError(-32000, 'Rate limited', 'rate_limited', { retry_after: rate.retryAfter }),
      status: 429,
      retryAfter: rate.retryAfter,
    };
  }
  const started = Date.now();
  let result;
  try {
    result = await withTimeout(
      executeAiTool(name, args, createAiToolContext()),
      resolveCallTimeout(args)
    );
  } catch (err) {
    result = { ok: false, error_code: 'upstream_error', error: err?.message || '工具执行失败' };
  }
  const truncated = truncateToolResult(tool, result);
  touchMcpToken(ctx.token.id);
  auditCall(ctx, {
    mcp: 'subdeck',
    memberSlug: '',
    tool: name,
    upstreamTool: name,
    transport: 'builtin',
    status: truncated.ok === false ? 'error' : 'ok',
    errorCode: truncated.error_code || '',
    durationMs: Date.now() - started,
    truncated: Boolean(truncated.truncated),
    ...describeArgsForAudit(args),
  });
  return {
    result: {
      content: [{ type: 'text', text: JSON.stringify(truncated) }],
      structuredContent: truncated,
      isError: truncated.ok === false,
    },
  };
}

function resolveCallTimeout(args) {
  const requested = Number(args?.timeout_ms);
  if (!Number.isFinite(requested) || requested <= 0) return MCP_TOOL_CALL_TIMEOUT_MS;
  return Math.min(MCP_TOOL_CALL_MAX_TIMEOUT_MS, Math.max(1000, Math.round(requested)));
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          ok: false,
          error_code: 'timeout',
          error: `工具执行超过 ${Math.round(timeoutMs / 1000)}s，已中止本次调用`,
        }),
      timeoutMs
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function callUpstreamAndAudit(ctx, {
  row,
  member,
  tool,
  finalName,
  args,
  transport,
}) {
  const scope = parseToolScope(ctx.token);
  if (!toolScopeAllows(scope, finalName)) {
    auditDenied(ctx, {
      tool: finalName,
      upstreamTool: tool.originalName,
      memberSlug: member?.slug || ctx.endpoint.slug,
      reason: 'token_scope',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason: 'token_scope' }) };
  }
  const rate = consumeRateLimit({
    ip: ctx.ip,
    endpoint: ctx.endpoint,
    token: ctx.token,
    toolName: finalName,
    network: false,
  });
  if (!rate.ok) {
    auditRateLimited(ctx, {
      tool: finalName,
      upstreamTool: tool.originalName,
      memberSlug: member?.slug || '',
      scope: rate.scope,
      retryAfter: rate.retryAfter,
    });
    return {
      error: rpcError(-32000, 'Rate limited', 'rate_limited', { retry_after: rate.retryAfter }),
      status: 429,
      retryAfter: rate.retryAfter,
    };
  }
  const started = Date.now();
  try {
    const result = await callUpstreamTool(
      row,
      tool.originalName,
      args,
      { timeoutMs: upstreamTimeoutSeconds(row, ctx.timeoutSeconds) * 1000 }
    );
    const structured =
      result && typeof result === 'object'
        ? result
        : { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
    touchMcpToken(ctx.token.id);
    auditCall(ctx, {
      mcp: member?.name || ctx.endpoint.name,
      memberSlug: member?.slug || '',
      tool: finalName,
      upstreamTool: tool.originalName,
      transport,
      status: structured?.isError ? 'error' : 'ok',
      errorCode: structured?.isError ? 'tool_error' : '',
      durationMs: Date.now() - started,
      ...describeArgsForAudit(args),
    });
    return { result: structured };
  } catch (err) {
    const code = err instanceof UpstreamError ? err.code : 'upstream_error';
    auditCall(ctx, {
      mcp: member?.name || ctx.endpoint.name,
      memberSlug: member?.slug || '',
      tool: finalName,
      upstreamTool: tool.originalName,
      transport,
      status: 'error',
      errorCode: code,
      durationMs: Date.now() - started,
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32603, 'Upstream error', code, {
        error: redactAuditText(err?.message || ''),
      }),
    };
  }
}

async function executeResourceCall(ctx, name, args) {
  let cache = getToolCache('resource', ctx.endpoint.id);
  let tool = (cache?.tools || []).find((item) => item.name === name);
  if (!tool && isToolCacheStale(cache)) {
    cache = await ensureResourceTools(ctx.endpoint.id, { force: true }).catch(() => cache);
    tool = (cache?.tools || []).find((item) => item.name === name);
  }
  if (!tool) {
    auditDenied(ctx, { tool: name, upstreamTool: name, reason: 'unknown_tool', ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const prefs = resourceToolPrefs(ctx.endpoint.id);
  if (!(prefs.get(tool.name) === true)) {
    auditDenied(ctx, { tool: name, upstreamTool: tool.originalName, reason: 'endpoint_switch', ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason: 'endpoint_switch' }) };
  }
  return callUpstreamAndAudit(ctx, {
    row: upstreamRow(ctx.endpoint.row),
    member: null,
    tool,
    finalName: tool.name,
    args,
    transport: ctx.endpoint.row.transport,
  });
}

async function executeAggregationCall(ctx, name, args) {
  const index = name.indexOf('__');
  if (index <= 0) {
    auditDenied(ctx, { tool: name, reason: 'unknown_tool', ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const memberSlug = name.slice(0, index);
  const toolName = name.slice(index + 2);
  const member = getAggregationServerBySlug(ctx.endpoint.id, memberSlug);
  if (!member || !member.enabled) {
    auditDenied(ctx, { tool: name, memberSlug, reason: 'member_disabled', ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  let cache = getToolCache('aggregation_server', member.id);
  let tool = (cache?.tools || []).find((item) => item.name === toolName);
  if (!tool && isToolCacheStale(cache)) {
    cache = await ensureAggregationServerTools(ctx.endpoint.id, member.id, { force: true }).catch(
      () => cache
    );
    tool = (cache?.tools || []).find((item) => item.name === toolName);
  }
  if (!tool) {
    auditDenied(ctx, { tool: name, memberSlug, reason: 'unknown_tool', ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const pref = db
    .prepare(
      'SELECT enabled FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? AND tool_name = ?'
    )
    .get(ctx.endpoint.id, member.id, tool.name);
  if (!pref || Number(pref.enabled) !== 1) {
    auditDenied(ctx, {
      tool: name,
      upstreamTool: tool.originalName,
      memberSlug,
      reason: 'endpoint_switch',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason: 'endpoint_switch' }) };
  }
  return callUpstreamAndAudit(ctx, {
    row: upstreamRow(member),
    member,
    tool,
    finalName: name,
    args,
    transport: member.transport,
  });
}

function decodeTimeout(row) {
  return upstreamTimeoutSeconds(row, 60);
}

function upstreamTimeoutSeconds(row, fallback = 60) {
  const config =
    row?.config && typeof row.config === 'object'
      ? row.config
      : decodeMcpConfig(row?.config_cipher);
  const value = Number(config?.timeout);
  return Math.min(300, Math.max(1, Number.isFinite(value) && value > 0 ? value : fallback));
}

/* ---------------------------- 消息处理 ---------------------------- */

async function handleRpcMessage(message, ctx) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { error: rpcError(-32600, 'Invalid Request', 'invalid_request') };
  }
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { error: rpcError(-32600, 'Invalid Request', 'invalid_request') };
  }
  if (message.id === undefined) return { notification: true };
  const id = message.id ?? null;
  const method = message.method;
  const params = message.params && typeof message.params === 'object' ? message.params : {};
  ctx.params = params;

  if (method === 'initialize') {
    return { result: rpcResult(id, initializeResult(ctx.endpoint)) };
  }
  if (method === 'ping') return { result: rpcResult(id, {}) };
  if (method === 'tools/list') {
    let listed;
    if (ctx.endpoint.builtin) listed = await listBuiltinTools(ctx);
    else if (ctx.endpoint.type === 'aggregation') listed = await listAggregationTools(ctx);
    else listed = await listResourceTools(ctx);
    if (listed.error) return { error: listed.error };
    return { result: rpcResult(id, listed.result) };
  }
  if (method === 'tools/call') {
    const name = String(params.name || '');
    if (!name) {
      return { error: rpcError(-32602, 'Invalid arguments', 'invalid_arguments') };
    }
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { error: rpcError(-32602, 'Invalid arguments', 'invalid_arguments') };
    }
    let called;
    if (ctx.endpoint.builtin) called = await executeBuiltinCall(ctx, name, args);
    else if (ctx.endpoint.type === 'aggregation') called = await executeAggregationCall(ctx, name, args);
    else called = await executeResourceCall(ctx, name, args);
    if (called.error) return called;
    return { result: rpcResult(id, called.result) };
  }
  return { error: rpcError(-32601, 'Method not found', 'method_not_found') };
}

/* ------------------------------ HTTP ------------------------------ */

async function readRequestBody(req) {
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
}

function denyEndpoint(res, endpoint, authReason = '') {
  const builtin = endpoint?.builtin;
  const reason = authReason || (builtin ? 'server_disabled' : 'endpoint_disabled');
  sendRpcError(
    res,
    403,
    -32003,
    builtin ? 'Server disabled' : 'Endpoint disabled',
    reason
  );
}

/**
 * 处理 /mcp、/mcp/s/:slug、/mcp/g/:slug。
 * 未匹配的 /mcp* 路径返回 404 endpoint_not_found，不落静态页。
 */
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

  const ip = clientIp(req);
  const auth = authenticateMcpRequest(req);
  if (!auth.ok) {
    auditDenied(
      { endpoint, token: null, ip, userAgent: req.headers['user-agent'] || '' },
      { reason: auth.reason, method: req.method }
    );
    sendRpcError(
      res,
      401,
      -32001,
      'Unauthorized',
      'unauthorized',
      {},
      { 'WWW-Authenticate': 'Bearer' }
    );
    return;
  }
  const token = auth.token;

  if (String(token.endpoint_type) !== endpoint.type || Number(token.endpoint_id) !== endpoint.id) {
    auditDenied(
      { endpoint, token, ip, userAgent: req.headers['user-agent'] || '' },
      { reason: 'token_endpoint_mismatch', method: req.method }
    );
    sendRpcError(res, 403, -32003, 'Token endpoint mismatch', 'token_endpoint_mismatch');
    return;
  }

  if (!endpoint.enabled) {
    denyEndpoint(res, endpoint);
    return;
  }

  const ctx = {
    endpoint,
    token,
    ip,
    userAgent: req.headers['user-agent'] || '',
    timeoutSeconds: endpoint.row?.transport ? decodeTimeout(endpoint.row) : 60,
  };

  if (req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: endpoint\ndata: ${parsed.path}\n\n`);
    registerMcpStream(token.id, res, {
      endpointType: endpoint.type,
      endpointId: endpoint.id,
    });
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
    return;
  }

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

  let handled;
  try {
    handled = await handleRpcMessage(message, ctx);
  } catch (err) {
    console.error('[mcp-gateway] 处理请求失败:', err?.message || err);
    handled = { error: rpcError(-32603, 'Internal error', 'internal_error') };
  }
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

/* --------------------------- 后台刷新 --------------------------- */

let backgroundTimer = null;

export function startMcpBackgroundRefresh() {
  if (String(process.env.SUB_DECK_MCP_SCHEDULER || '') === '0') return null;
  if (backgroundTimer) return backgroundTimer;
  const run = async () => {
    const rows = db.prepare('SELECT id FROM mcp_servers WHERE enabled = 1').all();
    for (const row of rows) {
      await ensureResourceTools(row.id, { force: true }).catch(() => null);
    }
    const members = db
      .prepare('SELECT aggregation_id, id FROM mcp_aggregation_servers WHERE enabled = 1')
      .all();
    for (const member of members) {
      await ensureAggregationServerTools(member.aggregation_id, member.id, { force: true }).catch(
        () => null
      );
    }
  };
  const initial = setTimeout(() => {
    run().catch(() => null);
  }, 30_000);
  if (typeof initial.unref === 'function') initial.unref();
  backgroundTimer = setInterval(() => {
    run().catch(() => null);
  }, 5 * 60 * 1000);
  if (typeof backgroundTimer.unref === 'function') backgroundTimer.unref();
  return backgroundTimer;
}
