/**
 * AI 工作台运行事件流客户端（批次 4，02-ui §5 / 威胁 T19-05 / T17-06）。
 *
 * 不用原生 EventSource 的理由：拿不到 HTTP 状态码——会话吊销（401）后无法区分
 * 「吊销关流」与「网络断开」，会导致无限重连（AC-13）。本实现自行读取流：
 * 同源凭据、不存储缓存、拒绝重定向、无固定超时但有基于心跳周期的空闲检测；
 * 游标以帧体 JSON 的 `seq` 为准（不采信 `id:` 行与服务端 retry 头）。
 */
import { ApiError } from '../errors';
import { apiUrl, triggerUnauthorizedHandler } from './client';

/** 与服务端 SSE_HEARTBEAT_MS 一致；连续 2 个周期无任何字节判定断开（T19-05）。 */
export const SERVER_HEARTBEAT_MS = 15_000;
export const IDLE_TIMEOUT_MS = SERVER_HEARTBEAT_MS * 2;

/** 自动重连退避序列（秒级起步），之后封顶 30 秒；连续 5 次失败转手动（02-ui §5.5）。 */
const BACKOFF_STEPS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
const BACKOFF_CAP_MS = 30_000;
const MAX_AUTO_RETRIES = 5;
/** 单帧字节上限；超限断开并整段重取（T17-06）。 */
export const MAX_FRAME_BYTES = 256 * 1024;
/** 未应用帧缓冲上限（回放洪峰兜底），超限断开整段重取。 */
const MAX_PENDING_FRAMES = 2_000;

/** 九类事件类型（与服务端 EVENT_TYPES 逐字一致；S4 裁决：9 类为准）。 */
export const EVENT_TYPES = [
  'run.started',
  'run.round',
  'tool.call.started',
  'tool.call.finished',
  'message.delta',
  'clarification',
  'run.status',
  'run.done',
  'proposal.created',
] as const;
export type WorkbenchEventType = (typeof EVENT_TYPES)[number];
const KNOWN_TYPES = new Set<string>(EVENT_TYPES);

/** 严格校验后的帧体：恰 {seq,type,at,data} 四字段（T17-06 形状门）。 */
export interface StreamFrame {
  seq: number;
  type: WorkbenchEventType;
  at: number;
  data: Record<string, unknown>;
}

export type ConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'retry-exhausted'
  | 'resync'
  | 'degraded'
  | 'expired';

export interface StreamHandlers {
  onFrame(frames: StreamFrame[]): void;
  onPhase(phase: ConnectionPhase): void;
  /** 重连成功且补到了事件：状态行显示「连接恢复」后在事件应用时移除。 */
  onResume(): void;
  /** 游标失配（409）：调用方整段重取并从头回放。 */
  onCursorExpired(): void;
  /** 连接数超限（429）：降级轮询，不再重试连接。 */
  onStreamLimit(): void;
}

export interface StreamSession {
  /** 手动重连（重连失败态按钮）：重试计数清零。 */
  reconnect(): void;
  /** 用户主动停止（发送→停止切换后运行终止也走这里）。 */
  stop(): void;
  /** 释放全部定时器与连接（切换会话/卸载，R5）。 */
  dispose(): void;
}

/** 路径参数守卫与 client.ts 同款：只允许正整数（地址参数 T22-04）。 */
function assertRunId(runId: number): void {
  if (!Number.isInteger(runId) || runId < 1) {
    throw new ApiError({ message: '请求路径参数无效', status: 0, code: 'invalid_path_param' });
  }
}

/** 帧体形状校验：四字段、seq 正整数、type 已知、data 为对象；不合规返回 null（丢帧计数）。 */
export function parseFrameData(text: string): StreamFrame | null {
  if (text.length > MAX_FRAME_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.join(',') !== 'at,data,seq,type') return null;
  const { seq, type, at, data } = record;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return null;
  if (typeof type !== 'string' || !KNOWN_TYPES.has(type)) return null;
  if (typeof at !== 'number' || !Number.isInteger(at) || at < 0) return null;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  return { seq, type: type as WorkbenchEventType, at, data: data as Record<string, unknown> };
}

interface RawFrame {
  id: string | null;
  event: string | null;
  dataLines: string[];
}

