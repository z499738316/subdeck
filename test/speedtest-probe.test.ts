/*
 * 订阅节点测速：探测层功能（AC-01/AC-02/AC-05/AC-08）。
 * 本地临时 TCP / HTTP / SOCKS5 假服务（127.0.0.1）；滚动清理/同名合并/在途竞态/超时。
 * 探测目标为本地 https 假服务不可行（证书），隧道层用注入 lookup 把探测目标解析到本地
 * 假 HTTP 服务（resolveSafeTarget 校验逻辑在 security 测试覆盖；此处测隧道行为本身）。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import test, { type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  closeProbeSocket,
  probeTcp,
  type TcpProbeDeps,
} from '../src/modules/b3b/aggregates/speedtest/probe-tcp.js';
import { createTestCert, opensslAvailable } from './helpers/outbound-testkit.ts';
import { probeTunnel } from '../src/modules/b3b/aggregates/speedtest/probe-tunnel.js';

/*
 * 出站校验恒拒回环/私网（AC-06）；本地假服务通过注入 lookup（公网假地址）+ netConnect
 * （重定向到本地 127.0.0.1 假服务）接入，校验链不受影响。
 */
const PUBLIC_SENTINEL = '93.184.216.34';

function redirectingConnect(
  targetPort: number,
  onConnect?: (host: string, port: number) => void,
): TcpProbeDeps['netConnect'] {
  return ((options: { host: string; port: number }) => {
    onConnect?.(options.host, options.port);
    return net.connect({ host: '127.0.0.1', port: targetPort });
  }) as unknown as TcpProbeDeps['netConnect'];
}

const sentinelLookup: NonNullable<TcpProbeDeps['lookup']> = async (host) => {
  void host;
  return [{ address: PUBLIC_SENTINEL, family: 4 }];
};
import { normalizeNodeName } from '../src/modules/b3b/aggregates/speedtest/normalize.js';
import {
  mergeByName,
  readPort,
  toSpeedtestNode,
} from '../src/modules/b3b/aggregates/speedtest/nodes.js';

function tcpServer(): Promise<{ port: number; close: () => Promise<void>; hang: () => void }> {
  return new Promise((resolve) => {
    const hangSockets: net.Socket[] = [];
    const server = net.createServer((socket) => {
      // 建立即保持（不响应），供 hang 场景（超时）使用。
      hangSockets.push(socket);
      socket.on('error', () => undefined);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        port,
        close: async () => {
          for (const socket of hangSockets) socket.destroy();
          await new Promise<void>((done) => server.close(() => done()));
        },
        hang: () => undefined,
      });
    });
  });
}

/** 假代理（底层 net）：connect 模式 = HTTP CONNECT 应答行；socks5 模式 = RFC 1928 握手。 */
/** HTTP CONNECT 假代理：按模式应答 200/407/500；200 后不转发（TLS 阶段收敛）。 */
function connectHandler(mode: 'connect-200' | 'connect-407' | 'connect-500') {
  return (client: net.Socket) => {
    client.once('data', () => {
      const status =
        mode === 'connect-200'
          ? '200 Connection established'
          : mode === 'connect-407'
            ? '407 Proxy Authentication Required'
            : '500 Internal Server Error';
      client.write(`HTTP/1.1 ${status}\r\n\r\n`);
      // 非 200 应答后保持连接（HTTP/1.1 默认 keep-alive）：真实代理不会替我们关闭，
      // 否则会掩盖探测侧的 fd 泄漏（终审 M1）。关闭与否由探测侧决定。
      client.setTimeout(60_000);
    });
  };
}

