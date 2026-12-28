import assert from 'node:assert/strict';
import { MIGRATION_COUNT } from './helpers/structure-baseline.ts';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import test, { after, before } from 'node:test';

/*
 * 选 B（tsc -> dist）的构建/启动契约（批次 0）：
 * - dist 可重复构建、资产齐全（SQL/public/package.json/DB CLI）；
 * - 失败关闭与 dist 隔离由 scripts/build-backend.ts 与门禁测试覆盖；
 * - 从 dist 启动后 /health、静态资源与未登录管理 API 与 4.17.0 等价；
 * - dist/scripts 的 DB CLI 在临时库上可执行（import 闭包完整）。
 */
const REPO = path.resolve(import.meta.dirname, '..');
const BUILD = path.join(REPO, 'scripts', 'build-backend.ts');
const VERSION = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
let root: string;
let dist: string;
let dataRoot: string;

function build(out: string) {
  return spawnSync(process.execPath, ['--no-warnings', BUILD, '--out', out], {
    cwd: REPO,
    encoding: 'utf8',
  });
}

function walk(dir: string, files: string[] = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function hashTree(dir: string) {
  const map = new Map<string, string>();
  for (const file of walk(dir)) {
    const rel = path.relative(dir, file).split(path.sep).join('/');
    map.set(rel, createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  }
  return map;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitHealth(port: number, timeoutMs: number = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return response;
    } catch {
      // 启动中，继续轮询。
    }
    await sleep(100);
  }
  throw new Error('dist 服务未在 30 秒内就绪');
}

async function stop(child: ChildProcess, exited: Promise<unknown>) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([exited, sleep(5000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

before(() => {
  root = fs.mkdtempSync(path.join(REPO, '.tmp-ts-dist-'));
  dist = path.join(root, 'dist');
  dataRoot = fs.mkdtempSync(path.join(root, 'data-'));
  const result = build(dist);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

after(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test('dist 结构：server/src/scripts/迁移 SQL/public/package.json 齐全，无源码/测试/密钥', () => {
  const required = [
    'server.js',
    'src/entry/fastify-entry.js',
    'src/platform/migrations/sql/001_baseline_3_0.sql',
    'scripts/db-migrate.js',
    'scripts/db-backup.js',
    'scripts/db-backup-verify.js',
    'scripts/db-restore.js',
    'scripts/backup-decrypt.js',
    'package.json',
    'public/index.html',
  ];
  for (const rel of required) assert.ok(fs.existsSync(path.join(dist, rel)), `缺少 ${rel}`);
  assert.equal(
    fs.readFileSync(path.join(dist, 'package.json'), 'utf8'),
    fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'),
  );
  const sql = 'src/platform/migrations/sql/001_baseline_3_0.sql';
  assert.deepEqual(fs.readFileSync(path.join(dist, sql)), fs.readFileSync(path.join(REPO, sql)));
  const files = walk(dist).map((file) => path.relative(dist, file).split(path.sep).join('/'));
  assert.deepEqual(
    files.filter((rel) => /\.ts$|\.test\.|(^|\/)secret\.key$|\.sqlite/.test(rel)),
    [],
  );
  assert.equal(
    files.some((rel) => rel.startsWith('node_modules/')),
    false,
  );
});

test('source map：sources 为相对路径、无内嵌源码、无构建机绝对路径', () => {
  const maps = walk(dist).filter((file) => file.endsWith('.map'));
  assert.ok(maps.length > 0, '应产出 source map');
  for (const file of maps) {
    const map = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(Object.hasOwn(map, 'sourcesContent'), false, `${file} 不得内嵌源码`);
    for (const source of map.sources ?? []) {
      assert.equal(path.isAbsolute(source), false, `${file} 的 sources 不得是绝对路径：${source}`);
    }
    assert.doesNotMatch(
      fs.readFileSync(file, 'utf8'),
      new RegExp(REPO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
  }
});

test('重复构建逐文件 SHA-256 一致', () => {
  const first = hashTree(dist);
  const result = build(dist);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const second = hashTree(dist);
  assert.deepEqual([...second.keys()].sort(), [...first.keys()].sort());
  for (const [rel, hash] of first) assert.equal(second.get(rel), hash, `${rel} 内容不稳定`);
});

test('dist 启动：/health 版本一致，静态与未登录管理 API 与源码入口等价', async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ['--no-warnings', path.join(dist, 'server.js')], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataRoot,
      HOST: '127.0.0.1',
      PORT: String(port),
      SUBSTORE_EMBEDDED: 'false',
      VM_ENABLED: '0',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  try {
    const health = await waitHealth(port);
    assert.deepEqual(await health.json(), { status: 'ok', version: VERSION });
    for (const [route, status] of [
      ['/', 200],
      ['/theme-init.js', 200],
      ['/favicon.svg', 200],
      ['/api/v1/resources', 401],
      ['/deck', 404],
    ]) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`);
      assert.equal(response.status, status, `${route} 期望 ${status}\n${output}`);
    }
  } finally {
    await stop(child, exited);
  }
});

test('dist/scripts DB CLI 闭包完整：临时空库连续 apply 幂等', (t) => {
  // CLI 拒绝 /data 与仓库 data；仓库可能位于 /data 下，临时库必须用系统临时目录。
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ts-dist-db-'));
  t.after(() => fs.rmSync(dbDir, { recursive: true, force: true }));
  const run = () =>
    spawnSync(
      process.execPath,
      [path.join(dist, 'scripts', 'db-migrate.js'), 'apply', '--data-dir', dbDir],
      { cwd: root, encoding: 'utf8' },
    );
  const first = run();
  assert.equal(first.status, 0, `${first.stdout}${first.stderr}`);
  assert.match(`${first.stdout}${first.stderr}`, new RegExp(`applied=${MIGRATION_COUNT}`));
  const second = run();
  assert.equal(second.status, 0, `${second.stdout}${second.stderr}`);
  assert.match(`${second.stdout}${second.stderr}`, new RegExp(`skipped=${MIGRATION_COUNT}`));
  assert.ok(fs.existsSync(path.join(dbDir, 'subdeck.db')));
});
