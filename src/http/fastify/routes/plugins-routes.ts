/*
 * 插件管理路由（/api/v1/plugins* 10 操作，L1 受限转换插件 MVP）。
 * - 全部仅管理员 Cookie 会话 + 全局 CSRF；所有 PAT 一律 403（路由表 + handler 二次断言）；
 * - 写/试运行限流：安装/更新/试运行 10/60s/IP，绑定/启停/卸载 30/60s/IP；
 * - 成功体 {data}，204 空体，错误统一错误出口；全部响应 no-store；
 * - 审计 8 动作仅白名单 detail（不含源码/正文/路径）。
 */
import { API_SCHEMAS } from '../contracts/index.js';
import { derefSchema } from './b4-route-utils.js';
import { sendData, sendNoContent } from './route-helpers.js';
import { adminUsername, writeAudit } from './audit-helper.js';
import { denyPatRequest } from './pat-cookie-only.js';
import type { PluginsService } from '../../../modules/plugins/service.js';

type SchemaName = keyof typeof API_SCHEMAS;

interface RouteRequest {
  auth?: { kind?: unknown; permission?: unknown };
  body?: unknown;
  query?: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
  method?: unknown;
  id?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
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
  put(
    path: string,
    options: unknown,
    handler: (request: RouteRequest, reply: RouteReply) => unknown,
  ): unknown;
  delete(
    path: string,
    options: unknown,
    handler: (request: RouteRequest, reply: RouteReply) => unknown,
  ): unknown;
}

interface RouteContext {
  services?: { plugins?: PluginsService };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

const BASE = '/api/v1/plugins';
const RATE_HEAVY = Object.freeze({ max: 10, windowMs: 60_000, key: 'ip' });
const RATE_BINDING = Object.freeze({ max: 30, windowMs: 60_000, key: 'ip' });

function schemaOf(name: SchemaName) {
  return derefSchema(API_SCHEMAS[name]);
}

function serviceOf(context: RouteContext): PluginsService {
  const service = context.services?.plugins;
  if (!service) throw new Error('plugins 服务未装配');
  return service;
}

function idOf(request: RouteRequest): string {
  return typeof request.params?.id === 'string' ? request.params.id : '';
}

async function audit(
  context: RouteContext,
  request: RouteRequest,
  action: string,
  id: string,
  detail: Record<string, unknown>,
): Promise<void> {
  writeAudit(
    context,
    request,
    action,
    { targetType: 'plugin', targetName: id, detail },
    await adminUsername(context),
  );
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  return sendData(reply, serviceOf(context).list());
}

async function handleOfficial(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  return sendData(reply, serviceOf(context).officialExample());
}

async function handleInstall(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const { detail } = serviceOf(context).install(request.body);
  await audit(context, request, 'plugin.install', detail.id, {
    id: detail.id,
    version: detail.version,
    hook: detail.hook,
    sourceBytes: detail.sourceBytes,
  });
  reply.header('Location', `${BASE}/${detail.id}`);
  return sendData(reply, detail, 201);
}

async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  return sendData(reply, serviceOf(context).get(idOf(request)));
}

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const id = idOf(request);
  const { detail, fromVersion } = serviceOf(context).update(id, request.body);
  await audit(context, request, 'plugin.update', id, {
    id,
    fromVersion,
    toVersion: detail.version,
    sourceBytes: detail.sourceBytes,
  });
  return sendData(reply, detail);
}

async function handleBindings(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const id = idOf(request);
  const { detail, changed, count, added, removed } = serviceOf(context).setBindings(
    id,
    request.body,
  );
  if (changed) {
    await audit(context, request, 'plugin.bindings_update', id, { id, count, added, removed });
  }
  return sendData(reply, detail);
}

async function handleEnable(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const id = idOf(request);
  const { detail, changed } = serviceOf(context).enable(id, request.body);
  if (changed) {
    await audit(context, request, 'plugin.enable', id, {
      id,
      version: detail.version,
      bindings: detail.boundCount,
    });
  }
  return sendData(reply, detail);
}

async function handleDisable(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const id = idOf(request);
  const { detail, changed } = serviceOf(context).disable(id, request.body);
  if (changed) {
    await audit(context, request, 'plugin.disable', id, { id, version: detail.version });
  }
  return sendData(reply, detail);
}

async function handleUninstall(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const id = idOf(request);
  const { version } = serviceOf(context).uninstall(id);
  await audit(context, request, 'plugin.uninstall', id, { id, version });
  return sendNoContent(reply);
}

