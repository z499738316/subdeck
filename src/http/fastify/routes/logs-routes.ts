/*
 * B3a 日志/统计路由：分页 {data,pagination}、camelCase 过滤、
 * 严格 query schema（未知参数 422）；业务查询在 3.0 服务里。
 */
import {
  ACCESS_LOGS_RESPONSE,
  ACCESS_LOG_ATTRIBUTION_RESPONSE,
  ACCESS_LOG_ID_PARAMS,
  ACCESS_LOG_QUERY,
  ACCESS_SUMMARY_QUERY,
  ACCESS_SUMMARY_RESPONSE,
  AUDIT_EXPORT_QUERY,
  AUDIT_LOGS_RESPONSE,
  AUDIT_LOG_QUERY,
  LOGS_AI_DECLS,
  TRAFFIC_QUERY,
} from '../contracts/logs-contracts.js';
import { EMPTY_QUERY } from '../contracts/auth-contracts.js';
import { TRAFFIC_RESPONSE } from '../contracts/traffic-contracts.js';
import { auditExportFilename, auditRowsToCsv } from '../../../modules/logs/audit-export.js';
import { adminUsername, writeAudit } from './audit-helper.js';
import { sendBody, sendData } from './route-helpers.js';

/** 审计导出 seam：rows 直接交给 CSV 序列化。 */
interface AuditExportResultLike {
  range: unknown;
  // 导出服务恒返回数组（auditRowsToCsv 的 null 形参只为兼容空输入）。
  rows: NonNullable<Parameters<typeof auditRowsToCsv>[0]>;
  truncated: unknown;
}

/** 日志查询服务 seam（本文件只调用这些方法）。 */
interface LogsQueryServiceLike {
  listAccessLogs(query: Record<string, unknown>): unknown;
  summarizeAccessLogs(query: Record<string, unknown>): unknown;
  getAccessLogAttribution(id: unknown): unknown;
  listAuditLogs(query: Record<string, unknown>): unknown;
  exportAuditLogs(query: Record<string, unknown>): AuditExportResultLike;
}

interface TrafficStatsServiceLike {
  computeTrafficStats(query: { range: unknown; tzMinutes: unknown }): unknown;
}

interface RouteContext {
  services: {
    logsQueryService: LogsQueryServiceLike;
    trafficStatsService: TrafficStatsServiceLike;
  };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params?: Record<string, string>;
  headers?: Record<string, unknown>;
  auth?: { kind?: unknown; permission?: unknown };
  id?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** Fastify reply seam。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

type RouteHandler = (request: RouteRequest, reply: RouteReply) => unknown;

interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
}

function replyAccessLogs(
  reply: RouteReply,
  logs: LogsQueryServiceLike,
  q: Record<string, unknown>,
) {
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
      retried: q.retried,
      failover: q.failover,
      errorCategory: q.errorCategory,
    }),
  );
}

function registerAuditExport(app: RouteApp, context: RouteContext, logs: LogsQueryServiceLike) {
  app.get(
    '/api/v1/logs/audit/export',
    {
      config: {
        ai: false,
        aiReason: '业务接口：是否开放给 AI 工作台另行评估',
        rateLimit: { max: 6, windowMs: 60_000, key: 'ip' },
      },
      schema: { querystring: AUDIT_EXPORT_QUERY },
    },
    async (request, reply) => {
      const q = request.query || {};
      const result = logs.exportAuditLogs({ range: q.range || '30d', q: q.q || '' });
      const rows = result.rows.length;
      const truncated = result.truncated === true;
      writeAudit(
        context,
        request,
        'audit.export',
        {
          targetType: 'logs',
          targetName: '操作日志',
          detail: { range: result.range, rows, truncated },
        },
        await adminUsername(context),
      );
      return reply
        .header('cache-control', 'no-store')
        .header('content-disposition', `attachment; filename="${auditExportFilename()}"`)
        .header('X-Export-Rows', String(rows))
        .header('X-Export-Truncated', truncated ? 'true' : 'false')
        .type('text/csv; charset=utf-8')
        .send(auditRowsToCsv(result.rows));
    },
  );
}

/** 访问日志汇总（只读聚合）：单一实现经服务调用，鉴权与既有 logs 接口同口径。 */
function registerAccessSummary(app: RouteApp, logs: LogsQueryServiceLike) {
  app.get(
    '/api/v1/logs/access/summary',
    {
      config: {
        ai: LOGS_AI_DECLS.accessLogSummary.ai,
        aiReason: LOGS_AI_DECLS.accessLogSummary.aiReason,
      },
      schema: {
        querystring: ACCESS_SUMMARY_QUERY,
        response: { 200: ACCESS_SUMMARY_RESPONSE },
      },
    },
    async (request, reply) => {
      const data = logs.summarizeAccessLogs(request.query || {});
      return sendBody(reply, data);
    },
  );
}

export function registerLogsRoutes(app: RouteApp, context: RouteContext) {
  const logs = context.services.logsQueryService;
  const traffic = context.services.trafficStatsService;
  registerAuditExport(app, context, logs);
  registerAccessSummary(app, logs);
  app.get(
    '/api/v1/logs/access',
    {
      schema: { querystring: ACCESS_LOG_QUERY, response: { 200: ACCESS_LOGS_RESPONSE } },
      config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    },
    async (request, reply) => replyAccessLogs(reply, logs, request.query || {}),
  );

  app.get(
    '/api/v1/logs/access/:id/attribution',
    {
      config: {
        ai: LOGS_AI_DECLS.accessLogAttribution.ai,
        aiReason: LOGS_AI_DECLS.accessLogAttribution.aiReason,
      },
      schema: {
        params: ACCESS_LOG_ID_PARAMS,
        querystring: EMPTY_QUERY,
        response: { 200: ACCESS_LOG_ATTRIBUTION_RESPONSE },
      },
    },
    async (request, reply) => {
      const data = logs.getAccessLogAttribution(request.params?.id);
      reply.header('Cache-Control', 'no-store');
      return sendData(reply, data);
    },
  );

  app.get(
    '/api/v1/logs/audit',
    {
      schema: { querystring: AUDIT_LOG_QUERY, response: { 200: AUDIT_LOGS_RESPONSE } },
      config: {
        ai: LOGS_AI_DECLS.logsAudit.ai,
        aiReason: LOGS_AI_DECLS.logsAudit.aiReason,
      },
    },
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

  registerTrafficStats(app, traffic);
}

function registerTrafficStats(app: RouteApp, traffic: TrafficStatsServiceLike) {
  app.get(
    '/api/v1/stats/traffic',
    {
      schema: { querystring: TRAFFIC_QUERY, response: { 200: TRAFFIC_RESPONSE } },
      config: {
        ai: LOGS_AI_DECLS.statsTraffic.ai,
        aiReason: LOGS_AI_DECLS.statsTraffic.aiReason,
      },
    },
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
