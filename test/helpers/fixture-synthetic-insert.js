// 合成夹具 SQL 插入小工具，供 synthetic 数据模块复用。
export function q(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function insert(db, table, row) {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${q(table)} (${columns.map(q).join(',')}) VALUES (${columns
    .map(() => '?')
    .join(',')})`;
  db.prepare(sql).run(...Object.values(row));
}
