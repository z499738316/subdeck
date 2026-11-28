import { db, dbLogger, LOG_MODULE } from '../connection.js';
import { decryptSecret } from '../../infra/crypto.js';
import { errText, moduleLogger } from '../../infra/logger.js';

/*
 * 上游密钥有序列表迁移（P1a 1a，01 §3.4）：
 * - resources.ai_key（原默认密钥）非空且 ai_upstream_keys 中尚无相同明文时，
 *   插入为第一行（sort=0，名称「密钥 1」），原额外密钥 sort 顺延 +1；
 * - 按明文比对幂等：重复启动不重复插入；
 * - resources.ai_key 保留不动（回滚读取）；失败记 warn，不阻塞启动。
 */

const MIGRATED_KEY_NAME = '密钥 1';
const AI_UPSTREAM_KEY_MAX = 10;

function rowsOf(resourceId) {
  return db
    .prepare('SELECT id, name, key_cipher, sort FROM ai_upstream_keys WHERE resource_id = ?')
    .all(Number(resourceId));
}

function hasSamePlainKey(rows, plain) {
  for (const row of rows) {
    const existing = decryptSecret(row.key_cipher);
    if (existing != null && existing === plain) return true;
  }
  return false;
}

function maskOf(plain) {
  const text = String(plain || '');
  return text.length <= 8 ? '****' : `${text.slice(0, 3)}…${text.slice(-4)}`;
}

/** 把原默认密钥插入为第一行并顺延既有 sort；返回是否写入。 */
function insertFirstRow(row, plain) {
  const rows = rowsOf(row.id);
  if (rows.length >= AI_UPSTREAM_KEY_MAX) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (rows.length) {
      db.prepare('UPDATE ai_upstream_keys SET sort = sort + 1 WHERE resource_id = ?').run(
        Number(row.id),
      );
    }
    db.prepare(
      `INSERT INTO ai_upstream_keys
         (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
       VALUES (?, ?, ?, ?, 1, 10, 0, ?)`,
    ).run(Number(row.id), MIGRATED_KEY_NAME, row.ai_key, maskOf(plain), new Date().toISOString());
    db.exec('COMMIT');
    return true;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务未开始或已结束 */
    }
    throw error;
  }
}

function migrateRow(row) {
  const rows = rowsOf(row.id);
  const plain = decryptSecret(row.ai_key);
  if (plain == null) return false;
  if (hasSamePlainKey(rows, plain)) return false;
  return insertFirstRow(row, plain);
}

export function migrateAiUpstreamKeys({ logger = dbLogger } = {}) {
  let rows;
  try {
    rows = db
      .prepare("SELECT id, ai_key FROM resources WHERE kind = 'ai_model' AND ai_key <> ''")
      .all();
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).warn('上游密钥迁移跳过', { error: errText(error) });
    return;
  }
  let migrated = 0;
  for (const row of rows) {
    try {
      if (migrateRow(row)) migrated += 1;
    } catch (error) {
      moduleLogger(LOG_MODULE, logger).warn('上游密钥迁移失败', {
        resourceId: Number(row.id),
        error: errText(error),
      });
    }
  }
  if (migrated) {
    moduleLogger(LOG_MODULE, logger).info('已把默认密钥迁移为有序列表第一行', { migrated });
  }
}
