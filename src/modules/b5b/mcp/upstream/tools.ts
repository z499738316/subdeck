import {
  assertSafeTarget,
  sanitizeMessage,
  toUpstreamError,
  UpstreamError,
} from './upstream-http.js';
import type { ResolvedUpstreamDeps, SessionRequestOptions, UpstreamDeps } from './upstream-http.js';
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
import type { StdioState } from './session-stdio.js';
import { WsSession } from './session-ws.js';
import type { RpcMessage } from './messages.js';
import type { McpConfig, McpUpstreamRow } from '../config.js';

const MAX_TOOLS_PAGES = 100;

/** 上游工具条目（被动输入；字段由既有归一化读取）。 */
export interface UpstreamToolItem {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  annotations?: { title?: unknown; [key: string]: unknown } | null;
  [key: string]: unknown;
}

/** 归一化后的上游工具描述（name 已清洗）。 */
export interface NormalizedUpstreamTool {
  name: string;
  originalName: string;
  title: string;
  description: string;
  inputSchema: unknown;
  annotations: unknown;
}

/** 名称清洗冲突记录（保留首名，不静默丢）。 */
export interface UpstreamToolConflict {
  name: string;
  originalName: string;
  keptOriginalName: string;
}

/** 工具发现结果（分页上限 100 页/1000 工具）。 */
export interface CollectedTools {
  tools: NormalizedUpstreamTool[];
  conflicts: UpstreamToolConflict[];
  truncated: boolean;
}

/** 四传输会话的共同 seam（request/initialize 由各传输实现）。 */
export interface SessionLike {
  deps: UpstreamDeps;
  config: McpConfig;
  timeoutMs: number;
  initialized: boolean;
  request(method: string, params: unknown, options?: SessionRequestOptions): Promise<RpcMessage>;
  initialize(timeoutMs?: number): Promise<unknown>;
  kill?: () => void;
  close?: () => void;
  shutdown?: () => Promise<unknown>;
}

/** 工具服务（api 注入）。 */
export interface ToolsService {
  openSession(row: McpUpstreamRow, options?: { timeoutMs?: number }): Promise<SessionLike>;
  closeSession(session: SessionLike | null): void;
  closeSessionAsync(session: SessionLike | null): Promise<void>;
  collectTools(session: SessionLike, timeoutMs: number): Promise<CollectedTools>;
  withStdioSerialization<T>(row: McpUpstreamRow | null, task: () => Promise<T>): Promise<T>;
  normalizeUpstreamTools(list: unknown): {
    tools: NormalizedUpstreamTool[];
    conflicts: UpstreamToolConflict[];
  };
}

async function openSession(
  deps: ResolvedUpstreamDeps,
  state: StdioState,
  row: McpUpstreamRow,
  { timeoutMs = deps.MCP_INIT_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<SessionLike> {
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

function closeSession(session: SessionLike | null) {
  try {
    if (typeof session?.kill === 'function') session.kill();
    else session?.close?.();
  } catch {
    /* ignore */
  }
}

async function closeSessionAsync(session: SessionLike | null) {
  try {
    if (session && typeof session.shutdown === 'function') await session.shutdown();
    else closeSession(session);
  } catch {
    /* 清理失败不影响调用结果 */
  }
}

function sanitizeToolName(name: unknown) {
  return String(name || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 128);
}

export function normalizeUpstreamTools(list: unknown) {
  const candidates: Array<{ item: UpstreamToolItem; originalName: string }> = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const originalName = String(item.name || '');
    if (!originalName) continue;
    candidates.push({ item, originalName });
  }
  candidates.sort((left, right) =>
    left.originalName < right.originalName ? -1 : left.originalName > right.originalName ? 1 : 0,
  );
  const tools: NormalizedUpstreamTool[] = [];
  const conflicts: UpstreamToolConflict[] = [];
  const keptOriginalBySanitized = new Map<string, string>();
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

async function requestToolsPage(session: SessionLike, cursor: unknown, timeoutMs: number) {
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
function appendToolsCapped(raw: unknown[], items: unknown[], max: number) {
  for (const item of items) {
    if (raw.length >= max) return true;
    raw.push(item);
  }
  return false;
}

function cappedToolResult(deps: ResolvedUpstreamDeps, raw: unknown[], truncated: unknown) {
  const result = normalizeUpstreamTools(raw);
  const max = deps.MCP_UPSTREAM_MAX_TOOLS;
  return {
    tools: result.tools.slice(0, max),
    conflicts: result.conflicts,
    truncated: Boolean(truncated) || result.tools.length >= max,
  };
}

async function collectTools(
  deps: ResolvedUpstreamDeps,
  session: SessionLike,
  timeoutMs: number,
): Promise<CollectedTools> {
  const max = deps.MCP_UPSTREAM_MAX_TOOLS;
  const raw: unknown[] = [];
  let cursor: unknown;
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

function withStdioSerialization<T>(
  state: StdioState,
  row: McpUpstreamRow | null,
  task: () => Promise<T>,
): Promise<T> {
  if (row?.transport !== 'stdio') return task();
  const key = stdioUpstreamKey(row?.config || {});
  return withStdioLock(state, key, task);
}

export function createTools(deps: ResolvedUpstreamDeps, state: StdioState) {
  return {
    openSession: (row: McpUpstreamRow, options?: { timeoutMs?: number }) =>
      openSession(deps, state, row, options),
    closeSession,
    closeSessionAsync,
    collectTools: (session: SessionLike, timeoutMs: number) =>
      collectTools(deps, session, timeoutMs),
    withStdioSerialization: <T>(row: McpUpstreamRow | null, task: () => Promise<T>) =>
      withStdioSerialization(state, row, task),
    normalizeUpstreamTools,
  };
}
