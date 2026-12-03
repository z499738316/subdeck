/*
 * TCP 探测（R-08）：连接已校验 IP，建立后立即关闭；不发送/读取任何字节，
 * 不做 TLS/协议探测/banner 读取。deps: { resolver, netConnect, now, timeoutMs }。
 */
import net from 'node:net';
import { classifyError, parseTcpTarget, revalidateTarget } from './validation.js';

function nowMs(deps) {
  return typeof deps?.now === 'function' ? deps.now() : Date.now();
}

function failure(errorType) {
  return {
    ok: false,
    responseMs: null,
    errorType,
    httpStatus: 0,
    certExpiresAt: null,
    redirects: 0,
  };
}

function connectOnce({ address, port, timeout, deps }) {
  return new Promise((resolve) => {
    const connect = deps?.netConnect || net.connect;
    const started = nowMs(deps);
    let settled = false;
    let timer = null;
    let socket = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        /* ignore */
      }
      resolve(value);
    };
    timer = setTimeout(() => finish(failure('timeout')), Math.max(1, timeout));
    if (typeof timer.unref === 'function') timer.unref();
    try {
      socket = connect({ host: address, port, family: deps?.family });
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

export async function probeTcp(target, options = {}) {
  const { timeoutMs = 10_000, deps = {} } = options;
  const parsed = parseTcpTarget(target);
  if (!parsed.ok) return failure('invalid_target');
  const deadline = nowMs(deps) + timeoutMs;
  const resolved = await revalidateTarget('tcp', parsed.canonical, {
    resolver: deps.resolver,
    timeoutMs,
  });
  if (!resolved.ok) return failure(resolved.errorType);
  const remaining = deadline - nowMs(deps);
  if (remaining <= 0) return failure('timeout');
  return connectOnce({
    address: resolved.addresses[0].address,
    port: parsed.port,
    timeout: remaining,
    deps: { ...deps, family: resolved.addresses[0].family },
  });
}
