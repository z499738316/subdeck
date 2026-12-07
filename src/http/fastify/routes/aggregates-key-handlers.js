/* B3b 聚合访问密钥路由处理：HTTP 编排/审计/响应包裹；业务在 access-keys 服务。 */
import { adminUsername, sendCreated, sendData, sendNoContent, writeAudit } from './b3b-helpers.js';
import { idOf, publicBase } from './aggregates-handlers.js';

async function auditKey(ctx, request, action, detail) {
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

export function handleKeysList(ctx, request, reply) {
  const result = ctx.service.accessKeys.list(idOf(request));
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ data: result.items, meta: result.meta });
}

export async function handleKeyCreate(ctx, request, reply) {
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

export async function handleKeyUpdate(ctx, request, reply) {
  const result = ctx.service.accessKeys.update(
    idOf(request),
    Number(request.params.keyId),
    request.body || {},
  );
  await auditKey(ctx, request, 'aggregate.key_update', result.audit);
  return sendData(reply, { key: result.key });
}

export async function handleKeySetEnabled(ctx, request, reply) {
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

export async function handleKeyRotate(ctx, request, reply) {
  const result = ctx.service.accessKeys.rotate(
    idOf(request),
    Number(request.params.keyId),
    request.body || {},
    { baseUrl: publicBase(ctx.context, request) },
  );
  await auditKey(ctx, request, 'aggregate.key_rotate', result.audit);
  return sendData(reply, { key: result.key, secret: result.secret, url: result.url });
}

export async function handleKeyDelete(ctx, request, reply) {
  const result = ctx.service.accessKeys.remove(idOf(request), Number(request.params.keyId));
  await auditKey(ctx, request, 'aggregate.key_delete', result.audit);
  return sendNoContent(reply);
}

export async function handleKeyLink(ctx, request, reply) {
  const result = ctx.service.accessKeys.link(idOf(request), Number(request.params.keyId), {
    baseUrl: publicBase(ctx.context, request),
  });
  await auditKey(ctx, request, 'aggregate.key_link_copy', result.audit);
  return sendData(reply, { url: result.url });
}