/** 解析一个 SSE 块（以空行分隔）；注释行与空行忽略。 */
function parseSseBlock(block: string): RawFrame | null {
  let id: string | null = null;
  let event: string | null = null;
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;
    if (line.startsWith('id:')) id = line.slice(3).trim();
    else if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  return { id, event, dataLines };
}

/** 解析缓冲区里已完整接收的 SSE 块；返回消耗字节数与帧列表（T17-06：半截帧留在缓冲）。 */
export function parseSseBuffer(buffer: string): {
  frames: StreamFrame[];
  consumed: number;
  invalid: number;
} {
  const frames: StreamFrame[] = [];
  let invalid = 0;
  let consumed = 0;
  let start = 0;
  for (;;) {
    const boundary = buffer.indexOf('\n\n', start);
    if (boundary < 0) break;
    const block = buffer.slice(start, boundary);
    start = boundary + 2;
    consumed = start;
    const raw = parseSseBlock(block);
    if (!raw) continue;
    const frame = parseFrameData(raw.dataLines.join('\n'));
    if (frame) frames.push(frame);
    else invalid += 1;
  }
  return { frames, consumed, invalid };
}

/** 流会话内部状态。 */
interface SessionState {
  cursor: number;
  retries: number;
  runId: number;
  handlers: StreamHandlers;
  controller: AbortController | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  idleSinceLastByte: boolean;
  finished: boolean;
  unauthorized: boolean;
  degraded: boolean;
  disposed: boolean;
  invalidateResume: ReturnType<typeof setTimeout> | null;
}

/** 判定是否为认证/授权失败（先置失效标志再调用全局入口，T19-03）。 */
function handleAuthFailure(state: SessionState, status: number): boolean {
  if (status !== 401 && status !== 403) return false;
  state.unauthorized = true;
  state.finished = true;
  if (status === 401) triggerUnauthorizedHandler();
  return true;
}

