/*
 * 单次工具调用（Phase 1 批次 2）：运行时侧的唯一调用路径。
 * - 分发入口只有 ctx.callTool（tools/dispatcher），能力匹配 / 参数校验 / 投影在分发器内完成；
 * - 结果处理顺序固定：投影（分发器）→ 脱敏 → 复扫失败关闭 → 按字段截断 → 序列化 → 包裹（prompts.ts）；
 * - 失败结果同样以信封交还模型并计数；事件只记类别，不回显参数原文（T7-04-4）；
 * - 单次超时 TOOL_CALL_TIMEOUT_MS 与中止信号贯穿；tool_call_id 由运行时生成（T6-02-3）。
 */
import { SAME_TOOL_FAILURE_LIMIT, TOOL_CALL_TIMEOUT_MS, TOOL_SOURCE_BY_NAME } from './constants.js';
import { buildToolResultEnvelope } from './prompts.js';
import { ToolDispatchError } from '../tools/types.js';
import {
  RunAbortedError,
  ToolFailureLimitError,
  ToolTimeoutError,
  isAbortSignalError,
} from './types.js';
import type { RuntimeContext } from './types.js';
import { emit, summarizeArgs, summarizeShape, type LiveRun } from './run-state.js';
import { FAILURE_TEXT } from './failure-text.js';
import { executeExternalToolCall } from './external-tool-call.js';
import { isExternalPrefixed } from '../../../shared/external-mcp/naming.js';

export { FAILURE_TEXT };

export interface ToolCallOutcome {
  toolCallId: string;
  content: string;
}

function parseArgs(argsRaw: string): unknown {
  try {
    return argsRaw ? JSON.parse(argsRaw) : {};
  } catch {
    return null;
  }
}

/** 失败结果也走同一信封（content 恒为 JSON 字符串，来源类别为 internal-data）。 */
function failureEnvelope(seq: number, tool: string, code: string): string {
  const envelope = buildToolResultEnvelope({
    seq,
    tool,
    result: { failure: code, hint: FAILURE_TEXT[code] ?? '工具调用失败' },
  });
  if (envelope) return envelope.content;
  // 复扫连固定文案都拒绝（理论不可能）：以不含任何动态内容的字面量交还模型。
  return '{"type":"tool_result","trust":"untrusted","truncated":false,"content":"{\\"failure\\":\\"closed\\"}"}';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ToolTimeoutError('工具')), ms);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface ProposalEventPayload {
  id: number;
  number: string;
  status: string;
  kind: string;
  risk: string;
  title: string;
}

interface DispatchOutcome {
  content: string;
  failure: string;
  shape: Record<string, unknown> | null;
  proposals: ProposalEventPayload[];
}

/** 分发 + 信封：成功结果包裹（复扫失败即 closed）；失败结果也以信封交还模型。中止信号原样上抛。 */
async function dispatchAndWrap(
  ctx: RuntimeContext,
  live: LiveRun,
  call: { name: string; allowedTools: readonly string[] },
  tool: string,
  startedSeq: number,
  argsObject: Record<string, unknown>,
): Promise<DispatchOutcome> {
  try {
    const result = await withTimeout(
      Promise.resolve(
        ctx.callTool({
          toolName: tool,
          args: argsObject,
          allowedTools: call.allowedTools,
          signal: live.controller.signal,
          context: {
            runId: live.runId,
            actor: live.startedBy,
            // 会话归属随运行进入工具上下文（复验轮 ①）：写提案落库 conversation_id 用。
            conversationId: live.conversationId,
          },
          // Phase 4 批 6：向提案创建传入真实工具调用序号（计划步骤归组 origin[].seq；非计划提案同步由 0 变真实序号）。
          origin: { seq: startedSeq, objectTypes: [] },
        }),
      ),
      TOOL_CALL_TIMEOUT_MS,
    );
    const envelope = buildToolResultEnvelope({ seq: startedSeq, tool, result });
    if (!envelope) throw new ToolDispatchError('closed', '结果脱敏后仍有敏感残留');
    return {
      content: envelope.content,
      failure: '',
      shape: summarizeShape(result),
      proposals: proposalEventsOf(result),
    };
  } catch (err) {
    if (live.controller.signal.aborted || isAbortSignalError(err)) throw err;
    const failure =
      err instanceof ToolDispatchError
        ? err.code
        : err instanceof ToolTimeoutError
          ? 'timeout'
          : 'execution_failed';
    return {
      content: failureEnvelope(startedSeq, tool, failure),
      failure,
      shape: null,
      proposals: [],
    };
  }
}

