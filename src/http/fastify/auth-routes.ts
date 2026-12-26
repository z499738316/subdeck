/*
 * /api/v1/auth 路由（B1-AC-03）：
 * - 只使用 3.0 组合根注入的 auth 服务（不触碰旧 DB）；
 * - 4.1 起只挂根路径；全部 auth:false 公开但受 CSRF 保护；
 * - 会话 Cookie 统一由 @fastify/cookie 的 reply.setCookie/clearCookie 写入，
 *   属性语义不变（Path=/、HttpOnly、SameSite=Lax、Max-Age、HTTPS 才 Secure、
 *   合法 Domain）；401/429 不设 Cookie；logout 幂等 204；
 * - 审计通过可注入 auditSink(event)，默认 no-op，不写密码/token/body。
 */
import { VERSION } from '../../infra/config.js';
import { resolveClientIp } from '../../infra/client-ip.js';
import { createApiError, sanitizeText } from './errors.js';
import { aiHidden, isHttpsRequest } from './security.js';
import {
  AUTH_LOGIN_RESPONSE,
  AUTH_USER_RESPONSE,
  EMPTY_QUERY,
  LOGIN_REQUEST,
  LOGIN_TWO_FACTOR_REQUEST,
  LOGIN_TWO_FACTOR_RESPONSE,
  ME_RESPONSE,
  SETUP_REQUEST,
} from './contracts/auth-contracts.js';

const COOKIE_DOMAIN_PATTERN = /^\.?[A-Za-z0-9.-]+$/;
const LOGIN_IP_LIMIT = { max: 20, windowMs: 60_000, key: 'ip' }; // 2FA 登录的路由级兜底限流（应用层独立计数为主）
const SETUP_USERNAME_MESSAGE = '账号需要 3 到 32 个字符，且不能包含空格';

