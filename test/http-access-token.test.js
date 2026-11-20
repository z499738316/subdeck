import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * 隔离：src/infra/crypto.js → src/infra/paths.js 会在 DATA_DIR 下 mkdir；先设置临时目录
 * 再动态 import，避免触碰仓库 data/。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-http-access-token-'));
process.env.DATA_DIR = dataDir;

const { safeEqual } = await import('../src/infra/crypto.js');
const { collectAccessTokens, requireAccessToken } =
  await import('../src/http/middleware/access-token.js');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const EXPECTED = 'expected-token-0123456789';
const SENTINEL = 'sentinel-token-do-not-echo-42';

function createReq({ url = '/', method = 'GET', headers = {} } = {}) {
  return { url, method, headers };
}

function createRes() {
  const res = {
    statusCode: null,
    headers: null,
    body: '',
    headersSent: false,
    ended: false,
    writeHead(status, headers) {
      res.statusCode = status;
      res.headers = { ...headers };
      res.headersSent = true;
      return res;
    },
    end(chunk) {
      if (chunk !== undefined) res.body += String(chunk);
      res.ended = true;
    },
  };
  return res;
}

function createSentRes() {
  const res = {
    statusCode: null,
    headersSent: true,
    writeHeadCalls: 0,
    endCalls: 0,
    writeHead() {
      res.writeHeadCalls += 1;
      const error = new Error('writeHead after headers sent');
      error.code = 'ERR_HTTP_HEADERS_SENT';
      throw error;
    },
    end() {
      res.endCalls += 1;
      const error = new Error('end after headers sent');
      error.code = 'ERR_HTTP_HEADERS_SENT';
      throw error;
    },
  };
  return res;
}

function createNext() {
  const next = async () => {
    next.calls += 1;
  };
  next.calls = 0;
  return next;
}

async function invoke(options, req, next = createNext()) {
  const res = createRes();
  await requireAccessToken(options)(req, res, next);
  return { res, next };
}

function assertNotFound(result) {
  assert.equal(result.res.statusCode, 404);
  assert.equal(result.res.headers['Content-Type'], 'text/plain; charset=utf-8');
  assert.equal(result.res.headers['Cache-Control'], 'no-store');
  assert.equal(
    String(result.res.headers['Content-Length']),
    String(Buffer.byteLength('Not Found')),
  );
  assert.equal(result.res.body, 'Not Found');
  assert.equal(result.next.calls, 0);
}

function assertUnauthorized(result) {
  assert.equal(result.res.statusCode, 401);
  assert.equal(result.res.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(result.res.headers['Cache-Control'], 'no-store');
  assert.equal(result.res.headers['WWW-Authenticate'], 'Bearer');
  assert.deepEqual(JSON.parse(result.res.body), { error: { message: '未授权' } });
  assert.equal(result.next.calls, 0);
}

test('safeEqual：相同字符串返回 true', () => {
  assert.equal(safeEqual('same-token', 'same-token'), true);
});

test('safeEqual：等长不同、长度不同、非字符串与空串单边均返回 false 且不抛错', () => {
  assert.equal(safeEqual('abcd', 'abce'), false);
  assert.doesNotThrow(() => safeEqual('abc', 'abcd'));
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual(123, '123'), false);
  assert.equal(safeEqual(null, undefined), false);
  assert.equal(safeEqual('', 'abc'), false);
  assert.equal(safeEqual('abc', ''), false);
});

test('content 模式：query token、x-access-token、x-token 单独出现均可通过', async () => {
  const requests = [
    createReq({ url: `/?token=${EXPECTED}` }),
    createReq({ headers: { 'x-access-token': EXPECTED } }),
    createReq({ headers: { 'x-token': EXPECTED } }),
    createReq({ headers: { 'X-Access-Token': EXPECTED } }),
  ];
  for (const req of requests) {
    const result = await invoke({ expected: EXPECTED }, req);
    assert.equal(result.next.calls, 1);
    assert.equal(result.res.headersSent, false);
    assert.equal(result.res.ended, false);
  }
});

