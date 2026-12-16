import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getPrivateIpv4, startHttpServer } from './helpers/monitor-probes.ts';
import { probeTcp } from '../src/modules/monitor-services/probe-tcp.js';

const PRIVATE_IP = getPrivateIpv4();

async function startTcpServer(host: string) {
  const received: number[] = [];
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => received.push(chunk.length));
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('TCP 探测：连接建立即成功，服务端收到 0 字节', { skip: !PRIVATE_IP }, async () => {
  const server = await startTcpServer(PRIVATE_IP);
  try {
    const result = await probeTcp(`${PRIVATE_IP}:${server.port}`, { timeoutMs: 2000 });
    assert.equal(result.ok, true);
    assert.ok(Number.isInteger(result.responseMs));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(server.received, []);
  } finally {
    await server.close();
  }
});

test('TCP 探测：关闭端口判 refused', { skip: !PRIVATE_IP }, async () => {
  const temp = await startTcpServer(PRIVATE_IP);
  const port = temp.port;
  await temp.close();
  const result = await probeTcp(`${PRIVATE_IP}:${port}`, { timeoutMs: 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.errorType, 'refused');
});

test('TCP 探测：注入连接超时与 DNS 失败', async () => {
  const fakeSocket: EventEmitter & { destroy?: () => void } = new EventEmitter();
  fakeSocket.destroy = () => {};
  const timeout = await probeTcp('tcp-timeout.test:9000', {
    timeoutMs: 120,
    deps: {
      resolver: async () => [{ address: '198.51.100.9', family: 4 }],
      netConnect: () => fakeSocket,
    },
  });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.errorType, 'timeout');
  const dns = await probeTcp('nxdomain.test:9000', {
    timeoutMs: 500,
    deps: {
      resolver: async () => {
        const error: Error & { code?: string } = new Error('not found');
        error.code = 'ENOTFOUND';
        throw error;
      },
    },
  });
  assert.equal(dns.ok, false);
  assert.equal(dns.errorType, 'dns');
});

test('TCP 探测：受禁字面地址不连接', async () => {
  for (const target of ['127.0.0.1:80', '169.254.169.254:80', '[::1]:80', '0.0.0.0:80']) {
    const result = await probeTcp(target, { timeoutMs: 300 });
    assert.equal(result.ok, false, `${target} 不应连接`);
    assert.equal(result.errorType, 'blocked_target');
  }
});

test('TCP 探测：非法目标 invalid_target', async () => {
  const result = await probeTcp('no-port', { timeoutMs: 300 });
  assert.equal(result.ok, false);
  assert.equal(result.errorType, 'invalid_target');
});

test('HTTP 与 TCP 共享目标限制时 TCP 不做 TLS/banner', { skip: !PRIVATE_IP }, async () => {
  // 一个普通 HTTP 服务也接受 TCP connect；探测只建立连接，不发送请求。
  const requests: Array<string | undefined> = [];
  const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
    requests.push(req.url);
    res.end('ok');
  }, PRIVATE_IP);
  try {
    const result = await probeTcp(`${PRIVATE_IP}:${server.port}`, { timeoutMs: 2000 });
    assert.equal(result.ok, true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(requests, []);
  } finally {
    await server.close();
  }
});

test('TCP 探测：AbortSignal 中止 DNS 与挂起连接并主动销毁 socket', async () => {
  const dnsController = new AbortController();
  const dnsStarted = Date.now();
  const dnsPending = probeTcp('slow-tcp-dns.test:8080', {
    timeoutMs: 5000,
    deps: { resolver: () => new Promise(() => {}) },
    signal: dnsController.signal,
  });
  setTimeout(() => dnsController.abort(), 20);
  const dns = await dnsPending;
  assert.equal(dns.errorType, 'aborted');
  assert.ok(Date.now() - dnsStarted < 500);

  let destroyed = false;
  const fakeSocket: EventEmitter = new EventEmitter();
  const fakeConnectable = Object.assign(fakeSocket, {
    destroy: () => {
      destroyed = true;
    },
  });
  const controller = new AbortController();
  const started = Date.now();
  const pending = probeTcp('tcp-abort.test:8080', {
    timeoutMs: 5000,
    signal: controller.signal,
    deps: {
      resolver: async () => [{ address: '198.51.100.9', family: 4 }],
      netConnect: () => fakeConnectable,
    },
  });
  setTimeout(() => controller.abort(), 30);
  const result = await pending;
  assert.equal(result.errorType, 'aborted');
  assert.equal(destroyed, true, '取消后必须销毁挂起 socket');
  assert.ok(Date.now() - started < 500);
});
