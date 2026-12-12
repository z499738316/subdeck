// 合成夹具 SQL 插入小工具，供 synthetic 数据模块复用。
import type { Database } from 'node:sqlite';

type FixtureSqlValue = null | number | bigint | string;
type FixtureRow = Record<string, FixtureSqlValue>;

export function q(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function insert(db: Database, table: string, row: FixtureRow): void {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${q(table)} (${columns.map(q).join(',')}) VALUES (${columns
    .map(() => '?')
    .join(',')})`;
  db.prepare(sql).run(...Object.values(row));
}
