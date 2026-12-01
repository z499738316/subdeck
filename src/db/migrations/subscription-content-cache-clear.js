import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { DATA_DIR } from '../../infra/paths.js';
import { errText, moduleLogger } from '../../infra/logger.js';
import { db, dbLogger, LOG_MODULE } from '../connection.js';
import {
  countSubscriptionContentCacheRows,
  deleteAllSubscriptionContentCacheRows,
} from '../subscription-content-cache.js';

/*
 * 发布/升级迁移：清空代理订阅内容快照（2.7.0）。
 *
 * 既有 `publish_conversion_v1` 是一次性 marker，存量库已写过就整段跳过，
 * 把新表清空塞进那个分支永远不会执行。这里用独立 marker：
 * - 存量库（无论是否已有 publish marker）首次启动清空一次；
 * - marker 写入后普通重启不再清空；
 * - 有行时先做 VACUUM INTO 备份（600）并校验 integrity，失败不删除、不写 marker，
 *   下次启动重试；空表只写 marker，避免每次升级多一份备份。
 */

export const SUBSCRIPTION_CONTENT_CACHE_CLEAR_MARKER = 'subscription_content_cache_clear_v1';

function hasMarker() {
  return Boolean(
    db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(SUBSCRIPTION_CONTENT_CACHE_CLEAR_MARKER),
  );
}

function writeMarker() {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(SUBSCRIPTION_CONTENT_CACHE_CLEAR_MARKER, new Date().toISOString());
}

function backupBeforeClear(logger) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(DATA_DIR, `subdeck.db.bak-content-cache-${stamp}`);
  let copy = null;
  try {
    db.exec('PRAGMA wal_checkpoint(FULL)');
    db.prepare('VACUUM INTO ?').run(backupPath);
    copy = new Database(backupPath);
    const row = copy.prepare('PRAGMA integrity_check').get();
    const integrity = String(row?.integrity_check ?? Object.values(row || {})[0] ?? '');
    if (integrity.toLowerCase() !== 'ok') throw new Error('备份完整性校验未通过');
    fs.chmodSync(backupPath, 0o600);
    return true;
  } catch (error) {
    try {
      fs.rmSync(backupPath, { force: true });
    } catch {
      /* 清理失败不改变中止结论 */
    }
    moduleLogger(LOG_MODULE, logger).error('内容快照清理前备份失败，已中止（未删除任何数据）', {
      error: errText(error),
    });
    return false;
  } finally {
    if (copy) copy.close();
  }
}

export function runSubscriptionContentCacheClearMigration({ logger = dbLogger } = {}) {
  try {
    if (hasMarker()) return { skipped: true, cleared: 0 };
    const pending = countSubscriptionContentCacheRows();
    if (pending > 0 && !backupBeforeClear(logger)) {
      return { skipped: true, failed: true, aborted: true, cleared: 0 };
    }
    db.exec('BEGIN IMMEDIATE');
    let cleared = 0;
    try {
      cleared = deleteAllSubscriptionContentCacheRows();
      writeMarker();
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 事务已回滚 */
      }
      throw error;
    }
    if (cleared > 0) {
      moduleLogger(LOG_MODULE, logger).info('代理订阅内容快照已按发布迁移清空', { cleared });
    }
    return { skipped: false, cleared };
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).warn('代理订阅内容快照清理跳过', {
      error: errText(error),
    });
    return { skipped: true, failed: true, cleared: 0 };
  }
}
