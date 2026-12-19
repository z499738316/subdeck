/* 子进程侧流式帧注册表与分发：会话隔离、帧大小上限、进程退出/停止统一中止。 */
import { STREAM_MAX_FRAME_BYTES } from './plugin-http-limits.js';
import { isStreamFrameType, isValidStreamId, streamFrameBytes } from './stream-frames.js';
import type { StreamCancelReason, StreamChannel, StreamFrameHandler } from './stream-frames.js';
import type { ProcessContext } from './ipc-child-context.js';

const MAX_STREAMS = 512;

function notifyProtocolError(handler: StreamFrameHandler, detail: string): void {
  try {
    if (handler.onProtocolError) handler.onProtocolError(detail);
    else handler.onAbort('plugin_unavailable');
  } catch {
    /* 会话清理失败不影响其他会话 */
  }
}

export function createChildStreamChannel(ctx: ProcessContext): StreamChannel {
  return {
    register(streamId, handler) {
      if (!isValidStreamId(streamId) || ctx.state.streams.has(streamId)) return false;
      if (ctx.state.streams.size >= MAX_STREAMS) return false;
      if (ctx.state.exited) return false;
      ctx.state.streams.set(streamId, handler);
      return true;
    },
    unregister(streamId) {
      ctx.state.streams.delete(streamId);
    },
    send(frame) {
      if (ctx.state.exited || !ctx.state.child?.connected) return false;
      if (streamFrameBytes(frame) > STREAM_MAX_FRAME_BYTES) return false;
      try {
        ctx.state.child.send?.(frame);
        return true;
      } catch {
        return false;
      }
    },
    isAlive() {
      return !ctx.state.exited && Boolean(ctx.state.child?.connected);
    },
  };
}

export function handleChildStreamFrame(ctx: ProcessContext, data: Record<string, unknown>): void {
  const sessionId = data.sessionId;
  if (!isValidStreamId(sessionId)) return;
  const handler = ctx.state.streams.get(sessionId);
  if (!handler) return;
  if (streamFrameBytes(data) > STREAM_MAX_FRAME_BYTES) {
    notifyProtocolError(handler, 'frame_too_large');
    return;
  }
  const type = String(data.type || '');
  const expectedPrefix = handler.kind === 'http' ? 'http-stream-' : 'outbound-stream-';
  if (!type.startsWith(expectedPrefix)) {
    notifyProtocolError(handler, 'unexpected_frame_type');
    return;
  }
  try {
    handler.onFrame(data);
  } catch {
    notifyProtocolError(handler, 'frame_handler_failed');
  }
}

export function cancelChildStreams(ctx: ProcessContext, reason: StreamCancelReason): void {
  const handlers = [...ctx.state.streams.values()];
  ctx.state.streams.clear();
  for (const handler of handlers) {
    try {
      handler.onAbort(reason);
    } catch {
      /* 单会话清理失败不影响其他会话 */
    }
  }
}

export function dispatchChildMessageStream(
  ctx: ProcessContext,
  data: Record<string, unknown>,
): boolean {
  const type = typeof data.type === 'string' ? data.type : '';
  if (!isStreamFrameType(type)) return false;
  handleChildStreamFrame(ctx, data);
  return true;
}
