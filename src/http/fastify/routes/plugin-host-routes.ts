/*
 * L2 插件管理路由（/api/v1/extensions/plugins*，17 路径 / 20 操作）。
 * - 仅管理员 Cookie 会话 + 全局 CSRF；所有 PAT 一律 403（路由表 + handler 二次断言）；
 * - 重接口 10/60s/IP；其他写 30/60s/IP；ui-token 60/60s/IP；GET 不额外限流；
 * - multipart 上传路由显式 config.multipart=true 通过请求准入（不走 external）；
 * - 服务内部完成审计/校验；路由只处理传输层与安全头。
 */
import { sendData, sendNoContent } from './route-helpers.js';
import {
  BASE,
  EMPTY_QUERY,
  ID_PARAMS,
  RATE_HEAVY,
  RATE_TOKEN,
  RATE_WRITE,
  auditMetaOf,
  denyPatRequest,
  schemaOf,
  serviceOf,
} from './plugin-host-route-helpers.js';
import type { RouteApp, RouteContext } from './plugin-host-route-helpers.js';
import { AI_SENSITIVE_DECL } from '../security.js';
import {
  checkUpdatesHandler,
  installHandler,
  previewHandler,
  simpleHandler,
  upgradeHandler,
} from './plugin-host-route-handlers.js';

function registerFixedRoutes(app: RouteApp, context: RouteContext) {
  app.get(
    BASE,
    {
      config: { ...AI_SENSITIVE_DECL },
      schema: { querystring: EMPTY_QUERY, response: { 200: schemaOf('PluginHostListResponse') } },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(reply, serviceOf(context).list());
    },
  );
  app.post(
    BASE,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_HEAVY, multipart: true },
      bodyLimit: 22 * 1024 * 1024,
      schema: { querystring: EMPTY_QUERY, response: { 201: schemaOf('PluginHostDetailResponse') } },
    },
    (request, reply) => installHandler(context, request, reply),
  );
  app.post(
    `${BASE}/preview`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_HEAVY, multipart: true },
      bodyLimit: 22 * 1024 * 1024,
      schema: {
        querystring: EMPTY_QUERY,
        response: { 200: schemaOf('PluginHostPreviewResponse') },
      },
    },
    (request, reply) => previewHandler(context, request, reply),
  );
  app.post(
    `${BASE}/check-updates`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_HEAVY },
      schema: {
        querystring: EMPTY_QUERY,
        body: schemaOf('PluginHostCheckUpdatesRequest'),
        response: { 200: schemaOf('PluginHostCheckUpdatesResponse') },
      },
    },
    (request, reply) => checkUpdatesHandler(context, request, reply),
  );
}

function registerDetailCoreRoutes(app: RouteApp, context: RouteContext) {
  const idSchema = { params: ID_PARAMS, querystring: EMPTY_QUERY };
  app.get(
    `${BASE}/:id`,
    {
      config: { ...AI_SENSITIVE_DECL },
      schema: { ...idSchema, response: { 200: schemaOf('PluginHostDetailResponse') } },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(reply, serviceOf(context).get(request.params.id));
    },
  );
  app.delete(
    `${BASE}/:id`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_WRITE },
      schema: {
        ...idSchema,
        body: schemaOf('PluginHostUninstallRequest'),
      },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      await serviceOf(context).uninstall(
        request.params.id,
        request.body,
        await auditMetaOf(context, request),
      );
      return sendNoContent(reply);
    },
  );
  app.get(
    `${BASE}/:id/config`,
    {
      config: { ...AI_SENSITIVE_DECL },
      schema: { ...idSchema, response: { 200: schemaOf('PluginHostConfigResponse') } },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(reply, serviceOf(context).getConfig(request.params.id));
    },
  );
  registerConfigSaveRoute(app, context);
}

function registerConfigSaveRoute(app: RouteApp, context: RouteContext) {
  const idSchema = { params: ID_PARAMS, querystring: EMPTY_QUERY };
  app.put(
    `${BASE}/:id/config`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_WRITE },
      schema: {
        ...idSchema,
        body: schemaOf('PluginHostConfigRequest'),
        response: { 200: schemaOf('PluginHostConfigResponse') },
      },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(
        reply,
        await serviceOf(context).saveConfig(
          request.params.id,
          request.body,
          await auditMetaOf(context, request),
        ),
      );
    },
  );
}

