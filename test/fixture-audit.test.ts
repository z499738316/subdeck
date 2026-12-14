// C1 夹具审计：合规输出 exit 0；raw/JSON/键名/模型/endpoints/manifest/权限/git/临时目录违规 exit 2。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { after, before } from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { cleanupTempDir, createTempDir } from './helpers/temp-dir.ts';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { fileDigest } from '../tools/fixture/manifest.ts';
import { auditFixture, EXIT_AUDIT, EXIT_OK, EXIT_USAGE } from '../tools/fixture-audit.ts';

type SyntheticSource = {
  root: string;
  source: string;
  cleanup: () => void;
};
type GeneratedFixtureBase = ReturnType<typeof generateFixture>;
type FixtureManifest = Omit<
  GeneratedFixtureBase['manifest'],
  'masking' | 'output' | 'source' | 'scan'
> & {
  masking: {
    tables: Record<string, { rows: number }>;
    classes: Record<string, number>;
    allowed_clears: unknown;
    sensitive_equality_hits: number;
  };
  output: {
    db: { file: string; sha256: string; bytes: number; row_counts: Record<string, number> };
    secret_key: { file: string; bytes: number };
  };
  source: { file: string; sha256: string };
  scan: { patterns_version: string; hits: number; sensitive_equality_hits: number };
};
type GeneratedFixture = Omit<GeneratedFixtureBase, 'out' | 'manifest'> & {
  out: string;
  manifest: FixtureManifest;
};
type DbOptions = { readOnly?: boolean };
type CleanupOptions = Parameters<typeof cleanupTempDir>[1] & { prefix: string };
type AuditChecks = {
  raw_content?: { rows_checked: number; violations: unknown[] };
  json_columns?: { ok: boolean; values_checked: number; violations: Array<{ category: string }> };
  key_names?: { count: number };
  fixture_shapes?: { hits: number };
  ai_endpoints?: { violations: Array<{ keys: string[] }> };
  manifest?: { fields: Record<string, boolean>; binding_error?: string };
  structure?: {
    rows?: { ok: boolean };
    undeclared?: { undeclared_columns: number; undeclared_dirty: number };
  };
  ciphertext?: { ok: boolean; skipped: boolean; reason: string };
  permissions?: { ok: boolean };
  gitignore?: { ok: boolean };
  tmp_dirs?: { ok: boolean };
  preserved_columns?: { ok: boolean; violations: Array<{ table: string; column: string }> };
};
type AuditChecksStrict = {
  raw_content: { rows_checked: number; violations: unknown[] };
  json_columns: { ok: boolean; values_checked: number; violations: Array<{ category: string }> };
  key_names: { count: number };
  fixture_shapes: { hits: number };
  ai_endpoints: { violations: Array<{ keys: string[] }> };
  manifest: { fields: Record<string, boolean>; binding_error?: string };
  structure: {
    rows: { ok: boolean };
    undeclared: { undeclared_columns: number; undeclared_dirty: number };
  };
  ciphertext: { ok: boolean; skipped: boolean; reason: string };
  permissions: { ok: boolean };
  gitignore: { ok: boolean };
  tmp_dirs: { ok: boolean };
  preserved_columns: { ok: boolean; violations: Array<{ table: string; column: string }> };
};
type AuditReport = {
  ok: boolean;
  exit_code: number;
  checks?: AuditChecks;
  violations: unknown[];
  unknown_keys: Array<{ key: string }>;
};
type TvboxShape = {
  sites: Array<Record<string, unknown>>;
  lives: unknown[];
  parses: unknown[];
  flags: string[];
  spider: string;
};

const AUDIT_SCRIPT = path.join(import.meta.dirname, '..', 'tools', 'fixture-audit.ts');
const DEPS = { gitIgnored: () => 0, gitStatusShort: () => '', listToolTmpDirs: (): string[] => [] };

let ctx: SyntheticSource;
let fixture: GeneratedFixture;

before(async () => {
  ctx = await createSyntheticSource();
  fixture = generateFixture({
    source: ctx.source,
    out: path.join(ctx.root, 'base-out'),
    quiet: true,
    logger: () => {},
  }) as GeneratedFixture;
});

after(() => ctx?.cleanup());

