// precheck 路径全覆盖（AC-04 / 安全 prep T2-F6）：合成 4.x 库通过路径 + 7 条拒绝路径。
// 每条拒绝路径断言退出码语义（FixtureError.exitCode）、错误信息只含表/列/计数、输出目录不存在。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { FIXTURE_SCHEMA_PATH } from './fixtures/2.10.2/seed.ts';
import { initDb } from '../src/platform/db.js';
import { FixtureError, generateFixture } from '../tools/fixture-snapshot.ts';
import { auditFixture } from '../tools/fixture-audit.ts';
import { TABLE_NAMES, TOOL_VERSION, MASKING_RULES_VERSION } from '../tools/fixture/constants.ts';
import { countBusinessTables } from '../tools/fixture/verify.ts';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;

let ctx: SyntheticSource;

before(async () => {
  ctx = await createSyntheticSource();
});

after(() => ctx?.cleanup());

function copySource(name: string): string {
  const target = path.join(ctx.root, `${name}.db`);
  fs.copyFileSync(ctx.source, target);
  fs.chmodSync(target, 0o600);
  return target;
}

function openWritable(dbPath: string): Database {
  return new Database(dbPath);
}

/** gitignore 检查只对仓库内 .testdata 生效；临时输出目录按注入 deps 放行。 */
function auditOutput(out: string) {
  return auditFixture({
    dbPath: path.join(out, 'subdeck.db'),
    manifestPath: path.join(out, 'manifest.json'),
    deps: {
      gitIgnored: () => 0,
      gitStatusShort: () => '',
      listToolTmpDirs: () => [],
    },
  });
}

function expectRejected(source: string, out: string, matcher: RegExp) {
  assert.throws(
    () => generateFixture({ source, out, quiet: true, logger: () => {} }),
    (err: unknown) =>
      err instanceof FixtureError && err.exitCode === 1 && matcher.test(err.message),
  );
  assert.equal(fs.existsSync(out), false, '拒绝路径不得产生输出目录');
}

test('AC-04 通过路径：全链库生成成功、68 表、指标归零、manifest 版本正确', () => {
  const out = path.join(ctx.root, 'precheck-pass-out');
  const generated = generateFixture({ source: ctx.source, out, quiet: true, logger: () => {} });
  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const tables = countBusinessTables(output);
    assert.equal(tables.count, TABLE_NAMES.length);
    assert.deepEqual(tables.names, [...TABLE_NAMES].sort());
    assert.equal(generated.report.scan.hits, 0);
    assert.equal(generated.report.sensitive_equality_hits, 0);
    assert.equal(generated.report.undeclared_columns, 0);
    assert.equal(generated.report.undeclared_dirty_values, 0);
    assert.equal(generated.manifest.tool.version, TOOL_VERSION);
    assert.equal(generated.manifest.tool.masking_rules_version, MASKING_RULES_VERSION);
    assert.equal(
      generated.manifest.output.db.row_counts === undefined
        ? 0
        : Object.keys(generated.manifest.output.db.row_counts).length,
      TABLE_NAMES.length,
    );
  } finally {
    output.close();
  }
  const audit = auditOutput(out);
  assert.equal(audit.exit_code, 0, JSON.stringify(audit.violations).slice(0, 400));
});

