/* B3c check-runs 路由：创建/列表/详情/取消/CSV 导出。 */
import { API_SCHEMAS } from '../contracts/index.js';
import type { AiCapabilityDeclaration } from '../../../modules/ai-workbench/rules.js';
import { B3C_AI_DECLS } from '../contracts/b3c-contracts.js';
import { HttpError } from '../../../infra/errors.js';
import { adminUsername, locationFor, sendData, sendList, writeAudit } from './b3b-helpers.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const CREATE_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };
const CANCEL_LIMIT = { max: 60, windowMs: 60_000, key: 'ip' };
const EXPORT_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };

const SCOPE_KEYS: Record<string, Set<string>> = {
  subscription: new Set(['mode', 'subscriptionIds']),
  'book-source': new Set(['mode', 'resourceIds']),
  tvbox: new Set(['mode', 'resourceIds', 'sampleChannels']),
};

/** 创建请求体 seam：schema 已校验 type/scope。 */
interface CheckRunCreateBody {
  type?: string;
  scope?: Record<string, unknown>;
}

/** 体检视图 seam：handler 只读 id/type/progress/scope。 */
interface CheckRunViewLike {
  id: string;
  type: string;
  progress: { total: number; [key: string]: unknown };
  scope: { mode: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

interface CheckRunServiceLike {
  create(input: { type?: unknown; scope?: unknown }): {
    view: CheckRunViewLike;
    truncatedResources?: unknown;
    truncatedTargets?: unknown;
  };
  list(query?: Record<string, unknown>): { data: unknown[]; pagination: unknown };
  get(id: unknown): CheckRunViewLike;
  cancel(id: unknown): { view: CheckRunViewLike; firstTime: unknown; type: unknown };
  exportRun(
    id: unknown,
    query?: { status?: string },
  ): { rows: number; truncated: unknown; disposition: string; csv: unknown };
}

interface RouteContext {
  b3c: { checkRuns: CheckRunServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: CheckRunCreateBody;
  query?: Record<string, unknown>;
  params: Record<string, string>;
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

interface CheckRunRoute {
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

function invalid(path: string, message: string) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

function assertScopeShape(type: string, scope: Record<string, unknown>) {
  const allowed = SCOPE_KEYS[type];
  for (const key of Object.keys(scope)) {
    if (!allowed.has(key)) throw invalid(`body.scope.${key}`, '不支持的字段');
  }
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const ids = type === 'subscription' ? scope.subscriptionIds : scope.resourceIds;
  if (mode === 'selected') {
    if (!Array.isArray(ids) || !ids.length) {
      throw invalid('body.scope.mode', 'selected 必须提供非空 ID 数组');
    }
  } else if (Array.isArray(ids) && ids.length) {
    throw invalid(
      type === 'subscription' ? 'body.scope.subscriptionIds' : 'body.scope.resourceIds',
      'mode=all 不得携带 ID',
    );
  }
  if (type !== 'tvbox' && scope.sampleChannels !== undefined) {
    throw invalid('body.scope.sampleChannels', '只有 TVBox 支持 sampleChannels');
  }
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const body = request.body || {};
  const scope: Record<string, unknown> =
    body.scope && typeof body.scope === 'object' ? body.scope : { mode: 'all' };
  // schema 保证 type 为必填字符串；缺失时 base 会在 SCOPE_KEYS[undefined] 抛 TypeError，
  // 这里以同类 TypeError fail-closed（500 固定错误体）。
  if (typeof body.type !== 'string') throw new TypeError('body.type 缺失');
  assertScopeShape(body.type, scope);
  const result = await context.b3c.checkRuns.create({ type: body.type, scope });
  const view = result.view;
  writeAudit(
    context,
    request,
    'check_run.create',
    {
      targetType: 'check_run',
      targetName: view.id,
      detail: {
        type: view.type,
        total: view.progress.total,
        scopeMode: view.scope.mode,
        runId: view.id,
        ...(result.truncatedResources ? { truncatedResources: result.truncatedResources } : {}),
        ...(result.truncatedTargets ? { truncatedTargets: result.truncatedTargets } : {}),
      },
    },
    await adminUsername(context),
  );
  reply.header('Location', locationFor(request, `/api/v1/check-runs/${view.id}`));
  return sendData(reply, view, 202);
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3c.checkRuns.list(request.query || {});
  return sendList(reply, result.data, result.pagination);
}

async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, context.b3c.checkRuns.get(request.params.id));
}

async function handleCancel(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3c.checkRuns.cancel(request.params.id);
  if (result.firstTime) {
    writeAudit(
      context,
      request,
      'check_run.cancel',
      {
        targetType: 'check_run',
        targetName: result.view.id,
        detail: { type: result.type, runId: result.view.id },
      },
      await adminUsername(context),
    );
  }
  return sendData(reply, result.view);
}

async function handleExport(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3c.checkRuns.exportRun(request.params.id, request.query || {});
  writeAudit(
    context,
    request,
    'book_source.export',
    {
      targetType: 'book_source',
      targetName: request.params.id,
      detail: {
        runId: request.params.id,
        rows: result.rows,
        truncated: result.truncated,
      },
    },
    await adminUsername(context),
  );
  reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', result.disposition)
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header('X-Export-Rows', String(result.rows));
  if (result.truncated) reply.header('X-Export-Truncated', 'true');
  return reply.code(200).send(result.csv);
}

const ROUTES: CheckRunRoute[] = [
  {
    method: 'post',
    path: '/api/v1/check-runs',
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: CREATE_LIMIT,
    },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.CheckRunCreateRequest,
      response: { 202: API_SCHEMAS.CheckRunResponse },
    },
    handler: handleCreate,
  },
  {
    config: {
      ai: B3C_AI_DECLS.checkRunList.ai,
      aiReason: B3C_AI_DECLS.checkRunList.aiReason,
    },
    method: 'get',
    path: '/api/v1/check-runs',
    schema: {
      querystring: API_SCHEMAS.CheckRunQuery,
      response: { 200: API_SCHEMAS.CheckRunListResponse },
    },
    handler: handleList,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/check-runs/:id',
    schema: {
      params: API_SCHEMAS.CheckRunIdParams,
      querystring: EMPTY,
      response: { 200: API_SCHEMAS.CheckRunResponse },
    },
    handler: handleGet,
  },
  {
    method: 'post',
    path: '/api/v1/check-runs/:id/actions/cancel',
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: CANCEL_LIMIT,
    },
    schema: {
      params: API_SCHEMAS.CheckRunIdParams,
      querystring: EMPTY,
      body: API_SCHEMAS.EmptyBody,
      response: { 200: API_SCHEMAS.CheckRunResponse },
    },
    handler: handleCancel,
  },
  {
    method: 'get',
    path: '/api/v1/check-runs/:id/export',
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: EXPORT_LIMIT,
    },
    schema: {
      params: API_SCHEMAS.CheckRunIdParams,
      querystring: API_SCHEMAS.CheckRunExportQuery,
      response: { 200: API_SCHEMAS.CsvExport },
    },
    handler: handleExport,
  },
];

export function registerB3cCheckRunRoutes(app: RouteApp, context: RouteContext) {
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
