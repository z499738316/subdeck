/*
 * B3a settings 路由（4.1 起只挂根 /api/v1；会话 Cookie 走 @fastify/cookie）。
 * 只做 HTTP 编排：严格 schema、审计、no-store；业务规则在 3.0 服务里。
 */
import { createApiError } from '../errors.js';
import { HttpError } from '../../../infra/errors.js';
import { resolveSafeTarget } from '../../../infra/outbound-http.js';
import { clearSessionCookie } from '../auth-routes.js';
import { API_SCHEMAS } from '../contracts/index.js';
import {
  AUTOMATION_UPDATE,
  BACKUP_EXPORT_REQUEST,
  PASSWORD_UPDATE_REQUEST,
  PASSWORD_UPDATE_RESPONSE,
  PRICING_PREVIEW_REQUEST,
  PRICING_PREVIEW_RESPONSE,
  SETTINGS_RESPONSE,
  SETTINGS_UPDATE,
} from '../contracts/settings-contracts.js';
import { createTarGz } from '../../../modules/backup/tar.js';
import { sendData } from './route-helpers.js';
import { registerTwoFactorRoutes } from './two-factor-routes.js';
import { adminUsername, writeAudit } from './audit-helper.js';
import {
  credentialsUpdateAudit,
  settingsUpdateAudit,
} from '../../../modules/audit-detail/core/settings-only.js';

const PASSWORD_RATE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const BACKUP_EXPORT_RATE_LIMIT = { max: 2, windowMs: 300_000, key: 'ip' };

/** 设置状态 seam：审计只读取 apiKey 是否已设置的布尔标签。 */
interface SettingsStateLike {
  aiApiKeySet?: unknown;
  [key: string]: unknown;
}

interface RetentionCleanupView {
  status: 'done' | 'failed';
  deleted: number;
  error?: string;
}

interface SettingsServiceLike {
  view(): unknown;
  publicBase(raw: unknown): { baseUrl?: unknown };
  update(body: Record<string, unknown>): {
    before: SettingsStateLike;
    after: SettingsStateLike;
    retentionCleanup?: RetentionCleanupView;
  };
  /** B-1：自动运行两键唯一写入口（专用 Cookie-only 端点消费）。 */
  updateAutomation(body: Record<string, unknown>): {
    before: SettingsStateLike;
    after: SettingsStateLike;
  };
}

interface AuthServiceLike {
  verifyAdminPassword(password: unknown): Promise<boolean>;
  getAdminUsername(): string;
  isValidAdminUsername(username: unknown): boolean;
  setAdminUsername(username: unknown): void;
  setAdminPassword(password: unknown): Promise<void>;
}

interface BackupExportServiceLike {
  createBundle(): Promise<{
    entries: unknown;
    info: { row_counts?: Record<string, unknown> };
  }>;
}

interface RouteContext {
  services: {
    settingsService: SettingsServiceLike;
    pricingService: { preview(body: Record<string, unknown>): unknown };
    backupExport?: BackupExportServiceLike;
  };
  getAuthService: () => Promise<AuthServiceLike>;
  cookieDomain?: unknown;
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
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

function apiKeyAuditValues(
  before: SettingsStateLike,
  after: SettingsStateLike,
  input: Record<string, unknown>,
) {
  const beforeValue = before.aiApiKeySet ? 'set' : '';
  if (!after.aiApiKeySet) return { beforeApiKey: beforeValue, afterApiKey: '' };
  if (typeof input.aiApiKey === 'string' && input.aiApiKey.trim()) {
    return { beforeApiKey: beforeValue || 'old', afterApiKey: 'updated' };
  }
  return { beforeApiKey: beforeValue, afterApiKey: beforeValue || 'set' };
}

function registerGetSettings(app: RouteApp, context: RouteContext) {
  app.get(
    '/api/v1/settings',
    {
      schema: { querystring: API_SCHEMAS.EmptyQuery, response: { 200: SETTINGS_RESPONSE } },
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    },
    async (request, reply) => {
      const service = context.services.settingsService;
      sendData(reply, {
        settings: service.view(),
        publicBase: service.publicBase(request.raw),
      });
    },
  );
}

/** 探测目标必须通过统一出站校验且为 https（T2）：拒绝按字段错误返回 422，不回显地址。 */
async function assertSpeedtestTarget(value: string): Promise<void> {
  let protocol: string;
  try {
    protocol = (await resolveSafeTarget(value)).protocol;
  } catch {
    protocol = '';
  }
  if (protocol !== 'https:') {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [
        // 路径约定与 settings 校验一致：`body.<field>`。
        { path: 'body.speedtestTarget', message: '探测目标必须是可通过出站校验的公网 https 地址' },
      ],
    });
  }
}

