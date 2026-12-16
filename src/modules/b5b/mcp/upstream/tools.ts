import {
  assertSafeTarget,
  budgetNow,
  createStageBudget,
  raceBudget,
  remainingBudget,
  sanitizeMessage,
  toUpstreamError,
  UpstreamError,
} from './upstream-http.js';
import type {
  DeadlineBudget,
  ResolvedUpstreamDeps,
  SessionRequestOptions,
  StageBudget,
  UpstreamDeps,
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
  initialize(timeoutMs?: number, budget?: DeadlineBudget): Promise<unknown>;
  kill?: () => void;
  close?: () => void;
  shutdown?: () => Promise<unknown>;
}

/** 打开会话选项（初始化预算由统一 deadline 派生）。 */
export interface OpenSessionOptions {
  timeoutMs?: number;
  budget?: DeadlineBudget;
}

/** 工具服务（api 注入）。 */
export interface ToolsService {
  openSession(row: McpUpstreamRow, options?: OpenSessionOptions): Promise<SessionLike>;
  closeSession(session: SessionLike | null): void;
  closeSessionAsync(session: SessionLike | null): Promise<void>;
  collectTools(
    session: SessionLike,
    timeoutMs: number,
    budget?: DeadlineBudget,
  ): Promise<CollectedTools>;
  withStdioSerialization<T>(
    row: McpUpstreamRow | null,
    task: () => Promise<T>,
    options?: { budget?: DeadlineBudget },
  ): Promise<T>;
  normalizeUpstreamTools(list: unknown): {
    tools: NormalizedUpstreamTool[];
    conflicts: UpstreamToolConflict[];
  };
}

function openTimeoutError() {
  return new UpstreamError('upstream_timeout', '上游调用超时');
}

async function openStdioSession(
  deps: ResolvedUpstreamDeps,
  state: StdioState,
  row: McpUpstreamRow,
  timeoutMs: number,
  stage: StageBudget,
  initBudget: DeadlineBudget,
): Promise<SessionLike> {
  const config = row.config;
  const key = stdioUpstreamKey(config);
  assertStdioRestartAllowed(deps, state, key);
  const session = new StdioSession(deps, config, timeoutMs, {
    state,
    onCrash: () => recordStdioFailure(deps, state, key),
  });
  try {
    await session.start();
    if (stage.signal.aborted) throw openTimeoutError();
    const left = remainingBudget(deps, stage.deadline);
    if (left <= 0) throw openTimeoutError();
    await raceBudget(stage.signal, session.initialize(left, initBudget), openTimeoutError);
    // initialize 成功即视为一次成功启动，清零连续失败计数。
    recordStdioSuccess(state, key);
    return session;
  } catch (err) {
    recordStdioFailure(deps, state, key);
    session.kill();
    throw toUpstreamError(err);
  }
}

function createNetworkSession(
  deps: ResolvedUpstreamDeps,
  row: McpUpstreamRow,
  target: string,
  timeoutMs: number,
): SessionLike {
  if (row.transport === 'http') return new HttpSession(deps, target, row.config, timeoutMs);
  if (row.transport === 'sse') return new SseSession(deps, target, row.config, timeoutMs);
  if (row.transport === 'ws') return new WsSession(deps, target, row.config, timeoutMs);
  throw new UpstreamError('upstream_unavailable', '不支持的上游传输方式');
}

