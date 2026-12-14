/*
 * B1 测试用 auth 服务 stub：不发 DB 请求，供 CSRF/安全头/404/错误/访问日志等用例。
 * 字段名与 src/auth.js 门面一致（SESSION_COOKIE/SESSION_MAX_AGE）。
 */
export const VALID_SESSION = 'valid-session';

type StubAuthService = {
  SESSION_COOKIE: string;
  SESSION_MAX_AGE: number;
  isInitialized(): boolean;
  getSession(token: unknown): { expires: number } | null;
  createSession(): string;
  destroySession(token: unknown): void;
  getAdminUsername(): string;
  isValidAdminUsername(value: unknown): boolean;
  initializeAdmin(username: unknown, password: unknown): Promise<boolean>;
  verifyAdminCredentials(username: unknown, password: unknown): Promise<boolean>;
  beginLoginAttempt(ip: string): boolean;
  finishLoginAttempt(ip: string, success: boolean): void;
  abandonLoginAttempt(ip: string): void;
  clearLoginFailures(ip: string): void;
};

export function createStubAuthService(overrides: Partial<StubAuthService> = {}): StubAuthService {
  const base = {
    SESSION_COOKIE: 'cd_session',
    SESSION_MAX_AGE: 7 * 24 * 3600,
    isInitialized: () => true,
    getSession: (token: unknown) =>
      token === VALID_SESSION ? { expires: Date.now() + 60_000 } : null,
    createSession: () => 'created-session',
    destroySession: () => {},
    getAdminUsername: () => 'admin',
    isValidAdminUsername: (value: unknown) => /^\S{3,32}$/.test(String(value || '').trim()),
    initializeAdmin: async () => true,
    verifyAdminCredentials: async () => false,
    beginLoginAttempt: () => true,
    finishLoginAttempt: () => {},
    abandonLoginAttempt: () => {},
    clearLoginFailures: () => {},
  };
  return { ...base, ...overrides };
}

type TestRoute = {
  method: string | string[];
  url: string;
  config?: Record<string, unknown>;
  schema?: unknown;
  handler: (...args: never[]) => unknown;
};

type RouteApp = {
  route(options: {
    method: string | string[];
    url: string;
    config: Record<string, unknown>;
    schema: TestRoute['schema'];
    handler: TestRoute['handler'];
  }): unknown;
};

/** 在 buildApp 之后注册测试夹具路由（onRoute 仍会写入 manifest）。 */
export function registerTestRoutes(app: RouteApp, routes: TestRoute[]): void {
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
