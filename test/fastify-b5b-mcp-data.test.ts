/*
 * B5b-AC-08 数据适配：3.0 baseline 结构、内置 Profile 播种（2.10.2 迁移用例随迁移 CLI 移除）。
 * 临时 DATA_DIR；不访问外网；不读写仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { initDb } from '../src/platform/db.js';
import { FULL_CHAIN_TABLE_COUNT } from './helpers/structure-baseline.ts';

// 3.0 baseline 的 9 张 mcp 表与列数（PRAGMA table_info 口径）。
const MCP_TABLE_COLUMNS = Object.freeze({
  mcp_servers: 16,
  mcp_profiles: 7,
  mcp_profile_tools: 3,
  mcp_tool_prefs: 4,
  mcp_tokens: 15,
  mcp_aggregations: 9,
  mcp_aggregation_versions: 11,
  mcp_aggregation_servers: 14,
  mcp_aggregation_tools: 4,
  mcp_tool_cache: 6,
});

// 2.10.2 → 3.0 的 8 张 mcp copy 表（mcp_tool_cache 属派生表，迁移后重置为 0 行）。
// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function makeTempDir(t: TestContext, prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listTables(db: Database): string[] {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
}

function requireRow(db: Database, sql: string, ...params: SQLInputValue[]) {
  const row = db.prepare(sql).get(...params);
  if (row === undefined) throw new Error(`查询无结果行：${sql}`);
  return row;
}

function tableColumns(db: Database, table: string): string[] {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => String(row.name));
}

test('B5b-AC-08：3.0 baseline 57 表、10 张 mcp 表列数与 integrity_check', (t: TestContext) => {
  const dir = makeTempDir(t, 'subdeck-b5b-data-baseline-');
  const { db } = initDb({ dataDir: dir });
  try {
    const tables = listTables(db);
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT);
    assert.ok(tables.includes('schema_migrations'), '缺少 schema_migrations');
    // 无新增 mcp 功能表：集合与 9 张清单完全一致；
    // 4.5.0 的 mcp_aggregate_expiry_notice_state 是通知去重状态表，不计入 mcp 功能表。
    assert.deepEqual(
      tables.filter(
        (name) => name.startsWith('mcp_') && name !== 'mcp_aggregate_expiry_notice_state',
      ),
      Object.keys(MCP_TABLE_COLUMNS).sort(),
    );
    for (const [table, expected] of Object.entries(MCP_TABLE_COLUMNS)) {
      assert.equal(tableColumns(db, table).length, expected, table);
    }
    assert.equal(requireRow(db, 'PRAGMA integrity_check').integrity_check, 'ok');
  } finally {
    db.close();
  }
});
