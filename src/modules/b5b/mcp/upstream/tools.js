import {
  assertSafeTarget,
  sanitizeMessage,
  toUpstreamError,
  UpstreamError,
} from './upstream-http.js';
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

const MAX_TOOLS_PAGES = 100;

async function openSession(deps, state, row, { timeoutMs = deps.MCP_INIT_TIMEOUT_MS } = {}) {
  const config = row.config;
  if (row.transport === 'stdio') {
    const key = stdioUpstreamKey(config);
    assertStdioRestartAllowed(deps, state, key);
    const session = new StdioSession(deps, config, timeoutMs, {
      state,
      onCrash: () => recordStdioFailure(deps, state, key),
    });
    try {
      await session.start();
      await session.initialize(timeoutMs);
      // initialize 成功即视为一次成功启动，清零连续失败计数。
      recordStdioSuccess(state, key);
      return session;
    } catch (err) {
      recordStdioFailure(deps, state, key);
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

async function requestToolsPage(session, cursor, timeoutMs) {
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
  return response;
}

/** 原始条目在 push 前按上限累计；返回是否因达到上限丢弃了本页剩余条目。 */
function appendToolsCapped(raw, items, max) {
  for (const item of items) {
    if (raw.length >= max) return true;
    raw.push(item);
  }
  return false;
}

function cappedToolResult(deps, raw, truncated) {
  const result = normalizeUpstreamTools(raw);
  const max = deps.MCP_UPSTREAM_MAX_TOOLS;
  return {
    tools: result.tools.slice(0, max),
    conflicts: result.conflicts,
    truncated: Boolean(truncated) || result.tools.length >= max,
  };
}

async function collectTools(deps, session, timeoutMs) {
  const max = deps.MCP_UPSTREAM_MAX_TOOLS;
  const raw = [];
  let cursor;
  for (let page = 0; page < MAX_TOOLS_PAGES; page += 1) {
    const response = await requestToolsPage(session, cursor, timeoutMs);
    const items = Array.isArray(response?.result?.tools) ? response.result.tools : [];
    if (appendToolsCapped(raw, items, max)) return cappedToolResult(deps, raw, true);
    const result = normalizeUpstreamTools(raw);
    if (result.tools.length >= max) {
      return { tools: result.tools.slice(0, max), conflicts: result.conflicts, truncated: true };
    }
    cursor = response?.result?.nextCursor;
    if (!cursor) return { tools: result.tools, conflicts: result.conflicts, truncated: false };
  }
  return cappedToolResult(deps, raw, Boolean(cursor));
}

function withStdioSerialization(state, row, task) {
  if (row?.transport !== 'stdio') return task();
  const key = stdioUpstreamKey(row?.config || {});
  return withStdioLock(state, key, task);
}

export function createTools(deps, state) {
  return {
    openSession: (row, options) => openSession(deps, state, row, options),
    closeSession,
    closeSessionAsync,
    collectTools: (session, timeoutMs) => collectTools(deps, session, timeoutMs),
    withStdioSerialization: (row, task) => withStdioSerialization(state, row, task),
    normalizeUpstreamTools,
  };
}
