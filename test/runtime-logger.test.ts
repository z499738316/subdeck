// B7：运行期日志契约改指 3.0 错误出口（internalErrorSink / Fastify 500）与保留模块；
// 断言 500 只记 name/code/requestId，不记 stack/URL/token/query（S3-6b 安全口径不变）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createLogger } from '../src/infra/logger.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';

type InternalRecord = { code?: string; name?: string; requestId?: string; message?: string };
type InjectOptions = { method: string; url: string };
type InjectResult = {
  statusCode: number;
  headers: Record<string, string>;
  json: () => { error: { code: string; message: string } };
};
type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-runtime-logger-'));
process.env.DATA_DIR = dataDir;

const { startEmbeddedSubStore } = await import('../src/infra/substore-embedded.js');
const { createAiGatewayFailureReporter } =
  await import('../src/modules/ai-gateway/public/usage-context-core.js');

test.after(() => {
  fixture.cleanup();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fixture = createStaticFixture('subdeck-runtime-logger-static-');

const PATH_TOKEN = 's36b-path-tok';
const QUERY_TOKEN = 's36b-query-tok';
const FAKE_URL = `https://evil.s36b.example/p/${PATH_TOKEN}?token=${QUERY_TOKEN}`;

function sinkLogger() {
  const lines: string[] = [];
  return { lines, logger: createLogger({ sink: (line) => lines.push(line) }) };
}

function parse(lines: string[]) {
  return lines.map((line) => JSON.parse(line));
}

function assertRedacted(lines: string[]) {
  const text = lines.join('\n');
  assert.ok(!text.includes(PATH_TOKEN), '不得包含路径 token');
  assert.ok(!text.includes(QUERY_TOKEN), '不得包含 query token');
  assert.ok(!text.includes('evil.s36b.example/p'), '不得包含假域名完整路径');
}

test('Fastify 500：internalErrorSink 记脱敏 name/message/code/requestId，不记 stack/URL/token；响应固定文案', async () => {
  const internalErrors: InternalRecord[] = [];
  const app = await (buildApp as BuildAppSeam)({
    staticRoot: fixture.root,
    authService: createStubAuthService(),
    internalErrorSink: (record: InternalRecord) => internalErrors.push(record),
  });
  app.get('/api/v1/__logger/boom', { config: { auth: false } }, async () => {
    throw new TypeError(`读取 ${FAKE_URL} 失败`);
  });
  try {
    const response = await app.inject({ method: 'GET', url: '/api/v1/__logger/boom' });
    assert.equal(response.statusCode, 500);
    const body = response.json();
    assert.equal(body.error.code, 'internal_error');
    assert.equal(body.error.message, '服务器内部错误');
    assert.equal(internalErrors.length, 1);
    const record = internalErrors[0];
    assert.deepEqual(Object.keys(record).sort(), ['code', 'message', 'name', 'requestId']);
    assert.equal(record.name, 'TypeError');
    assert.equal(record.code, '');
    assert.equal(record.message, '读取 [url] 失败');
    assert.equal(record.requestId, response.headers['x-request-id']);
    const text = JSON.stringify(record);
    assert.ok(!text.includes(PATH_TOKEN), '不得包含路径 token');
    assert.ok(!text.includes(QUERY_TOKEN), '不得包含 query token');
    assert.ok(!text.includes('stack'), '不得记录 stack');
    assertRedacted([text]);
  } finally {
    assert.ok(app.close);
    await app.close();
  }
});

test('substore-embedded 未找到转换核心：info 级、module=substore、context 带 bundle', async () => {
  const { lines, logger } = sinkLogger();
  const previous = process.env.SUBSTORE_BUNDLE_PATH;
  const missing = path.join(dataDir, 's36b-missing-bundle.cjs');
  process.env.SUBSTORE_BUNDLE_PATH = missing;
  try {
    assert.equal(await startEmbeddedSubStore({ logger }), null);
  } finally {
    if (previous === undefined) delete process.env.SUBSTORE_BUNDLE_PATH;
    else process.env.SUBSTORE_BUNDLE_PATH = previous;
  }
  const records = parse(lines);
  assert.equal(records.length, 2);
  assert.ok(records.every((record) => record.level === 'info' && record.module === 'substore'));
  assert.equal(records[0].message, '未找到转换核心');
  assert.equal(records[0].context.bundle, missing);
});

test('ai-gateway 报错通知接入失败：warn 级、module=ai-gateway、带 aggregateId/requestId', () => {
  const { lines, logger } = sinkLogger();
  const report = createAiGatewayFailureReporter({
    aggregate: { id: 9, name: 's36b' },
    body: { model: 'm' },
    requestId: 's36b-req',
    res: { writableEnded: true, destroyed: false },
    logger,
    notifyFailure: (failure: { clientStatus?: number }) => {
      // 读取 clientStatus 时抛错，验证包装层的 warn 与脱敏。
      void failure.clientStatus;
    },
  });
  report({
    get clientStatus() {
      throw new Error(`接入失败 ${FAKE_URL}`);
    },
  });
  const [record] = parse(lines);
  assert.equal(record.level, 'warn');
  assert.equal(record.module, 'ai-gateway');
  assert.equal(record.requestId, 's36b-req');
  assert.deepEqual(Object.keys(record.context).sort(), ['aggregateId', 'error']);
  assert.equal(record.context.aggregateId, 9);
  assertRedacted(lines);
});