function copyOut(label: string) {
  const dir = path.join(ctx.root, label);
  fs.cpSync(fixture.out, dir, { recursive: true });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function openDb(dir: string, options: DbOptions = {}) {
  return new Database(path.join(dir, 'subdeck.db'), options);
}

function mutate(dir: string, fn: (db: Database) => void) {
  const db = openDb(dir);
  try {
    fn(db);
  } finally {
    db.close();
  }
}

function audit(dir: string, extraDeps: Record<string, unknown> = {}): AuditReport {
  return auditFixture({
    dbPath: path.join(dir, 'subdeck.db'),
    manifestPath: path.join(dir, 'manifest.json'),
    outDir: dir,
    deps: { ...DEPS, ...extraDeps },
  }) as AuditReport;
}

// 工具侧 AuditReport.checks 声明为 Record<string, { ok: boolean }>，实际由 assembleChecks
// 固定装配全部字段；此处按真实结构收窄一次，运行期先确认 checks 存在。
function checksOf(report: AuditReport): AuditChecksStrict {
  const checks = report.checks;
  if (checks === undefined) throw new Error('审计报告缺少 checks');
  return checks as AuditChecksStrict;
}

function editManifest(dir: string, fn: (manifest: FixtureManifest) => void) {
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  fn(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest));
  fs.chmodSync(file, 0o600);
}

function manifestOf(dir: string): FixtureManifest {
  return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
}

function keyPathOf(dir: string) {
  return path.join(dir, path.basename(manifestOf(dir).output.secret_key.file));
}

function refreshDbDigest(dir: string) {
  const digest = fileDigest(path.join(dir, 'subdeck.db'));
  editManifest(dir, (manifest) => {
    manifest.output.db.sha256 = digest.sha256;
    manifest.output.db.bytes = digest.bytes;
  });
}

function legadoShape() {
  return {
    bookSourceUrl: 'https://h12345678.example.test/p12345678',
    bookSourceName: 'Fixture-12345678',
    bookSourceGroup: 'Fixture-12345678',
    bookSourceType: 0,
    enabled: true,
    searchUrl: 'https://h12345678.example.test/p12345678',
    ruleSearch: {
      bookList: 'Fixture-12345678',
      name: 'Fixture-12345678',
      author: 'Fixture-12345678',
    },
    ruleToc: {
      chapterList: 'Fixture-12345678',
      chapterName: 'Fixture-12345678',
      chapterUrl: 'Fixture-12345678',
    },
    ruleContent: { content: 'Fixture-12345678' },
  };
}

function tvboxShape(): TvboxShape {
  return {
    sites: [
      {
        key: 'Fixture-12345678',
        name: 'Fixture-12345678',
        type: 0,
        api: 'https://h12345678.example.test/p12345678',
        searchable: 1,
        quickSearch: true,
        filter: true,
      },
    ],
    lives: [],
    parses: [],
    flags: ['Fixture-12345678'],
    spider: 'Fixture-12345678',
  };
}

function categories(report: AuditReport) {
  return checksOf(report).json_columns.violations.map((item) => item.category);
}

test('合规夹具：全部检查通过，exit 0', () => {
  const report = audit(fixture.out);
  assert.equal(report.ok, true);
  assert.equal(report.exit_code, EXIT_OK);
  assert.deepEqual(report.violations, []);
  assert.equal(checksOf(report).raw_content.rows_checked, 0);
  assert.ok(checksOf(report).json_columns.values_checked > 0);
  assert.equal(checksOf(report).key_names.count, 0);
  assert.equal(checksOf(report).fixture_shapes.hits, 0);
});

test('raw 残留 token 与未知结构键名：exit 2，输出不含原值', () => {
  const dir = copyOut('bad-raw');
  mutate(dir, (db) => {
    db.prepare("UPDATE resources SET kind = 'raw', content = ? WHERE id = 2").run(
      'name: Alice Smith\nprivateKeyName: SECRETVALUE9',
    );
  });
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.ok(checksOf(report).raw_content.violations.length >= 1);
  assert.ok(report.unknown_keys.some((entry) => entry.key === 'privateKeyName'));
  const text = JSON.stringify(report);
  for (const value of ['Alice', 'Smith', 'SECRETVALUE9']) assert.ok(!text.includes(value));
});

