import assert from 'node:assert/strict';
import test from 'node:test';
import { createHttpStreamController } from '../src/modules/plugin-host/outbound-stream-controller.js';
import type {
  HttpStreamController,
  HttpStreamPluginIdentity,
} from '../src/modules/plugin-host/outbound-stream-controller.js';
import type { DnsAddress } from '../src/modules/plugin-host/outbound-client.js';
import type { HttpStreamTimings } from '../src/modules/plugin-host/plugin-http-limits.js';
import { createChildStreamChannel } from '../src/modules/plugin-host/ipc-child-streams.js';
import { createHttpStreamRuntime } from '../src/modules/plugin-host/runner-http/runner-entry.js';
import type {
  StreamCancelReason,
  StreamChannel,
  StreamFrameHandler,
} from '../src/modules/plugin-host/stream-frames.js';

interface FetchCall {
  url: string;
  init: Record<string, unknown>;
  addresses: DnsAddress[];
}

type FetchImpl = (call: FetchCall) => Promise<Response>;
type LookupImpl = (host: string) => Promise<DnsAddress[]>;

interface RigOptions {
  network?: string[];
  allowPrivateNetwork?: boolean;
  timings?: Partial<HttpStreamTimings>;
  lookup?: LookupImpl;
  fetchPinned?: FetchImpl;
  clock?: () => number;
  auditThrows?: boolean;
}

interface Rig {
  controller: HttpStreamController;
  plugin: HttpStreamPluginIdentity;
  calls: FetchCall[];
  audits: Array<{ action: string; pluginId: string; detail: Record<string, unknown> }>;
  denies: string[];
  frames: Array<Record<string, unknown>>;
  channel: StreamChannel;
  handlers: Map<string, StreamFrameHandler>;
  nextId: () => string;
  dispatch: (
    params: unknown,
    options?: { streamId?: string },
  ) => Promise<{ status: number; headers: Record<string, string> }>;
  sentFor: (sessionId: string, type: string) => Array<Record<string, unknown>>;
}

const PUBLIC: DnsAddress[] = [{ address: '93.184.216.34', family: 4 }];
const PRIVATE_V4 = [
  ['10', '1', '2', '3'].join('.'),
  ['172', '16', '0', '1'].join('.'),
  ['192', '168', '1', '1'].join('.'),
  ['100', '64', '0', '1'].join('.'),
  '240.' + '0.0.1',
];

function makeChannel(
  frames: Array<Record<string, unknown>>,
  handlers: Map<string, StreamFrameHandler>,
): StreamChannel {
  return {
    register: (id, handler) => {
      if (handlers.has(id)) return false;
      handlers.set(id, handler);
      return true;
    },
    unregister: (id) => {
      handlers.delete(id);
    },
    send: (frame) => {
      frames.push(frame);
      return true;
    },
    isAlive: () => true,
  };
}

function makeAudit(
  audits: Rig['audits'],
  throws: boolean,
): { write(action: string, pluginId: string, detail: Record<string, unknown>): void } {
  return {
    write: (action: string, pluginId: string, detail: Record<string, unknown>) => {
      if (throws) throw new Error('audit down');
      audits.push({ action, pluginId, detail });
    },
  };
}

function createRig(options: RigOptions = {}): Rig {
  const calls: FetchCall[] = [];
  const audits: Rig['audits'] = [];
  const denies: string[] = [];
  const frames: Record<string, unknown>[] = [];
  const handlers = new Map<string, StreamFrameHandler>();
  let counter = 0;
  const clock = options.clock || (() => 1_700_000_000_000);
  const channel = makeChannel(frames, handlers);
  const fetchImpl: FetchImpl =
    options.fetchPinned || (async () => new Response(null, { status: 204 }));
  const controller = createHttpStreamController({
    clock,
    audit: makeAudit(audits, options.auditThrows === true),
    timings: options.timings,
    lookup: options.lookup || (async () => PUBLIC),
    fetchPinned: (async (url: string, init: unknown, addresses: DnsAddress[]) => {
      const call: FetchCall = { url, init: init as Record<string, unknown>, addresses };
      calls.push(call);
      return fetchImpl(call);
    }) as never,
  });
  const plugin = makePlugin(options);
  const nextId = (): string => {
    counter += 1;
    return counter.toString(16).padStart(32, '0');
  };
  return {
    controller,
    plugin,
    calls,
    audits,
    denies,
    frames,
    channel,
    handlers,
    nextId,
    dispatch: (params, dispatchOptions = {}) => {
      const streamId = dispatchOptions.streamId || nextId();
      return controller.dispatch(plugin, params, {
        channel,
        streamId,
        deny: (reason) => denies.push(reason),
      });
    },
    sentFor: (sessionId, type) =>
      frames.filter((frame) => frame.sessionId === sessionId && frame.type === type),
  };
}