function registerPutSettings(app: RouteApp, context: RouteContext) {
  app.put(
    '/api/v1/settings',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: SETTINGS_UPDATE,
        response: { 200: SETTINGS_RESPONSE },
      },
    },
    async (request, reply) => {
      const service = context.services.settingsService;
      // 探测目标保存时走统一出站校验链（resolveSafeTarget；只允许 https，T2）。
      if (
        request.body &&
        typeof request.body === 'object' &&
        Object.prototype.hasOwnProperty.call(request.body, 'speedtestTarget')
      ) {
        const value = String(
          (request.body as Record<string, unknown>).speedtestTarget ?? '',
        ).trim();
        // 空串 = 恢复默认（与写路径口径一致）：不跑目标校验；默认值是固定的公网 https 地址。
        if (value) await assertSpeedtestTarget(value);
      }
      const { before, after, retentionCleanup } = service.update(request.body || {});
      const username = await adminUsername(context);
      const detail = settingsUpdateAudit(before, after, {
        input: request.body || {},
        acceptShortFieldNames: true,
        ...apiKeyAuditValues(before, after, request.body || {}),
      });
      writeAudit(
        context,
        request,
        'settings.update',
        { targetType: 'settings', targetName: '系统设置', detail },
        username,
      );
      sendData(reply, {
        settings: after,
        publicBase: service.publicBase(request.raw),
        ...(retentionCleanup ? { retentionCleanup } : {}),
      });
    },
  );
}

async function changePassword(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const serviceAuth = await context.getAuthService();
  const body = request.body || {};
  if (!(await serviceAuth.verifyAdminPassword(body.currentPassword))) {
    throw createApiError(400, 'invalid_current_password', '当前密码不正确');
  }
  const previousUsername = serviceAuth.getAdminUsername();
  const usernameChanged = body.username !== undefined && body.username !== previousUsername;
  const passwordChanged = typeof body.newPassword === 'string' && body.newPassword.length > 0;
  if (!usernameChanged && !passwordChanged) {
    throw createApiError(422, 'validation_failed', '没有需要更新的内容', {
      fieldErrors: [{ path: 'body.newPassword', message: '新密码或账号至少需要修改一项' }],
    });
  }
  if (usernameChanged && !serviceAuth.isValidAdminUsername(body.username)) {
    throw createApiError(422, 'validation_failed', '账号需为 3–32 位且不能包含空白或控制字符', {
      fieldErrors: [{ path: 'body.username', message: '账号需为 3–32 位且不能包含空白或控制字符' }],
    });
  }
  if (usernameChanged) serviceAuth.setAdminUsername(body.username);
  if (passwordChanged) {
    await serviceAuth.setAdminPassword(body.newPassword);
    clearSessionCookie(reply, request, serviceAuth, context.cookieDomain);
  }
  writeAudit(
    context,
    request,
    'auth.credentials_update',
    {
      targetType: 'auth',
      targetName: serviceAuth.getAdminUsername(),
      detail: credentialsUpdateAudit({
        oldUsername: previousUsername,
        newUsername: serviceAuth.getAdminUsername(),
        passwordChanged,
      }),
    },
    serviceAuth.getAdminUsername(),
  );
  sendData(reply, { username: serviceAuth.getAdminUsername(), passwordChanged });
}

