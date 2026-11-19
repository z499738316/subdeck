import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { DATA_DIR } from '../infra/paths.js';
import { moduleLogger } from '../infra/logger.js';
import { MAIN_SCHEMA_CORE_SQL } from './schema-core.js';
import { MAIN_SCHEMA_RUNTIME_SQL } from './schema-runtime.js';
// 迁移日志只记计数/错误摘要（errText 去 URL 并截断）；logger 只依赖 node:url，模块加载期即可用。
export const LOG_MODULE = 'db';
export const dbLogger = moduleLogger(LOG_MODULE);

export const DB_PATH = path.join(DATA_DIR, 'subdeck.db');
const LEGACY_DB_PATH = path.join(DATA_DIR, 'configdeck.db');

// 旧版使用 configdeck.db。首次升级时迁移到新文件名；先迁移 WAL / SHM，
// 最后移动主库，确保主库出现时附属文件已经就位。
if (!fs.existsSync(DB_PATH) && fs.existsSync(LEGACY_DB_PATH)) {
  for (const suffix of ['-wal', '-shm']) {
    const from = `${LEGACY_DB_PATH}${suffix}`;
    if (fs.existsSync(from) && !fs.existsSync(`${DB_PATH}${suffix}`)) {
      fs.renameSync(from, `${DB_PATH}${suffix}`);
    }
  }
  fs.renameSync(LEGACY_DB_PATH, DB_PATH);
  dbLogger.info('已将 configdeck.db 迁移为 subdeck.db');
}

export const db = new Database(DB_PATH);

db.exec(`${MAIN_SCHEMA_CORE_SQL}${MAIN_SCHEMA_RUNTIME_SQL}`);
