// 夹具实例 helper：manifest 校验、失败拒绝、临时实例生命周期与只读查询。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TABLE_NAMES, TOOL_NAME, TOOL_VERSION } from '../tools/fixture/constants.mjs';
import { fileDigest } from '../tools/fixture/manifest.mjs';
import {
  FIXTURE_DIR,
  FIXTURE_GENERATE_COMMAND,
  createFixtureInstance,
  fixtureExists,
  loadFixtureManifest,
} from './helpers/fixture-instance.js';

function writeFakeFixture(dir, { toolVersion = TOOL_VERSION } = {}) {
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
    const write = (mutate) => {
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

test('真实夹具实例：健康检查、登录与只读查询', async (t) => {
  if (!fixtureExists()) {
    t.skip(`未找到 .testdata；先生成夹具：${FIXTURE_GENERATE_COMMAND}`);
    return;
  }
  const dbSha = fileDigest(path.join(FIXTURE_DIR, 'subdeck.db')).sha256;
  const keySha = fileDigest(path.join(FIXTURE_DIR, 'secret.key')).sha256;
  const instance = await createFixtureInstance();
  let disposed = false;
  try {
    assert.ok(instance.manifest.tool.name === TOOL_NAME);
    assert.ok(await instance.login());
    const health = await instance.request('/health');
    assert.equal(health.status, 200);
    const resources = await instance.request('/api/resources');
    assert.equal(resources.status, 200);
    const settings = await instance.request('/api/settings');
    assert.equal(settings.status, 200);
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
