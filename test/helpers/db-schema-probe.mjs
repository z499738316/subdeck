/**
 * 测试辅助：在独立进程中加载一次 src/db.js（触发建表与迁移），
 * 然后把表名与列名以 JSON 输出到 stdout。
 *
 * 用法：DATA_DIR=<临时目录> node test/helpers/db-schema-probe.mjs
 * 只用于迁移测试；不写入仓库 data/。
 */
import { db } from '../../src/db.js';

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((row) => row.name);

const columns = {};
for (const table of tables) {
  columns[table] = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

const indexes = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((row) => row.name);

process.stdout.write(`${JSON.stringify({ tables, columns, indexes })}\n`);
