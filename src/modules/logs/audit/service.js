/*
 * 3.0 审计写入服务（B3a）：写 audit_logs 并显式带 request_id。
 * 归一化/截断/失败吞掉规则复用 logs/audit/insert.js；本文件只绑定 3.0 库。
 * 本文件不 import 旧 db。
 */
import { insertAuditLog } from '../audit/insert.js';

export function createAuditWriter({ db }) {
  if (!db) throw new Error('createAuditWriter 需要 db');
  function write({
    action,
    targetType = '',
    targetId = null,
    targetName = '',
    detail = {},
    username = '',
    ip = '',
    userAgent = '',
    requestId = '',
  } = {}) {
    insertAuditLog(
      db,
      { action, targetType, targetId, targetName, detail, username, ip, userAgent },
      { requestId: requestId ?? '' },
    );
  }
  return { write };
}