/** SOCKS5 假代理：greeting ok/bad 回 0x00，auth 回 0x02；CONNECT ok 回 REP 0，bad 回 REP 1。 */
function socks5Handler(mode: 'socks5-ok' | 'socks5-auth' | 'socks5-bad') {
  return (client: net.Socket) => {
    // 客户端可能把 greeting 与 CONNECT 合并发包：按流分帧（先 3 字节，其后为 CONNECT）。
    let pending = Buffer.alloc(0);
    let greeted = false;
    client.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      if (!greeted) {
        if (pending.length < 3) return;
        pending = pending.subarray(3);
        greeted = true;
        client.write(Buffer.from([0x05, mode === 'socks5-auth' ? 0x02 : 0x00]));
        if (mode === 'socks5-auth') {
          client.destroy();
          return;
        }
      }
      if (!pending.length) return;
      client.write(
        Buffer.from([0x05, mode === 'socks5-bad' ? 0x01 : 0x00, 0, 1, 10, 0, 0, 1, 0, 0]),
      );
      if (mode === 'socks5-bad') client.destroy();
      else client.setTimeout(60_000);
    });
  };
}

/** 假代理（底层 net）：connect-* 走 HTTP CONNECT 应答；socks5-* 走 RFC 1928 握手；silent 不响应。 */
function fakeProxy(
  mode:
    | 'connect-200'
    | 'connect-407'
    | 'connect-500'
    | 'socks5-ok'
    | 'socks5-auth'
    | 'socks5-bad'
    | 'silent',
): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = net.createServer((client) => {
      client.on('error', () => undefined);
      if (mode === 'silent') {
        client.setTimeout(60_000);
        return;
      }
      if (mode.startsWith('connect-')) connectHandler(mode as 'connect-200')(client);
      else socks5Handler(mode as 'socks5-ok')(client);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({ port, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

/** SOCKS5 假代理：握手 → REP 0x00 → 按 CONNECT 目标转发 HTTP GET。 */
test('AC-01：TCP 握手成功延迟为非负整数；协议无关', async () => {
  const server = await tcpServer();
  try {
    const deps = { lookup: sentinelLookup, netConnect: redirectingConnect(server.port) };
    for (const protocol of ['ss', 'vmess', 'trojan', 'hysteria2', 'http', 'socks5']) {
      const result = await probeTcp('node.example.test', server.port, 2000, deps);
      assert.equal(result.ok, true, `${protocol} TCP 应成功`);
      assert.ok(result.latencyMs !== null && result.latencyMs >= 0, '延迟非负');
    }
  } finally {
    await server.close();
  }
});

test('AC-08：不响应节点按时记超时，不拖住作业', async () => {
  // netConnect 注入挂起 socket（永不 connect/destroy）：超时由探测层定时器收敛，并销毁 socket。
  const destroyed: string[] = [];
  const hangConnect = ((options: { host: string; port: number }) => {
    const socket = new net.Socket();
    const original = socket.destroy.bind(socket);
    socket.destroy = ((...args: unknown[]) => {
      destroyed.push(`${options.host}:${options.port}`);
      return original(...(args as []));
    }) as typeof socket.destroy;
    return socket;
  }) as unknown as typeof net.connect;
  const deps = { lookup: sentinelLookup, netConnect: hangConnect };
  const started = Date.now();
  const result = await probeTcp('hang.example.test', 443, 300, deps);
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.failure, 'timeout');
  assert.ok(elapsed < 1500, `超时应在 300ms+裕量内结束，实际 ${elapsed}ms`);
  assert.equal(destroyed.length, 1, '超时后 socket 必须被销毁');
});

test('AC-08：连接被拒记 refused', async () => {
  // redirectingConnect 指向本机未监听端口（127.0.0.1:1 保留端口）：ECONNREFUSED → refused。
  const result = await probeTcp('refused.example.test', 1, 1000, {
    lookup: sentinelLookup,
    netConnect: redirectingConnect(1),
  });
  assert.equal(result.ok, false);
  assert.equal(result.failure, 'refused');
});

const TUNNEL_LOOKUP = async (host: string) => {
  void host;
  return [{ address: PUBLIC_SENTINEL, family: 4 }];
};

test('AC-02：HTTP 代理 CONNECT 应答 200 后进入隧道（TLS 阶段按枚举收敛）', async () => {
  const proxy = await fakeProxy('connect-200');
  try {
    const result = await probeTunnel(
      'proxy.example.test',
      proxy.port,
      'http',
      'https://target.example.test/generate_204',
      {
        timeoutMs: 2500,
        deps: { lookup: TUNNEL_LOOKUP, netConnect: redirectingConnect(proxy.port) },
      },
    );
    // 本地假代理不转发 TLS 目标：隧道层在响应阶段收敛为 TLS 失败/超时（不透出地址）。
    assert.ok(['tls', 'timeout'].includes(result.failure), `实际 ${result.failure}`);
    assert.equal(result.ok, false);
  } finally {
    await proxy.close();
  }
});

test('AC-02/T9：HTTP 代理 407 记需要认证', async () => {
  const proxy = await fakeProxy('connect-407');
  try {
    const result = await probeTunnel(
      'proxy407.example.test',
      proxy.port,
      'http',
      'https://target.example.test/',
      {
        timeoutMs: 2500,
        deps: { lookup: TUNNEL_LOOKUP, netConnect: redirectingConnect(proxy.port) },
      },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'auth');
  } finally {
    await proxy.close();
  }
});

test('AC-02/T9：HTTP 代理非 200/407 应答记隧道失败', async () => {
  const proxy = await fakeProxy('connect-500');
  try {
    const result = await probeTunnel(
      'proxy500.example.test',
      proxy.port,
      'http',
      'https://target.example.test/',
      {
        timeoutMs: 2500,
        deps: { lookup: TUNNEL_LOOKUP, netConnect: redirectingConnect(proxy.port) },
      },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'proxy');
  } finally {
    await proxy.close();
  }
});

test('AC-02/T9：SOCKS5 握手成功进入隧道（无新增依赖）', async () => {
  const proxy = await fakeProxy('socks5-ok');
  try {
    const result = await probeTunnel(
      'socks.example.test',
      proxy.port,
      'socks5',
      'https://target.example.test/generate_204',
      {
        timeoutMs: 2500,
        deps: { lookup: TUNNEL_LOOKUP, netConnect: redirectingConnect(proxy.port) },
      },
    );
    // 握手成功后进入 TLS 阶段（本地假代理不转发）：收敛为 TLS 失败或超时。
    assert.ok(['tls', 'timeout'].includes(result.failure), `实际 ${result.failure}`);
  } finally {
    await proxy.close();
  }
});

test('AC-02/T9：SOCKS5 需认证/坏应答分别记 auth 与 proxy', async () => {
  const auth = await fakeProxy('socks5-auth');
  const bad = await fakeProxy('socks5-bad');
  try {
    const authResult = await probeTunnel(
      'socks-auth.example.test',
      auth.port,
      'socks5',
      'https://target.example.test/',
      {
        timeoutMs: 2500,
        deps: { lookup: TUNNEL_LOOKUP, netConnect: redirectingConnect(auth.port) },
      },
    );
    assert.equal(authResult.failure, 'auth');
    const badResult = await probeTunnel(
      'socks-bad.example.test',
      bad.port,
      'socks5',
      'https://target.example.test/',
      {
        timeoutMs: 2500,
        deps: { lookup: TUNNEL_LOOKUP, netConnect: redirectingConnect(bad.port) },
      },
    );
    assert.equal(badResult.failure, 'proxy');
  } finally {
    await auth.close();
    await bad.close();
  }
});

test('AC-05/T5：节点名归一化（控制字符/零宽/超长/空名）', () => {
  assert.equal(normalizeNodeName('  香港 01 '), '香港 01');
  assert.equal(normalizeNodeName('a‮b.jpg'), 'ab.jpg');
  assert.equal(normalizeNodeName('x​ y\u0000'), 'x y');
  assert.equal(normalizeNodeName('n'.repeat(500)).length, 200);
  assert.equal(normalizeNodeName(''), '未命名节点');
  assert.equal(normalizeNodeName(undefined), '未命名节点');
});

test('AC-04/01 不明确点 2：同名节点合并取首个', () => {
  const nodes = [
    { name: '香港', type: 'ss', server: 'a', port: 1 },
    { name: '香港', type: 'ss', server: 'b', port: 2 },
    { name: '美国', type: 'vmess', server: 'c', port: 3 },
  ]
    .map(toSpeedtestNode)
    .filter((node): node is NonNullable<typeof node> => node !== null);
  const merged = mergeByName(nodes);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].duplicates, 2);
  assert.equal(merged[0].node.server, 'a', '同名取首个');
  assert.equal(merged[1].duplicates, 1);
});

test('AC-01：无效节点（缺 server/端口越界）不进入探测', () => {
  assert.equal(toSpeedtestNode({ name: 'x', type: 'ss', server: '', port: 1 }), null);
  assert.equal(toSpeedtestNode({ name: 'x', type: 'ss', server: 'a', port: 0 }), null);
  assert.equal(toSpeedtestNode({ name: 'x', type: 'ss', server: 'a', port: 70000 }), null);
  assert.equal(
    toSpeedtestNode({ name: 'x', type: 'ss', server: 'a', port: '443' })?.port,
    443,
    '字符串端口可解析',
  );
  assert.equal(readPort('abc'), null);
});

/** 轮询直到条件成立（默认上限 3s）。 */
function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (condition()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor 超时'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

/** 不应答 CONNECT 的假代理：记录对端连接关闭时刻，并可在指定时刻发 RST。 */
function silentProxy(): Promise<{
  port: number;
  openCount: () => number;
  closedCount: () => number;
  rst: () => void;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let closed = 0;
    let opened = 0;
    const peers = new Set<net.Socket>();
    const server = net.createServer((client) => {
      opened += 1;
      peers.add(client);
      // 不应答；对端关闭时计数。
      client.on('close', () => {
        closed += 1;
        peers.delete(client);
      });
      client.on('error', () => undefined);
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        openCount: () => opened,
        closedCount: () => closed,
        rst: () => {
          for (const peer of peers) peer.resetAndDestroy();
        },
        close: () =>
          new Promise((done) => {
            for (const peer of peers) peer.destroy();
            server.close(() => done());
          }),
      }),
    );
  });
}

