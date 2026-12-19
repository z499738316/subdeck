/* L2 插件子进程运行上下文与生命周期状态。 */
import type { PluginProcessOptions } from './ipc-child.js';
import { killGroup, runnerPath, toError } from './ipc-child-utils.js';
import type { ChildLike, PendingCall } from './ipc-child-utils.js';
import { createChildStreamChannel } from './ipc-child-streams.js';
import type { StreamChannel, StreamFrameHandler } from './stream-frames.js';

export interface ProcessState {
  child: ChildLike | null;
  startedAt: number;
  readyResolved: boolean;
  resolveReady: (() => void) | null;
  rejectReady: ((error: Error) => void) | null;
  stopping: boolean;
  exited: boolean;
  exitReason: string | null;
  pendingHost: Map<string, true>;
  largeHostPending: number;
  pendingCalls: Map<string, PendingCall>;
  pendingChunks: Map<string, { parts: string[]; total: number }>;
  streams: Map<string, StreamFrameHandler>;
  httpCapable: boolean | null;
  timer: NodeJS.Timeout | null;
  rssTimer: NodeJS.Timeout | null;
  closeWaiters: Array<() => void>;
}

export interface ProcessContext {
  options: PluginProcessOptions;
  runner: string;
  state: ProcessState;
  ready: Promise<void>;
  seq: number;
  sawReady: boolean;
  exitNotified: boolean;
  seenHostIds: Set<string>;
  streamChannel: StreamChannel;
}

export function createProcessContext(options: PluginProcessOptions): ProcessContext {
  const state: ProcessState = {
    child: null,
    startedAt: (options.clock || Date.now)(),
    readyResolved: false,
    resolveReady: null,
    rejectReady: null,
    stopping: false,
    exited: false,
    exitReason: null,
    pendingHost: new Map(),
    largeHostPending: 0,
    pendingCalls: new Map(),
    pendingChunks: new Map(),
    streams: new Map(),
    httpCapable: null,
    timer: null,
    rssTimer: null,
    closeWaiters: [],
  };
  let readySettled = false;
  const ready = new Promise<void>((resolve, reject) => {
    state.resolveReady = () => {
      if (readySettled) return;
      readySettled = true;
      resolve();
    };
    state.rejectReady = (error: Error) => {
      if (readySettled) return;
      readySettled = true;
      reject(error);
    };
  });
  const ctx: ProcessContext = {
    options,
    runner: runnerPath(options),
    state,
    ready,
    seq: 1,
    sawReady: false,
    exitNotified: false,
    seenHostIds: new Set<string>(),
    streamChannel: null as unknown as StreamChannel,
  };
  ctx.streamChannel = createChildStreamChannel(ctx);
  return ctx;
}

export function notifyExit(
  ctx: ProcessContext,
  category: 'crash' | 'memory_limit',
  detail: string,
): void {
  if (ctx.exitNotified) return;
  ctx.exitNotified = true;
  ctx.state.exitReason = category;
  for (const waiter of ctx.state.closeWaiters.splice(0)) waiter();
  if (!ctx.state.stopping) ctx.options.onExit(category, detail);
}

export function settleStartFailure(ctx: ProcessContext, category: string, message: string): void {
  ctx.state.rejectReady?.(toError(category, message));
  killGroup(ctx.state.child);
}

export function feedChunk(ctx: ProcessContext, source: 'stdout' | 'stderr', chunk: unknown): void {
  if (Buffer.isBuffer(chunk)) ctx.options.onLog(source, chunk);
  else if (typeof chunk === 'string') ctx.options.onLog(source, Buffer.from(chunk));
}
