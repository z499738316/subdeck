/*
 * 3.0 日志查询服务（B3a）：同一套查询实现，使用 3.0 库与 1–200 分页契约。
 * 返回 { data, pagination }；空集合 totalPages=1、hasMore=false；固定排序。
 * 本文件不 import 旧 src/db.js / src/logs.js / src/settings.js。
 */
import { createAccessLogQuery } from './access-query.js';
import { createAuditLogQuery } from './audit-query.js';

function envelope(result) {
  return {
    data: result.items,
    pagination: {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
      totalPages: result.totalPages,
      hasMore: result.page < result.totalPages,
    },
    ...(result.accessKeys ? { meta: { accessKeys: result.accessKeys } } : {}),
  };
}

export function createLogQueryService({ db }) {
  if (!db) throw new Error('createLogQueryService 需要 db');
  const access = createAccessLogQuery({
    db,
    pageSizeMin: 1,
    pageSizeMax: 200,
    emptyTotalPages: 1,
    includeRequestId: true,
  });
  const audit = createAuditLogQuery({
    db,
    pageSizeMin: 1,
    pageSizeMax: 200,
    emptyTotalPages: 1,
    includeRequestId: true,
  });

  return {
    listAccessLogs(options = {}) {
      return envelope(access.queryAccessLogs(options));
    },
    listAuditLogs(options = {}) {
      return envelope(audit.queryAuditLogs(options));
    },
    exportAuditLogs(options = {}) {
      return audit.exportAuditLogs(options);
    },
  };
}