const SILENT_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

function redirect(port: number) {
  return (() => net.connect({ host: '127.0.0.1', port })) as never;
}

test('N1：CONNECT 读头超时后 socket 被销毁（代理侧 1 秒内看到关闭），随后对端 RST 不触发未捕获异常', async (t) => {
  const proxy = await silentProxy();
  t.after(() => proxy.close());
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtExceptionMonitor', onUncaught);
  t.after(() => process.removeListener('uncaughtExceptionMonitor', onUncaught));
  const started = Date.now();
  const result = await probeTunnel(
    'proxy.example.test',
    proxy.port,
    'http',
    'https://target.example.test/',
    {
      timeoutMs: 200,
      deps: { lookup: SILENT_LOOKUP, netConnect: redirect(proxy.port) },
    },
  );
  assert.equal(result.failure, 'timeout', `实际 ${result.failure}`);
  // 失败后 socket 必须已被销毁：代理侧在超时后 1 秒内看到连接关闭。
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, 1000 - (Date.now() - started))));
  assert.equal(proxy.closedCount(), 1, 'CONNECT 读头失败后对端连接必须被关闭（不泄漏 fd）');
  // 对端在关闭之后仍对该连接发 RST：不得成为未捕获异常。
  proxy.rst();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(uncaught, [], '对端 RST 不得触发未捕获异常');
});

