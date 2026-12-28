/*
 * 迁移 020 演练（Phase 2 批 2，T6-06 / T-N-05）：投递记录表。空库全链、CHECK 反例
 *（status / attempts）、FK CASCADE 实测、幂等；一律临时 DATA_DIR（700），不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { FULL_CHAIN_TABLE_COUNT, MIGRATION_LATEST } from './helpers/structure-baseline.ts';

type Db = ReturnType<typeof initDb>['db'];

const NEW_TABLE = 'ai_trigger_delivery_records';
const MIGRATION_FILE = new URL(
  '../src/platform/migrations/sql/020_ai_trigger_delivery_records.sql',
  import.meta.url,
);

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mig020-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 打开迁移演练临时库（用例结束后删除目录）。 */
function openMigrationDb(t: { after(fn: () => unknown): unknown }): { db: Db; close: () => void } {
  const opened = initDb({ dataDir: tempDataDir(t) }) as unknown as { db: Db };
  return { db: opened.db, close: () => opened.db.close() };
}

function insertRun(db: Db, id: number, now = 1000): void {
  db.prepare(
    "INSERT INTO ai_workbench_runs (conversation_id, input, status, started_by, created_at) VALUES (NULL, '投递演练', 'completed', 'system', ?)",
  ).run(now);
  void id;
}

test('迁移 020：空库全链应用到位、新表与两索引存在、表数与基线一致', (t) => {
  const dataDir = tempDataDir(t);
  const { db, applied } = initDb({ dataDir }) as unknown as {
    db: Db;
    applied: Array<{ version: string }>;
  };
  assert.equal(applied.at(-1)?.version, MIGRATION_LATEST);
  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
  assert.ok(tables.includes(NEW_TABLE), '投递记录表存在');
  const indexes = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_ai_trigger%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
  assert.deepEqual(indexes.sort(), [
    'idx_ai_trigger_delivery_records_run',
    'idx_ai_trigger_delivery_records_trigger',
  ]);
  assert.equal(
    (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .get() as { n: number }
    ).n,
    FULL_CHAIN_TABLE_COUNT,
  );
});

test('迁移 020：写入读取、CHECK 反例（status / attempts 越界）、skipped attempts=0 允许', (t) => {
  const { db, close } = openMigrationDb(t);
  insertRun(db, 1);
  db.prepare(
    `INSERT INTO ${NEW_TABLE} (run_id, trigger_id, channel_id, status, attempts, error_kind, created_at)
     VALUES (1, 7, 2, 'success', 1, '', 1000)`,
  ).run();
  const row = db.prepare(`SELECT * FROM ${NEW_TABLE} WHERE run_id = 1`).get() as Record<
    string,
    unknown
  >;
  assert.equal(row.trigger_id, 7);
  assert.equal(row.status, 'success');
  const reject = (values: string, label: string): void => {
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO ${NEW_TABLE} (run_id, trigger_id, channel_id, status, attempts, error_kind, created_at) VALUES ${values}`,
          )
          .run(),
      /CHECK constraint failed/,
      label,
    );
  };
  reject("(1, 7, 2, 'sent', 1, '', 1000)", 'status 枚举外拒绝');
  reject("(1, 7, 2, 'success', 4, '', 1000)", 'attempts > 3 拒绝');
  reject("(1, 7, 2, 'success', -1, '', 1000)", 'attempts < 0 拒绝');
  // skipped 允许 attempts=0（队列满未尝试）。
  db.prepare(
    `INSERT INTO ${NEW_TABLE} (run_id, trigger_id, channel_id, status, attempts, error_kind, created_at) VALUES (1, 7, 2, 'skipped', 0, 'queue_full', 1000)`,
  ).run();
  close();
});

test('迁移 020：FK CASCADE 实测（运行删除级联清除）、重开库幂等', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir }) as unknown as { db: Db; applied: Array<{ version: string }> };
  const db = first.db;
  insertRun(db, 1);
  db.prepare(
    `INSERT INTO ${NEW_TABLE} (run_id, trigger_id, channel_id, status, attempts, error_kind, created_at)
     VALUES (1, 7, 2, 'success', 1, '', 1000)`,
  ).run();
  // FK CASCADE：运行行删除 → 投递记录随之删除。
  db.prepare('DELETE FROM ai_workbench_runs WHERE created_at = 1000').run();
  assert.equal(
    (db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
    0,
    '运行删除级联清除投递记录',
  );
  db.close();
  const second = initDb({ dataDir }) as unknown as { applied: Array<{ version: string }> };
  assert.equal(second.applied.length, 0, '重开库零新应用');
});

test('迁移 020：文件卫生——外键显式 ON DELETE CASCADE、无 IF NOT EXISTS / CASE…END、无按前缀通配', () => {
  const sql = fs.readFileSync(MIGRATION_FILE, 'utf8');
  assert.match(sql, /REFERENCES ai_workbench_runs\(id\) ON DELETE CASCADE/);
  assert.ok(!/IF NOT EXISTS/i.test(sql), '无 IF NOT EXISTS');
  assert.ok(!/CASE[\s\S]*END/i.test(sql.replace(/--.*$/gm, '')), '无 CASE…END');
  assert.ok(!/ai_%/i.test(sql), '无按前缀通配');
  // 隐私口径：不保存标题 / 正文 / 诊断摘要 / 提示词（列清单逐字断言）。
  assert.ok(!/title|body|summary|prompt/i.test(sql.replace(/^--.*$/gm, '')), '无正文类列');
});
