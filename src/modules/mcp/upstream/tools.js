import {
  assertSafeTarget,
  sanitizeMessage,
  toUpstreamError,
  UpstreamError,
} from '../upstream-http.js';
import { HttpSession } from './session-http.js';
import { SseSession } from './session-sse.js';
import {
  StdioSession,
  assertStdioRestartAllowed,
  recordStdioFailure,
  recordStdioSuccess,
  stdioUpstreamKey,
  withStdioLock,
} from './session-stdio.js';
import { WsSession } from './session-ws.js';

async function openSession(deps, row, { timeoutMs = deps.MCP_INIT_TIMEOUT_MS } = {}) {
  const config = row.config;
  if (row.transport === 'stdio') {
    const key = stdioUpstreamKey(config);
    assertStdioRestartAllowed(key);
    const session = new StdioSession(deps, config, timeoutMs, {
      onCrash: () => recordStdioFailure(deps, key),
    });
    try {
      await session.start();
      await session.initialize(timeoutMs);
      // initialize 成功即视为一次成功启动，清零连续失败计数。
      recordStdioSuccess(key);
      return session;
    } catch (err) {
      recordStdioFailure(deps, key);
      session.kill();
      throw toUpstreamError(err);
    }
  }
  const target = config.url;
  await assertSafeTarget(target, {
    allowPrivate: config.allowPrivate,
    protocols: row.transport === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:'],
  });
  if (row.transport === 'http') {
    const session = new HttpSession(deps, target, config, timeoutMs);
    await session.initialize(timeoutMs);
    return session;
  }
  if (row.transport === 'sse') {
    const session = new SseSession(deps, target, config, timeoutMs);
    await session.initialize(timeoutMs);
    return session;
  }
  if (row.transport === 'ws') {
    const session = new WsSession(deps, target, config, timeoutMs);
    await session.initialize(timeoutMs);
    return session;
  }
  throw new UpstreamError('upstream_unavailable', '不支持的上游传输方式');
}

function closeSession(session) {
  try {
    if (typeof session?.kill === 'function') session.kill();
    else session?.close?.();
  } catch {
    /* ignore */
  }
}

async function closeSessionAsync(session) {
  try {
    if (session && typeof session.shutdown === 'function') await session.shutdown();
    else closeSession(session);
  } catch {
    /* 清理失败不影响调用结果 */
  }
}

function sanitizeToolName(name) {
  return String(name || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 128);
}

export function normalizeUpstreamTools(list) {
  const candidates = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const originalName = String(item.name || '');
    if (!originalName) continue;
    candidates.push({ item, originalName });
  }
  candidates.sort((left, right) =>
    left.originalName < right.originalName ? -1 : left.originalName > right.originalName ? 1 : 0,
  );
  const tools = [];
  const conflicts = [];
  const keptOriginalBySanitized = new Map();
  for (const { item, originalName } of candidates) {
    const name = sanitizeToolName(originalName);
    if (!name) continue;
    const keptOriginalName = keptOriginalBySanitized.get(name);
    if (keptOriginalName !== undefined) {
      conflicts.push({ name, originalName, keptOriginalName });
      continue;
    }
    keptOriginalBySanitized.set(name, originalName);
    tools.push({
      name,
      originalName,
      title: String(item.title || item.annotations?.title || originalName),
      description: String(item.description || ''),
      inputSchema:
        item.inputSchema && typeof item.inputSchema === 'object'
          ? item.inputSchema
          : { type: 'object', properties: {} },
      annotations: item.annotations && typeof item.annotations === 'object' ? item.annotations : {},
    });
  }
  return { tools, conflicts };
}

async function collectTools(deps, session, timeoutMs) {
  const raw = [];
  let cursor;
  const normalize = () => normalizeUpstreamTools(raw);
  for (let page = 0; page < 100; page += 1) {
    const response = await session.request('tools/list', cursor ? { cursor } : {}, {
      timeoutMs,
      retry: true,
    });
    if (response?.error) {
      throw new UpstreamError(
        'upstream_protocol_error',
        sanitizeMessage(response.error.message || '上游 tools/list 失败'),
      );
    }
    if (Array.isArray(response?.result?.tools)) raw.push(...response.result.tools);
    const result = normalize();
    if (result.tools.length >= deps.MCP_UPSTREAM_MAX_TOOLS) {
      return {
        tools: result.tools.slice(0, deps.MCP_UPSTREAM_MAX_TOOLS),
        conflicts: result.conflicts,
        truncated: true,
      };
    }
    cursor = response?.result?.nextCursor;
    if (!cursor) return { tools: result.tools, conflicts: result.conflicts, truncated: false };
  }
  const result = normalize();
  return {
    tools: result.tools.slice(0, deps.MCP_UPSTREAM_MAX_TOOLS),
    conflicts: result.conflicts,
    truncated: Boolean(cursor) || result.tools.length >= deps.MCP_UPSTREAM_MAX_TOOLS,
  };
}

function withStdioSerialization(row, task) {
  if (row?.transport !== 'stdio') return task();
  const key = stdioUpstreamKey(row?.config || {});
  return withStdioLock(key, task);
}

export function createTools(deps) {
  return {
    openSession: (row, options) => openSession(deps, row, options),
    closeSession,
    closeSessionAsync,
    collectTools: (session, timeoutMs) => collectTools(deps, session, timeoutMs),
    withStdioSerialization,
    normalizeUpstreamTools,
  };
}
