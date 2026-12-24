/* B3b aggregates 路由：HTTP 编排/审计/ETag/限流；业务在 management 服务。 */
import { assertIfMatch, etagForRevision, preconditionFailed } from '../../../modules/b3b/etag.js';
import type { SpeedtestServiceLike } from './aggregates-speedtest-routes.js';
import {
  adminUsername,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  writeAudit,
} from './b3b-helpers.js';
import { denyPatBodyFields, denyPatCookieOnly, isPatRequest } from './pat-cookie-only.js';

// 聚合 accessToken 写入等同访问密钥创建/轮换/删除（含 null/'' 清空），仅 Cookie 会话。
const PAT_TOKEN_FIELDS = ['accessToken'];
// AI/整包聚合在未提交 accessToken 时会自动生成访问密钥，PAT 创建同样按密钥创建处理。
const AUTO_KEY_KINDS = new Set(['ai', 'profile']);

/** 聚合视图最小 seam：审计与 Location 只读 id/name/revision。 */
interface AggregateViewLike {
  id: unknown;
  name: unknown;
  revision: unknown;
}

/** 聚合管理服务 seam（本文件只调用这些方法）。 */
interface AggregateServiceLike {
  /** 015 节点测速（路由实现见 aggregates-speedtest-routes.ts；这里只声明成员以进入 service 类型）。 */
  speedtest: SpeedtestServiceLike;
  list(query: Record<string, unknown>): {
    items: unknown[];
    pagination: unknown;
    meta?: unknown;
  };
  create(body: Record<string, unknown>): {
    aggregate: AggregateViewLike;
    warnings: unknown;
    audit: Record<string, unknown>;
  };
  preview(body: Record<string, unknown>, baseUrl: string): unknown;
  get(id: number): { revision: unknown; aggregate: AggregateViewLike };
  update(
    id: number,
    body: Record<string, unknown>,
    revision: number,
  ): { aggregate: AggregateViewLike; warnings: unknown; audit: Record<string, unknown> };
  remove(id: number, revision: number): { audit: Record<string, unknown> };
  profilePreview(id: number, baseUrl: string): Promise<unknown>;
  profileDownload(
    id: number,
    baseUrl: string,
  ): Promise<{ aggregate: AggregateViewLike; content: string; filename: string }>;
  prepareLinks(id: number): Promise<{
    aggregate: AggregateViewLike;
    created: unknown;
    links: unknown[];
    warnings?: unknown[];
  }>;
  listAggregateVersions(
    id: number,
    query: Record<string, unknown>,
  ): { items: unknown[]; pagination: unknown; meta?: unknown };
  getAggregateVersion(id: number, versionId: number): unknown;
  diffAggregateVersions(id: number, from: unknown, to: unknown): unknown;
  restoreAggregateVersion(
    id: number,
    versionId: number,
    revision: number,
  ): Promise<{
    aggregate: AggregateViewLike;
    version: unknown;
    restoredFromVersionNo: unknown;
    audit: Record<string, unknown>;
  }>;
  aiBudgetGet(id: number): unknown;
  aiBudgetUpdate(
    id: number,
    body: Record<string, unknown>,
  ): { budget: unknown; usage: unknown; audit: Record<string, unknown> };
  setEnabled(
    id: number,
    enabled: boolean,
    revision: number,
  ): { aggregate: AggregateViewLike; audit: Record<string, unknown> };
  clearContentCache(id: number): { audit: Record<string, unknown> };
  buildLink(
    id: number,
    body: Record<string, unknown>,
    baseUrl: string,
  ): { link: unknown; audit: Record<string, unknown> };
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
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

interface SettingsServiceLike {
  publicBase(raw: RouteRequest['raw']): { baseUrl: string };
}

interface RouteContext {
  services: { settingsService: SettingsServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** handler 上下文：路由模块把服务与注入上下文分开传递。 */
interface HandlerCtx {
  context: RouteContext;
  service: AggregateServiceLike;
}

interface ConflictResult {
  conflict?: unknown;
  currentRevision?: unknown;
  [key: string]: unknown;
}

export function idOf(request: RouteRequest) {
  return Number(request.params.id);
}

export function setEtag(reply: RouteReply, revision: unknown) {
  reply.header('ETag', etagForRevision(revision));
}

export function conflictOrThrow<T extends ConflictResult>(reply: RouteReply, result: T): T {
  if (result && result.conflict) throw preconditionFailed(reply, result.currentRevision);
  return result;
}

export function publicBase(context: RouteContext, request: RouteRequest) {
  try {
    return context.services.settingsService.publicBase(request.raw).baseUrl;
  } catch {
    return '';
  }
}

async function audit(
  context: RouteContext,
  request: RouteRequest,
  action: string,
  aggregate: AggregateViewLike,
  detail: Record<string, unknown> = {},
) {
  writeAudit(
    context,
    request,
    action,
    { targetType: 'aggregate', targetId: aggregate.id, targetName: aggregate.name, detail },
    await adminUsername(context),
  );
}

export function handleList(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.list(request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

export async function handleCreate(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  await denyPatBodyFields(ctx.context, request, PAT_TOKEN_FIELDS);
  if (isPatRequest(request) && AUTO_KEY_KINDS.has(String(request.body?.kind || ''))) {
    await denyPatCookieOnly(ctx.context, request);
  }
  const result = await ctx.service.create(request.body || {});
  await audit(ctx.context, request, 'aggregate.create', result.aggregate, result.audit);
  return sendCreated(reply, request, `/api/v1/aggregates/${result.aggregate.id}`, {
    aggregate: result.aggregate,
    warnings: result.warnings,
  });
}

export async function handlePreview(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const preview = await ctx.service.preview(request.body || {}, publicBase(ctx.context, request));
  return sendData(reply, preview);
}

export function handleGet(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const result = ctx.service.get(idOf(request));
  setEtag(reply, result.revision);
  return sendData(reply, result.aggregate);
}

export async function handleUpdate(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  await denyPatBodyFields(ctx.context, request, PAT_TOKEN_FIELDS);
  const current = ctx.service.get(idOf(request));
  const revision = assertIfMatch(request, reply, current.revision);
  const result = conflictOrThrow(
    reply,
    await ctx.service.update(idOf(request), request.body || {}, revision),
  );
  setEtag(reply, result.aggregate.revision);
  await audit(ctx.context, request, 'aggregate.update', result.aggregate, result.audit);
  return sendData(reply, { aggregate: result.aggregate, warnings: result.warnings });
}

export async function handleRemove(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const current = ctx.service.get(idOf(request));
  const revision = assertIfMatch(request, reply, current.revision);
  const result = conflictOrThrow(reply, await ctx.service.remove(idOf(request), revision));
  await audit(ctx.context, request, 'aggregate.delete', current.aggregate, result.audit);
  return sendNoContent(reply);
}

export async function handleProfilePreview(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  return sendData(
    reply,
    await ctx.service.profilePreview(idOf(request), publicBase(ctx.context, request)),
  );
}

export async function handleProfileDownload(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const result = await ctx.service.profileDownload(idOf(request), publicBase(ctx.context, request));
  await audit(ctx.context, request, 'aggregate.profile_download', result.aggregate, {
    kind: 'profile',
    bytes: Buffer.byteLength(result.content, 'utf8'),
  });
  reply
    .header('Cache-Control', 'no-store')
    .header('Content-Type', 'text/yaml; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="${result.filename}"`)
    .header('Content-Length', String(Buffer.byteLength(result.content, 'utf8')))
    .header('X-Content-Type-Options', 'nosniff');
  return reply.send(result.content);
}

export async function handlePrepareLinks(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const result = await ctx.service.prepareLinks(idOf(request));
  await audit(ctx.context, request, 'aggregate.prepare_links', result.aggregate, {
    created: result.created,
    links: result.links.length,
  });
  return sendData(reply, {
    created: result.created,
    links: result.links,
    warnings: result.warnings || [],
  });
}

export function handleVersions(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  reply.header('Cache-Control', 'no-store');
  const result = ctx.service.listAggregateVersions(idOf(request), request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

export function handleVersionGet(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  reply.header('Cache-Control', 'no-store');
  return sendData(
    reply,
    ctx.service.getAggregateVersion(idOf(request), Number(request.params.versionId)),
  );
}

export function handleDiff(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  reply.header('Cache-Control', 'no-store');
  const query = request.query || {};
  return sendData(reply, ctx.service.diffAggregateVersions(idOf(request), query.from, query.to));
}

export async function handleRestore(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  reply.header('Cache-Control', 'no-store');
  const current = ctx.service.get(idOf(request));
  const revision = assertIfMatch(request, reply, current.revision);
  const result = conflictOrThrow(
    reply,
    await ctx.service.restoreAggregateVersion(
      idOf(request),
      Number(request.params.versionId),
      revision,
    ),
  );
  setEtag(reply, result.aggregate.revision);
  await audit(ctx.context, request, 'aggregate.version_restore', result.aggregate, result.audit);
  return sendData(reply, {
    aggregate: result.aggregate,
    version: result.version,
    restoredFromVersionNo: result.restoredFromVersionNo,
  });
}

export function handleBudgetGet(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, ctx.service.aiBudgetGet(idOf(request)));
}

export async function handleBudgetUpdate(
  ctx: HandlerCtx,
  request: RouteRequest,
  reply: RouteReply,
) {
  const current = ctx.service.get(idOf(request));
  const result = conflictOrThrow(
    reply,
    ctx.service.aiBudgetUpdate(idOf(request), request.body || {}),
  );
  await audit(ctx.context, request, 'aggregate.ai_budget_update', current.aggregate, result.audit);
  return sendData(reply, { budget: result.budget, usage: result.usage });
}

export async function handleSetEnabled(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const current = ctx.service.get(idOf(request));
  const revision = assertIfMatch(request, reply, current.revision);
  const enabled = Boolean(request.body?.enabled);
  const result = conflictOrThrow(reply, ctx.service.setEnabled(idOf(request), enabled, revision));
  setEtag(reply, result.aggregate.revision);
  await audit(
    ctx.context,
    request,
    enabled ? 'aggregate.enable' : 'aggregate.disable',
    result.aggregate,
    result.audit,
  );
  return sendData(reply, { aggregate: result.aggregate });
}

export async function handleClearCache(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const current = ctx.service.get(idOf(request));
  const result = ctx.service.clearContentCache(idOf(request));
  await audit(
    ctx.context,
    request,
    'aggregate.content_cache_clear',
    current.aggregate,
    result.audit,
  );
  return sendNoContent(reply);
}

export async function handleLink(ctx: HandlerCtx, request: RouteRequest, reply: RouteReply) {
  const current = ctx.service.get(idOf(request));
  const result = ctx.service.buildLink(
    idOf(request),
    request.body || {},
    publicBase(ctx.context, request),
  );
  await audit(ctx.context, request, 'aggregate.link', current.aggregate, result.audit);
  return sendData(reply, result.link);
}
