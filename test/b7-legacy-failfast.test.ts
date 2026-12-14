// B7-L5：回退开关与回退检测随删除消失。
// - node src/entry/legacy-entry.js 因文件不存在失败；
// - SUB_DECK_LEGACY_HTTP=1 被忽略：2.10.2 库由默认入口 fail-fast，空库正常启动 Fastify；
// - ai-tools 旧懒加载兜底删除：未注入 data 时显式失败，不打开 DATA_DIR 旧 DB。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { createFixture, sha256File } from './fixtures/2.10.2/seed.ts';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture } from './helpers/static-fixture.ts';

type ExitInfo = { code: number | null; signal: NodeJS.Signals | null };
type InjectResult = {
  statusCode: number;
  payload: string;
  json: () => { error: { code: string } };
};
type LegacyApp = Awaited<ReturnType<typeof buildApp>> & {
  get: (path: string, handler: () => Promise<unknown>) => unknown;
  inject: (options: { method: string; url: string }) => Promise<InjectResult>;
};
type ErrorLike = { message?: unknown };

const root = path.resolve(import.meta.dirname, '..');
const { resolveToolData } = await import('../src/modules/ai-tools/data.js');

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  check: () => Promise<T> | T,
  { timeoutMs = 20_000, intervalMs = 50 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(intervalMs);
  }
  return null;
}

function spawnNode(args: string[], env: Record<string, string>) {
  const child = spawn(process.execPath, ['--no-warnings', ...args], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const exited = new Promise<ExitInfo>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return { child, exited, getOutput: () => output };
}

function makeTempDir(prefix = 'subdeck-b7-l5-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('2.10.2 库 + SUB_DECK_LEGACY_HTTP=1：默认入口 fail-fast，不创建 schema_migrations、不改夹具', async (t) => {
  const fixtureDir = makeTempDir();
  t.after(() => fs.rmSync(fixtureDir, { recursive: true, force: true }));
  createFixture({ dir: fixtureDir });
  const dbPath = path.join(fixtureDir, 'subdeck.db');
  const keyPath = path.join(fixtureDir, 'secret.key');
  const dbSha = sha256File(dbPath);
  const keySha = sha256File(keyPath);
  const port = await freePort();
  const child = spawnNode(['dist/server.js'], {
    DATA_DIR: fixtureDir,
    PORT: String(port),
    HOST: '127.0.0.1',
    SUBSTORE_EMBEDDED: 'false',
    SUB_DECK_HOLIDAY_SCHEDULER: '0',
    SUB_DECK_MCP_SCHEDULER: '0',
    VM_ENABLED: '0',
    SUB_DECK_LEGACY_HTTP: '1',
  });
  const result = await Promise.race([child.exited, wait(30_000).then(() => 'timeout')]);
  if (result === 'timeout') child.child.kill('SIGKILL');
  assert.notEqual(result, 'timeout', '默认入口必须 fail-fast，不得挂起');
  assert.equal((result as ExitInfo).code, 1, child.getOutput());
  assert.match(child.getOutput(), /3\.0 数据库初始化失败，进程退出/);
  const db = new Database(dbPath, { readOnly: true });
  try {
    const migrationTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    assert.equal(migrationTable, undefined, '不得为 2.10.2 库创建 schema_migrations');
  } finally {
    db.close();
  }
  assert.equal(sha256File(dbPath), dbSha, '夹具 DB 不得被修改');
  assert.equal(sha256File(keyPath), keySha, '夹具 key 不得被修改');
});

test('空 DATA_DIR + SUB_DECK_LEGACY_HTTP=1：开关被忽略，默认 Fastify /health 200', async (t) => {
  const dataDir = makeTempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const port = await freePort();
  const child = spawnNode(['dist/server.js'], {
    DATA_DIR: dataDir,
    PORT: String(port),
    HOST: '127.0.0.1',
    SUBSTORE_EMBEDDED: 'false',
    SUB_DECK_HOLIDAY_SCHEDULER: '0',
    SUB_DECK_MCP_SCHEDULER: '0',
    VM_ENABLED: '0',
    ADMIN_PASSWORD: crypto.randomBytes(18).toString('base64url'),
    SUB_DECK_LEGACY_HTTP: '1',
  });
  const health = await waitFor(async () => {
    if (child.child.exitCode !== null) return null;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(1000),
      });
      return response.ok ? response : null;
    } catch {
      return null;
    }
  });
  if (!health) child.child.kill('SIGKILL');
  assert.ok(health, `默认入口未启动：\n${child.getOutput()}`);
  const body = await health.json();
  assert.equal(body.status, 'ok');
  child.child.kill('SIGTERM');
  const result = await Promise.race([child.exited, wait(8000).then(() => 'timeout')]);
  if (result === 'timeout') child.child.kill('SIGKILL');
  assert.notEqual(result, 'timeout');
  assert.equal((result as ExitInfo).code, 0, child.getOutput());
});

test('鉴权无注入时 fail-closed 500，不回退旧 auth/旧 DB，不生成 subdeck.db/secret.key', async () => {
  const dataDir = makeTempDir('subdeck-b7-noauth-');
  const fixture = createStaticFixture('subdeck-b7-noauth-static-');
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  let app: LegacyApp | undefined;
  try {
    app = (await buildApp({ staticRoot: fixture.root })) as LegacyApp;
    app.get('/api/v1/__protected', async () => ({ data: { ok: true } }));
    const protectedRes = await app.inject({ method: 'GET', url: '/api/v1/__protected' });
    assert.equal(protectedRes.statusCode, 500, protectedRes.payload);
    assert.equal(protectedRes.json().error.code, 'internal_error');
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(health.statusCode, 200);
    assert.deepEqual(fs.readdirSync(dataDir), [], '不得创建旧 DB/key 副作用');
  } finally {
    await app?.close?.();
    fixture.cleanup();
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('ai-tools 旧分支：未注入 data 时显式失败，不打开 DATA_DIR 旧 DB（poison 目录）', async (t) => {
  const poisonDir = makeTempDir('subdeck-b7-poison-');
  t.after(() => fs.rmSync(poisonDir, { recursive: true, force: true }));
  // subdeck.db 是目录：任何旧 DB 打开都会报 SQLITE/路径错误；这里必须只报“未注入”。
  fs.mkdirSync(path.join(poisonDir, 'subdeck.db'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = poisonDir;
  try {
    assert.throws(
      () => resolveToolData({}),
      (err: ErrorLike) =>
        /数据未注入/.test(String(err?.message)) &&
        !/SQLITE|unable to open|path/i.test(String(err?.message)),
    );
    const injected = { assertSubmittedResourceSlug: () => {} };
    assert.equal(resolveToolData({ data: injected }), injected);
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  }
  const source = fs.readFileSync(path.join(root, 'src/modules/ai-tools/data.ts'), 'utf8');
  assert.doesNotMatch(source, /createRequire|require\(|legacy-data|default-data/);
});
