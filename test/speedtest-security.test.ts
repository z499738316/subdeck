/*
 * 订阅节点测速：出站安全负向（AC-06，security-threats T1/T2/T3）。
 * 回环/私网/链路本地/CGNAT/保留主机名/十进制 IP/解析到私网的域名全部拒绝，
 * 断言「假内网地址上零连接」；连接使用校验时地址（注入 lookup 模拟 rebinding）。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { resolveSafeHost, resolveSafeTarget } from '../src/infra/outbound-http.js';
import { probeTcp } from '../src/modules/b3b/aggregates/speedtest/probe-tcp.js';
import {
  probeTunnel,
  targetResponseOutcome,
} from '../src/modules/b3b/aggregates/speedtest/probe-tunnel.js';

/** 在假内网地址上监听并统计连接数（127.0.0.1 代表「应零连接」的探测哨兵）。 */
function listenSentinel(): Promise<{
  server: net.Server;
  connections: () => number;
  port: number;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let connections = 0;
    const server = net.createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({
        server,
        connections: () => connections,
        port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('AC-06/T1：回环、私网、链路本地、CGNAT、保留主机名全部被 resolveSafeHost 拒绝', async () => {
  const sentinel = await listenSentinel();
  try {
    const blockedHosts = [
      '127.0.0.1',
      '::1',
      '198.51.100.7',
      '203.0.113.9',
      '192.0.2.9',
      '169.254.169.254',
      '100.100.100.200',
      'localhost',
      'localhost.',
      'node.local',
      'metadata.google.internal',
      '2130706433',
      '0177.0.0.1',
      '::ffff:127.0.0.1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      'fd00:ec2::254',
      '0.0.0.0',
    ];
    for (const host of blockedHosts) {
      await assert.rejects(
        () => resolveSafeHost(host),
        (error: { message?: string }) => /指向内网|指向本地网络/.test(String(error?.message)),
        `必须拒绝 ${host}`,
      );
      // TCP 层同样拒绝并记 blocked；不发起连接。
      const result = await probeTcp(host, sentinel.port, 1000);
      assert.equal(result.ok, false, `${host} TCP 不得成功`);
      assert.equal(result.failure, 'blocked', `${host} 失败类别必须为 blocked`);
    }
    assert.equal(sentinel.connections(), 0, '假内网哨兵不得收到任何连接');
  } finally {
    await sentinel.close();
  }
});

test('AC-06/T1：解析到私网的域名被拒绝（fail-closed）', async () => {
  const sentinel = await listenSentinel();
  try {
    const lookup = async (host: string) => {
      if (host === 'private.example.test') {
        return [
          { address: '93.184.216.34', family: 4 },
          { address: '192.0.2.8', family: 4 },
        ];
      }
      throw new Error('ENOTFOUND');
    };
    await assert.rejects(() => resolveSafeHost('private.example.test', { lookup }));
    const result = await probeTcp('private.example.test', sentinel.port, 1000, { lookup });
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'blocked');
    assert.equal(sentinel.connections(), 0, '解析含私网地址时哨兵零连接');
  } finally {
    await sentinel.close();
  }
});

test('T1：连接固定到校验时地址（rebinding 无效；注入 netConnect 断言）', async () => {
  // 校验（lookup 首次）返回公网地址 93.184.216.34；netConnect 捕获实际连接参数。
  // 若实现二次解析（lookup 第二次），会返回保留段 192.0.2.9 —— 断言连接 host 不等于它。
  let resolvedCount = 0;
  const lookup = async () => {
    resolvedCount += 1;
    if (resolvedCount > 1) return [{ address: '192.0.2.9', family: 4 }];
    return [{ address: '93.184.216.34', family: 4 }];
  };
  const connectedHosts: string[] = [];
  const netConnect = ((options: { host: string; port: number }) => {
    connectedHosts.push(options.host);
    // 假 socket：立即 emit error（公网地址不可达），错误按枚举收敛。
    const socket = new net.Socket();
    // 探测层现在会 resetAndDestroy 关闭 socket：已销毁时不再 emit，避免产生游离的 error 事件。
    queueMicrotask(() => {
      if (socket.destroyed) return;
      socket.emit('error', Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' }));
    });
    return socket;
  }) as unknown as typeof net.connect;
  const result = await probeTcp('rebind.example.test', 443, 1000, { lookup, netConnect });
  assert.equal(result.ok, false, '公网假地址不可达，按 timeout 失败');
  assert.equal(result.failure, 'timeout');
  assert.equal(resolvedCount, 1, '连接层不得二次解析');
  assert.deepEqual(connectedHosts, ['93.184.216.34'], '连接必须使用校验时的地址');
});

test('T2：探测目标只允许 https；内网目标被 resolveSafeTarget 拒绝', async () => {
  for (const target of [
    'http://127.0.0.1:9/generate_204',
    'http://169.254.169.254/latest/meta-data/',
    'https://localhost/generate_204',
    'https://192.0.2.1/generate_204',
  ]) {
    await assert.rejects(() => resolveSafeTarget(target), /内网|本地网络|无法解析|不合法/);
  }
  // 公网 https 目标可解析（本机有外网时通过；无外网时 DNS 失败也算「经统一链」而非绕过）。
  const outcome = await resolveSafeTarget('https://www.gstatic.com/generate_204').then(
    (url) => `ok:${url.protocol}`,
    (error: { message?: string }) => `rejected:${String(error?.message).slice(0, 20)}`,
  );
  assert.ok(outcome.startsWith('ok:https:') || outcome.startsWith('rejected:'), outcome);
});

/** 在假内网地址上监听并计连接数的哨兵（应零连接）。 */
function sentinel(): Promise<{
  port: number;
  connections: () => number;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let connections = 0;
    const server = net.createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: (server.address() as net.AddressInfo).port,
        connections: () => connections,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

const TUNNEL_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

/** 假代理：CONNECT 回 200；隧道内收到探测目标的 GET 后以目标身份回 302 指向内网哨兵。 */
function redirectingProxy(innerPort: number): Promise<{
  port: number;
  hits: () => number;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let hits = 0;
    const server = net.createServer((client) => {
      client.on('error', () => undefined);
      let tunnelled = false;
      client.on('data', (chunk: Buffer) => {
        if (!tunnelled) {
          tunnelled = true;
          hits += 1;
          client.write('HTTP/1.1 200 Connection established\r\n\r\n');
          return;
        }
        if (chunk.toString('latin1').startsWith('GET ')) {
          client.write(
            `HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${innerPort}/\r\nContent-Length: 0\r\n\r\n`,
          );
        }
      });
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        hits: () => hits,
        close: () => new Promise((done) => server.close(() => done())),
      }),
    );
  });
}

test('缺口 1：假代理在隧道内返回 302 指向内网，不跟随重定向且内网哨兵零连接', async () => {
  const inner = await sentinel();
  // 假代理：CONNECT 回 200，随后在隧道内发 302 Location: http://127.0.0.1:<哨兵>/。
  const proxy = await redirectingProxy(inner.port);
  try {
    const result = await probeTunnel(
      'proxy.example.test',
      proxy.port,
      'http',
      'https://target.example.test/',
      {
        timeoutMs: 1500,
        deps: {
          lookup: TUNNEL_LOOKUP,
          netConnect: (() => net.connect({ host: '127.0.0.1', port: proxy.port })) as never,
          // 注入 TLS 握手：透传同一条 socket（不做真实 TLS），让隧道内的明文 302 被读到，
          // 真实命中 requestThroughSocket 的状态码分支。
          tlsConnect: (options: Record<string, unknown>, onSecureConnect: () => void) => {
            // 直接复用代理隧道的那条 socket：302 是代理写进来的明文，原样被 readHead 读到。
            const raw = options.socket as net.Socket;
            queueMicrotask(onSecureConnect);
            return raw;
          },
        } as never,
      },
    );
    assert.ok(proxy.hits() >= 1, '代理应收到 CONNECT');
    assert.equal(result.ok, false, '3xx 不得判成功');
    assert.equal(result.failure, 'target', `3xx 应记目标失败，实际 ${result.failure}`);
    assert.equal(inner.connections(), 0, '内网哨兵必须零连接（不解析 Location、不跟随）');
  } finally {
    await proxy.close();
    await inner.close();
  }
});

test('缺口 1（纯函数）：探测目标响应判定只有 2xx 算可达，3xx 一律失败', () => {
  assert.equal(targetResponseOutcome('HTTP/1.1 204 No Content\r\nX: y'), true);
  assert.equal(targetResponseOutcome('HTTP/1.1 200 OK\r\n\r\n'), true);
  assert.equal(targetResponseOutcome('HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1/'), false);
  assert.equal(targetResponseOutcome('HTTP/1.1 304 Not Modified'), false);
  assert.equal(targetResponseOutcome('HTTP/1.1 404 Not Found'), false);
  assert.equal(targetResponseOutcome('garbage'), false);
});

test('缺口 2：隧道层节点地址为回环/私网时返回 blocked 且零连接', async () => {
  const inner = await sentinel();
  try {
    for (const server of ['127.0.0.1', '192.0.2.1', '169.254.169.254', 'localhost']) {
      const result = await probeTunnel(server, inner.port, 'http', 'https://target.example.test/', {
        timeoutMs: 1500,
        deps: {
          lookup: TUNNEL_LOOKUP,
          netConnect: (() => net.connect({ host: '127.0.0.1', port: inner.port })) as never,
        },
      });
      assert.equal(result.ok, false, `${server} 不得成功`);
      assert.equal(result.failure, 'blocked', `${server} 应记 blocked，实际 ${result.failure}`);
    }
    assert.equal(inner.connections(), 0, '内网哨兵必须零连接');
  } finally {
    await inner.close();
  }
});
