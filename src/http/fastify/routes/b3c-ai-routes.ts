/* B3c AI 管理路由：用量只读/导出、模型测试、模型拉取。 */
import { Readable } from 'node:stream';
import type { AiCapabilityDeclaration } from '../../../modules/ai-workbench/rules.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { B3C_AI_DECLS } from '../contracts/b3c-contracts.js';
import { HttpError } from '../../../infra/errors.js';
import { isAiUsageScope } from '../../../shared/ai/usage-scopes.js';
import {
  buildBudgetExport,
  buildChannelsExport,
  buildKeyBudgetExport,
  buildKeysExport,
  buildWorkbenchExport,
  csvChunks,
  exportFilename,
} from '../../../modules/b3c/ai/usage-export.js';
import { adminUsername, sendData, sendList, writeAudit } from './b3b-helpers.js';
import { denyPatReadOnlyRequest } from './pat-cookie-only.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const USAGE_LIMIT = { max: 60, windowMs: 60_000, key: 'ip' };
const TEST_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const FETCH_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };
const EXPORT_LIMIT = { max: 6, windowMs: 60_000, key: 'ip' };

/** 导出查询 seam：schema 已校验，这里只声明 handler 读取的字段。 */
interface ExportQuery {
  section?: string;
  range?: string;
  channel?: string;
  model?: string;
  scope?: string;
  period?: string;
  tzMinutes?: unknown;
  aggregateId?: number;
  keyId?: number;
}

type ExportDetail =
  | { section: 'budget'; scope: string; period: string }
  | { section: 'channels'; range: string }
  | { section: 'keys'; range: string; aggregateId?: number; keyId?: number };

/** 导出构建结果 seam（csvChunks/审计只用这些字段）。 */
interface ExportResult {
  built: { headers: ReadonlyArray<unknown>; rows: unknown[][]; truncated: boolean };
  detail: ExportDetail;
}

interface AiAdminServiceLike {
  usageReport(query?: Record<string, unknown>): {
    items: unknown[];
    pagination: unknown;
    meta: unknown;
  };
  usageReportAll(query?: Record<string, unknown>): Parameters<typeof buildBudgetExport>[0];
  usageKeys(query?: Record<string, unknown>): {
    items: unknown[];
    pagination: unknown;
    meta: unknown;
  };
  usageKeysAll(query?: Record<string, unknown>): Parameters<typeof buildKeysExport>[0];
  testModel(input?: Record<string, unknown>): Promise<unknown>;
  fetchModels(input?: Record<string, unknown>): Promise<unknown>;
}

interface TrafficStatsServiceLike {
  computeTrafficStats(query?: { range?: unknown; tzMinutes?: unknown }): {
    ai: { channels: Parameters<typeof buildChannelsExport>[0] };
  };
}