test('N1（探测层）：CONNECT 读头阶段收到中止信号时关闭 socket 并记 aborted', async () => {
  const proxy = await silentProxy();
  try {
    const controller = new AbortController();
    const pending = probeTunnel(
      'proxy.example.test',
      proxy.port,
      'http',
      'https://target.example.test/',
      {
        timeoutMs: 60_000,
        deps: {
          lookup: SILENT_LOOKUP,
          signal: controller.signal,
          netConnect: redirect(proxy.port),
        },
      },
    );
    await waitFor(() => proxy.openCount() === 1);
    controller.abort();
    const result = await pending;
    assert.equal(result.failure, 'aborted', `实际 ${result.failure}`);
    await waitFor(() => proxy.closedCount() === 1);
  } finally {
    await proxy.close();
  }
});

test('M1：代理对 CONNECT 回 407/500 且保持连接，socket 仍被关闭，随后 RST 不触发未捕获异常', async (t) => {
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtExceptionMonitor', onUncaught);
  t.after(() => process.removeListener('uncaughtExceptionMonitor', onUncaught));
  for (const [statusLine, expected] of [
    ['407 Proxy Authentication Required', 'auth'],
    ['500 Internal Server Error', 'proxy'],
  ] as const) {
    // 可观测假代理：回非 200 后保持连接不关闭（真实代理的 keep-alive 行为）。
    const proxy = await replyingProxy(statusLine);
    t.after(() => proxy.close());
    const result = await probeTunnel(
      'proxy.example.test',
      proxy.port,
      'http',
      'https://target.example.test/',
      {
        timeoutMs: 2000,
        deps: { lookup: SILENT_LOOKUP, netConnect: redirect(proxy.port) },
      },
    );
    assert.equal(result.failure, expected, `${statusLine} 实际 ${result.failure}`);
    // 关闭只能来自探测侧（代理不主动关）。
    await waitFor(() => proxy.closedCount() === 1, 1000);
    // 代理侧随后对该连接发 RST：不得成为未捕获异常。
    proxy.rst();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(uncaught, [], `${statusLine} 对端 RST 不得触发未捕获异常`);
  }
});

