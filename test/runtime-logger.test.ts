// B7：运行期日志契约改指 3.0 错误出口（internalErrorSink / Fastify 500）与保留模块；
// 断言 500 只记 name/code/requestId，不记 stack/URL/token/query（S3-6b 安全口径不变）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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

const { getEmbeddedSubStoreStatus, startEmbeddedSubStore } =
  await import('../src/infra/substore-embedded.js');
const { startProxySocket } = await import('../src/infra/proxy-socket.js');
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

test('substore-embedded 未找到转换核心：info 级、module=substore、不输出绝对路径', async () => {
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
  assert.equal(records[0].context.bundle, undefined);
  assert.equal(records[0].context.reason, 'bundle_missing');
  assert.equal(records[1].context.hint, 'set_bundle_path_or_external_engine');
  assert.ok(!lines.join('').includes(missing), '日志不得输出转换核心绝对路径');
  assert.ok(!lines.join('').includes('subdeck-runtime-logger-'), '日志不得输出数据目录绝对路径');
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

type ProxySocketResult = { close?: (cb?: () => void) => void } | null;
type ProxySocketFn = (
  socketPath: string,
  handler: () => void,
  logger: unknown,
) => Promise<ProxySocketResult>;

function assertProxyLogSafe(lines: string[], secrets: string[], label: string): string {
  const text = lines.join('\n');
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false, `${label} 日志泄漏路径 ${secret}`);
  }
  assert.ok(text.length > 0, `${label} 应产生错误日志`);
  return text;
}

function injectedFsError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

async function expectProxySocketError(
  socketPath: string,
  logger: unknown,
  code: string,
): Promise<Error> {
  let caught: unknown;
  try {
    await (startProxySocket as ProxySocketFn)(socketPath, () => {}, logger);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof Error, `${code} 应抛出错误`);
  assert.equal((caught as Error & { code?: string }).code, code);
  return caught;
}

test('proxy-socket EEXIST：结构化字段脱敏路径且抛出错误不含绝对路径', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-proxy-log-'));
  try {
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'x', { mode: 0o600 });
    const blockedSocket = path.join(blocker, 'proxy.sock');
    const { lines, logger } = sinkLogger();
    const caught = await expectProxySocketError(blockedSocket, logger, 'EEXIST');
    const text = assertProxyLogSafe(lines, [dir, blockedSocket], 'EEXIST');
    const record = parse(lines).at(-1);
    assert.equal(record.module, 'proxy-socket');
    assert.equal(record.context.code, 'EEXIST');
    assert.equal(record.context.error, undefined, '不再输出单字符串 error 字段');
    assert.equal(text.includes('[path]'), true, '路径已替换为 [path]');
    assert.equal(caught.message.includes(dir), false, '抛出的错误也不含绝对路径');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proxy-socket EACCES：注入权限失败日志与错误均脱敏', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-proxy-eacces-'));
  const eaccesDir = path.join(dir, 'eacces');
  const eaccesSocket = path.join(eaccesDir, 'proxy.sock');
  const originalMkdir = fs.mkdirSync;
  try {
    fs.mkdirSync = ((target: fs.PathLike, options?: unknown) => {
      if (String(target) === eaccesDir) {
        throw injectedFsError(`EACCES: permission denied, mkdir '${eaccesDir}'`, 'EACCES');
      }
      return (originalMkdir as (p: fs.PathLike, o?: unknown) => string)(target, options);
    }) as typeof fs.mkdirSync;
    const { lines, logger } = sinkLogger();
    const caught = await expectProxySocketError(eaccesSocket, logger, 'EACCES');
    assertProxyLogSafe(lines, [eaccesDir, eaccesSocket], 'EACCES');
    assert.equal(JSON.stringify(parse(lines)).includes('permission denied'), true);
    assert.equal(caught.message.includes(eaccesDir), false);
  } finally {
    fs.mkdirSync = originalMkdir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proxy-socket EADDRINUSE：监听失败日志脱敏路径', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-proxy-eaddr-'));
  const eaddrDir = path.join(dir, 'eaddr');
  const eaddrSocket = path.join(eaddrDir, 'proxy.sock');
  const originalCreateServer = http.createServer;
  try {
    http.createServer = ((listener?: http.RequestListener) => {
      const server = originalCreateServer(listener);
      server.listen = (() => {
        throw injectedFsError(
          `listen EADDRINUSE: address already in use ${eaddrSocket}`,
          'EADDRINUSE',
        );
      }) as typeof server.listen;
      return server;
    }) as typeof http.createServer;
    const { lines, logger } = sinkLogger();
    await expectProxySocketError(eaddrSocket, logger, 'EADDRINUSE');
    const text = assertProxyLogSafe(lines, [dir, eaddrSocket], 'EADDRINUSE');
    assert.equal(text.includes('EADDRINUSE'), true);
  } finally {
    http.createServer = originalCreateServer;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proxy-socket ENOENT：权限设置失败警告脱敏路径', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-proxy-enoent-'));
  const enoentDir = path.join(dir, 'enoent');
  const enoentSocket = path.join(enoentDir, 'proxy.sock');
  const originalChmod = fs.chmodSync;
  try {
    fs.chmodSync = ((target: fs.PathLike) => {
      if (String(target) === enoentSocket) {
        throw injectedFsError(
          `ENOENT: no such file or directory, chmod '${enoentSocket}'`,
          'ENOENT',
        );
      }
      return originalChmod(target, 0o666);
    }) as typeof fs.chmodSync;
    const { lines, logger } = sinkLogger();
    const server = await (startProxySocket as ProxySocketFn)(enoentSocket, () => {}, logger);
    try {
      const text = assertProxyLogSafe(lines, [dir, enoentSocket], 'ENOENT');
      assert.equal(text.includes('"code":"ENOENT"'), true);
      assert.equal(text.includes('[path]'), true);
    } finally {
      await new Promise<void>((resolve) => server?.close?.(() => resolve()) ?? resolve());
    }
  } finally {
    fs.chmodSync = originalChmod;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getEmbeddedSubStoreStatus 路径字段脱敏，不暴露绝对路径', () => {
  const status = getEmbeddedSubStoreStatus();
  assert.equal(status.bundle.includes(dataDir), false);
  assert.equal(status.dataDir.includes(dataDir), false);
  assert.equal(status.bundle, '[path]');
  assert.equal(status.dataDir, '[path]');
});