/** 原始请求 seam：Cookie 安全属性按可信代理判定，只读取 socket/headers。 */
interface RawRequestLike {
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { encrypted?: unknown; remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

/** 登录/2FA 尝试占位的动态方法名（限定为服务 seam 的键）。 */
interface AttemptMethodNames {
  begin: keyof AttemptService;
  finish: keyof AttemptService;
  abandon: keyof AttemptService;
}

/** 尝试计数方法 seam：begin 返回是否仍可尝试；finish/abandon 结算。 */
type AttemptCallable = (ip: string, success?: unknown) => unknown;

/** 服务 seam 中的尝试计数面（运行期按 ATTEMPT_METHODS 动态取方法）。 */
interface AttemptService {
  beginLoginAttempt?: AttemptCallable;
  finishLoginAttempt?: AttemptCallable;
  abandonLoginAttempt?: AttemptCallable;
  beginTwoFactorAttempt?: AttemptCallable;
  finishTwoFactorAttempt?: AttemptCallable;
  abandonTwoFactorAttempt?: AttemptCallable;
}

/** auth 服务 seam：路由只读取这些成员（注入方为 3.0 服务）。 */
interface AuthServiceLike extends AttemptService {
  SESSION_COOKIE: string;
  SESSION_MAX_AGE: number;
  isInitialized(): boolean;
  isValidAdminUsername(username: unknown): boolean;
  initializeAdmin(username: string, password: string): Promise<unknown>;
  clearLoginFailures?(ip: string): unknown;
  createSession(): string;
  getSession(token: string): unknown;
  destroySession(token: string): unknown;
  verifyAdminCredentials(username: string, password: string): Promise<boolean>;
  getAdminUsername(): string;
  twoFactorStatus?(): { required?: unknown; enabled?: unknown } | null;
  twoFactorCreateChallenge?(): unknown;
  twoFactorVerifyLogin?(
    challenge: unknown,
    code: unknown,
  ): { ok?: unknown; recoveryUsed?: unknown } | null;
}

/** 登录占位（onRequest 在 body 解析前占用名额）。 */
interface LoginAttempt {
  service: AttemptService;
  ip: string;
  settled: boolean;
  methods?: AttemptMethodNames;
}

/** 审计事件 seam：只记 action/username/requestId/ip。 */
type AuditSink = (event: Record<string, unknown>) => unknown;

/** Fastify 请求 seam。 */
interface AuthRouteRequest {
  id?: unknown;
  method?: unknown;
  raw: RawRequestLike;
  cookies?: Record<string, unknown> | null;
  body?: Record<string, unknown>;
  loginAttempt?: LoginAttempt;
}

/** 会话 Cookie 属性（与 4.0 手写串语义一致）。 */
interface SessionCookieOptions {
  path: string;
  httpOnly: boolean;
  sameSite: string;
  maxAge: number;
  secure: boolean;
  domain?: string;
}

/** Fastify reply seam（Cookie/CSRF/JSON 响应）。 */
interface AuthRouteReply {
  sent?: unknown;
  header(name: string, value: string): AuthRouteReply;
  code(status: number): AuthRouteReply;
  type(value: string): AuthRouteReply;
  send(payload?: unknown): unknown;
  setCookie(name: string, value: string, options: SessionCookieOptions): AuthRouteReply;
  clearCookie(name: string, options: SessionCookieOptions): AuthRouteReply;
  generateCsrf(): string;
}

/** 会话 Cookie 所需的服务成员：settings 调用方只提供通用账号方法。 */
interface SessionCookieService {
  SESSION_COOKIE?: string;
  SESSION_MAX_AGE?: number;
  getAdminUsername?(): string;
}

/** 会话 Cookie 写入 seam：settings 等调用方只声明通用响应成员，Cookie 方法按可选声明。 */
interface SessionCookieReply {
  header(name: string, value: string): unknown;
  code(status: number): unknown;
  type(value: string): unknown;
  send(payload?: unknown): unknown;
  setCookie?(name: string, value: string, options: SessionCookieOptions): unknown;
  clearCookie?(name: string, options: SessionCookieOptions): unknown;
}

/** 会话 Cookie 所需的请求 seam。 */
interface SessionCookieRequest {
  raw: RawRequestLike;
}

/** 路由 handler 与生命周期回调 seam。 */
type RouteHandler = (request: AuthRouteRequest, reply: AuthRouteReply) => unknown;

/** 路由选项 seam：schema 与登录占位生命周期回调。 */
interface AuthRouteOptions {
  config: { auth: boolean; rateLimit?: { max: number; windowMs: number; key: string } };
  schema: Record<string, unknown>;
  onRequest?: (request: AuthRouteRequest) => unknown;
  onError?: (
    request: AuthRouteRequest,
    reply: AuthRouteReply,
    error: unknown,
    done: () => void,
  ) => unknown;
  onResponse?: (request: AuthRouteRequest, reply: AuthRouteReply, done: () => void) => unknown;
  onRequestAbort?: (request: AuthRouteRequest) => unknown;
}

/** Fastify 实例 seam。 */
interface AuthRouteApp {
  get(path: string, options: AuthRouteOptions, handler: RouteHandler): unknown;
  post(path: string, options: AuthRouteOptions, handler: RouteHandler): unknown;
}

/** 注册上下文（auditSink/getFilingNumbers 默认值在此归一）。 */
interface AuthRouteContext {
  getAuthService: () => Promise<AuthServiceLike>;
  auditSink: AuditSink;
  cookieDomain: string;
  getFilingNumbers?: () => { icpNumber?: unknown; policeNumber?: unknown };
}

/** registerAuthRoutes 选项 seam。 */
interface AuthRoutesOptions {
  getAuthService?: () => Promise<AuthServiceLike>;
  auditSink?: AuditSink;
  cookieDomain?: string;
  getFilingNumbers?: () => { icpNumber?: unknown; policeNumber?: unknown };
}

function validDomain(domain: unknown) {
  const text = String(domain || '').trim();
  return COOKIE_DOMAIN_PATTERN.test(text) ? text : '';
}

/**
 * 会话 Cookie 属性：与 4.0 手写串语义一致。
 * 不用 `secure:'auto'`/`request.protocol`（本项目 trustProxy:false，反代后恒为 http，
 * 会在 HTTPS 下丢 Secure）；只按可信代理的 X-Forwarded-Proto 判定。
 */
function sessionCookieOptions(
  request: SessionCookieRequest,
  domain: unknown,
  maxAge: number,
): SessionCookieOptions {
  const options: SessionCookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge,
    secure: isHttpsRequest(request.raw),
  };
  const domainPart = validDomain(domain);
  if (domainPart) options.domain = domainPart;
  return options;
}

/** 设置会话 Cookie；值由插件按 encodeURIComponent 编码一次（不预编码）。 */
export function setSessionCookie(
  reply: SessionCookieReply,
  request: SessionCookieRequest,
  service: SessionCookieService,
  token: string,
  domain: unknown,
) {
  const cookieName = requireSessionCookieName(service);
  const maxAge = service.SESSION_MAX_AGE;
  if (typeof maxAge !== 'number') throw new TypeError('session cookie service 缺 SESSION_MAX_AGE');
  if (typeof reply.setCookie !== 'function') throw new TypeError('reply.setCookie 不是函数');
  reply.setCookie(cookieName, token, sessionCookieOptions(request, domain, maxAge));
}

/** 清除会话 Cookie（与设置相同 Path/Domain/Secure 语义）。 */
export function clearSessionCookie(
  reply: SessionCookieReply,
  request: SessionCookieRequest,
  service: SessionCookieService,
  domain: unknown,
) {
  const cookieName = requireSessionCookieName(service);
  if (typeof reply.clearCookie !== 'function') throw new TypeError('reply.clearCookie 不是函数');
  reply.clearCookie(cookieName, sessionCookieOptions(request, domain, 0));
}

function requireSessionCookieName(service: SessionCookieService): string {
  const name = service.SESSION_COOKIE;
  if (typeof name !== 'string') throw new TypeError('session cookie service 缺 SESSION_COOKIE');
  return name;
}

function emitAudit(
  sink: AuditSink,
  action: string,
  { username, request, ip }: { username: unknown; request: AuthRouteRequest; ip: string },
) {
  const event = {
    // 3.0 审计动作统一 auth.*（旧 HTTP 已是该命名），不出现两套 action。
    action: action.startsWith('auth.') ? action : `auth.${action}`,
    username: sanitizeText(username, 64),
    requestId: sanitizeText(request?.id || '', 128),
    ip,
  };
  try {
    sink(event);
  } catch {
    // 审计失败不影响认证响应，也不回写敏感信息。
  }
}

function sessionToken(request: AuthRouteRequest, service: AuthServiceLike) {
  const value = request.cookies?.[service.SESSION_COOKIE];
  return typeof value === 'string' ? value : '';
}

function usernameFieldError() {
  return createApiError(422, 'validation_failed', SETUP_USERNAME_MESSAGE, {
    fieldErrors: [{ path: 'body.username', message: SETUP_USERNAME_MESSAGE }],
  });
}

async function handleMe(
  request: AuthRouteRequest,
  reply: AuthRouteReply,
  context: AuthRouteContext,
) {
  const service = await context.getAuthService();
  const token = sessionToken(request, service);
  const authenticated = Boolean(token && service.getSession(token));
  const filing = typeof context.getFilingNumbers === 'function' ? context.getFilingNumbers() : {};
  const data = {
    initialized: service.isInitialized(),
    authenticated,
    username: authenticated ? service.getAdminUsername() : null,
    version: VERSION,
    icpNumber: sanitizeText(filing?.icpNumber, 64),
    policeNumber: sanitizeText(filing?.policeNumber, 64),
    csrfToken: reply.generateCsrf(),
  };
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.send({ data });
}

async function handleSetup(
  request: AuthRouteRequest,
  reply: AuthRouteReply,
  context: AuthRouteContext,
) {
  const service = await context.getAuthService();
  if (service.isInitialized()) throw createApiError(409, 'already_initialized');
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const username = String(body.username ?? '').trim();
  const password = String(body.password ?? '');
  if (!service.isValidAdminUsername(username)) throw usernameFieldError();
  if (password.length < 6 || password.length > 128) {
    throw createApiError(422, 'validation_failed', '密码长度为 6 到 128 个字符', {
      fieldErrors: [{ path: 'body.password', message: '密码长度为 6 到 128 个字符' }],
    });
  }
  const created = await service.initializeAdmin(username, password);
  if (!created) throw createApiError(409, 'already_initialized');
  const ip = resolveClientIp(request.raw);
  if (typeof service.clearLoginFailures === 'function') service.clearLoginFailures(ip);
  setSessionCookie(reply, request, service, service.createSession(), context.cookieDomain);
  emitAudit(context.auditSink, 'setup', { username, request, ip });
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(201).send({ data: { user: { username } } });
}

/**
 * 登录限流占位前移到 onRequest（L6 返工）：在 body 解析/校验之前占用一次尝试名额，
 * 避免未限流就解析 8 MiB body。占位与 auth service 的 6 次/60s 语义共用同一计数。
 */
const ATTEMPT_METHODS: Record<'login' | 'twoFactor', AttemptMethodNames> = {
  login: {
    begin: 'beginLoginAttempt',
    finish: 'finishLoginAttempt',
    abandon: 'abandonLoginAttempt',
  },
  twoFactor: {
    begin: 'beginTwoFactorAttempt',
    finish: 'finishTwoFactorAttempt',
    abandon: 'abandonTwoFactorAttempt',
  },
};

async function reserveLoginAttempt(
  request: AuthRouteRequest,
  context: AuthRouteContext,
  kind: 'login' | 'twoFactor' = 'login',
) {
  const methods = ATTEMPT_METHODS[kind] || ATTEMPT_METHODS.login;
  const service = await context.getAuthService();
  if (typeof service[methods.begin] !== 'function') return;
  if (typeof service.isInitialized === 'function' && !service.isInitialized()) return;
  const ip = resolveClientIp(request.raw);
  // 上一行 typeof 已确认方法存在；可选调用保持同样的 this 绑定与结果判定。
  if (!service[methods.begin]?.(ip)) throw createApiError(429, 'rate_limited');
  request.loginAttempt = { service, ip, settled: false, methods };
}

/** body 解析/校验/CSRF 之后失败时释放占位，不把坏请求算成密码失败。 */
function releaseLoginAttempt(request: AuthRouteRequest) {
  const attempt = request.loginAttempt;
  if (!attempt || attempt.settled) return;
  attempt.settled = true;
  try {
    attempt.service[attempt.methods?.abandon || 'abandonLoginAttempt']?.(attempt.ip);
  } catch {
    // 释放失败不影响已发送的响应。
  }
}

function settleLoginAttempt(request: AuthRouteRequest, success: unknown) {
  const attempt = request.loginAttempt;
  if (!attempt || attempt.settled) return;
  attempt.settled = true;
  try {
    attempt.service[attempt.methods?.finish || 'finishLoginAttempt']?.(attempt.ip, success);
  } catch {
    // 计数失败不影响认证响应。
  }
}

async function handleLogin(
  request: AuthRouteRequest,
  reply: AuthRouteReply,
  context: AuthRouteContext,
) {
  const service = await context.getAuthService();
  if (!service.isInitialized()) throw createApiError(409, 'not_initialized');
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const username = String(body.username ?? '');
  const password = String(body.password ?? '');
  const attempt = request.loginAttempt;
  const ip = attempt ? attempt.ip : resolveClientIp(request.raw);
  if (!attempt) {
    // 兼容没有 pre-body 钩子的注入服务（如自定义 stub）：退回 handler 内占位。
    if (typeof service.beginLoginAttempt === 'function') {
      if (!service.beginLoginAttempt(ip)) throw createApiError(429, 'rate_limited');
      request.loginAttempt = { service, ip, settled: false };
    }
  }
  let ok;
  try {
    ok = await service.verifyAdminCredentials(username, password);
  } catch (error) {
    releaseLoginAttempt(request);
    throw error;
  }
  settleLoginAttempt(request, ok);
  if (!ok) {
    emitAudit(context.auditSink, 'login_failed', { username, request, ip });
    throw createApiError(401, 'invalid_credentials');
  }
  const twoFactorStatus =
    typeof service.twoFactorStatus === 'function' ? service.twoFactorStatus() : null;
  if (twoFactorStatus?.required) {
    // fail closed：已开启两步验证但密钥不可解密时，禁止退化为只凭密码登录。
    if (!twoFactorStatus.enabled) {
      throw createApiError(503, 'two_factor_unavailable', '两步验证配置不可用，请恢复 secret.key');
    }
    if (typeof service.twoFactorCreateChallenge !== 'function') {
      // base 在此处调用未定义成员同样抛 TypeError（500 固定错误体）。
      throw new TypeError('service.twoFactorCreateChallenge is not a function');
    }
    const challenge = service.twoFactorCreateChallenge();
    if (challenge) {
      emitAudit(context.auditSink, 'login_2fa_required', {
        username: service.getAdminUsername(),
        request,
        ip,
      });
      reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
      return reply.code(200).send({ data: { mfaRequired: true, challenge } });
    }
    throw createApiError(503, 'two_factor_unavailable', '两步验证配置不可用，请恢复 secret.key');
  }
  const adminUsername = service.getAdminUsername();
  setSessionCookie(reply, request, service, service.createSession(), context.cookieDomain);
  emitAudit(context.auditSink, 'login', { username: adminUsername, request, ip });
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send({ data: { user: { username: adminUsername } } });
}

/** 二阶段登录：挑战签名 + TOTP/恢复码；成功后才创建会话。 */
async function handleTwoFactorLogin(
  request: AuthRouteRequest,
  reply: AuthRouteReply,
  context: AuthRouteContext,
) {
  const service = await context.getAuthService();
  if (!service.isInitialized()) throw createApiError(409, 'not_initialized');
  if (typeof service.twoFactorVerifyLogin !== 'function') {
    throw createApiError(409, 'two_factor_unavailable', '两步验证不可用');
  }
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const attempt = request.loginAttempt;
  const ip = attempt ? attempt.ip : resolveClientIp(request.raw);
  if (!attempt) {
    if (typeof service.beginTwoFactorAttempt === 'function') {
      if (!service.beginTwoFactorAttempt(ip)) throw createApiError(429, 'rate_limited');
      request.loginAttempt = {
        service,
        ip,
        settled: false,
        methods: ATTEMPT_METHODS.twoFactor,
      };
    }
  }
  let result;
  try {
    result = service.twoFactorVerifyLogin(body.challenge, body.code);
  } catch (error) {
    releaseLoginAttempt(request);
    throw error;
  }
  settleLoginAttempt(request, Boolean(result?.ok));
  if (!result?.ok) {
    emitAudit(context.auditSink, 'login_2fa_failed', {
      username: service.getAdminUsername(),
      request,
      ip,
    });
    throw createApiError(401, 'invalid_code', '验证码不正确或挑战已失效');
  }
  const adminUsername = service.getAdminUsername();
  setSessionCookie(reply, request, service, service.createSession(), context.cookieDomain);
  emitAudit(context.auditSink, result.recoveryUsed ? 'login_2fa_recovery' : 'login_2fa', {
    username: adminUsername,
    request,
    ip,
  });
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send({ data: { user: { username: adminUsername } } });
}

async function handleLogout(
  request: AuthRouteRequest,
  reply: AuthRouteReply,
  context: AuthRouteContext,
) {
  const service = await context.getAuthService();
  const token = sessionToken(request, service);
  if (token) service.destroySession(token);
  clearSessionCookie(reply, request, service, context.cookieDomain);
  emitAudit(context.auditSink, 'logout', {
    username: service.getAdminUsername(),
    request,
    ip: resolveClientIp(request.raw),
  });
  reply.header('Cache-Control', 'no-store');
  return reply.code(204).send();
}

function registerTwoFactorLoginRoute(app: AuthRouteApp, context: AuthRouteContext) {
  app.post(
    '/api/v1/auth/login/2fa',
    {
      config: aiHidden({ auth: false, rateLimit: LOGIN_IP_LIMIT }),
      schema: {
        body: LOGIN_TWO_FACTOR_REQUEST,
        querystring: EMPTY_QUERY,
        response: { 200: LOGIN_TWO_FACTOR_RESPONSE },
      },
      onRequest: (request) => reserveLoginAttempt(request, context, 'twoFactor'),
      onError: (request, reply, error, done) => {
        releaseLoginAttempt(request);
        done();
      },
      onResponse: (request, reply, done) => {
        releaseLoginAttempt(request);
        done();
      },
      onRequestAbort: (request) => {
        releaseLoginAttempt(request);
      },
    },
    (request, reply) => handleTwoFactorLogin(request, reply, context),
  );
}

/** 未注入 auth 服务时保持 base 的 fail-closed：调用即抛 TypeError（500 固定错误体）。 */
function authServiceProvider(options: AuthRoutesOptions): () => Promise<AuthServiceLike> {
  if (typeof options.getAuthService === 'function') return options.getAuthService;
  return () => {
    throw new TypeError('context.getAuthService is not a function');
  };
}

export function registerAuthRoutes(app: AuthRouteApp, options: AuthRoutesOptions = {}) {
  const context: AuthRouteContext = {
    getAuthService: authServiceProvider(options),
    auditSink: typeof options.auditSink === 'function' ? options.auditSink : () => {},
    cookieDomain: options.cookieDomain || '',
    getFilingNumbers: options.getFilingNumbers,
  };
  app.post(
    '/api/v1/auth/setup',
    {
      config: aiHidden({ auth: false }),
      schema: {
        body: SETUP_REQUEST,
        querystring: EMPTY_QUERY,
        response: { 201: AUTH_USER_RESPONSE },
      },
    },
    (request, reply) => handleSetup(request, reply, context),
  );
  app.post(
    '/api/v1/auth/login',
    {
      config: aiHidden({ auth: false }),
      schema: {
        body: LOGIN_REQUEST,
        querystring: EMPTY_QUERY,
        response: { 200: AUTH_LOGIN_RESPONSE },
      },
      onRequest: (request) => reserveLoginAttempt(request, context),
      onError: (request, reply, error, done) => {
        releaseLoginAttempt(request);
        done();
      },
      onResponse: (request, reply, done) => {
        releaseLoginAttempt(request);
        done();
      },
      // 客户端在 body 中途断开会跳过 onResponse/onError；必须释放占位，避免 pending 泄漏锁死 IP。
      onRequestAbort: (request) => {
        releaseLoginAttempt(request);
      },
    },
    (request, reply) => handleLogin(request, reply, context),
  );
  registerTwoFactorLoginRoute(app, context);
  app.post(
    '/api/v1/auth/logout',
    { config: aiHidden({ auth: false }), schema: { querystring: EMPTY_QUERY } },
    (request, reply) => handleLogout(request, reply, context),
  );
  app.get(
    '/api/v1/auth/me',
    {
      config: aiHidden({ auth: false }),
      schema: { querystring: EMPTY_QUERY, response: { 200: ME_RESPONSE } },
    },
    (request, reply) => handleMe(request, reply, context),
  );
}