test('https 代理节点：closeProbeSocket 作用在已握手的 TLSSocket 上关闭连接且无未捕获异常（终审疑点 1）', async (t) => {
  if (!opensslAvailable()) {
    t.diagnostic('openssl 不可用，跳过 TLSSocket 用例');
    return;
  }
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtExceptionMonitor', onUncaught);
  t.after(() => process.removeListener('uncaughtExceptionMonitor', onUncaught));
  const pems = createTestCert('DNS:localhost,IP:127.0.0.1');
  t.after(() => pems.cleanup());
  // 真实 TLS 服务端：握手后不应答（对应 https 代理节点的 CONNECT 读头阶段）。
  let closed = 0;
  const peers = new Set<tls.TLSSocket>();
  const server = tls.createServer({ key: pems.key, cert: pems.cert });
  server.on('secureConnection', (peer) => {
    peers.add(peer);
    peer.on('error', () => undefined);
    peer.on('close', () => {
      closed += 1;
      peers.delete(peer);
    });
  });
  const port = await new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)),
  );
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  // 客户端 TLSSocket（与 probe-tunnel 连接 https 代理时 socketFactory 的产物同型）；
  // 用生成的 CA 走真实证书校验（rejectUnauthorized: true）。
  // 边界：ca 接受 Buffer 的重载在 @types/node 中未暴露，运行期合法。
  const socket = tls.connect({
    host: '127.0.0.1',
    port,
    ca: pems.cert,
    rejectUnauthorized: true,
  } as never);
  await new Promise((resolve, reject) => {
    socket.once('secureConnect', resolve);
    socket.once('error', reject);
  });
  assert.equal(socket.encrypted, true, '必须是已握手的 TLSSocket');
  // 等服务端登记该连接（客户端 secureConnect 先于服务端 secureConnection 触发）。
  await waitFor(() => peers.size === 1);
  closeProbeSocket(socket);
  // 实测：TLSSocket 上 resetAndDestroy 同步抛 ERR_INVALID_HANDLE_TYPE → 回退 destroy；
  // destroy 经 TLS 层发 close_notify，对端正常关闭。
  await waitFor(() => closed === 1, 1000);
  assert.deepEqual(uncaught, [], '关闭 TLSSocket 不得产生未捕获异常');
  // 测试自身清理：closeProbeSocket 已被测过，这里确保客户端句柄不跨用例残留
  //（残留的已关服务端半开 socket 会拖慢后续用例的 TLS 会话建立）。
  socket.destroy();
});