test('JSON 敏感值/query/modelIds/未知键：exit 2，输出不含原值', () => {
  const dir = copyOut('bad-json');
  mutate(dir, (db) => {
    db.prepare('UPDATE aggregates SET config = ? WHERE id = 2').run(
      JSON.stringify({
        subscriptions: [],
        query: { token: 'QUERYVALUE' },
        modelIds: ['MODELVALUE'],
        apiKey: 'SECRETVALUE1',
        privateFieldName: 'PRIVATEVALUE2',
      }),
    );
  });
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_AUDIT);
  const found = categories(report);
  assert.ok(found.includes('json_sensitive_value'));
  assert.ok(found.includes('json_query_not_empty'));
  assert.ok(found.includes('json_modelids_invalid'));
  assert.ok(found.includes('json_unknown_value'));
  assert.ok(report.unknown_keys.some((entry) => entry.key === 'privateFieldName'));
  const text = JSON.stringify(report);
  for (const value of ['QUERYVALUE', 'MODELVALUE', 'SECRETVALUE1', 'PRIVATEVALUE2']) {
    assert.ok(!text.includes(value));
  }
});

test('自定义模型名进入 JSON 输出：json_model_name 违规', () => {
  const dir = copyOut('bad-model');
  mutate(dir, (db) => {
    db.prepare('UPDATE resources SET ai_type_config = ? WHERE id = 1').run(
      JSON.stringify({ model: 'private-model-name' }),
    );
  });
  const report = audit(dir);
  assert.ok(categories(report).includes('json_model_name'));
  assert.ok(!JSON.stringify(report).includes('private-model-name'));
});

test('fixture 子串但非严格哨兵：fixture_shapes 命中', () => {
  const dir = copyOut('bad-shape');
  mutate(dir, (db) => {
    db.prepare('UPDATE audit_logs SET username = ? WHERE id = 1').run('MyFixtureNode');
  });
  const report = audit(dir);
  assert.equal(checksOf(report).fixture_shapes.hits, 1);
  assert.ok(!JSON.stringify(report).includes('MyFixtureNode'));
});

test('新 sk- 真实值：raw 残留审计 exit 2 且不回显；精确哨兵形状放行', () => {
  const token = 'sk-' + 'A'.repeat(48);
  const dir = copyOut('sk-token');
  mutate(dir, (db) => {
    db.prepare("UPDATE resources SET kind = 'raw', content = ? WHERE id = 2").run(
      `token: ${token}`,
    );
  });
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.ok(checksOf(report).raw_content.violations.length >= 1);
  assert.ok(!JSON.stringify(report).includes(token));

  const sentinelDir = copyOut('sk-sentinel');
  mutate(sentinelDir, (db) => {
    db.prepare('UPDATE audit_logs SET username = ? WHERE id = 1').run(
      'sk-fixture-token-0123456789abcdef',
    );
  });
  refreshDbDigest(sentinelDir);
  const sentinelReport = audit(sentinelDir);
  assert.equal(checksOf(sentinelReport).fixture_shapes.hits, 0);
  assert.equal(sentinelReport.exit_code, EXIT_OK);
});

test('ai_endpoints 追加未声明键：只输出键集合，不输出值', () => {
  const dir = copyOut('bad-endpoints');
  mutate(dir, (db) => {
    db.prepare('UPDATE resources SET ai_endpoints = ? WHERE id = 1').run(
      JSON.stringify([
        {
          type: 'openai',
          path: '/v1',
          method: 'POST',
          headers: { Authorization: 'Bearer SECRET9' },
        },
      ]),
    );
  });
  const report = audit(dir);
  const violation = checksOf(report).ai_endpoints.violations[0];
  assert.deepEqual(violation.keys, ['headers', 'method', 'path', 'type']);
  assert.ok(!JSON.stringify(report).includes('SECRET9'));
});

