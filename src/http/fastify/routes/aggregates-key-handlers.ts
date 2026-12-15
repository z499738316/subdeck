/* B3b 聚合访问密钥路由处理：HTTP 编排/审计/响应包裹；业务在 access-keys 服务。 */
import { adminUsername, sendCreated, sendData, sendNoContent, writeAudit } from './b3b-helpers.js';
import { idOf, publicBase } from './aggregates-handlers.js';

/** 聚合访问密钥服务 seam（本文件只调用这些方法）。 */
interface AccessKeyServiceLike {
  list(id: number): { items: unknown[]; meta: unknown };
  create(
    id: number,
    body: Record<string, unknown>,
    options: { baseUrl: string },
  ): { key: unknown; secret: unknown; url: unknown; audit: Record<string, unknown> };
  update(
    id: number,
    keyId: number,
    body: Record<string, unknown>,
  ): { key: unknown; audit: Record<string, unknown> };
  setEnabled(
    id: number,
    keyId: number,
    enabled: boolean,
  ): { key: unknown; audit: Record<string, unknown> };
  rotate(
    id: number,
    keyId: number,
    body: Record<string, unknown>,
    options: { baseUrl: string },
  ): {
    key: unknown;
    secret: unknown;
    url: unknown;
    audit: Record<string, unknown>;
  };
  remove(id: number, keyId: number): { audit: Record<string, unknown> };
  link(
    id: number,
    keyId: number,
    options: { baseUrl: string; input: Record<string, unknown> },
  ): {
    url: unknown;
    audit: Record<string, unknown>;
  };
}

/** 聚合服务 seam：审计需要当前聚合 id/name，密钥操作挂在 accessKeys。 */
interface AggregateServiceLike {
  get(id: number): { aggregate: { id: unknown; name: unknown } };
  accessKeys: AccessKeyServiceLike;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  params: Record<string, string>;
  headers: Record<string, unknown>;
  url: string;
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

interface RouteContext {
  services: { settingsService: { publicBase(raw: RouteRequest['raw']): { baseUrl: string } } };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface HandlerCtx {
  context: RouteContext;
  service: AggregateServiceLike;
}

async function auditKey(
  ctx: HandlerCtx,
  request: RouteRequest,
  action: string,
  detail: Record<string, unknown>,
) {
  const current = ctx.service.get(idOf(request));
  writeAudit(
    ctx.context,
    request,
    action,
    {
      targetType: 'aggregate',
      targetId: current.aggregate.id,
      targetName: current.aggregate.name,
      detail,
    },
    await adminUsername(ctx.context),
  );
}

export function handleKeysList(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.accessKeys.list(idOf(request));
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ data: result.items, meta: result.meta });
}

export async function handleKeyCreate(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.accessKeys.create(idOf(request), request.body || {}, {
    baseUrl: publicBase(ctx.context, request),
  });
  await auditKey(ctx, request, 'aggregate.key_create', result.audit);
  return sendCreated(reply, request, `${request.url.split('?')[0]}`, {
    key: result.key,
    secret: result.secret,
    url: result.url,
  });
}

export async function handleKeyUpdate(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.accessKeys.update(
    idOf(request),
    Number(request.params.keyId),
    request.body || {},
  );
  await auditKey(ctx, request, 'aggregate.key_update', result.audit);
  return sendData(reply, { key: result.key });
}

export async function handleKeySetEnabled(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const enabled = Boolean(request.body?.enabled);
  const result = ctx.service.accessKeys.setEnabled(
    idOf(request),
    Number(request.params.keyId),
    enabled,
  );
  await auditKey(
    ctx,
    request,
    enabled ? 'aggregate.key_enable' : 'aggregate.key_disable',
    result.audit,
  );
  return sendData(reply, { key: result.key });
}

export async function handleKeyRotate(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.accessKeys.rotate(
    idOf(request),
    Number(request.params.keyId),
    request.body || {},
    { baseUrl: publicBase(ctx.context, request) },
  );
  await auditKey(ctx, request, 'aggregate.key_rotate', result.audit);
  return sendData(reply, { key: result.key, secret: result.secret, url: result.url });
}

export async function handleKeyDelete(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.accessKeys.remove(idOf(request), Number(request.params.keyId));
  await auditKey(ctx, request, 'aggregate.key_delete', result.audit);
  return sendNoContent(reply);
}

export async function handleKeyLink(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.accessKeys.link(idOf(request), Number(request.params.keyId), {
    baseUrl: publicBase(ctx.context, request),
    input: request.body || {},
  });
  await auditKey(ctx, request, 'aggregate.key_link_copy', result.audit);
  return sendData(reply, { url: result.url });
}
