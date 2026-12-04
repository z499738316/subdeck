/*
 * B1 测试用 auth 服务 stub：不发 DB 请求，供 CSRF/安全头/404/错误/访问日志等用例。
 * 字段名与 src/auth.js 门面一致（SESSION_COOKIE/SESSION_MAX_AGE）。
 */
export const VALID_SESSION = 'valid-session';

export function createStubAuthService(overrides = {}) {
  const base = {
    SESSION_COOKIE: 'cd_session',
    SESSION_MAX_AGE: 7 * 24 * 3600,
    isInitialized: () => true,
    getSession: (token) => (token === VALID_SESSION ? { expires: Date.now() + 60_000 } : null),
    createSession: () => 'created-session',
    destroySession: () => {},
    getAdminUsername: () => 'admin',
    isValidAdminUsername: (value) => /^\S{3,32}$/.test(String(value || '').trim()),
    initializeAdmin: async () => true,
    verifyAdminCredentials: async () => false,
    beginLoginAttempt: () => true,
    finishLoginAttempt: () => {},
    abandonLoginAttempt: () => {},
    clearLoginFailures: () => {},
  };
  return { ...base, ...overrides };
}

/** 在 buildApp 之后注册测试夹具路由（onRoute 仍会写入 manifest）。 */
export function registerTestRoutes(app, routes) {
  for (const route of routes) {
    app.route({
      method: route.method,
      url: route.url,
      config: route.config || {},
      schema: route.schema,
      handler: route.handler,
    });
  }
}