test('manifest 等值/扫描证据非 0 或行数不一致：exit 2', () => {
  const dir = copyOut('bad-manifest');
  editManifest(dir, (manifest) => {
    manifest.masking.sensitive_equality_hits = 1;
    manifest.scan.hits = 1;
    manifest.output.db.row_counts.resources += 1;
  });
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_AUDIT);
  const failed = checksOf(report).manifest.fields;
  assert.equal(failed.masking_equality_hits, false);
  assert.equal(failed.scan_hits, false);
  assert.equal(checksOf(report).structure.rows.ok, false);
});

test('权限、gitignore、临时目录检查失败：exit 2', () => {
  const dir = copyOut('bad-env');
  fs.chmodSync(path.join(dir, 'subdeck.db'), 0o644);
  const report = audit(dir, {
    gitIgnored: () => 1,
    gitStatusShort: () => '?? .testdata/subdeck.db\n',
    listToolTmpDirs: () => ['/tmp/subdeck-fixture-staging-x'],
  });
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(report).permissions.ok, false);
  assert.equal(checksOf(report).gitignore.ok, false);
  assert.equal(checksOf(report).tmp_dirs.ok, false);
});

test('未声明列未清空：undeclared_columns 违规', () => {
  const dir = copyOut('bad-undeclared');
  mutate(dir, (db) => {
    db.exec('ALTER TABLE resources ADD COLUMN legacy_private TEXT');
    db.prepare("UPDATE resources SET legacy_private = 'LEGACYVALUE' WHERE id = 1").run();
  });
  const report = audit(dir);
  assert.equal(checksOf(report).structure.undeclared.undeclared_columns, 1);
  assert.equal(checksOf(report).structure.undeclared.undeclared_dirty, 1);
  assert.ok(!JSON.stringify(report).includes('LEGACYVALUE'));
});

test('manifest 绑定 DB：DB SHA 不一致 exit 2，密文检查 fail-closed', () => {
  const dir = copyOut('bad-db-sha');
  mutate(dir, (db) => {
    db.prepare("UPDATE settings SET value = '31' WHERE key = 'log_retention_days'").run();
  });
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(report).manifest.fields.db_sha256, false);
  assert.equal(checksOf(report).ciphertext.ok, false);
  assert.equal(checksOf(report).ciphertext.skipped, true);
  assert.equal(checksOf(report).ciphertext.reason, 'db_sha256');
});

test('key 缺失/SHA 不一致/长度或权限不符：exit 2，且不使用不可信 key 解密', () => {
  const missing = copyOut('missing-key');
  const missingKey = keyPathOf(missing);
  fs.rmSync(missingKey);
  const missingReport = audit(missing);
  assert.equal(missingReport.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(missingReport).manifest.fields.secret_key_regular_file, false);
  assert.equal(checksOf(missingReport).ciphertext.reason, 'secret_key_regular_file');
  assert.equal(checksOf(missingReport).permissions.ok, false);

  const wrongSha = copyOut('wrong-key-sha');
  const wrongShaKey = keyPathOf(wrongSha);
  fs.writeFileSync(wrongShaKey, Buffer.alloc(32, 7));
  fs.chmodSync(wrongShaKey, 0o600);
  const wrongShaReport = audit(wrongSha);
  assert.equal(wrongShaReport.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(wrongShaReport).manifest.fields.secret_key_sha256, false);
  assert.equal(checksOf(wrongShaReport).ciphertext.skipped, true);

  const wrongBytes = copyOut('wrong-key-bytes');
  const wrongBytesKey = keyPathOf(wrongBytes);
  fs.writeFileSync(wrongBytesKey, Buffer.alloc(31, 7));
  fs.chmodSync(wrongBytesKey, 0o600);
  const wrongBytesReport = audit(wrongBytes);
  assert.equal(wrongBytesReport.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(wrongBytesReport).manifest.fields.secret_key_bytes, false);

  const wrongMode = copyOut('wrong-key-mode');
  fs.chmodSync(keyPathOf(wrongMode), 0o644);
  const wrongModeReport = audit(wrongMode);
  assert.equal(wrongModeReport.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(wrongModeReport).manifest.fields.secret_key_mode, false);
  assert.equal(checksOf(wrongModeReport).ciphertext.skipped, true);
});

