// 夹具实例 helper：manifest 校验、失败拒绝、临时实例生命周期与只读查询。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { TABLE_NAMES, TOOL_NAME, TOOL_VERSION } from '../tools/fixture/constants.mjs';
import { fileDigest } from '../tools/fixture/manifest.mjs';
import {
  FIXTURE_DIR,
  FIXTURE_GENERATE_COMMAND,
  createFixtureInstance,
  fixtureExists,
  loadFixtureManifest,
} from './helpers/fixture-instance.ts';

type FixtureInstance = Awaited<ReturnType<typeof createFixtureInstance>>;
type MutableManifest = { output: { db: { file: string }; secret_key: { file: string } } };

function writeFakeFixture(
  dir: string,
  { toolVersion = TOOL_VERSION }: { toolVersion?: string } = {},
) {
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'subdeck.db');
  const keyPath = path.join(dir, 'secret.key');
  fs.writeFileSync(dbPath, 'fake-db-content', { mode: 0o600 });
  fs.writeFileSync(keyPath, crypto.randomBytes(32), { mode: 0o600 });
  const manifest = {
    tool: { name: TOOL_NAME, version: toolVersion },
    output: {
      db: { file: 'subdeck.db', sha256: fileDigest(dbPath).sha256 },
      secret_key: { file: 'secret.key', sha256: fileDigest(keyPath).sha256 },
    },
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  return { dbPath, keyPath, manifest };
}

