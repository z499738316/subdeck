/**
 * 数据库门面（S6-6b-1）：本文件是 src/db/ 私有目录的唯一入口，只做 re-export；
 * 启动装配（migrateAiModelTypes 包装 + runMigrations）移入 src/db/bootstrap.js，
 * 并由最后一个 re-export 保证「其他 db 子模块 → bootstrap 求值 → runMigrations」的顺序不变。
 */
export { DB_PATH, db } from './db/connection.js';
export { MCP_SCHEMA_VERSION, MCP_TABLES } from './db/migrations/mcp-schema.js';
export { migrateAiEndpoints } from './db/migrations/ai-endpoints.js';
export { migrateTtsResources } from './db/migrations/tts-resources.js';
export {
  getSetting,
  setSetting,
  deleteSetting,
  listSubscriptionStates,
  isSubscriptionEnabled,
  setSubscriptionEnabled,
  deleteSubscriptionState,
  renameSubscriptionState,
  getSubscriptionAccessToken,
  hasSubscriptionAccessToken,
  setSubscriptionAccessToken,
  deleteSubscriptionAccessToken,
  renameSubscriptionAccessToken,
} from './db/settings-store.js';
export { rowToResource } from './db/ai-mapping.js';
export {
  listResourceRows,
  listResourcesByKind,
  findResourceById,
  findResourceRowById,
  findResourceBySlug,
  insertResource,
  updateResource,
  deleteResource,
  updateResourceAiBudget,
  updateResourceAiKeyStrategy,
  updateResourceTvboxTemplates,
} from './db/resources.js';
export {
  listResourcesDueForSync,
  applyResourceSync,
  markResourceSyncChecked,
  recordResourceSyncFailure,
} from './db/resource-sync.js';
export {
  findLatestAggregateVersionRow,
  findAggregateVersionRowByHash,
  insertAggregateVersionRow,
  countAggregateVersionRows,
  listAggregateVersionRows,
  findAggregateVersionRow,
  listAggregateVersionRowsForDiff,
  listAggregateVersionRowsForCleanup,
  deleteAggregateVersionRowsByIds,
  listAggregateVersionAggregateIds,
} from './db/aggregate-versions.js';
export {
  listAggregateRows,
  findAggregateRowById,
  findAggregateRowBySlug,
  findAggregateRowBySlugAndKind,
  insertAggregateRow,
  updateAggregateRow,
  deleteAggregateRow,
  listEnabledExpiringAggregateRows,
  disableExpiredAggregateRow,
} from './db/aggregates.js';
export {
  readSubscriptionContentCacheRow,
  writeSubscriptionContentCacheRow,
  markSubscriptionContentCacheFailure,
  listSubscriptionContentCacheInfo,
  deleteSubscriptionContentCacheRows,
  countSubscriptionContentCacheRows,
  deleteAllSubscriptionContentCacheRows,
} from './db/subscription-content-cache.js';
export { migrateAiModelTypes } from './db/bootstrap.js';
