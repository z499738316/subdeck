/*
 * AI 网关请求生命周期里程碑（供 499 访问日志补充排障上下文）。
 *
 * 只在内存里累计阶段、上游尝试次数、最后一次上游响应状态、候选序号与首字节
 * 耗时；客户端断开时由 src/logs.js 的 trackAccess finalize 通过注入的
 * snapshot() 读取。这里不接触请求/响应体、鉴权头、上游地址或错误报文。
 *
 * AsyncLocalStorage 让 fetch 层与流式指标层无需逐层透传 tracker；不在网关
 * 请求上下文里的调用（管理端测试连接、单测直连）拿到 null 时全部 no-op。
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { nonNegInt } from '../../infra/access-log-detail.js';
import { activeAttributionTracker } from './attribution-tracker.js';

export const ABORT_STAGES = Object.freeze({
  preUpstream: 'pre_upstream',
  awaitingUpstreamHeaders: 'awaiting_upstream_headers',
  upstreamResponded: 'upstream_responded',
  streaming: 'streaming',
  writingResponse: 'writing_response',
  unknown: 'unknown',
});

interface TrackerState {
  stage: string;
  attempts: number;
  upstreamStatus: number;
  candidateIndex: number;
  pendingCandidateIndex: number;
  firstByteMs: number;
  firstDataSeen: boolean;
}

interface SnapshotOptions {
  clientStarted?: boolean;
  isStream?: boolean;
}

/** 密钥标识观测 seam：只持有 { id, name } 两个字段。 */
interface UpstreamKeyInfo {
  id?: unknown;
  name?: unknown;
}

interface AbortTrackerOptions {
  onCandidate?: ((context: unknown) => void) | null;
  onUpstreamKey?: ((key: UpstreamKeyInfo) => void) | null;
}

interface CandidateSelection {
  candidateIndex?: unknown;
  model?: unknown;
  upstreamModel?: unknown;
  resource?: unknown;
  protocol?: unknown;
  endpointType?: unknown;
  includeEndpointType?: unknown;
  targetType?: unknown;
  mode?: unknown;
  priority?: unknown;
  weight?: unknown;
}

const trackerStorage = new AsyncLocalStorage<AbortTracker>();

/**
 * 0–999 只适用于新增的 3 个 abort_* 计数；first_byte_ms 是既有列，口径为
 * 非负整数毫秒（不截断），不能复用这里的上限。
 */
function clampCount(value: unknown) {
  return Math.min(999, Math.max(0, Math.round(Number(value) || 0)));
}

/**
 * 断开时快照：客户端已开始写响应时以客户端阶段覆盖（此后本就不会回退）；
 * 没有实际上游请求却出现等待/响应阶段视为里程碑矛盾，按 unknown 处理。
 */
function snapshotOf(
  state: TrackerState,
  { clientStarted = false, isStream = false }: SnapshotOptions = {},
) {
  let stage = state.stage || ABORT_STAGES.unknown;
  if (state.attempts === 0 && stage !== ABORT_STAGES.preUpstream) {
    stage = ABORT_STAGES.unknown;
  }
  if (clientStarted) {
    stage = isStream ? ABORT_STAGES.streaming : ABORT_STAGES.writingResponse;
  }
  return {
    stage,
    upstreamStatus: clampCount(state.upstreamStatus),
    candidateIndex: clampCount(state.candidateIndex),
    attempts: clampCount(state.attempts),
    firstByteMs: nonNegInt(state.firstByteMs),
  };
}

/** 密钥标识观测只收 { id, name }；观测失败不能影响网关响应与状态码。 */
function notifyUpstreamKey(onUpstreamKey: unknown, key: UpstreamKeyInfo | null | undefined) {
  if (!key || typeof onUpstreamKey !== 'function') return;
  try {
    onUpstreamKey({ id: key.id, name: key.name });
  } catch {
    /* 访问日志观测失败不能影响网关请求 */
  }
}