test('manifest 目录外默认拒绝，显式 allow 才放行', () => {
  const dir = copyOut('manifest-outside');
  const outside = path.join(ctx.root, 'outside-manifest.json');
  fs.copyFileSync(path.join(dir, 'manifest.json'), outside);
  fs.chmodSync(outside, 0o600);
  const options = {
    dbPath: path.join(dir, 'subdeck.db'),
    manifestPath: outside,
    outDir: dir,
    deps: DEPS,
  };
  const rejected = auditFixture(options) as AuditReport;
  assert.equal(rejected.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(rejected).manifest.fields.manifest_in_db_dir, false);
  const allowed = auditFixture({ ...options, allowManifestOutside: true }) as AuditReport;
  assert.equal(allowed.exit_code, EXIT_OK);
  assert.equal(checksOf(allowed).manifest.fields.manifest_in_db_dir, true);
});

test('manifest 指向源库/key 别名：拒绝覆盖，exit 2', () => {
  const sourceAlias = copyOut('source-alias');
  editManifest(sourceAlias, (manifest) => {
    manifest.source.file = manifest.output.db.file;
  });
  const sourceReport = audit(sourceAlias);
  assert.equal(sourceReport.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(sourceReport).manifest.fields.source_not_output, false);

  const keyAlias = copyOut('key-alias');
  editManifest(keyAlias, (manifest) => {
    manifest.output.secret_key.file = manifest.output.db.file;
  });
  const keyReport = audit(keyAlias);
  assert.equal(keyReport.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(keyReport).manifest.fields.secret_key_distinct, false);
});

test('manifest 或 DB 为符号链接：CLI exit 2 且只输出错误类别', () => {
  const manifestLink = copyOut('manifest-symlink');
  const manifestReal = path.join(manifestLink, 'manifest-real.json');
  fs.renameSync(path.join(manifestLink, 'manifest.json'), manifestReal);
  fs.symlinkSync(manifestReal, path.join(manifestLink, 'manifest.json'));
  const manifestRun = spawnSync(
    process.execPath,
    [AUDIT_SCRIPT, '--db', path.join(manifestLink, 'subdeck.db')],
    { encoding: 'utf8' },
  );
  assert.equal(manifestRun.status, EXIT_AUDIT);
  assert.equal(JSON.parse(manifestRun.stdout).error, 'manifest_symlink');

  const dbLink = copyOut('db-symlink');
  const dbReal = path.join(dbLink, 'subdeck-real.db');
  fs.renameSync(path.join(dbLink, 'subdeck.db'), dbReal);
  fs.symlinkSync(dbReal, path.join(dbLink, 'subdeck.db'));
  const dbRun = spawnSync(
    process.execPath,
    [AUDIT_SCRIPT, '--db', path.join(dbLink, 'subdeck.db')],
    { encoding: 'utf8' },
  );
  assert.equal(dbRun.status, EXIT_AUDIT);
  assert.equal(JSON.parse(dbRun.stdout).error, 'db_symlink');
});

test('P1 已知非敏感 JSON 键自由值：json_preserved_value exit 2，输出不含值', () => {
  const dir = copyOut('p1-json');
  mutate(dir, (db) => {
    db.prepare('UPDATE aggregates SET config = ? WHERE id = 2').run(
      JSON.stringify({ subscriptions: [], mode: 'AlicePrivate' }),
    );
  });
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.ok(categories(report).includes('json_preserved_value'));
  assert.ok(!JSON.stringify(report).includes('AlicePrivate'));
});

test('P1 保留列自由值：preserved_columns 违规 exit 2，输出不含值', () => {
  const dir = copyOut('p1-column');
  mutate(dir, (db) => {
    db.prepare("UPDATE settings SET key = 'AlicePrivate' WHERE key = 'log_retention_days'").run();
  });
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(report).preserved_columns.ok, false);
  assert.ok(
    checksOf(report).preserved_columns.violations.some(
      (item) => item.table === 'settings' && item.column === 'key',
    ),
  );
  assert.ok(!JSON.stringify(report).includes('AlicePrivate'));
});

