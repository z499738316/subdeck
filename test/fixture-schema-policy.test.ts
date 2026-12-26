// B4 返工：schema/矩阵双向对齐、源库缺列拒绝、未声明列 fail-closed、JSON 解析失败最小化。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { FixtureError, generateFixture } from '../tools/fixture-snapshot.ts';
import {
  assertMatrixCoverage,
  assertSourceSchema,
  clearValueForColumn,
} from '../tools/fixture/column-policy.ts';
import { EXPECTED_COLUMNS } from '../tools/fixture/schema-columns.ts';
import { TABLE_NAMES } from '../tools/fixture/constants.ts';
import { tableColumns } from '../tools/fixture/scan.ts';
import { collectRowCounts } from '../tools/fixture/verify.ts';
import { countSensitiveEquality } from '../tools/fixture/sensitive-equality.ts';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;

let ctx: SyntheticSource;

before(async () => {
  ctx = await createSyntheticSource();
});

after(() => ctx?.cleanup());

function copySource(name: string) {
  const target = path.join(ctx.root, `${name}.db`);
  fs.copyFileSync(ctx.source, target);
  fs.chmodSync(target, 0o600);
  return target;
}

function open(dbPath: string, options: { readOnly?: boolean } = {}) {
  return new Database(dbPath, options);
}

function corruptJsonColumn(db: Database, table: string, column: string, id: number | null) {
  const sql =
    id === null
      ? `UPDATE ${table} SET ${column} = 'not-json'`
      : `UPDATE ${table} SET ${column} = 'not-json' WHERE id = ${id}`;
  assert.ok(db.prepare(sql).run().changes >= 1, `${table}.${column} 未更新`);
}

function assertJsonColumnsMinimized(output: Database) {
  const aggregateRow = output.prepare('SELECT config FROM aggregates WHERE id = 1').get();
  assert.ok(aggregateRow);
  assert.equal(aggregateRow.config, '{}');
  const versionRow = output
    .prepare('SELECT config_json FROM aggregate_versions WHERE id = 1')
    .get();
  assert.ok(versionRow);
  assert.equal(versionRow.config_json, '{}');
  const cache = output.prepare('SELECT tools_json, tool_count FROM mcp_tool_cache').get();
  assert.ok(cache);
  assert.equal(cache.tools_json, '[]');
  assert.equal(cache.tool_count, 0);
  const runRow = output.prepare('SELECT scope_names FROM book_source_check_runs').get();
  assert.ok(runRow);
  assert.equal(runRow.scope_names, '[]');
  const limitsRow = output.prepare('SELECT ai_limits FROM resources WHERE id = 1').get();
  assert.ok(limitsRow);
  assert.equal(limitsRow.ai_limits, '{}');
  const logRow = output.prepare('SELECT detail FROM access_logs').get();
  assert.ok(logRow);
  assert.equal(logRow.detail, '{}');
  for (const row of output.prepare('SELECT detail FROM audit_logs').all())
    assert.equal(row.detail, '{}');
}

test('B4 矩阵与当前 schema 双向对齐（含返工新增列）', () => {
  assert.equal(assertMatrixCoverage(), true);
  for (const table of TABLE_NAMES)
    assert.ok(Array.isArray(EXPECTED_COLUMNS[table as keyof typeof EXPECTED_COLUMNS]), table);
  const required = {
    resources: ['ai_model'],
    // 旧锚点 aggregates.cached_at（3.0 已删列）→ 新锚点 aggregates.access_keys_migrated。
    aggregates: ['options', 'rule_policies', 'access_keys_migrated'],
    aggregate_versions: ['content_bytes', 'config_json'],
    tvbox_checks: ['run_id'],
    mcp_tool_cache: ['tool_count', 'tools_json'],
    schema_migrations: ['version', 'name', 'checksum', 'applied_at'],
    app_meta: ['key', 'value'],
    ai_workbench_proposals: ['target_id'],
  };
  for (const [table, columns] of Object.entries(required)) {
    for (const column of columns)
      assert.ok(
        EXPECTED_COLUMNS[table as keyof typeof EXPECTED_COLUMNS].includes(column),
        `${table}.${column}`,
      );
  }
  const db = open(ctx.source, { readOnly: true });
  try {
    for (const table of TABLE_NAMES) {
      assert.deepEqual(
        [...tableColumns(db, table)].sort(),
        [...EXPECTED_COLUMNS[table as keyof typeof EXPECTED_COLUMNS]].sort(),
        `运行时 schema 与矩阵不一致：${table}`,
      );
    }
  } finally {
    db.close();
  }
});

test('B4 源库缺列直接拒绝，不生成输出', () => {
  const source = copySource('missing-column');
  const db = open(source);
  db.exec('ALTER TABLE resources DROP COLUMN ai_model');
  db.close();
  const readOnly = open(source, { readOnly: true });
  assert.throws(() => assertSourceSchema(readOnly, tableColumns), /resources\.ai_model/);
  readOnly.close();
  const out = path.join(ctx.root, 'missing-column-out');
  assert.throws(
    () => generateFixture({ source, out, quiet: true, logger: () => {} }),
    (err) =>
      err instanceof FixtureError && err.exitCode === 1 && /resources\.ai_model/.test(err.message),
  );
  assert.equal(fs.existsSync(out), false);
});