function registerPassword(app: RouteApp, context: RouteContext) {
  app.put(
    '/api/v1/settings/password',
    {
      config: {
        ai: false,
        aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
        rateLimit: PASSWORD_RATE_LIMIT,
      },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: PASSWORD_UPDATE_REQUEST,
        response: { 200: PASSWORD_UPDATE_RESPONSE },
      },
    },
    (request, reply) => changePassword(context, request, reply),
  );
}

function registerPricing(app: RouteApp, context: RouteContext) {
  app.post(
    '/api/v1/ai/pricing/preview',
    {
      config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: PRICING_PREVIEW_REQUEST,
        response: { 200: PRICING_PREVIEW_RESPONSE },
      },
    },
    async (request, reply) => {
      sendData(reply, context.services.pricingService.preview(request.body || {}));
    },
  );
}

function registerBackupExport(app: RouteApp, context: RouteContext) {
  app.post(
    '/api/v1/settings/backup/export',
    {
      config: {
        ai: false,
        aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
        rateLimit: BACKUP_EXPORT_RATE_LIMIT,
      },
      schema: { querystring: API_SCHEMAS.EmptyQuery, body: BACKUP_EXPORT_REQUEST },
    },
    async (request, reply) => {
      if (request.body?.confirm !== true) {
        throw createApiError(400, 'validation_failed', '请先确认下载数据备份', {
          fieldErrors: [{ path: 'body.confirm', message: '必须确认下载数据备份' }],
        });
      }
      const exportService = context.services?.backupExport;
      if (!exportService) throw createApiError(503, 'unavailable', '备份服务暂不可用');
      const bundle = await exportService.createBundle();
      const archive = createTarGz(bundle.entries);
      writeAudit(
        context,
        request,
        'backup.download',
        {
          targetType: 'settings',
          targetName: '数据备份',
          detail: {
            tables: Object.keys(bundle.info.row_counts || {}).length,
            bytes: archive.length,
          },
        },
        await adminUsername(context),
      );
      const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      return reply
        .header('cache-control', 'no-store')
        .header('content-disposition', `attachment; filename="subdeck-backup-${stamp}.tar.gz"`)
        .type('application/gzip')
        .send(archive);
    },
  );
}

/**
 * 自动运行面板（批次 3，N1 / T-S-01）：独立 Cookie-only 端点 `PUT /api/v1/settings/automation`
 * ——无人值守高危控制不对读写 PAT 开放（与启用能力 / 建触发器 / 审批同口径）；
 * body 封闭（白名单外字段 422）；变更写审计（settings.update，明细经 SETTINGS_FIELDS
 * 白名单只记改了哪项与改前改后值）。
 */
function registerAutomationRoutes(app: RouteApp, context: RouteContext) {
  app.put(
    '/api/v1/settings/automation',
    {
      config: { ai: false, aiReason: '敏感：无人值守自动运行控制面，默认不暴露' },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: AUTOMATION_UPDATE,
        response: { 200: SETTINGS_RESPONSE },
      },
    },
    async (request, reply) => {
      const service = context.services.settingsService;
      const body = (request.body || {}) as Record<string, unknown>;
      // B-1 终审修复：走专用写入口 updateAutomation（validateUpdateAutomation 校验 +
      // updateAutomationWithDeps 写入）；通用 service.update 白名单已不含两键。
      const { before, after } = service.updateAutomation(body);
      const username = await adminUsername(context);
      const detail = settingsUpdateAudit(before, after, {
        input: body,
        acceptShortFieldNames: true,
      });
      writeAudit(
        context,
        request,
        'settings.update',
        { targetType: 'settings', targetName: '自动运行', detail },
        username,
      );
      sendData(reply, {
        settings: after,
        publicBase: service.publicBase(request.raw),
      });
      // m11 终审修复：sendData 已统一设 no-store（route-helpers.ts），不再重复设头。
      return reply;
    },
  );
}

export function registerSettingsRoutes(app: RouteApp, context: RouteContext) {
  registerGetSettings(app, context);
  registerBackupExport(app, context);
  registerPutSettings(app, context);
  registerAutomationRoutes(app, context);
  registerPassword(app, context);
  registerTwoFactorRoutes(app, context);
  registerPricing(app, context);
}
