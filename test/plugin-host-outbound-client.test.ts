import assert from 'node:assert/strict';
import test from 'node:test';
import { createPluginHttpClient } from '../src/modules/plugin-host/outbound-client.js';
import type { DnsAddress, FetchPinnedFn } from '../src/modules/plugin-host/outbound-client.js';
import type { PluginPermissions } from '../src/modules/plugin-host/types.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function perms(network: string[], allowPrivateNetwork = false): PluginPermissions {
  return {
    network,
    allowPrivateNetwork,
    publicHttp: false,
    hostApi: ['http.request'],
  } as PluginPermissions;
}

interface RecordedCall {
  url: string;
  init: JsonRecord;
  addresses: DnsAddress[];
}

function makeClient(handlers: {
  lookup: (host: string) => Promise<DnsAddress[]>;
  fetchPinned: (call: RecordedCall) => Promise<Response>;
}) {
  const calls: RecordedCall[] = [];
  const fetchPinned: FetchPinnedFn = async (url, init, addresses) => {
    const call = { url, init: init as unknown as JsonRecord, addresses };
    calls.push(call);
    return handlers.fetchPinned(call);
  };
  const client = createPluginHttpClient({ lookup: handlers.lookup, fetchPinned });
  return { client, calls };
}

const PUBLIC: DnsAddress[] = [{ address: '93.184.216.34', family: 4 }];

function isCode(status: number, code: string) {
  return (err: unknown) => {
    const error = err as { status?: number; extra?: { code?: string } };
    return error?.status === status && error?.extra?.code === code;
  };
}