test('content 模式：组合来源以 query → x-access-token → x-token 顺序靠前者为准', async () => {
  const queryWrongHeaderRight = await invoke(
    { expected: EXPECTED },
    createReq({ url: '/?token=wrong', headers: { 'x-access-token': EXPECTED } }),
  );
  assertNotFound(queryWrongHeaderRight);

  const queryRightHeaderWrong = await invoke(
    { expected: EXPECTED },
    createReq({ url: `/?token=${EXPECTED}`, headers: { 'x-access-token': 'wrong' } }),
  );
  assert.equal(queryRightHeaderWrong.next.calls, 1);

  const accessWrongTokenRight = await invoke(
    { expected: EXPECTED },
    createReq({ headers: { 'x-access-token': 'wrong', 'x-token': EXPECTED } }),
  );
  assertNotFound(accessWrongTokenRight);
});

test('content 模式：Authorization 不参与', async () => {
  const result = await invoke(
    { expected: EXPECTED },
    createReq({ headers: { authorization: `Bearer ${EXPECTED}` } }),
  );
  assertNotFound(result);
});

test('gateway 模式：Authorization Bearer、x-api-key、x-access-token、query token 任一匹配即通过', async () => {
  const requests = [
    createReq({ headers: { authorization: `Bearer ${EXPECTED}` } }),
    createReq({ headers: { 'x-api-key': EXPECTED } }),
    createReq({ headers: { 'x-access-token': EXPECTED } }),
    createReq({ url: `/?token=${EXPECTED}` }),
  ];
  for (const req of requests) {
    const result = await invoke({ expected: EXPECTED, mode: 'gateway' }, req);
    assert.equal(result.next.calls, 1);
    assert.equal(result.res.headersSent, false);
  }
});

test('gateway 模式：非法或缺失的 Authorization 不影响其它候选', async () => {
  const result = await invoke(
    { expected: EXPECTED, mode: 'gateway' },
    createReq({ headers: { authorization: 'Basic abc', 'x-api-key': EXPECTED } }),
  );
  assert.equal(result.next.calls, 1);

  const rejected = await invoke(
    { expected: EXPECTED, mode: 'gateway' },
    createReq({
      url: '/?token=wrong',
      headers: { authorization: 'Bearer wrong', 'x-api-key': 'wrong' },
    }),
  );
  assertNotFound(rejected);
});

test('bearer 模式：只认 Authorization Bearer，scheme 大小写与前后空白不敏感', async () => {
  const result = await invoke(
    { expected: EXPECTED, mode: 'bearer' },
    createReq({ headers: { authorization: `  bEaReR   ${EXPECTED}  ` } }),
  );
  assert.equal(result.next.calls, 1);
});

test('bearer 模式：忽略 x-api-key、x-access-token、query token 与 Basic', async () => {
  const onlyOtherSources = await invoke(
    { expected: EXPECTED, mode: 'bearer' },
    createReq({
      url: `/?token=${EXPECTED}`,
      headers: { 'x-api-key': EXPECTED, 'x-access-token': EXPECTED },
    }),
  );
  assertNotFound(onlyOtherSources);

  const basicAuth = await invoke(
    { expected: EXPECTED, mode: 'bearer' },
    createReq({ headers: { authorization: `Basic ${EXPECTED}` } }),
  );
  assertNotFound(basicAuth);
});

test('404 模式：缺失、错误、长度不同、空值统一返回 Not Found，不区分原因', async () => {
  const requests = [
    createReq({ url: '/' }),
    createReq({ url: '/?token=wrong' }),
    createReq({ url: `/?token=${EXPECTED.slice(0, -1)}` }),
    createReq({ url: '/?token=' }),
  ];
  for (const req of requests) {
    const result = await invoke({ expected: EXPECTED }, req);
    assertNotFound(result);
    assert.equal(result.res.ended, true);
  }
});

test('404 模式：正确 Token 调用 next 一次且不写响应', async () => {
  const result = await invoke({ expected: EXPECTED }, createReq({ url: `/?token=${EXPECTED}` }));
  assert.equal(result.next.calls, 1);
  assert.equal(result.res.headersSent, false);
  assert.equal(result.res.ended, false);
});

