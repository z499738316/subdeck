import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBackup } from '../src/platform/backup.js';
import { initDb } from '../src/platform/db.js';
import { encryptCiphertext, generateSecretKey, sha256File } from '../src/platform/crypto.js';

/*
 * db-backup-verify（20261221132344）：只读校验 CLI。
 * 覆盖：真实备份退出 0；manifest/DB/integrity/行数/迁移/密钥/SHA256SUMS/断言失败分支
 * （AC-04/05/06 用自洽坏包证明独立生效）；用法错误退出 2；只读性与脱敏；重复执行一致。
 * 测试跑 dist 产物：先 npm run build:backend；全部临时目录经 t.after 清理（断言失败也不残留），
 * 不碰仓库 data/。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERIFY_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-backup-verify.js');
const NOW = '2026-01-02T03:04:05.000Z';
const KEY_CIPHERTEXT_SENTINEL = 'fixture-host-token';

type CliResult = ReturnType<typeof runCli>;
type Manifest = ReturnType<typeof readManifest>;

function removeDir(dir: string) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeTempDir(t: TestContext, prefix = 'subdeck-verify-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => removeDir(dir));
  return dir;
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [VERIFY_CLI, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
}

function createLiveDataDir(t: TestContext) {
  const dataDir = makeTempDir(t, 'subdeck-verify-src-');
  const { db } = initDb({ dataDir });
  const key = generateSecretKey(path.join(dataDir, 'secret.key'));
  try {
    db.prepare(
      'INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
    ).run('fixture-resource', 'Fixture Resource', 'rules', NOW, NOW);
    db.prepare(
      "INSERT INTO audit_logs (id, created_at, action, detail) VALUES (1, ?, 'fixture.action', '{}')",
    ).run(NOW);
    db.prepare(
      'INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
    ).run(
      'Fixture Host',
      'fixture-host',
      encryptCiphertext(key, KEY_CIPHERTEXT_SENTINEL),
      'fixture-token-hash',
      NOW,
      NOW,
    );
  } finally {
    db.close();
  }
  return dataDir;
}

/** 真实 db-backup 平台产物（与 CLI 同一实现），bundle 固定命名为 bundle。 */
function makeBundle(t: TestContext, dataDir = createLiveDataDir(t)) {
  const parent = makeTempDir(t, 'subdeck-verify-bundle-');
  const bundle = path.join(parent, 'bundle');
  createBackup({ dataDir, backupDir: bundle, appVersion: '0.0.0-verify' });
  return { dataDir, parent, bundle };
}

function readManifest(bundle: string) {
  return JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8'));
}