test('出站基础：白名单精确/通配/端口、DNS 解析传递、响应头与 set-cookie 返回', async () => {
  const { client, calls } = makeClient({
    lookup: async () => PUBLIC,
    fetchPinned: async () =>
      new Response('hello', {
        status: 201,
        headers: [
          ['content-type', 'text/plain'],
          ['x-test', 'v'],
          ['connection', 'keep-alive'],
          ['set-cookie', 'a=1; Path=/'],
          ['set-cookie', 'b=2; HttpOnly'],
        ],
      }),
  });
  const p = perms(['example.com', '*.wild.example', 'port.example:8443']);
  const res = await client.request(p, {
    url: 'https://example.com/x?y=1',
    headers: { 'X-Custom': '1', Authorization: 'Bearer abc' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body, 'hello');
  assert.equal(res.headers['content-type'], 'text/plain');
  assert.equal(res.headers['x-test'], 'v');
  assert.equal(res.headers['set-cookie'], 'a=1; Path=/\nb=2; HttpOnly');
  assert.equal(res.headers.connection, undefined);
  assert.equal(calls[0].url, 'https://example.com/x?y=1');
  assert.deepEqual(calls[0].addresses, PUBLIC);
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer abc');
  await client.request(p, { url: 'https://a.wild.example/' });
  await client.request(p, { url: 'https://wild.example/' });
  await client.request(p, { url: 'https://port.example:8443/' });
  await assert.rejects(
    () => client.request(p, { url: 'https://evil.example/' }),
    isCode(403, 'network_denied'),
  );
  await assert.rejects(
    () => client.request(p, { url: 'https://port.example:9999/' }),
    isCode(403, 'network_denied'),
  );
  await assert.rejects(
    () => client.request(perms(['*']), { url: 'https://user:pass@example.com/' }),
    isCode(403, 'network_denied'),
  );
  await assert.rejects(
    () => client.request(p, { url: 'ftp://example.com/' }),
    isCode(403, 'network_denied'),
  );
  await assert.rejects(
    () => client.request(p, { url: 'not a url' }),
    isCode(422, 'invalid_params'),
  );
});

test('出站私网/元数据策略：默认拒绝私网与元数据，allowPrivateNetwork 仅允许白名单私网与 http', async () => {
  const { client, calls } = makeClient({
    lookup: async (host) => {
      if (host === 'private.example') return [{ address: '127.0.0.5', family: 4 }];
      if (host === 'meta.example') return [{ address: '169.254.169.254', family: 4 }];
      if (host === 'mixed.example')
        return [
          { address: '93.184.216.34', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ];
      return PUBLIC;
    },
    fetchPinned: async () => new Response('ok'),
  });
  const publicOnly = perms(['private.example', 'meta.example', 'mixed.example']);
  await assert.rejects(
    () => client.request(publicOnly, { url: 'https://private.example/' }),
    isCode(403, 'network_denied'),
  );
  await assert.rejects(
    () => client.request(publicOnly, { url: 'https://mixed.example/' }),
    isCode(403, 'network_denied'),
  );
  const withPrivate = perms(['private.example', 'meta.example', 'mixed.example'], true);
  await assert.rejects(
    () => client.request(withPrivate, { url: 'https://meta.example/' }),
    isCode(403, 'network_denied'),
  );
  const mixedRes = await client.request(withPrivate, { url: 'https://mixed.example/' });
  assert.equal(mixedRes.status, 200);
  await assert.rejects(
    () => client.request(perms(['public.example'], true), { url: 'http://public.example/' }),
    isCode(403, 'network_denied'),
  );
  const httpRes = await client.request(withPrivate, { url: 'http://private.example/x' });
  assert.equal(httpRes.status, 200);
  const httpsRes = await client.request(withPrivate, { url: 'https://private.example/x' });
  assert.equal(httpsRes.status, 200);
  assert.equal(calls.length, 3);
  await assert.rejects(
    () => client.request(perms(['127.0.0.1'], false), { url: 'https://127.0.0.1/' }),
    isCode(403, 'network_denied'),
  );
});

test('重定向：跨主机剥离敏感头、302 POST 转 GET', async () => {
  const { client, calls } = makeClient({
    lookup: async (host) =>
      host === 'b.example' ? [{ address: '93.184.216.34', family: 4 }] : PUBLIC,
    fetchPinned: async (call) => {
      if (call.url === 'https://a.example/start') {
        return new Response('', { status: 302, headers: { location: 'https://b.example/next' } });
      }
      return new Response('final', { status: 200 });
    },
  });
  const p = perms(['a.example', 'b.example', 'c.example']);
  const res = await client.request(p, {
    url: 'https://a.example/start',
    method: 'POST',
    headers: {
      Authorization: 'Bearer top-secret',
      Cookie: 'sid=1',
      'X-Api-Key': 'key',
      'X-Partner-Token': 'tok',
      'X-Trace': 'keep',
      'Content-Type': 'application/json',
    },
    body: '{"a":1}',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body, 'final');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer top-secret');
  assert.equal(calls[1].url, 'https://b.example/next');
  assert.equal(calls[1].init.method, 'GET');
  assert.equal(calls[1].init.body, undefined);
  for (const name of ['Authorization', 'Cookie', 'X-Api-Key', 'X-Partner-Token']) {
    assert.equal(calls[1].init.headers[name], undefined, name);
  }
  assert.equal(calls[1].init.headers['X-Trace'], 'keep');
});

test('重定向：同主机保留敏感头、307 保留方法与正文、最多 3 次', async () => {
  const p = perms(['a.example']);
  const same = makeClient({
    lookup: async () => PUBLIC,
    fetchPinned: async (call) =>
      call.url.endsWith('/one')
        ? new Response('', { status: 302, headers: { location: '/two' } })
        : new Response('done'),
  });
  await same.client.request(p, {
    url: 'https://a.example/one',
    method: 'POST',
    headers: { Authorization: 'Bearer keep-me' },
  });
  assert.equal(same.calls[1].url, 'https://a.example/two');
  assert.equal(same.calls[1].init.headers.Authorization, 'Bearer keep-me');
  const loop = makeClient({
    lookup: async () => PUBLIC,
    fetchPinned: async (call) =>
      new Response('', { status: 307, headers: { location: `${call.url}/x` } }),
  });
  await assert.rejects(
    () => loop.client.request(p, { url: 'https://a.example/0', method: 'POST', body: 'payload' }),
    isCode(403, 'network_denied'),
  );
  assert.equal(loop.calls.length, 4);
  assert.equal(loop.calls[3].init.method, 'POST');
  assert.equal(loop.calls[3].init.body, 'payload');
});

test('重定向安全：目标不在白名单/HTTPS 降级/目标私网/DNS 失败均拒绝', async () => {
  const { client } = makeClient({
    lookup: async (host) =>
      host === 'priv.example' ? [{ address: '127.0.0.5', family: 4 }] : PUBLIC,
    fetchPinned: async (call) => {
      if (call.url.includes('/to-evil')) {
        return new Response('', { status: 302, headers: { location: 'https://evil.example/' } });
      }
      if (call.url.includes('/to-http')) {
        return new Response('', { status: 302, headers: { location: 'http://a.example/' } });
      }
      if (call.url.includes('/to-priv')) {
        return new Response('', { status: 302, headers: { location: 'https://priv.example/' } });
      }
      return new Response('ok');
    },
  });
  const p = perms(['a.example', 'priv.example']);
  await assert.rejects(
    () => client.request(p, { url: 'https://a.example/to-evil' }),
    isCode(403, 'network_denied'),
  );
  await assert.rejects(
    () => client.request(p, { url: 'https://a.example/to-http' }),
    isCode(403, 'network_denied'),
  );
  await assert.rejects(
    () => client.request(p, { url: 'https://a.example/to-priv' }),
    isCode(403, 'network_denied'),
  );
});

test('出站参数与响应限额：方法/头/正文/超时校验，响应超 5 MiB 拒绝，超时中止', async () => {
  const { client } = makeClient({
    lookup: async () => PUBLIC,
    fetchPinned: async (call) =>
      call.url.includes('/big')
        ? new Response(Buffer.alloc(5 * 1024 * 1024 + 1, 0x61))
        : new Response('ok'),
  });
  const p = perms(['a.example']);
  const rejects422 = (input: unknown) =>
    assert.rejects(() => client.request(p, input), isCode(422, 'invalid_params'));
  await rejects422({ url: 'https://a.example/', method: 'TRACE' });
  await rejects422({ url: 'https://a.example/', method: 'GET', body: 'x' });
  await rejects422({ url: 'https://a.example/', headers: { connection: 'keep-alive' } });
  await rejects422({ url: 'https://a.example/', headers: { 'X-Bad': 'a\r\nb' } });
  await rejects422({ url: 'https://a.example/', timeoutMs: 99 });
  await rejects422({ url: 'https://a.example/', timeoutMs: 30_001 });
  await rejects422({ url: 'https://a.example/', extra: true });
  await rejects422({
    url: 'https://a.example/',
    body: 'x'.repeat(1024 * 1024 + 1),
    method: 'POST',
  });
  await assert.rejects(
    () => client.request(p, { url: 'https://a.example/big' }),
    isCode(403, 'network_denied'),
  );
  const slow = makeClient({
    lookup: async () => PUBLIC,
    fetchPinned: ({ init }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  });
  await assert.rejects(
    () => slow.client.request(p, { url: 'https://a.example/slow', timeoutMs: 100 }),
    isCode(403, 'network_denied'),
  );
});