/** 成功清零连续失败并记关联对象；失败累加，达上限抛 ToolFailureLimitError（归类工具执行出错）。 */
function trackResult(
  live: LiveRun,
  tool: string,
  failure: string,
  argsObject: Record<string, unknown>,
): void {
  if (failure === '') {
    live.failures.delete(tool);
    live.checksOk += 1;
    rememberObject(live, tool, argsObject);
    return;
  }
  const consecutive = (live.failures.get(tool) ?? 0) + 1;
  live.failures.set(tool, consecutive);
  if (consecutive >= SAME_TOOL_FAILURE_LIMIT) throw new ToolFailureLimitError(tool);
}

export async function executeToolCall(
  ctx: RuntimeContext,
  live: LiveRun,
  call: { name: string; argsRaw: string; toolCallId: string; allowedTools: readonly string[] },
): Promise<ToolCallOutcome> {
  const tool = String(call.name ?? '');
  // 外部 MCP 工具（ext_ 前缀）走独立运行时路径（最小事件载荷 / 20k 预截断 / called 审计）。
  if (isExternalPrefixed(tool)) return executeExternalToolCall(ctx, live, call);
  const args = parseArgs(call.argsRaw);
  const argsObject = (
    args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  ) as Record<string, unknown>;
  const startedSeq = emit(ctx, live, 'tool.call.started', {
    call: live.toolCalls,
    tool,
    args: summarizeArgs(args),
  }).seq;
  const startedAt = ctx.now();
  const outcome = await dispatchAndWrap(ctx, live, call, tool, startedSeq, argsObject);
  for (const proposal of outcome.proposals) {
    // 写工具只提案不执行：预检通过落库后发 proposal.created（只含编号/状态/动作/风险/标题，不含 payload，T16-05）。
    emit(ctx, live, 'proposal.created', proposal);
  }
  // 迟到结果复查（T8-02-3）：await 期间若已被中止 / 收尾 / 删除会话，不得再追加事件（避免 run.done 之后的孤儿行）。
  if (live.finished || live.controller.signal.aborted) throw new RunAbortedError();
  emit(ctx, live, 'tool.call.finished', {
    call: live.toolCalls,
    tool,
    ok: outcome.failure === '',
    failure: outcome.failure || null,
    summary: outcome.shape,
    hint: outcome.failure ? FAILURE_TEXT[outcome.failure] : null,
    durationMs: Math.max(0, ctx.now() - startedAt),
    source: TOOL_SOURCE_BY_NAME[tool] ?? 'internal-data',
  });
  trackResult(live, tool, outcome.failure, argsObject);
  return { toolCallId: call.toolCallId, content: outcome.content };
}

/** 关联对象：只记「工具:标识」对（标识为短安全标量），用于摘要计数，不记名称。 */
function rememberObject(live: LiveRun, tool: string, args: Record<string, unknown>): void {
  const id = args.id;
  if ((typeof id === 'number' || typeof id === 'string') && String(id).length <= 64) {
    live.relatedObjects.add(`${tool}:${String(id)}`);
  }
}

/** 写工具结果里提取提案事件载荷（单提案或计划步骤【steps[].proposal】；其余返回空）。 */
function proposalEventsOf(result: unknown): ProposalEventPayload[] {
  const single = proposalEventOf(result);
  if (single) return [single];
  if (!result || typeof result !== 'object') return [];
  const steps = (result as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return [];
  const out: ProposalEventPayload[] = [];
  for (const step of steps) {
    const event = proposalEventOf(step);
    if (event) out.push(event);
  }
  return out;
}

/** 写工具结果里提取提案事件载荷（仅 proposal 形状；其余工具返回 null）。 */
function proposalEventOf(result: unknown): ProposalEventPayload | null {
  if (!result || typeof result !== 'object') return null;
  const proposal = (result as { proposal?: unknown }).proposal;
  if (!proposal || typeof proposal !== 'object') return null;
  const source = proposal as Record<string, unknown>;
  if (typeof source.id !== 'number' || typeof source.number !== 'string') return null;
  return {
    id: source.id,
    number: source.number,
    status: String(source.status ?? ''),
    kind: String(source.kind ?? ''),
    risk: String(source.risk ?? ''),
    title: String(source.title ?? ''),
  };
}
