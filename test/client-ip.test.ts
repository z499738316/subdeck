import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PROXY_SECRET_HEADER,
  refreshTrustProxyHosts,
  resolveClientIp,
  TRUSTED_PROXY_SOCKET,
} from '../src/infra/client-ip.js';

interface RequestOverrides {
  socket?: string | null;
  xff?: string;
  realIp?: string;
  trustedSocket?: boolean;
  proxyToken?: string;
}

function request({
  socket = '127.0.0.1',
  xff,
  realIp,
  trustedSocket = false,
  proxyToken,
}: RequestOverrides = {}) {
  const headers: Record<string, string> = {};
  if (xff !== undefined) headers['x-forwarded-for'] = xff;
  if (realIp !== undefined) headers['x-real-ip'] = realIp;
  if (proxyToken !== undefined) headers[PROXY_SECRET_HEADER] = proxyToken;
  const socketObject: { remoteAddress?: string; [key: symbol]: unknown } =
    socket === null ? {} : { remoteAddress: socket };
  if (trustedSocket) socketObject[TRUSTED_PROXY_SOCKET] = true;
  return { socket: socketObject, headers };
}

test('默认不信任 X-Forwarded-For', () => {
  assert.equal(
    resolveClientIp(request({ xff: '203.0.113.9, 192.0.2.10' }), { trustProxy: '' }),
    '127.0.0.1',
  );
});

test('只有直连对端受信任时才解析 XFF，并从右向左取第一个未受信任地址', () => {
  const options = { trustProxy: '127.0.0.1' };
  assert.equal(resolveClientIp(request({ xff: '203.0.113.9, 192.0.2.10' }), options), '192.0.2.10');
  assert.equal(
    resolveClientIp(request({ socket: '203.0.113.50', xff: '1.2.3.4' }), options),
    '203.0.113.50',
  );
});

test('支持 CIDR、IPv6 和 IPv4-mapped IPv6', () => {
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.123', xff: '198.51.100.7' }), {
      trustProxy: '192.0.2.0/24',
    }),
    '198.51.100.7',
  );
  assert.equal(
    resolveClientIp(request({ socket: '[::1]', xff: '2001:db8::1' }), {
      trustProxy: '::1',
    }),
    '2001:db8::1',
  );
  assert.equal(
    resolveClientIp(request({ socket: '::' + 'ffff:127.0.0.1', xff: '198.51.100.8' }), {
      trustProxy: '127.0.0.1',
    }),
    '198.51.100.8',
  );
});

test('支持 XFF 中的 ip:port，无法解析的条目失败关闭', () => {
  const options = { trustProxy: '127.0.0.1' };
  assert.equal(
    resolveClientIp(request({ xff: '203.0.113.9, 198.51.100.10:443' }), options),
    '198.51.100.10',
  );
  assert.equal(resolveClientIp(request({ xff: '1.1.1.1, not-an-ip' }), options), '127.0.0.1');
  assert.equal(
    resolveClientIp(request({ xff: 'garbage, 198.51.100.11' }), options),
    '198.51.100.11',
  );

  const ipv6 = { trustProxy: '::1' };
  assert.equal(
    resolveClientIp(request({ socket: '[::1]', xff: '[2001:db8::2]:443' }), ipv6),
    '2001:db8::2',
  );
});

test('多级反代：信任 nginx 与上层代理时取真实客户端', () => {
  // 典型链路：CDN → 上层代理 → nginx(192.0.2.3) → Sub-Deck。
  // nginx 用 $proxy_add_x_forwarded_for 把上层代理地址追加在 XFF 末尾。
  const xff = '198.51.100.97, 192.0.2.1';
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.3', xff }), {
      trustProxy: '192.0.2.3,192.0.2.1',
    }),
    '198.51.100.97',
  );
  // 只信任 nginx 时，上层代理地址会被当成客户端。
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.3', xff }), {
      trustProxy: '192.0.2.3',
    }),
    '192.0.2.1',
  );
});

test('多级反代：内网直连客户端仍记录其真实地址', () => {
  // nginx 对无 XFF 的请求会生成 "客户端地址"，此时不能把该地址当成代理跳过。
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.3', xff: '192.0.2.36' }), {
      trustProxy: '192.0.2.3,192.0.2.1',
    }),
    '192.0.2.36',
  );
});

test('受信任代理没有 XFF 时回退到 X-Real-IP，否则使用 socket 地址', () => {
  assert.equal(
    resolveClientIp(request({ realIp: '198.51.100.9' }), { trustProxy: '127.0.0.1' }),
    '198.51.100.9',
  );
  assert.equal(
    resolveClientIp(request({ socket: '203.0.113.50', realIp: '1.2.3.4' }), {
      trustProxy: '127.0.0.1',
    }),
    '203.0.113.50',
  );
  assert.equal(resolveClientIp({ socket: {}, headers: {} }, { trustProxy: '' }), 'unknown');
});

test('TRUST_PROXY 支持主机名解析，解析结果参与信任判断', async () => {
  const { unresolved } = await refreshTrustProxyHosts('router.test', {
    lookup: async () => [
      { address: '192.0.2.1', family: 4 },
      { address: '2001:db8::99', family: 6 },
    ],
  });
  assert.deepEqual(unresolved, []);

  const options = { trustProxy: 'router.test' };
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.1', xff: '198.51.100.97' }), options),
    '198.51.100.97',
  );
  assert.equal(
    resolveClientIp(request({ socket: '2001:db8::99', xff: '198.51.100.97' }), options),
    '198.51.100.97',
  );
  // 不在解析结果里的地址不被信任。
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.2', xff: '198.51.100.97' }), options),
    '192.0.2.2',
  );
});

