/* L2 插件子进程对外方法：API 转发、健康 ping、配置通知、停止与强杀。 */
import { pluginError } from './errors.js';
import { HEALTH_TIMEOUT_MS, IPC_MAX_PAYLOAD_BYTES, STOP_GRACE_MS } from './types.js';
import { killGroup, messageSize, validateApiResponse } from './ipc-child-utils.js';
import type { ApiResponse } from './ipc-child-utils.js';
import { cleanupTimers, sendCall, waitClose } from './ipc-child-lifecycle.js';
import type { ProcessContext } from './ipc-child-context.js';
import type { PluginProcess } from './ipc-child.js';
import { cancelChildStreams } from './ipc-child-streams.js';
import type { StreamCancelReason } from './stream-frames.js';

type ApiRequest = Parameters<PluginProcess['sendApi']>[0];

async function sendApi(ctx: ProcessContext, request: ApiRequest): Promise<ApiResponse> {
  if (ctx.state.exited) throw pluginError('not_ready', { message: '插件未运行' });
  if (messageSize({ type: 'api', id: 'x', request }) > IPC_MAX_PAYLOAD_BYTES) {
    throw pluginError('invalid_params', { message: '请求体超过 IPC 上限' });
  }
  const reply = await sendCall(ctx, { type: 'api', request }, 30_000);
  if (reply.ok !== true) {
    const error = reply.error as { code?: unknown; message?: unknown } | undefined;
    throw pluginError((error?.code as never) || 'internal', {
      message: String(error?.message || '插件处理失败'),
    });
  }
  const parsed = validateApiResponse(reply.response);
  if (!parsed) throw pluginError('invalid_params', { message: '插件 API 响应格式无效' });
  return parsed;
}

async function ping(ctx: ProcessContext): Promise<boolean> {
  if (ctx.state.exited || !ctx.state.child?.connected) return false;
  try {
    const reply = await sendCall(ctx, { type: 'ping' }, HEALTH_TIMEOUT_MS);
    return reply.type === 'pong';
  } catch {
    return false;
  }
}

async function configChanged(ctx: ProcessContext): Promise<void> {
  if (ctx.state.exited || !ctx.state.child?.connected) return;
  try {
    await sendCall(ctx, { type: 'control', action: 'configChanged' }, 3000);
  } catch {
    /* live 通知失败不阻塞保存 */
  }
}

async function stopProcess(ctx: ProcessContext, graceMs = STOP_GRACE_MS): Promise<void> {
  ctx.state.stopping = true;
  cancelChildStreams(ctx, 'plugin_stop');
  if (ctx.state.exited) return;
  const started = Date.now();
  try {
    await sendCall(ctx, { type: 'control', action: 'deactivate' }, Math.min(2000, graceMs));
  } catch {
    /* deactivate 可选/失败继续回收 */
  }
  const remaining = Math.max(0, graceMs - (Date.now() - started));
  if (remaining > 0 && !ctx.state.exited) {
    try {
      ctx.state.child?.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    await waitClose(ctx, Math.min(remaining, 1500));
  }
  if (!ctx.state.exited) killGroup(ctx.state.child);
  await waitClose(ctx, 1000);
  cleanupTimers(ctx);
}

function killNow(ctx: ProcessContext, reason: StreamCancelReason = 'plugin_unavailable'): void {
  ctx.state.stopping = true;
  cancelChildStreams(ctx, reason);
  cleanupTimers(ctx);
  killGroup(ctx.state.child);
}

export function buildPluginProcess(ctx: ProcessContext): PluginProcess {
  return {
    pid: () => ctx.state.child?.pid,
    ready: ctx.ready,
    sendApi: (request) => sendApi(ctx, request),
    ping: () => ping(ctx),
    configChanged: () => configChanged(ctx),
    stop: (graceMs) => stopProcess(ctx, graceMs),
    killNow: (reason) => killNow(ctx, reason),
    cancelStreams: (reason) => cancelChildStreams(ctx, reason || 'plugin_unavailable'),
    streams: ctx.streamChannel,
    httpCapable: () => ctx.state.httpCapable,
    isAlive: () => !ctx.state.exited,
    exitReason: () => ctx.state.exitReason,
  };
}