function makePlugin(options: RigOptions): HttpStreamPluginIdentity {
  return {
    id: 'zz-unit-stream',
    version: '1.0.0',
    permissions: {
      network: options.network || [
        'example.com',
        '*.wild.example',
        'port.example:8443',
        '127.0.0.1:8080',
      ],
      allowPrivateNetwork: options.allowPrivateNetwork === true,
      hostApi: ['http.request'],
      publicHttp: false,
    },
  };
}

function isCode(code: string) {
  return (err: unknown) => {
    const value = err as { code?: string; extra?: { code?: string } };
    return (value?.extra?.code || value?.code) === code;
  };
}

async function expectReject(rig: Rig, params: unknown, code: string): Promise<void> {
  await assert.rejects(() => rig.dispatch(params), isCode(code));
}

async function checkAddress(address: string, allowPrivate: boolean, ok: boolean): Promise<void> {
  const family = address.includes(':') ? 6 : 4;
  const rig = createRig({
    network: ['target.example', '127.0.0.1:8080', '169.254.169.254'],
    allowPrivateNetwork: allowPrivate,
    lookup: async () => [{ address, family }],
  });
  const url = address === '127.0.0.1' ? 'https://127.0.0.1:8080/' : 'https://target.example/';
  if (ok) {
    const result = await rig.dispatch({ url });
    assert.equal(result.status, 204, `${address} allow=${allowPrivate}`);
    assert.equal(rig.calls.length, 1);
  } else {
    await assert.rejects(() => rig.dispatch({ url }), isCode('network_denied'));
    assert.equal(rig.calls.length, 0, `${address} allow=${allowPrivate} must not connect`);
  }
}

test('AC-10 URL/协议/白名单/头参数校验：拒绝非法输入且不触达 fetch', async () => {
  const rig = createRig();
  await expectReject(rig, null, 'invalid_params');
  await expectReject(rig, { url: 'https://example.com/', extra: 1 }, 'invalid_params');
  await expectReject(rig, { url: 'https://example.com/', hasBody: true }, 'invalid_params');
  await expectReject(rig, { url: 'https://example.com/', method: 'TRACE' }, 'invalid_params');
  await expectReject(
    rig,
    { url: 'https://example.com/', method: 'GET', _streamBody: true },
    'invalid_params',
  );
  await expectReject(rig, { url: 'https://example.com/a b' }, 'invalid_params');
  await expectReject(rig, { url: 'https://example.com/\u0001' }, 'invalid_params');
  await expectReject(rig, { url: 'ftp://example.com/' }, 'network_denied');
  await expectReject(rig, { url: 'https://user:pass@example.com/' }, 'network_denied');
  await expectReject(rig, { url: 'https://evil.example/' }, 'network_denied');
  await expectReject(rig, { url: 'https://port.example:9999/' }, 'network_denied');
  await expectReject(rig, { url: 'http://example.com/' }, 'network_denied');
  await expectReject(
    rig,
    { url: 'https://example.com/', headers: { host: 'x' } },
    'invalid_params',
  );
  await expectReject(
    rig,
    { url: 'https://example.com/', headers: { connection: 'x' } },
    'invalid_params',
  );
  await expectReject(
    rig,
    { url: 'https://example.com/', headers: { 'content-length': '1' } },
    'invalid_params',
  );
  await expectReject(
    rig,
    { url: 'https://example.com/', headers: { 'x-bad': 'a\r\nb' } },
    'invalid_params',
  );
  await expectReject(
    rig,
    { url: 'https://example.com/', headers: { 'x-big': 'a'.repeat(4097) } },
    'invalid_params',
  );
  assert.equal(rig.calls.length, 0);
  assert.ok(rig.denies.includes('invalid_params'));
  assert.ok(rig.denies.includes('network_denied'));
  assert.ok(rig.audits.every((row) => row.action === 'plugin_host.http_stream'));
  for (const row of rig.audits) {
    assert.equal(row.detail.result, 'failed');
    assert.equal(row.detail.errorCategory, 'network_denied');
    assert.equal(JSON.stringify(row).includes('evil.example'), false);
  }
  assert.equal(rig.controller.stats().active, 0);
});