test('AC-04 通过路径：整库无业务行（空态）同样生成成功', () => {
  const emptySource = path.join(ctx.root, 'precheck-empty.db');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-fixture-precheck-'));
  try {
    const { db, dbPath } = initDb({ dataDir });
    db.close();
    fs.copyFileSync(dbPath, emptySource);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const out = path.join(ctx.root, 'precheck-empty-out');
  const generated = generateFixture({ source: emptySource, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const tables = countBusinessTables(output);
    assert.equal(tables.count, TABLE_NAMES.length);
    // 迁移 017 预置 6 个内置 Agent（schema 自带行，非业务数据）；其余表空态为 0。
    for (const table of [...TABLE_NAMES].filter(
      (name) => name !== 'schema_migrations' && name !== 'ai_workbench_agents',
    )) {
      const row = output.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number };
      assert.equal(row.n, 0, `${table} 空态行数应为 0`);
    }
    const agents = output.prepare('SELECT COUNT(*) AS n FROM ai_workbench_agents').get() as {
      n: number;
    };
    assert.ok(agents.n >= 1, '迁移预置的内置 Agent 行保留');
  } finally {
    output.close();
  }
});

test('AC-04 拒绝路径 ①：2.10.2 的 41 表库被拒（表集合严格相等）', () => {
  const legacy = path.join(ctx.root, 'precheck-legacy.db');
  const db = new Database(legacy);
  db.exec(fs.readFileSync(FIXTURE_SCHEMA_PATH, 'utf8'));
  db.close();
  fs.chmodSync(legacy, 0o600);
  expectRejected(legacy, path.join(ctx.root, 'precheck-legacy-out'), /表数量或表名/);
});

test('AC-04 拒绝路径 ②：缺任一张链内表被拒', () => {
  const source = copySource('precheck-missing-table');
  const db = openWritable(source);
  // host_plugin_configs 无子表引用，可安全 DROP。
  db.exec('DROP TABLE host_plugin_configs');
  db.close();
  expectRejected(source, path.join(ctx.root, 'precheck-missing-table-out'), /表数量或表名/);
});

test('AC-04 拒绝路径 ③：多出链外表被拒', () => {
  const source = copySource('precheck-extra-table');
  const db = openWritable(source);
  db.exec('CREATE TABLE future_table (id INTEGER PRIMARY KEY)');
  db.close();
  expectRejected(source, path.join(ctx.root, 'precheck-extra-table-out'), /表数量或表名/);
});

test('AC-04 拒绝路径 ③b：表数相同但表名不同（换名）被拒', () => {
  const source = copySource('precheck-renamed-table');
  const db = openWritable(source);
  db.exec('ALTER TABLE host_plugin_configs RENAME TO host_plugin_config_renamed');
  db.close();
  expectRejected(source, path.join(ctx.root, 'precheck-renamed-table-out'), /表数量或表名/);
});

test('AC-04 拒绝路径 ④：缺列被拒（错误信息含表.列）', () => {
  const source = copySource('precheck-missing-column');
  const db = openWritable(source);
  db.exec('ALTER TABLE resources DROP COLUMN ai_model');
  db.close();
  expectRejected(source, path.join(ctx.root, 'precheck-missing-column-out'), /resources\.ai_model/);
});

test('AC-04 拒绝路径 ⑤：integrity_check 非 ok 被拒', () => {
  const source = copySource('precheck-corrupt');
  const db = openWritable(source);
  db.close();
  // 破坏：向 DB 头部写脏字节后再改回长度不变，保证 integrity_check 非 ok。
  const bytes = fs.readFileSync(source);
  bytes.fill(0x00, 100, 120);
  fs.writeFileSync(source, bytes);
  // 破坏后的库在 precheck（integrity_check）阶段被拒；底层报错可能是 malformed 或
  // integrity 非 ok 文案，语义一致：不生成输出目录。
  expectRejected(source, path.join(ctx.root, 'precheck-corrupt-out'), /integrity_check|malformed/);
});

test('AC-04 拒绝路径 ⑥：非空 WAL/SHM/journal 被拒', () => {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const source = copySource(`precheck-sidecar${suffix.replace(/[^a-z]/g, '')}`);
    fs.writeFileSync(`${source}${suffix}`, 'sidecar');
    expectRejected(
      source,
      path.join(ctx.root, `precheck-sidecar${suffix.replace(/[^a-z]/g, '')}-out`),
      /WAL\/SHM\/journal/,
    );
    fs.rmSync(`${source}${suffix}`, { force: true });
  }
});

test('AC-04 未声明列行为维持：清空并计数，不回退（fail-closed 不放宽）', () => {
  const source = copySource('precheck-undeclared');
  const db = openWritable(source);
  db.exec(
    "ALTER TABLE ai_workbench_proposals ADD COLUMN legacy_extra TEXT NOT NULL DEFAULT 'REAL_UNDECLARED'",
  );
  db.close();
  const out = path.join(ctx.root, 'precheck-undeclared-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.undeclared_columns, 1);
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.ok(
    (generated.manifest.masking.allowed_clears as Record<string, number>)[
      'ai_workbench_proposals.legacy_extra'
    ] >= 1,
  );
});