test('401 模式：缺失或错误返回 JSON 未授权与 WWW-Authenticate', async () => {
  const requests = [createReq({ url: '/' }), createReq({ url: '/?token=wrong' })];
  for (const req of requests) {
    const result = await invoke({ expected: EXPECTED, failure: 'unauthorized' }, req);
    assertUnauthorized(result);
  }
});

test('401 模式：正确 Token 调用 next', async () => {
  const result = await invoke(
    { expected: EXPECTED, failure: 'unauthorized' },
    createReq({ url: `/?token=${EXPECTED}` }),
  );
  assert.equal(result.next.calls, 1);
  assert.equal(result.res.headersSent, false);
});

test('fail-closed：expected 为空串、null、undefined 或函数返回空时一律失败', async () => {
  const optionSets = [
    { expected: '' },
    { expected: null },
    { expected: undefined },
    { expected: () => '' },
    { expected: () => null },
    { expected: () => undefined },
  ];
  const requests = [createReq({ url: '/?token=' }), createReq({ url: '/?token=anything' })];
  for (const options of optionSets) {
    for (const req of requests) {
      const result = await invoke(options, req);
      assertNotFound(result);
    }
  }
});

test('expected 函数按请求解析期望值', async () => {
  const result = await invoke(
    { expected: (req) => req.headers['x-expected-token'] },
    createReq({ headers: { 'x-expected-token': EXPECTED, 'x-access-token': EXPECTED } }),
  );
  assert.equal(result.next.calls, 1);
});

test('失败响应与日志均不回显提供的 Token，日志不含完整 query', async () => {
  const logLines = [];
  const logger = {
    warn(message, context) {
      logLines.push(JSON.stringify({ message, context }));
    },
  };
  const result = await invoke(
    { expected: EXPECTED, failure: 'unauthorized', logger },
    createReq({
      url: `/rules/demo?token=${SENTINEL}&channel=${SENTINEL}`,
      headers: { 'x-api-key': SENTINEL },
    }),
  );
  assertUnauthorized(result);
  const serializedHeaders = JSON.stringify(result.res.headers);
  const logOutput = logLines.join('\n');
  assert.equal(result.res.body.includes(SENTINEL), false);
  assert.equal(serializedHeaders.includes(SENTINEL), false);
  assert.equal(logOutput.includes(SENTINEL), false);
  assert.equal(logOutput.includes('token='), false);
  assert.equal(logOutput.includes('channel='), false);
  assert.equal(logLines.length, 1);
});

test('next 返回 rejected Promise 时把异常抛回上游', async () => {
  const res = createRes();
  const middleware = requireAccessToken({ expected: EXPECTED });
  const next = async () => {
    throw new Error('downstream failure');
  };
  await assert.rejects(
    middleware(createReq({ url: `/?token=${EXPECTED}` }), res, next),
    /downstream failure/,
  );
  assert.equal(res.headersSent, false);
});

test('next 缺失或非函数时抛 TypeError', async () => {
  const middleware = requireAccessToken({ expected: EXPECTED });
  const req = createReq({ url: `/?token=${EXPECTED}` });
  await assert.rejects(middleware(req, createRes()), TypeError);
  await assert.rejects(middleware(req, createRes(), 'not-a-function'), TypeError);
});

test('非法 mode、failure 或 expected 类型在创建中间件时抛 TypeError', () => {
  assert.throws(() => requireAccessToken({ expected: EXPECTED, mode: 'anything' }), TypeError);
  assert.throws(() => requireAccessToken({ expected: EXPECTED, failure: 'anything' }), TypeError);
  assert.throws(() => requireAccessToken({ expected: 42 }), TypeError);
  assert.throws(() => collectAccessTokens(createReq(), { mode: 'anything' }), TypeError);
});