test('AC-10 白名单匹配：精确 / *. 通配 / 端口，以及公网与 allowPrivateNetwork http 边界', async () => {
  const rig = createRig({
    lookup: async (host) =>
      host === 'private.example' ? [{ address: '127.0.0.5', family: 4 }] : PUBLIC,
    network: ['example.com', '*.wild.example', 'port.example:8443', 'private.example'],
  });
  for (const url of [
    'https://example.com/',
    'https://a.wild.example/',
    'https://wild.example/',
    'https://port.example:8443/',
  ]) {
    const result = await rig.dispatch({ url });
    assert.equal(result.status, 204, url);
  }
  await assert.rejects(
    () => rig.dispatch({ url: 'https://private.example/' }),
    isCode('network_denied'),
  );
  await assert.rejects(
    () => rig.dispatch({ url: 'https://port.example:9999/' }),
    isCode('network_denied'),
  );
  const privateRig = createRig({
    lookup: async () => [{ address: '127.0.0.5', family: 4 }],
    network: ['private.example'],
    allowPrivateNetwork: true,
  });
  assert.equal((await privateRig.dispatch({ url: 'http://private.example/x' })).status, 204);
  assert.equal((await privateRig.dispatch({ url: 'https://private.example/x' })).status, 204);
  const publicHttpRig = createRig({
    lookup: async () => PUBLIC,
    network: ['example.com'],
    allowPrivateNetwork: true,
  });
  await assert.rejects(
    () => publicHttpRig.dispatch({ url: 'http://example.com/' }),
    isCode('network_denied'),
  );
});

