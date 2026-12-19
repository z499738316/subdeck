/* L2 插件子进程消息分发：host-call 并发/超时/分片响应与控制/API 回包。 */
import {
  ERROR_CATEGORIES,
  IPC_MAX_CONCURRENT,
  IPC_MAX_PAYLOAD_BYTES,
  SUBSCRIPTIONS_LARGE_CONCURRENCY,
} from './types.js';
import { messageOfCategory } from './errors.js';
import {
  defaultTimeoutFor,
  errorCodeOf,
  messageSize,
  parseReadyCategory,
  respond,
  sendLargeResponse,
  validateHostCall,
} from './ipc-child-utils.js';
import { settleStartFailure } from './ipc-child-context.js';
import type { ProcessContext } from './ipc-child-context.js';
import { dispatchChildMessageStream } from './ipc-child-streams.js';

const SAFE_CHILD_ERROR_CODES = new Set<string>([
  ...ERROR_CATEGORIES,
  'invalid_params',
  'invalid_token',
  'confirmation_required',
  'data_loss_confirmation',
]);
const FIELD_PATH_PATTERN = /^(?:input(?:\.[A-Za-z][A-Za-z0-9]*)?|id|expectedRevision|params)$/;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 过滤控制字符

function safeChildFieldErrors(err: unknown): Array<{ path: string; message: string }> | undefined {
  const raw = (err as { extra?: { fieldErrors?: unknown } } | null)?.extra?.fieldErrors;
  if (!Array.isArray(raw)) return undefined;
  const fields: Array<{ path: string; message: string }> = [];
  for (const item of raw.slice(0, 20)) {
    const record = item as { path?: unknown; message?: unknown };
    const path = String(record?.path || '');
    const message = String(record?.message || '').slice(0, 200);
    if (!FIELD_PATH_PATTERN.test(path) || !message) continue;
    if (CONTROL_PATTERN.test(message) || message.includes('://')) continue;
    fields.push({ path, message });
  }
  return fields.length ? fields : undefined;
}

/** 只向插件透传白名单领域错误的安全类别与固定文案；原始异常/路径/SQL 统一映射 internal。 */
function safeChildError(err: unknown): {
  code: string;
  message: string;
  fieldErrors?: Array<{ path: string; message: string }>;
} {
  const raw = errorCodeOf(err);
  const code = SAFE_CHILD_ERROR_CODES.has(raw) ? raw : 'internal';
  const fieldErrors = code === 'invalid_params' ? safeChildFieldErrors(err) : undefined;
  return { code, message: messageOfCategory(code), ...(fieldErrors ? { fieldErrors } : {}) };
}

/** 订阅方法 IPC 超时统一按 engine_unavailable 返回；其他方法保持 internal。 */
export function hostCallTimeoutError(method: string): { code: string; message: string } {
  if (method.startsWith('subscriptions.')) {
    return { code: 'engine_unavailable', message: messageOfCategory('engine_unavailable') };
  }
  return { code: 'internal', message: '宿主 API 调用超时' };
}

function rejectHostCall(ctx: ProcessContext, id: string, code: string, message: string): void {
  respond(ctx.state.child, {
    type: 'host-response',
    id,
    ok: false,
    error: { code, message },
  });
}

function runHostCall(
  ctx: ProcessContext,
  id: string,
  method: string,
  params: unknown,
  timer: NodeJS.Timeout,
  release: () => void,
  signal: AbortSignal,
  streamId?: string,
): void {
  const meta = { channel: ctx.streamChannel, ...(streamId ? { streamId } : {}) };
  const onRejected = (err: unknown): void => {
    const active = ctx.state.pendingHost.has(id);
    clearTimeout(timer);
    ctx.state.pendingHost.delete(id);
    release();
    if (!active) return;
    respond(ctx.state.child, {
      type: 'host-response',
      id,
      ok: false,
      error: safeChildError(err),
    });
  };
  const onResolved = (value: unknown): void => {
    const active = ctx.state.pendingHost.has(id);
    clearTimeout(timer);
    ctx.state.pendingHost.delete(id);
    release();
    if (!active) return;
    const envelope = { type: 'host-response', id, ok: true, value };
    if (messageSize(envelope) <= IPC_MAX_PAYLOAD_BYTES - 4096) {
      respond(ctx.state.child, envelope);
    } else {
      sendLargeResponse(ctx.state.child, id, value);
    }
  };
  let pendingCall: Promise<unknown>;
  try {
    pendingCall = Promise.resolve(ctx.options.onHostCall(method, params, signal, meta));
  } catch (err) {
    onRejected(err);
    return;
  }
  pendingCall.then(onResolved, onRejected);
}

