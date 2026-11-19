import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { DATA_DIR } from '../../infra/paths.js';
import { db, dbLogger, LOG_MODULE } from '../connection.js';
import { errText, moduleLogger } from '../../infra/logger.js';
/* ------------------------------------------------------------------ */
/* 1.34.0 TTS 资源一次性迁移（01-requirements §4）                     */
/* ------------------------------------------------------------------ */

import { nextTtsUpdate } from './tts-state.js';

/**
 * 迁移前备份 subdeck.db（VACUUM INTO 生成一致快照）与 secret.key。
 * 备份失败返回 null，调用方必须零写入中止迁移。
 */
function backupBeforeTtsMigration(logger = dbLogger) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(DATA_DIR, `subdeck.db.bak-tts-${stamp}`);
  let secretBackup = '';
  try {
    db.exec('PRAGMA wal_checkpoint(FULL)');
    db.prepare('VACUUM INTO ?').run(backupPath);
    const copy = new Database(backupPath);
    let integrity = '';
    try {
      const row = copy.prepare('PRAGMA integrity_check').get();
      integrity = String(row?.integrity_check ?? Object.values(row || {})[0] ?? '');
    } finally {
      copy.close();
    }
    if (integrity.toLowerCase() !== 'ok') {
      throw new Error('备份完整性校验未通过');
    }
    fs.chmodSync(backupPath, 0o600);
    const secretPath = path.join(DATA_DIR, 'secret.key');
    if (fs.existsSync(secretPath)) {
      secretBackup = `${backupPath}.secret.key`;
      fs.copyFileSync(secretPath, secretBackup);
      fs.chmodSync(secretBackup, 0o600);
    }
    return { backupPath, secretBackup };
  } catch (error) {
    try {
      fs.rmSync(backupPath, { force: true });
      if (secretBackup) fs.rmSync(secretBackup, { force: true });
    } catch {
      /* 清理失败不影响中止结论 */
    }
    moduleLogger(LOG_MODULE, logger).error('TTS 迁移前备份失败，已中止迁移（未写入任何数据）', {
      error: errText(error),
    });
    return null;
  }
}

function applyTtsUpdates(updates, counts, logger) {
  /*
   * C-2：SELECT 与 UPDATE 之间可能被其他连接并发修改，用 CAS（比对读取时的
   * ai_type_config 原文）保证不覆盖他人写入；CAS 失配按 skipped 处理，下次
   * 启动会基于新值重新判断。备份失败仍在写入前中止，保证零写入。
   */
  const update = db.prepare(
    'UPDATE resources SET ai_type_config = ? WHERE id = ? AND ai_type_config IS ?',
  );
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const item of updates) {
      const result = update.run(JSON.stringify(item.value), item.id, item.raw);
      if (Number(result.changes) === 1) counts.migrated += 1;
      else counts.skipped += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已回滚 */
    }
    moduleLogger(LOG_MODULE, logger).error('TTS 资源迁移写入失败，已回滚', {
      error: errText(error),
    });
    counts.migrated = 0;
    counts.failed += updates.length;
    counts.aborted = true;
    return;
  }
  moduleLogger(LOG_MODULE, logger).info('TTS 资源迁移完成', {
    migrated: counts.migrated,
    skipped: counts.skipped,
    failed: counts.failed,
  });
}

/**
 * 旧 TTS 资源一次性迁移：provider 回填 openai、voices[0]→defaultVoice、
 * 删除 voices/formats/sampleRates/strictVoices/speaker。幂等、非破坏性，
 * 只改 ai_type_config；不可迁移资源保留原值并计入 failed（请求时 502）。
 */
export function migrateTtsResources({ logger = dbLogger } = {}) {
  const counts = { total: 0, migrated: 0, skipped: 0, failed: 0 };
  let rows;
  try {
    rows = db
      .prepare(
        `SELECT id, ai_model_type, ai_endpoints, ai_type_config, ai_base_url, ai_key, ai_auth
           FROM resources WHERE kind = 'ai_model' AND ai_model_type = 'tts'`,
      )
      .all();
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).warn('TTS 资源迁移跳过', { error: errText(error) });
    return counts;
  }
  counts.total = rows.length;
  const updates = [];
  for (const row of rows) {
    const update = nextTtsUpdate(counts, row);
    if (update) updates.push(update);
  }
  if (!updates.length) {
    if (counts.failed) {
      moduleLogger(LOG_MODULE, logger).warn('TTS 资源迁移存在不可迁移资源', {
        migrated: 0,
        skipped: counts.skipped,
        failed: counts.failed,
      });
    }
    return counts;
  }
  const backup = backupBeforeTtsMigration(logger);
  if (!backup) {
    counts.failed += updates.length;
    counts.aborted = true;
    return counts;
  }
  applyTtsUpdates(updates, counts, logger);
  return counts;
}
