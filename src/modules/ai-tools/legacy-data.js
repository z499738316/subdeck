/*
 * 旧面向数据 provider：把 2.x 的 db/settings/logs/substore/aggregates/ai-gateway
 * 绑定成 AI 工具需要的 data 接口。只允许旧门面 service.js 与 data.js 的懒加载
 * 兜底使用；3.0 组合根注入自己的实现，不 import 本文件。
 */
import { findAggregateById, findAggregateBySlug, listAggregates } from '../../aggregates.js';
import { db, findResourceById, findResourceBySlug, getSetting, rowToResource } from '../../db.js';
import { flushAccessLogs } from '../../logs.js';
import { isSubStoreConfigured, listSubscriptionSummaries } from '../../substore.js';
import { testAiUpstream as testAiUpstreamCore, firstEnabledKey } from '../ai-gateway/service.js';
import { assertSubmittedResourceSlug, resourceSlugTaken } from '../slug/service.js';

function listResources({ kind = '', limit = 30 } = {}) {
  // 已合并进 AI 集群的旧资源只在归档列保留，列表/计数不再展示。
  const where = kind ? 'WHERE merged_into IS NULL AND kind = ?' : 'WHERE merged_into IS NULL';
  const whereParams = kind ? [kind] : [];
  const total =
    Number(db.prepare(`SELECT COUNT(*) AS n FROM resources ${where}`).get(...whereParams)?.n) || 0;
  const rows = db
    .prepare(`SELECT * FROM resources ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`)
    .all(...whereParams, limit);
  return { total, resources: rows.map(rowToResource) };
}

function listTvboxResources(limit) {
  return db
    .prepare(
      `SELECT id, name, slug, enabled, revision, content, updated_at
       FROM resources WHERE kind = 'tvbox_json'
       ORDER BY updated_at DESC, id DESC
       LIMIT ?`,
    )
    .all(limit);
}

async function listSubscriptions() {
  if (!isSubStoreConfigured()) return { configured: false };
  return listSubscriptionSummaries();
}

/** 与旧 src/modules/ai-gateway/service.js 的 testAiUpstream 包装同语义。 */
function testAiUpstream(options = {}) {
  return testAiUpstreamCore({
    ...options,
    resolveKey: options.resolveKey || ((id) => firstEnabledKey(id)),
  });
}

/** 旧实现数据接口；字段见 03 的 data 契约表。 */
export function createLegacyToolData() {
  return {
    db,
    findResourceById,
    findResourceBySlug,
    rowToResource,
    getSetting: (key, fallback = '') => getSetting(key, fallback),
    listSubscriptions,
    testAiUpstream: (options = {}) => testAiUpstream(options),
    assertSubmittedResourceSlug,
    resourceSlugTaken,
    flushAccessLogs,
    listResources,
    listTvboxResources,
    findAggregateById,
    findAggregateBySlug,
    listAggregates,
  };
}
