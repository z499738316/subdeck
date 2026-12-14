/*
 * B4-AC-07：流式与 HEAD（真实回环端口 + ≥8MiB 临时夹具）。
 *
 * 覆盖：agent 二进制首块早于整文件/哈希/HEAD、offline tar.gz chunked+4 条目、
 * install-script GET/HEAD 精确 Content-Length、status-page HEAD 长度、中断后健康。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import zlib from 'node:zlib';
import { AGENT_VERSION } from '../src/shared/agent-version.js';
import { closeB4, createB4App } from './helpers/b4-app.ts';
import {
  seedAgentAssets,
  seedHeartbeat,
  seedHost,
  seedMonitor,
  seedStatusPage,
} from './helpers/b4-fixtures.ts';
import { rawRequest, readFirstChunkThenAbort } from './helpers/b4-raw-http.ts';

const BASE = 'https://example.test';
const BIG_BYTES = 9 * 1024 * 1024;
const SMALL_BYTES = 2 * 1024 * 1024;
const STATUS_SLUG = `sp-${'ef'.repeat(16)}`;
const AGENT_PATH = `/api/v1/host/agent/${AGENT_VERSION}/linux-amd64`;

function sha256(buffer: Buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// 批次 10j：默认 setup 生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
// 批次 10j：HEAD 用例临时替换 fs 读取入口，抽成 helper（行为不变，控制测试体长度）。
function trackAssetReads(openedStreams: string[], assetReads: string[]): () => void {
  const originalCreateReadStream = fs.createReadStream;
  const originalReadFileSync = fs.readFileSync;
  fs.createReadStream = function patchedCreateReadStream(
    file: fs.PathLike,
    options?: BufferEncoding | fs.ReadStreamOptions,
  ) {
    openedStreams.push(String(file));
    return originalCreateReadStream.call(fs, file, options);
  };
  const patchedReadFileSync = function (
    file: fs.PathOrFileDescriptor,
    options?: fs.ReadFileSyncOptions,
  ) {
    if (String(file).includes('subdeck-b4-stream-')) assetReads.push(String(file));
    return options === undefined ? originalReadFileSync(file) : originalReadFileSync(file, options);
  };
  Object.defineProperty(fs, 'readFileSync', {
    value: patchedReadFileSync,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return () => {
    fs.createReadStream = originalCreateReadStream;
    Object.defineProperty(fs, 'readFileSync', {
      value: originalReadFileSync,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  };
}

function requireKey(context: { key: Buffer | null }): Buffer {
  assert.ok(context.key, 'secret.key 未生成');
  return context.key;
}

function parseTar(buffer: Buffer) {
  const entries: Array<{ name: string; size: number; content: Buffer }> = [];
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').split('\0')[0];
    const sizeText = header.subarray(124, 136).toString('ascii').split('\0')[0].trim();
    const size = sizeText ? Number.parseInt(sizeText, 8) : 0;
    const start = offset + 512;
    entries.push({ name, size, content: buffer.subarray(start, start + size) });
    offset = start + Math.ceil(size / 512) * 512;
  }
  return entries;
}

async function setupStream(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b4-stream-'));
  fs.chmodSync(root, 0o700);
  const big = Buffer.alloc(BIG_BYTES, 0x5a);
  const arm = Buffer.alloc(SMALL_BYTES, 0x6b);
  seedAgentAssets(root, AGENT_VERSION, { binaries: { 'linux-amd64': big, 'linux-arm64': arm } });
  const context = await createB4App({ agentAssetRoots: [root] });
  t.after(async () => {
    await closeB4(context);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const host = seedHost(context.db, requireKey(context), { name: 'stream-host' });
  const port = Number(new URL(await context.listen()).port);
  return { context, host, port, big, arm };
}

test('agent 二进制：GET 首块早于整文件、哈希一致；HEAD 同头空 body', async (t) => {
  const env = await setupStream(t);
  const first = await readFirstChunkThenAbort(env.port, { path: AGENT_PATH });
  assert.equal(first.status, 200);
  assert.equal(first.headers['content-length'], String(BIG_BYTES));
  assert.ok(first.firstChunkBytes > 0 && first.firstChunkBytes < BIG_BYTES);
  assert.ok(Number.isFinite(first.firstByteMs) && first.firstByteMs < 5000);

  const full = await rawRequest(env.port, { path: AGENT_PATH, timeoutMs: 30_000 });
  assert.equal(full.status, 200);
  assert.equal(full.headers['content-type'], 'application/octet-stream');
  assert.equal(full.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(full.headers['x-content-type-options'], 'nosniff');
  assert.equal(full.headers['content-length'], String(BIG_BYTES));
  assert.equal(full.raw.length, BIG_BYTES);
  assert.equal(sha256(full.raw), sha256(env.big));

  const head = await rawRequest(env.port, { method: 'HEAD', path: AGENT_PATH });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  for (const key of ['content-type', 'content-length', 'cache-control']) {
    assert.equal(head.headers[key], full.headers[key], key);
  }
});

test('offline tar.gz：chunked 无 Content-Length，首块早于整包，4 条目哈希正确', async (t) => {
  const env = await setupStream(t);
  const headers = { cookie: env.context.cookie, 'x-subdeck-base': BASE };
  const packagePath = `/api/v1/hosts/${env.host.id}/offline-package`;
  const first = await readFirstChunkThenAbort(env.port, { path: packagePath, headers });
  assert.equal(first.status, 200);
  assert.equal(first.headers['transfer-encoding'], 'chunked');
  assert.equal(first.headers['content-length'], undefined);
  assert.ok(first.firstChunkBytes > 0);
  assert.ok(Number.isFinite(first.firstByteMs) && first.firstByteMs < 5000);

  const full = await rawRequest(env.port, { path: packagePath, headers, timeoutMs: 60_000 });
  assert.equal(full.status, 200);
  assert.equal(full.headers['content-type'], 'application/gzip');
  assert.equal(full.headers['cache-control'], 'no-store');
  assert.equal(full.headers['transfer-encoding'], 'chunked');
  assert.equal(full.headers['content-length'], undefined);
  assert.match(
    String(full.headers['content-disposition']),
    /^attachment; filename="subdeck-agent-.*\.tar\.gz"$/,
  );
  assert.ok(first.firstChunkBytes < full.raw.length);

  const entries = parseTar(zlib.gunzipSync(full.raw));
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['install.sh', 'linux-amd64', 'linux-arm64', 'SHA256SUMS'],
  );
  const amd = entries.find((entry) => entry.name === 'linux-amd64');
  const arm = entries.find((entry) => entry.name === 'linux-arm64');
  assert.ok(amd, '缺少 linux-amd64 条目');
  assert.ok(arm, '缺少 linux-arm64 条目');
  assert.equal(amd.size, BIG_BYTES);
  assert.equal(sha256(amd.content), sha256(env.big));
  assert.equal(arm.size, SMALL_BYTES);
  assert.equal(sha256(arm.content), sha256(env.arm));
  const sumsEntry = entries.find((entry) => entry.name === 'SHA256SUMS');
  assert.ok(sumsEntry, '缺少 SHA256SUMS 条目');
  const sums = sumsEntry.content.toString('utf8');
  const lines = sums.trim().split('\n');
  assert.equal(lines.length, 3);
  for (const line of lines) {
    const [hash, name] = line.split('  ');
    const target = entries.find((entry) => entry.name === name);
    assert.ok(target, `缺少 tar 条目 ${name}`);
    assert.equal(sha256(target.content), hash, name);
  }
  assert.ok(entries[0].content.toString('utf8').includes('SUBDECK_AGENT_OFFLINE_PACKAGE=1'));

  const head = await rawRequest(env.port, { method: 'HEAD', path: packagePath, headers });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.equal(head.headers['content-length'], undefined);
  for (const key of ['content-type', 'content-disposition', 'cache-control']) {
    assert.equal(head.headers[key], full.headers[key], key);
  }
});

test('install-script GET/HEAD：Content-Length 精确、HEAD 空 body', async (t) => {
  const env = await setupStream(t);
  const headers = { cookie: env.context.cookie, 'x-subdeck-base': BASE };
  const scriptPath = `/api/v1/hosts/${env.host.id}/install-script`;
  const get = await rawRequest(env.port, { path: scriptPath, headers });
  assert.equal(get.status, 200);
  assert.equal(get.headers['content-type'], 'text/x-shellscript; charset=utf-8');
  assert.equal(get.headers['content-length'], String(Buffer.byteLength(get.text)));
  assert.equal(get.headers['content-length'], String(get.raw.length));
  assert.match(
    String(get.headers['content-disposition']),
    /^attachment; filename="subdeck-agent-.*\.sh"$/,
  );
  assert.ok(get.text.includes(env.context.agentVersion));
  const head = await rawRequest(env.port, { method: 'HEAD', path: scriptPath, headers });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  for (const key of ['content-type', 'content-length', 'content-disposition', 'cache-control']) {
    assert.equal(head.headers[key], get.headers[key], key);
  }
});

test('status-page GET/HEAD：HEAD Content-Length 等于 GET 字节数', async (t) => {
  const env = await setupStream(t);
  seedStatusPage(env.context.db, requireKey(env.context), {
    enabled: true,
    tokenRequired: false,
    slug: STATUS_SLUG,
  });
  const monitor = seedMonitor(env.context.db, requireKey(env.context), {
    name: '状态页监控',
    status: 'up',
  });
  seedHeartbeat(env.context.db, monitor.id, { status: 'up' });
  const statusPath = `/status/${STATUS_SLUG}`;
  const get = await rawRequest(env.port, { path: statusPath });
  assert.equal(get.status, 200);
  assert.equal(get.headers['content-length'], String(get.raw.length));
  const head = await rawRequest(env.port, { method: 'HEAD', path: statusPath });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.equal(head.headers['content-length'], get.headers['content-length']);
  for (const key of ['content-type', 'cache-control', 'content-security-policy']) {
    assert.equal(head.headers[key], get.headers[key], key);
  }
});

test('offline tar.gz HEAD 只 stat：不读取/不哈希二进制，头与 GET 一致（C2）', async (t) => {
  const env = await setupStream(t);
  const headers = { cookie: env.context.cookie, 'x-subdeck-base': BASE };
  const packagePath = `/api/v1/hosts/${env.host.id}/offline-package`;

  const openedStreams: string[] = [];
  const assetReads: string[] = [];
  const restoreFs = trackAssetReads(openedStreams, assetReads);
  let head;
  try {
    head = await rawRequest(env.port, { method: 'HEAD', path: packagePath, headers });
  } finally {
    restoreFs();
  }
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.deepEqual(openedStreams, [], 'HEAD 不得创建读取流/哈希二进制');
  assert.deepEqual(assetReads, [], 'HEAD 不得读取 install.sh 或二进制');
  assert.equal(head.headers['content-type'], 'application/gzip');
  assert.equal(
    head.headers['content-disposition'],
    `attachment; filename="subdeck-agent-stream-host-${AGENT_VERSION}.tar.gz"`,
  );
  assert.equal(head.headers['cache-control'], 'no-store');
  assert.equal(head.headers['transfer-encoding'], undefined);
  assert.equal(head.headers['content-length'], undefined);

  // GET 仍然完整生成（含哈希与 tar 流）。
  const full = await rawRequest(env.port, { path: packagePath, headers, timeoutMs: 60_000 });
  assert.equal(full.status, 200);
  const entries = parseTar(zlib.gunzipSync(full.raw));
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['install.sh', 'linux-amd64', 'linux-arm64', 'SHA256SUMS'],
  );
  const amdEntry = entries.find((entry) => entry.name === 'linux-amd64');
  assert.ok(amdEntry, '缺少 linux-amd64 条目');
  assert.equal(sha256(amdEntry.content), sha256(env.big));
});

test('首块后中断：服务仍健康、无未捕获异常', async (t) => {
  const env = await setupStream(t);
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtExceptionMonitor', onUncaught);
  t.after(() => process.removeListener('uncaughtExceptionMonitor', onUncaught));
  const headers = { cookie: env.context.cookie, 'x-subdeck-base': BASE };
  await readFirstChunkThenAbort(env.port, { path: AGENT_PATH });
  await readFirstChunkThenAbort(env.port, {
    path: `/api/v1/hosts/${env.host.id}/offline-package`,
    headers,
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const health = await rawRequest(env.port, { path: '/health' });
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.text).status, 'ok');
  const retried = await rawRequest(env.port, { path: AGENT_PATH, timeoutMs: 30_000 });
  assert.equal(retried.status, 200);
  assert.deepEqual(uncaught, []);
});
