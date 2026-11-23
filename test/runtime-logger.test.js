// S3-6b：其余运行期 console 改注入式 logger 后的日志契约。
// 测试只注入带 sink 的 logger（不设 module），断言源码设置的默认 module、级别、context 键与脱敏。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-runtime-logger-'));
process.env.DATA_DIR = dataDir;

const { createLogger } = await import('../src/infra/logger.js');
const { db } = await import('../src/db.js');
const { startFamilyChecks, stopFamilyChecks } = await import('../src/family.js');
const { rpcInternalError } = await import('../src/mcp-gateway.js');
const { createLogErrorAdapter } = await import('../src/app.js');
const { createRequestHandler } = await import('../src/http/server.js');
const { startEmbeddedSubStore } = await import('../src/infra/substore-embedded.js');
const { recordAiGatewayFailure } = await import('../src/modules/ai-gateway/alerts.js');
const { createSendGatewayFailure } = await import('../src/modules/ai-gateway/public/dispatch.js');
const { createAiGatewayFailureReporter } =
  await import('../src/modules/ai-gateway/public/usage-context.js');

test.after(() => {
  stopFamilyChecks();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const PATH_TOKEN = 's36b-path-tok';
const QUERY_TOKEN = 's36b-query-tok';
const FAKE_URL = `https://evil.s36b.example/p/${PATH_TOKEN}?token=${QUERY_TOKEN}`;

function sinkLogger() {
  const lines = [];
  return { lines, logger: createLogger({ sink: (line) => lines.push(line) }) };
}

function parse(lines) {
  return lines.map((line) => JSON.parse(line));
}

function assertRedacted(lines) {
  const text = lines.join('\n');
  assert.ok(!text.includes(PATH_TOKEN), '不得包含路径 token');
  assert.ok(!text.includes(QUERY_TOKEN), '不得包含 query token');
  assert.ok(!text.includes('evil.s36b.example/p'), '不得包含假域名完整路径');
}

test('family 定时探测失败：error 级、module=family、只带去 URL 的错误摘要', async () => {
  const { lines, logger } = sinkLogger();
  const timer = startFamilyChecks({
    tickMs: 5,
    logger,
    run: async () => {
      throw new Error(`探测失败 ${FAKE_URL}`);
    },
  });
  try {
    for (let i = 0; i < 40 && lines.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  } finally {
    stopFamilyChecks();
  }
  assert.ok(timer);
  const [record] = parse(lines);
  assert.equal(record.level, 'error');
  assert.equal(record.module, 'family');
  assert.equal(record.message, '定时探测失败');
  assert.deepEqual(Object.keys(record.context), ['error']);
  assert.match(record.context.error, /\[url\]/);
  assertRedacted(lines);
});

test('mcp-gateway 处理请求失败：返回 -32603，error 级、module=mcp-gateway、不含 URL/token', () => {
  const { lines, logger } = sinkLogger();
  const result = rpcInternalError(new Error(`upstream ${FAKE_URL} 崩溃`), 'tools/call', logger);
  assert.deepEqual(result, {
    error: {
      jsonrpc: '2.0',
      error: { code: -32603, message: 'Internal error', data: { error_code: 'internal_error' } },
    },
  });
  const [record] = parse(lines);
  assert.equal(record.level, 'error');
  assert.equal(record.module, 'mcp-gateway');
  assert.deepEqual(Object.keys(record.context).sort(), ['error', 'method']);
  assert.equal(record.context.method, 'tools/call');
  assertRedacted(lines);
});

test('app logError 适配器：首参作 message，其余参数去 URL 放进 details，module=app', () => {
  const { lines, logger } = sinkLogger();
  const logError = createLogErrorAdapter(logger);
  logError('[aggregate] 「s36b 聚合」格式 clash 生成失败:', `fetch ${FAKE_URL} failed`);
  const [record] = parse(lines);
  assert.equal(record.level, 'error');
  assert.equal(record.module, 'app');
  assert.equal(record.message, '[aggregate] 「s36b 聚合」格式 clash 生成失败:');
  assert.deepEqual(record.context.details, ['fetch [url] failed']);
  assertRedacted(lines);
});

async function requestThrough(handler, pathname) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { method: 'POST' });
    return { status: res.status, body: await res.text() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('http/server 500：只记 name + 去 URL 的 message，不记 stack；响应体不变', async () => {
  const { lines, logger } = sinkLogger();
  const handler = createRequestHandler({
    logger,
    handleApi: async () => {
      throw new TypeError(`读取 ${FAKE_URL} 失败`);
    },
  });
  const response = await requestThrough(handler, '/api/s36b');
  assert.equal(response.status, 500);
  assert.match(response.body, /服务器内部错误/);
  const [record] = parse(lines);
  assert.equal(record.level, 'error');
  assert.equal(record.module, 'server');
  assert.deepEqual(Object.keys(record.context).sort(), ['error', 'name']);
  assert.equal(record.context.name, 'TypeError');
  assert.ok(!JSON.stringify(record).includes('stack'), '不得记录 stack');
  assertRedacted(lines);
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

test('ai-gateway-alert 计数异常：warn 级、module=ai-gateway-alert、带 aggregateId，不抛出', () => {
  const { lines, logger } = sinkLogger();
  const boom = {
    valueOf() {
      throw new Error(`计数失败 ${FAKE_URL}`);
    },
  };
  const result = recordAiGatewayFailure({ aggregateId: 7, clientStatus: boom }, { logger });
  assert.equal(result.counted, false);
  const [record] = parse(lines);
  assert.equal(record.level, 'warn');
  assert.equal(record.module, 'ai-gateway-alert');
  assert.deepEqual(Object.keys(record.context).sort(), ['aggregateId', 'error']);
  assert.equal(record.context.aggregateId, 7);
  assertRedacted(lines);
});

test('ai-gateway 兜底 500：error 级、module=ai-gateway、message 为兜底文案，响应仍为 500', () => {
  const { lines, logger } = sinkLogger();
  const sent = [];
  const sendFailure = createSendGatewayFailure({
    nonChatInbound: false,
    sendGatewayError: (status, message) => sent.push({ status, message }),
    logger,
  });
  sendFailure(new Error(`上游 ${FAKE_URL} 断开`), '网关内部错误');
  assert.deepEqual(sent, [{ status: 500, message: '网关内部错误' }]);
  const [record] = parse(lines);
  assert.equal(record.level, 'error');
  assert.equal(record.module, 'ai-gateway');
  assert.equal(record.message, '网关内部错误');
  assert.deepEqual(Object.keys(record.context), ['error']);
  assertRedacted(lines);
});

test('ai-gateway 报错通知接入失败：warn 级、module=ai-gateway、带 aggregateId/requestId', () => {
  const { lines, logger } = sinkLogger();
  const report = createAiGatewayFailureReporter({
    aggregate: { id: 9, name: 's36b' },
    body: { model: 'm' },
    requestId: 's36b-req',
    res: { writableEnded: true, destroyed: false },
    logger,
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
