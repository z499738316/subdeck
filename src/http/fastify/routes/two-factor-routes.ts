/*
 * 两步验证管理路由（需管理员会话）：状态、生成密钥、确认启用、关闭。
 * secret 只在 setup 响应出现一次；恢复码只在 enable 响应出现一次；审计不含二者。
 */
import { createApiError } from '../errors.js';
import { API_SCHEMAS } from '../contracts/index.js';
import {
  TWO_FACTOR_DISABLE_REQUEST,
  TWO_FACTOR_DISABLE_RESPONSE,
  TWO_FACTOR_ENABLE_REQUEST,
  TWO_FACTOR_ENABLE_RESPONSE,
  TWO_FACTOR_SETUP_RESPONSE,
  TWO_FACTOR_STATUS_RESPONSE,
} from '../contracts/two-factor-contracts.js';
import { EmptyBodySchema, sendData } from './route-helpers.js';
import { adminUsername, writeAudit } from './audit-helper.js';
import { AI_SENSITIVE_DECL } from '../security.js';

const SETUP_RATE_LIMIT = { max: 5, windowMs: 60_000, key: 'ip' };

const ENABLE_RATE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const DISABLE_RATE_LIMIT = { max: 5, windowMs: 60_000, key: 'ip' };
const EMPTY_STATUS = {
  available: false,
  enabled: false,
  configured: false,
  recoveryCodesRemaining: 0,
  pending: false,
};

/** 2FA 状态 seam。 */
interface TwoFactorStatusLike {
  available?: unknown;
  enabled?: unknown;
  configured?: unknown;
  recoveryCodesRemaining?: unknown;
  pending?: unknown;
}

/** 认证服务 seam（本文件只调用这些方法；登录服务由组合根注入）。 */
interface TwoFactorAuthLike {
  verifyAdminPassword(password: unknown): Promise<boolean>;
  getAdminUsername?(): unknown;
  twoFactorStatus?(): TwoFactorStatusLike;
  twoFactorBeginSetup?(): {
    ok?: unknown;
    reason?: unknown;
    secret?: unknown;
    otpauthUrl?: unknown;
  };
  twoFactorConfirmSetup?(code: unknown): {
    ok?: unknown;
    reason?: unknown;
    recoveryCodes?: unknown[];
  };
  twoFactorDisable?(code: unknown): { ok?: unknown; reason?: unknown };
}

interface RouteContext {
  getAuthService: () => Promise<TwoFactorAuthLike>;
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  services?: unknown;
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
  post(path: string, options: unknown, handler: RouteHandler): unknown;
}

async function writeStatus(reply: RouteReply, context: RouteContext) {
  const service = await context.getAuthService();
  sendData(reply, service.twoFactorStatus?.() || EMPTY_STATUS);
}

async function handleSetup(request: RouteRequest, reply: RouteReply, context: RouteContext) {
  const service = await context.getAuthService();
  const status = service.twoFactorStatus?.() || EMPTY_STATUS;
  if (!status.available) {
    throw createApiError(409, 'two_factor_unavailable', '两步验证不可用：缺少 secret.key');
  }
  if (typeof service.twoFactorBeginSetup !== 'function') {
    // base 在此处调用未定义成员同样抛 TypeError（500 固定错误体）。
    throw new TypeError('service.twoFactorBeginSetup is not a function');
  }
  const result = service.twoFactorBeginSetup();
  if (!result.ok) {
    if (result.reason === 'already_enabled') {
      throw createApiError(
        409,
        'two_factor_already_enabled',
        '两步验证已启用，请先关闭后再重新配置',
      );
    }
    throw createApiError(409, 'two_factor_unavailable', '两步验证不可用：缺少 secret.key');
  }
  const username = await adminUsername(context);
  writeAudit(
    context,
    request,
    'auth.2fa_setup',
    { targetType: 'auth', targetName: username, detail: { step: 'setup' } },
    username,
  );
  reply.header('Cache-Control', 'no-store');
  sendData(reply, {
    secret: result.secret,
    otpauthUrl: result.otpauthUrl,
    account: username,
  });
}

