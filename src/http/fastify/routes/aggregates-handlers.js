/* B3b aggregates 路由：HTTP 编排/审计/ETag/限流；业务在 management 服务。 */
import { assertIfMatch, etagForRevision, preconditionFailed } from '../../../modules/b3b/etag.js';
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

export function idOf(request) {
  return Number(request.params.id);
}

export function setEtag(reply, revision) {
  reply.header('ETag', etagForRevision(revision));
}

export function conflictOrThrow(reply, result) {
  if (result && result.conflict) throw preconditionFailed(reply, result.currentRevision);
  return result;
}

export function publicBase(context, request) {
  try {
    return context.services.settingsService.publicBase(request.raw).baseUrl;
  } catch {
    return '';
  }
}

async function audit(context, request, action, aggregate, detail = {}) {
  writeAudit(
    context,
    request,
    action,
    { targetType: 'aggregate', targetId: aggregate.id, targetName: aggregate.name, detail },
    await adminUsername(context),
  );
}

export function handleList(ctx, request, reply) {
  const result = ctx.service.list(request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

export async function handleCreate(ctx, request, reply) {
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

export async function handlePreview(ctx, request, reply) {
  const preview = await ctx.service.preview(request.body || {}, publicBase(ctx.context, request));
  return sendData(reply, preview);
}

export function handleGet(ctx, request, reply) {
  const result = ctx.service.get(idOf(request));
  setEtag(reply, result.revision);
  return sendData(reply, result.aggregate);
}

export async function handleUpdate(ctx, request, reply) {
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

export async function handleRemove(ctx, request, reply) {
  const current = ctx.service.get(idOf(request));
  const revision = assertIfMatch(request, reply, current.revision);
  const result = conflictOrThrow(reply, await ctx.service.remove(idOf(request), revision));
  await audit(ctx.context, request, 'aggregate.delete', current.aggregate, result.audit);
  return sendNoContent(reply);
}

export function handleProfilePreview(ctx, request, reply) {
  return sendData(
    reply,
    ctx.service.profilePreview(idOf(request), publicBase(ctx.context, request)),
  );
}

export async function handleProfileDownload(ctx, request, reply) {
  const result = ctx.service.profileDownload(idOf(request), publicBase(ctx.context, request));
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

export async function handlePrepareLinks(ctx, request, reply) {
  const result = ctx.service.prepareLinks(idOf(request));
  await audit(ctx.context, request, 'aggregate.prepare_links', result.aggregate, {
    created: result.created,
    links: result.links.length,
  });
  return sendData(reply, { created: result.created, links: result.links });
}

export function handleVersions(ctx, request, reply) {
  const result = ctx.service.listProfileVersions(idOf(request), request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

export function handleDiff(ctx, request, reply) {
  const query = request.query || {};
  return sendData(reply, ctx.service.diffProfileVersions(idOf(request), query.from, query.to));
}

export async function handleRestore(ctx, request, reply) {
  const current = ctx.service.get(idOf(request));
  const revision = assertIfMatch(request, reply, current.revision);
  const result = conflictOrThrow(
    reply,
    ctx.service.restoreProfileVersion(idOf(request), Number(request.params.versionId), revision),
  );
  setEtag(reply, result.aggregate.revision);
  await audit(ctx.context, request, 'aggregate.profile_restore', result.aggregate, result.audit);
  return sendData(reply, {
    aggregate: result.aggregate,
    version: result.version,
    restoredFromVersionNo: result.restoredFromVersionNo,
  });
}

export function handleBudgetGet(ctx, request, reply) {
  return sendData(reply, ctx.service.aiBudgetGet(idOf(request)));
}

export async function handleBudgetUpdate(ctx, request, reply) {
  const current = ctx.service.get(idOf(request));
  const result = conflictOrThrow(
    reply,
    ctx.service.aiBudgetUpdate(idOf(request), request.body || {}),
  );
  await audit(ctx.context, request, 'aggregate.ai_budget_update', current.aggregate, result.audit);
  return sendData(reply, { budget: result.budget, usage: result.usage });
}

export async function handleSetEnabled(ctx, request, reply) {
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

export async function handleClearCache(ctx, request, reply) {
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

export async function handleLink(ctx, request, reply) {
  const current = ctx.service.get(idOf(request));
  const result = ctx.service.buildLink(
    idOf(request),
    request.body || {},
    publicBase(ctx.context, request),
  );
  await audit(ctx.context, request, 'aggregate.link', current.aggregate, result.audit);
  return sendData(reply, result.link);
}
