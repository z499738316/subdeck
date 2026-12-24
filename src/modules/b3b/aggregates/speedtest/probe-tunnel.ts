/*
 * 订阅节点测速：HTTP/HTTPS 与 SOCKS5 隧道层（00 协议分层，AC-02）。
 * 连接代理服务器使用与 TCP 层相同的已校验地址（resolveSafeHost + createPinnedLookup）；
 * 探测目标在本地先过 resolveSafeTarget（只允许 https，T2）后按地址经代理转发。
 * SOCKS5 为 node:net 最小握手（无新依赖）；HTTP 代理手写 CONNECT 隧道。
 * 响应只读到状态行/头即断开，字节上限保护（T4/T9）；不跟随重定向；不带凭据。
 */
import net from 'node:net';
import tls from 'node:tls';
import {
  createPinnedLookup,
  resolveSafeHost,
  resolveSafeTarget,
} from '../../../../infra/outbound-http.js';
import { classifyFailure } from './failures.js';
import { closeProbeSocket, raceAbort } from './probe-tcp.js';
import { httpConnectTunnel, socks5Handshake, type HandshakeDeps } from './probe-handshakes.js';
import type { TunnelProbeResult } from './types.js';
export type { TunnelProbeResult } from './types.js';
import type { TcpProbeDeps } from './probe-tcp.js';

/** 隧道响应读取字节上限：状态行+头部，超过即断开记失败（T4）。 */
const RESPONSE_HEADER_LIMIT = 64 * 1024;

/** 固定最小请求头：不带 Cookie/Authorization/Proxy-*，UA 固定不含版本（T2/T9）。 */
const REQUEST_HEADERS = 'GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n';

interface TunnelProbeOptions {
  timeoutMs: number;
  deps?: TcpProbeDeps;
}

interface SocketFactory {
  (options: { host: string; port: number; lookup: unknown }): net.Socket;
}

function socketFactory(deps: TcpProbeDeps | undefined, secure: boolean): SocketFactory {
  if (deps?.netConnect) return deps.netConnect as unknown as SocketFactory;
  // 边界：lookup seam 类型与 node:net/tls 的 LookupFunction 声明不同，运行期同一对象。
  return secure
    ? (options) => tls.connect(options as never)
    : (options) => net.connect(options as never);
}

