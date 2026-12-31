/*
 * 外部 MCP 工具调用运行时路径（Phase 4 批 7 / F9，Q-06/Q-07/Q-08/Q-14）：
 * - tool.call.started 外部最小载荷 {call,tool,args:{keys,argumentCount,argumentBytes},source}；
 * - 分发器返回 {result, meta} 后：原型键剔除 → 20k 预截断 → 统一信封（source='external-mcp'，
 *   preTruncated 合并 truncated，保留既有脱敏/复扫/截断/分隔符/保留键规则）→ 审计 called；
 * - tool.call.finished 带 source='external-mcp'；结果拦截→failure closed + called failed result_blocked；
 * - 入上游前中止不写外部审计；入上游后中止按 called failed timeout 恰 1 条（由分发/端口层完成）。
 */
import { SAME_TOOL_FAILURE_LIMIT, TOOL_CALL_TIMEOUT_MS } from './constants.js';
import { buildToolResultEnvelope } from './prompts.js';
import { emit, summarizeShape, type LiveRun } from './run-state.js';
import {
  RunAbortedError,
  ToolFailureLimitError,
  isAbortSignalError,
  type RuntimeContext,
} from './types.js';
import { ToolDispatchError } from '../tools/types.js';
import {
  EXTERNAL_AUDIT_ACTIONS,
  EXTERNAL_SOURCE,
  EXTERNAL_FAILURE_TEXT,
  type ExternalCalledErrorCode,
} from '../../../shared/external-mcp/constants.js';
import {
  collectArgumentMeta,
  preTruncateExternalResult,
  stripProtoKeys,
} from '../../../shared/external-mcp/text.js';
import { buildCalledDetail, writeExternalRunAudit } from '../external/audit.js';
import type { ExternalCallMeta, ExternalRawOutcome } from '../external/types.js';
import { FAILURE_TEXT } from './failure-text.js';

interface ExternalCall {
  name: string;
  argsRaw: string;
  toolCallId: string;
  allowedTools: readonly string[];
}

function parseArgs(argsRaw: string): unknown {
  try {
    return argsRaw ? JSON.parse(argsRaw) : {};
  } catch {
    return null;
  }
}

function startedArgs(args: unknown, rawText: string): Record<string, unknown> {
  const meta = collectArgumentMeta(args, rawText);
  return {
    keys: meta.argumentKeys,
    argumentCount: meta.argumentCount,
    argumentBytes: meta.argumentBytes,
  };
}

function outcomeOf(raw: unknown): ExternalRawOutcome {
  const view = raw as Partial<ExternalRawOutcome> | null | undefined;
  if (!view || typeof view !== 'object' || !view.meta || !('result' in view)) {
    throw new ToolDispatchError('execution_failed', '工具执行出错');
  }
  return view as ExternalRawOutcome;
}

function failureEnvelope(seq: number, tool: string, code: string): string {
  const envelope = buildToolResultEnvelope({
    seq,
    tool,
    result: { failure: code, hint: FAILURE_TEXT[code] ?? '工具调用失败' },
    source: EXTERNAL_SOURCE,
  });
  if (envelope) return envelope.content;
  return '{"type":"tool_result","trust":"untrusted","source":"external-mcp","truncated":false,"content":"{\\"failure\\":\\"closed\\"}"}';
}

function writeCalled(
  ctx: RuntimeContext,
  meta: ExternalCallMeta,
  input: {
    status: 'ok' | 'failed';
    errorCode?: ExternalCalledErrorCode;
    resultChars: number;
    truncated: boolean;
    durationMs: number;
  },
): void {
  const detail = buildCalledDetail({
    base: {
      runId: meta.runId,
      agentId: meta.agentId,
      agentName: meta.agentName,
      serverId: meta.serverId,
      serverName: meta.serverName,
      workbenchToolName: meta.workbenchToolName,
      externalToolName: meta.externalToolName,
      argumentKeys: meta.argumentKeys,
      argumentCount: meta.argumentCount,
      argumentBytes: meta.argumentBytes,
    },
    resultChars: input.resultChars,
    truncated: input.truncated,
    status: input.status,
    ...(input.errorCode === undefined ? {} : { errorCode: input.errorCode }),
    durationMs: input.durationMs,
  });
  writeExternalRunAudit(
    { audit: ctx.audit, warn: ctx.warn, runId: meta.runId, startedBy: meta.startedBy },
    EXTERNAL_AUDIT_ACTIONS.called,
    detail,
  );
}

function finishEvent(
  ctx: RuntimeContext,
  live: LiveRun,
  tool: string,
  startedAt: number,
  failure: string,
  summary: Record<string, unknown> | null,
): void {
  emit(ctx, live, 'tool.call.finished', {
    call: live.toolCalls,
    tool,
    ok: failure === '',
    failure: failure || null,
    summary,
    hint: failure ? (FAILURE_TEXT[failure] ?? '工具调用失败') : null,
    durationMs: Math.max(0, ctx.now() - startedAt),
    source: EXTERNAL_SOURCE,
  });
}

