/*
 * 操作日志查询旧门面（B3a 参数化后）：过滤/排序仍由 audit-query.js 唯一决定；
 * 旧 HTTP 继续使用旧 db、10–100 分页与不返回 requestId 的响应形状。
 */
import { db } from '../../../db.js';
import { createAuditLogQuery, AUDIT_RANGES } from './audit-query.js';

const legacy = createAuditLogQuery({
  db,
  pageSizeMin: 10,
  pageSizeMax: 100,
  emptyTotalPages: 0,
  includeRequestId: false,
});

export { AUDIT_RANGES };
export function listAuditLogs(options = {}) {
  return legacy.queryAuditLogs(options);
}