function registerDetailLogTokenRoutes(app: RouteApp, context: RouteContext) {
  const idSchema = { params: ID_PARAMS, querystring: EMPTY_QUERY };
  app.get(
    `${BASE}/:id/logs`,
    {
      config: { ...AI_SENSITIVE_DECL },
      schema: {
        ...idSchema,
        querystring: schemaOf('PluginHostLogsQuery'),
        response: { 200: schemaOf('PluginHostLogsResponse') },
      },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      const query = request.query as { level?: string; limit?: number; before?: string };
      return sendData(reply, {
        items: serviceOf(context).logs(request.params.id, query),
      });
    },
  );
  app.get(
    `${BASE}/:id/logs/download`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_WRITE },
      schema: idSchema,
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      const result = serviceOf(context).downloadLogs(request.params.id);
      reply.header('Cache-Control', 'no-store');
      reply.header('Content-Disposition', `attachment; filename="${result.filename}"`);
      return reply.type('text/plain; charset=utf-8').send(result.bytes);
    },
  );
  app.get(
    `${BASE}/:id/ui-token`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_TOKEN },
      schema: { ...idSchema, response: { 200: schemaOf('PluginHostTokenResponse') } },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(
        reply,
        serviceOf(context).issueUiToken(request.params.id, await auditMetaOf(context, request)),
      );
    },
  );
}

function registerActionRoutes(app: RouteApp, context: RouteContext) {
  for (const action of ['start', 'stop', 'restart', 'enable', 'disable'] as const) {
    app.post(
      `${BASE}/:id/actions/${action}`,
      {
        config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_WRITE },
        schema: {
          params: ID_PARAMS,
          querystring: EMPTY_QUERY,
          body: schemaOf('EmptyBody'),
          response: { 200: schemaOf('PluginHostDetailResponse') },
        },
      },
      simpleHandler(action).bind(null, context),
    );
  }
}

function registerRollbackRoute(app: RouteApp, context: RouteContext) {
  app.post(
    `${BASE}/:id/rollback`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_WRITE },
      schema: {
        params: ID_PARAMS,
        querystring: EMPTY_QUERY,
        body: schemaOf('PluginHostRollbackRequest'),
        response: { 200: schemaOf('PluginHostDetailResponse') },
      },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(
        reply,
        await serviceOf(context).rollback(
          request.params.id,
          request.body,
          await auditMetaOf(context, request),
        ),
      );
    },
  );
}
function registerConfigAndUpgradeRoutes(app: RouteApp, context: RouteContext) {
  registerRollbackRoute(app, context);
  app.post(
    `${BASE}/:id/upgrade`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_HEAVY, multipart: true },
      bodyLimit: 22 * 1024 * 1024,
      schema: {
        params: ID_PARAMS,
        querystring: EMPTY_QUERY,
        response: { 200: schemaOf('PluginHostDetailResponse') },
      },
    },
    (request, reply) => upgradeHandler(context, request, reply),
  );
  app.put(
    `${BASE}/:id/settings`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_WRITE },
      schema: {
        params: ID_PARAMS,
        querystring: EMPTY_QUERY,
        body: schemaOf('PluginHostSettingsRequest'),
        response: { 200: schemaOf('PluginHostDetailResponse') },
      },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(
        reply,
        await serviceOf(context).updateSettings(
          request.params.id,
          request.body,
          await auditMetaOf(context, request),
        ),
      );
    },
  );
}

/** 显示名写入口（01 §2.1）：与 settings 同为其他写限流档（30/60s/IP）。 */
function registerDisplayNameRoute(app: RouteApp, context: RouteContext) {
  app.put(
    `${BASE}/:id/display-name`,
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: RATE_WRITE },
      schema: {
        params: ID_PARAMS,
        querystring: EMPTY_QUERY,
        body: schemaOf('PluginHostDisplayNameRequest'),
        response: { 200: schemaOf('PluginHostDetailResponse') },
      },
    },
    async (request, reply) => {
      await denyPatRequest(context, request);
      return sendData(
        reply,
        await serviceOf(context).updateDisplayName(
          request.params.id,
          request.body,
          await auditMetaOf(context, request),
        ),
      );
    },
  );
}

export function registerPluginHostRoutes(app: RouteApp, context: RouteContext): void {
  registerFixedRoutes(app, context);
  registerDetailCoreRoutes(app, context);
  registerDetailLogTokenRoutes(app, context);
  registerConfigAndUpgradeRoutes(app, context);
  registerDisplayNameRoute(app, context);
  registerActionRoutes(app, context);
}