/** 可观测假代理：对首帧回指定状态行后保持连接；暴露服务端关闭计数与 RST。 */
async function replyingProxy(statusLine: string): Promise<{
  port: number;
  closedCount: () => number;
  rst: () => void;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let closed = 0;
    const peers = new Set<net.Socket>();
    const server = net.createServer((client) => {
      peers.add(client);
      client.on('error', () => undefined);
      client.on('close', () => {
        closed += 1;
        peers.delete(client);
      });
      client.once('data', () => {
        client.write(`HTTP/1.1 ${statusLine}\r\n\r\n`);
        client.setTimeout(60_000);
      });
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        closedCount: () => closed,
        rst: () => {
          for (const peer of peers) peer.resetAndDestroy();
        },
        close: () =>
          new Promise((done) => {
            for (const peer of peers) peer.destroy();
            server.close(() => done());
          }),
      }),
    );
  });
}

/*
 * 终审条件 1（security-review 轮 4 有条件通过的条件项）：
 * https 代理节点经 probeTunnel 实跑（此前只有单元级 TLSSocket 用例，L2 缺口）。
 * 注入带测试 CA 的 TLS 连接（netConnect seam 同时覆盖 https 代理连接层），
 * 假 TLS 代理握手成功后不应答 CONNECT——超时与中止各跑一次，
 * 挂 uncaughtExceptionMonitor：不触发且代理侧连接关闭即通过；触发按 M1 同级返工。
 */