test('loadFixtureManifest 校验工具名/版本与文件哈希', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-manifest-'));
  try {
    const fixtureDir = path.join(root, 'fixture');
    const fake = writeFakeFixture(fixtureDir);
    assert.equal(fixtureExists(fixtureDir), true);
    const loaded = loadFixtureManifest(fixtureDir);
    assert.deepEqual(loaded.manifest, fake.manifest);
    assert.equal(loaded.dbPath, fake.dbPath);
    assert.equal(loaded.keyPath, fake.keyPath);
    fs.appendFileSync(fake.dbPath, 'tampered');
    assert.throws(() => loadFixtureManifest(fixtureDir), /哈希/);
    fs.writeFileSync(fake.dbPath, 'fake-db-content');
    fs.writeFileSync(
      path.join(fixtureDir, 'manifest.json'),
      `${JSON.stringify(writeFakeFixture(fixtureDir, { toolVersion: '0.0.0' }).manifest)}\n`,
    );
    assert.throws(() => loadFixtureManifest(fixtureDir), /工具名或版本/);
    assert.equal(fixtureExists(path.join(root, 'missing')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('N5 manifest 文件路径必须是夹具目录内普通文件', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-safe-path-'));
  try {
    const fixtureDir = path.join(root, 'fixture');
    const fake = writeFakeFixture(fixtureDir);
    const manifestPath = path.join(fixtureDir, 'manifest.json');
    const base = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const write = (mutate: (next: MutableManifest) => void) => {
      const next = structuredClone(base);
      mutate(next);
      fs.writeFileSync(manifestPath, `${JSON.stringify(next)}\n`);
    };
    for (const file of ['../outside.db', '/etc/passwd', 'nested/subdeck.db', '..\\outside.db']) {
      write((next) => {
        next.output.db.file = file;
      });
      assert.throws(() => loadFixtureManifest(fixtureDir), /文件名非法/, file);
    }
    write((next) => {
      next.output.secret_key.file = '../secret.key';
    });
    assert.throws(() => loadFixtureManifest(fixtureDir), /文件名非法/);
    write(() => {});
    const outside = path.join(root, 'outside.db');
    fs.writeFileSync(outside, 'fake-db-content');
    fs.rmSync(fake.dbPath);
    fs.symlinkSync(outside, fake.dbPath);
    assert.throws(() => loadFixtureManifest(fixtureDir), /普通文件/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createFixtureInstance 在夹具缺失时拒绝启动', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-missing-'));
  try {
    await assert.rejects(() => createFixtureInstance({ fixtureDir: root }), /manifest/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixtureHasSchemaMigrations(dir: string) {
  const db = new Database(path.join(dir, 'subdeck.db'), { readOnly: true });
  try {
    return Boolean(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
        )
        .get(),
    );
  } finally {
    db.close();
  }
}

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/**
 * L5 进程级证据：2.10.2 夹具复制到临时目录后，用默认入口启动（带 SUB_DECK_LEGACY_HTTP=1
 * 证明环境变量已被忽略），断言固定失败文案与退出码，且不写 schema_migrations、不改原夹具。
 */
async function runLegacyFixtureFailFast() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b7-failfast-'));
  const port = await freeLoopbackPort();
  let stderr = '';
  try {
    fs.copyFileSync(path.join(FIXTURE_DIR, 'subdeck.db'), path.join(dataDir, 'subdeck.db'));
    fs.copyFileSync(path.join(FIXTURE_DIR, 'secret.key'), path.join(dataDir, 'secret.key'));
    fs.chmodSync(path.join(dataDir, 'secret.key'), 0o600);
    const child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
      cwd: path.join(import.meta.dirname, '..'),
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        PORT: String(port),
        HOST: '127.0.0.1',
        SUBSTORE_EMBEDDED: 'false',
        SUB_DECK_HOLIDAY_SCHEDULER: '0',
        SUB_DECK_LEGACY_HTTP: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.setEncoding('utf8');
    child.stdout.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdout.on('data', () => {});
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve('timeout');
      }, 30_000);
      child.once('exit', (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
    const db = new Database(path.join(dataDir, 'subdeck.db'), { readOnly: true });
    let schemaMigrationsCreated;
    try {
      schemaMigrationsCreated = Boolean(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
          )
          .get(),
      );
    } finally {
      db.close();
    }
    return { code, stderr, schemaMigrationsCreated };
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function assertModernEntry(instance: FixtureInstance) {
  assert.ok(await instance.login());
  const resources = await instance.request('/api/v1/resources');
  assert.equal(resources.status, 200);
  const settings = await instance.request('/api/v1/settings');
  assert.equal(settings.status, 200);
}

test('真实夹具实例：3.0 夹具走默认入口；2.10.2 夹具在默认入口 fail-fast', async (t) => {
  if (!fixtureExists()) {
    t.skip(`未找到 .testdata；先生成夹具：${FIXTURE_GENERATE_COMMAND}`);
    return;
  }
  const dbSha = fileDigest(path.join(FIXTURE_DIR, 'subdeck.db')).sha256;
  const keySha = fileDigest(path.join(FIXTURE_DIR, 'secret.key')).sha256;
  const hasMigrations = fixtureHasSchemaMigrations(FIXTURE_DIR);
  if (!hasMigrations) {
    // L5：2.10.2 库不再有旧入口回退；即使 SUB_DECK_LEGACY_HTTP=1 也由默认入口
    // fail-fast（DATABASE_NOT_EMPTY_UNMIGRATED），且不改动原夹具。
    const result = await runLegacyFixtureFailFast();
    assert.equal(result.code, 1);
    assert.match(result.stderr, /3\.0 数据库初始化失败，进程退出/);
    assert.equal(result.schemaMigrationsCreated, false);
    assert.equal(fileDigest(path.join(FIXTURE_DIR, 'subdeck.db')).sha256, dbSha);
    assert.equal(fileDigest(path.join(FIXTURE_DIR, 'secret.key')).sha256, keySha);
    return;
  }
  const instance = await createFixtureInstance();
  let disposed = false;
  try {
    assert.ok(instance.manifest.tool.name === TOOL_NAME);
    const health = await instance.request('/health');
    assert.equal(health.status, 200);
    await assertModernEntry(instance);
    const tables = instance.queryReadOnly(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    assert.equal(tables[0].n, TABLE_NAMES.length);
    await instance.dispose();
    disposed = true;
    assert.equal(fs.existsSync(instance.dataDir), false);
    await instance.dispose();
  } finally {
    if (!disposed) await instance.dispose();
  }
  assert.equal(fileDigest(path.join(FIXTURE_DIR, 'subdeck.db')).sha256, dbSha);
  assert.equal(fileDigest(path.join(FIXTURE_DIR, 'secret.key')).sha256, keySha);
});