test('主机名解析失败时移除旧地址，避免继续信任过期 IP', async () => {
  await refreshTrustProxyHosts('stale.test', {
    lookup: async () => [{ address: '192.0.2.99', family: 4 }],
  });
  const options = { trustProxy: 'stale.test' };
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.99', xff: '198.51.100.1' }), options),
    '198.51.100.1',
  );

  const { unresolved } = await refreshTrustProxyHosts('stale.test', {
    lookup: async () => {
      throw new Error('ENOTFOUND');
    },
  });
  assert.deepEqual(unresolved, ['stale.test']);
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.99', xff: '198.51.100.1' }), options),
    '192.0.2.99',
  );
});

test('主机名从 TRUST_PROXY 移除后不再被信任', async () => {
  await refreshTrustProxyHosts('removed.test', {
    lookup: async () => [{ address: '192.0.2.77', family: 4 }],
  });
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.77', xff: '198.51.100.2' }), {
      trustProxy: 'removed.test',
    }),
    '198.51.100.2',
  );
  await refreshTrustProxyHosts('other.test', { lookup: async () => [] });
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.77', xff: '198.51.100.2' }), {
      trustProxy: 'removed.test',
    }),
    '192.0.2.77',
  );
});

test('Unix socket 代理连接结构性地信任 XFF 链', async () => {
  // nginx 通过 PROXY_SOCKET 转发时，连接本身已证明请求走了反向代理通道，
  // 不需要把 nginx 的地址写进 TRUST_PROXY。
  await refreshTrustProxyHosts('router.test', {
    lookup: async () => [{ address: '192.0.2.1', family: 4 }],
  });
  const options = { trustProxy: 'router.test' };

  // 外网链路：CDN → 上层代理(192.0.2.1) → nginx → Unix socket。
  assert.equal(
    resolveClientIp(
      request({ socket: null, trustedSocket: true, xff: '198.51.100.97, 192.0.2.1' }),
      options,
    ),
    '198.51.100.97',
  );
  // 内网经 nginx 直连：XFF 只有客户端地址，应原样记录。
  assert.equal(
    resolveClientIp(request({ socket: null, trustedSocket: true, xff: '192.0.2.36' }), options),
    '192.0.2.36',
  );
  // 没有 XFF 时回退到 X-Real-IP；都没有则记录 unknown。
  assert.equal(
    resolveClientIp(
      request({ socket: null, trustedSocket: true, realIp: '198.51.100.9' }),
      options,
    ),
    '198.51.100.9',
  );
  assert.equal(resolveClientIp(request({ socket: null, trustedSocket: true }), options), 'unknown');
});

test('共享密钥请求头标识代理通道，密钥正确时才解析 XFF', () => {
  const secret = 'test-proxy-secret-0123456789abcdef';
  const options = { trustProxy: '192.0.2.1', proxySecret: secret };

  // 外网链路：CDN → 上层代理(192.0.2.1) → nginx → TCP。
  assert.equal(
    resolveClientIp(
      request({
        socket: '192.0.2.3',
        proxyToken: secret,
        xff: '198.51.100.97, 192.0.2.1',
      }),
      options,
    ),
    '198.51.100.97',
  );
  // 内网经 nginx 直连：XFF 只有客户端地址，应原样记录。
  assert.equal(
    resolveClientIp(
      request({ socket: '192.0.2.3', proxyToken: secret, xff: '192.0.2.36' }),
      options,
    ),
    '192.0.2.36',
  );
  // 密钥错误或缺失时，即使来自 nginx 也不采信 XFF。
  assert.equal(
    resolveClientIp(
      request({ socket: '192.0.2.3', proxyToken: 'wrong', xff: '203.0.113.9' }),
      options,
    ),
    '192.0.2.3',
  );
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.3', xff: '203.0.113.9' }), options),
    '192.0.2.3',
  );
  // 未配置 PROXY_SECRET 时，请求头被忽略。
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.3', proxyToken: secret, xff: '203.0.113.9' }), {
      trustProxy: '192.0.2.1',
      proxySecret: '',
    }),
    '192.0.2.3',
  );
});

test('共享密钥只证明代理通道，上层代理仍需写进 TRUST_PROXY', () => {
  const secret = 'another-proxy-secret';
  // 没有 TRUST_PROXY 时，最右侧的上层代理地址会被当成客户端。
  assert.equal(
    resolveClientIp(
      request({
        socket: '192.0.2.3',
        proxyToken: secret,
        xff: '198.51.100.97, 192.0.2.1',
      }),
      { trustProxy: '', proxySecret: secret },
    ),
    '192.0.2.1',
  );
  // 正确配置上层代理后取真实客户端。
  assert.equal(
    resolveClientIp(
      request({
        socket: '192.0.2.3',
        proxyToken: secret,
        xff: '198.51.100.97, 192.0.2.1',
      }),
      { trustProxy: '192.0.2.1', proxySecret: secret },
    ),
    '198.51.100.97',
  );
});

test('TCP 直连即使来自 nginx 或其他容器也不采信 XFF', () => {
  // 其他 192.0.2.x 容器、以及 nginx 自己直接调用 TCP 端口时，
  // 都没有 Unix socket 的结构性标记，XFF 一律不可信。
  const options = { trustProxy: '192.0.2.1' };
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.3', xff: '203.0.113.9, 192.0.2.1' }), options),
    '192.0.2.3',
  );
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.5', xff: '203.0.113.9' }), options),
    '192.0.2.5',
  );
  // 未解析的主机名同样不会让 TCP 直连被信任。
  assert.equal(
    resolveClientIp(request({ socket: '192.0.2.3', xff: '203.0.113.9' }), {
      trustProxy: 'nginx.test',
    }),
    '192.0.2.3',
  );
});