/**
 * 每个网关请求一个 tracker。onCandidate 在候选真正被选中时回调一次（写入
 * model/资源归属）；里程碑方法都只做内存累加，不写日志、不序列化。
 */
export function createAbortTracker({
  onCandidate = null,
  onUpstreamKey = null,
}: AbortTrackerOptions = {}) {
  const state: TrackerState = {
    stage: '',
    attempts: 0,
    upstreamStatus: 0,
    candidateIndex: 0,
    pendingCandidateIndex: 0,
    firstByteMs: 0,
    firstDataSeen: false,
  };

  return {
    /** 进入网关即建立起点；之后阶段只前移，重复调用保持第一个里程碑。 */
    enter() {
      if (!state.stage) state.stage = ABORT_STAGES.preUpstream;
    },
    /**
     * 候选被选中准备发起请求：立即补 model/资源归属（失败/断开行也能看到），
     * 候选序号先挂起，真正发出 HTTP 请求时才计入 candidateIndex。
     */
    candidateSelected(index: unknown, context: unknown = null) {
      state.pendingCandidateIndex = clampCount(index);
      if (!state.pendingCandidateIndex || typeof onCandidate !== 'function') return;
      try {
        onCandidate(context || {});
      } catch {
        /* 访问日志观测失败不能影响网关请求 */
      }
    },
    /** 每次真正发出上游请求前记录本次密钥标识。 */
    upstreamKeySelected(key: UpstreamKeyInfo | null | undefined) {
      notifyUpstreamKey(onUpstreamKey, key);
    },
    /** 每次实际发起上游 HTTP 请求（含同模型多 key 轮换与 thinking 重试）。 */
    upstreamRequestSent() {
      state.attempts = clampCount(state.attempts + 1);
      if (state.pendingCandidateIndex) state.candidateIndex = state.pendingCandidateIndex;
      state.stage = ABORT_STAGES.awaitingUpstreamHeaders;
    },
    /** 收到上游响应头（成功或失败都算）；状态跨新尝试保留，不清零。 */
    upstreamHeadersReceived(status: unknown) {
      const code = Math.round(Number(status) || 0);
      if (code > 0) state.upstreamStatus = Math.min(999, code);
      state.stage = ABORT_STAGES.upstreamResponded;
    },
    /** 首次观测到上游数据（首帧或完整响应体）的耗时，只记第一次。 */
    upstreamFirstData(firstByteMs: unknown) {
      if (state.firstDataSeen) return;
      state.firstDataSeen = true;
      state.firstByteMs = nonNegInt(firstByteMs);
    },
    snapshot(observed?: SnapshotOptions) {
      return snapshotOf(state, observed);
    },
  };
}

type AbortTracker = ReturnType<typeof createAbortTracker>;

export function runWithAbortTracker(tracker: AbortTracker, run: () => unknown) {
  return trackerStorage.run(tracker, run);
}

/** 当前请求的 tracker；不在 AI 网关请求上下文时返回 null。 */
export function activeAbortTracker() {
  return trackerStorage.getStore() || null;
}

/** 候选选中时的统一入口：把候选信息交给 tracker 的 onCandidate 写入上下文。 */
export function markCandidateSelected(tracker: AbortTracker | null, selection: CandidateSelection) {
  try {
    activeAttributionTracker()?.candidateSelected(selection as never);
  } catch {
    /* 归因采集失败不影响请求 */
  }
  if (!tracker) return;
  tracker.candidateSelected(selection.candidateIndex, {
    model: selection.model,
    upstreamModel: selection.upstreamModel || '',
    resource: selection.resource,
    protocol: selection.protocol,
    endpointType: selection.endpointType,
    includeEndpointType: selection.includeEndpointType !== false,
    targetType: selection.targetType || '',
    mode: selection.mode || '',
    priority: selection.priority,
    weight: selection.weight,
  });
}
