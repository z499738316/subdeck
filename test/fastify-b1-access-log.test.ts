import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStubAuthService } from './helpers/fastify-test-app.ts';
import { sanitizeAccessPath } from '../src/http/fastify/access-log.js';

type AccessLogRecord = {
  method: string;
  status: number;
  bytes: number;
  durationMs: number;
  ip: string;
  userAgent: string;
  requestId: string;
  firstByteMs: number | null;
  createdAt: string;
  path: string;
};
type SinkErrorRecord = { name?: string; requestId?: string };
type Waiter = {
  predicate: (record: AccessLogRecord) => boolean;
  resolve: (record: AccessLogRecord) => void;
};
type HijackReply = {
  hijack: () => void;
  raw: {
    writeHead: (status: number, headers: Record<string, string>) => unknown;
    write: (chunk: string) => unknown;
    end: (chunk: string) => unknown;
    socket: { destroy: () => void };
  };
};
type NotFoundReply = { callNotFound: () => unknown };
type RawResult = { status: number; headers: http.IncomingHttpHeaders };
type TestHandler = (...args: never[]) => unknown;
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: (path: string, options: object, handler: TestHandler) => unknown;
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => { port: number };
  };
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;

/*
 * B1-AC-05：访问日志、499、bytes 与 hijack（真实回环端口 + 注入 sink）。
 * 每请求恰一行；三路 finalize 幂等；hijack 后仍记录；断开记 499；
 * 路径脱敏；sink 抛错不影响响应；管理 API / 未匹配 404 默认不记。
 */
const records: AccessLogRecord[] = [];
const sinkErrors: SinkErrorRecord[] = [];
const waiters: Waiter[] = [];
let slowStartedResolve: (value?: unknown) => void;
const slowStarted = new Promise((resolve) => {
  slowStartedResolve = resolve;
});

function pushRecord(record: AccessLogRecord) {
  records.push(record);
  for (const waiter of waiters.slice()) {
    if (!waiter.predicate(record)) continue;
    waiters.splice(waiters.indexOf(waiter), 1);
    waiter.resolve(record);
  }
}

function waitForRecord(
  predicate: (record: AccessLogRecord) => boolean,
  timeoutMs = 3000,
): Promise<AccessLogRecord> {
  return new Promise((resolve, reject) => {
    const waiter: Waiter = { predicate, resolve };
    waiters.push(waiter);
    const timer = setTimeout(() => {
      const index = waiters.indexOf(waiter);
      if (index >= 0) waiters.splice(index, 1);
      reject(new Error('等待访问日志超时'));
    }, timeoutMs);
    waiter.resolve = (record: AccessLogRecord) => {
      clearTimeout(timer);
      resolve(record);
    };
  }) as Promise<AccessLogRecord>;
}

const app = await (buildApp as BuildAppSeam)({
  authService: createStubAuthService(),
  accessLogSink: (record: AccessLogRecord) => {
    if (record.path === '/__log/sink-throw') throw new Error('sink boom /srv/secret');
    pushRecord(record);
  },
  accessLogErrorSink: (record: SinkErrorRecord) => sinkErrors.push(record),
});
app.get('/__log/ok', { config: { auth: false, accessLog: true } }, async () => ({
  data: { payload: 'a'.repeat(100) },
}));
app.get('/__log/big', { config: { auth: false, accessLog: true } }, async () => ({
  data: { payload: 'a'.repeat(200) },
}));
app.get(
  '/__log/404',
  { config: { auth: false, accessLog: true } },
  async (request: unknown, reply: NotFoundReply) => {
    return reply.callNotFound();
  },
);
app.get('/__log/401', { config: { accessLog: true } }, async () => ({ data: {} }));
app.get(
  '/__log/hijack',
  { config: { auth: false, accessLog: true } },
  async (request: unknown, reply: HijackReply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/plain' });
    reply.raw.end('hijacked');
  },
);
app.get(
  '/__log/hijack-half',
  { config: { auth: false, accessLog: true } },
  async (request: unknown, reply: HijackReply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/plain', 'content-length': '100' });
    reply.raw.write('partial');
    reply.raw.socket.destroy();
  },
);
app.get('/__log/slow', { config: { auth: false, accessLog: true } }, async () => {
  slowStartedResolve();
  await new Promise((resolve) => setTimeout(resolve, 150));
  return { data: { ok: true } };
});
app.get('/__log/sink-throw', { config: { auth: false, accessLog: true } }, async () => ({
  data: { ok: true },
}));
app.get('/__log/no-optin', { config: { auth: false } }, async () => ({ data: {} }));
app.get('/v1/videos/:id/content', { config: { auth: false, accessLog: true } }, async () => ({
  data: { ok: true },
}));
let port = 0;

before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = app.server.address().port;
});

after(async () => {
  await app.close();
});