function writeManifest(bundle: string, manifest: unknown) {
  fs.writeFileSync(path.join(bundle, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** 自洽坏包：改 manifest 后重算 bundle 内文件 SHA256 并同步 SHA256SUMS（对账层面自洽）。 */
function resignBundle(bundle: string, mutate?: (manifest: Manifest) => void) {
  const manifest = readManifest(bundle);
  if (mutate) mutate(manifest);
  const dbPath = path.join(bundle, manifest.database.file);
  manifest.database.size = fs.statSync(dbPath).size;
  manifest.database.sha256 = sha256File(dbPath);
  if (manifest.secret_key.present) {
    const keyPath = path.join(bundle, manifest.secret_key.file);
    manifest.secret_key.size = fs.statSync(keyPath).size;
    manifest.secret_key.sha256 = sha256File(keyPath);
  }
  writeManifest(bundle, manifest);
  const sumsPath = path.join(bundle, 'SHA256SUMS');
  const sums = fs
    .readFileSync(sumsPath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
      return match ? `${sha256File(path.join(bundle, match[2]))}  ${match[2]}` : line;
    });
  fs.writeFileSync(sumsPath, `${sums.join('\n')}\n`);
}

function copyBundle(t: TestContext, source: string) {
  const parent = makeTempDir(t, 'subdeck-verify-bad-');
  const bundle = path.join(parent, 'bundle');
  fs.cpSync(source, bundle, { recursive: true });
  return { parent, bundle };
}

/** resources 表 root page 页号（避开 schema 页 1，保证库仍能打开）。 */
function resourcesRootPage(dbPath: string): number {
  const db = new Database(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = 'resources'")
      .get() as { rootpage: number } | undefined;
    assert.ok(row && Number(row.rootpage) >= 2, 'resources 应有独立 root page');
    return Number(row.rootpage);
  } finally {
    db.close();
  }
}

/** 页级损坏（页类型字节非法）：node:sqlite 下 integrity_check 直接抛 SQLITE_CORRUPT；文件大小不变。 */
function tamperDbPageType(bundle: string) {
  const dbPath = path.join(bundle, 'subdeck.db');
  const root = resourcesRootPage(dbPath);
  const buf = fs.readFileSync(dbPath);
  const pageSize = buf.readUInt16BE(16) || 65536;
  assert.ok(buf.length > root * pageSize, 'DB 应包含 root page');
  const start = (root - 1) * pageSize;
  buf.writeUInt8(0x7f, start);
  buf.fill(0xff, start + 64, start + 72);
  fs.writeFileSync(dbPath, buf);
}

/** freelist 头指向在用页：integrity_check 不抛错，返回多行报告（非单行 ok）。 */
function tamperDbFreelist(bundle: string) {
  const dbPath = path.join(bundle, 'subdeck.db');
  const root = resourcesRootPage(dbPath);
  const buf = fs.readFileSync(dbPath);
  buf.writeUInt32BE(root, 32);
  buf.writeUInt32BE(1, 36);
  fs.writeFileSync(dbPath, buf);
}

function snapshotBundle(bundle: string) {
  const files = fs
    .readdirSync(bundle, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => {
      const rel = path.relative(bundle, path.join(item.parentPath ?? '', item.name));
      return `${rel}:${fs.statSync(path.join(bundle, rel)).size}:${sha256File(path.join(bundle, rel))}`;
    })
    .sort();
  return { files, sidecars: files.filter((file) => /-wal|-shm|-journal/.test(file)) };
}

const CR = String.fromCharCode(13);
const ESC = String.fromCharCode(27);
const LINE_SEP = String.fromCharCode(0x2028);

/** 是否含控制字符/行分隔/零宽/双向控制字符（允许唯一的换行符 \n 作为行分隔）。 */
function hasControlChars(text: string): boolean {
  for (const char of text) {
    const cp = char.codePointAt(0) as number;
    if (cp === 10) continue;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return true;
    if (cp === 0x2028 || cp === 0x2029) return true;
    if (
      (cp >= 0x200b && cp <= 0x200f) ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

const NOBODY_UID = 65534;

/** 仅 root 能降权到 nobody 以真实复现 EACCES（root 自身绕过 DAC）；非 root 环境跳过对应用例。 */
function canRunAsNobody(): boolean {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return false;
  const probe = spawnSync(process.execPath, ['-e', '0'], {
    uid: NOBODY_UID,
    gid: NOBODY_UID,
    encoding: 'utf8',
  });
  if (probe.status !== 0) return false;
  // nobody 还必须能 traverse 到仓库根并读取 dist 入口（CI runner 的 HOME 对 nobody 不可遍历，
  // 该环境前置不成立时跳过，EACCES 语义已在其他用例覆盖——见 prep/security-threats.md T-05）。
  const entry = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(VERIFY_CLI)})`], {
    uid: NOBODY_UID,
    gid: NOBODY_UID,
    encoding: 'utf8',
  });
  return entry.status === 0;
}

function runCliAsNobody(args: string[]) {
  return spawnSync(process.execPath, [VERIFY_CLI, ...args], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    uid: NOBODY_UID,
    gid: NOBODY_UID,
  });
}

/** 把 bundle 及其父目录交给 nobody 并放开遍历权限，供降权运行；返回可单独收回权限的路径。 */
function handOverToNobody(parent: string, bundle: string) {
  fs.chmodSync(parent, 0o755);
  fs.chmodSync(bundle, 0o755);
  for (const dir of [
    parent,
    bundle,
    ...fs.readdirSync(bundle).map((name) => path.join(bundle, name)),
  ]) {
    fs.chownSync(dir, NOBODY_UID, NOBODY_UID);
  }
}

/** stdout / stderr / 汇总文件的统一脱敏断言：不含绝对路径、密钥值、密钥文件 SHA256。 */
function assertRedacted(
  text: string,
  bundle: string,
  dataDir: string,
  manifest: Manifest,
  label: string,
) {
  assert.equal(text.includes(dataDir), false, `${label} 不得含源目录绝对路径`);
  assert.equal(text.includes(bundle), false, `${label} 不得含 bundle 绝对路径`);
  assert.equal(
    text.includes(manifest.secret_key.sha256 ?? '<none>'),
    false,
    `${label} 不得含密钥 SHA256`,
  );
  assert.equal(text.includes(KEY_CIPHERTEXT_SENTINEL), false, `${label} 不得含密钥值`);
}

test('真实备份产物通过：退出 0、stdout key=value、无绝对路径/密钥值/密钥 SHA256', (t) => {
  const { dataDir, bundle } = makeBundle(t);
  const result = runCli(['--bundle', bundle]);
  assert.equal(result.status, 0, result.stderr);
  const manifest = readManifest(bundle);
  assert.match(result.stdout, /^bundle=bundle$/m);
  assert.match(result.stdout, /^result=pass$/m);
  assert.match(result.stdout, /^manifest=ok db=ok$/m);
  assert.match(result.stdout, /^integrity=ok foreign_keys=ok$/m);
  assert.match(result.stdout, /^key_present=true key=ok$/m);
  assert.match(result.stdout, /^sums=ok entries=3$/m);
  assert.match(result.stdout, /^assertions=none$/m);
  assert.match(result.stdout, /^issues=0$/m);
  assert.equal(result.stderr, '', '通过时 stderr 应为空');
  assertRedacted(result.stdout, bundle, dataDir, manifest, 'stdout');
});

test('--help 与 -h 退出 0 并打印完整用法', () => {
  for (const flag of ['--help', '-h']) {
    const result = runCli([flag]);
    assert.equal(result.status, 0, `${flag}: ${result.stderr}`);
    for (const flag2 of [
      '--bundle',
      '--expect-table',
      '--min-rows',
      '--source-version',
      '--target-version',
      '--backup-note',
      '--write-summary',
    ]) {
      assert.match(result.stdout, new RegExp(flag2), `${flag} 用法应包含 ${flag2}`);
    }
    assert.match(result.stdout, /退出码/);
  }
});

test('用法与路径错误退出 2：缺参/相对路径/未知参数/缺值/不存在/非目录/断言格式非法', (t) => {
  const { parent, bundle } = makeBundle(t);
  const cases: Array<[string, string[]]> = [
    ['缺少 --bundle', []],
    ['相对路径', ['--bundle', 'tmp/bundle']],
    ['未知参数', ['--bundle', bundle, '--nope', 'x']],
    ['--bundle 缺值', ['--bundle']],
    ['--bundle 值缺失（后跟参数）', ['--bundle', '--expect-table', 'resources']],
    ['bundle 不存在', ['--bundle', path.join(parent, 'missing')]],
    ['bundle 是文件', ['--bundle', path.join(bundle, 'manifest.json')]],
    ['--min-rows 缺等号', ['--bundle', bundle, '--min-rows', 'resources']],
    ['--min-rows 行数非法', ['--bundle', bundle, '--min-rows', 'resources=abc']],
    ['--min-rows 行数负数', ['--bundle', bundle, '--min-rows', 'resources=-1']],
    ['--expect-table 表名非法', ['--bundle', bundle, '--expect-table', 'resources" OR 1=1--']],
    ['--min-rows 表名非法', ['--bundle', bundle, '--min-rows', 'resources; DROP=1']],
    ['--write-summary 相对路径', ['--bundle', bundle, '--write-summary', 'rel-summary.txt']],
    [
      '--write-summary 落在 bundle 内',
      ['--bundle', bundle, '--write-summary', path.join(bundle, 'MANIFEST.txt')],
    ],
    [
      '--write-summary 父目录不存在',
      ['--bundle', bundle, '--write-summary', path.join(parent, 'nope', 'MANIFEST.txt')],
    ],
    [
      '--write-summary 父目录是文件',
      ['--bundle', bundle, '--write-summary', path.join(bundle, 'manifest.json', 'MANIFEST.txt')],
    ],
  ];
  for (const [label, args] of cases) {
    const result = runCli(args);
    assert.equal(result.status, 2, `${label} 应退出 2：${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /用法错误/, label);
    assert.equal(result.stdout.includes('result='), false, `${label} 不应输出校验结果`);
  }
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'rel-summary.txt')), false, '相对路径不得写文件');
  assert.equal(fs.existsSync(path.join(bundle, 'MANIFEST.txt')), false, 'bundle 内不得写文件');
  assert.deepEqual(
    fs.readdirSync(bundle).sort(),
    ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db'],
    '用法错误不得改动 bundle 文件清单',
  );
});

