/*
 * 订阅节点测速：代理握手（HTTP CONNECT / SOCKS5）。
 * 从 probe-tunnel.ts 拆出（文件行数约束）；读头与隧道内请求仍由 probe-tunnel 提供。
 */
import net from 'node:net';
import { closeProbeSocket } from './probe-tcp.js';
import { classifyFailure } from './failures.js';

import type { TcpProbeDeps } from './probe-tcp.js';
import type { TunnelProbeResult } from './types.js';
/** SOCKS5 地址编码（RFC 1928 ATYP）：IPv4 0x01 / IPv6 0x04 / 域名 0x03。 */
function encodeSocks5Address(host: string): { atyp: number; buffer: Buffer } {
  if (net.isIPv4(host)) {
    return { atyp: 0x01, buffer: Buffer.from(host.split('.').map((part) => Number(part))) };
  }
  if (net.isIPv6(host)) {
    const groups = host
      .replace(/^\[|\]$/g, '')
      .split(':')
      .flatMap((part) => {
        const filled = part.padStart(4, '0');
        return [Number.parseInt(filled.slice(0, 2), 16), Number.parseInt(filled.slice(2), 16)];
      });
    return { atyp: 0x04, buffer: Buffer.from(groups) };
  }
  return { atyp: 0x03, buffer: Buffer.from(host, 'utf8') };
}

/** SOCKS5 请求帧：greeting(3) + CONNECT（VER CMD RSV ATYP ADDR PORT）。 */
function buildSocks5Request(target: URL): Buffer {
  const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
  const { atyp, buffer } = encodeSocks5Address(target.hostname);
  return Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00]),
    Buffer.from([0x05, 0x01, 0x00, atyp, buffer.length]),
    buffer,
    Buffer.from([(port >> 8) & 0xff, port & 0xff]),
  ]);
}

/** SOCKS5 greeting 应答：VER 5 且方法 0x00 才继续；其余记需要认证（不发送节点凭据，T9）。 */
function socks5GreetingReply(buffer: Buffer): string | null {
  if (buffer.length < 2) return null;
  return buffer[0] === 0x05 && buffer[1] === 0x00 ? '' : 'auth';
}

/** SOCKS5 CONNECT 应答：只看 REP（忽略 BND.ADDR，T9）；RFC 1928：0x02/0x07 需要认证，其余非 0 隧道失败。 */
function socks5ConnectReply(buffer: Buffer): string | null {
  if (buffer.length < 4) return null;
  const rep = buffer[1];
  if (rep === 0x00) return '';
  return rep === 0x02 || rep === 0x07 ? 'auth' : 'proxy';
}

/** SOCKS5 minimal 握手（RFC 1928）：无认证方法 0x00 + CONNECT；忽略 BND.ADDR（T9）。 */
export async function socks5Handshake(
  socket: net.Socket,
  target: URL,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ socket: net.Socket } | { failure: string }> {
  const request = buildSocks5Request(target);
  return await new Promise<{ socket: net.Socket } | { failure: string }>((resolve) => {
    let settled = false;
    let stage = 'greeting';
    let buffer = Buffer.alloc(0);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (failure: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      socket.removeAllListeners('data');
      socket.removeListener('error', onError);
      socket.removeListener('timeout', onTimeout);
      socket.setTimeout(0);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      if (failure) closeProbeSocket(socket);
      resolve(failure ? { failure } : { socket });
    };
    const onError = (error: unknown) => finish(classifyFailure(error));
    const onTimeout = () => finish('timeout');
    const onAbort = () => finish('aborted');
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        const reply = socks5GreetingReply(buffer);
        if (reply === null) return;
        if (reply) return finish(reply);
        stage = 'connect';
        socket.write(request.subarray(3));
        buffer = Buffer.alloc(0);
        return;
      }
      const reply = socks5ConnectReply(buffer);
      if (reply !== null) finish(reply);
    };
    // 探测是短生命周期任务：超时定时器保活（不 unref）。
    timer = setTimeout(() => finish('timeout'), timeoutMs);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('timeout', onTimeout);
    if (signal) {
      if (signal.aborted) {
        finish('aborted');
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    socket.write(request.subarray(0, 3));
  });
}

/** HTTP 代理 CONNECT 隧道：CONNECT 目标 → 200 后按目标协议继续。 */
/** 读头与隧道内请求由 probe-tunnel 注入（避免模块环）。 */
export interface HandshakeDeps {
  readHead: (
    socket: net.Socket,
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<{ head: string; failure?: string }>;
  requestThroughSocket: (
    socket: net.Socket,
    target: URL,
    timeoutMs: number,
    signal?: AbortSignal,
    tlsConnect?: TcpProbeDeps['tlsConnect'],
  ) => Promise<TunnelProbeResult>;
}

export async function httpConnectTunnel(
  deps: HandshakeDeps,
  socket: net.Socket,
  target: URL,
  timeoutMs: number,
  signal?: AbortSignal,
  tlsConnect?: TcpProbeDeps['tlsConnect'],
): Promise<TunnelProbeResult> {
  const connectRequest = `CONNECT ${target.hostname}:${Number(target.port) || (target.protocol === 'https:' ? 443 : 80)} HTTP/1.1\r\nHost: ${target.hostname}\r\n\r\n`;
  // 先注册读再写（与 requestThroughSocket 同序），确保响应不会被漏掉。
  const reading = deps.readHead(socket, timeoutMs, signal);
  socket.write(connectRequest);
  const head = await reading;
  if (head.failure) return { ok: false, latencyMs: null, failure: head.failure };
  const status = Number(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(head.head)?.[1] ?? 0);
  // readHead 成功后 socket 交给本函数：非 200 时不接手，必须显式关闭（M1）。
  // 否则连接留在进程里（代理 keep-alive 不会主动关），且已无 error 监听器，对端 RST 会成为未捕获异常。
  if (status !== 200) {
    closeProbeSocket(socket);
    return { ok: false, latencyMs: null, failure: status === 407 ? 'auth' : 'proxy' };
  }
  return await deps.requestThroughSocket(socket, target, timeoutMs, signal, tlsConnect);
}