test('Legado/TVBox 真实形状内容审计通过，未知键 exit 2', () => {
  const dir = copyOut('legado-tvbox');
  const legado = legadoShape();
  mutate(dir, (db) => {
    db.prepare("UPDATE resources SET kind = 'legado_book_source', content = ? WHERE id = 2").run(
      JSON.stringify(legado),
    );
    db.prepare('UPDATE resources SET content = ? WHERE id = 1').run(JSON.stringify(tvboxShape()));
  });
  refreshDbDigest(dir);
  const report = audit(dir);
  assert.equal(report.exit_code, EXIT_OK);
  assert.equal(checksOf(report).json_columns.ok, true);
  assert.equal(report.unknown_keys.length, 0);

  const unknownDir = copyOut('legado-unknown');
  mutate(unknownDir, (db) => {
    db.prepare("UPDATE resources SET kind = 'legado_book_source', content = ? WHERE id = 2").run(
      JSON.stringify({ ...legado, privateSourceField: 'AlicePrivate' }),
    );
  });
  const unknownReport = audit(unknownDir);
  assert.equal(unknownReport.exit_code, EXIT_AUDIT);
  assert.ok(unknownReport.unknown_keys.some((entry) => entry.key === 'privateSourceField'));
  assert.ok(!JSON.stringify(unknownReport).includes('AlicePrivate'));
});

test('只有脱敏库：可运行但证据缺失 exit 2；显式 manifest/库缺失 exit 1', () => {
  const dir = copyOut('no-manifest');
  fs.rmSync(path.join(dir, 'manifest.json'));
  const report = auditFixture({
    dbPath: path.join(dir, 'subdeck.db'),
    outDir: dir,
    deps: DEPS,
  }) as AuditReport;
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(report).manifest.fields.present, false);
  assert.equal(checksOf(report).manifest.binding_error, 'manifest_missing');
  assert.equal(checksOf(report).ciphertext.ok, false);
  assert.equal(checksOf(report).ciphertext.skipped, true);
  assert.equal(checksOf(report).ciphertext.reason, 'manifest_missing');
  assert.throws(() => auditFixture({ dbPath: path.join(dir, 'missing.db') }), /db_unreadable/);
  assert.throws(
    () =>
      auditFixture({
        dbPath: path.join(dir, 'subdeck.db'),
        manifestPath: path.join(dir, 'absent-manifest.json'),
      }),
    /manifest_unreadable/,
  );
});

test('CLI：参数错误 JSON 输出 exit 1；合规夹具 exit 0；违规 exit 2', (t: TestContext) => {
  if (spawnSync('git', ['--version']).status !== 0) {
    t.skip('git 不可用');
    return;
  }
  const missing = spawnSync(process.execPath, [AUDIT_SCRIPT, '--db'], { encoding: 'utf8' });
  assert.equal(missing.status, EXIT_USAGE);
  assert.equal(JSON.parse(missing.stdout).error, 'missing_db');
  const unknown = spawnSync(process.execPath, [AUDIT_SCRIPT, '--nope'], { encoding: 'utf8' });
  assert.equal(unknown.status, EXIT_USAGE);
  const repo = path.join(ctx.root, 'cli-repo');
  fs.mkdirSync(repo, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo }).status, 0);
  fs.writeFileSync(path.join(repo, '.gitignore'), '.testdata/\n');
  const out = path.join(repo, '.testdata');
  generateFixture({ source: ctx.source, out, quiet: true, logger: () => {} });
  const tmpDir = createTempDir('audit-tmp-');
  try {
    const env = { ...process.env, TMPDIR: tmpDir };
    const args = [AUDIT_SCRIPT, '--db', path.join(out, 'subdeck.db')];
    const ok = spawnSync(process.execPath, args, { cwd: repo, env, encoding: 'utf8' });
    assert.equal(ok.status, EXIT_OK, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).ok, true);
    const db = new Database(path.join(out, 'subdeck.db'));
    try {
      db.prepare(
        "UPDATE resources SET kind = 'raw', content = 'name: Alice Smith' WHERE id = 2",
      ).run();
    } finally {
      db.close();
    }
    const bad = spawnSync(process.execPath, args, { cwd: repo, env, encoding: 'utf8' });
    assert.equal(bad.status, EXIT_AUDIT);
    assert.equal(JSON.parse(bad.stdout).ok, false);
    assert.ok(!bad.stdout.includes('Alice'));
  } finally {
    cleanupTempDir(tmpDir, { prefix: 'audit-tmp-' } as CleanupOptions);
  }
});
