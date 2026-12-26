/**
 * Fastify 横切中间件装配（批次 4 返工规模拆分从 fastify-app.ts 抽出，行为不变）：
 * cookie → requestId → 安全头 → 访问日志 → 鉴权守卫 → CSRF → 请求守卫 → 限流 →
 * 错误处理 → JSON 解析 → 查询语义。会话 Cookie 名由组合根统一解析后传入（B-1）。
 */
import cookie from '@fastify/cookie';
import { registerRequestId } from '../http/fastify/request-id.js';
import { registerSecurityHeaders } from '../http/fastify/security.js';
import { registerAccessLog } from '../http/fastify/access-log.js';
import { registerAuthGuard } from '../http/fastify/auth.js';
import { registerCsrf } from '../http/fastify/csrf.js';
import { registerRequestGuards } from '../http/fastify/request-guards.js';
import { registerRateLimit } from '../http/fastify/rate-limit.js';
import { registerErrorHandling } from '../http/fastify/errors.js';
import { registerJsonParser } from '../http/fastify/json-parser.js';
import { registerQuerySemantics } from '../http/fastify/query-semantics.js';

/** 横切注册入口 app 参数的交集（与 fastify-app 的 AppSeams 同口径，避免循环 import）。 */
type CrossCuttingApp = Parameters<typeof registerRequestId>[0] &
  Parameters<typeof registerSecurityHeaders>[0] &
  Parameters<typeof registerAccessLog>[0] &
  Parameters<typeof registerAuthGuard>[0] &
  Parameters<typeof registerCsrf>[0] &
  Parameters<typeof registerRequestGuards>[0] &
  Parameters<typeof registerRateLimit>[0] &
  Parameters<typeof registerErrorHandling>[0] &
  Parameters<typeof registerJsonParser>[0] &
  Parameters<typeof registerQuerySemantics>[0] & {
    routeManifest: NonNullable<Parameters<typeof registerErrorHandling>[1]>['routeManifest'];
    addContentTypeParser?: (...args: unknown[]) => unknown;
  };

export interface CrossCuttingOptions {
  authService?: NonNullable<Parameters<typeof registerAuthGuard>[1]>['authService'];
  resolveSession?: NonNullable<Parameters<typeof registerAuthGuard>[1]>['resolveSession'];
  sessionCookieName?: string;
  accessLogSink?: NonNullable<Parameters<typeof registerAccessLog>[1]>['sink'];
  accessLogErrorSink?: NonNullable<Parameters<typeof registerAccessLog>[1]>['errorSink'];
  internalErrorSink?: unknown;
  rateLimitNow?: () => number;
  pat?: NonNullable<Parameters<typeof registerAuthGuard>[1]>['pat'];
  contentTypeParsers: Record<string, (request: unknown, payload: string) => unknown>;
  mcpFallback?: NonNullable<Parameters<typeof registerErrorHandling>[1]>['mcpFallback'];
  pluginHost?: unknown | null;
}

export async function registerCrossCutting(app: CrossCuttingApp, options: CrossCuttingOptions) {
  await app.register(cookie);
  await registerRequestId(app);
  await registerSecurityHeaders(app);
  registerAccessLog(app, {
    sink: options.accessLogSink,
    errorSink: options.accessLogErrorSink,
  });
  registerAuthGuard(app, {
    authService: options.authService,
    resolveSession: options.resolveSession,
    sessionCookieName: options.sessionCookieName,
    pat: options.pat,
    internalErrorSink: options.internalErrorSink,
  });
  await registerCsrf(app);
  registerRequestGuards(app, {
    contentTypes: ['application/json', ...Object.keys(options.contentTypeParsers)],
  });
  await registerRateLimit(app, { clock: options.rateLimitNow });
  registerErrorHandling(app, {
    internalErrorSink: options.internalErrorSink,
    routeManifest: app.routeManifest,
    mcpFallback: options.mcpFallback,
    pluginHost: options.pluginHost ?? null,
  });
  registerJsonParser(app);
  for (const [contentType, parser] of Object.entries(options.contentTypeParsers)) {
    app.addContentTypeParser(contentType, { parseAs: 'string' }, parser);
  }
  registerQuerySemantics(app);
}