test('AC-10 地址策略：私网/回环/链路本地/CGNAT/组播/保留/IPv6 内嵌/元数据/NAT64 与固定 IP', async () => {
  const privates = ['127.0.0.1', '224.0.0.1', ...PRIVATE_V4];
  for (const address of privates) {
    await checkAddress(address, false, false);
    await checkAddress(address, true, true);
  }
  await checkAddress('93.184.216.34', false, true);
  for (const address of [
    '169.254.169.254',
    '100.100.100.200',
    'fd00:ec2::254',
    '64:ff9b:a9fe:a9fe::',
    ['64', 'ff9b', '1', 'a9fe', 'a9', 'fe00', '', ''].join(':'),
  ]) {
    await checkAddress(address, false, false);
    await checkAddress(address, true, false);
  }
  const unknownNat64 = ['64', 'ff9b', '0', '7f00', '1', '', ''].join(':');
  for (const address of ['::1', 'fdfe:dcba:9876::1', unknownNat64]) {
    await checkAddress(address, false, false);
    if (address !== unknownNat64) await checkAddress(address, true, true);
    else await checkAddress(address, true, false);
  }
  await checkAddress('::' + 'ffff:127.0.0.1', false, false);
  await checkAddress('::' + 'ffff:169.254.169.254', true, false);
  const mixed = createRig({
    lookup: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ],
  });
  await assert.rejects(
    () => mixed.dispatch({ url: 'https://example.com/' }),
    isCode('network_denied'),
  );
  const pinned = createRig({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  await pinned.dispatch({ url: 'https://example.com/x' });
  assert.deepEqual(pinned.calls[0].addresses, PUBLIC);
  const dnsFail = createRig({ lookup: async () => Promise.reject(new Error('ENOTFOUND')) });
  await assert.rejects(
    () => dnsFail.dispatch({ url: 'https://example.com/' }),
    isCode('network_denied'),
  );
});

function redirectRig(handler: FetchImpl, options: RigOptions = {}): Rig {
  return createRig({
    lookup: async (host) => (host === 'b.example' ? [{ address: '8.8.8.8', family: 4 }] : PUBLIC),
    network: ['a.example', 'b.example', 'example.com'],
    ...options,
    fetchPinned: handler,
  });
}

async function checkRedirectHeaders(): Promise<void> {
  const same = redirectRig(async (call) =>
    call.url.endsWith('/start')
      ? new Response(null, { status: 302, headers: { location: '/next' } })
      : new Response(null, { status: 204 }),
  );
  const sameResult = await same.dispatch({
    url: 'https://a.example/start',
    headers: { Authorization: 'Bearer secret', 'X-Trace': 'keep' },
  });
  assert.equal(sameResult.status, 204);
  assert.equal(same.calls.length, 2);
  assert.equal(same.calls[1].url, 'https://a.example/next');
  const sameHeaders = same.calls[1].init.headers as Record<string, unknown>;
  assert.equal(sameHeaders.Authorization, 'Bearer secret');
  assert.equal(sameHeaders['X-Trace'], 'keep');
  assert.deepEqual(same.calls[1].addresses, PUBLIC);
  const cross = redirectRig(async (call) =>
    call.url.endsWith('/start')
      ? new Response(null, { status: 302, headers: { location: 'https://b.example/next' } })
      : new Response(null, { status: 204 }),
  );
  await cross.dispatch({
    url: 'https://a.example/start',
    headers: {
      Authorization: 'Bearer secret',
      Cookie: 'sid=1',
      'X-Api-Key': 'k',
      'X-Auth-Token': 't',
      'X-Partner-Token': 'pt',
      'X-Trace': 'keep',
    },
  });
  assert.equal(cross.calls.length, 2);
  assert.equal(cross.calls[1].url, 'https://b.example/next');
  const crossHeaders = cross.calls[1].init.headers as Record<string, unknown>;
  for (const name of ['Authorization', 'Cookie', 'X-Api-Key', 'X-Auth-Token', 'X-Partner-Token']) {
    assert.equal(crossHeaders[name], undefined, name);
  }
  assert.equal(crossHeaders['X-Trace'], 'keep');
  assert.deepEqual(cross.calls[1].addresses, [{ address: '8.8.8.8', family: 4 }]);
}

async function checkRedirectMethods(): Promise<void> {
  const post = redirectRig(async (call) =>
    call.url.endsWith('/start')
      ? new Response(null, { status: 302, headers: { location: '/next' } })
      : new Response(null, { status: 204 }),
  );
  await post.dispatch({
    url: 'https://a.example/start',
    method: 'POST',
    headers: {},
    _streamBody: true,
  });
  assert.equal(post.calls[1].init.method, 'GET');
  assert.equal(post.calls[1].init.body, undefined);
  const seeOther = redirectRig(async (call) =>
    call.url.endsWith('/start')
      ? new Response(null, { status: 303, headers: { location: '/next' } })
      : new Response(null, { status: 204 }),
  );
  await seeOther.dispatch({ url: 'https://a.example/start', method: 'PUT', headers: {} });
  assert.equal(seeOther.calls[1].init.method, 'GET');
}

test('AC-10 重定向：同主机保留/跨主机剥离敏感头、逐跳 DNS 固定、方法与 body 语义', async () => {
  await checkRedirectHeaders();
  await checkRedirectMethods();
});

async function checkBodyRedirectFailClosed(): Promise<void> {
  const bodyRedirect = redirectRig(
    async () => new Response(null, { status: 307, headers: { location: '/next' } }),
  );
  const id = bodyRedirect.nextId();
  await assert.rejects(
    () =>
      bodyRedirect.dispatch(
        { url: 'https://a.example/start', method: 'POST', headers: {}, _streamBody: true },
        { streamId: id },
      ),
    isCode('network_denied'),
  );
  assert.equal(bodyRedirect.calls.length, 1, 'streaming body redirect must not replay');
  assert.ok(bodyRedirect.sentFor(id, 'outbound-stream-body-cancel').length >= 1);
  assert.equal(bodyRedirect.denies.includes('network_denied'), true);
  assert.ok(
    bodyRedirect.audits.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'network_denied',
    ),
  );
}

