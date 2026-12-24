/*
 * 订阅节点测速：TCP 握手层（00 协议分层，AC-01）。
 * 连接「已校验地址」（resolveSafeHost 返回的地址集合，经 createPinnedLookup 固定），
 * 建立即关闭，不发送/读取任何字节。超时销毁 socket，定时器 unref。
 * 错误只映射为固定枚举，不透出消息（T6）。
 */
import net from 'node:net';
import {
  createPinnedLookup,
  type ResolveSafeHostOptions,
  resolveSafeHost,
} from '../../../../infra/outbound-http.js';
import { classifyFailure } from './failures.js';

export interface TcpProbeResult {
  ok: boolean;
  latencyMs: number | null;
  failure: string;
}

export interface TcpProbeDeps {
  /** 解析 seam（默认系统 DNS）；测试注入固定地址或挂起实现。 */
  lookup?: ResolveSafeHostOptions['lookup'];
  /** net.connect seam（测试注入假 socket）。 */
  netConnect?: typeof net.connect;
  now?: () => number;
  /** 中止信号（作业被中止/服务关停）：解析阶段与连接阶段都能提前结束。 */
  signal?: AbortSignal;
  /** TLS 握手 seam（测试注入：让隧道内请求走可观测的明文路径以覆盖状态码分支）。 */
  tlsConnect?: (options: Record<string, unknown>, onSecureConnect: () => void) => net.Socket;
}

const SELF: TcpProbeDeps = {};

/** 把 Promise 绑定到中止信号：已中止立即以 aborted 拒绝；中止时拒绝。 */
export function raceAbort<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** 中止错误：固定 name，classifyFailure 映射为 aborted。 */
export function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

interface SocketLike {
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  destroy(): void;
}

function clearTimer(timer: ReturnType<typeof setTimeout> | null): void {
  if (timer) clearTimeout(timer);
}

/**
 * 关闭探测 socket 并立即释放两端资源。
 * Node 26 实测：socket.destroy() 只关本地句柄，对端观察不到连接关闭（回环上服务端不触发 close）；
 * resetAndDestroy() 发 RST，对端立即关闭。探测 socket 上没有需要保活的数据，用 RST 最干净。
 * 不支持 resetAndDestroy 的实现回退 destroy。
 */
export function closeProbeSocket(
  socket:
    | {
        destroyed?: boolean;
        pending?: boolean;
        destroy(): unknown;
        resetAndDestroy?: () => unknown;
      }
    | null
    | undefined,
): void {
  if (!socket || socket.destroyed) return;
  try {
    // 未就绪（尚未建立句柄）的 socket 没有对端连接可释放：resetAndDestroy 会在异步抛
    // ERR_SOCKET_CLOSED，直接 destroy 即可。已连接的用 RST 让对端立即关闭。
    if (!socket.pending && typeof socket.resetAndDestroy === 'function') socket.resetAndDestroy();
    else socket.destroy();
  } catch {
    // 未连接/已关闭的 socket 上 resetAndDestroy 会抛 ERR_SOCKET_CLOSED：回退 destroy。
    try {
      socket.destroy();
    } catch {
      /* 已关闭 */
    }
  }
}

/** 解析节点地址（受超时与中止约束）：成功返回地址集合；失败返回固定类别。 */
async function resolveForProbe(
  server: string,
  timeoutMs: number,
  deps: TcpProbeDeps,
): Promise<
  | { ok: true; addresses: Awaited<ReturnType<typeof resolveSafeHost>> }
  | { ok: false; failure: string }
> {
  try {
    const addresses = await raceAbort(
      deps.signal,
      withTimeout(resolveSafeHost(server, { lookup: deps.lookup }), timeoutMs),
    );
    return { ok: true, addresses };
  } catch (error) {
    // 节点地址被阻止/解析失败是常态（订阅内容不可信）：固定 blocked；超时/中止保留各自类别。
    const failure = classifyFailure(error);
    return { ok: false, failure: failure === 'other' ? 'blocked' : failure };
  }
}

/** TCP 握手：连接已校验地址，建立即成功；超时/中止/错误按枚举失败。 */
export async function probeTcp(
  server: string,
  port: number,
  timeoutMs: number,
  deps: TcpProbeDeps = SELF,
): Promise<TcpProbeResult> {
  const now = deps.now ?? Date.now;
  const resolved = await resolveForProbe(server, timeoutMs, deps);
  if (!resolved.ok) return { ok: false, latencyMs: null, failure: resolved.failure };
  const { addresses } = resolved;
  return await new Promise<TcpProbeResult>((resolve) => {
    const connect = deps.netConnect ?? net.connect;
    const started = now();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let socket: SocketLike | null = null;
    let onAbort: (() => void) | null = null;
    const finish = (ok: boolean, latencyMs: number | null, failure: string): void => {
      if (settled) return;
      settled = true;
      clearTimer(timer);
      if (deps.signal && onAbort) deps.signal.removeEventListener('abort', onAbort);
      closeProbeSocket(socket);
      resolve({ ok, latencyMs, failure });
    };
    // 探测是短生命周期任务：超时定时器必须保活（不 unref），否则挂起 socket
    // 无活跃句柄时事件循环空转、unref 定时器不触发，探测永远挂起。
    timer = setTimeout(() => finish(false, null, 'timeout'), timeoutMs);
    if (deps.signal) {
      if (deps.signal.aborted) {
        finish(false, null, 'aborted');
        return;
      }
      onAbort = () => finish(false, null, 'aborted');
      deps.signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      // 边界：lookup seam 类型与 net.connect 的 LookupFunction 声明不同，运行期同一对象。
      socket = connect({
        host: addresses[0]?.address ?? '',
        port,
        lookup: createPinnedLookup(addresses),
      } as never) as unknown as SocketLike;
      socket.once('connect', () => finish(true, Math.max(0, now() - started), ''));
      socket.once('error', (error: unknown) => finish(false, null, classifyFailure(error)));
    } catch {
      finish(false, null, 'other');
    }
  });
}

/** 给解析 Promise 加超时：到点以 timeout 类别拒绝。 */
function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
      timeoutMs,
    );
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