export function handleHostCall(ctx: ProcessContext, data: Record<string, unknown>): void {
  const id = String(data.id);
  const method = String(data.method);
  const size = messageSize(data);
  const problem = validateHostCall(data, size);
  if (problem) {
    rejectHostCall(ctx, id, 'invalid_params', 'IPC 消息非法');
    return;
  }
  if (
    ctx.state.pendingHost.has(id) ||
    ctx.seenHostIds.has(id) ||
    ctx.state.pendingHost.size >= IPC_MAX_CONCURRENT
  ) {
    rejectHostCall(ctx, id, 'rate_limited', '并发过高或重复请求');
    return;
  }
  const large =
    (method === 'subscriptions.create' || method === 'subscriptions.update') &&
    size > IPC_MAX_PAYLOAD_BYTES;
  if (large && (ctx.state.largeHostPending ?? 0) >= SUBSCRIPTIONS_LARGE_CONCURRENCY) {
    rejectHostCall(ctx, id, 'rate_limited', '并发过高或重复请求');
    return;
  }
  ctx.seenHostIds.add(id);
  if (ctx.seenHostIds.size > 5000) {
    const first = ctx.seenHostIds.values().next().value;
    if (typeof first === 'string') ctx.seenHostIds.delete(first);
  }
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    if (large) ctx.state.largeHostPending = Math.max(0, (ctx.state.largeHostPending ?? 1) - 1);
  };
  ctx.state.pendingHost.set(id, true);
  if (large) ctx.state.largeHostPending = (ctx.state.largeHostPending ?? 0) + 1;
  const controller = new AbortController();
  const timer = setTimeout(
    () => {
      if (!ctx.state.pendingHost.has(id)) return;
      ctx.state.pendingHost.delete(id);
      release();
      controller.abort();
      const timeoutError = hostCallTimeoutError(method);
      rejectHostCall(ctx, id, timeoutError.code, timeoutError.message);
    },
    defaultTimeoutFor(method, ctx.options.httpStreamCallWaitMs),
  );
  timer.unref?.();
  const streamId = typeof data.streamId === 'string' ? data.streamId : undefined;
  runHostCall(ctx, id, method, data.params, timer, release, controller.signal, streamId);
}

function handleCallReply(ctx: ProcessContext, data: Record<string, unknown>): void {
  const id = String(data.id || '');
  const pending = ctx.state.pendingCalls.get(id);
  if (!pending) return;
  ctx.state.pendingCalls.delete(id);
  clearTimeout(pending.timer);
  pending.resolve(data);
}

export function handleMessage(ctx: ProcessContext, message: unknown): void {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  const data = message as Record<string, unknown>;
  if (data.type === 'ready' && !ctx.sawReady) {
    ctx.sawReady = true;
    if (ctx.state.timer) clearTimeout(ctx.state.timer);
    ctx.state.timer = null;
    if (data.ok === true) {
      ctx.state.httpCapable = data.http === true;
      ctx.state.resolveReady?.();
    } else {
      settleStartFailure(ctx, parseReadyCategory(data), '插件启动失败');
    }
    return;
  }
  if (data.type === 'host-call') {
    handleHostCall(ctx, data);
    return;
  }
  if (data.type === 'pong') {
    handleCallReply(ctx, data);
    return;
  }
  if (data.type === 'api-response' || data.type === 'control-response') {
    handleCallReply(ctx, data);
    return;
  }
  dispatchChildMessageStream(ctx, data);
}
