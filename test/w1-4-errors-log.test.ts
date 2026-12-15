/*
 * W1-4 500 诊断日志：管理 API / HttpError 5xx / 配置 external 分支 / 外部冻结面
 * raw(hijack) catch / frameworkErrors 500 各一条脱敏结构化日志；4xx 不按 500 记录；
 * 响应契约与 sink 抛错隔离。全部临时 DATA_DIR / 回环端口。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { HttpError } from '../src/infra/errors.js';
import { createFrameworkErrors } from '../src/http/fastify/errors.js';
import { sanitizeInternalErrorMessage } from '../src/http/fastify/routes/b4-external-helpers.js';
import { internalErrorLogFields } from '../src/infra/logger.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';
import { closeB4, createB4App } from './helpers/b4-app.ts';
import { seedStatusPage } from './helpers/b4-fixtures.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';

type InternalRecord = { code?: string; message?: string; name?: string; requestId?: string };
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  post: RouteRegistrar;
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: string;
  }) => Promise<InjectResult>;
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;
type RawResponse = { status: number; headers: Record<string, string>; text: string };
type B4Mutable = {
  report: { process: (raw: unknown) => Promise<unknown> };
  agentAssets: { open: (...args: unknown[]) => unknown };
  installLinkLimiter: { consume: (ip: string) => unknown };
  statusPageRenderer: (...args: unknown[]) => Promise<unknown>;
};

const PAT = `pat_${'A1b2C3d4'.repeat(6)}`;
const SK = 'sk-w1-4-secret-token-123456';
const CWD_PATH = 'C:' + '\\Users\\admin\\secret.key';
const SENSITIVE_FILE_PATH = '/data' + '/subdeck/secret.key';
const STATUS_SLUG = `sp-${'cd'.repeat(16)}`;

function sensitiveMessage(tag: string): string {
  return [
    `${tag} GET https://user:pass@evil.example.test/p/${PAT}?token=${SK} failed`,
    `Authorization: Bearer ${SK}`,
    `file ${SENSITIVE_FILE_PATH} /srv/app/cert.pem ${CWD_PATH}`,
    `query ?access_token=${SK}&x=1`,
    `body {"password":"p@ss","token":"${SK}"}`,
    `SELECT * FROM secrets WHERE token='${SK}'`,
    '    at stack (/srv/app/index.js:1:2)',
    `\u0000\u0007 control ${'Z'.repeat(400)}`,
  ].join('\n');
}

function makeError(tag: string): Error {
  return Object.assign(new Error(sensitiveMessage(tag)), { code: `E_${tag.toUpperCase()}` });
}

function assertNoSecrets(text: string, tag: string): void {
  for (const banned of [
    PAT,
    SK,
    'user:pass',
    'evil.example.test',
    '/data/',
    '/srv/',
    'C:\\',
    '?access_token',
    'p@ss',
    'Bearer',
    'stack',
    'SELECT',
  ]) {
    assert.equal(text.includes(banned), false, `${tag} 泄漏 ${banned}`);
  }
  // eslint-disable-next-line no-control-regex -- 有意匹配控制字符验证脱敏
  assert.equal(/[\u0000-\u001f]/.test(text), false, `${tag} 含控制字符/换行`);
}

function assertRecord(record: InternalRecord, requestId: string): void {
  assert.deepEqual(Object.keys(record).sort(), ['code', 'message', 'name', 'requestId']);
  assert.equal(record.requestId, requestId);
  assert.equal(typeof record.message, 'string');
  assert.ok(String(record.message).length <= 200, 'message 必须截断 200');
}

function assertLogMessage(record: InternalRecord, tag: string): void {
  assert.equal(record.name, 'Error');
  assert.ok(String(record.message).includes('[url]'), `${tag} 缺 [url]`);
  assert.ok(String(record.message).includes('[path]'), `${tag} 缺 [path]`);
  assert.ok(String(record.message).includes('[query]'), `${tag} 缺 [query]`);
  assert.ok(String(record.message).includes('[sql]'), `${tag} 缺 [sql]`);
  assertNoSecrets(JSON.stringify(record), tag);
}

async function createLogApp(
  t: TestContext,
): Promise<{ app: InjectedApp; errors: InternalRecord[] }> {
  const fixture = createStaticFixture('subdeck-w1-4-');
  const errors: InternalRecord[] = [];
  const internalErrorSink = (record: InternalRecord) => {
    if (String(record.message).includes('sinkboom')) throw new Error('sink failed');
    errors.push(record);
  };
  const app = await (buildApp as BuildAppSeam)({
    staticRoot: fixture.root,
    authService: createStubAuthService(),
    internalErrorSink,
  });
  t.after(async () => {
    await app.close();
    fixture.cleanup();
  });
  return { app, errors };
}

function registerLogRoutes(app: InjectedApp): void {
  app.get('/api/v1/__log/sensitive', { config: { auth: false } }, async () => {
    throw makeError('api');
  });
  app.get('/api/v1/__log/sensitive-http', { config: { auth: false } }, async () => {
    throw new HttpError(500, sensitiveMessage('http'), { code: 'upstream_error' });
  });
  app.get('/api/v1/__log/sink-throw', { config: { auth: false } }, async () => {
    throw new Error(`sinkboom ${sensitiveMessage('sink')}`);
  });
  app.get('/api/v1/__log/long', { config: { auth: false } }, async () => {
    const error = new Error('M'.repeat(500));
    error.name = 'N'.repeat(120);
    (error as Error & { code?: string }).code = 'C'.repeat(120);
    throw error;
  });
  app.get('/api/v1/__log/ext-boom', { config: { auth: false, external: true } }, async () => {
    throw makeError('external');
  });
  app.post(
    '/api/v1/__log/schema',
    {
      config: { auth: false },
      schema: {
        body: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      },
    },
    async () => ({ data: {} }),
  );
  app.post('/api/v1/__log/post', { config: { auth: false } }, async () => ({ data: {} }));
  app.get(
    '/api/v1/__log/limited',
    { config: { auth: false, rateLimit: { max: 1, windowMs: 60_000, key: 'ip' } } },
    async () => ({ data: {} }),
  );
}

test('管理 API 500：脱敏 message + 截断，响应固定错误体与 requestId 一致', async (t) => {
  const { app, errors } = await createLogApp(t);
  registerLogRoutes(app);
  const before = errors.length;
  const response = await app.inject({ method: 'GET', url: '/api/v1/__log/sensitive' });
  assert.equal(response.statusCode, 500);
  const body = JSON.parse(response.payload);
  assert.equal(body.error.code, 'internal_error');
  assert.equal(body.error.message, '服务器内部错误');
  assert.equal(body.error.requestId, response.headers['x-request-id']);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(errors.length, before + 1);
  const record = errors.at(-1);
  assert.ok(record);
  assertRecord(record, response.headers['x-request-id']);
  assert.equal(record.code, 'E_API');
  assertLogMessage(record, 'api');
});

test('HttpError 5xx 与超长 name/code/message 截断；sink 抛错不影响响应', async (t) => {
  const { app, errors } = await createLogApp(t);
  registerLogRoutes(app);
  const before = errors.length;
  const httpRes = await app.inject({ method: 'GET', url: '/api/v1/__log/sensitive-http' });
  assert.equal(httpRes.statusCode, 500);
  assert.equal(JSON.parse(httpRes.payload).error.code, 'upstream_error');
  assert.equal(errors.length, before + 1);
  const httpRecord = errors.at(-1);
  assert.ok(httpRecord);
  assertRecord(httpRecord, httpRes.headers['x-request-id']);
  assertNoSecrets(JSON.stringify(httpRecord), 'http');
  const longRes = await app.inject({ method: 'GET', url: '/api/v1/__log/long' });
  assert.equal(longRes.statusCode, 500);
  const longRecord = errors.at(-1);
  assert.ok(longRecord);
  assert.equal(String(longRecord.name).length, 64);
  assert.equal(String(longRecord.code).length, 64);
  assert.equal(String(longRecord.message).length, 200);
  const throwBefore = errors.length;
  const sinkRes = await app.inject({ method: 'GET', url: '/api/v1/__log/sink-throw' });
  assert.equal(sinkRes.statusCode, 500);
  assert.equal(JSON.parse(sinkRes.payload).error.code, 'internal_error');
  assert.equal(errors.length, throwBefore, 'sink 抛错不写入也不影响响应');
});

test('4xx（400/404/405/422/429）不按 500 记录', async (t) => {
  const { app, errors } = await createLogApp(t);
  registerLogRoutes(app);
  const before = errors.length;
  const badJson = await app.inject({
    method: 'POST',
    url: '/api/v1/__log/post',
    headers: { 'content-type': 'application/json' },
    payload: '{bad',
  });
  assert.equal(badJson.statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/__log/missing' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/__log/post' })).statusCode, 405);
  const schema = await app.inject({
    method: 'POST',
    url: '/api/v1/__log/schema',
    headers: { 'content-type': 'application/json' },
    payload: '{}',
  });
  assert.equal(schema.statusCode, 422);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/__log/limited' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/__log/limited' })).statusCode, 429);
  assert.equal(errors.length, before);
});

test('config.external 分支 500：纯文本固定文案 + 脱敏日志一条', async (t) => {
  const { app, errors } = await createLogApp(t);
  registerLogRoutes(app);
  const before = errors.length;
  const response = await app.inject({ method: 'GET', url: '/api/v1/__log/ext-boom' });
  assert.equal(response.statusCode, 500);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.payload, 'Internal Server Error');
  assert.equal(errors.length, before + 1);
  const record = errors.at(-1);
  assert.ok(record);
  assertRecord(record, response.headers['x-request-id']);
  assert.equal(record.code, 'E_EXTERNAL');
  assertLogMessage(record, 'external');
});

function fakeFrameworkReply() {
  const captured: { status: number; headers: Record<string, string>; body: string } = {
    status: 0,
    headers: {},
    body: '',
  };
  const reply = {
    sent: false,
    code(status: number) {
      captured.status = status;
      return reply;
    },
    header(name: string, value: string) {
      captured.headers[name.toLowerCase()] = String(value);
      return reply;
    },
    type(value: string) {
      captured.headers['content-type'] = String(value);
      return reply;
    },
    send(payload?: unknown) {
      captured.body = typeof payload === 'string' ? payload : JSON.stringify(payload);
      reply.sent = true;
      return reply;
    },
    raw: { headersSent: false, writeHead() {}, end() {} },
  };
  return { reply, captured };
}

test('frameworkErrors 500 记录脱敏日志且 requestId 与响应一致；4xx 框架错误不记录', async () => {
  const errors: InternalRecord[] = [];
  const handler = createFrameworkErrors({
    internalErrorSink: (record: InternalRecord) => errors.push(record),
  }) as (error: unknown, request: unknown, reply: unknown) => void;
  const { reply, captured } = fakeFrameworkReply();
  const request = {
    id: 'fw-req-12345678',
    method: 'GET',
    raw: { url: `/api/v1/fw/${SK}?token=${PAT}`, headers: {}, socket: {} },
  };
  handler(makeError('framework'), request, reply);
  assert.equal(captured.status, 500);
  assert.equal(errors.length, 1);
  const record = errors[0];
  assert.ok(record);
  assertRecord(record, 'fw-req-12345678');
  assert.equal(record.code, 'E_FRAMEWORK');
  assertLogMessage(record, 'framework');
  const body = JSON.parse(captured.body);
  assert.equal(body.error.requestId, 'fw-req-12345678');
  assert.equal(captured.headers['x-request-id'], 'fw-req-12345678');
  const before = errors.length;
  const badUrl = fakeFrameworkReply();
  handler({ code: 'FST_ERR_BAD_URL', message: sensitiveMessage('badurl') }, request, badUrl.reply);
  assert.equal(badUrl.captured.status, 400);
  const longParam = fakeFrameworkReply();
  handler(
    { code: 'FST_ERR_MAX_PARAM_LENGTH', message: sensitiveMessage('longparam') },
    request,
    longParam.reply,
  );
  assert.equal(longParam.captured.status, 414);
  assert.equal(errors.length, before);
});

async function setupB4(t: TestContext) {
  const errors: InternalRecord[] = [];
  const context = await createB4App({
    internalErrorSink: (record: InternalRecord) => errors.push(record),
  });
  t.after(() => closeB4(context));
  assert.ok(context.key, 'B4 夹具需要 secret.key');
  seedStatusPage(context.db, context.key, {
    enabled: true,
    tokenRequired: false,
    slug: STATUS_SLUG,
  });
  const port = Number(new URL(await context.listen()).port);
  const b4 = (context.app.services as unknown as { b4: B4Mutable }).b4;
  return { errors, port, b4 };
}

function assertRaw500(
  response: RawResponse,
  record: InternalRecord | undefined,
  tag: string,
): void {
  assert.equal(response.status, 500);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.text, 'Internal Server Error');
  assert.ok(record, `${tag} 缺少内部错误日志`);
  assertRecord(record, response.headers['x-request-id']);
  assert.equal(record.name, 'Error');
  assertLogMessage(record, tag);
}

test('外部 raw/hijack catch：status/report 500 各记一条脱敏日志', async (t) => {
  const { errors, port, b4 } = await setupB4(t);
  b4.statusPageRenderer = async () => {
    throw makeError('status');
  };
  const beforeStatus = errors.length;
  const status = await rawRequest(port, { path: `/status/${STATUS_SLUG}` });
  assert.equal(errors.length, beforeStatus + 1);
  assertRaw500(status, errors.at(-1), 'status');
  assert.equal(errors.at(-1)?.code, 'E_STATUS');
  b4.report.process = async () => {
    throw makeError('report');
  };
  const beforeReport = errors.length;
  const report = await rawRequest(port, {
    method: 'POST',
    path: '/api/v1/host/report?token=raw-query-secret',
  });
  assert.equal(errors.length, beforeReport + 1);
  assertRaw500(report, errors.at(-1), 'report');
  assert.equal(errors.at(-1)?.code, 'E_REPORT');
  assert.equal(JSON.stringify(errors.at(-1)).includes('raw-query-secret'), false);
});

test('外部 raw/hijack catch：install（令牌路径不落日志）与 agent 500 各一条', async (t) => {
  const { errors, port, b4 } = await setupB4(t);
  b4.installLinkLimiter.consume = () => {
    throw makeError('install');
  };
  const beforeInstall = errors.length;
  const installPathToken = 'install-path-secret-token';
  const install = await rawRequest(port, { path: `/install/${installPathToken}?token=${SK}` });
  assert.equal(errors.length, beforeInstall + 1);
  assertRaw500(install, errors.at(-1), 'install');
  assert.equal(errors.at(-1)?.code, 'E_INSTALL');
  assert.equal(JSON.stringify(errors.at(-1)).includes(installPathToken), false);
  b4.agentAssets.open = () => {
    throw makeError('agent');
  };
  const beforeAgent = errors.length;
  const agent = await rawRequest(port, { path: '/api/v1/host/agent/1.0.0/linux-amd64' });
  assert.equal(errors.length, beforeAgent + 1);
  assertRaw500(agent, errors.at(-1), 'agent');
  assert.equal(errors.at(-1)?.code, 'E_AGENT');
});

test('message 脱敏边界：任意 Bearer/Cookie/JSON body/UNC 路径/控制字符/截断', () => {
  const bearer = sanitizeInternalErrorMessage(
    'Authorization: Bearer arbitrary-token-value next /srv/a.txt',
  );
  assert.equal(bearer.includes('arbitrary-token-value'), false);
  assert.equal(bearer.includes('/srv/'), false);
  assert.ok(bearer.includes('[path]'));
  const cookie = sanitizeInternalErrorMessage('Cookie: session=abc123; theme=dark failed');
  assert.equal(cookie.includes('abc123'), false);
  assert.equal(cookie.includes('theme=dark'), false);
  assert.ok(cookie.includes('failed'));
  const json = sanitizeInternalErrorMessage(
    'body {"prompt":"SECRET_PROMPT","note":"x"} token=abc123',
  );
  assert.equal(json.includes('SECRET_PROMPT'), false);
  assert.equal(json.includes('token=abc123'), false);
  assert.ok(json.includes('[body]'));
  const paths = sanitizeInternalErrorMessage(
    `${CWD_PATH} \\\\server\\\\share\\\\x ${SENSITIVE_FILE_PATH}`,
  );
  assert.equal(paths.includes('Users'), false);
  assert.equal(paths.includes('server'), false);
  assert.equal(paths.includes('/data/'), false);
  const control = sanitizeInternalErrorMessage('a\u0000b\nat stack (/srv/x:1:2)\nc');
  // eslint-disable-next-line no-control-regex -- 有意匹配控制字符验证脱敏
  assert.equal(/[\u0000-\u001f]/.test(control), false);
  assert.equal(control.includes('stack'), false);
  assert.equal(sanitizeInternalErrorMessage('x'.repeat(500)).length, 200);
});

test('L4 脱敏边界：非 ASCII 路径、协议相对 URL userinfo、短 Bearer/凭据、JSON 数组/深层 body', () => {
  const unicodePath = sanitizeInternalErrorMessage('读取 /data/数据/库/secret.key 失败');
  assert.equal(unicodePath.includes('数据'), false);
  assert.equal(unicodePath.includes('/data'), false);
  assert.ok(unicodePath.includes('[path]'));
  const proto = sanitizeInternalErrorMessage(
    'proxy //user:pass@evil.example.test/p?token=abc failed',
  );
  assert.equal(proto.includes('user:pass'), false);
  assert.equal(proto.includes('evil.example.test'), false);
  assert.equal(proto.includes('token=abc'), false);
  assert.ok(proto.includes('[url]'));
  const bare = sanitizeInternalErrorMessage('Bearer x Basic dQ== token=a password: b');
  assert.equal(bare.includes('Bearer'), false);
  assert.equal(bare.includes('dQ=='), false);
  assert.equal(bare.includes('token=a'), false);
  assert.equal(bare.includes('password: b'), false);
  const array = sanitizeInternalErrorMessage(
    'body ["SECRET_A",{"deep":{"value":"SECRET_B"}}] tail',
  );
  assert.equal(array.includes('SECRET_A'), false);
  assert.equal(array.includes('SECRET_B'), false);
  assert.ok(array.includes('[body]'));
  const deep = sanitizeInternalErrorMessage('payload {"a":{"b":{"c":{"d":"SECRET_DEEP"}}}} end');
  assert.equal(deep.includes('SECRET_DEEP'), false);
  assert.ok(deep.includes('[body]'));
  const escaped = sanitizeInternalErrorMessage(
    'body [{"note":"a\\"b","secret":"ESCAPED_SECRET"}] end',
  );
  assert.equal(escaped.includes('ESCAPED_SECRET'), false);
  assert.ok(escaped.includes('[body]'));
  assert.equal(sanitizeInternalErrorMessage('err [code] ok'), 'err [code] ok');
});

test('M2 结构化错误字段：internalErrorLogFields 脱敏路径/凭据，无 requestId 时省略', () => {
  const err = Object.assign(
    new Error('关闭失败 /data/数据/x Bearer abc https://u:p@h.example.test/x'),
    { name: 'CloseError', code: 'E_CLOSE' },
  );
  const fields = internalErrorLogFields(err);
  assert.deepEqual(Object.keys(fields).sort(), ['code', 'message', 'name']);
  assert.equal(fields.name, 'CloseError');
  assert.equal(fields.code, 'E_CLOSE');
  const text = JSON.stringify(fields);
  for (const banned of ['/data/', '数据', 'Bearer', 'abc', 'https://', 'u:p', 'h.example.test']) {
    assert.equal(text.includes(banned), false, `泄漏 ${banned}`);
  }
  assert.equal(internalErrorLogFields(err, 'req-1').requestId, 'req-1');
});
