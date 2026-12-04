/*
 * 访问日志列表查询旧门面（B3a 参数化后）：分页钳制（pageSize 10..100、page
 * 收敛到 totalPages）与 ORDER BY created_at DESC, id DESC 的口径仍由
 * access-query.js 唯一决定；旧 HTTP 继续使用旧 db 与 10–100 边界。
 */
import { db } from '../../../db.js';
import { readLogRetentionDays } from '../../../settings.js';
import { createAccessLogQuery } from './access-query.js';

const legacy = createAccessLogQuery({
  db,
  pageSizeMin: 10,
  pageSizeMax: 100,
  emptyTotalPages: 0,
  includeRequestId: false,
  readRetentionDays: readLogRetentionDays,
});

export function queryAccessLogs(options = {}) {
  return legacy.queryAccessLogs(options);
}
