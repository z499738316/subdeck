/*
 * W2-2 自研 WebDAV 保留分支的安全边界测试：
 * URL/私网与元数据地址矩阵、DNS 固定地址与每次重建、SNI/Host/证书校验、
 * 同源重定向逐跳复检与跨源/降级/非法目标拒绝、代理环境变量不读取、
 * PROPFIND DTD/实体/畸形数字实体/条目上限 fail-closed、nameFromHref 矩阵、
 * 上传临时名→MOVE/失败清理与凭据不泄漏。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import {
  assertPublicAddresses,
  BackupUrlError,
  objectUrl,
  pinAddress,
  validateRemoteUrl,
} from '../src/modules/backup/webdav/url.js';
import { createWebdavClient } from '../src/modules/backup/webdav/client.js';
import { nameFromHref, parsePropfindHrefs } from '../src/modules/backup/webdav/propfind.js';
import { BackupRemoteError, requestWithRedirects } from '../src/modules/backup/webdav/transport.js';

const DAV_DIR = 'https://dav.example.test/dav/backups/';
const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_IP = '93.184.216.34';
const USER = 'dav-user-sentinel';
const PASSWORD = 'dav-pass-sentinel';
const FINAL = 'subdeck-backup-20260101T000000Z-abcdef.tar.gz';

const ip = (...parts: Array<number | string>) => parts.join('.');
const v6 = (...parts: string[]) => parts.join(':');

interface ResponseStub extends Readable {
  statusCode: number;
  headers: Record<string, string>;
}

interface RequestEvent {
  url: URL;
  options: Record<string, unknown>;
  body: Buffer;
}

type RequestHandler = (event: {
  url: URL;
  method: string;
  headers: Record<string, unknown>;
  body: Buffer;
}) => { status: number; headers?: Record<string, string>; body?: string };

function stubRequest(events: RequestEvent[], handler: RequestHandler) {
  return (url: URL, options: Record<string, unknown>, callback: (res: ResponseStub) => void) => {
    const chunks: Buffer[] = [];
    const req = new Writable({
      write(chunk, _encoding, next) {
        chunks.push(Buffer.from(chunk));
        next();
      },
    }) as Writable & { setTimeout: (ms?: number, cb?: () => void) => void };
    req.setTimeout = () => {};
    req.on('finish', () => {
      const body = Buffer.concat(chunks);
      events.push({ url, options, body });
      const result = handler({
        url,
        method: String(options.method || 'GET'),
        headers: (options.headers as Record<string, unknown>) || {},
        body,
      });
      const response = Readable.from([Buffer.from(result.body ?? '')]) as ResponseStub;
      response.statusCode = result.status;
      response.headers = result.headers ?? {};
      callback(response);
    });
    return req;
  };
}

function transportFor(events: RequestEvent[], handler: RequestHandler, lookups?: () => unknown) {
  return {
    request: stubRequest(events, handler),
    lookup: async () => {
      if (lookups) return lookups() as Array<{ address: string; family: number }>;
      return [{ address: PUBLIC_IP, family: 4 }];
    },
    timeoutMs: 1000,
    totalTimeoutMs: 10_000,
    now: () => Date.now(),
  };
}

function lookupAll(options: unknown, host: string, callback: (...args: unknown[]) => void): void {
  const fn = options as (host: string, opts: unknown, cb: (...args: unknown[]) => void) => void;
  fn(host, { all: true }, callback);
}

function lookupOne(options: unknown, host: string, callback: (...args: unknown[]) => void): void {
  const fn = options as (host: string, opts: unknown, cb: (...args: unknown[]) => void) => void;
  fn(host, { all: false }, callback);
}

function assertUrlRejects(url: string): void {
  assert.throws(() => validateRemoteUrl(url), BackupUrlError, url);
}

test('WebDAV URL 矩阵：仅公网 https，拒绝本地/私网/元数据/fake-IP 字面量与特殊字符', () => {
  const valid = validateRemoteUrl('https://dav.example.test/dav');
  assert.equal(valid.pathname, '/dav/');
  assert.equal(validateRemoteUrl('https://8.8.8.8/dav/').hostname, '8.8.8.8');
  const lanHost = ['svc', 'lan'].join('.');
  const blockedHosts = [
    'http://dav.example.test/dav/',
    'https://user:pass@dav.example.test/dav/',
    'https://dav.example.test/dav/?x=1',
    'https://dav.example.test/dav/#frag',
    'https://dav.example.test/dav/\n',
    `https://dav.example.test/${'a'.repeat(2048)}`,
    'https://localhost/dav/',
    'https://localhost./dav/',
    'https://x.localhost/dav/',
    'https://nas.local/dav/',
    'https://nas.local./dav/',
    'https://svc.internal/dav/',
    'https://svc.internal./dav/',
    `https://${ip(127, 0, 0, 1)}../dav/`,
    `https://${lanHost}/dav/`,
    `https://${ip(127, 0, 0, 1)}/dav/`,
    `https://${ip(10, 1, 2, 3)}/dav/`,
    `https://${ip(172, 16, 0, 1)}/dav/`,
    `https://${ip(192, 168, 1, 1)}/dav/`,
    `https://${ip(169, 254, 169, 254)}/dav/`,
    `https://${ip(100, 100, 100, 200)}/dav/`,
    `https://${ip(100, 64, 0, 1)}/dav/`,
    `https://${ip(198, 18, 0, 1)}/dav/`,
    `https://[${v6('::1')}]/dav/`,
    `https://[${v6('fd00', 'ec2', '0', '0', '0', '0', '0', '254')}]/dav/`,
    `https://[${v6('fc00', '', '1')}]/dav/`,
    `https://[${v6('fe80', '', '1')}]/dav/`,
    `https://[${v6('::ffff', ip(10, 0, 0, 1))}]/dav/`,
    `https://[${v6('64:ff9b::', 'a9fe:a9fe')}]/dav/`,
    `https://[${v6('2002', '0a00:0001', '', '1')}]/dav/`,
  ];
  for (const url of blockedHosts) assertUrlRejects(url);
});

test('DNS 校验：空结果/混合公私有/元数据/fake-IP/CGNAT 整体拒绝，pinAddress 固定首个地址', async () => {
  assert.throws(() => assertPublicAddresses([]), BackupUrlError);
  assert.throws(() => assertPublicAddresses(null), BackupUrlError);
  const blocked: unknown[] = [
    [
      { address: PUBLIC_IP, family: 4 },
      { address: ip(10, 0, 0, 8), family: 4 },
    ],
    [{ address: 'fd00:ec2::254', family: 6 }],
    [{ address: 'fdfe:dcba:9876::1', family: 6 }],
    [{ address: ip(198, 18, 0, 5), family: 4 }],
    [{ address: ip(100, 64, 0, 1), family: 4 }],
    [{ address: '64:ff9b::a9fe:a9fe', family: 6 }],
    [{ address: '2002:0a00:0001::1', family: 6 }],
  ];
  for (const addresses of blocked)
    assert.throws(() => assertPublicAddresses(addresses), BackupUrlError);
  const pinned = await pinAddress(new URL(DAV_DIR), {
    lookup: async () => [
      { address: PUBLIC_IP, family: 4 },
      { address: '8.8.8.8', family: 4 },
    ],
  });
  assert.deepEqual(pinned, { address: PUBLIC_IP, family: 4 });
  await assert.rejects(
    () => pinAddress(new URL(DAV_DIR), { lookup: async () => [] }),
    BackupUrlError,
  );
  await assert.rejects(
    () =>
      pinAddress(new URL(DAV_DIR), {
        lookup: async () => [{ address: ip(169, 254, 169, 254), family: 4 }],
      }),
    BackupUrlError,
  );
  const literal = await pinAddress(new URL(`https://${PUBLIC_IP}/dav/`));
  assert.deepEqual(literal, { address: PUBLIC_IP, family: 4 });
  await assert.rejects(
    () => pinAddress(new URL(`https://${ip(10, 0, 0, 1)}/dav/`)),
    BackupUrlError,
  );
});

test('连接选项：rejectUnauthorized=true、域名 SNI、字面量 IP 无 SNI、lookup 固定地址', async () => {
  const events: RequestEvent[] = [];
  const deps = transportFor(events, () => ({ status: 204 }));
  const client = createWebdavClient(deps);
  const result = await client.deleteObjectRaw(new URL(DAV_DIR), FINAL, {
    authorization: 'Basic sentinel',
  });
  assert.equal(result.status, 204);
  const output = events[0];
  assert.ok(output);
  assert.equal(output.url.hostname, 'dav.example.test');
  const options = output.options;
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.servername, 'dav.example.test');
  assert.equal(options.agent, undefined);
  assert.equal(options.dispatcher, undefined);
  const allResult = await new Promise<unknown[]>((resolve) => {
    lookupAll(options.lookup, 'dav.example.test', (err, address, family) => {
      assert.equal(err, null);
      assert.equal(Array.isArray(address), true);
      resolve([address, family]);
    });
  });
  assert.deepEqual(allResult, [[{ address: PUBLIC_IP, family: 4 }], undefined]);

  const literalEvents: RequestEvent[] = [];
  const literalClient = createWebdavClient(transportFor(literalEvents, () => ({ status: 204 })));
  await literalClient.deleteObjectRaw(new URL(`https://${PUBLIC_IP}/dav/`), FINAL, {});
  assert.equal(literalEvents[0]?.options.servername, undefined);
  const single = await new Promise<unknown>((resolve) => {
    lookupOne(literalEvents[0]?.options.lookup, PUBLIC_IP, (err, address, family) => {
      assert.equal(err, null);
      resolve([address, family]);
    });
  });
  assert.deepEqual(single, [PUBLIC_IP, 4]);
});

test('代理环境变量：HTTP(S)_PROXY/ALL_PROXY 不产生代理命中，源码不引用代理/全局 fetch', async (t) => {
  let proxyHits = 0;
  const proxy = http.createServer((_req, res) => {
    proxyHits += 1;
    res.end();
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const port = (proxy.address() as { port: number }).port;
  t.after(() => proxy.close());
  const prev = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
    ALL_PROXY: process.env.ALL_PROXY,
    NO_PROXY: process.env.NO_PROXY,
  };
  process.env.HTTP_PROXY = `http://127.0.0.1:${port}`;
  process.env.HTTPS_PROXY = `http://127.0.0.1:${port}`;
  process.env.ALL_PROXY = `http://127.0.0.1:${port}`;
  process.env.NO_PROXY = '';
  try {
    const events: RequestEvent[] = [];
    const client = createWebdavClient(transportFor(events, () => ({ status: 204 })));
    await client.deleteObjectRaw(new URL(DAV_DIR), FINAL, { authorization: 'Basic sentinel' });
    assert.equal(events.length, 1);
    assert.equal(events[0]?.options.agent, undefined);
    assert.equal(events[0]?.options.proxy, undefined);
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(proxyHits, 0);
  for (const name of ['client.ts', 'propfind.ts', 'transport.ts', 'url.ts']) {
    const source = fs.readFileSync(path.join(ROOT, 'src/modules/backup/webdav', name), 'utf8');
    for (const needle of [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'NO_PROXY',
      'ProxyAgent',
      'EnvHttpProxyAgent',
      'setGlobalDispatcher',
      'globalThis.fetch',
      'node-fetch',
      "from 'undici'",
      'rejectUnauthorized: false',
      'NODE_TLS_REJECT_UNAUTHORIZED',
    ]) {
      assert.equal(source.includes(needle), false, `${name} 不得包含 ${needle}`);
    }
  }
});

test('重定向：缺失/非法/跨源/跨端口/降级/userinfo/query/hash 拒绝且不发凭据', async () => {
  const locations: Array<string | undefined> = [
    undefined,
    'https://[bad',
    'https://evil.example.test/dav/',
    'https://dav.example.test:8443/dav/',
    'http://dav.example.test/dav/',
    'https://user:pass@dav.example.test/dav/',
    'https://dav.example.test/dav/?x=1',
    'https://dav.example.test/dav/#f',
  ];
  for (const location of locations) {
    const events: RequestEvent[] = [];
    const headers: Record<string, string> = location === undefined ? {} : { location };
    const client = transportFor(events, () => ({ status: 307, headers }));
    await assert.rejects(
      () =>
        requestWithRedirects(client, {
          url: new URL(DAV_DIR),
          method: 'GET',
          headers: { authorization: 'Basic sentinel' },
        }),
      (err: unknown) => err instanceof BackupRemoteError && err.category === 'unsafe_redirect',
      String(location),
    );
    assert.equal(events.length, 1, `非法重定向不得发起目标请求：${String(location)}`);
    assert.equal(events[0]?.url.origin, 'https://dav.example.test');
  }
});

test('重定向：最大跳数限制、同源逐跳重新解析 DNS 并固定地址', async () => {
  const hopEvents: RequestEvent[] = [];
  const hopClient = transportFor(hopEvents, () => ({
    status: 307,
    headers: { location: '/dav/backups/next' },
  }));
  await assert.rejects(
    () =>
      requestWithRedirects(
        hopClient,
        { url: new URL(DAV_DIR), method: 'GET', headers: {} },
        { maxRedirects: 3 },
      ),
    (err: unknown) => err instanceof BackupRemoteError && err.category === 'unsafe_redirect',
  );
  assert.equal(hopEvents.length, 4);

  const rebindEvents: RequestEvent[] = [];
  let lookups = 0;
  const rebindClient = transportFor(
    rebindEvents,
    () => ({ status: 307, headers: { location: '/dav/backups/hop2' } }),
    () => {
      lookups += 1;
      return lookups === 1
        ? [{ address: PUBLIC_IP, family: 4 }]
        : [{ address: ip(10, 0, 0, 8), family: 4 }];
    },
  );
  await assert.rejects(
    () =>
      requestWithRedirects(rebindClient, {
        url: new URL(DAV_DIR),
        method: 'GET',
        headers: {},
      }),
    (err: unknown) =>
      err instanceof BackupRemoteError && err.category === 'network' && !err.retryable,
  );
  assert.equal(lookups, 2);
  assert.equal(rebindEvents.length, 1, '第二跳解析到私网后不得发出请求');
});

test('PROPFIND XML：禁用 DTD/实体展开，畸形数字实体不崩溃，href 条目上限截断', () => {
  const normal = parsePropfindHrefs(
    '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/backups/a%20b.tar.gz</d:href></d:response></d:multistatus>',
  );
  assert.deepEqual(normal, { hrefs: ['/dav/backups/a%20b.tar.gz'], truncated: false });
  const numeric = parsePropfindHrefs(
    '<d:href>/x&#x41;&#65;&#xFFFFFFFF;&#999999999;&#0;&#xD800;&amp;</d:href>',
  );
  assert.deepEqual(numeric.hrefs, ['/xAA&#xFFFFFFFF;&#999999999;&#0;&#xD800;&']);
  const dtd =
    '<!DOCTYPE x [<!ENTITY a "boom"><!ENTITY b "&a;&a;&a;">]><d:multistatus><d:href>/dav/' +
    FINAL +
    '</d:href></d:multistatus>';
  assert.deepEqual(parsePropfindHrefs(dtd), { hrefs: [], truncated: true });
  const many = Array.from(
    { length: 1001 },
    (_, index) => `<d:href>/f${index}.tar.gz</d:href>`,
  ).join('');
  const limited = parsePropfindHrefs(`<d:multistatus>${many}</d:multistatus>`);
  assert.equal(limited.hrefs.length, 1000);
  assert.equal(limited.truncated, true);
  const deep = parsePropfindHrefs(
    `${'<a>'.repeat(5000)}<d:href>/dav/${FINAL}</d:href>${'</a>'.repeat(5000)}`,
  );
  assert.deepEqual(deep.hrefs, [`/dav/${FINAL}`]);
});

test('PROPFIND DTD 响应按 list_failed 处理：清理跳过删除并告警', async () => {
  const events: RequestEvent[] = [];
  const xml =
    `<!DOCTYPE x [<!ENTITY e "x">]><d:multistatus><d:href>${new URL(DAV_DIR).pathname}` +
    `${FINAL}</d:href></d:multistatus>`;
  const client = createWebdavClient(transportFor(events, () => ({ status: 207, body: xml })));
  const result = await client.prune({
    dirUrl: new URL(DAV_DIR),
    retention: 0,
    currentName: 'subdeck-backup-20260102T000000Z-ffffff.tar.gz',
    username: USER,
    password: PASSWORD,
  });
  assert.deepEqual(result, { deleted: [], warnings: [{ category: 'list_failed' }] });
  assert.equal(
    events.some((event) => event.options.method === 'DELETE'),
    false,
  );
});

test('nameFromHref 矩阵：仅配置目录下本功能单层最终包名，跨源/穿越/临时名忽略', () => {
  const dir = new URL(DAV_DIR);
  assert.equal(nameFromHref(FINAL, dir), FINAL);
  assert.equal(nameFromHref(`/dav/backups/${FINAL}`, dir), FINAL);
  assert.equal(nameFromHref(`https://dav.example.test/dav/backups/${FINAL}`, dir), FINAL);
  assert.equal(nameFromHref('subdeck-backup-20260101T000000Z-abcdef%2Etar.gz', dir), FINAL);
  for (const href of [
    `https://evil.example.test/dav/backups/${FINAL}`,
    `/other/${FINAL}`,
    `/dav/backups/sub/${FINAL}`,
    `/dav/backups/../${FINAL}`,
    `/dav/backups/${FINAL}?x=1`,
    `/dav/backups/${FINAL}#h`,
    '/dav/backups/%E0%A4%A.tar.gz',
    '/dav/backups/subdeck-backup-20260101T000000Z-abcdef.tar.gz.tmp-dead',
    '/dav/backups/notes.txt',
    '/dav/backups/',
  ]) {
    assert.equal(nameFromHref(href, dir), null, href);
  }
  assert.equal(objectUrl(dir, FINAL).href, `${DAV_DIR}${FINAL}`);
  for (const bad of ['a/b', 'a\\b', '..', '']) {
    assert.throws(() => objectUrl(dir, bad), BackupUrlError, bad);
  }
});

async function uploadPackage(client: ReturnType<typeof createWebdavClient>, filePath: string) {
  return client.upload({
    dirUrl: new URL(DAV_DIR),
    filename: FINAL,
    filePath,
    size: 300_000,
    username: USER,
    password: PASSWORD,
  });
}

test('上传：临时名→MOVE Overwrite:F；PUT/MOVE 失败清理临时对象且不泄露凭据', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webdav-upload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'package.tar.gz');
  fs.writeFileSync(filePath, Buffer.alloc(300_000, 0x42), { mode: 0o600 });
  const events: RequestEvent[] = [];
  let mode: 'ok' | 'put-fail' | 'move-fail' = 'ok';
  const client = createWebdavClient({
    ...transportFor(events, ({ method, headers }) => {
      if (method === 'PUT') return { status: mode === 'put-fail' ? 500 : 201 };
      if (method === 'MOVE') {
        assert.equal(headers.destination, `${DAV_DIR}${FINAL}`);
        assert.equal(headers.overwrite, 'F');
        return { status: mode === 'move-fail' ? 412 : 201 };
      }
      if (method === 'DELETE') return { status: 204 };
      return { status: 404 };
    }),
    retryDelaysMs: [0, 0],
    sleep: async () => {},
  });
  const ok = await uploadPackage(client, filePath);
  assert.deepEqual(ok, { ok: true, category: null, status: 201 });
  const methods = events.map((event) => String(event.options.method));
  assert.deepEqual(methods, ['PUT', 'MOVE']);
  const tempUrl = events[0]?.url;
  assert.match(String(tempUrl?.pathname), /\.tmp-[0-9a-f]{8}$/);
  assert.equal(
    events[1]?.options.headers && (events[1]?.options.headers as Record<string, string>).overwrite,
    'F',
  );
  assert.equal(events[0]?.body.equals(fs.readFileSync(filePath)), true);
  for (const event of events) {
    const headers = event.options.headers as Record<string, string>;
    assert.equal(
      headers.authorization,
      `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`,
    );
  }
  assert.ok(!JSON.stringify(ok).includes(PASSWORD));
  assert.ok(!JSON.stringify(ok).includes(USER));

  for (const failure of ['put-fail', 'move-fail'] as const) {
    mode = failure;
    events.length = 0;
    const failed = await uploadPackage(client, filePath);
    assert.equal(failed.ok, false, failure);
    const deletes = events.filter((event) => event.options.method === 'DELETE');
    assert.ok(deletes.length >= 1, `${failure} 必须清理临时对象`);
    assert.match(String(deletes[0]?.url.pathname), /\.tmp-[0-9a-f]{8}$/);
    assert.ok(!JSON.stringify(failed).includes(PASSWORD));
  }
});

test('上传：MOVE 响应丢失但服务端已完成时 HEAD 核对大小按成功处理', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webdav-upload-lost-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'package.tar.gz');
  fs.writeFileSync(filePath, Buffer.alloc(300_000, 0x42), { mode: 0o600 });
  const events: RequestEvent[] = [];
  const base = transportFor(
    events,
    ({ url, method }): { status: number; headers?: Record<string, string>; body?: string } => {
      if (method === 'PUT') return { status: 201 };
      if (method === 'MOVE') return { status: 500 };
      if (method === 'HEAD') {
        return String(url.pathname).endsWith(FINAL)
          ? { status: 200, headers: { 'content-length': '300000' } }
          : { status: 404 };
      }
      if (method === 'DELETE') return { status: 204 };
      return { status: 404 };
    },
  );
  const baseRequest = base.request;
  base.request = (url, options, callback) => {
    if (options.method === 'MOVE') {
      const req = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      }) as Writable & { setTimeout: (ms?: number, cb?: () => void) => void };
      req.setTimeout = () => {};
      req.on('finish', () => {
        events.push({ url, options, body: Buffer.alloc(0) });
        queueMicrotask(() => req.emit('error', new Error('socket hang up')));
      });
      return req;
    }
    return baseRequest(url, options, callback);
  };
  const client = createWebdavClient({
    ...base,
    retryDelaysMs: [0, 0],
    sleep: async () => {},
  });
  const result = await uploadPackage(client, filePath);
  assert.deepEqual(result, { ok: true, category: null, status: 200 });
  const methods = events.map((event) => String(event.options.method));
  assert.deepEqual(
    methods,
    ['PUT', 'MOVE', 'HEAD', 'DELETE'],
    '响应丢失后 HEAD 核对并清理临时对象',
  );
});

test('上传：首次 MOVE 412 目标已存在直接失败，不按大小误判成功也不重试', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webdav-upload-412-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'package.tar.gz');
  fs.writeFileSync(filePath, Buffer.alloc(300_000, 0x42), { mode: 0o600 });
  const events: RequestEvent[] = [];
  const client = createWebdavClient({
    ...transportFor(
      events,
      ({ url, method }): { status: number; headers?: Record<string, string>; body?: string } => {
        if (method === 'PUT') return { status: 201, headers: { etag: '"v1"' } };
        if (method === 'MOVE') return { status: 412 };
        if (method === 'HEAD') {
          return String(url.pathname).endsWith(FINAL)
            ? { status: 200, headers: { 'content-length': '300000', etag: '"v1"' } }
            : { status: 404 };
        }
        if (method === 'DELETE') return { status: 204 };
        return { status: 404 };
      },
    ),
    retryDelaysMs: [0, 0],
    sleep: async () => {},
  });
  const failed = await uploadPackage(client, filePath);
  assert.equal(failed.ok, false, '首次 412 为既存对象，不得按大小误判成功');
  assert.equal(failed.status, 412);
  assert.equal(events.filter((event) => event.options.method === 'HEAD').length, 0);
  assert.equal(events.filter((event) => event.options.method === 'PUT').length, 1, '412 不重试');
  assert.equal(events.at(-1)?.options.method, 'DELETE', '失败仍清理临时对象');
});

test('上传：MOVE 响应丢失后重试遇 412，正式对象与本次 PUT 匹配（ETag 优先）按幂等成功', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webdav-upload-retry412-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'package.tar.gz');
  fs.writeFileSync(filePath, Buffer.alloc(300_000, 0x42), { mode: 0o600 });
  const events: RequestEvent[] = [];
  let headCount = 0;
  const base = transportFor(
    events,
    ({ url, method }): { status: number; headers?: Record<string, string>; body?: string } => {
      if (method === 'PUT') return { status: 201, headers: { etag: '"v1"' } };
      if (method === 'MOVE') return { status: 412 };
      if (method === 'HEAD') {
        headCount += 1;
        if (!String(url.pathname).endsWith(FINAL)) return { status: 404 };
        return headCount === 1
          ? { status: 404 }
          : { status: 200, headers: { 'content-length': '300000', etag: '"v1"' } };
      }
      if (method === 'DELETE') return { status: 204 };
      return { status: 404 };
    },
  );
  let failFirstMove = true;
  const baseRequest = base.request;
  base.request = (url, options, callback) => {
    if (options.method === 'MOVE' && failFirstMove) {
      failFirstMove = false;
      const req = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      }) as Writable & { setTimeout: (ms?: number, cb?: () => void) => void };
      req.setTimeout = () => {};
      req.on('finish', () => {
        events.push({ url, options, body: Buffer.alloc(0) });
        queueMicrotask(() => req.emit('error', new Error('socket hang up')));
      });
      return req;
    }
    return baseRequest(url, options, callback);
  };
  const client = createWebdavClient({
    ...base,
    retryDelaysMs: [0, 0],
    sleep: async () => {},
  });
  const result = await uploadPackage(client, filePath);
  assert.deepEqual(result, { ok: true, category: null, status: 200 });
  assert.deepEqual(
    events.map((event) => String(event.options.method)),
    ['PUT', 'MOVE', 'HEAD', 'DELETE', 'PUT', 'MOVE', 'HEAD', 'DELETE'],
    '响应丢失后重试：首次 HEAD 未命中 → 重试 PUT+MOVE 412 → HEAD ETag 命中按成功并清理',
  );
});

test('上传：MOVE 响应丢失后 HEAD 大小相同但 ETag 不同不判成功', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webdav-upload-etag-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'package.tar.gz');
  fs.writeFileSync(filePath, Buffer.alloc(300_000, 0x42), { mode: 0o600 });
  const events: RequestEvent[] = [];
  const base = transportFor(
    events,
    ({ url, method }): { status: number; headers?: Record<string, string>; body?: string } => {
      if (method === 'PUT') return { status: 201, headers: { etag: '"v1"' } };
      if (method === 'MOVE') return { status: 500 };
      if (method === 'HEAD') {
        return String(url.pathname).endsWith(FINAL)
          ? { status: 200, headers: { 'content-length': '300000', etag: '"stale"' } }
          : { status: 404 };
      }
      if (method === 'DELETE') return { status: 204 };
      return { status: 404 };
    },
  );
  let failFirstMove = true;
  const baseRequest = base.request;
  base.request = (url, options, callback) => {
    if (options.method === 'MOVE' && failFirstMove) {
      failFirstMove = false;
      const req = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      }) as Writable & { setTimeout: (ms?: number, cb?: () => void) => void };
      req.setTimeout = () => {};
      req.on('finish', () => {
        events.push({ url, options, body: Buffer.alloc(0) });
        queueMicrotask(() => req.emit('error', new Error('socket hang up')));
      });
      return req;
    }
    return baseRequest(url, options, callback);
  };
  const client = createWebdavClient({
    ...base,
    retryDelaysMs: [0, 0],
    sleep: async () => {},
  });
  const result = await uploadPackage(client, filePath);
  assert.equal(result.ok, false, '大小相同但 ETag 不同不得判成功');
  assert.equal(
    events.filter((event) => event.options.method === 'HEAD').length,
    1,
    '响应丢失后只核对一次正式对象',
  );
  assert.ok(events.some((event) => event.options.method === 'DELETE'));
});
