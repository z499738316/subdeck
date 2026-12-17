/*
 * 会话 guard（B1-AC-03）：onRequest、body 之前鉴权。
 *
 * - 默认受保护：只有路由 config.auth === false（严格布尔）才公开；
 * - 未匹配路由交给 404/405 处理器，保持匿名判定；
 * - 会话实现只接受 3.0 组合根注入（`buildApp({ db })` 内部用 createAuthService 构造）；
 *   未注入时 fail closed，禁止回退旧 auth/旧 DB；
 * - 401 不读取 body、不设置 Cookie、不泄漏会话细节；查询异常 fail closed。
 */
import { sendApiError } from './errors.js';
import { logInternalError } from './routes/b4-external-helpers.js';
import { MAX_PARAM_LENGTH } from './errors.js';
import { handlePatRequest } from './pat-auth.js';

// 仅在注入 resolveSession（B0 兼容）时作为兜底；默认取注入服务的 SESSION_COOKIE。
const FALLBACK_SESSION_COOKIE = 'cd_session';

/** 原始请求 seam：guard 只读取 url/headers（cookie 解析由 @fastify/cookie 补齐）。 */
interface RawRequestLike {
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { encrypted?: unknown; remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

/** Fastify 请求 seam（session/auth/patAuthenticated 由 decorateRequest 初始化为 null/false）。 */
interface AuthRequest {
  id?: unknown;
  method?: unknown;
  raw: RawRequestLike;
  headers: Record<string, unknown>;
  cookies?: Record<string, unknown> | null;
  routeOptions?: { url?: unknown; config?: { auth?: unknown } | null } | null;
  session?: unknown;
  auth?: { kind?: string; tokenId?: unknown; tokenName?: unknown; permission?: unknown } | null;
  patAuthenticated?: boolean;
}

/** Fastify reply seam。 */
interface AuthReply {
  sent?: unknown;
  header(name: string, value: string): AuthReply;
  code(status: number): AuthReply;
  type(value: string): AuthReply;
  send(payload?: unknown): unknown;
}

/** 会话服务 seam：只要求 guard 使用的 SESSION_COOKIE 与 getSession。 */
interface AuthServiceLike {
  SESSION_COOKIE?: string;
  getSession(token: string): unknown;
}

/** registerAuthGuard 选项 seam（pat 选项直接从 handlePatRequest 推导）。 */
interface AuthGuardOptions {
  authService?: AuthServiceLike | null;
  resolveSession?: ((token: string, request: AuthRequest) => Promise<unknown>) | null;
  sessionCookieName?: string;
  pat?: Parameters<typeof handlePatRequest>[2];
  internalErrorSink?: unknown;
}

/** Fastify 实例 seam：只使用 decorateRequest 与 onRequest hook。 */
interface AuthApp {
  decorateRequest(name: string, value: unknown): unknown;
  addHook(
    name: 'onRequest',
    handler: (request: AuthRequest, reply: AuthReply) => Promise<unknown>,
  ): unknown;
}

/** guard 解析后的会话上下文：注入 resolveSession 时 service 为 null。 */
interface GuardContext {
  service?: AuthServiceLike | null;
  resolveSession?: ((token: string, request: AuthRequest) => Promise<unknown>) | null;
  cookieName: string;
}

export class AuthServiceMissingError extends Error {
  constructor() {
    super('auth service 未注入');
    this.name = 'AuthServiceMissingError';
  }
}

/** 路由是否显式公开：只接受严格布尔 false。 */
export function isPublicRouteConfig(config: { auth?: unknown } | null | undefined) {
  return config?.auth === false;
}

// CORS 插件的 OPTIONS 兜底路由不带 auth:false；公开订阅族的预检请求不进入认证。
const PUBLIC_OPTIONS_PREFIXES = [
  '/sub/',
  '/profile/',
  '/rules/',
  '/tvbox/',
  '/booksource/',
  '/opml/',
  '/raw/',
];

function isPublicOptionsRequest(request: AuthRequest) {
  if (String(request.method || '').toUpperCase() !== 'OPTIONS') return false;
  const pathname = String(request.raw?.url || '').split('?')[0];
  return PUBLIC_OPTIONS_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

// 静态插件注册的是 `/*` 通配路由；静态资源本身公开（4.1 起不再有 /deck/* 副本）。
function isStaticWildcardRoute(request: AuthRequest) {
  return request.routeOptions?.url === '/*';
}

function sendTextNotFound(reply: AuthReply) {
  reply
    .code(404)
    .type('text/plain; charset=utf-8')
    .header('Cache-Control', 'no-store')
    .send('Not Found');
}

/**
 * @fastify/cors 的 OPTIONS 兜底路由（url `*`，仅公开订阅作用域注册）：
 * 只放行公开订阅族的预检；其余路径（含已删除的 /deck、/cc、/api/host、
 * /i、/status-page）直接 404，避免被认证/预检接住返回 401/204。
 */
function handleCorsOptionsCatchAll(request: AuthRequest, reply: AuthReply) {
  if (isPublicOptionsRequest(request)) return false;
  sendTextNotFound(reply);
  return true;
}

/** 静态 wildcard 下的协议边界：公开家族超长 404 文本；API 超长 414 统一错误。 */
function handleStaticWildcardEdge(request: AuthRequest, reply: AuthReply) {
  const pathname = String(request.raw?.url || '').split('?')[0];
  if (PUBLIC_OPTIONS_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    reply
      .code(404)
      .type('text/plain; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .send('Not Found');
    return true;
  }
  if (pathname.startsWith('/api/')) {
    if (pathname.length > MAX_PARAM_LENGTH) {
      sendApiError(reply, request, { status: 414, code: 'uri_too_long' });
      return true;
    }
  }
  return false;
}

function cookieValue(cookies: Record<string, unknown> | null | undefined, name: string) {
  if (!cookies || typeof cookies !== 'object' || !name) return '';
  const value = cookies[name];
  return typeof value === 'string' ? value : '';
}

async function resolveGuardContext({
  authService,
  resolveSession,
  sessionCookieName,
}: AuthGuardOptions): Promise<GuardContext> {
  if (resolveSession) {
    return {
      service: null,
      resolveSession,
      cookieName: sessionCookieName || FALLBACK_SESSION_COOKIE,
    };
  }
  if (!authService) throw new AuthServiceMissingError();
  return {
    service: authService,
    cookieName: sessionCookieName || authService.SESSION_COOKIE || FALLBACK_SESSION_COOKIE,
  };
}

async function findSession(
  { resolveSession, service }: GuardContext,
  token: string,
  request: AuthRequest,
) {
  if (!token) return null;
  // 会话存储故障（如数据库不可用）必须暴露为 500，不能降级成“未登录”掩盖基础设施错误。
  if (resolveSession) return await resolveSession(token, request);
  // resolveGuardContext 保证：resolveSession 为空时 service 必已注入（fail closed）。
  if (!service) throw new AuthServiceMissingError();
  return service.getSession(token);
}

export function registerAuthGuard(app: AuthApp, options: AuthGuardOptions = {}) {
  app.decorateRequest('session', null);
  // Cookie 会话与 PAT 身份互斥：PAT 分支只写 auth/patAuthenticated，不写 session。
  app.decorateRequest('auth', null);
  app.decorateRequest('patAuthenticated', false);
  app.addHook('onRequest', async (request, reply) => {
    if (typeof request.routeOptions?.url !== 'string') return;
    if (isPublicRouteConfig(request.routeOptions.config)) return;
    if (isPublicOptionsRequest(request)) return;
    if (request.routeOptions?.url === '*') {
      if (handleCorsOptionsCatchAll(request, reply)) return reply;
      return;
    }
    if (isStaticWildcardRoute(request)) {
      if (handleStaticWildcardEdge(request, reply)) return reply;
      return;
    }
    let context: GuardContext;
    try {
      // 受保护路由才需要会话实现；公开路由（/health、静态）不触发。
      context = await resolveGuardContext(options);
    } catch (err) {
      if (!(err instanceof AuthServiceMissingError)) throw err;
      logInternalError(options.internalErrorSink, err, request);
      // 装配缺陷必须 fail closed；固定文案不回显路径/凭据。
      sendApiError(reply, request, {
        status: 500,
        code: 'internal_error',
        message: '服务器内部错误',
      });
      return reply;
    }
    // B1 冻结：受保护路由只要出现 Authorization 头就进入 PAT 通道，
    // 无效/格式错/非 Bearer 一律 401，不回落到下面的 Cookie 分支。
    if (request.headers.authorization !== undefined) {
      const patReply = await handlePatRequest(request, reply, options.pat);
      if (patReply !== undefined) return patReply;
      return;
    }
    const token = cookieValue(request.cookies, context.cookieName);
    const session = await findSession(context, token, request);
    if (session) {
      request.session = session;
      return;
    }
    sendApiError(reply, request, { status: 401, code: 'unauthorized' });
    return reply;
  });
}