test('--flag=value 形式与可重复断言通过', (t) => {
  const { bundle } = makeBundle(t);
  const result = runCli([
    `--bundle=${bundle}`,
    '--expect-table=resources',
    '--expect-table=audit_logs',
    '--min-rows=resources=1',
    '--source-version=4.27.0',
    '--target-version=4.28.0',
    '--backup-note=在线备份（发布窗口）',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^assertions=pass$/m);
});

test('AC-02 manifest 坏包：缺失/坏 JSON/版本不支持/符号链接/非普通文件 各退出 1', (t) => {
  const { bundle } = makeBundle(t);
  const cases: Array<[string, (target: string) => void, RegExp]> = [
    [
      '缺 manifest.json',
      (target) => fs.rmSync(path.join(target, 'manifest.json')),
      /缺少 manifest\.json/,
    ],
    [
      '坏 JSON',
      (target) => fs.writeFileSync(path.join(target, 'manifest.json'), '{not-json'),
      /不是合法 JSON/,
    ],
    [
      '版本不支持',
      (target) => resignBundle(target, (manifest) => (manifest.schema = 'other.schema')),
      /版本不受支持/,
    ],
    [
      '符号链接',
      (target) => {
        fs.rmSync(path.join(target, 'manifest.json'));
        fs.symlinkSync(path.join(target, 'SHA256SUMS'), path.join(target, 'manifest.json'));
      },
      /符号链接/,
    ],
    [
      '非普通文件',
      (target) => {
        fs.rmSync(path.join(target, 'manifest.json'));
        fs.mkdirSync(path.join(target, 'manifest.json'));
      },
      /不是普通文件/,
    ],
  ];
  for (const [label, mutate, expected] of cases) {
    const { bundle: bad } = copyBundle(t, bundle);
    mutate(bad);
    const result = runCli(['--bundle', bad]);
    assert.equal(result.status, 1, `${label} 应退出 1：${result.stdout}${result.stderr}`);
    assert.match(result.stderr, expected, label);
    assert.match(result.stdout, /^manifest=fail db=fail$/m, label);
    assert.match(result.stdout, /^key_present=unknown key=unknown$/m, label);
  }
});

test('AC-03 DB 篡改：中部字节与尾部追加均退出 1 并指明不一致', (t) => {
  const { bundle } = makeBundle(t);
  const mid = copyBundle(t, bundle);
  tamperDbPageType(mid.bundle);
  const midResult = runCli(['--bundle', mid.bundle]);
  assert.equal(midResult.status, 1, midResult.stdout);
  assert.match(midResult.stderr, /SHA256 与 manifest 不一致/);
  assert.equal(midResult.stderr.includes('字节数与 manifest 不一致'), false, '文件大小未变');

  const appended = copyBundle(t, bundle);
  fs.appendFileSync(path.join(appended.bundle, 'subdeck.db'), Buffer.from([0, 1, 2]));
  const appendResult = runCli(['--bundle', appended.bundle]);
  assert.equal(appendResult.status, 1, appendResult.stdout);
  assert.match(appendResult.stderr, /字节数与 manifest 不一致/);
  assert.match(appendResult.stderr, /SHA256 与 manifest 不一致/, '追加后 SHA256 也不一致');
});

test('AC-04 自洽坏包：integrity_check 非 ok（抛错 / 多行报告）独立拦截，不被 SHA256 代为拦截', (t) => {
  const { bundle } = makeBundle(t);
  const selfConsistent = (result: CliResult) => {
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /^manifest=ok db=ok$/m, '自洽坏包的字节/SHA256 对账应通过');
    assert.equal(result.stderr.includes('SHA256 与 manifest 不一致'), false);
    assert.equal(result.stderr.includes('字节数与 manifest 不一致'), false);
    assert.match(result.stdout, /^result=fail$/m);
  };

  // 分支 A：页类型损坏 → node:sqlite 下 integrity_check 直接抛 SQLITE_CORRUPT，记为 integrity 非 ok。
  const pageBad = copyBundle(t, bundle);
  tamperDbPageType(pageBad.bundle);
  resignBundle(pageBad.bundle);
  const pageResult = runCli(['--bundle', pageBad.bundle]);
  selfConsistent(pageResult);
  assert.match(pageResult.stderr, /integrity_check 未通过（.*database disk image is malformed/);
  assert.match(
    pageResult.stdout,
    /^integrity=error: database disk image is malformed foreign_keys=/m,
  );

  // 分支 B：freelist 指向在用页 → integrity_check 返回多行报告（非单行 ok），其余步骤照常执行。
  const freelistBad = copyBundle(t, bundle);
  tamperDbFreelist(freelistBad.bundle);
  resignBundle(freelistBad.bundle);
  const summaryPath = path.join(freelistBad.parent, 'MANIFEST.txt');
  const freelistResult = runCli(['--bundle', freelistBad.bundle, '--write-summary', summaryPath]);
  selfConsistent(freelistResult);
  assert.match(freelistResult.stderr, /integrity_check 未通过（.*Freelist:.*2nd reference to page/);
  assert.match(
    freelistResult.stdout,
    /^integrity=\*\*\* in database main \*\*\* \| [^\n]*2nd reference to page 10[^\n]*(…)? foreign_keys=ok$/m,
    '多行报告须压成单行（超长截断）进入 key=value',
  );
  assert.equal(
    freelistResult.stdout.split('\n').filter((line) => line.startsWith('integrity=')).length,
    1,
  );
  assert.equal(
    /VERIFY_COUNT_MISMATCH|VERIFY_MIGRATION_MISMATCH|VERIFY_ASSERT/.test(freelistResult.stderr),
    false,
    'integrity 失败不得掩盖或误报行数/迁移结论',
  );
  const migrations = readManifest(bundle).schema_migrations;
  const lastVersion = String(migrations[migrations.length - 1].version);
  assert.match(
    freelistResult.stdout,
    new RegExp(`^migrations=${migrations.length} last_version=${lastVersion}$`, 'm'),
    '迁移清单仍应完成比对',
  );
  const summaryText = fs.readFileSync(summaryPath, 'utf8');
  assert.match(summaryText, /^integrity_check: \*\*\* in database main \*\*\* \| [^\n]+$/m);
  assert.match(summaryText, /^外键检查: ok$/m);
  assert.match(summaryText, /^结果: 未通过$/m);
});

