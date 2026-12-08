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
import { MAX_PARAM_LENGTH } from './errors.js';
import { handlePatRequest } from './pat-auth.js';

// 仅在注入 resolveSession（B0 兼容）时作为兜底；默认取注入服务的 SESSION_COOKIE。
const FALLBACK_SESSION_COOKIE = 'cd_session';

export class AuthServiceMissingError extends Error {
  constructor() {
    super('auth service 未注入');
    this.name = 'AuthServiceMissingError';
  }
}

/** 路由是否显式公开：只接受严格布尔 false。 */
export function isPublicRouteConfig(config) {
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

function isPublicOptionsRequest(request) {
  if (String(request.method || '').toUpperCase() !== 'OPTIONS') return false;
  const pathname = String(request.raw?.url || '').split('?')[0];
  return PUBLIC_OPTIONS_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

// 静态插件注册的是 `/*` 通配路由；静态资源本身公开（4.1 起不再有 /deck/* 副本）。
function isStaticWildcardRoute(request) {
  return request.routeOptions?.url === '/*';
}

function sendTextNotFound(reply) {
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
function handleCorsOptionsCatchAll(request, reply) {
  if (isPublicOptionsRequest(request)) return false;
  sendTextNotFound(reply);
  return true;
}

/** 静态 wildcard 下的协议边界：公开家族超长 404 文本；API 超长 414 统一错误。 */
function handleStaticWildcardEdge(request, reply) {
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

function cookieValue(cookies, name) {
  if (!cookies || typeof cookies !== 'object' || !name) return '';
  const value = cookies[name];
  return typeof value === 'string' ? value : '';
}

async function resolveGuardContext({ authService, resolveSession, sessionCookieName }) {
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

async function findSession({ resolveSession, service }, token, request) {
  if (!token) return null;
  // 会话存储故障（如数据库不可用）必须暴露为 500，不能降级成“未登录”掩盖基础设施错误。
  if (resolveSession) return await resolveSession(token, request);
  return service.getSession(token);
}

export function registerAuthGuard(app, options = {}) {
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
    let context;
    try {
      // 受保护路由才需要会话实现；公开路由（/health、静态）不触发。
      context = await resolveGuardContext(options);
    } catch (err) {
      if (!(err instanceof AuthServiceMissingError)) throw err;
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
