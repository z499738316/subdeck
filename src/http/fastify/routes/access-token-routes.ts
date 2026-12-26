/*
 * 管理 API 访问令牌（PAT）管理路由（4.7.0）。
 *
 * - 四个操作都只允许管理员 Cookie 会话：guard 的路由策略先 403 并写
 *   pat.write_denied；handler 内再做一次断言（纵深防御，防止未来绕过 guard）；
 * - 列表固定掩码；创建 201 的 token 是明文唯一出现位置；吊销 204 幂等；
 *   purge（物理删除）仅已吊销行可删，先快照后条件删除，204 无响应体；
 * - 响应统一 no-store；审计 pat.create / pat.revoke / pat.purge 只写
 *   id/名称/权限/吊销时间/结果，不写明文/哈希/掩码。
 */
import { API_SCHEMAS } from '../contracts/index.js';
import { createApiError } from '../errors.js';
import { derefSchema } from './b4-route-utils.js';
import { sendData, sendNoContent } from './route-helpers.js';
import { adminUsername, writeAudit } from './audit-helper.js';

const LIST_PATH = '/api/v1/settings/access-tokens';

/** 契约 schema 名：只接受 registry 里存在的字面量键。 */
type SchemaName = keyof typeof API_SCHEMAS;

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  auth?: { kind?: unknown };
  body?: Record<string, unknown>;
  params: Record<string, string>;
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

/** Fastify app seam（只声明本文件注册的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

/** PAT 管理服务 seam（由组合根注入）。 */
interface PatServiceLike {
  list(): { items: unknown[]; meta: unknown };
  create(body: unknown): {
    item: { id: unknown; name: unknown; permission: unknown; expiresAt: unknown };
    token: unknown;
  };
  revoke(id: number): {
    changed: unknown;
    item: { id: unknown; name: unknown };
    previousStatus: unknown;
  };
  purge(id: number): { id: unknown; name: unknown; permission: unknown; revokedAt: unknown };
}

interface RouteContext {
  services?: { patService?: PatServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

function schemaOf(name: SchemaName) {
  return derefSchema(API_SCHEMAS[name]);
}

function assertCookieSession(request: RouteRequest) {
  if (request.auth?.kind === 'pat') throw createApiError(403, 'forbidden');
}

function patServiceOf(context: RouteContext) {
  const service = context.services?.patService;
  if (!service) throw createApiError(500, 'internal_error');
  return service;
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  assertCookieSession(request);
  const { items, meta } = patServiceOf(context).list();
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ data: items, meta });
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleRevoke(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handlePurge(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  assertCookieSession(request);
  const snapshot = patServiceOf(context).purge(Number(request.params.id));
  // detail 显式构造恰为 { revokedAt, permission, result }：revokedAt 取库内首次
  // 吊销时间原值；禁止 spread PatRow/PatView，避免哈希/掩码进入审计。
  writeAudit(
    context,
    request,
    'pat.purge',
    {
      targetType: 'pat_token',
      targetId: snapshot.id,
      targetName: snapshot.name,
      detail: {
        revokedAt: snapshot.revokedAt,
        permission: snapshot.permission,
        result: 'success',
      },
    },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

export function registerAccessTokenRoutes(app: RouteApp, context: RouteContext) {
  app.get(
    LIST_PATH,
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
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
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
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
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: schemaOf('EmptyQuery'),
        params: schemaOf('PatTokenIdParams'),
      },
    },
    (request, reply) => handleRevoke(context, request, reply),
  );
  app.post(
    `${LIST_PATH}/:id/actions/purge`,
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: schemaOf('EmptyQuery'),
        body: schemaOf('EmptyBody'),
        params: schemaOf('PatTokenIdParams'),
      },
    },
    (request, reply) => handlePurge(context, request, reply),
  );
}
