/*
 * B3a settings 路由（4.1 起只挂根 /api/v1；会话 Cookie 走 @fastify/cookie）。
 * 只做 HTTP 编排：严格 schema、审计、no-store；业务规则在 3.0 服务里。
 */
import { createApiError } from '../errors.js';
import { clearSessionCookie } from '../auth-routes.js';
import { API_SCHEMAS } from '../contracts/index.js';
import {
  AI_KEY_REVEAL_RESPONSE,
  AI_TEST_RESPONSE,
  BACKUP_EXPORT_REQUEST,
  PASSWORD_UPDATE_REQUEST,
  PASSWORD_UPDATE_RESPONSE,
  PRICING_PREVIEW_REQUEST,
  PRICING_PREVIEW_RESPONSE,
  SETTINGS_RESPONSE,
  SETTINGS_UPDATE,
} from '../contracts/settings-contracts.js';
import { createTarGz } from '../../../modules/backup/tar.js';
import { EmptyBodySchema, sendData } from './route-helpers.js';
import { registerTwoFactorRoutes } from './two-factor-routes.js';
import { adminUsername, writeAudit } from './audit-helper.js';
import {
  credentialsUpdateAudit,
  settingsUpdateAudit,
} from '../../../modules/audit-detail/core/settings-only.js';

const PASSWORD_RATE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const AI_TEST_RATE_LIMIT = { max: 5, windowMs: 60_000, key: 'ip' };
const BACKUP_EXPORT_RATE_LIMIT = { max: 2, windowMs: 300_000, key: 'ip' };

function apiKeyAuditValues(before, after, input) {
  const beforeValue = before.aiApiKeySet ? 'set' : '';
  if (!after.aiApiKeySet) return { beforeApiKey: beforeValue, afterApiKey: '' };
  if (typeof input.aiApiKey === 'string' && input.aiApiKey.trim()) {
    return { beforeApiKey: beforeValue || 'old', afterApiKey: 'updated' };
  }
  return { beforeApiKey: beforeValue, afterApiKey: beforeValue || 'set' };
}

function registerGetSettings(app, context) {
  app.get(
    '/api/v1/settings',
    { schema: { querystring: API_SCHEMAS.EmptyQuery, response: { 200: SETTINGS_RESPONSE } } },
    async (request, reply) => {
      const service = context.services.settingsService;
      sendData(reply, {
        settings: service.view(),
        publicBase: service.publicBase(request.raw),
      });
    },
  );
}

function registerPutSettings(app, context) {
  app.put(
    '/api/v1/settings',
    {
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: SETTINGS_UPDATE,
        response: { 200: SETTINGS_RESPONSE },
      },
    },
    async (request, reply) => {
      const service = context.services.settingsService;
      const { before, after } = service.update(request.body || {});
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
      sendData(reply, { settings: after, publicBase: service.publicBase(request.raw) });
    },
  );
}

function registerReveal(app, context) {
  app.post(
    '/api/v1/settings/secrets/ai-key/reveal',
    {
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: EmptyBodySchema,
        response: { 200: AI_KEY_REVEAL_RESPONSE },
      },
    },
    async (request, reply) => {
      const apiKey = context.services.settingsService.revealAiKey();
      writeAudit(
        context,
        request,
        'ai.key_reveal',
        { targetType: 'settings', targetName: 'AI 助手' },
        await adminUsername(context),
      );
      sendData(reply, { apiKey });
    },
  );
}

async function changePassword(context, request, reply) {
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

function registerPassword(app, context) {
  app.put(
    '/api/v1/settings/password',
    {
      config: { rateLimit: PASSWORD_RATE_LIMIT },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: PASSWORD_UPDATE_REQUEST,
        response: { 200: PASSWORD_UPDATE_RESPONSE },
      },
    },
    (request, reply) => changePassword(context, request, reply),
  );
}

function registerAiTest(app, context) {
  app.post(
    '/api/v1/settings/ai/test',
    {
      config: { rateLimit: AI_TEST_RATE_LIMIT },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: EmptyBodySchema,
        response: { 200: AI_TEST_RESPONSE },
      },
    },
    async (request, reply) => {
      sendData(reply, await context.services.aiTestService.testConnection());
    },
  );
}

function registerPricing(app, context) {
  app.post(
    '/api/v1/ai/pricing/preview',
    {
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

function registerBackupExport(app, context) {
  app.post(
    '/api/v1/settings/backup/export',
    {
      config: { rateLimit: BACKUP_EXPORT_RATE_LIMIT },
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

export function registerSettingsRoutes(app, context) {
  registerGetSettings(app, context);
  registerBackupExport(app, context);
  registerPutSettings(app, context);
  registerReveal(app, context);
  registerPassword(app, context);
  registerTwoFactorRoutes(app, context);
  registerAiTest(app, context);
  registerPricing(app, context);
}
