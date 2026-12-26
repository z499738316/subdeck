/*
 * 3.0 日志查询服务（B3a）：同一套查询实现，使用 3.0 库与 1–200 分页契约。
 * 返回 { data, pagination }；空集合 totalPages=1、hasMore=false；固定排序。
 * 本文件不 import 旧 src/db.js / src/logs.js / src/settings.js。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { summarizeAccessLogs as summarizeAccessLogsRows } from '../../ai-workbench/tools/access-summary.js';
import { getAccessLogAttribution } from '../attribution.js';
import { createAccessLogQuery } from './access-query.js';
import { createAuditLogQuery } from './audit-query.js';

type AccessQueryOptions = Parameters<ReturnType<typeof createAccessLogQuery>['queryAccessLogs']>[0];
type AuditQueryOptions = Parameters<ReturnType<typeof createAuditLogQuery>['queryAuditLogs']>[0];
type AuditExportOptions = Parameters<ReturnType<typeof createAuditLogQuery>['exportAuditLogs']>[0];

/* 列表与导出结果的公共分页形状；accessKeys 只有访问日志会提供。 */
interface EnvelopeSource {
  items: ReadonlyArray<unknown>;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  accessKeys?: ReadonlyArray<unknown>;
}

function envelope(result: EnvelopeSource) {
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

interface LogQueryServiceOptions {
  db: PlatformDatabase;
  readRetentionDays?: () => number;
  now?: () => number;
}

export function createLogQueryService({
  db,
  readRetentionDays,
  now = Date.now,
}: LogQueryServiceOptions) {
  if (!db) throw new Error('createLogQueryService 需要 db');
  const access = createAccessLogQuery({
    db,
    readRetentionDays,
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
    listAccessLogs(options: AccessQueryOptions = {}) {
      return envelope(access.queryAccessLogs(options));
    },
    // 访问日志汇总：单一实现复用 AI 工作台工具的纯读聚合，不另写 SQL。
    summarizeAccessLogs(input: { range?: unknown } = {}) {
      return summarizeAccessLogsRows(db, input, now());
    },
    getAccessLogAttribution(id: unknown) {
      return getAccessLogAttribution({
        db,
        id,
        readRetentionDays,
        now: now(),
      });
    },
    listAuditLogs(options: AuditQueryOptions = {}) {
      return envelope(audit.queryAuditLogs(options));
    },
    exportAuditLogs(options: AuditExportOptions = {}) {
      return audit.exportAuditLogs(options);
    },
  };
}