/** 用已校验地址连接代理，返回 socket（未就绪）；失败返回枚举。解析与连接均受超时/中止约束。 */
async function connectProxy(
  server: string,
  port: number,
  timeoutMs: number,
  deps: TcpProbeDeps | undefined,
  secure: boolean,
): Promise<{ socket: net.Socket } | { failure: string }> {
  let addresses;
  try {
    addresses = await raceAbort(
      deps?.signal,
      withTimeout(resolveSafeHost(server, { lookup: deps?.lookup }), timeoutMs),
    );
  } catch (error) {
    // 节点地址被阻止是常态失败（订阅内容不可信），固定记 blocked；中止/超时保留各自类别。
    const failure = classifyFailure(error);
    return { failure: failure === 'other' ? 'blocked' : failure };
  }
  const connect = socketFactory(deps, secure);
  const socket = connect({
    host: addresses[0]?.address ?? '',
    port,
    lookup: createPinnedLookup(addresses),
  });
  socket.setTimeout(timeoutMs);
  return new Promise((resolve) => {
    // 连接阶段的超时定时器保活（不 unref）：挂起 socket 时事件循环仍需它收敛。
    const timer = setTimeout(() => fail('timeout'), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.setTimeout(0);
      socket.removeListener('error', onError);
      socket.removeListener('timeout', onTimeout);
      socket.removeListener('connect', onConnect);
      if (deps?.signal && onAbort) deps.signal.removeEventListener('abort', onAbort);
    };
    const fail = (failure: string) => {
      cleanup();
      closeProbeSocket(socket);
      resolve({ failure });
    };
    const onError = (error: unknown) => fail(classifyFailure(error));
    const onTimeout = () => fail('timeout');
    const onConnect = () => {
      cleanup();
      resolve({ socket });
    };
    const onAbort = () => fail('aborted');
    socket.once('error', onError);
    socket.once('timeout', onTimeout);
    socket.once('connect', onConnect);
    if (deps?.signal) {
      if (deps.signal.aborted) {
        fail('aborted');
        return;
      }
      deps.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** 给 Promise 加超时：到点以 TimeoutError 拒绝（classifyFailure → timeout）。 */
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

/** 读到双 CRLF（头结束）或超限；返回 { head, failure? }。
 * 必须有超时与错误兜底（T9）：代理不回包/半截应答/连接中断都不能让探测永久挂起。
 * 失败时由本函数销毁 socket（调用方不接手）；成功读完头部时 socket 交给调用方继续使用。
 */
function readHead(
  socket: net.Socket,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ head: string; failure?: string }> {
  return new Promise((resolve) => {
    let buffer = '';
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (head: string, failure?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      if (failure) {
        // 失败路径由 readHead 统一关闭（N1）：调用方不接手 socket，不关闭会泄漏 fd；
        // 且此处已无 error 监听器，对端随后的 RST 会成为未捕获异常。先关闭再摘监听器。
        closeProbeSocket(socket);
      }
      socket.removeAllListeners('data');
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      resolve({ head, failure });
    };
    const onError = (error: unknown) => finish('', classifyFailure(error));
    const onClose = () => finish('', 'proxy');
    const onAbort = () => finish('', 'aborted');
    // 探测是短生命周期任务：超时定时器保活（不 unref），挂起 socket 时仍能收敛。
    timer = setTimeout(() => finish('', 'timeout'), timeoutMs);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      if (buffer.length > RESPONSE_HEADER_LIMIT) {
        finish('', 'proxy');
        return;
      }
      const index = buffer.indexOf('\r\n\r\n');
      if (index !== -1) finish(buffer.slice(0, index));
    });
    if (signal) {
      if (signal.aborted) {
        finish('', 'aborted');
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * 探测目标响应判定（纯函数）：只有 2xx 算「目标可达」。
 * 3xx 不跟随（T2）：目标没有被真正访问到，按目标失败处理；Location 一律忽略。
 * 解析不出状态行同样记失败。
 */
export function targetResponseOutcome(head: string): boolean {
  const status = Number(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(head)?.[1] ?? 0);
  return status >= 200 && status < 300;
}

/** HTTPS 探测目标在代理隧道内做 TLS 握手 + 请求；HTTP 目标直接发请求。 */
async function requestThroughSocket(
  socket: net.Socket,
  target: URL,
  timeoutMs: number,
  signal?: AbortSignal,
  tlsConnect?: TcpProbeDeps['tlsConnect'],
): Promise<TunnelProbeResult> {
  const started = Date.now();
  const secure = target.protocol === 'https:';
  const request = REQUEST_HEADERS.replace(
    '{path}',
    `${target.pathname}${target.search}` || '/',
  ).replace('{host}', target.host);
  const done = await new Promise<TunnelProbeResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (ok: boolean, failure: string, latencyMs: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      closeProbeSocket(socket);
      resolve({ ok, latencyMs, failure });
    };
    // 探测是短生命周期任务：超时定时器保活（不 unref）。
    timer = setTimeout(() => finish(false, 'timeout', null), timeoutMs);
    const onAbort = () => finish(false, 'aborted', null);
    if (signal) {
      if (signal.aborted) {
        finish(false, 'aborted', null);
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const onHead = async ({ head, failure }: { head: string; failure?: string }) => {
      if (failure) {
        finish(false, failure, null);
        return;
      }
      // 不解析 Location、不跟随重定向（T2）：判定抽为纯函数便于单测。
      if (targetResponseOutcome(head)) finish(true, '', Date.now() - started);
      else finish(false, 'target', null);
    };
    if (!secure) {
      void readHead(socket, timeoutMs, signal).then(onHead);
      socket.write(request);
      return;
    }
    const options = { socket, servername: target.hostname, rejectUnauthorized: true };
    // 边界：tls.connect 的重载类型与注入 seam 不同，运行期同一对象。
    const tlsSocket = tlsConnect
      ? tlsConnect(options, () => tlsSocket.write(request))
      : (tls.connect(options as never, () => tlsSocket.write(request)) as unknown as net.Socket);
    tlsSocket.once('error', (error: unknown) => finish(false, classifyFailure(error), null));
    tlsSocket.setTimeout(timeoutMs, () => finish(false, 'timeout', null));
    void readHead(tlsSocket as unknown as net.Socket, timeoutMs, signal).then(onHead);
  });
  return done;
}

/** 握手所需的读头/请求能力：注入给 probe-handshakes 以避免模块环。 */
const handshakeDeps: HandshakeDeps = {
  readHead,
  requestThroughSocket: (socket, target, timeoutMs, signal, tlsConnect) =>
    requestThroughSocket(socket, target, timeoutMs, signal, tlsConnect),
};

/**
 * 隧道层探测：经代理访问探测目标并计 TTFB。
 * 探测目标每次使用前重新过 resolveSafeTarget（不信任存储值，T2）；
 * 只接受 https 目标（03 裁决）；目标被阻止/非法记 target 失败。
 */
export async function probeTunnel(
  server: string,
  port: number,
  protocol: 'http' | 'https' | 'socks5',
  targetUrl: string,
  { timeoutMs, deps }: TunnelProbeOptions,
): Promise<TunnelProbeResult> {
  let target: URL;
  try {
    // 只允许 https：协议白名单由调用方的校验二次保证，这里再收紧一次。解析受超时/中止约束。
    target = await raceAbort(
      deps?.signal,
      withTimeout(resolveSafeTarget(targetUrl, { lookup: deps?.lookup }), timeoutMs),
    );
    if (target.protocol !== 'https:') return { ok: false, latencyMs: null, failure: 'target' };
  } catch (error) {
    // 目标被阻止/非法记 target；解析超时与中止保留各自类别（不笼统归 target）。
    const failure = classifyFailure(error);
    return {
      ok: false,
      latencyMs: null,
      failure: failure === 'timeout' || failure === 'aborted' ? failure : 'target',
    };
  }
  const secureProxy = protocol === 'https';
  const connected = await connectProxy(server, port, timeoutMs, deps, secureProxy);
  if ('failure' in connected) return { ok: false, latencyMs: null, failure: connected.failure };
  const socket = connected.socket;
  try {
    if (protocol === 'socks5') {
      const shaken = await socks5Handshake(socket, target, timeoutMs, deps?.signal);
      if ('failure' in shaken) return { ok: false, latencyMs: null, failure: shaken.failure };
      return await requestThroughSocket(
        shaken.socket,
        target,
        timeoutMs,
        deps?.signal,
        deps?.tlsConnect,
      );
    }
    return await httpConnectTunnel(
      handshakeDeps,
      socket,
      target,
      timeoutMs,
      deps?.signal,
      deps?.tlsConnect,
    );
  } catch {
    // 异常路径（如 tls.connect 同步抛出）：调用方不接手 socket，这里兜底关闭。
    closeProbeSocket(socket);
    return { ok: false, latencyMs: null, failure: 'other' };
  }
}
