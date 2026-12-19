/* L2 插件子进程生命周期：注册监听、启动参数、IPC 调用与关闭等待。 */
import { spawn as realSpawn } from 'node:child_process';
import { PLUGIN_HEAP_LIMIT_MB, PLUGIN_RSS_LIMIT_BYTES, START_TIMEOUT_MS } from './types.js';
import {
  killGroup,
  readRss,
  runnerSupportPaths,
  runnerUsable,
  supportedPermissionModel,
  toError,
} from './ipc-child-utils.js';
import type { ChildLike } from './ipc-child-utils.js';
import { feedChunk, notifyExit, settleStartFailure } from './ipc-child-context.js';
import { cancelChildStreams } from './ipc-child-streams.js';
import type { ProcessContext } from './ipc-child-context.js';
import { handleMessage } from './ipc-child-messages.js';

export function registerChild(ctx: ProcessContext, child: ChildLike): void {
  ctx.state.child = child;
  child.stdout?.on('data', (chunk) => feedChunk(ctx, 'stdout', chunk));
  child.stderr?.on('data', (chunk) => feedChunk(ctx, 'stderr', chunk));
  child.on('message', (message) => handleMessage(ctx, message));
  child.on('error', () => {
    if (!ctx.sawReady) settleStartFailure(ctx, 'crash', '子进程启动失败');
    notifyExit(ctx, 'crash', 'spawn_error');
  });
  child.on('exit', () => {
    ctx.state.exited = true;
    cancelChildStreams(ctx, 'plugin_unavailable');
    cleanupTimers(ctx);
    for (const pending of ctx.state.pendingCalls.values()) {
      clearTimeout(pending.timer);
      pending.reject(toError('not_ready', '插件进程已退出'));
    }
    ctx.state.pendingCalls.clear();
    if (!ctx.sawReady) {
      ctx.state.rejectReady?.(toError('crash', '插件进程提前退出'));
    }
    if (!ctx.state.stopping) notifyExit(ctx, 'crash', 'process_exit');
    for (const waiter of ctx.state.closeWaiters.splice(0)) waiter();
  });
}

function startMessageOf(ctx: ProcessContext): Record<string, unknown> {
  return {
    type: 'start',
    entry: ctx.options.entry,
    ...(typeof ctx.options.migrateFrom === 'number'
      ? { migrateFrom: ctx.options.migrateFrom, dataVersion: ctx.options.dataVersion }
      : {}),
    ...(typeof ctx.options.httpStreamCallWaitMs === 'number'
      ? { httpStreamCallWaitMs: ctx.options.httpStreamCallWaitMs }
      : {}),
  };
}

export function startChild(ctx: ProcessContext): void {
  if (!supportedPermissionModel() || !runnerUsable(ctx.runner)) {
    ctx.state.rejectReady?.(toError('internal', '权限模型不可用'));
    return;
  }
  const spawnFn = ctx.options.spawnImpl || realSpawn;
  const args = [
    '--permission',
    `--max-old-space-size=${PLUGIN_HEAP_LIMIT_MB}`,
    `--allow-fs-read=${ctx.runner}`,
    `--allow-fs-read=${ctx.options.versionDir}`,
    `--allow-fs-read=${ctx.options.dataDir}`,
    `--allow-fs-write=${ctx.options.dataDir}`,
    ...runnerSupportPaths(ctx.runner).map((file) => `--allow-fs-read=${file}`),
    ctx.runner,
  ];
  const env = {
    PLUGIN_ID: ctx.options.pluginId,
    PLUGIN_VERSION: ctx.options.version,
    PLUGIN_DATA_DIR: ctx.options.dataDir,
    PLUGIN_API_VERSION: 'host.v1',
  };
  try {
    const child = spawnFn(process.execPath, args, {
      cwd: ctx.options.dataDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
    }) as unknown as ChildLike;
    registerChild(ctx, child);
    ctx.state.timer = setTimeout(() => {
      if (!ctx.sawReady) settleStartFailure(ctx, 'start_timeout', '插件启动超时');
    }, ctx.options.startTimeoutMs ?? START_TIMEOUT_MS);
    ctx.state.timer.unref?.();
    ctx.state.rssTimer = setInterval(() => {
      if (readRss(child.pid) > PLUGIN_RSS_LIMIT_BYTES) {
        killGroup(child);
        notifyExit(ctx, 'memory_limit', 'rss_limit');
      }
    }, ctx.options.rssPollMs ?? 250);
    ctx.state.rssTimer.unref?.();
    try {
      child.send?.(startMessageOf(ctx));
    } catch {
      settleStartFailure(ctx, 'crash', '发送启动消息失败');
    }
  } catch {
    ctx.state.rejectReady?.(toError('crash', '子进程启动失败'));
  }
}

export function sendCall(
  ctx: ProcessContext,
  message: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (ctx.state.exited || !ctx.state.child?.connected) {
      reject(toError('not_ready', '插件未运行'));
      return;
    }
    const id = `h${ctx.seq}`;
    ctx.seq += 1;
    const timer = setTimeout(() => {
      ctx.state.pendingCalls.delete(id);
      reject(toError('timeout', '插件响应超时'));
    }, timeoutMs);
    timer.unref?.();
    ctx.state.pendingCalls.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    try {
      ctx.state.child.send?.({ ...message, id });
    } catch {
      ctx.state.pendingCalls.delete(id);
      clearTimeout(timer);
      reject(toError('not_ready', '发送消息失败'));
    }
  });
}

export function cleanupTimers(ctx: ProcessContext): void {
  if (ctx.state.timer) clearTimeout(ctx.state.timer);
  if (ctx.state.rssTimer) clearInterval(ctx.state.rssTimer);
  ctx.state.timer = null;
  ctx.state.rssTimer = null;
}

export function waitClose(ctx: ProcessContext, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (ctx.state.exited) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    ctx.state.closeWaiters.push(done);
  });
}