/** 假 https 代理：真实 TLS 服务端，握手完成后不应答 CONNECT（挂起在读头阶段）。 */
async function tlsSilentProxy(
  pems: { key: Buffer; cert: Buffer },
  onPeer: (peer: tls.TLSSocket) => void,
): Promise<{ port: number; close: () => Promise<void>; rstPeers: () => void }> {
  const peers = new Set<tls.TLSSocket>();
  const server = tls.createServer({ key: pems.key, cert: pems.cert });
  server.on('secureConnection', (peer) => {
    peers.add(peer);
    peer.on('error', () => undefined);
    // 持续消费数据驱动 TLS 记录层：peer 处于 paused 时客户端 destroy 发出的
    // close_notify 不会被处理，对端 close 事件不触发（关闭无法被观测）。
    peer.resume();
    onPeer(peer);
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
  return {
    port,
    rstPeers: () => {
      for (const peer of peers) peer.resetAndDestroy();
    },
    close: () =>
      new Promise<void>((done) => {
        for (const peer of peers) peer.destroy();
        server.close(() => done());
      }),
  };
}

/** 终审条件用例装配：CA、未捕获异常监视器、假 TLS 代理与注入 CA 的连接 seam。 */
async function setupHttpsProxyCase(t: TestContext) {
  const pems = createTestCert('DNS:localhost,IP:127.0.0.1');
  t.after(() => pems.cleanup());
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtExceptionMonitor', onUncaught);
  t.after(() => process.removeListener('uncaughtExceptionMonitor', onUncaught));
  const counters = { opened: 0, closed: 0 };
  const tlsProxy = await tlsSilentProxy(pems, (peer) => {
    counters.opened += 1;
    peer.on('close', () => {
      counters.closed += 1;
    });
  });
  t.after(() => tlsProxy.close());
  // 客户端连接 seam：resolveSafeHost 已对代理节点名完成校验（lookup 注入公网假地址），
  // netConnect 作为测试 seam 把连接重定向到本地 TLS 假代理（与既有 redirectingConnect 同模式），
  // 并注入测试 CA 使 rejectUnauthorized: true 的真实证书校验通过。
  // 注意：host 是 IP 字面量时 net/tls 跳过 lookup 直连，因此重定向必须在 seam 内完成。
  const caConnect = ((options: { host: string; port: number }) => {
    void options;
    return tls.connect({
      host: '127.0.0.1',
      port: tlsProxy.port,
      ca: pems.cert,
      rejectUnauthorized: true,
      servername: 'localhost',
    } as never);
  }) as unknown as TcpProbeDeps['netConnect'];
  return {
    uncaught,
    counters,
    tlsProxy,
    deps: {
      lookup: async () => [{ address: PUBLIC_SENTINEL, family: 4 }],
      netConnect: caConnect,
    } as TcpProbeDeps,
  };
}

/**
 * 终审条件 1（security-review 轮 4 有条件通过的条件项）：
 * https 代理节点经 probeTunnel 实跑（此前只有单元级 TLSSocket 用例，L2 缺口）。
 * 注入带测试 CA 的 TLS 连接（netConnect seam 同时覆盖 https 代理连接层），
 * 假 TLS 代理握手成功后不应答 CONNECT——超时与中止各跑一次，
 * 挂 uncaughtExceptionMonitor：不触发且代理侧连接关闭即通过；触发按 M1 同级返工。
 */
test('终审条件：probeTunnel 实跑 https 代理节点（TLS 握手成功后不应答），超时与中止均关闭连接且无未捕获异常', async (t) => {
  if (!opensslAvailable()) {
    t.diagnostic('openssl 不可用，跳过 https 代理节点实跑用例');
    return;
  }
  const { uncaught, counters, tlsProxy, deps } = await setupHttpsProxyCase(t);

  // ① 超时：代理不应答 → timeout；代理侧看到连接关闭。
  const timeoutStarted = Date.now();
  const timeoutResult = await probeTunnel(
    'proxy.example.test',
    tlsProxy.port,
    'https',
    'https://target.example.test/',
    { timeoutMs: 300, deps },
  );
  assert.equal(timeoutResult.failure, 'timeout', `实际 ${timeoutResult.failure}`);
  await waitFor(() => counters.closed === 1, 1000).catch(() => {
    throw new Error(
      `超时路径：代理侧未见连接关闭（opened=${counters.opened} closed=${counters.closed}）`,
    );
  });
  assert.ok(Date.now() - timeoutStarted < 1500, '超时须在读头阶段按预算收敛，不悬挂');

  // ② 中止：同一代理再次连接，握手完成后中止 → aborted；连接再次被关闭。
  const controller = new AbortController();
  const pending = probeTunnel(
    'proxy.example.test',
    tlsProxy.port,
    'https',
    'https://target.example.test/',
    {
      timeoutMs: 60_000,
      deps: { ...deps, signal: controller.signal },
    },
  );
  await waitFor(() => counters.opened === 2, 3000);
  controller.abort();
  const abortResult = await pending;
  assert.equal(abortResult.failure, 'aborted', `实际 ${abortResult.failure}`);
  await waitFor(() => counters.closed === 2, 1000).catch(() => {
    throw new Error(
      `中止路径：代理侧未见第二次连接关闭（opened=${counters.opened} closed=${counters.closed}）`,
    );
  });

  // ③ 代理侧对残留对端补发 RST：不得出现未捕获异常（M1 同级判定）。
  tlsProxy.rstPeers();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(uncaught, [], 'https 代理路径不得触发未捕获异常');
});
