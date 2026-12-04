/*
 * 会话 guard（B1-AC-03）：onRequest、body 之前鉴权。
 *
 * - 默认受保护：只有路由 config.auth === false（严格布尔）才公开；
 * - 未匹配路由交给 404/405 处理器，保持匿名判定；
 * - 默认会话实现懒加载 src/auth.js（buildApp/inject 导入无 DB 副作用）；
 *   测试可注入 authService 或 B0 的 resolveSession；
 * - 401 不读取 body、不设置 Cookie、不泄漏会话细节；查询异常 fail closed。
 */
import { sendApiError } from './errors.js';

// 仅在注入 resolveSession（B0 兼容）时作为兜底；真实默认取 src/auth.js 的 SESSION_COOKIE。
const FALLBACK_SESSION_COOKIE = 'cd_session';
let defaultAuthServicePromise;

export function loadDefaultAuthService() {
  defaultAuthServicePromise ??= import('../../auth.js');
  return defaultAuthServicePromise;
}

/** 路由是否显式公开：只接受严格布尔 false。 */
export function isPublicRouteConfig(config) {
  return config?.auth === false;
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
  const service = authService || (await loadDefaultAuthService());
  return {
    service,
    cookieName: sessionCookieName || service.SESSION_COOKIE || FALLBACK_SESSION_COOKIE,
  };
}

async function findSession({ resolveSession, service }, token, request) {
  if (!token) return null;
  try {
    if (resolveSession) return await resolveSession(token, request);
    return service.getSession(token);
  } catch {
    return null;
  }
}

export function registerAuthGuard(app, options = {}) {
  app.decorateRequest('session', null);
  app.addHook('onRequest', async (request, reply) => {
    if (typeof request.routeOptions?.url !== 'string') return;
    if (isPublicRouteConfig(request.routeOptions.config)) return;
    // 受保护路由才需要会话实现；公开路由（/health、静态）不触发懒加载。
    const context = await resolveGuardContext(options);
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
