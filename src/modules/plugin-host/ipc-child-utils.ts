/* L2 插件子进程公共辅助：权限模型探测、进程组回收、IPC 校验与消息封包。 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  HOST_API_CALL_TIMEOUT_MS,
  HTTP_REQUEST_MAX_TIMEOUT_MS,
  IPC_MAX_PAYLOAD_BYTES,
  SUBSCRIPTIONS_IPC_MAX_PAYLOAD_BYTES,
  SUBSCRIPTIONS_WRITE_TIMEOUT_MS,
} from './types.js';
import { DEFAULT_HTTP_STREAM_TIMINGS } from './plugin-http-limits.js';
import type { PluginProcessOptions } from './ipc-child.js';

export interface ChildLike {
  pid?: number;
  stdout?: { on(event: string, listener: (chunk: unknown) => void): unknown } | null;
  stderr?: { on(event: string, listener: (chunk: unknown) => void): unknown } | null;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  kill(signal?: string): unknown;
  send?: (message: unknown, callback?: (error: Error | null) => void) => boolean;
  connected?: boolean;
}

export type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export interface ApiResponse {
  status: number;
  contentType: string;
  body: string;
}

export function runnerPath(options: PluginProcessOptions): string {
  type MetaUrl = { url?: string };
  const meta = import.meta as unknown as MetaUrl;
  const base = meta.url || import.meta.url;
  return options.runnerFile || fileURLToPath(new URL('./runner-entry.js', base));
}

export function runnerSupportPaths(runner: string): string[] {
  if (!runner.endsWith('runner-entry.js')) return [];
  const base = runner.slice(0, -'runner-entry.js'.length);
  return ['runner-http', 'runner-outbound', 'runner-common', 'runner-host'].map(
    (dir) => `${base}${dir}/runner-entry.js`,
  );
}

export function supportedPermissionModel(): boolean {
  const flags = process.allowedNodeEnvironmentFlags;
  return Boolean(flags?.has('--permission') && flags?.has('--allow-fs-read'));
}

export function runnerUsable(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export function killGroup(child: ChildLike | null): void {
  if (!child) return;
  const pid = child.pid;
  if (process.platform !== 'win32' && typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* 已退出 */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* 已退出 */
  }
}

export function readRss(pid: number | undefined): number {
  if (typeof pid !== 'number' || pid <= 0) return 0;
  try {
    const text = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(text);
    return match ? Number(match[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

export function messageSize(message: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(message), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

export function toError(code: string, message: string): Error & { code?: string } {
  const error = new Error(message) as Error & { code?: string };
  error.code = code;
  return error;
}

export function errorCodeOf(err: unknown): string {
  return String(
    (err as { extra?: { code?: unknown }; code?: unknown })?.extra?.code ||
      (err as { code?: unknown })?.code ||
      'internal',
  );
}

export const HOST_METHOD_NAME_PATTERN = /^[a-z][A-Za-z0-9.]{0,63}$/;

export function hostCallPayloadLimit(method: string): number {
  return method === 'subscriptions.create' || method === 'subscriptions.update'
    ? SUBSCRIPTIONS_IPC_MAX_PAYLOAD_BYTES
    : IPC_MAX_PAYLOAD_BYTES;
}

export function validateHostCall(data: Record<string, unknown>, size?: number): string | null {
  if (typeof data.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.id)) return 'bad id';
  if (typeof data.method !== 'string' || !HOST_METHOD_NAME_PATTERN.test(data.method))
    return 'bad method';
  const bytes = size ?? messageSize(data);
  if (bytes > hostCallPayloadLimit(data.method)) return 'payload too large';
  return null;
}

export function validateApiResponse(raw: unknown): ApiResponse | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const status = Number(record.status);
  const contentType = record.contentType;
  const body = record.body;
  if (!Number.isInteger(status) || status < 200 || status > 599) return null;
  if (contentType !== 'application/json' && contentType !== 'text/plain') return null;
  if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > 1024 * 1024) return null;
  return { status, contentType, body };
}

export function respond(child: ChildLike | null, message: Record<string, unknown>): void {
  if (!child || typeof child.send !== 'function') return;
  if (messageSize(message) > IPC_MAX_PAYLOAD_BYTES) {
    try {
      child.send({
        type: 'host-response',
        id: message.id,
        ok: false,
        error: { code: 'invalid_params', message: '响应超过 IPC 上限' },
      });
    } catch {
      /* 通道关闭 */
    }
    return;
  }
  try {
    child.send(message);
  } catch {
    /* 通道关闭 */
  }
}

export function sendLargeResponse(child: ChildLike | null, id: string, value: unknown): void {
  let json: string;
  try {
    json = JSON.stringify(value ?? null);
  } catch {
    respond(child, {
      type: 'host-response',
      id,
      ok: false,
      error: { code: 'invalid_params', message: '返回值无法序列化' },
    });
    return;
  }
  const total = Math.max(1, Math.ceil(json.length / 400_000));
  respond(child, { type: 'host-response-start', id, ok: true, total });
  for (let seq = 0; seq < total; seq += 1) {
    respond(child, {
      type: 'host-response-chunk',
      id,
      seq,
      data: json.slice(seq * 400_000, (seq + 1) * 400_000),
    });
  }
}

export function defaultTimeoutFor(method: string, httpStreamWaitMs?: number): number {
  if (method === 'http.stream') {
    return typeof httpStreamWaitMs === 'number' &&
      Number.isFinite(httpStreamWaitMs) &&
      httpStreamWaitMs > 0
      ? Math.floor(httpStreamWaitMs)
      : DEFAULT_HTTP_STREAM_TIMINGS.hostCallWaitMs;
  }
  if (method === 'http.request') return HTTP_REQUEST_MAX_TIMEOUT_MS + 1000;
  if (
    method === 'subscriptions.create' ||
    method === 'subscriptions.update' ||
    method === 'subscriptions.delete' ||
    method === 'subscriptions.triggerSync'
  ) {
    return SUBSCRIPTIONS_WRITE_TIMEOUT_MS + 1000;
  }
  return HOST_API_CALL_TIMEOUT_MS + 1000;
}

export function parseReadyCategory(message: Record<string, unknown>): string {
  const error = message.error as { code?: unknown } | undefined;
  const code = String(error?.code || 'crash');
  if (code === 'data_migration_failed' || code === 'unsupported') return code;
  return 'crash';
}
