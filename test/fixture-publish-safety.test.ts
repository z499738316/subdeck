// B2/B3 返工：临时目录/备份在仓库外、可发现可清理；路径拒绝符号链接；
// manifest 位置与 --force 只允许覆盖本工具产物；宿主密钥环境变量不泄漏给子进程。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { buildChildEnv } from './helpers/fixture-instance.ts';
import { FixtureError, generateFixture } from '../tools/fixture-snapshot.ts';
import { fileDigest } from '../tools/fixture/manifest.ts';
import {
  TOOL_MARKER,
  TOOL_NAME,
  TOOL_VERSION,
  MASKING_RULES_VERSION,
} from '../tools/fixture/constants.ts';
import {
  BACKUP_PREFIX,
  MARKER_NAME,
  STAGING_PREFIX,
  cleanupStaleTmpDirs,
  createToolTmpDir,
  listToolTmpDirs,
  removeToolTmpDir,
} from '../tools/fixture/tmp-dirs.ts';

type SyntheticSource = {
  root: string;
  source: string;
  cleanup: () => void;
};
type Manifest = { tool: { name: string; version: string; masking_rules_version: string } };
type FixtureErrorOptions = { exitCode: number; pattern: RegExp };

let ctx: SyntheticSource;
const tempDirs: string[] = [];

before(async () => {
  ctx = await createSyntheticSource();
});

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  ctx?.cleanup();
});

function track(dir: string) {
  tempDirs.push(dir);
  return dir;
}

function readManifest(out: string): Manifest {
  return JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
}

