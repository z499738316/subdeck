import {
  createStageBudget,
  raceBudget,
  sanitizeMessage,
  toUpstreamError,
  UpstreamError,
} from './upstream-http.js';
import type { DeadlineBudget, ResolvedUpstreamDeps } from './upstream-http.js';
import type { CollectedTools, SessionLike, ToolsService } from './tools.js';
import type { McpUpstreamRow, McpUpstreamResult } from '../config.js';

type CheckResult = McpUpstreamResult & { sessionReclaim?: string };

/** 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 message/code。 */
function errorFieldsOf(raw: unknown): { message?: unknown; code?: unknown } {
  return (raw as { message?: unknown; code?: unknown } | null | undefined) ?? {};
}

function timeoutError() {
  return new UpstreamError('upstream_timeout', '上游调用超时');
}

/** 成员配置 timeout（秒，1–300）转毫秒；缺失/非法回退默认 60 秒。 */
function rowTimeoutMs(deps: ResolvedUpstreamDeps, row: McpUpstreamRow) {
  const seconds = Number(row?.config?.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0) return deps.MCP_CALL_TIMEOUT_DEFAULT_MS;
  return Math.min(300_000, Math.max(1000, Math.round(seconds * 1000)));
}

function requestedCallTimeout(deps: ResolvedUpstreamDeps, timeoutMs: unknown) {
  return Math.min(
    deps.MCP_CALL_TIMEOUT_MAX_MS,
    Math.max(1000, Number(timeoutMs) || deps.MCP_CALL_TIMEOUT_DEFAULT_MS),
  );
}

function effectiveBudget(deps: ResolvedUpstreamDeps, row: McpUpstreamRow, requestedMs?: unknown) {
  const rowMs = rowTimeoutMs(deps, row);
  const requested =
    typeof requestedMs === 'number' && Number.isFinite(requestedMs)
      ? Math.max(1, requestedMs)
      : Math.min(deps.MCP_INIT_TIMEOUT_MS, rowMs);
  return Math.min(requested, rowMs);
}

function remainingOf(deadline: number, deps: ResolvedUpstreamDeps) {
  return deadline - deps.now();
}

/** 一次操作统一 deadline：根预算只创建一个计时器，超时/取消/关闭 abort 并拒绝；各阶段共享 signal。 */
function createOperationBudget(
  deps: ResolvedUpstreamDeps,
  budgetMs: number,
  externalSignal?: AbortSignal | null,
) {
  const stage = createStageBudget(deps, budgetMs);
  const signals = [externalSignal, deps.shutdownSignal].filter((item): item is AbortSignal =>
    Boolean(item),
  );
  const cleanupFns: Array<() => void> = [];
  for (const signal of signals) {
    const abort = () => {
      try {
        if (!stage.signal.aborted) stage.controller.abort();
      } catch {
        /* ignore */
      }
    };
    if (signal.aborted) abort();
    else {
      signal.addEventListener('abort', abort, { once: true });
      cleanupFns.push(() => signal.removeEventListener('abort', abort));
    }
  }
  const budget: DeadlineBudget = { deadline: stage.deadline, signal: stage.signal };
  return {
    stage,
    budget,
    cleanup() {
      for (const fn of cleanupFns) fn();
      stage.done();
    },
  };
}

function raceOperation<T>(stage: { signal: AbortSignal }, work: Promise<T>): Promise<T> {
  return raceBudget(stage.signal, work, timeoutError);
}

function initTimeout(deps: ResolvedUpstreamDeps, deadline: number) {
  const remaining = remainingOf(deadline, deps);
  if (remaining <= 0) throw timeoutError();
  return Math.min(remaining, deps.MCP_INIT_TIMEOUT_MS);
}

async function fetchUpstreamTools(
  deps: ResolvedUpstreamDeps,
  tools: ToolsService,
  row: McpUpstreamRow,
  { budgetMs, signal }: { budgetMs?: number; signal?: AbortSignal | null } = {},
): Promise<CollectedTools & { sessionReclaim: string }> {
  const { stage, budget, cleanup } = createOperationBudget(
    deps,
    effectiveBudget(deps, row, budgetMs),
    signal,
  );
  let session: SessionLike | null = null;
  try {
    const work = tools.withStdioSerialization(
      row,
      async () => {
        if (stage.signal.aborted) throw timeoutError();
        const opened = await tools.openSession(row, {
          timeoutMs: initTimeout(deps, stage.deadline),
          budget,
        });
        if (stage.signal.aborted) {
          await tools.closeSessionAsync(opened);
          throw timeoutError();
        }
        session = opened;
        const left = remainingOf(stage.deadline, deps);
        if (left <= 0) throw timeoutError();
        const result = await tools.collectTools(opened, left, budget);
        return { ...result, sessionReclaim: 'immediate' };
      },
      { budget },
    );
    try {
      return await raceOperation(stage, work);
    } finally {
      const active = session;
      session = null;
      await tools.closeSessionAsync(active);
    }
  } catch (err) {
    throw toUpstreamError(err);
  } finally {
    cleanup();
  }
}