async function checkRedirectRejections(): Promise<void> {
  const notModified = redirectRig(
    async () => new Response(null, { status: 304, headers: { etag: '"v1"' } }),
  );
  const nm = await notModified.dispatch({ url: 'https://a.example/x' });
  assert.equal(nm.status, 304);
  assert.equal(nm.headers.etag, '"v1"');
  assert.equal(notModified.calls.length, 1);
  const cases: Array<[FetchImpl, number]> = [
    [async () => new Response(null, { status: 302 }), 1],
    [async () => new Response(null, { status: 307, headers: { location: '/loop' } }), 4],
    [async () => new Response(null, { status: 302, headers: { location: 'http://[bad' } }), 1],
    [
      async () => new Response(null, { status: 302, headers: { location: 'http://a.example/x' } }),
      1,
    ],
    [
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
      1,
    ],
  ];
  for (const [handler, expectedCalls] of cases) {
    const rig = redirectRig(handler);
    await assert.rejects(
      () => rig.dispatch({ url: 'https://a.example/x' }),
      isCode('network_denied'),
    );
    assert.equal(rig.calls.length, expectedCalls);
  }
}

test('AC-10 流式请求体重定向 fail-closed 且不重放；304 按普通响应；缺失 Location/超限/降级拒绝', async () => {
  await checkBodyRedirectFailClosed();
  await checkRedirectRejections();
});

