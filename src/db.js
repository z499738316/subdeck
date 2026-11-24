import { dbLogger } from './db/connection.js';
import { runMigrations } from './db/migrations/index.js';
import { migrateAiModelTypes as migrateAiModelTypesWithParser } from './db/migrations/ai-model-types.js';
import { parseAiEndpointList } from './db/ai-mapping.js';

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

export function migrateAiModelTypes({ logger = dbLogger } = {}) {
  return migrateAiModelTypesWithParser({ logger, parseAiEndpointList });
}

const DB_BOOT_DEPS = Object.freeze({ parseAiEndpointList });
runMigrations(DB_BOOT_DEPS);