test('AC-05 自洽坏包：表数与逐表行数不一致退出 1 并指明表名', (t) => {
  const { bundle } = makeBundle(t);
  const rowsBad = copyBundle(t, bundle);
  resignBundle(rowsBad.bundle, (manifest) => {
    manifest.row_counts.resources += 100;
  });
  const rowsResult = runCli(['--bundle', rowsBad.bundle]);
  assert.equal(rowsResult.status, 1, rowsResult.stdout);
  assert.match(rowsResult.stderr, /表行数与 manifest 不一致：resources（记录 101，实测 1）/);
  assert.equal(
    rowsResult.stderr.includes('表数量与 manifest 不一致'),
    false,
    '只改行数时表数结论不应误报',
  );

  const countBad = copyBundle(t, bundle);
  resignBundle(countBad.bundle, (manifest) => {
    manifest.table_count += 5;
  });
  const countResult = runCli(['--bundle', countBad.bundle]);
  assert.equal(countResult.status, 1, countResult.stdout);
  assert.match(countResult.stderr, /表数量与 manifest 不一致/);

  const tableDropped = copyBundle(t, bundle);
  resignBundle(tableDropped.bundle, (manifest) => {
    delete manifest.row_counts.hosts;
    manifest.table_count -= 1;
  });
  const droppedResult = runCli(['--bundle', tableDropped.bundle]);
  assert.equal(droppedResult.status, 1, droppedResult.stdout);
  assert.match(droppedResult.stderr, /表行数与 manifest 不一致：hosts（记录 缺失，实测 1）/);
});

test('AC-13 改坏 manifest 字段：数据库 SHA256 改动退出 1 并指明不一致', (t) => {
  const { bundle } = makeBundle(t);
  const bad = copyBundle(t, bundle);
  const manifest = readManifest(bad.bundle);
  manifest.database.sha256 = 'f'.repeat(64);
  writeManifest(bad.bundle, manifest);
  const result = runCli(['--bundle', bad.bundle]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /备份数据库 SHA256 与 manifest 不一致/);
});

test('AC-06 自洽坏包：迁移清单不一致退出 1；通过包输出迁移条数与末位版本', (t) => {
  const { bundle } = makeBundle(t);
  const manifest = readManifest(bundle);
  assert.ok(manifest.schema_migrations.length > 0, '夹具应有迁移记录');
  const good = runCli(['--bundle', bundle]);
  assert.equal(good.status, 0, good.stderr);
  const last = String(manifest.schema_migrations[manifest.schema_migrations.length - 1].version);
  assert.match(
    good.stdout,
    new RegExp(`^migrations=${manifest.schema_migrations.length} last_version=${last}$`, 'm'),
  );

  const checksumBad = copyBundle(t, bundle);
  resignBundle(checksumBad.bundle, (item) => {
    item.schema_migrations[item.schema_migrations.length - 1].checksum = 'bad-checksum';
  });
  const checksumResult = runCli(['--bundle', checksumBad.bundle]);
  assert.equal(checksumResult.status, 1, checksumResult.stdout);
  assert.match(checksumResult.stderr, /迁移清单与 manifest .*不一致/);

  const nameBad = copyBundle(t, bundle);
  resignBundle(nameBad.bundle, (item) => {
    item.schema_migrations[0].name = 'renamed';
  });
  const nameResult = runCli(['--bundle', nameBad.bundle]);
  assert.equal(nameResult.status, 1, nameResult.stdout);
  assert.match(nameResult.stderr, /迁移清单与 manifest 第 1 项/);

  const droppedBad = copyBundle(t, bundle);
  resignBundle(droppedBad.bundle, (item) => {
    item.schema_migrations = item.schema_migrations.slice(0, -1);
  });
  const droppedResult = runCli(['--bundle', droppedBad.bundle]);
  assert.equal(droppedResult.status, 1, droppedResult.stdout);
  assert.match(droppedResult.stderr, /迁移条数与 manifest 不一致/);
});

test('AC-07 secret.key：缺失/权限/篡改退出 1，无密钥包通过并标注，输出不出现密钥 SHA256', (t) => {
  const { dataDir, bundle } = makeBundle(t);
  const manifest = readManifest(bundle);
  assert.equal(manifest.secret_key.present, true);

  const missing = copyBundle(t, bundle);
  fs.rmSync(path.join(missing.bundle, 'secret.key'));
  const missingResult = runCli(['--bundle', missing.bundle]);
  assert.equal(missingResult.status, 1, missingResult.stdout);
  assert.match(missingResult.stderr, /备份 secret\.key 缺失/);
  assert.match(missingResult.stdout, /^key_present=true key=fail$/m);

  const wide = copyBundle(t, bundle);
  fs.chmodSync(path.join(wide.bundle, 'secret.key'), 0o644);
  const wideResult = runCli(['--bundle', wide.bundle]);
  assert.equal(wideResult.status, 1, wideResult.stdout);
  assert.match(wideResult.stderr, /权限不是 600/);

  const tampered = copyBundle(t, bundle);
  fs.writeFileSync(path.join(tampered.bundle, 'secret.key'), Buffer.alloc(32, 9));
  const tamperedResult = runCli(['--bundle', tampered.bundle]);
  assert.equal(tamperedResult.status, 1, tamperedResult.stdout);
  assert.match(tamperedResult.stderr, /secret\.key 与 manifest 记录不一致/);
  assert.equal(
    tamperedResult.stderr.includes(manifest.secret_key.sha256),
    false,
    'stderr 不得出现密钥 SHA256',
  );

  const shortKey = copyBundle(t, bundle);
  fs.writeFileSync(path.join(shortKey.bundle, 'secret.key'), Buffer.alloc(16, 1));
  const shortResult = runCli(['--bundle', shortKey.bundle]);
  assert.equal(shortResult.status, 1, shortResult.stdout);
  assert.match(shortResult.stderr, /secret\.key 字节数与 manifest 不一致/);

  const emptyDir = makeTempDir(t, 'subdeck-verify-empty-');
  initDb({ dataDir: emptyDir }).db.close();
  const keyless = makeBundle(t, emptyDir);
  const keylessManifest = readManifest(keyless.bundle);
  assert.equal(keylessManifest.secret_key.present, false);
  const keylessResult = runCli(['--bundle', keyless.bundle]);
  assert.equal(keylessResult.status, 0, keylessResult.stderr);
  assert.match(keylessResult.stdout, /^key_present=false key=absent$/m);
  assert.equal(fs.existsSync(path.join(keyless.bundle, 'secret.key')), false);
  assertRedacted(
    keylessResult.stdout,
    keyless.bundle,
    emptyDir,
    keylessManifest,
    '无密钥包 stdout',
  );
  assertRedacted(tamperedResult.stdout, tampered.bundle, dataDir, manifest, '篡改包 stdout');
});

