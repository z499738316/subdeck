/*
 * TCP 探测（R-08）：连接已校验 IP，建立后立即关闭；不发送/读取任何字节，
 * 不做 TLS/协议探测/banner 读取。deps: { resolver, netConnect, now, timeoutMs }。
 */
import net from 'node:net';
import { classifyError, parseTcpTarget, revalidateTarget } from './validation.js';

export interface ProbeResult {
  ok: boolean;
  responseMs: number | null;
  errorType: string;
  httpStatus: number;
  certExpiresAt: string | null;
  redirects: number;
}

interface ProbeTcpOptions {
  timeoutMs?: number;
  deps?: Record<string, unknown>;
  signal?: AbortSignal | null;
  [key: string]: unknown;
}

interface SocketLike {
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  destroy(): void;
}

interface ConnectOptions {
  host: string;
  port: number;
  family: unknown;
}

type NetConnectFn = (options: ConnectOptions) => SocketLike;

interface ConnectInput {
  address: string;
  port: number;
  timeout: number;
  deps: Record<string, unknown>;
  signal?: AbortSignal | null;
}

function nowMs(deps: Record<string, unknown> | null | undefined): number {
  return typeof deps?.now === 'function' ? (deps.now as () => number)() : Date.now();
}

function failure(errorType: string): ProbeResult {
  return {
    ok: false,
    responseMs: null,
    errorType,
    httpStatus: 0,
    certExpiresAt: null,
    redirects: 0,
  };
}

function connectOnce({
  address,
  port,
  timeout,
  deps,
  signal = null,
}: ConnectInput): Promise<ProbeResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(failure('aborted'));
      return;
    }
    // 边界：注入 netConnect 为兼容 net.connect 的桩；base 直接调用真值注入。
    const connect = (deps.netConnect || net.connect) as NetConnectFn;
    const started = nowMs(deps);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let socket: SocketLike | null = null;
    const onAbort = (): void => finish(failure('aborted'));
    const finish = (value: ProbeResult): void => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        /* ignore */
      }
      resolve(value);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(failure('timeout')), Math.max(1, timeout));
    if (typeof timer.unref === 'function') timer.unref();
    try {
      socket = connect({ host: address, port, family: deps.family });
      socket.once('connect', () => {
        const responseMs = Math.max(0, Math.round(nowMs(deps) - started));
        finish({
          ok: true,
          responseMs,
          errorType: '',
          httpStatus: 0,
          certExpiresAt: null,
          redirects: 0,
        });
      });
      socket.once('error', (err) => finish(failure(classifyError(err))));
      socket.once('close', () => finish(failure('reset')));
    } catch (err) {
      finish(failure(classifyError(err)));
    }
  });
}

export async function probeTcp(
  target: unknown,
  options: Record<string, unknown> = {},
): Promise<ProbeResult> {
  // 边界：调用方选项为 plain object（{timeoutMs, deps}）；字段按既有默认值读取。
  const opts = options as ProbeTcpOptions;
  const timeoutMs = opts.timeoutMs === undefined ? 10_000 : opts.timeoutMs;
  const deps = opts.deps || {};
  const signal = opts.signal instanceof AbortSignal ? opts.signal : null;
  if (signal?.aborted) return failure('aborted');
  const parsed = parseTcpTarget(target);
  if (!parsed.ok) return failure('invalid_target');
  const deadline = nowMs(deps) + timeoutMs;
  const resolved = await revalidateTarget('tcp', parsed.canonical, {
    resolver: deps.resolver,
    timeoutMs,
    signal,
  });
  if (signal?.aborted) return failure('aborted');
  if (!resolved.ok) return failure(resolved.errorType);
  const remaining = deadline - nowMs(deps);
  if (remaining <= 0) return failure('timeout');
  return connectOnce({
    address: resolved.addresses[0].address,
    port: parsed.port,
    timeout: remaining,
    deps: { ...deps, family: resolved.addresses[0].family },
    signal,
  });
}
