/*
 * B3a 日志/统计路由（3 条）：分页 {data,pagination}、camelCase 过滤、
 * 严格 query schema（未知参数 422）；业务查询在 3.0 服务里。
 */
import {
  ACCESS_LOGS_RESPONSE,
  ACCESS_LOG_QUERY,
  AUDIT_EXPORT_QUERY,
  AUDIT_LOGS_RESPONSE,
  AUDIT_LOG_QUERY,
  TRAFFIC_QUERY,
} from '../contracts/logs-contracts.js';
import { TRAFFIC_RESPONSE } from '../contracts/traffic-contracts.js';
import { auditExportFilename, auditRowsToCsv } from '../../../modules/logs/audit-export.js';
import { adminUsername, writeAudit } from './audit-helper.js';
import { sendBody, sendData } from './route-helpers.js';

function replyAccessLogs(reply, logs, q) {
  return sendBody(
    reply,
    logs.listAccessLogs({
      page: q.page,
      pageSize: q.pageSize,
      range: q.range || '7d',
      kind: q.kind || '',
      status: q.status || 'all',
      q: q.q || '',
      model: q.model || '',
      stream: q.stream,
      resourceId: q.resourceId,
      resourceSlug: q.resourceSlug || '',
      channel: q.channel || '',
      accessKeyId: q.accessKeyId,
    }),
  );
}

function registerAuditExport(app, context, logs) {
  app.get(
    '/api/v1/logs/audit/export',
    {
      config: { rateLimit: { max: 6, windowMs: 60_000, key: 'ip' } },
      schema: { querystring: AUDIT_EXPORT_QUERY },
    },
    async (request, reply) => {
      const q = request.query || {};
      const result = logs.exportAuditLogs({ range: q.range || '30d', q: q.q || '' });
      writeAudit(
        context,
        request,
        'audit.export',
        {
          targetType: 'logs',
          targetName: '操作日志',
          detail: { range: result.range, rows: result.rows.length, truncated: result.truncated },
        },
        await adminUsername(context),
      );
      return reply
        .header('cache-control', 'no-store')
        .header('content-disposition', `attachment; filename="${auditExportFilename()}"`)
        .type('text/csv; charset=utf-8')
        .send(auditRowsToCsv(result.rows));
    },
  );
}

export function registerLogsRoutes(app, context) {
  const logs = context.services.logsQueryService;
  const traffic = context.services.trafficStatsService;
  registerAuditExport(app, context, logs);
  app.get(
    '/api/v1/logs/access',
    { schema: { querystring: ACCESS_LOG_QUERY, response: { 200: ACCESS_LOGS_RESPONSE } } },
    async (request, reply) => replyAccessLogs(reply, logs, request.query || {}),
  );

  app.get(
    '/api/v1/logs/audit',
    { schema: { querystring: AUDIT_LOG_QUERY, response: { 200: AUDIT_LOGS_RESPONSE } } },
    async (request, reply) => {
      const q = request.query || {};
      sendBody(
        reply,
        logs.listAuditLogs({
          page: q.page,
          pageSize: q.pageSize,
          range: q.range || '30d',
          q: q.q || '',
        }),
      );
    },
  );

  app.get(
    '/api/v1/stats/traffic',
    { schema: { querystring: TRAFFIC_QUERY, response: { 200: TRAFFIC_RESPONSE } } },
    async (request, reply) => {
      const q = request.query || {};
      sendData(
        reply,
        traffic.computeTrafficStats({
          range: q.range || '24h',
          tzMinutes: q.tzMinutes,
        }),
      );
    },
  );
}
