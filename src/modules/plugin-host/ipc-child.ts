/* L2 单个插件子进程：Node 权限模型 spawn、IPC 白名单通道、输出捕获、RSS 监控与进程组回收。 */
import type { spawn as realSpawn } from 'node:child_process';
import type { PluginPermissions } from './types.js';
import type { StreamCancelReason, StreamChannel } from './stream-frames.js';
import { createProcessContext } from './ipc-child-context.js';
import { startChild } from './ipc-child-lifecycle.js';
import { buildPluginProcess } from './ipc-child-process.js';

type SpawnImpl = typeof realSpawn;

export interface PluginProcessOptions {
  pluginId: string;
  version: string;
  permissions: PluginPermissions;
  versionDir: string;
  dataDir: string;
  entry: string;
  migrateFrom?: number | null;
  dataVersion: number;
  spawnImpl?: SpawnImpl;
  clock?: () => number;
  runnerFile?: string;
  startTimeoutMs?: number;
  rssPollMs?: number;
  httpStreamCallWaitMs?: number;
  onHostCall: (
    method: string,
    params: unknown,
    signal?: AbortSignal,
    meta?: { streamId?: string; channel: StreamChannel },
  ) => Promise<unknown>;
  onLog: (source: 'stdout' | 'stderr', chunk: Buffer) => void;
  onExit: (category: 'crash' | 'memory_limit', detail: string) => void;
}

export interface PluginProcess {
  pid(): number | undefined;
  ready: Promise<void>;
  sendApi(request: {
    method: string;
    path: string;
    query: Record<string, unknown>;
    headers: Record<string, string>;
    body: string;
    contentType: string;
  }): Promise<{ status: number; contentType: string; body: string }>;
  ping(): Promise<boolean>;
  configChanged(): Promise<void>;
  stop(graceMs?: number): Promise<void>;
  killNow(reason?: StreamCancelReason): void;
  cancelStreams(reason?: StreamCancelReason): void;
  streams: StreamChannel;
  httpCapable(): boolean | null;
  isAlive(): boolean;
  exitReason(): string | null;
}

export type { ApiResponse } from './ipc-child-utils.js';

export function spawnPluginProcess(options: PluginProcessOptions): PluginProcess {
  const ctx = createProcessContext(options);
  startChild(ctx);
  return buildPluginProcess(ctx);
}
