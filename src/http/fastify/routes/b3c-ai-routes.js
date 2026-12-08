/* B3c AI 管理路由：用量只读/导出、模型测试、模型拉取。 */
import { Readable } from 'node:stream';
import { API_SCHEMAS } from '../contracts/index.js';
import { HttpError } from '../../../infra/errors.js';
import {
  buildBudgetExport,
  buildChannelsExport,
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

async function handleUsage(context, request, reply) {
  const result = context.b3c.ai.usageReport(request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

async function handleTest(context, request, reply) {
  const body = request.body || {};
  if (body.resourceId === undefined && body.ai === undefined) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body', message: 'resourceId 与 ai 至少提供一个' }],
    });
  }
  return sendData(reply, await context.b3c.ai.testModel(body));
}

async function handleFetch(context, request, reply) {
  return sendData(reply, await context.b3c.ai.fetchModels(request.body || {}));
}

function invalid(path, message) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

/** section 决定适用参数；不属于该报表的参数显式拒绝，避免静默丢筛选。 */
function assertExportQuery(q) {
  if (!q.section) throw invalid('query.section', 'section 必填（budget 或 channels）');
  if (q.section === 'budget') {
    if (q.range || q.channel || q.model || q.tzMinutes !== undefined) {
      throw invalid('query.section', 'budget 导出不支持 range/channel/model/tzMinutes');
    }
    return;
  }
  if (q.scope || q.period) {
    throw invalid('query.section', 'channels 导出不支持 scope/period');
  }
  if (Boolean(q.channel) !== Boolean(q.model)) {
    throw invalid('query.channel', 'channel 与 model 必须同时提供');
  }
}

function buildExport(context, q) {
  if (q.section === 'budget') {
    const scope = q.scope === 'model' ? 'model' : 'aggregate';
    const period = q.period === 'month' ? 'month' : 'day';
    const items = context.b3c.ai.usageReportAll({ scope, period });
    return { built: buildBudgetExport(items), detail: { section: 'budget', scope, period } };
  }
  const range = ['7d', '30d'].includes(q.range) ? q.range : '24h';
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

async function handleUsageExport(context, request, reply) {
  // 06-decision-03：成本 CSV 导出允许 Cookie 会话与读写 PAT，只读 PAT 403。
  // 路由级策略已收紧，这里 handler 级再兜底一次（策略漏配也不出数据）。
  await denyPatReadOnlyRequest(context, request);
  const q = request.query || {};
  assertExportQuery(q);
  let result;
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

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/ai/usage',
    config: { rateLimit: USAGE_LIMIT },
    schema: {
      querystring: API_SCHEMAS.AiUsageQuery,
      response: { 200: API_SCHEMAS.AiUsageResponse },
    },
    handler: handleUsage,
  },
  {
    method: 'get',
    path: '/api/v1/ai/usage/export',
    config: { rateLimit: EXPORT_LIMIT },
    // CSV 为流式响应，不注册 JSON response schema；OpenAPI 由 registry 的
    // contentType: text/csv 描述。
    schema: { querystring: API_SCHEMAS.AiUsageExportQuery },
    handler: handleUsageExport,
  },
  {
    method: 'post',
    path: '/api/v1/ai/models/actions/test',
    config: { rateLimit: TEST_LIMIT },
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
    config: { rateLimit: FETCH_LIMIT },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.AiModelFetchRequest,
      response: { 200: API_SCHEMAS.AiModelFetchResponse },
    },
    handler: handleFetch,
  },
];

export function registerB3cAiRoutes(app, context) {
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
