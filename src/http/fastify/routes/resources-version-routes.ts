/* B3b resources 版本路由：列表 / diff / restore（顶层 handler + 注册表）。 */
import { assertIfMatch, preconditionFailed } from '../../../modules/b3b/etag.js';
import { readPagination } from '../../../modules/b3b/pagination.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/resources-contracts.js';
import { RUNTIME_ID_PARAMS, RUNTIME_VERSION_PARAMS } from '../contracts/runtime-params.js';
import { adminUsername, paramsId, sendData, setEtag, writeAudit } from './resources-route-utils.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const EMPTY_BODY = API_SCHEMAS.EmptyBody;
const S = SCHEMAS;

/** 资源视图 seam：本文件只读名称与 revision。 */
interface ResourceViewLike {
  id: unknown;
  name: unknown;
}

/** 资源服务 seam（本文件只调用这些方法）。 */
interface ResourceServiceLike {
  get(id: number): { revision?: unknown; row: { revision: unknown }; view: ResourceViewLike };
  listVersions(
    id: number,
    pagination: unknown,
  ): {
    items: unknown[];
    page: number;
    pageSize: number;
    total: number;
    hasMore: unknown;
    currentVersionId: unknown;
    currentVersionNo: unknown;
    retention: unknown;
    note: unknown;
  };
  diffVersions(id: number, from: unknown, to: unknown): unknown;
  restoreVersion(
    id: number,
    versionId: number,
    revision: number,
  ): {
    resourceId: unknown;
    revision: unknown;
    version: { versionNo: unknown; restoredFromVersionNo: unknown };
    conflict?: unknown;
    currentRevision?: unknown;
  };
}

interface RouteContext {
  b3b: { resources: ResourceServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params: Record<string, string>;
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
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

interface VersionRoute {
  method: 'get' | 'post';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

function handleVersions(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.resources.listVersions(
    paramsId(request),
    readPagination(request.query || {}),
  );
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.send({
    data: result.items,
    pagination: {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
      totalPages: result.total === 0 ? 1 : Math.ceil(result.total / result.pageSize),
      hasMore: result.hasMore,
    },
    meta: {
      currentVersionId: result.currentVersionId,
      currentVersionNo: result.currentVersionNo,
      retention: result.retention,
      note: result.note,
    },
  });
}

function handleDiff(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const query = request.query || {};
  return sendData(
    reply,
    context.b3b.resources.diffVersions(paramsId(request), query.from, query.to),
  );
}

async function handleRestore(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  const revision = assertIfMatch(request, reply, current.row.revision);
  let result: ReturnType<ResourceServiceLike['restoreVersion']>;
  try {
    result = service.restoreVersion(paramsId(request), Number(request.params.versionId), revision);
  } catch (err) {
    // 边界：catch 变量按既有 extra.code 视图读取（断言不改变运行期取值）。
    if (
      (err as { extra?: { code?: unknown } } | null | undefined)?.extra?.code ===
      'revision_conflict'
    ) {
      const latest = service.get(paramsId(request));
      throw preconditionFailed(reply, latest.row.revision);
    }
    throw err;
  }
  setEtag(reply, result.revision);
  writeAudit(
    context,
    request,
    'resource.restore',
    {
      targetType: 'resource',
      targetId: result.resourceId,
      targetName: current.view.name,
      detail: {
        version: result.version.versionNo,
        source: result.version.restoredFromVersionNo,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, result);
}

const VERSION_ROUTES: VersionRoute[] = [
  {
    config: { ai: false, aiReason: '管理端专用：版本清单含完整历史元信息，仅在管理台使用' },
    method: 'get',
    path: '/api/v1/resources/:id/versions',
    schema: {
      querystring: S.ResourceVersionsQuery,
      params: RUNTIME_ID_PARAMS,
      response: { 200: S.ResourceVersionListResponse },
    },
    handler: handleVersions,
  },
  {
    config: { ai: false, aiReason: '管理端专用：回传完整版本内容，仅在管理台使用' },
    method: 'get',
    path: '/api/v1/resources/:id/versions/diff',
    schema: {
      querystring: S.ResourceVersionDiffQuery,
      params: RUNTIME_ID_PARAMS,
      response: { 200: S.ResourceVersionDiffResponse },
    },
    handler: handleDiff,
  },
  {
    config: { ai: false, aiReason: '管理端专用：写操作只经审批提案执行，恢复入口仅管理台使用' },
    method: 'post',
    path: '/api/v1/resources/:id/versions/:versionId/actions/restore',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_VERSION_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.ResourceRestoreResponse },
    },
    handler: handleRestore,
  },
];

export function registerResourceVersionRoutes(app: RouteApp, context: RouteContext) {
  for (const route of VERSION_ROUTES) {
    app[route.method](
      route.path,
      { ...(route.config ? { config: route.config } : {}), schema: route.schema },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