interface RouteContext {
  b3c: { ai: AiAdminServiceLike };
  services: { trafficStatsService: TrafficStatsServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Record<string, unknown>;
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

interface RouteConfig {
  rateLimit?: { max: number; windowMs: number; key: string };
  ai?: boolean | AiCapabilityDeclaration;
  aiReason?: string;
}

interface AiRoute {
  method: 'get' | 'post';
  path: string;
  config?: RouteConfig;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

/** Fastify app seam（只声明本文件通过动态 method 使用的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
}

async function handleUsage(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3c.ai.usageReport(request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

async function handleUsageKeys(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3c.ai.usageKeys(request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

async function handleTest(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const body = request.body || {};
  if (body.resourceId === undefined && body.ai === undefined) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body', message: 'resourceId 与 ai 至少提供一个' }],
    });
  }
  return sendData(reply, await context.b3c.ai.testModel(body));
}

async function handleFetch(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, await context.b3c.ai.fetchModels(request.body || {}));
}

function invalid(path: string, message: string) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

/** section 决定适用参数；不属于该报表的参数显式拒绝，避免静默丢筛选（default-deny）。 */
function assertExportQuery(q: ExportQuery) {
  const section = q.section;
  if (section !== 'budget' && section !== 'channels' && section !== 'keys') {
    throw invalid('query.section', 'section 必填且仅支持 budget、channels 或 keys');
  }
  if (section === 'keys') {
    if (
      q.scope !== undefined ||
      q.period !== undefined ||
      q.channel !== undefined ||
      q.model !== undefined ||
      q.tzMinutes !== undefined
    ) {
      throw invalid('query.section', 'keys 导出不支持 scope/period/channel/model/tzMinutes');
    }
    return;
  }
  if (section === 'budget') {
    if (
      q.range !== undefined ||
      q.channel !== undefined ||
      q.model !== undefined ||
      q.tzMinutes !== undefined ||
      q.aggregateId !== undefined ||
      q.keyId !== undefined
    ) {
      throw invalid(
        'query.section',
        'budget 导出不支持 range/channel/model/tzMinutes/aggregateId/keyId',
      );
    }
    // 枚举单一来源（AI_USAGE_SCOPES，含 workbench）；未知值 422，不静默回落（T20-01）。
    if (q.scope !== undefined && !isAiUsageScope(q.scope)) {
      throw invalid('query.scope', `scope 仅支持 aggregate、model、key 或 workbench`);
    }
    if (q.period !== undefined && !['day', 'month'].includes(q.period)) {
      throw invalid('query.period', 'period 仅支持 day 或 month');
    }
    return;
  }
  if (
    q.scope !== undefined ||
    q.period !== undefined ||
    q.aggregateId !== undefined ||
    q.keyId !== undefined
  ) {
    throw invalid('query.section', 'channels 导出不支持 scope/period/aggregateId/keyId');
  }
  if (Boolean(q.channel) !== Boolean(q.model)) {
    throw invalid('query.channel', 'channel 与 model 必须同时提供');
  }
}

function buildExport(context: RouteContext, q: ExportQuery): ExportResult {
  if (q.section === 'keys') {
    const range = typeof q.range === 'string' && ['7d', '30d'].includes(q.range) ? q.range : '24h';
    const filter: Record<string, unknown> = { range };
    if (q.aggregateId !== undefined) filter.aggregateId = q.aggregateId;
    if (q.keyId !== undefined) filter.keyId = q.keyId;
    const items = context.b3c.ai.usageKeysAll(filter);
    return {
      built: buildKeysExport(items),
      detail: {
        section: 'keys',
        range,
        ...(q.aggregateId !== undefined ? { aggregateId: q.aggregateId } : {}),
        ...(q.keyId !== undefined ? { keyId: q.keyId } : {}),
      },
    };
  }
  if (q.section === 'budget') {
    // schema 与 assertExportQuery 已把 scope 限定到 AI_USAGE_SCOPES；此处 fail-closed：
    // 缺省 aggregate，未知值拒绝（不回落，T20-01——删除旧三元回落）。
    if (q.scope !== undefined && !isAiUsageScope(q.scope)) {
      throw invalid('query.scope', 'scope 仅支持 aggregate、model、key 或 workbench');
    }
    const scope = q.scope === undefined ? 'aggregate' : q.scope;
    const period = q.period === 'month' ? 'month' : 'day';
    const items = context.b3c.ai.usageReportAll({ scope, period });
    const built =
      scope === 'key'
        ? buildKeyBudgetExport(items)
        : scope === 'workbench'
          ? buildWorkbenchExport(items)
          : buildBudgetExport(items);
    return { built, detail: { section: 'budget', scope, period } };
  }
  const range = typeof q.range === 'string' && ['7d', '30d'].includes(q.range) ? q.range : '24h';
  const stats = context.services.trafficStatsService.computeTrafficStats({
    range,
    ...(q.tzMinutes !== undefined ? { tzMinutes: q.tzMinutes } : {}),
  });
  const built = buildChannelsExport(stats.ai.channels, {
    channel: q.channel || '',
    model: q.model || '',
  });
  return { built, detail: { section: 'channels', range } };
}

async function handleUsageExport(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  // 06-decision-03：成本 CSV 导出允许 Cookie 会话与读写 PAT，只读 PAT 403。
  // 路由级策略已收紧，这里 handler 级再兜底一次（策略漏配也不出数据）。
  await denyPatReadOnlyRequest(context, request);
  const q = request.query || {};
  assertExportQuery(q);
  let result: ExportResult;
  try {
    result = buildExport(context, q);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(500, '导出失败，请稍后重试', { code: 'internal_error' });
  }
  const { built, detail } = result;
  writeAudit(
    context,
    request,
    'ai_usage.export',
    {
      targetType: 'ai',
      targetName: 'AI 用量',
      detail: { ...detail, rows: built.rows.length, truncated: built.truncated },
    },
    await adminUsername(context),
  );
  reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header(
      'Content-Disposition',
      `attachment; filename="${exportFilename(detail.section, { ...q })}"`,
    )
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header('X-Export-Rows', String(built.rows.length))
    .header('X-Export-Truncated', built.truncated ? 'true' : 'false');
  return reply.code(200).send(Readable.from(csvChunks(built)));
}

const ROUTES: AiRoute[] = [
  {
    method: 'get',
    path: '/api/v1/ai/usage',
    config: {
      ai: B3C_AI_DECLS.aiUsage.ai,
      aiReason: B3C_AI_DECLS.aiUsage.aiReason,
      rateLimit: USAGE_LIMIT,
    },
    schema: {
      querystring: API_SCHEMAS.AiUsageQuery,
      response: { 200: API_SCHEMAS.AiUsageResponse },
    },
    handler: handleUsage,
  },
  {
    method: 'get',
    path: '/api/v1/ai/usage/keys',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: USAGE_LIMIT,
    },
    schema: {
      querystring: API_SCHEMAS.AiUsageKeysQuery,
      response: { 200: API_SCHEMAS.AiUsageKeysResponse },
    },
    handler: handleUsageKeys,
  },
  {
    method: 'get',
    path: '/api/v1/ai/usage/export',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: EXPORT_LIMIT,
    },
    // CSV 为流式响应，不注册 JSON response schema；OpenAPI 由 registry 的
    // contentType: text/csv 描述。
    schema: { querystring: API_SCHEMAS.AiUsageExportQuery },
    handler: handleUsageExport,
  },
  {
    method: 'post',
    path: '/api/v1/ai/models/actions/test',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: TEST_LIMIT,
    },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.AiModelTestRequest,
      response: { 200: API_SCHEMAS.AiModelTestResponse },
    },
    handler: handleTest,
  },
  {
    method: 'post',
    path: '/api/v1/ai/models/actions/fetch',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: FETCH_LIMIT,
    },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.AiModelFetchRequest,
      response: { 200: API_SCHEMAS.AiModelFetchResponse },
    },
    handler: handleFetch,
  },
];

export function registerB3cAiRoutes(app: RouteApp, context: RouteContext) {
  for (const route of ROUTES) {
    app[route.method](
      route.path,
      {
        ...(route.config ? { config: route.config } : {}),
        schema: route.schema,
      },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