function trackResult(live: LiveRun, tool: string, failure: string): void {
  if (failure === '') {
    live.failures.delete(tool);
    live.checksOk += 1;
    return;
  }
  const consecutive = (live.failures.get(tool) ?? 0) + 1;
  live.failures.set(tool, consecutive);
  if (consecutive >= SAME_TOOL_FAILURE_LIMIT) throw new ToolFailureLimitError(tool);
}

function remainingBudgetMs(ctx: RuntimeContext, live: LiveRun): number {
  const remaining = live.budget.durationSeconds * 1000 - (ctx.now() - live.startedAt);
  return Math.max(1, Math.min(TOOL_CALL_TIMEOUT_MS, remaining));
}

function blockedOutcome(
  ctx: RuntimeContext,
  meta: Parameters<typeof writeCalled>[1],
  startedSeq: number,
  tool: string,
  prepared: ReturnType<typeof preTruncateExternalResult>,
  startedAt: number,
): { content: string; failure: string; summary: Record<string, unknown> | null } {
  writeCalled(ctx, meta, {
    status: 'failed',
    errorCode: 'result_blocked',
    resultChars: prepared.resultChars,
    truncated: prepared.truncated,
    durationMs: Math.max(0, ctx.now() - startedAt),
  });
  return { content: failureEnvelope(startedSeq, tool, 'closed'), failure: 'closed', summary: null };
}

async function runExternalCall(
  ctx: RuntimeContext,
  live: LiveRun,
  call: ExternalCall,
  startedSeq: number,
  startedAt: number,
  argsObject: Record<string, unknown>,
): Promise<{ content: string; failure: string; summary: Record<string, unknown> | null }> {
  const tool = String(call.name ?? '');
  const raw = await ctx.callTool({
    toolName: tool,
    args: argsObject,
    allowedTools: call.allowedTools,
    signal: live.controller.signal,
    context: { runId: live.runId, actor: live.startedBy, conversationId: live.conversationId },
    origin: { seq: startedSeq, objectTypes: [] },
    timeoutMs: remainingBudgetMs(ctx, live),
    rawArgsText: call.argsRaw,
  });
  const outcome = outcomeOf(raw);
  if (live.finished || live.controller.signal.aborted) {
    writeCalled(ctx, outcome.meta, {
      status: 'failed',
      errorCode: 'timeout',
      resultChars: 0,
      truncated: false,
      durationMs: Math.max(0, ctx.now() - startedAt),
    });
    throw new RunAbortedError();
  }
  const prepared = preTruncateExternalResult(stripProtoKeys(outcome.result));
  const envelope = buildToolResultEnvelope({
    seq: startedSeq,
    tool,
    result: prepared.result,
    source: EXTERNAL_SOURCE,
    preTruncated: prepared.truncated,
  });
  if (!envelope) return blockedOutcome(ctx, outcome.meta, startedSeq, tool, prepared, startedAt);
  writeCalled(ctx, outcome.meta, {
    status: 'ok',
    resultChars: prepared.resultChars,
    truncated: prepared.truncated,
    durationMs: Math.max(0, ctx.now() - startedAt),
  });
  const summary = summarizeShape(prepared.result, { external: true });
  return { content: envelope.content, failure: '', summary };
}

export async function executeExternalToolCall(
  ctx: RuntimeContext,
  live: LiveRun,
  call: ExternalCall,
): Promise<{ toolCallId: string; content: string }> {
  const tool = String(call.name ?? '');
  const parsedArgs = parseArgs(call.argsRaw);
  const argsObject = (
    parsedArgs && typeof parsedArgs === 'object' && !Array.isArray(parsedArgs) ? parsedArgs : {}
  ) as Record<string, unknown>;
  const started = emit(ctx, live, 'tool.call.started', {
    call: live.toolCalls,
    tool,
    args: startedArgs(parsedArgs, call.argsRaw),
    source: EXTERNAL_SOURCE,
  });
  const startedAt = ctx.now();
  let result: { content: string; failure: string; summary: Record<string, unknown> | null };
  try {
    result = await runExternalCall(ctx, live, call, started.seq, startedAt, argsObject);
  } catch (err) {
    if (
      err instanceof RunAbortedError ||
      live.controller.signal.aborted ||
      isAbortSignalError(err)
    ) {
      throw err;
    }
    const failure = err instanceof ToolDispatchError ? err.code : 'execution_failed';
    result = {
      content: failureEnvelope(started.seq, tool, failure),
      failure,
      summary: null,
    };
  }
  finishEvent(ctx, live, tool, startedAt, result.failure, result.summary);
  trackResult(live, tool, result.failure);
  return { toolCallId: call.toolCallId, content: result.content };
}

export { EXTERNAL_FAILURE_TEXT };