test('AC-07 无密钥包混入 secret.key：退出 1', (t) => {
  const emptyDir = makeTempDir(t, 'subdeck-verify-empty-');
  initDb({ dataDir: emptyDir }).db.close();
  const { bundle } = makeBundle(t, emptyDir);
  fs.writeFileSync(path.join(bundle, 'secret.key'), Buffer.alloc(32, 7));
  const result = runCli(['--bundle', bundle]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /manifest 标记无密钥但 bundle 内存在 secret\.key/);
});

test('AC-08 SHA256SUMS：改字节/删条目/缺文件/非法条目名/漏列核心文件各退出 1，失败汇总不短路', (t) => {
  const { bundle } = makeBundle(t);
  const byteChanged = copyBundle(t, bundle);
  fs.appendFileSync(path.join(byteChanged.bundle, 'manifest.json'), ' ');
  const byteResult = runCli(['--bundle', byteChanged.bundle]);
  assert.equal(byteResult.status, 1, byteResult.stdout);
  assert.match(byteResult.stderr, /SHA256SUMS 校验不符：manifest\.json/);
  assert.match(byteResult.stdout, /^sums=fail entries=3$/m);

  const entryMissing = copyBundle(t, bundle);
  fs.rmSync(path.join(entryMissing.bundle, 'secret.key'));
  const entryResult = runCli(['--bundle', entryMissing.bundle]);
  assert.equal(entryResult.status, 1, entryResult.stdout);
  assert.match(entryResult.stderr, /SHA256SUMS 条目缺失：secret\.key/);
  assert.match(entryResult.stderr, /备份 secret\.key 缺失/, '失败项应一次报全不短路');

  const noSums = copyBundle(t, bundle);
  fs.rmSync(path.join(noSums.bundle, 'SHA256SUMS'));
  const noSumsResult = runCli(['--bundle', noSums.bundle]);
  assert.equal(noSumsResult.status, 1, noSumsResult.stdout);
  assert.match(noSumsResult.stderr, /备份缺少 SHA256SUMS/);
  assert.match(noSumsResult.stdout, /^sums=fail entries=0$/m);

  const sumsDir = copyBundle(t, bundle);
  fs.rmSync(path.join(sumsDir.bundle, 'SHA256SUMS'));
  fs.mkdirSync(path.join(sumsDir.bundle, 'SHA256SUMS'));
  const sumsDirResult = runCli(['--bundle', sumsDir.bundle]);
  assert.equal(sumsDirResult.status, 1, sumsDirResult.stdout);
  assert.match(sumsDirResult.stderr, /SHA256SUMS 不是普通文件/);

  const dbSha = sha256File(path.join(bundle, 'subdeck.db'));
  for (const [label, entry] of [
    ['绝对路径', '/nonexistent-subdeck-verify-probe'],
    ['.. 路径', '../outside-probe.txt'],
    ['反斜杠', '..\\outside-probe.txt'],
  ] as const) {
    const bad = copyBundle(t, bundle);
    fs.writeFileSync(path.join(bad.bundle, 'SHA256SUMS'), `${dbSha}  ${entry}\n`);
    fs.writeFileSync(path.join(bad.parent, 'outside-probe.txt'), 'x');
    const result = runCli(['--bundle', bad.bundle]);
    assert.equal(result.status, 1, `${label} 应退出 1：${result.stdout}`);
    assert.match(result.stderr, /条目名非法（绝对路径或包含 \.\.）/, label);
    assert.equal(result.stderr.includes('outside-probe'), false, `${label}：不得越界读取`);
  }

  // 漏列核心文件（列出条目本身均一致）也退出 1，避免「未列即不校验」的盲区。
  const uncovered = copyBundle(t, bundle);
  const sums = fs
    .readFileSync(path.join(uncovered.bundle, 'SHA256SUMS'), 'utf8')
    .split('\n')
    .filter((line) => line.length > 0 && !line.endsWith('  subdeck.db'));
  fs.writeFileSync(path.join(uncovered.bundle, 'SHA256SUMS'), `${sums.join('\n')}\n`);
  const uncoveredResult = runCli(['--bundle', uncovered.bundle]);
  assert.equal(uncoveredResult.status, 1, uncoveredResult.stdout);
  assert.match(uncoveredResult.stderr, /SHA256SUMS 未覆盖核心文件：subdeck\.db/);
});

test('AC-09 断言：错表名与行数不足退出 1 且指明表与断言名，正确表名通过', (t) => {
  const { bundle } = makeBundle(t);
  const pass = runCli(['--bundle', bundle, '--expect-table', 'resources', '--min-rows', 'hosts=1']);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /^assertions=pass$/m);

  const wrongTable = runCli(['--bundle', bundle, '--expect-table', 'nope_table']);
  assert.equal(wrongTable.status, 1, wrongTable.stdout);
  assert.match(wrongTable.stderr, /断言失败：期望表 nope_table 不存在/);
  assert.match(wrongTable.stdout, /^assertions=fail$/m);

  const missingTableMin = runCli(['--bundle', bundle, '--min-rows', 'nope_table=1']);
  assert.equal(missingTableMin.status, 1, missingTableMin.stdout);
  assert.match(missingTableMin.stderr, /断言失败：期望表 nope_table 不存在/);

  const lowRows = runCli(['--bundle', bundle, '--min-rows', 'resources=99999']);
  assert.equal(lowRows.status, 1, lowRows.stdout);
  assert.match(lowRows.stderr, /断言失败：表 resources 行数 1 低于下限 99999/);

  const both = runCli([
    '--bundle',
    bundle,
    '--expect-table',
    'nope_a',
    '--expect-table',
    'nope_b',
    '--min-rows',
    'resources=99999',
  ]);
  assert.equal(both.status, 1, both.stdout);
  assert.match(both.stderr, /nope_a 不存在/);
  assert.match(both.stderr, /nope_b 不存在/, '断言失败应一次报全');
  assert.match(both.stderr, /resources 行数 1 低于下限 99999/);
});

