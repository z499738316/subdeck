import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { buildQueryDefinitions, parseBenchArgs } from '../scripts/perf-query-bench.mjs';
import {
  ACCESS_LOG_COLUMNS,
  SYNTHETIC_KIND_DISTRIBUTION,
  SYNTHETIC_ROWS,
  accessLogIndexXInfo,
  buildKindPlan,
  installLegacyAccessLogIndexes,
  insertSyntheticAccessLogs,
  readKindDistribution,
  scaledDistribution,
  sortIndexesUpgraded,
  sortableDistribution,
  verifyKindDistribution,
} from '../scripts/lib/perf-synthetic-data.js';

/*
 * S6-Opt-3 基准脚本纯函数/小夹具单测：不跑 245k 全量（由 scripts/perf-query-bench.mjs 人工执行），
 * 不联网、不启动服务；合成库只落在 mkdtemp 临时目录，用后删除。
 */
const ACCESS_LOGS_DDL = `
  CREATE TABLE access_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ${ACCESS_LOG_COLUMNS.map((column) => `${column} ${columnType(column)}`).join(',\n    ')}
  );
  CREATE INDEX idx_access_logs_created ON access_logs(created_at DESC, id DESC);
  CREATE INDEX idx_access_logs_kind_created ON access_logs(kind, created_at DESC, id DESC);
  CREATE INDEX idx_access_logs_target_created ON access_logs(target_type, target_id, created_at DESC, id DESC);
  CREATE INDEX idx_access_logs_kind_model ON access_logs(kind, model);
`;

function columnType(column) {
  if (column === 'target_id') return 'INTEGER';
  if (
    [
      'status',
      'bytes',
      'duration_ms',
      'input_tokens',
      'output_tokens',
      'is_stream',
      'first_byte_ms',
    ].includes(column)
  ) {
    return 'INTEGER NOT NULL DEFAULT 0';
  }
  if (column === 'created_at' || column === 'kind' || column === 'target_type')
    return 'TEXT NOT NULL';
  if (column === 'detail') return "TEXT NOT NULL DEFAULT '{}'";
  return "TEXT NOT NULL DEFAULT ''";
}

