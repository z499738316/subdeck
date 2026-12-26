/*
 * 订阅节点测速路由（B3b aggregates 子域）：触发/重测/状态与结果/单节点历史。
 * 权限沿聚合管理权限（全局认证守卫 + PAT readonly 拒绝写方法）；审计只写白名单字段，
 * 不含节点名/地址/端口/凭据（security-threats T6）。
 */
import { API_SCHEMAS } from '../contracts/index.js';
import { HttpError } from '../../../infra/errors.js';
import { adminUsername, writeAudit } from './b3b-helpers.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const EMPTY_BODY = API_SCHEMAS.AggregateEmptyBody;
const RATE_TRIGGER = { max: 10, windowMs: 60_000, key: 'ip' };

/** 测速服务 seam（speedtest/service.ts 导出面；handler 只用这些方法）。 */
export interface SpeedtestServiceLike {
  trigger(
    aggregateId: number,
    source: { formatId: string; body: string },
  ): Promise<{ ok: true; jobId: string; total: number } | { ok: false; reason: string }>;
  retestNode(
    aggregateId: number,
    nodeName: string,
    node: { protocol: string; server: string; port: number },
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  view(aggregateId: number, currentNodes: unknown): unknown;
  readContentSource(aggregateId: number): { formatId: 'mihomo' | 'singbox'; body: string } | null;
  readCurrentNodes(
    aggregateId: number,
  ): Promise<Array<{ name: string; protocol: string; server: string; port: number }> | null>;
}

interface AuditContextLike {
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** 与聚合域其他 handler 同形：{ context, service }（service = b3b.aggregates）。 */
interface HandlerCtx {
  context: AuditContextLike;
  service: {
    speedtest: SpeedtestServiceLike;
    get(id: unknown): { aggregate: { id: unknown; name: unknown } };
  };
}

/** Fastify 请求 seam：本文件只读取这些成员。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
  raw: unknown;
  id?: string;
}

interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

function idOf(request: RouteRequest): number {
  const id = Number(request.params?.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, '聚合不存在');
  return id;
}

/** 审计白名单 detail：作业 id/节点数/模式，不含节点名（T6）。 */
async function auditSpeedtest(
  ctx: HandlerCtx,
  request: RouteRequest,
  action: string,
  aggregate: { id: unknown; name: unknown },
  detail: Record<string, unknown>,
): Promise<void> {
  writeAudit(
    ctx.context,
    request as never,
    action,
    {
      targetType: 'aggregate',
      targetId: Number(aggregate.id),
      targetName: String(aggregate.name ?? ''),
      detail,
    },
    await adminUsername(ctx.context as never),
  );
}

/** 触发拒绝原因 → HTTP 状态与固定文案（不透出内部细节）。 */
function rejectOf(reason: string): HttpError {
  switch (reason) {
    case 'running':
      return new HttpError(409, '测速进行中，稍后再试', { code: 'speedtest_inflight' });
    case 'cooldown':
      return new HttpError(429, '测速触发过于频繁，稍后再试', { code: 'speedtest_cooldown' });
    case 'too_many_nodes':
      return new HttpError(422, '订阅节点数超出测速上限', { code: 'speedtest_too_many_nodes' });
    case 'target_invalid':
      return new HttpError(422, '探测目标不可用，请检查测速设置', {
        code: 'speedtest_target_invalid',
      });
    case 'empty':
    case 'unparsable':
    default:
      return new HttpError(422, '聚合还没有可解析的节点内容，生成成功一次后可测速', {
        code: 'speedtest_unavailable',
      });
  }
}

export async function handleSpeedtestTrigger(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = idOf(request);
  const current = ctx.service.get(id);
  const source = ctx.service.speedtest.readContentSource(id);
  if (!source) {
    throw new HttpError(422, '聚合还没有可解析的节点内容，生成成功一次后可测速', {
      code: 'speedtest_unavailable',
    });
  }
  const result = await ctx.service.speedtest.trigger(id, source);
  if (!result.ok) throw rejectOf(result.reason);
  // 审计白名单：作业 id 与节点数；节点名与目标地址不进审计（T6）。
  await auditSpeedtest(ctx, request, 'aggregate.speedtest_start', current.aggregate, {
    jobId: result.jobId,
    nodeCount: result.total,
  });
  return reply
    .code(202)
    .type('application/json; charset=utf-8')
    .send({
      data: { jobId: result.jobId, total: result.total },
    });
}

export async function handleSpeedtestRetest(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = idOf(request);
  const current = ctx.service.get(id);
  const name = String(request.body?.name ?? '').trim();
  if (!name) throw new HttpError(422, '缺少节点名称', { code: 'speedtest_node_missing' });
  const nodes = (await ctx.service.speedtest.readCurrentNodes(id)) ?? [];
  const match = nodes.find((node) => node.name === name);
  if (!match)
    throw new HttpError(404, '节点不在当前订阅内容中', { code: 'speedtest_node_missing' });
  const result = await ctx.service.speedtest.retestNode(id, name, {
    protocol: match.protocol,
    server: match.server,
    port: match.port,
  });
  if (!result.ok) throw rejectOf(result.reason);
  await auditSpeedtest(ctx, request, 'aggregate.speedtest_retest', current.aggregate, {
    mode: 'single',
  });
  return reply
    .code(202)
    .type('application/json; charset=utf-8')
    .send({ data: { started: true } });
}

export async function handleSpeedtestStatus(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = idOf(request);
  // null（无可解析内容）与 []（解析出 0 节点）必须区分：分别对应 no_content / no_nodes。
  const nodes = await ctx.service.speedtest.readCurrentNodes(id);
  const view = ctx.service.speedtest.view(id, nodes);
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ data: view });
}