test('AC-10 汇总：版本与说明进入汇总不参与判定，覆盖重跑，bundle 外合法目标', (t) => {
  const { dataDir, parent, bundle } = makeBundle(t);
  const manifest = readManifest(bundle);
  const summaryPath = path.join(parent, 'MANIFEST.txt');
  const args = [
    '--bundle',
    bundle,
    '--source-version',
    '4.27.0',
    '--target-version',
    '4.28.0',
    '--backup-note',
    '在线备份，切换前校验',
    '--write-summary',
    summaryPath,
  ];
  const first = runCli(args);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^summary=MANIFEST\.txt$/m);
  const text = fs.readFileSync(summaryPath, 'utf8');
  assert.match(text, /^结果: 通过$/m);
  assert.match(text, /^manifest: 通过$/m);
  assert.match(text, /^数据库字节数\/SHA256: 与 manifest 一致$/m);
  assert.match(text, /^integrity_check: ok$/m);
  assert.match(text, /^源版本: 4\.27\.0$/m);
  assert.match(text, /^目标版本: 4\.28\.0$/m);
  assert.match(text, /^备份模式: 在线备份，切换前校验$/m);
  assert.match(text, /^bundle: bundle$/m);
  assert.match(text, /^迁移条数: \d+；末位版本: \d+$/m);
  assert.equal(/失败项:/.test(text), false, '通过时汇总不含失败项');
  assertRedacted(text, bundle, dataDir, manifest, '汇总文件');
  assert.equal(fs.statSync(summaryPath).mode & 0o777, 0o600, '汇总文件权限 0600');
  const stripTime = (value: string) => value.replace(/^校验时间: .*$/m, '校验时间: <t>');
  const second = runCli(args);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(
    stripTime(fs.readFileSync(summaryPath, 'utf8')),
    stripTime(text),
    '同名覆盖且除校验时间外内容一致',
  );
  assert.deepEqual(
    fs.readdirSync(parent).sort(),
    ['MANIFEST.txt', 'bundle'],
    '汇总只写目标文件，不新增其他文件',
  );
  assert.deepEqual(
    fs.readdirSync(bundle).sort(),
    ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db'],
    'bundle 内不得新增文件',
  );
});

test('AC-10 失败包也写汇总（结果未通过 + 失败项），退出 1，版本参数不影响判定', (t) => {
  const { parent, bundle } = makeBundle(t);
  const summaryPath = path.join(parent, 'MANIFEST.txt');
  const failing = runCli([
    '--bundle',
    bundle,
    '--expect-table',
    'nope_table',
    '--source-version',
    '9.9.9',
    '--target-version',
    'not-a-version',
    '--write-summary',
    summaryPath,
  ]);
  assert.equal(failing.status, 1, failing.stdout);
  const failingText = fs.readFileSync(summaryPath, 'utf8');
  assert.match(failingText, /^结果: 未通过$/m);
  assert.match(failingText, /^源版本: 9\.9\.9$/m);
  assert.match(failingText, /^目标版本: not-a-version$/m);
  assert.match(failingText, /^断言: fail$/m);
  assert.match(failingText, /^备份模式: 未提供$/m);
  assert.match(failingText, /- VERIFY_ASSERT_FAILED: 断言失败：期望表 nope_table 不存在/);
  assert.match(failing.stdout, /^summary=MANIFEST\.txt$/m, '失败时仍写出汇总并回显文件名');
});