function withTempDb(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-query-bench-test-'));
  const db = new Database(path.join(dir, 'subdeck.db'));
  try {
    db.exec(ACCESS_LOGS_DDL);
    return run({ dir, db });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function rowDigest(db) {
  return JSON.stringify(
    db
      .prepare(
        `SELECT created_at, kind, target_type, target_id, target_name, slug, path, status,
                bytes, duration_ms, model, is_stream, first_byte_ms, detail
           FROM access_logs ORDER BY id`,
      )
      .all(),
  );
}

test('kind 分布：默认值与生产一致，缩放后总数精确', () => {
  assert.deepEqual(
    buildKindPlan(SYNTHETIC_ROWS).distribution,
    SYNTHETIC_KIND_DISTRIBUTION.map((item) => ({ ...item })),
  );
  for (const rows of [1_000, 2_000, 12_345, 245_088]) {
    const distribution = scaledDistribution(rows);
    assert.equal(
      distribution.reduce((sum, item) => sum + item.count, 0),
      rows,
      `rows=${rows}`,
    );
  }
});

test('合成数据确定性：同参数重建行内容与分布一致', () => {
  withTempDb(({ db }) => {
    const planA = insertSyntheticAccessLogs(db, { rows: 2_000 });
    verifyKindDistribution(db, planA);
    const digestA = rowDigest(db);
    db.exec('DELETE FROM access_logs');
    const planB = insertSyntheticAccessLogs(db, { rows: 2_000 });
    verifyKindDistribution(db, planB);
    assert.equal(rowDigest(db), digestA);
    assert.deepEqual(
      readKindDistribution(db),
      sortableDistribution(planA).map((item) => ({ kind: item.kind, count: item.count })),
    );
    db.exec('DELETE FROM access_logs');
    const planC = insertSyntheticAccessLogs(db, { rows: 2_000, seed: 7 });
    assert.deepEqual(sortableDistribution(planC), sortableDistribution(planA));
    assert.notEqual(rowDigest(db), digestA, '不同 seed 应改变行顺序/内容');
  });
});

test('合成数据只用保留/示例标识与 TEST-NET 地址', () => {
  withTempDb(({ db }) => {
    insertSyntheticAccessLogs(db, { rows: 300 });
    const values = db
      .prepare(
        `SELECT DISTINCT ip, user_agent, slug, target_name FROM access_logs
          UNION SELECT detail, '', '', '' FROM access_logs`,
      )
      .all();
    const text = JSON.stringify(values);
    assert.ok(!text.includes('/data/'), '不得包含真实数据目录');
    assert.ok(!text.includes('/tmp/'), '不得包含临时绝对路径');
    const ips = db
      .prepare('SELECT DISTINCT ip FROM access_logs')
      .all()
      .map((row) => row.ip);
    for (const ip of ips) assert.match(ip, /^192\.0\.2\.\d+$/);
    const names = db.prepare('SELECT DISTINCT target_name, slug FROM access_logs').all();
    for (const row of names) {
      assert.match(row.target_name, /^synthetic-target-/);
      assert.match(row.slug, /^synthetic-/);
    }
    const agents = db.prepare('SELECT DISTINCT user_agent FROM access_logs').all();
    for (const row of agents) assert.equal(row.user_agent, 'synthetic-agent/1.0');
  });
});

test('parseBenchArgs 默认值、边界与非法参数', () => {
  assert.deepEqual(parseBenchArgs([]), {
    rows: 245_088,
    runs: 30,
    warmup: 3,
    seed: 20_261_125,
    writeRuns: 3,
    writeRows: 10_000,
  });
  assert.equal(parseBenchArgs(['--rows', '1000', '--runs', '10', '--warmup', '1']).runs, 10);
  assert.equal(parseBenchArgs(['--write-runs', '5', '--write-rows', '2000']).writeRuns, 5);
  for (const argv of [
    ['--rows', '999'],
    ['--rows', '300001'],
    ['--runs', '9'],
    ['--warmup', '0'],
    ['--wat', '1'],
    ['--rows'],
  ]) {
    assert.throws(() => parseBenchArgs(argv), /用法：/);
  }
});

test('Q1–Q7 查询形状与生产排序口径一致', () => {
  const definitions = buildQueryDefinitions({ now: Date.parse('2026-11-25T00:00:00.000Z') });
  const byId = new Map(definitions.map((item) => [item.id, item]));
  for (const id of ['Q1', 'Q2', 'Q3', 'Q7']) {
    assert.match(byId.get(id).sql, /ORDER BY created_at DESC, id DESC/);
  }
  assert.match(byId.get('Q4').sql, /^SELECT COUNT\(\*\) AS n FROM access_logs WHERE kind = \?/);
  assert.match(byId.get('Q5').sql, /COUNT\(DISTINCT target_type/);
  assert.match(byId.get('Q6').sql, /kind = 'ai'/);
  assert.match(byId.get('A2').sql, /COUNT\(\*\) OVER\(\) AS total/);
  for (const id of ['Q1', 'Q2', 'Q3', 'Q7']) assert.equal(byId.get(id).params.length > 0, true);
  assert.deepEqual(byId.get('Q7').params, ['ai_model', 1]);
});

test('旧索引判定：迁移前 false、新定义 true', () => {
  withTempDb(({ db }) => {
    assert.equal(sortIndexesUpgraded(db), true);
    assert.deepEqual(accessLogIndexXInfo(db, 'idx_access_logs_target_created'), [
      { name: 'target_type', desc: false },
      { name: 'target_id', desc: false },
      { name: 'created_at', desc: true },
      { name: 'id', desc: true },
    ]);
    installLegacyAccessLogIndexes(db);
    assert.equal(sortIndexesUpgraded(db), false);
    for (const name of ['idx_access_logs_created', 'idx_access_logs_kind_created']) {
      assert.notEqual(accessLogIndexXInfo(db, name).at(-1).name, 'id');
    }
  });
});
