/*
 * 管理 API 访问令牌（PAT）管理路由（4.7.0）。
 *
 * - 三个操作都只允许管理员 Cookie 会话：guard 的路由策略先 403 并写
 *   pat.write_denied；handler 内再做一次断言（纵深防御，防止未来绕过 guard）；
 * - 列表固定掩码；创建 201 的 token 是明文唯一出现位置；吊销 204 幂等；
 * - 响应统一 no-store；审计 pat.create / pat.revoke 只写 id/名称/权限/过期/结果。
 */
import { API_SCHEMAS } from '../contracts/index.js';
import { createApiError } from '../errors.js';
import { derefSchema } from './b4-route-utils.js';
import { sendData, sendNoContent } from './route-helpers.js';
import { adminUsername, writeAudit } from './audit-helper.js';

const LIST_PATH = '/api/v1/settings/access-tokens';

function schemaOf(name) {
  return derefSchema(API_SCHEMAS[name]);
}

function assertCookieSession(request) {
  if (request.auth?.kind === 'pat') throw createApiError(403, 'forbidden');
}

function patServiceOf(context) {
  const service = context.services?.patService;
  if (!service) throw createApiError(500, 'internal_error');
  return service;
}

async function handleList(context, request, reply) {
  assertCookieSession(request);
  const { items, meta } = patServiceOf(context).list();
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ data: items, meta });
}

async function handleCreate(context, request, reply) {
  assertCookieSession(request);
  const result = patServiceOf(context).create(request.body || {});
  writeAudit(
    context,
    request,
    'pat.create',
    {
      targetType: 'pat_token',
      targetId: result.item.id,
      targetName: result.item.name,
      detail: {
        permission: result.item.permission,
        expiresAt: result.item.expiresAt,
        result: 'success',
      },
    },
    await adminUsername(context),
  );
  reply.header('Location', LIST_PATH);
  return sendData(reply, { token: result.token, item: result.item }, 201);
}

async function handleRevoke(context, request, reply) {
  assertCookieSession(request);
  const result = patServiceOf(context).revoke(Number(request.params.id));
  if (result.changed) {
    writeAudit(
      context,
      request,
      'pat.revoke',
      {
        targetType: 'pat_token',
        targetId: result.item.id,
        targetName: result.item.name,
        detail: { result: 'success', previousStatus: result.previousStatus },
      },
      await adminUsername(context),
    );
  }
  return sendNoContent(reply);
}

export function registerAccessTokenRoutes(app, context) {
  app.get(
    LIST_PATH,
    {
      schema: {
        querystring: schemaOf('EmptyQuery'),
        response: { 200: schemaOf('PatTokenListResponse') },
      },
    },
    (request, reply) => handleList(context, request, reply),
  );
  app.post(
    LIST_PATH,
    {
      schema: {
        querystring: schemaOf('EmptyQuery'),
        body: schemaOf('PatTokenCreateRequest'),
        response: { 201: schemaOf('PatTokenCreateResponse') },
      },
    },
    (request, reply) => handleCreate(context, request, reply),
  );
  app.delete(
    `${LIST_PATH}/:id`,
    {
      schema: {
        querystring: schemaOf('EmptyQuery'),
        params: schemaOf('PatTokenIdParams'),
      },
    },
    (request, reply) => handleRevoke(context, request, reply),
  );
}