async function handleEnable(request: RouteRequest, reply: RouteReply, context: RouteContext) {
  const service = await context.getAuthService();
  if (typeof service.twoFactorConfirmSetup !== 'function') {
    // base 在此处调用未定义成员同样抛 TypeError（500 固定错误体）。
    throw new TypeError('service.twoFactorConfirmSetup is not a function');
  }
  const result = service.twoFactorConfirmSetup(request.body?.code);
  if (!result.ok) {
    if (result.reason === 'no_pending') {
      throw createApiError(409, 'two_factor_no_pending', '请先生成两步验证密钥');
    }
    if (result.reason === 'unavailable') {
      throw createApiError(409, 'two_factor_unavailable', '两步验证不可用：缺少 secret.key');
    }
    throw createApiError(400, 'invalid_code', '验证码不正确');
  }
  const recoveryCodes = result.recoveryCodes;
  // base 在 ok 但缺 recoveryCodes 时同样抛 TypeError（500 固定错误体）。
  if (!Array.isArray(recoveryCodes)) {
    throw new TypeError('result.recoveryCodes is not iterable');
  }
  const username = await adminUsername(context);
  writeAudit(
    context,
    request,
    'auth.2fa_enabled',
    {
      targetType: 'auth',
      targetName: username,
      detail: { recoveryCodes: recoveryCodes.length },
    },
    username,
  );
  reply.header('Cache-Control', 'no-store');
  sendData(reply, { enabled: true, recoveryCodes });
}

async function handleDisable(request: RouteRequest, reply: RouteReply, context: RouteContext) {
  const service = await context.getAuthService();
  if (!(await service.verifyAdminPassword(request.body?.password))) {
    throw createApiError(400, 'invalid_current_password', '当前密码不正确');
  }
  if (typeof service.twoFactorDisable !== 'function') {
    // base 在此处调用未定义成员同样抛 TypeError（500 固定错误体）。
    throw new TypeError('service.twoFactorDisable is not a function');
  }
  const result = service.twoFactorDisable(request.body?.code);
  if (!result.ok) {
    if (result.reason === 'not_enabled') {
      throw createApiError(409, 'two_factor_not_enabled', '两步验证未启用');
    }
    throw createApiError(400, 'invalid_code', '验证码不正确');
  }
  const username = await adminUsername(context);
  writeAudit(
    context,
    request,
    'auth.2fa_disabled',
    { targetType: 'auth', targetName: username, detail: { step: 'disable' } },
    username,
  );
  sendData(reply, { enabled: false });
}

export function registerTwoFactorRoutes(app: RouteApp, context: RouteContext) {
  app.get(
    '/api/v1/settings/2fa',
    {
      config: { ...AI_SENSITIVE_DECL },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        response: { 200: TWO_FACTOR_STATUS_RESPONSE },
      },
    },
    (request, reply) => writeStatus(reply, context),
  );
  app.post(
    '/api/v1/settings/2fa/setup',
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: SETUP_RATE_LIMIT },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: EmptyBodySchema,
        response: { 200: TWO_FACTOR_SETUP_RESPONSE },
      },
    },
    (request, reply) => handleSetup(request, reply, context),
  );
  app.post(
    '/api/v1/settings/2fa/enable',
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: ENABLE_RATE_LIMIT },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: TWO_FACTOR_ENABLE_REQUEST,
        response: { 200: TWO_FACTOR_ENABLE_RESPONSE },
      },
    },
    (request, reply) => handleEnable(request, reply, context),
  );
  app.post(
    '/api/v1/settings/2fa/disable',
    {
      config: { ...AI_SENSITIVE_DECL, rateLimit: DISABLE_RATE_LIMIT },
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: TWO_FACTOR_DISABLE_REQUEST,
        response: { 200: TWO_FACTOR_DISABLE_RESPONSE },
      },
    },
    (request, reply) => handleDisable(request, reply, context),
  );
}