test('B4 未声明列 fail-closed 清空、计数并写入 manifest', () => {
  const source = copySource('undeclared-column');
  const db = open(source);
  db.exec("ALTER TABLE resources ADD COLUMN legacy_secret TEXT NOT NULL DEFAULT 'REAL_UNDECLARED'");
  db.close();
  const out = path.join(ctx.root, 'undeclared-column-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.equal(generated.report.undeclared_columns, 1);
  assert.equal(generated.report.undeclared_dirty_values, 0);
  assert.ok(generated.manifest.masking.allowed_clears['resources.legacy_secret'] >= 1);
  const notes = (
    generated.manifest.masking.tables as Record<string, { notes: string[] }>
  ).resources.notes.join('\n');
  assert.match(notes, /未声明列 legacy_secret 已清空/);
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const rows = output.prepare('SELECT legacy_secret AS value FROM resources').all();
    assert.equal(rows.length, 2);
    for (const row of rows)
      assert.equal(row.value, clearValueForColumn({ notnull: 1, type: 'TEXT' }));
  } finally {
    output.close();
  }
});

test('B4 JSON 解析失败统一最小化并记录 allowed_clears', () => {
  const source = copySource('bad-json');
  const db = open(source);
  const updates: Array<[string, string, number | null]> = [
    ['aggregates', 'config', 1],
    ['aggregate_versions', 'config_json', 1],
    ['mcp_tool_cache', 'tools_json', null],
    ['book_source_check_runs', 'scope_names', null],
    ['resources', 'ai_limits', 1],
    ['access_logs', 'detail', null],
    ['audit_logs', 'detail', null],
  ];
  for (const [table, column, id] of updates) corruptJsonColumn(db, table, column, id);
  const sourceCounts = collectRowCounts(db);
  db.close();
  const out = path.join(ctx.root, 'bad-json-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.deepEqual(generated.report.row_counts, sourceCounts);
  const allowed = generated.manifest.masking.allowed_clears;
  for (const key of [
    'aggregates.config',
    'aggregate_versions.config_json',
    'mcp_tool_cache.tools_json',
    'book_source_check_runs.scope_names',
    'resources.ai_limits',
    'access_logs.detail',
    'audit_logs.detail',
  ]) {
    assert.ok(allowed[key] >= 1, `缺少 allowed_clear：${key}`);
  }
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    assertJsonColumnsMinimized(output);
  } finally {
    output.close();
  }
});

test('非阻断：detail 未知键统一映射，query 非对象转 {} 且不残留原值', () => {
  const source = copySource('detail-unknown');
  const db = open(source);
  db.prepare('UPDATE audit_logs SET detail = ? WHERE id = 1').run(
    JSON.stringify({
      mystery_field: 'REAL_DETAIL_VALUE',
      query: 'token=REAL_QUERY_VALUE',
      nested: { unknown_nested: 'REAL_NESTED_VALUE' },
    }),
  );
  db.close();
  const out = path.join(ctx.root, 'detail-unknown-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const detail = JSON.parse(
      (output.prepare('SELECT detail FROM audit_logs WHERE id = 1').get() as { detail: string })
        .detail,
    );
    assert.match(detail.mystery_field, /^Fixture-/);
    assert.deepEqual(detail.query, {});
    assert.match(detail.nested.unknown_nested, /^Fixture-/);
    assert.ok(generated.manifest.masking.allowed_clears['json.query'] > 0);
    const text = JSON.stringify(detail);
    for (const marker of ['REAL_DETAIL_VALUE', 'REAL_QUERY_VALUE', 'REAL_NESTED_VALUE']) {
      assert.ok(!text.includes(marker), marker);
    }
  } finally {
    output.close();
  }
});

test('B4 源敏感值出现在保留列时被残留检查发现，且报告只含表/列/计数', () => {
  const source = copySource('leak-source');
  const db = open(source);
  // 旧锚点 resources.access_token（3.0 已删列）→ 新锚点 aggregates.access_token。
  const tokenRow = db.prepare('SELECT access_token FROM aggregates WHERE id = 2').get();
  assert.ok(tokenRow);
  assert.equal(tokenRow.access_token, 'REAL_HIDDEN_AGG_TOKEN');
  db.prepare("UPDATE resources SET behavior = 'REAL_HIDDEN_AGG_TOKEN' WHERE id = 1").run();
  db.close();
  const out = path.join(ctx.root, 'leak-out');
  assert.throws(
    () => generateFixture({ source, out, quiet: true, logger: () => {} }),
    (err) =>
      err instanceof FixtureError &&
      err.exitCode === 3 &&
      /源敏感值残留命中非 0/.test(err.message) &&
      !err.message.includes('REAL_ACCESS_TOKEN'),
  );
  assert.equal(fs.existsSync(out), false);
  const sourceDb = open(source, { readOnly: true });
  const validOut = path.join(ctx.root, 'leak-valid-out');
  generateFixture({ source: ctx.source, out: validOut, quiet: true, logger: () => {} });
  const output = open(path.join(validOut, 'subdeck.db'));
  try {
    output.prepare("UPDATE resources SET behavior = 'REAL_HIDDEN_AGG_TOKEN' WHERE id = 1").run();
    const equality = countSensitiveEquality(sourceDb, output);
    assert.ok(equality.hits >= 1);
    const hit = equality.columns.find(
      (entry) => entry.table === 'resources' && entry.column === 'behavior',
    );
    assert.ok(hit, '残留列未被识别');
    assert.equal(hit.count, 1);
    assert.ok(!JSON.stringify(equality).includes('REAL_ACCESS_TOKEN'));
  } finally {
    output.close();
    sourceDb.close();
  }
});

test('B4 清理未声明列时继承 NOT NULL 默认值语义', () => {
  assert.equal(clearValueForColumn({ notnull: 1, type: 'TEXT' }), '');
  assert.equal(clearValueForColumn({ notnull: 1, type: 'INTEGER' }), 0);
  assert.equal(clearValueForColumn({ notnull: 0, type: 'TEXT' }), null);
  const blob = clearValueForColumn({ notnull: 1, type: 'BLOB' });
  assert.ok(Buffer.isBuffer(blob) && blob.length === 0);
});