test('collectAccessTokens：content 只返回优先级最高的第一个非空候选', () => {
  const allSources = createReq({
    url: '/?token=query-token',
    headers: { 'x-access-token': 'header-token', 'x-token': 'x-token' },
  });
  assert.deepEqual(collectAccessTokens(allSources), ['query-token']);

  const emptyFirst = createReq({ headers: { 'x-access-token': '', 'x-token': 'x-token' } });
  assert.deepEqual(collectAccessTokens(emptyFirst), ['x-token']);

  const authorizationOnly = createReq({ headers: { authorization: 'Bearer header-token' } });
  assert.deepEqual(collectAccessTokens(authorizationOnly), []);
});

test('headersSent：notFound 失败分支不写响应、不调用 next、不抛异常', async () => {
  const requests = [
    createReq({ url: '/' }),
    createReq({ url: '/?token=wrong' }),
    createReq({ headers: { 'x-access-token': SENTINEL } }),
  ];
  for (const req of requests) {
    const res = createSentRes();
    const next = createNext();
    const middleware = requireAccessToken({ expected: EXPECTED, failure: 'notFound' });
    await assert.doesNotReject(middleware(req, res, next));
    assert.equal(res.writeHeadCalls, 0);
    assert.equal(res.endCalls, 0);
    assert.equal(res.statusCode, null);
    assert.equal(next.calls, 0);
  }
});

test('headersSent：unauthorized 失败分支不写响应、不调用 next、不抛异常', async () => {
  const requests = [createReq({ url: '/' }), createReq({ url: '/?token=wrong' })];
  for (const req of requests) {
    const res = createSentRes();
    const next = createNext();
    const middleware = requireAccessToken({ expected: EXPECTED, failure: 'unauthorized' });
    await assert.doesNotReject(middleware(req, res, next));
    assert.equal(res.writeHeadCalls, 0);
    assert.equal(res.endCalls, 0);
    assert.equal(res.statusCode, null);
    assert.equal(next.calls, 0);
  }
});

test('headersSent：保留原有拒绝日志且不回显 Token，只记录一条', async () => {
  const logLines = [];
  const logger = {
    warn(message, context) {
      logLines.push(JSON.stringify({ message, context }));
    },
  };
  const res = createSentRes();
  const next = createNext();
  const middleware = requireAccessToken({ expected: EXPECTED, failure: 'unauthorized', logger });
  await assert.doesNotReject(
    middleware(
      createReq({
        url: `/rules/demo?token=${SENTINEL}`,
        headers: { 'x-api-key': SENTINEL },
      }),
      res,
      next,
    ),
  );
  assert.equal(res.writeHeadCalls, 0);
  assert.equal(res.endCalls, 0);
  assert.equal(next.calls, 0);
  assert.equal(logLines.length, 1);
  const logOutput = logLines.join('\n');
  assert.equal(logOutput.includes(SENTINEL), false);
  assert.equal(logOutput.includes('token='), false);
});

test('headersSent：正确 Token 仍调用 next 且不写响应', async () => {
  const res = createSentRes();
  const next = createNext();
  const middleware = requireAccessToken({ expected: EXPECTED });
  await assert.doesNotReject(middleware(createReq({ url: `/?token=${EXPECTED}` }), res, next));
  assert.equal(next.calls, 1);
  assert.equal(res.writeHeadCalls, 0);
  assert.equal(res.endCalls, 0);
});

test('collectAccessTokens：gateway 按约定顺序返回去重候选，bearer 只返回 Bearer Token', () => {
  const gatewayReq = createReq({
    url: '/?token=query-token',
    headers: {
      authorization: 'Bearer bearer-token',
      'x-api-key': 'api-key',
      'x-access-token': 'access-token',
    },
  });
  assert.deepEqual(collectAccessTokens(gatewayReq, { mode: 'gateway' }), [
    'bearer-token',
    'api-key',
    'access-token',
    'query-token',
  ]);

  const invalidAuthorization = createReq({ headers: { authorization: 'Basic nope' } });
  assert.deepEqual(collectAccessTokens(invalidAuthorization, { mode: 'gateway' }), []);

  const bearerReq = createReq({
    url: '/?token=query-token',
    headers: { authorization: 'Bearer bearer-token', 'x-api-key': 'api-key' },
  });
  assert.deepEqual(collectAccessTokens(bearerReq, { mode: 'bearer' }), ['bearer-token']);
});