async function openSession(
  deps: ResolvedUpstreamDeps,
  state: StdioState,
  row: McpUpstreamRow,
  { timeoutMs = deps.MCP_INIT_TIMEOUT_MS, budget }: OpenSessionOptions = {},
): Promise<SessionLike> {
  const stage = createStageBudget(deps, timeoutMs, budget);
  const initBudget: DeadlineBudget = { deadline: stage.deadline, signal: stage.signal };
  const config = row.config;
  try {
    if (stage.signal.aborted) throw openTimeoutError();
    if (row.transport === 'stdio') {
      return await openStdioSession(deps, state, row, timeoutMs, stage, initBudget);
    }
    const target = config.url;
    if (row.transport !== 'ws') {
      await raceBudget(
        stage.signal,
        assertSafeTarget(target, {
          allowPrivate: config.allowPrivate,
          protocols: ['http:', 'https:'],
          lookup: deps.dnsLookup,
        }),
        openTimeoutError,
      );
    }
    if (stage.signal.aborted) throw openTimeoutError();
    const session = createNetworkSession(deps, row, target, timeoutMs);
    try {
      const left = remainingBudget(deps, stage.deadline);
      if (left <= 0) throw openTimeoutError();
      await raceBudget(stage.signal, session.initialize(left, initBudget), openTimeoutError);
      if (stage.signal.aborted) throw openTimeoutError();
      return session;
    } catch (err) {
      closeSession(session);
      throw toUpstreamError(err);
    }
  } finally {
    stage.done();
  }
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

async function requestToolsPage(
  session: SessionLike,
  cursor: unknown,
  timeoutMs: number,
  budget: DeadlineBudget,
) {
  const response = await session.request('tools/list', cursor ? { cursor } : {}, {
    timeoutMs,
    retry: true,
    budget,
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

function pageRemaining(deadline: number, deps: ResolvedUpstreamDeps) {
  const remaining = deadline - deps.now();
  if (remaining <= 0) throw new UpstreamError('upstream_timeout', '上游调用超时');
  return remaining;
}

async function collectTools(
  deps: ResolvedUpstreamDeps,
  session: SessionLike,
  timeoutMs: number,
  budget?: DeadlineBudget,
): Promise<CollectedTools> {
  const stage = createStageBudget(deps, timeoutMs, budget);
  const pageBudget: DeadlineBudget = { deadline: stage.deadline, signal: stage.signal };
  const max = deps.MCP_UPSTREAM_MAX_TOOLS;
  const raw: unknown[] = [];
  const seenCursors = new Set<string>();
  let cursor: unknown;
  try {
    for (let page = 0; page < MAX_TOOLS_PAGES; page += 1) {
      const left = pageRemaining(stage.deadline, deps);
      const response = await requestToolsPage(session, cursor, left, pageBudget);
      pageRemaining(stage.deadline, deps);
      const items = Array.isArray(response?.result?.tools) ? response.result.tools : [];
      if (appendToolsCapped(raw, items, max)) return cappedToolResult(deps, raw, true);
      const result = normalizeUpstreamTools(raw);
      if (result.tools.length >= max) {
        return { tools: result.tools.slice(0, max), conflicts: result.conflicts, truncated: true };
      }
      cursor = response?.result?.nextCursor;
      if (!cursor) return { tools: result.tools, conflicts: result.conflicts, truncated: false };
      const key = String(cursor);
      if (seenCursors.has(key)) return cappedToolResult(deps, raw, true);
      seenCursors.add(key);
    }
    return cappedToolResult(deps, raw, Boolean(cursor));
  } finally {
    stage.done();
  }
}

function withStdioSerialization<T>(
  deps: ResolvedUpstreamDeps,
  state: StdioState,
  row: McpUpstreamRow | null,
  task: () => Promise<T>,
  budget?: DeadlineBudget,
): Promise<T> {
  if (row?.transport !== 'stdio') return task();
  const key = stdioUpstreamKey(row?.config || {});
  return withStdioLock(state, key, task, budget, () => budgetNow(deps));
}

export function createTools(deps: ResolvedUpstreamDeps, state: StdioState) {
  return {
    openSession: (row: McpUpstreamRow, options?: OpenSessionOptions) =>
      openSession(deps, state, row, options),
    closeSession,
    closeSessionAsync,
    collectTools: (session: SessionLike, timeoutMs: number, budget?: DeadlineBudget) =>
      collectTools(deps, session, timeoutMs, budget),
    withStdioSerialization: <T>(
      row: McpUpstreamRow | null,
      task: () => Promise<T>,
      options?: { budget?: DeadlineBudget },
    ) => withStdioSerialization(deps, state, row, task, options?.budget),
    normalizeUpstreamTools,
  };
}
