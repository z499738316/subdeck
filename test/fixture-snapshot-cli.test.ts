// 夹具生成 CLI：退出码、覆盖保护、失败清理与 WAL 拒绝。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSyntheticSource } from './helpers/fixture-source.js';
import { FixtureError, generateFixture, parseArgs } from '../tools/fixture-snapshot.mjs';
import { fileDigest } from '../tools/fixture/manifest.mjs';
import { TABLE_NAMES } from '../tools/fixture/constants.mjs';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'tools',
  'fixture-snapshot.mjs',
);
let ctx: SyntheticSource;

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', script, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  });
}

function tmpEntries(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

function assertNoStaging(dir: string) {
  assert.equal(tmpEntries(dir).filter((name) => name.includes('.tmp-')).length, 0);
}

before(async () => {
  ctx = await createSyntheticSource();
});

after(() => ctx?.cleanup());

test('CLI 参数解析与用法', () => {
  assert.deepEqual(parseArgs(['--source', 'a.db', '--out', 'x', '--force', '--quiet']), {
    force: true,
    quiet: true,
    source: 'a.db',
    out: 'x',
  });
  assert.equal((parseArgs(['--help']) as Record<string, boolean>).help, true);
  assert.throws(() => parseArgs(['--unknown']), FixtureError);
  assert.throws(() => parseArgs(['--source']), FixtureError);
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--source <db> --out <dir>/);
  const usage = runCli([]);
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /fixture-snapshot: usage/);
});

test('AC-07 输出已存在拒绝覆盖，--force 后可重建', () => {
  const out = path.join(ctx.root, 'cli-out');
  const first = generateFixture({ source: ctx.source, out, quiet: true, logger: () => {} });
  const dbSha = fileDigest(path.join(out, 'subdeck.db')).sha256;
  assert.throws(
    () => generateFixture({ source: ctx.source, out, quiet: true, logger: () => {} }),
    (err) => err instanceof FixtureError && err.exitCode === 2,
  );
  assert.equal(fileDigest(path.join(out, 'subdeck.db')).sha256, dbSha);
  // B7 起夹具源库直接使用冻结的 2.10.2 schema.sql，不再经过旧启动迁移，
  // settings 行数即合成种子值（12）；旧迁移 marker 不属于 2.10.2 数据面。
  assert.equal(first.manifest.output.db.row_counts.settings, 12);
  generateFixture({ source: ctx.source, out, force: true, quiet: true, logger: () => {} });
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.output.db.table_count, TABLE_NAMES.length);
  assertNoStaging(ctx.root);
  const fake = path.join(ctx.root, 'fake-out');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'keep.txt'), 'keep');
  assert.throws(
    () => generateFixture({ source: ctx.source, out: fake, force: true, quiet: true }),
    (err) => err instanceof FixtureError && err.exitCode === 2,
  );
  assert.equal(fs.readFileSync(path.join(fake, 'keep.txt'), 'utf8'), 'keep');
});

test('AC-07 源缺失/损坏不产生输出目录且退出码非 0', () => {
  const missingOut = path.join(ctx.root, 'missing-out');
  assert.throws(
    () => generateFixture({ source: path.join(ctx.root, 'nope.db'), out: missingOut }),
    (err) => err instanceof FixtureError && err.exitCode === 1,
  );
  assert.equal(fs.existsSync(missingOut), false);
  const corrupt = path.join(ctx.root, 'corrupt.db');
  fs.writeFileSync(corrupt, 'not a sqlite database');
  const corruptOut = path.join(ctx.root, 'corrupt-out');
  const result = runCli(['--source', corrupt, '--out', corruptOut, '--quiet']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /fixture-snapshot:/);
  assert.equal(fs.existsSync(corruptOut), false);
  assertNoStaging(ctx.root);
});

test('AC-07 非空 WAL/SHM/journal 拒绝，空 sidecar 允许', () => {
  const walSource = path.join(ctx.root, 'wal-source.db');
  fs.copyFileSync(ctx.source, walSource);
  const sha = fileDigest(walSource).sha256;
  const out = path.join(ctx.root, 'wal-out');
  fs.writeFileSync(`${walSource}-wal`, 'pending');
  const rejected = runCli(['--source', walSource, '--out', out, '--quiet']);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /WAL/);
  assert.equal(fs.existsSync(out), false);
  assert.equal(fileDigest(walSource).sha256, sha);
  fs.rmSync(`${walSource}-wal`, { force: true });
  fs.writeFileSync(`${walSource}-journal`, 'pending');
  const journalRejected = runCli(['--source', walSource, '--out', out, '--quiet']);
  assert.equal(journalRejected.status, 1);
  assert.match(journalRejected.stderr, /journal/);
  assert.equal(fs.existsSync(out), false);
  assert.equal(fileDigest(walSource).sha256, sha);
  fs.rmSync(`${walSource}-journal`, { force: true });
  fs.writeFileSync(`${walSource}-shm`, '');
  const accepted = generateFixture({
    source: walSource,
    out,
    quiet: true,
    logger: () => {},
  });
  assert.equal(accepted.report.scan.hits, 0);
  fs.rmSync(`${walSource}-shm`, { force: true });
});

test('AC-07 --manifest 自定义路径必须在输出目录内且权限 600', () => {
  const out = path.join(ctx.root, 'custom-out');
  const manifestPath = path.join(out, 'custom-manifest.json');
  generateFixture({ source: ctx.source, out, manifestPath, quiet: true, logger: () => {} });
  assert.equal(fs.statSync(manifestPath).mode & 0o777, 0o600);
  const custom = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const embedded = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.deepEqual(custom, embedded);
  assert.equal(custom.tool.name, 'fixture-snapshot');
  assert.equal(custom.tool.marker, 'subdeck-fixture-snapshot');
  const outsideOut = path.join(ctx.root, 'outside-out');
  assert.throws(
    () =>
      generateFixture({
        source: ctx.source,
        out: outsideOut,
        manifestPath: path.join(ctx.root, 'outside-manifest.json'),
        quiet: true,
        logger: () => {},
      }),
    (err) => err instanceof FixtureError && err.exitCode === 1,
  );
  assert.equal(fs.existsSync(outsideOut), false);
  assert.equal(fs.existsSync(path.join(ctx.root, 'outside-manifest.json')), false);
});
