import { db } from '../../db.js';

/** 轻量读取聚合行，避免 profile.js 反向依赖 aggregates.js 造成循环导入。 */
export function readAggregateRow(id) {
  const row = db
    .prepare(
      `SELECT id, slug, name, kind, config, enabled, access_token
         FROM aggregates WHERE id = ?`,
    )
    .get(Number(id));
  if (!row) return null;
  let config = {};
  try {
    const parsed = JSON.parse(row.config || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed;
  } catch {
    /* 旧数据损坏时按空配置处理 */
  }
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind: row.kind || 'substore',
    config,
    enabled: Boolean(row.enabled),
    accessToken: row.access_token || '',
  };
}
