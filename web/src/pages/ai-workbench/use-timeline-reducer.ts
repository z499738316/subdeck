/**
 * 事件 → 进行中运行派生状态的纯函数归约器（批次 4，02-ui §5.2）。
 * 事件流是进行中运行的唯一事实来源；规则 R1 不重 / R2 不丢（跳号交上层整段重取）/
 * R3 回放静默 / R4 终态收敛由调用方触发 / R5 整体丢弃。
 */
import type { StreamFrame } from '@/lib/api/event-stream';

export interface ToolRow {
  seq: number;
  call: number;
  tool: string;
  argSummary: string;
  ok: boolean | null;
  resultSummary: string;
  durationMs: number;
  failure: string | null;
  /** 来源：SSE 取事件 data.source（缺失为 null）；外部调用为 'external-mcp'。 */
  source: string | null;
  /** 结果形状摘要：SSE 取 tool.call.finished 的 data.summary（对象）；否则 null。 */
  shape: Record<string, unknown> | null;
}

export interface LiveRunState {
  runId: number;
  cursor: number;
  /** 回放期间为真：不产生播报。 */
  replaying: boolean;
  rounds: number;
  roundsLimit: number;
  toolRows: ToolRow[];
  text: string;
  /** 终态（run.done 已应用）。 */
  finished: boolean;
  finalStatus: string | null;
}

export interface TimelineAction {
  type: 'frames';
  frames: StreamFrame[];
  runId: number;
}

export function initialLiveRun(runId: number): LiveRunState {
  return {
    runId,
    cursor: 0,
    replaying: true,
    rounds: 0,
    roundsLimit: 0,
    toolRows: [],
    text: '',
    finished: false,
    finalStatus: null,
  };
}

/** 工具行的参数摘要：只取事件载荷的标量字段拼接（T17-06：不渲染原始结构）。 */
function argSummaryOf(data: Record<string, unknown>): string {
  const summary = data.summary ?? data.argsSummary;
  return typeof summary === 'string' ? summary : '';
}

function resultSummaryOf(data: Record<string, unknown>): string {
  const hint = data.hint ?? data.resultSummary;
  return typeof hint === 'string' ? hint : '';
}

function sourceOf(data: Record<string, unknown>): string | null {
  return typeof data.source === 'string' ? data.source : null;
}

function shapeOf(data: Record<string, unknown>): Record<string, unknown> | null {
  const summary = data.summary;
  return summary && typeof summary === 'object' && !Array.isArray(summary)
    ? (summary as Record<string, unknown>)
    : null;
}

/** 纯归约：应用一批帧；返回新状态与需播报的事件文本列表（回放期间为空，R3）。 */
export function reduceTimeline(
  state: LiveRunState,
  action: TimelineAction,
): { state: LiveRunState; announcements: Array<{ text: string; urgent: boolean }> } {
  const announcements: Array<{ text: string; urgent: boolean }> = [];
  let next = state;
  for (const frame of action.frames) {
    // R1 不重 / R2 不丢：跳号交上层整段重取，本帧不应用。
    if (frame.seq <= next.cursor) continue;
    if (frame.seq !== next.cursor + 1) break;
    next = applyFrame(next, frame, next.replaying ? null : announcements);
  }
  return { state: next, announcements };
}

/** 工具行应用（started）：追加进行中行。 */
function applyToolStarted(
  state: LiveRunState,
  seq: number,
  d: Record<string, unknown>,
): LiveRunState {
  const row: ToolRow = {
    seq,
    call: numberOf(d.call),
    tool: String(d.tool ?? ''),
    argSummary: argSummaryOf(d),
    ok: null,
    resultSummary: '',
    durationMs: 0,
    failure: null,
    source: sourceOf(d),
    shape: null,
  };
  return { ...state, cursor: seq, toolRows: [...state.toolRows, row] };
}

/** 工具行应用（finished）：就地更新首个匹配的进行中行。 */
function applyToolFinished(
  state: LiveRunState,
  seq: number,
  d: Record<string, unknown>,
): LiveRunState {
  const call = numberOf(d.call);
  const toolRows = state.toolRows.map((row) =>
    row.call === call && row.ok === null
      ? {
          ...row,
          ok: d.ok === true,
          resultSummary: resultSummaryOf(d),
          durationMs: numberOf(d.durationMs),
          failure: typeof d.failure === 'string' ? d.failure : null,
          source: sourceOf(d) ?? row.source,
          shape: shapeOf(d),
        }
      : row,
  );
  return { ...state, cursor: seq, toolRows };
}

/** 终态应用（run.done）：收敛 finished 与最终状态；非完成播报（R3 之外的超限/停止）。 */
function applyRunDone(
  state: LiveRunState,
  seq: number,
  d: Record<string, unknown>,
  announce: Array<{ text: string; urgent: boolean }> | null,
): LiveRunState {
  if (announce) {
    const status = String(d.status ?? '');
    if (status !== 'completed') {
      announce.push({
        text: status === 'budget_exceeded' ? '到达上限，运行停止' : '运行停止',
        urgent: true,
      });
    }
  }
  return {
    ...state,
    cursor: seq,
    finished: true,
    finalStatus: typeof d.status === 'string' ? d.status : state.finalStatus,
  };
}

function applyFrame(
  state: LiveRunState,
  frame: StreamFrame,
  announce: Array<{ text: string; urgent: boolean }> | null,
): LiveRunState {
  const d = frame.data;
  const seq = frame.seq;
  switch (frame.type) {
    case 'run.started':
      return { ...state, cursor: seq, roundsLimit: numberOf(d.roundsLimit) };
    case 'run.round':
      return {
        ...state,
        cursor: seq,
        rounds: numberOf(d.round),
        roundsLimit: numberOf(d.roundsLimit),
      };
    case 'tool.call.started':
      return applyToolStarted(state, seq, d);
    case 'tool.call.finished':
      return applyToolFinished(state, seq, d);
    case 'message.delta': {
      const delta = typeof d.delta === 'string' ? d.delta : '';
      return { ...state, cursor: seq, text: state.text + delta };
    }
    case 'clarification':
      return { ...state, cursor: seq };
    case 'run.status':
      return {
        ...state,
        cursor: seq,
        finalStatus: typeof d.status === 'string' ? d.status : state.finalStatus,
      };
    case 'proposal.created':
      return { ...state, cursor: seq };
    case 'run.done':
      return applyRunDone(state, seq, d, announce);
    default:
      return { ...state, cursor: seq };
  }
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
