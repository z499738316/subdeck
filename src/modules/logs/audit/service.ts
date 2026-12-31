/*
 * 3.0 审计写入服务（B3a）：写 audit_logs 并显式带 request_id。
 * 归一化/截断/失败吞掉规则复用 logs/audit/insert.js；本文件只绑定 3.0 库。
 * 本文件不 import 旧 db。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { insertAuditLog } from '../audit/insert.js';

/* 审计写入入口的调用方输入：正文与 detail 是动态内容，保持 unknown 交由 insert 归一。 */
interface AuditWriteInput {
  action?: unknown;
  targetType?: string;
  targetId?: unknown;
  targetName?: string;
  detail?: unknown;
  username?: string;
  ip?: string;
  userAgent?: string;
  requestId?: unknown;
}

export function createAuditWriter({ db }: { db: PlatformDatabase }) {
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
  }: AuditWriteInput = {}): boolean {
    return insertAuditLog(
      db,
      { action, targetType, targetId, targetName, detail, username, ip, userAgent },
      { requestId: requestId ?? '' },
    );
  }
  return { write };
}
