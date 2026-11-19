import { db, dbLogger } from '../connection.js';

/*
 * 1.9.10/1.9.11 的订阅卡片链接按钮会自动创建「订阅名 · 订阅链接」聚合。
 * 这些记录现在改为隐藏的单订阅链接，不再出现在聚合配置列表里；保留原
 * slug 以确保已经分发出去的公开链接继续可用。
 */
export function migrateAutoSubscriptionLinks() {
  const rows = db
    .prepare(
      `SELECT id, config FROM aggregates
        WHERE kind = 'substore' AND hidden = 0 AND name LIKE '% · 订阅链接'`,
    )
    .all();
  const hide = db.prepare('UPDATE aggregates SET hidden = 1 WHERE id = ?');
  let migrated = 0;
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const subscriptions = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (subscriptions.length !== 1) continue;
    hide.run(row.id);
    migrated += 1;
  }
  if (migrated) {
    dbLogger.info('已将自动订阅链接标记为隐藏聚合', { migrated });
  }
}