test('AC-11 只读性：可写目录下执行前后清单与哈希不变，无 sidecar 新增，输出脱敏', (t) => {
  const { dataDir, parent, bundle } = makeBundle(t);
  fs.chmodSync(parent, 0o755);
  const before = snapshotBundle(bundle);
  const summaryPath = path.join(parent, 'MANIFEST.txt');
  const result = runCli([
    '--bundle',
    bundle,
    '--write-summary',
    summaryPath,
    '--expect-table',
    'resources',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const after = snapshotBundle(bundle);
  assert.deepEqual(after.files, before.files, 'bundle 文件清单/大小/SHA256 不得变化');
  assert.equal(after.sidecars.length, 0, '不得新增 -wal/-shm/-journal');
  assertRedacted(result.stdout, bundle, dataDir, readManifest(bundle), 'stdout');
  assertRedacted(
    fs.readFileSync(summaryPath, 'utf8'),
    bundle,
    dataDir,
    readManifest(bundle),
    '汇总',
  );
});

test('AC-13 同一包重复执行结果一致', (t) => {
  const { bundle } = makeBundle(t);
  const args = ['--bundle', bundle, '--expect-table', 'resources', '--min-rows', 'audit_logs=1'];
  const first = runCli(args);
  const second = runCli(args);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.status, second.status);
  assert.equal(first.stdout, second.stdout);
  assert.equal(first.stderr, second.stderr);

  const bad = copyBundle(t, bundle);
  resignBundle(bad.bundle, (manifest) => (manifest.table_count += 1));
  const badFirst = runCli(['--bundle', bad.bundle]);
  const badSecond = runCli(['--bundle', bad.bundle]);
  assert.equal(badFirst.status, 1);
  assert.equal(badFirst.status, badSecond.status);
  assert.equal(badFirst.stdout, badSecond.stdout);
  assert.equal(badFirst.stderr, badSecond.stderr);
});

/* ---------------- 返工修复（安全审查 P1/P2）---------------- */

test('P1-1 --write-summary 覆盖守卫：只覆盖本工具汇总或空文件，外来非空文件退出 2 且内容不变', (t) => {
  const { parent, bundle } = makeBundle(t);
  const foreign = path.join(parent, 'foreign.txt');
  fs.writeFileSync(foreign, 'production data\nsecond line\n');
  const before = fs.readFileSync(foreign);
  const refused = runCli(['--bundle', bundle, '--write-summary', foreign]);
  assert.equal(refused.status, 2, refused.stdout);
  assert.match(refused.stderr, /不是本工具生成的汇总，拒绝覆盖/);
  assert.equal(refused.stdout.includes('result='), false, '拒绝时不执行校验输出');
  assert.deepEqual(fs.readFileSync(foreign), before, '外来文件内容不得改变');

  const forged = path.join(parent, 'forged.txt');
  fs.writeFileSync(forged, 'Subdeck 备份校验汇总\nresult=pass\n');
  const forgedResult = runCli(['--bundle', bundle, '--write-summary', forged]);
  assert.equal(forgedResult.status, 2, forgedResult.stdout);
  assert.match(forgedResult.stderr, /拒绝覆盖/, '只有首行签名、第二行不是 bundle: 仍拒绝');
  assert.equal(
    fs.readFileSync(forged, 'utf8'),
    'Subdeck 备份校验汇总\nresult=pass\n',
    '伪造文件不得被改写',
  );

  const keyLike = path.join(parent, 'secret.key');
  fs.writeFileSync(keyLike, Buffer.alloc(32, 7));
  const keyResult = runCli(['--bundle', bundle, '--write-summary', keyLike]);
  assert.equal(keyResult.status, 2, keyResult.stdout);
  assert.deepEqual(fs.readFileSync(keyLike), Buffer.alloc(32, 7), '生产密钥同款文件不得被截断');

  const empty = path.join(parent, 'empty.txt');
  fs.writeFileSync(empty, '');
  const emptyResult = runCli(['--bundle', bundle, '--write-summary', empty]);
  assert.equal(emptyResult.status, 0, emptyResult.stderr);
  assert.match(fs.readFileSync(empty, 'utf8'), /^Subdeck 备份校验汇总\n/, '空文件允许被汇总覆盖');

  const own = path.join(parent, 'MANIFEST.txt');
  const first = runCli(['--bundle', bundle, '--write-summary', own, '--source-version', '1.0.0']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(fs.readFileSync(own, 'utf8'), /^源版本: 1\.0\.0$/m);
  const second = runCli(['--bundle', bundle, '--write-summary', own, '--source-version', '2.0.0']);
  assert.equal(second.status, 0, second.stderr);
  const ownText = fs.readFileSync(own, 'utf8');
  assert.match(ownText, /^源版本: 2\.0\.0$/m, '本工具旧汇总同名覆盖并更新内容');
  assert.equal(ownText.includes('1.0.0'), false);
  assert.deepEqual(fs.readdirSync(parent).sort(), [
    'MANIFEST.txt',
    'bundle',
    'empty.txt',
    'foreign.txt',
    'forged.txt',
    'secret.key',
  ]);
});

test('P2-1 SHA256SUMS 条目路径含符号链接目录：拒绝且不读取 bundle 外文件', (t) => {
  const { parent, bundle } = makeBundle(t);
  const outside = path.join(parent, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'payload.js'), 'outside content');
  // 顶层 plugins 整体是符号链接；故意写错误 sha：若越界读取并比对会报「校验不符」。
  fs.symlinkSync(outside, path.join(bundle, 'plugins'));
  fs.appendFileSync(path.join(bundle, 'SHA256SUMS'), `${'0'.repeat(64)}  plugins/payload.js\n`);
  const result = runCli(['--bundle', bundle]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /SHA256SUMS 条目路径含符号链接：plugins\/payload\.js/);
  assert.equal(result.stderr.includes('校验不符'), false, '不得越界读取后再比对');
  assert.equal(result.stderr.includes('条目缺失'), false, '符号链接判定先于查找');
  assert.match(result.stdout, /^sums=fail entries=4$/m);

  // 多级：plugins 为真实目录，其下 a 为符号链接 → 逐级 lstat 同样拒绝。
  const deep = copyBundle(t, bundle);
  fs.rmSync(path.join(deep.bundle, 'plugins'), { force: true });
  fs.mkdirSync(path.join(deep.bundle, 'plugins'));
  fs.symlinkSync(outside, path.join(deep.bundle, 'plugins', 'a'));
  fs.appendFileSync(
    path.join(deep.bundle, 'SHA256SUMS'),
    `${'0'.repeat(64)}  plugins/a/payload.js\n`,
  );
  const deepResult = runCli(['--bundle', deep.bundle]);
  assert.equal(deepResult.status, 1, deepResult.stdout);
  assert.match(deepResult.stderr, /条目路径含符号链接：plugins\/a\/payload\.js/);
  assert.equal(deepResult.stderr.includes('校验不符'), false);
});

test('P2-2 回显的 bundle 内容剥离控制字符：CR/ESC/行分隔符无法伪造输出行', (t) => {
  const { bundle } = makeBundle(t);
  const bad = copyBundle(t, bundle);
  const evilTable = `evil${CR}FORGED=result=pass${ESC}[31m${LINE_SEP}x`;
  const manifest = readManifest(bad.bundle);
  manifest.row_counts[evilTable] = 0;
  writeManifest(bad.bundle, manifest);
  // 条目名带 ESC：` . ` 可匹配，剥离后回显；带 CR 的行 ` . ` 不匹配，按「格式不符」拒绝（更严）。
  fs.appendFileSync(
    path.join(bad.bundle, 'SHA256SUMS'),
    `${'0'.repeat(64)}  entry${ESC}[2JFORGED=1\n${'0'.repeat(64)}  cr${CR}FORGED=2\n`,
  );
  const summaryPath = path.join(bad.parent, 'MANIFEST.txt');
  const result = runCli([
    '--bundle',
    bad.bundle,
    '--write-summary',
    summaryPath,
    '--backup-note',
    `note${CR}FORGED: yes${ESC}[0m`,
    '--source-version',
    `1.0${LINE_SEP}2.0`,
  ]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(
    result.stderr,
    /表行数与 manifest 不一致：evilFORGED=result=pass\[31mx（记录 0，实测 缺失）/,
  );
  assert.match(result.stderr, /SHA256SUMS 条目缺失：entry\[2JFORGED=1/);
  assert.match(result.stderr, /SHA256SUMS 存在与写出格式不符的行/);
  const summaryText = fs.readFileSync(summaryPath, 'utf8');
  assert.match(summaryText, /^备份模式: noteFORGED: yes\[0m$/m);
  assert.match(summaryText, /^源版本: 1\.02\.0$/m);
  for (const [label, text] of [
    ['stdout', result.stdout],
    ['stderr', result.stderr],
    ['summary', summaryText],
  ] as const) {
    assert.equal(hasControlChars(text), false, `${label} 不得含控制字符`);
    assert.equal(
      text.split('\n').some((line) => line.startsWith('FORGED')),
      false,
      `${label} 不得被伪造出独立行`,
    );
  }
});

test('P2-3 断言表名撞 Object.prototype 成员（constructor/__proto__/toString）不得假通过', (t) => {
  const { bundle } = makeBundle(t);
  for (const name of ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty']) {
    const expect = runCli(['--bundle', bundle, '--expect-table', name]);
    assert.equal(expect.status, 1, `${name} --expect-table 应退出 1：${expect.stdout}`);
    assert.match(expect.stderr, new RegExp(`断言失败：期望表 ${name} 不存在`));
    const min = runCli(['--bundle', bundle, '--min-rows', `${name}=0`]);
    assert.equal(min.status, 1, `${name} --min-rows 应退出 1：${min.stdout}`);
    assert.match(min.stderr, new RegExp(`断言失败：期望表 ${name} 不存在`));
  }
  assert.match(
    runCli(['--bundle', bundle, '--expect-table', 'resources']).stdout,
    /^assertions=pass$/m,
  );
});

test(
  'P2-4 读取失败如实报原因：EACCES 不报成「缺失」（降权到 nobody 真实复现）',
  { skip: canRunAsNobody() ? false : '需要 root 才能降权复现 EACCES' },
  (t) => {
    const good = makeBundle(t);
    handOverToNobody(good.parent, good.bundle);
    const sanity = runCliAsNobody(['--bundle', good.bundle]);
    assert.equal(sanity.status, 0, `降权运行前置失败：${sanity.stdout}${sanity.stderr}`);

    const takeBack = (bundle: string, name: string) => {
      const file = path.join(bundle, name);
      fs.chownSync(file, 0, 0);
      fs.chmodSync(file, 0o600);
    };
    const outputs: string[] = [];

    const manifestBad = copyBundle(t, good.bundle);
    handOverToNobody(manifestBad.parent, manifestBad.bundle);
    takeBack(manifestBad.bundle, 'manifest.json');
    const manifestResult = runCliAsNobody(['--bundle', manifestBad.bundle]);
    assert.equal(manifestResult.status, 1, manifestResult.stdout);
    assert.match(manifestResult.stderr, /备份 manifest\.json 不可读（EACCES）/);
    assert.equal(
      manifestResult.stderr.includes('缺少 manifest.json'),
      false,
      'EACCES 不得报成缺失',
    );
    assert.match(manifestResult.stdout, /^manifest=fail db=fail$/m);
    assert.match(manifestResult.stdout, /^key_present=unknown key=unknown$/m);
    outputs.push(manifestResult.stdout + manifestResult.stderr);

    const sumsBad = copyBundle(t, good.bundle);
    handOverToNobody(sumsBad.parent, sumsBad.bundle);
    takeBack(sumsBad.bundle, 'SHA256SUMS');
    const sumsResult = runCliAsNobody(['--bundle', sumsBad.bundle]);
    assert.equal(sumsResult.status, 1, sumsResult.stdout);
    assert.match(sumsResult.stderr, /SHA256SUMS 不可读（EACCES）/);
    assert.equal(sumsResult.stderr.includes('缺少 SHA256SUMS'), false, 'EACCES 不得报成缺失');
    assert.match(sumsResult.stdout, /^manifest=ok db=ok$/m, '其余校验照常完成');
    outputs.push(sumsResult.stdout + sumsResult.stderr);

    const keyBad = copyBundle(t, good.bundle);
    handOverToNobody(keyBad.parent, keyBad.bundle);
    takeBack(keyBad.bundle, 'secret.key');
    const keyResult = runCliAsNobody(['--bundle', keyBad.bundle]);
    assert.equal(keyResult.status, 1, keyResult.stdout);
    assert.match(keyResult.stderr, /secret\.key 不可读（EACCES）/);
    assert.equal(keyResult.stderr.includes('与 manifest 记录不一致'), false, '读不到不等于被篡改');
    outputs.push(keyResult.stdout + keyResult.stderr);

    for (const text of outputs) {
      assert.equal(hasControlChars(text), false);
      assert.equal(text.includes(good.parent), false, '不可读文案不得回显路径');
      assert.equal(text.includes(good.dataDir), false, '不可读文案不得回显路径');
    }
  },
);

test('P2-5 manifest 缺必备字段判无效：缺 secret_key 不得当作无密钥包通过', (t) => {
  const { bundle } = makeBundle(t);
  for (const field of ['secret_key', 'database', 'integrity', 'app', 'created_at']) {
    const bad = copyBundle(t, bundle);
    const manifest = readManifest(bad.bundle);
    delete manifest[field];
    writeManifest(bad.bundle, manifest);
    const result = runCli(['--bundle', bad.bundle]);
    assert.equal(result.status, 1, `缺 ${field} 应退出 1：${result.stdout}`);
    assert.match(result.stderr, new RegExp(`备份 manifest 缺少必备字段 ${field}`));
    assert.match(result.stdout, /^manifest=fail db=fail$/m);
    assert.match(result.stdout, /^key_present=unknown key=unknown$/m);
    assert.equal(result.stdout.includes('key=absent'), false, '不得判为无密钥包');
    assert.equal(result.stdout.includes('result=pass'), false);
  }

  const nonBoolean = copyBundle(t, bundle);
  const manifest = readManifest(nonBoolean.bundle);
  manifest.secret_key.present = 'false';
  writeManifest(nonBoolean.bundle, manifest);
  const nonBooleanResult = runCli(['--bundle', nonBoolean.bundle]);
  assert.equal(nonBooleanResult.status, 1, nonBooleanResult.stdout);
  assert.match(nonBooleanResult.stderr, /secret_key\.present 非法/);

  const recorded = copyBundle(t, bundle);
  resignBundle(recorded.bundle, (item) => {
    item.integrity.integrity = 'ok';
    item.integrity.foreign_keys = '1 条冲突';
  });
  const recordedResult = runCli(['--bundle', recorded.bundle]);
  assert.equal(recordedResult.status, 1, recordedResult.stdout);
  assert.match(recordedResult.stderr, /manifest 记录的备份时刻 integrity\/外键结论非 ok/);
});
