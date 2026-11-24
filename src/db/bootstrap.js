/*
 * db 启动包装与迁移调用（S6-6b-1，自 src/db.js 迁入）。
 *
 * 保持原求值顺序：connection（建库/schema）→ migrations → ai-model-types →
 * ai-mapping → migrateAiModelTypes 包装定义 → 模块求值期一次 runMigrations。
 * 经 src/db.js 副作用 import + re-export 暴露；src/db/ 是私有目录，业务模块只能
 * 通过 src/db.js 门面取符号。
 */
import { dbLogger } from './connection.js';
import { runMigrations } from './migrations/index.js';
import { migrateAiModelTypes as migrateAiModelTypesWithParser } from './migrations/ai-model-types.js';
import { parseAiEndpointList } from './ai-mapping.js';

export function migrateAiModelTypes({ logger = dbLogger } = {}) {
  return migrateAiModelTypesWithParser({ logger, parseAiEndpointList });
}

const DB_BOOT_DEPS = Object.freeze({ parseAiEndpointList });
runMigrations(DB_BOOT_DEPS);