async function callUpstreamTool(
  deps: ResolvedUpstreamDeps,
  tools: ToolsService,
  row: McpUpstreamRow,
  toolName: unknown,
  args: unknown,
  { timeoutMs, signal }: { timeoutMs?: unknown; signal?: AbortSignal | null } = {},
): Promise<unknown> {
  const budgetMs = Math.min(requestedCallTimeout(deps, timeoutMs), rowTimeoutMs(deps, row));
  const { stage, budget, cleanup } = createOperationBudget(deps, budgetMs, signal);
  let active: SessionLike | null = null;
  try {
    const work = tools.withStdioSerialization(
      row,
      async () => {
        if (stage.signal.aborted) throw timeoutError();
        const opened = await tools.openSession(row, {
          timeoutMs: initTimeout(deps, stage.deadline),
          budget,
        });
        if (stage.signal.aborted) {
          await tools.closeSessionAsync(opened);
          throw timeoutError();
        }
        active = opened;
        const left = remainingOf(stage.deadline, deps);
        if (left <= 0) throw timeoutError();
        const response = await opened.request(
          'tools/call',
          { name: toolName, arguments: args && typeof args === 'object' ? args : {} },
          { timeoutMs: left, retry: true, budget },
        );
        if (stage.signal.aborted) throw timeoutError();
        if (response?.error) {
          throw new UpstreamError(
            'upstream_error',
            sanitizeMessage(response.error.message || '上游工具调用失败'),
          );
        }
        return response?.result;
      },
      { budget },
    );
    try {
      return await raceOperation(stage, work);
    } finally {
      const session = active;
      active = null;
      await tools.closeSessionAsync(session);
    }
  } catch (err) {
    throw toUpstreamError(err);
  } finally {
    cleanup();
  }
}

function summarizeToolList(deps: ResolvedUpstreamDeps, started: number, result: CollectedTools) {
  const summarize = (fields: { [key: string]: unknown }) => ({
    durationMs: deps.now() - started,
    ...fields,
  });
  const conflicts = result.conflicts || [];
  const base = {
    tools: result.tools,
    toolCount: result.tools.length,
    conflicts,
    sessionReclaim: 'immediate',
  };
  if (conflicts.length) {
    return summarize({
      ...base,
      status: 'warn',
      error: 'tool_name_conflict',
      errorCode: 'tool_name_conflict',
    });
  }
  if (result.truncated) {
    return summarize({
      ...base,
      status: 'warn',
      error: 'tool_limit_exceeded',
      errorCode: 'tool_limit_exceeded',
    });
  }
  return summarize({ ...base, status: 'on', error: '', errorCode: '' });
}

function checkFailure(
  deps: ResolvedUpstreamDeps,
  started: number,
  phase: 'open' | 'collect',
  raw: unknown,
): CheckResult {
  const err = errorFieldsOf(raw);
  const fallback = phase === 'open' ? '上游检查失败' : '上游工具列表获取失败';
  return {
    durationMs: deps.now() - started,
    status: phase === 'open' ? 'bad' : 'warn',
    tools: null,
    toolCount: 0,
    error: sanitizeMessage(err?.message || fallback),
    errorCode: typeof err?.code === 'string' && err.code ? err.code : 'upstream_unavailable',
    sessionReclaim: 'immediate',
  };
}

async function checkUpstream(
  deps: ResolvedUpstreamDeps,
  tools: ToolsService,
  row: McpUpstreamRow,
  { budgetMs, signal }: { budgetMs?: number; signal?: AbortSignal | null } = {},
): Promise<CheckResult> {
  const started = deps.now();
  const { stage, budget, cleanup } = createOperationBudget(
    deps,
    effectiveBudget(deps, row, budgetMs),
    signal,
  );
  let session: SessionLike | null = null;
  let phase: 'open' | 'collect' = 'open';
  try {
    const work = tools.withStdioSerialization(
      row,
      async () => {
        if (stage.signal.aborted) throw timeoutError();
        const opened = await tools.openSession(row, {
          timeoutMs: initTimeout(deps, stage.deadline),
          budget,
        });
        if (stage.signal.aborted) {
          await tools.closeSessionAsync(opened);
          throw timeoutError();
        }
        session = opened;
        phase = 'collect';
        const left = remainingOf(stage.deadline, deps);
        if (left <= 0) throw timeoutError();
        return await tools.collectTools(opened, left, budget);
      },
      { budget },
    );
    try {
      const result = await raceOperation(stage, work);
      return summarizeToolList(deps, started, result);
    } catch (raw) {
      return checkFailure(deps, started, phase, raw);
    } finally {
      const active = session;
      session = null;
      await tools.closeSessionAsync(active);
    }
  } catch (raw) {
    return checkFailure(deps, started, phase, raw);
  } finally {
    cleanup();
  }
}

export function createApi(deps: ResolvedUpstreamDeps, tools: ToolsService) {
  return {
    fetchUpstreamTools(
      row: McpUpstreamRow,
      options: { budgetMs?: number; signal?: AbortSignal | null } = {},
    ) {
      return fetchUpstreamTools(deps, tools, row, options);
    },
    callUpstreamTool(
      row: McpUpstreamRow,
      toolName: unknown,
      args: unknown,
      options: { timeoutMs?: unknown; signal?: AbortSignal | null } = {},
    ) {
      return callUpstreamTool(deps, tools, row, toolName, args, options);
    },
    checkUpstream(
      row: McpUpstreamRow,
      options: { budgetMs?: number; signal?: AbortSignal | null } = {},
    ) {
      return checkUpstream(deps, tools, row, options);
    },
  };
}
