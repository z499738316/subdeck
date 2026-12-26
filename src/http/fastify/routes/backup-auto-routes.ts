/*
 * 备份自动化路由（4.8.0）：配置读取/保存、状态查询、手动立即备份。
 * 全部 Cookie-only（PAT 403 由 pat/policy 拦截）、沿用全局 Origin/CSRF、no-store；
 * 错误体固定文案，不回显 URL/路径/凭据/口令。
 */
import { createApiError } from '../errors.js';
import { API_SCHEMAS } from '../contracts/index.js';
import {
  BACKUP_AUTO_CONFIG_RESPONSE,
  BACKUP_AUTO_STATUS_RESPONSE,
  BACKUP_AUTO_UPDATE,
} from '../contracts/backup-auto-contracts.js';
import { MANUAL_RATE_LIMIT } from '../../../modules/backup/constants.js';
import { EmptyBodySchema, sendData } from './route-helpers.js';
import { adminUsername, writeAudit } from './audit-helper.js';

/** 备份自动化服务 seam（本文件只调用这些方法）。 */
interface BackupAutoServiceLike {
  configView(): unknown;
  statusView(): unknown;
  updateConfig(body: Record<string, unknown>): {
    view: unknown;
    audit: Record<string, unknown>;
  };
  startManual(): unknown;
}

interface RouteContext {
  services?: { backupAuto?: BackupAutoServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params?: Record<string, string>;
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
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
}

function serviceOf(context: RouteContext) {
  const service = context.services?.backupAuto;
  if (!service) throw createApiError(503, 'unavailable', '备份服务暂不可用');
  return service;
}

function registerGetConfig(app: RouteApp, context: RouteContext) {
  app.get(
    '/api/v1/settings/backup/auto',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        response: { 200: BACKUP_AUTO_CONFIG_RESPONSE },
      },
    },
    async (request, reply) => {
      sendData(reply, serviceOf(context).configView());
    },
  );
}

async function saveConfig(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = serviceOf(context);
  const { view, audit } = service.updateConfig(request.body || {});
  writeAudit(
    context,
    request,
    'backup.config_update',
    { targetType: 'settings', targetName: '自动备份', detail: audit },
    await adminUsername(context),
  );
  sendData(reply, view);
}

function registerUpdateConfig(app: RouteApp, context: RouteContext) {
  app.put(
    '/api/v1/settings/backup/auto',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: BACKUP_AUTO_UPDATE,
        response: { 200: BACKUP_AUTO_CONFIG_RESPONSE },
      },
    },
    (request, reply) => saveConfig(context, request, reply),
  );
}

function registerStatus(app: RouteApp, context: RouteContext) {
  app.get(
    '/api/v1/settings/backup/auto/status',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        response: { 200: BACKUP_AUTO_STATUS_RESPONSE },
      },
    },
    async (request, reply) => {
      sendData(reply, serviceOf(context).statusView());
    },
  );
}

async function startRun(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = serviceOf(context);
  const status = service.startManual();
  writeAudit(
    context,
    request,
    'backup.run_manual',
    { targetType: 'settings', targetName: '自动备份', detail: { result: 'started' } },
    await adminUsername(context),
  );
  sendData(reply, status, 202);
}

function registerRun(app: RouteApp, context: RouteContext) {
  app.post(
    '/api/v1/settings/backup/auto/run',
    {
      config: {
        ai: false,
        aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
        rateLimit: MANUAL_RATE_LIMIT,
      },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: EmptyBodySchema,
        response: { 202: BACKUP_AUTO_STATUS_RESPONSE },
      },
    },
    (request, reply) => startRun(context, request, reply),
  );
}

export function registerBackupAutoRoutes(app: RouteApp, context: RouteContext) {
  registerGetConfig(app, context);
  registerUpdateConfig(app, context);
  registerStatus(app, context);
  registerRun(app, context);
}