async function handleTest(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const id = idOf(request);
  const { result, version } = await serviceOf(context).dryRun(id, request.body);
  const detail: Record<string, unknown> = { id, version, ok: result.ok };
  if (!result.ok) detail.errorCategory = result.errorCategory;
  await audit(context, request, 'plugin.test', id, detail);
  return sendData(reply, result);
}

const ID_SCHEMA = {
  querystring: schemaOf('EmptyQuery'),
  params: schemaOf('PluginIdParams'),
};

const DETAIL_RESPONSE = { 200: schemaOf('PluginDetailResponse') };

function registerListRoutes(app: RouteApp, context: RouteContext) {
  const listSchema = {
    querystring: schemaOf('EmptyQuery'),
    response: { 200: schemaOf('PluginListResponse') },
  };
  app.get(BASE, { schema: listSchema }, (request, reply) => handleList(context, request, reply));
  const exampleSchema = {
    querystring: schemaOf('EmptyQuery'),
    response: { 200: schemaOf('PluginOfficialExampleResponse') },
  };
  app.get(`${BASE}/examples/official`, { schema: exampleSchema }, (request, reply) =>
    handleOfficial(context, request, reply),
  );
  app.post(
    BASE,
    {
      config: { rateLimit: RATE_HEAVY },
      bodyLimit: 1048576,
      schema: {
        querystring: schemaOf('EmptyQuery'),
        body: schemaOf('PluginPackageRequest'),
        response: { 201: schemaOf('PluginDetailResponse') },
      },
    },
    (request, reply) => handleInstall(context, request, reply),
  );
}

function registerDetailRoutes(app: RouteApp, context: RouteContext) {
  app.get(
    `${BASE}/:id`,
    { schema: { ...ID_SCHEMA, response: DETAIL_RESPONSE } },
    (request, reply) => handleGet(context, request, reply),
  );
  app.put(
    `${BASE}/:id`,
    {
      config: { rateLimit: RATE_HEAVY },
      bodyLimit: 1048576,
      schema: { ...ID_SCHEMA, body: schemaOf('PluginPackageRequest'), response: DETAIL_RESPONSE },
    },
    (request, reply) => handleUpdate(context, request, reply),
  );
  app.put(
    `${BASE}/:id/bindings`,
    {
      config: { rateLimit: RATE_BINDING },
      schema: { ...ID_SCHEMA, body: schemaOf('PluginBindingsRequest'), response: DETAIL_RESPONSE },
    },
    (request, reply) => handleBindings(context, request, reply),
  );
  app.post(
    `${BASE}/:id/actions/enable`,
    {
      config: { rateLimit: RATE_BINDING },
      schema: { ...ID_SCHEMA, body: schemaOf('PluginEnableRequest'), response: DETAIL_RESPONSE },
    },
    (request, reply) => handleEnable(context, request, reply),
  );
}

function registerDangerAndTestRoutes(app: RouteApp, context: RouteContext) {
  app.post(
    `${BASE}/:id/actions/disable`,
    {
      config: { rateLimit: RATE_BINDING },
      schema: { ...ID_SCHEMA, body: schemaOf('EmptyBody'), response: DETAIL_RESPONSE },
    },
    (request, reply) => handleDisable(context, request, reply),
  );
  app.delete(
    `${BASE}/:id`,
    { config: { rateLimit: RATE_BINDING }, schema: ID_SCHEMA },
    (request, reply) => handleUninstall(context, request, reply),
  );
  app.post(
    `${BASE}/:id/actions/test`,
    {
      config: { rateLimit: RATE_HEAVY },
      bodyLimit: 1048576,
      schema: {
        ...ID_SCHEMA,
        body: schemaOf('PluginTestRequest'),
        response: { 200: schemaOf('PluginTestResponse') },
      },
    },
    (request, reply) => handleTest(context, request, reply),
  );
}

export function registerPluginsRoutes(app: RouteApp, context: RouteContext) {
  registerListRoutes(app, context);
  registerDetailRoutes(app, context);
  registerDangerAndTestRoutes(app, context);
}

export const PLUGIN_HANDLERS = Object.freeze({
  handleList,
  handleOfficial,
  handleInstall,
  handleGet,
  handleUpdate,
  handleBindings,
  handleEnable,
  handleDisable,
  handleUninstall,
  handleTest,
});