/** 单节点历史查询：名称须在当前内容中；SQL 参数化（T5）。 */
export async function handleSpeedtestHistory(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = idOf(request);
  const name = String(request.query?.name ?? '').trim();
  if (!name) throw new HttpError(422, '缺少节点名称', { code: 'speedtest_node_missing' });
  const nodes = (await ctx.service.speedtest.readCurrentNodes(id)) ?? [];
  if (!nodes.some((node) => node.name === name)) {
    throw new HttpError(404, '节点不在当前订阅内容中', { code: 'speedtest_node_missing' });
  }
  const view = ctx.service.speedtest.view(id, null);
  const match = (view as { nodes: Array<{ nodeName: string; history: unknown[] }> }).nodes.find(
    (node) => node.nodeName === name,
  );
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ data: { nodeName: name, records: match?.history ?? [] } });
}

interface RouteApp {
  get(
    path: string,
    options: unknown,
    handler: (request: RouteRequest, reply: RouteReply) => unknown,
  ): unknown;
  post(
    path: string,
    options: unknown,
    handler: (request: RouteRequest, reply: RouteReply) => unknown,
  ): unknown;
}

const S = API_SCHEMAS;

/** 注册测速路由（由 aggregates-routes 在聚合域内调用）。 */
export function registerSpeedtestRoutes(app: RouteApp, ctx: HandlerCtx): void {
  app.post(
    '/api/v1/aggregates/:id/speedtest',
    {
      config: {
        ai: false,
        aiReason: '业务接口：是否开放给 AI 工作台另行评估',
        rateLimit: RATE_TRIGGER,
      },
      schema: {
        querystring: EMPTY,
        params: S.AggregateIdParams,
        body: EMPTY_BODY,
        response: { 202: S.AggregateSpeedtestTriggerResponse },
      },
    },
    (request, reply) => handleSpeedtestTrigger(ctx, request, reply),
  );
  app.get(
    '/api/v1/aggregates/:id/speedtest',
    {
      config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
      schema: {
        querystring: EMPTY,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateSpeedtestViewResponse },
      },
    },
    (request, reply) => handleSpeedtestStatus(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates/:id/speedtest/retest',
    {
      config: {
        ai: false,
        aiReason: '业务接口：是否开放给 AI 工作台另行评估',
        rateLimit: RATE_TRIGGER,
      },
      schema: {
        querystring: EMPTY,
        params: S.AggregateIdParams,
        body: S.AggregateSpeedtestRetestBody,
        response: { 202: S.AggregateSpeedtestRetestResponse },
      },
    },
    (request, reply) => handleSpeedtestRetest(ctx, request, reply),
  );
  app.get(
    '/api/v1/aggregates/:id/speedtest/history',
    {
      config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
      schema: {
        querystring: S.AggregateSpeedtestHistoryQuery,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateSpeedtestHistoryResponse },
      },
    },
    (request, reply) => handleSpeedtestHistory(ctx, request, reply),
  );
}
