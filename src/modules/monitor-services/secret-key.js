/*
 * 服务监控写入前的 secret.key 一致性校验（R-30，与 monitor-hosts/token.js 同口径）。
 *
 * 服务启动时 lifecycle 会调用 getSecretKey()；若 secret.key 被删除，启动阶段会静默
 * 生成新 key。仅看「文件存在」不够：用一条既有密文实际解密复核，不匹配就拒绝写入，
 * 避免旧目标/状态页 token 被新 key 覆盖后永久不可恢复。新实例没有任何密文时允许
 * 首次生成 secret.key。
 */
import { db, getSetting } from '../../db.js';
import { HttpError } from '../../errors.js';
import { assertSecretKeyAvailable, decryptSecret, encryptSecret } from '../../infra/crypto.js';
import { MONITOR_SECRET_ERROR_MESSAGE, STATUS_PAGE_KEYS } from './constants.js';

/** 取一条已保存密文作为样本：优先目标密文，其次状态页 token。 */
function findExistingSecretCipher() {
  const target = db
    .prepare("SELECT target_cipher FROM service_monitors WHERE target_cipher <> '' LIMIT 1")
    .get()?.target_cipher;
  if (target) return String(target);
  return String(getSetting(STATUS_PAGE_KEYS.tokenCipher, '') || '');
}

export function canEncryptNewTarget() {
  const sample = findExistingSecretCipher();
  if (!sample) return true;
  try {
    assertSecretKeyAvailable();
  } catch {
    return false;
  }
  return decryptSecret(sample) !== null;
}

/** 加密目标与摘要；key 缺失/不匹配且有既有密文时返回可操作 503。 */
export function encryptTargetFields(target, summary) {
  if (!canEncryptNewTarget()) throw new HttpError(503, MONITOR_SECRET_ERROR_MESSAGE);
  return {
    targetCipher: encryptSecret(String(target)),
    targetSummaryCipher: encryptSecret(String(summary)),
  };
}