test('AC-10 响应头过滤与 TLS/上游错误固定文案：不泄露 URL/凭据/上游正文', async () => {
  const headersRig = createRig({
    lookup: async () => PUBLIC,
    fetchPinned: async () =>
      new Response(null, {
        status: 200,
        headers: [
          ['content-type', 'text/plain; charset=utf-8'],
          ['x-custom', 'value'],
          ['connection', 'keep-alive'],
          ['set-cookie', 'a=1; Path=/'],
          ['set-cookie', 'b=2'],
        ],
      }),
  });
  const res = await headersRig.dispatch({ url: 'https://example.com/' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(res.headers['x-custom'], 'value');
  assert.equal(res.headers.connection, undefined);
  assert.equal(res.headers['set-cookie'], 'a=1; Path=/\nb=2');
  assert.ok(headersRig.audits.some((row) => row.action === 'plugin_host.http_stream'));
  const tlsRig = createRig({
    lookup: async () => PUBLIC,
    fetchPinned: async () => {
      throw new Error('self-signed certificate for https://example.com?token=SECRET-UPSTREAM');
    },
  });
  await assert.rejects(
    () =>
      tlsRig.dispatch({
        url: 'https://example.com/',
        headers: { authorization: 'Bearer TOP-SECRET' },
      }),
    (err: { code?: string; extra?: { code?: string }; message?: string }) => {
      assert.equal(err.extra?.code || err.code, 'network_denied');
      const text = String(err.message || '');
      assert.equal(text.includes('SECRET-UPSTREAM'), false);
      assert.equal(text.includes('TOP-SECRET'), false);
      assert.equal(text.includes('example.com'), false);
      return true;
    },
  );
  assert.equal(tlsRig.calls.length, 1);
  assert.ok(tlsRig.denies.includes('network_denied'));
  assert.ok(
    tlsRig.audits.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'network_denied',
    ),
  );
  assert.equal(JSON.stringify(tlsRig.audits).includes('TOP-SECRET'), false);
});

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkTimeoutBasics(): Promise<void> {
  const hangRig = createRig({
    timings: { headTimeoutMs: 40, idleMs: 5000, stallMs: 5000, totalMs: 5000 },
    lookup: async () => PUBLIC,
    fetchPinned: ({ init }) =>
      new Promise((_resolve, reject) => {
        const signal = init.signal as AbortSignal;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
  });
  const started = Date.now();
  await assert.rejects(
    () => hangRig.dispatch({ url: 'https://example.com/' }),
    isCode('network_denied'),
  );
  assert.ok(Date.now() - started < 500);
  assert.ok(
    hangRig.audits.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'network_denied',
    ),
  );
  assert.equal(hangRig.controller.stats().active, 0);
}

async function checkIdleAndIdleBodyLimits(): Promise<void> {
  const idleRig = createRig({
    timings: { idleMs: 60, stallMs: 60, totalMs: 5000, headTimeoutMs: 1000 },
    lookup: async () => PUBLIC,
    fetchPinned: async () =>
      new Response(new ReadableStream({ start() {} }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
  });
  const idleId = idleRig.nextId();
  const idleResult = await idleRig.dispatch({ url: 'https://example.com/' }, { streamId: idleId });
  assert.equal(idleResult.status, 200);
  const idleHandler = idleRig.handlers.get(idleId);
  assert.ok(idleHandler);
  idleHandler.onFrame({ type: 'outbound-stream-pull', sessionId: idleId, count: 4 });
  await wait(200);
  assert.ok(idleRig.sentFor(idleId, 'outbound-stream-error').length >= 1);
  assert.equal(idleRig.controller.stats().active, 0);
  assert.ok(
    idleRig.audits.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'network_denied',
    ),
  );
}

async function checkOversizeAndSplitting(): Promise<void> {
  const overRig = createRig({
    timings: { maxResponseBytes: 100, idleMs: 2000, stallMs: 2000, totalMs: 5000 },
    lookup: async () => PUBLIC,
    fetchPinned: async () =>
      new Response('a'.repeat(300), { status: 200, headers: { 'content-type': 'text/plain' } }),
  });
  const overId = overRig.nextId();
  await overRig.dispatch({ url: 'https://example.com/' }, { streamId: overId });
  overRig.handlers
    .get(overId)
    ?.onFrame({ type: 'outbound-stream-pull', sessionId: overId, count: 4 });
  await wait(80);
  assert.ok(overRig.sentFor(overId, 'outbound-stream-error').length >= 1);
  assert.equal(overRig.sentFor(overId, 'outbound-stream-chunk').length, 0);
  assert.equal(overRig.controller.stats().active, 0);
  const splitRig = createRig({
    timings: { idleMs: 2000, stallMs: 2000, totalMs: 5000 },
    lookup: async () => PUBLIC,
    fetchPinned: async () =>
      new Response(Buffer.alloc(40 * 1024, 0x61), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      }),
  });
  const splitId = splitRig.nextId();
  await splitRig.dispatch({ url: 'https://example.com/' }, { streamId: splitId });
  splitRig.handlers
    .get(splitId)
    ?.onFrame({ type: 'outbound-stream-pull', sessionId: splitId, count: 4 });
  await wait(80);
  const chunks = splitRig.sentFor(splitId, 'outbound-stream-chunk');
  assert.equal(chunks.length, 3);
  let total = 0;
  for (const chunk of chunks) {
    const data = Buffer.from(String(chunk.data), 'base64');
    assert.ok(data.length > 0 && data.length <= 16 * 1024);
    total += data.length;
  }
  assert.equal(total, 40 * 1024);
  assert.ok(splitRig.sentFor(splitId, 'outbound-stream-end').length >= 1);
  assert.equal(splitRig.controller.stats().active, 0);
}

test('AC-09/AC-10 首包超时、idle/stall 中止、响应超限与拉取信用/分块（16 KiB）', async () => {
  await checkTimeoutBasics();
  await checkIdleAndIdleBodyLimits();
  await checkOversizeAndSplitting();
});

test('AC-09 并发限额（每插件/全局）、abort 帧与审计失败不阻断释放', async () => {
  const deferred: Array<() => void> = [];
  const concRig = createRig({
    timings: { concurrencyPerPlugin: 1, concurrencyGlobal: 1, headTimeoutMs: 2000 },
    lookup: async () => PUBLIC,
    fetchPinned: () =>
      new Promise((resolve) => {
        deferred.push(() => resolve(new Response(null, { status: 204 })));
      }),
  });
  const first = concRig.dispatch({ url: 'https://example.com/a' });
  await wait(10);
  await assert.rejects(
    () => concRig.dispatch({ url: 'https://example.com/b' }),
    isCode('rate_limited'),
  );
  assert.ok(concRig.denies.includes('rate_limited'));
  assert.equal(concRig.controller.stats().active, 1);
  deferred.shift()?.();
  assert.equal((await first).status, 204);
  assert.equal(concRig.controller.stats().active, 0);
  const second = concRig.dispatch({ url: 'https://example.com/c' });
  await wait(10);
  deferred.shift()?.();
  assert.equal((await second).status, 204);
  const abortRig = createRig({
    lookup: async () => PUBLIC,
    fetchPinned: ({ init }) =>
      new Promise((_resolve, reject) => {
        const signal = init.signal as AbortSignal;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
  });
  const abortId = abortRig.nextId();
  const pending = abortRig.dispatch({ url: 'https://example.com/' }, { streamId: abortId });
  await wait(10);
  const handler = abortRig.handlers.get(abortId);
  assert.ok(handler);
  handler.onFrame({ type: 'outbound-stream-abort', sessionId: abortId });
  await assert.rejects(() => pending, isCode('network_denied'));
  assert.ok(abortRig.audits.some((row) => row.detail.result === 'aborted'));
  assert.equal(abortRig.controller.stats().active, 0);
  assert.equal(abortRig.handlers.size, 0);
  const throwingRig = createRig({
    auditThrows: true,
    lookup: async () => PUBLIC,
    fetchPinned: async () => new Response(null, { status: 204 }),
  });
  const result = await throwingRig.dispatch({ url: 'https://example.com/' });
  assert.equal(result.status, 204);
  assert.equal(throwingRig.controller.stats().active, 0);
  assert.equal(throwingRig.handlers.size, 0);
});

test('AC-09 拉取信用非法帧终止本会话且不影响其他会话/后续请求', async () => {
  const rig = createRig({
    lookup: async () => PUBLIC,
    fetchPinned: async () =>
      new Response(new ReadableStream({ start() {} }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
  });
  const badId = rig.nextId();
  await rig.dispatch({ url: 'https://example.com/a' }, { streamId: badId });
  const handler = rig.handlers.get(badId);
  assert.ok(handler);
  handler.onFrame({ type: 'outbound-stream-pull', sessionId: badId, count: 9 });
  await wait(30);
  assert.ok(rig.sentFor(badId, 'outbound-stream-error').length >= 1);
  assert.equal(rig.handlers.has(badId), false);
  assert.equal(rig.controller.stats().active, 0);
  const okRig = await rig.dispatch({ url: 'https://example.com/b' });
  assert.equal(okRig.status, 200);
  assert.ok(
    rig.audits.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'invalid_params',
    ),
  );
});

test('AC-08/AC-09 abort 审计类别区分客户端/超时/停用/崩溃/关闭', async () => {
  const cases: Array<[StreamCancelReason, string]> = [
    ['client_aborted', 'client_aborted'],
    ['timeout', 'plugin_timeout'],
    ['plugin_stop', 'plugin_stop'],
    ['plugin_unavailable', 'plugin_unavailable'],
    ['host_shutdown', 'plugin_unavailable'],
  ];
  for (const [reason, expected] of cases) {
    const rig = createRig({
      lookup: async () => PUBLIC,
      fetchPinned: ({ init }) =>
        new Promise((_resolve, reject) => {
          const signal = init.signal as AbortSignal;
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
    });
    const id = rig.nextId();
    const pending = rig.dispatch({ url: 'https://example.com/' }, { streamId: id });
    await wait(10);
    const handler = rig.handlers.get(id);
    assert.ok(handler);
    handler.onAbort(reason);
    await assert.rejects(() => pending, isCode('network_denied'));
    const row = rig.audits.find((item) => item.detail.result === 'aborted');
    assert.equal(row?.detail.errorCategory, expected, reason);
    assert.equal(rig.controller.stats().active, 0);
    assert.equal(rig.handlers.has(id), false);
  }
});

test('AC-09/AC-10 启动拒绝写 api_denied、响应头后运行期失败不写；意外错误归 internal', async () => {
  const idleRig = createRig({
    timings: { idleMs: 60, stallMs: 60, totalMs: 5000, headTimeoutMs: 1000 },
    lookup: async () => PUBLIC,
    fetchPinned: async () =>
      new Response(new ReadableStream({ start() {} }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
  });
  const idleId = idleRig.nextId();
  await idleRig.dispatch({ url: 'https://example.com/' }, { streamId: idleId });
  idleRig.handlers
    .get(idleId)
    ?.onFrame({ type: 'outbound-stream-pull', sessionId: idleId, count: 4 });
  await wait(200);
  assert.equal(idleRig.denies.length, 0, 'runtime post-head failure must not write api_denied');
  assert.ok(
    idleRig.audits.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'network_denied',
    ),
  );
  const policyRig = createRig({
    network: ['example.com'],
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  await assert.rejects(
    () => policyRig.dispatch({ url: 'https://example.com/' }),
    isCode('network_denied'),
  );
  assert.deepEqual(policyRig.denies, ['network_denied']);
  const internalRig = createRig({
    lookup: async () => PUBLIC,
    fetchPinned: async () => ({}) as Response,
  });
  await assert.rejects(
    () => internalRig.dispatch({ url: 'https://example.com/' }),
    isCode('internal'),
  );
  assert.ok(
    internalRig.audits.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'internal',
    ),
  );
  assert.equal(internalRig.denies.length, 0);
  assert.equal(internalRig.controller.stats().active, 0);
});

test('AC-15 帧大小：宿主发送 ≤32 KiB，child 入站超大帧终止本会话', async () => {
  const frames: unknown[] = [];
  const ctx = {
    state: {
      exited: false,
      child: { connected: true, send: (message: unknown) => frames.push(message) },
      streams: new Map(),
    },
  };
  const channel = createChildStreamChannel(ctx as never);
  const smallFrame = {
    type: 'http-stream-response-end',
    sessionId: 'a'.repeat(32),
    pad: 'x'.repeat(20 * 1024),
  };
  assert.equal(channel.send(smallFrame), true);
  assert.equal(
    channel.send({
      type: 'http-stream-response-end',
      sessionId: 'a'.repeat(32),
      pad: 'x'.repeat(33 * 1024),
    }),
    false,
  );
  assert.equal(frames.length, 1);
  const out: Array<Record<string, unknown>> = [];
  const runtime = createHttpStreamRuntime({
    send: (frame) => out.push(frame),
    getModule: () => ({ handleHttp: async () => undefined }),
  });
  const sessionId = 'b'.repeat(32);
  runtime.onFrame({
    type: 'http-stream-open',
    sessionId,
    method: 'GET',
    path: '/',
    query: {},
    headers: {},
    requestId: 'r',
    hasBody: false,
  });
  runtime.onFrame({
    type: 'http-stream-body-chunk',
    sessionId,
    seq: 0,
    data: 'x'.repeat(40 * 1024),
  });
  assert.ok(out.some((frame) => frame.type === 'http-stream-response-error'));
});

test('AC-08/AC-09 outbound runner 正常终态移除 AbortSignal 监听', async () => {
  const mod = await import('../src/modules/plugin-host/runner-outbound/runner-entry.js');
  let streamId = '';
  let removed = 0;
  const listeners: Array<() => void> = [];
  const signal = {
    aborted: false,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.push(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      removed += listeners.filter((item) => item === listener).length;
    },
  };
  const runtime = mod.createOutboundStreamRuntime({
    send: () => undefined,
    callHost: async (_method, _params, extra) => {
      streamId = String((extra as { streamId?: string } | undefined)?.streamId || '');
      return { status: 200, headers: { 'content-type': 'text/plain' } };
    },
  });
  const stream = (await mod.httpStream({
    url: 'https://example.com/',
    signal,
  })) as { body: AsyncIterable<Uint8Array> };
  assert.equal(streamId.length, 32);
  assert.equal(listeners.length, 1);
  const iterator = stream.body[Symbol.asyncIterator]();
  const pendingNext = iterator.next();
  runtime.onFrame({ type: 'outbound-stream-end', sessionId: streamId });
  const next = await pendingNext;
  assert.equal(next.done, true);
  assert.equal(removed, 1);
  let removedError = 0;
  const listeners2: Array<() => void> = [];
  const signal2 = {
    aborted: false,
    addEventListener: (_type: string, listener: () => void) => {
      listeners2.push(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      removedError += listeners2.filter((item) => item === listener).length;
    },
  };
  streamId = '';
  const stream2 = (await mod.httpStream({
    url: 'https://example.com/',
    signal: signal2,
  })) as { body: AsyncIterable<Uint8Array> };
  assert.equal(streamId.length, 32);
  assert.equal(listeners2.length, 1);
  const iterator2 = stream2.body[Symbol.asyncIterator]();
  const pendingNext2 = iterator2.next();
  runtime.onFrame({ type: 'outbound-stream-error', sessionId: streamId });
  await assert.rejects(
    () => pendingNext2,
    (err: { code?: string }) => err?.code === 'network_denied',
  );
  assert.equal(removedError, 1);
});