function rawGet(pathname: string, headers: Record<string, string> = {}): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method: 'GET', headers, agent: false },
      (res) => {
        res.resume();
        res.on('end', () => {
          if (res.statusCode === undefined) {
            reject(new Error('回环 HTTP 响应缺少 statusCode'));
            return;
          }
          resolve({ status: res.statusCode, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('正常 GET 恰好一行，字段完整', async () => {
  const pending = waitForRecord((record) => record.path === '/__log/ok');
  const response = await rawGet('/__log/ok', { 'user-agent': 'b1-agent' });
  const record = await pending;
  assert.equal(response.status, 200);
  assert.equal(record.method, 'GET');
  assert.equal(record.status, 200);
  assert.ok(record.bytes > 0);
  assert.ok(record.durationMs >= 0);
  assert.equal(record.ip, '127.0.0.1');
  assert.equal(record.userAgent, 'b1-agent');
  assert.equal(record.requestId, response.headers['x-request-id']);
  assert.equal(typeof record.firstByteMs, 'number');
  assert.match(record.createdAt, /^\d{4}-\d{2}-\d{2}T/);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(records.filter((item) => item.path === '/__log/ok').length, 1, '不得重复记录');
});

test('bytes 差值等于 payload 差值', async () => {
  const firstPending = waitForRecord((record) => record.path === '/__log/ok');
  await rawGet('/__log/ok');
  const first = await firstPending;
  const secondPending = waitForRecord((record) => record.path === '/__log/big');
  await rawGet('/__log/big');
  const second = await secondPending;
  assert.equal(second.bytes - first.bytes, 100);
});

test('已注册公开 404 与 401 各记录一行', async () => {
  const notFoundPending = waitForRecord((record) => record.path === '/__log/404');
  await rawGet('/__log/404');
  const notFound = await notFoundPending;
  assert.equal(notFound.status, 404);
  const unauthorizedPending = waitForRecord((record) => record.path === '/__log/401');
  await rawGet('/__log/401');
  const unauthorized = await unauthorizedPending;
  assert.equal(unauthorized.status, 401);
});

test('客户端提前断开记 499', async () => {
  const pending = waitForRecord((record) => record.path === '/__log/slow');
  const req = http.request({
    host: '127.0.0.1',
    port,
    path: '/__log/slow',
    method: 'GET',
    agent: false,
  });
  req.on('error', () => {});
  req.end();
  await slowStarted;
  req.destroy();
  const record = await pending;
  assert.equal(record.status, 499);
});

test('hijack 正常结束仍记录且不重复', async () => {
  const pending = waitForRecord((record) => record.path === '/__log/hijack');
  const response = await rawGet('/__log/hijack');
  assert.equal(response.status, 200);
  const record = await pending;
  assert.equal(record.status, 200);
  assert.ok(record.bytes > 0);
  assert.equal(typeof record.firstByteMs, 'number');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(records.filter((item) => item.path === '/__log/hijack').length, 1);
});

test('hijack 写到一半断开记 499 且只一行', async () => {
  const pending = waitForRecord((record) => record.path === '/__log/hijack-half');
  await rawGet('/__log/hijack-half').catch((): null => null);
  const record = await pending;
  assert.equal(record.status, 499);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(records.filter((item) => item.path === '/__log/hijack-half').length, 1);
});

test('路径去 query、签名占位、管理 API/未匹配 404 默认不记', async () => {
  const pending = waitForRecord((record) => record.path.includes('/v1/videos/'));
  await rawGet(
    '/v1/videos/eyJhbGciOiJIUzI1NiJ9.AAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB/content?token=supersecret',
  );
  const record = await pending;
  assert.equal(record.path, '/v1/videos/[signed]/content');
  assert.doesNotMatch(JSON.stringify(record), /supersecret/);
  const before = records.length;
  await rawGet('/api/v1/auth/me');
  await rawGet('/nope');
  await rawGet('/__log/no-optin');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(records.length, before, '管理 API/未匹配 404/未开启路由不得记录');
});

test('路径脱敏单测：解码一次、去尾斜杠、剥控制字符', () => {
  assert.equal(sanitizeAccessPath('/a/b/?x=1'), '/a/b');
  assert.equal(sanitizeAccessPath('/a%20b'), '/a b');
  assert.equal(sanitizeAccessPath('/a\nb'), '/ab');
  assert.equal(sanitizeAccessPath('/'), '/');
  assert.equal(sanitizeAccessPath('/x/\u0000'), '/x');
  // 解码后出现 `?`/`#` 时再次剥离，避免 query/fragment 形状进入日志（C24）。
  assert.equal(sanitizeAccessPath('/ai/agg/v1/models%3Ftoken=CANARY'), '/ai/agg/v1/models');
  assert.equal(sanitizeAccessPath('/ai/agg/v1/models%23frag%3Ftoken=CANARY'), '/ai/agg/v1/models');
  assert.equal(sanitizeAccessPath('/ai/%2553Ftoken=CANARY'), '/ai/%53Ftoken=CANARY');
});

test('sink 抛错不影响响应，只记内部错误（含 requestId，不含敏感路径）', async () => {
  const response = await rawGet('/__log/sink-throw');
  assert.equal(response.status, 200);
  const record = sinkErrors.at(-1);
  assert.ok(record);
  assert.deepEqual(Object.keys(record).sort(), ['name', 'requestId']);
  assert.equal(record.name, 'AccessLogSinkError');
  assert.equal(record.requestId, response.headers['x-request-id']);
  assert.doesNotMatch(JSON.stringify(record), /data\/secret|sink boom/);
});