/** 单次连接（附着或重连共用）：读流直到断开或终态。 */
async function connectOnce(state: SessionState): Promise<void> {
  assertRunId(state.runId);
  const controller = new AbortController();
  state.controller = controller;
  const after = state.cursor > 0 ? state.cursor : 0;
  const url = `${apiUrl('aiWorkbenchRunEvents', { id: state.runId })}${after > 0 ? `?after=${after}` : ''}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
  } catch {
    // 网络失败（含 redirect:'error' 的重定向拒绝）：走重连退避。
    state.controller = null;
    scheduleRetry(state);
    return;
  }
  if (response.status === 409) {
    state.controller = null;
    state.handlers.onPhase('resync');
    state.handlers.onCursorExpired();
    return;
  }
  if (response.status === 429) {
    state.controller = null;
    state.degraded = true;
    state.handlers.onPhase('degraded');
    state.handlers.onStreamLimit();
    return;
  }
  if (handleAuthFailure(state, response.status)) {
    state.controller = null;
    return;
  }
  if (!response.ok || !response.body) {
    state.controller = null;
    scheduleRetry(state);
    return;
  }
  // 连接建立并读到响应头：转入正常态。
  state.retries = 0;
  state.handlers.onPhase('open');
  state.handlers.onResume();
  state.invalidateResume = setTimeout(() => state.handlers.onResume(), 2_000);
  void readBody(state, response);
}

/** 单个字节块的处理结果：buffer 为剩余缓冲；overflow 缓冲失控；stop 终止读取。 */
interface BufferChunkResult {
  buffer: string;
  overflow: boolean;
  stop: boolean;
}

/** 处理单次读到的字节块：解码、解析完整 SSE 块并应用帧；不合规帧丢弃并计数（T17-06）。 */
function handleBufferChunk(
  state: SessionState,
  buffer: string,
  chunk: Uint8Array,
  decoder: TextDecoder,
): BufferChunkResult {
  let next = buffer + decoder.decode(chunk, { stream: true });
  if (next.length > MAX_FRAME_BYTES * 4) {
    // 缓冲失控：断开整段重取（T17-06）。
    return { buffer: next, overflow: true, stop: true };
  }
  const parsed = parseSseBuffer(next);
  next = next.slice(parsed.consumed);
  let pending: StreamFrame[] = [];
  // 不合规帧丢弃并计数（parsed.invalid），不渲染原文（T17-06）。
  for (const frame of parsed.frames) {
    if (state.finished) return { buffer: next, overflow: false, stop: true }; // run.done 之后忽略同一流的后续帧
    if (frame.seq <= state.cursor) continue; // R1 不重
    if (frame.seq !== state.cursor + 1) {
      // R2 跳号：游标失配，整段重取。
      state.handlers.onPhase('resync');
      state.handlers.onCursorExpired();
      return { buffer: next, overflow: false, stop: true };
    }
    state.cursor = frame.seq;
    pending.push(frame);
    if (frame.type === 'run.done') state.finished = true;
    if (pending.length >= MAX_PENDING_FRAMES) {
      state.handlers.onFrame(pending);
      pending = [];
    }
  }
  if (pending.length > 0) {
    state.handlers.onFrame(pending);
  }
  return { buffer: next, overflow: false, stop: false };
}

/** 逐块读取响应体；空闲检测与帧解析都在这里。 */
async function readBody(state: SessionState, response: Response): Promise<void> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const armIdle = (): void => {
    if (state.idleTimer !== null) clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      // 空闲超时：视为断开，走重连（服务端半死连接）。
      try {
        void reader.cancel();
      } catch {
        /* 已关闭 */
      }
    }, IDLE_TIMEOUT_MS);
  };
  armIdle();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdle();
      const result = handleBufferChunk(state, buffer, value, decoder);
      buffer = result.buffer;
      if (result.overflow) {
        // 缓冲失控：断开整段重取（T17-06）。
        void reader.cancel();
        break;
      }
      if (result.stop) return;
    }
  } catch {
    /* 读取中断（主动取消或网络断开） */
  } finally {
    if (state.idleTimer !== null) {
      clearTimeout(state.idleTimer);
      state.idleTimer = null;
    }
  }
  state.controller = null;
  if (state.disposed || state.unauthorized || state.degraded) return;
  if (state.finished) {
    // 正常终态：服务端已关流，不再重连。
    state.handlers.onPhase('idle');
    return;
  }
  scheduleRetry(state);
}

/** 重连退避调度：连续 MAX_AUTO_RETRIES 次失败转手动。 */
function scheduleRetry(state: SessionState): void {
  if (state.disposed || state.unauthorized || state.degraded || state.finished) return;
  state.retries += 1;
  if (state.retries > MAX_AUTO_RETRIES) {
    state.handlers.onPhase('retry-exhausted');
    return;
  }
  const step = BACKOFF_STEPS_MS[Math.min(state.retries - 1, BACKOFF_STEPS_MS.length - 1)];
  const delay = Math.min(step, BACKOFF_CAP_MS);
  state.handlers.onPhase('reconnecting');
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    void connectOnce(state);
  }, delay);
}

/** 附着一条运行事件流（02-ui §5.4：首次从 0 回放、重连带游标续接）。 */
export function attachRunStream(
  runId: number,
  handlers: StreamHandlers,
  cursor = 0,
): StreamSession {
  const state: SessionState = {
    cursor,
    retries: 0,
    runId,
    handlers,
    controller: null,
    idleTimer: null,
    retryTimer: null,
    idleSinceLastByte: true,
    finished: false,
    unauthorized: false,
    degraded: false,
    disposed: false,
    invalidateResume: null,
  };
  handlers.onPhase(cursor > 0 ? 'reconnecting' : 'connecting');
  void connectOnce(state);
  return {
    reconnect() {
      if (state.disposed || state.unauthorized) return;
      state.retries = 0;
      if (state.retryTimer !== null) {
        clearTimeout(state.retryTimer);
        state.retryTimer = null;
      }
      handlers.onPhase('connecting');
      void connectOnce(state);
    },
    stop() {
      state.finished = true;
      state.controller?.abort();
    },
    dispose() {
      state.disposed = true;
      state.finished = true;
      state.controller?.abort();
      state.controller = null;
      if (state.idleTimer !== null) clearTimeout(state.idleTimer);
      if (state.retryTimer !== null) clearTimeout(state.retryTimer);
      if (state.invalidateResume !== null) clearTimeout(state.invalidateResume);
      state.idleTimer = null;
      state.retryTimer = null;
      state.invalidateResume = null;
    },
  };
}