function writeManifest(out: string, manifest: Manifest) {
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest)}\n`, {
    mode: 0o600,
  });
}

function expectFixtureError(fn: () => unknown, { exitCode, pattern }: FixtureErrorOptions) {
  assert.throws(
    fn,
    (err) => err instanceof FixtureError && err.exitCode === exitCode && pattern.test(err.message),
  );
}

test('B2 临时目录带 marker、700 权限、唯一命名且仅本工具可删除', () => {
  const first = track(createToolTmpDir('staging'));
  const second = track(createToolTmpDir('backup'));
  assert.notEqual(first, second);
  assert.ok(path.basename(first).startsWith(`${STAGING_PREFIX}${process.pid}-`));
  assert.ok(path.basename(second).startsWith(`${BACKUP_PREFIX}${process.pid}-`));
  assert.equal(fs.statSync(first).mode & 0o777, 0o700);
  const marker = JSON.parse(fs.readFileSync(path.join(first, MARKER_NAME), 'utf8'));
  assert.equal(marker.tool, TOOL_NAME);
  assert.equal(marker.marker, TOOL_MARKER);
  assert.equal(marker.kind, 'staging');
  assert.equal(marker.pid, process.pid);
  assert.ok(listToolTmpDirs().includes(first));
  assert.equal(removeToolTmpDir(first), true);
  assert.equal(removeToolTmpDir(second), true);
  assert.equal(fs.existsSync(first), false);
  const userDir = track(fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-user-')));
  assert.equal(removeToolTmpDir(userDir), false);
  assert.equal(fs.existsSync(userDir), true);
  const forged = track(createToolTmpDir('staging'));
  const forgedMarker = JSON.parse(fs.readFileSync(path.join(forged, MARKER_NAME), 'utf8'));
  forgedMarker.marker = 'forged-marker';
  fs.writeFileSync(path.join(forged, MARKER_NAME), `${JSON.stringify(forgedMarker)}\n`);
  assert.equal(removeToolTmpDir(forged), false, 'marker 字段不匹配时不得删除');
  assert.equal(fs.existsSync(forged), true);
  fs.rmSync(forged, { recursive: true, force: true });
  // R7：即使目录名与 marker 都合法，只要不是 os.tmpdir() 直接子目录就不得删除。
  const parent = track(createToolTmpDir('staging'));
  const nested = path.join(parent, `${STAGING_PREFIX}${process.pid}-nested`);
  fs.mkdirSync(nested);
  fs.copyFileSync(path.join(parent, MARKER_NAME), path.join(nested, MARKER_NAME));
  assert.equal(removeToolTmpDir(nested), false, '嵌套目录不得删除');
  assert.equal(fs.existsSync(nested), true);
  assert.equal(removeToolTmpDir(parent), true);
});

test('B2 启动清理只处理带 marker、超龄且进程已退出的目录', () => {
  const stale = track(createToolTmpDir('staging'));
  const staleMarker = JSON.parse(fs.readFileSync(path.join(stale, MARKER_NAME), 'utf8'));
  staleMarker.pid = 0;
  fs.writeFileSync(path.join(stale, MARKER_NAME), `${JSON.stringify(staleMarker)}\n`);
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  const alive = track(createToolTmpDir('staging'));
  fs.utimesSync(alive, old, old);
  const unmarked = track(fs.mkdtempSync(path.join(os.tmpdir(), STAGING_PREFIX)));
  fs.utimesSync(unmarked, old, old);
  const removed = cleanupStaleTmpDirs({ maxAgeMs: 60_000, now: Date.now() });
  assert.ok(removed.includes(path.basename(stale)));
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(alive), true, '活进程目录不得清理');
  assert.equal(fs.existsSync(unmarked), true, '无 marker 目录不得清理');
  assert.equal(removeToolTmpDir(alive), true);
  fs.rmSync(unmarked, { recursive: true, force: true });
});

test('B2 .gitignore 忽略仓库内临时/备份残留', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const text = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
  assert.match(text, /^\.testdata\.tmp-\*$/m);
  assert.match(text, /^\.testdata\.old-\*$/m);
});

test('B3 源库/输出/manifest 路径含符号链接一律拒绝', () => {
  const linkDb = path.join(ctx.root, 'link-source.db');
  fs.symlinkSync(ctx.source, linkDb);
  expectFixtureError(
    () => generateFixture({ source: linkDb, out: path.join(ctx.root, 'link-out') }),
    {
      exitCode: 1,
      pattern: /符号链接/,
    },
  );
  assert.equal(fs.existsSync(path.join(ctx.root, 'link-out')), false);
  const realParent = path.join(ctx.root, 'real-parent');
  fs.mkdirSync(realParent);
  const linkParent = path.join(ctx.root, 'link-parent');
  fs.symlinkSync(realParent, linkParent);
  expectFixtureError(
    () => generateFixture({ source: ctx.source, out: path.join(linkParent, 'nested-out') }),
    { exitCode: 1, pattern: /符号链接/ },
  );
  assert.equal(fs.existsSync(path.join(realParent, 'nested-out')), false);
  const out = path.join(ctx.root, 'manifest-link-out');
  fs.mkdirSync(out);
  const manifestLink = path.join(out, 'manifest-link.json');
  fs.symlinkSync(path.join(ctx.root, 'elsewhere.json'), manifestLink);
  expectFixtureError(
    () => generateFixture({ source: ctx.source, out, manifestPath: manifestLink }),
    { exitCode: 1, pattern: /符号链接/ },
  );
});

test('B3 manifest 必须位于 out 内、不得覆盖源库/DB/key，且必须是直接文件', () => {
  const out = path.join(ctx.root, 'manifest-placement-out');
  expectFixtureError(() => generateFixture({ source: ctx.source, out, manifestPath: ctx.source }), {
    exitCode: 1,
    pattern: /输出目录内/,
  });
  expectFixtureError(
    () => generateFixture({ source: ctx.source, out, manifestPath: path.join(out, 'subdeck.db') }),
    { exitCode: 1, pattern: /不能覆盖/ },
  );
  expectFixtureError(
    () => generateFixture({ source: ctx.source, out, manifestPath: path.join(out, 'secret.key') }),
    { exitCode: 1, pattern: /不能覆盖/ },
  );
  expectFixtureError(
    () =>
      generateFixture({
        source: ctx.source,
        out,
        manifestPath: path.join(out, 'nested', 'm.json'),
      }),
    { exitCode: 1, pattern: /直接文件/ },
  );
  expectFixtureError(() => generateFixture({ source: ctx.source, out: ctx.root }), {
    exitCode: 1,
    pattern: /源库不能位于输出目录内/,
  });
  assert.equal(fs.existsSync(out), false);
});

test('B3 生成只读源库、目录/密钥/清单权限正确且无仓库内临时残留', () => {
  const sourceSha = fileDigest(ctx.source).sha256;
  const out = path.join(ctx.root, 'safe-out');
  const generated = generateFixture({ source: ctx.source, out, quiet: true, logger: () => {} });
  assert.equal(fileDigest(ctx.source).sha256, sourceSha, '源库 SHA 不得变化');
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(fs.statSync(out).mode & 0o777, 0o700);
  for (const name of ['subdeck.db', 'secret.key', 'manifest.json']) {
    assert.equal(fs.statSync(path.join(out, name)).mode & 0o777, 0o600, name);
  }
  assert.deepEqual(fs.readdirSync(out).sort(), ['manifest.json', 'secret.key', 'subdeck.db']);
  const repoResidue = fs.readdirSync(ctx.root).filter((name) => name.includes('.tmp-'));
  assert.equal(repoResidue.length, 0);
  for (const dir of listToolTmpDirs()) {
    assert.ok(!path.basename(dir).startsWith(`${STAGING_PREFIX}${process.pid}-`));
    assert.ok(!path.basename(dir).startsWith(`${BACKUP_PREFIX}${process.pid}-`));
  }
});

test('B3 --force 只覆盖带有效工具 manifest 的目录，混合文件拒绝且不删除', () => {
  const out = path.join(ctx.root, 'force-out');
  generateFixture({ source: ctx.source, out, quiet: true, logger: () => {} });
  const dbSha = fileDigest(path.join(out, 'subdeck.db')).sha256;
  fs.writeFileSync(path.join(out, 'notes.txt'), 'user data');
  expectFixtureError(
    () => generateFixture({ source: ctx.source, out, force: true, quiet: true, logger: () => {} }),
    { exitCode: 2, pattern: /拒绝覆盖/ },
  );
  assert.equal(fs.readFileSync(path.join(out, 'notes.txt'), 'utf8'), 'user data');
  assert.equal(fileDigest(path.join(out, 'subdeck.db')).sha256, dbSha);
  fs.rmSync(path.join(out, 'notes.txt'));
  const manifest = readManifest(out);
  manifest.tool.masking_rules_version = '2000-01-01.1';
  writeManifest(out, manifest);
  expectFixtureError(
    () => generateFixture({ source: ctx.source, out, force: true, quiet: true, logger: () => {} }),
    { exitCode: 2, pattern: /manifest 非法/ },
  );
  assert.equal(fileDigest(path.join(out, 'subdeck.db')).sha256, dbSha);
  const fresh = readManifest(out);
  fresh.tool.masking_rules_version = MASKING_RULES_VERSION;
  writeManifest(out, fresh);
  generateFixture({ source: ctx.source, out, force: true, quiet: true, logger: () => {} });
  assert.equal(readManifest(out).tool.name, TOOL_NAME);
  assert.equal(readManifest(out).tool.version, TOOL_VERSION);
  assert.deepEqual(fs.readdirSync(out).sort(), ['manifest.json', 'secret.key', 'subdeck.db']);
  for (const dir of listToolTmpDirs()) {
    assert.ok(!path.basename(dir).startsWith(`${BACKUP_PREFIX}${process.pid}-`));
  }
});

test('B3 子进程环境清除宿主代理/飞书密钥变量', () => {
  const saved: Record<string, string | undefined> = {};
  for (const key of [
    'PROXY_SECRET',
    'TRUSTED_PROXY_SOCKET',
    'FEISHU_APP_SECRET',
    'SUB_DECK_TOKEN',
    'SUBDECK_REALTEST_ALLOW_ORIGIN',
    'SUBDECK_REALTEST_STUB_LOG',
  ]) {
    saved[key] = process.env[key];
    process.env[key] = 'host-secret';
  }
  try {
    const env = buildChildEnv({
      dataDir: '/tmp/example',
      port: 1234,
      password: 'pw',
    }) as Record<string, string>;
    for (const key of Object.keys(saved)) assert.equal(env[key], undefined, key);
    assert.equal(env.DATA_DIR, '/tmp/example');
    assert.equal(env.PORT, '1234');
    assert.equal(env.HOST, '127.0.0.1');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
