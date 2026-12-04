/*
 * Fastify 应用装配根（3.0 重写，B1 横切契约）。
 * 只负责创建实例、注册全局插件与公共面；业务域路由由后续批次注册到这里。
 * 生产入口仍是旧 HTTP（server.js → src/app.js），B1 不切换。
 *
 * 装配顺序（语义冻结）：cookie → requestId → security → access-log 上下文
 * → csrf → auth guard → body/query 准入 → rate limit → 错误处理器/404/405
 * → JSON parser → query 语义(preValidation) → 根与 /deck surface。
 * 默认不产生 DB/文件副作用：auth 服务在第一次需要时才懒加载 src/auth.js。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { BODY_LIMIT } from '../infra/config.js';
import { registerRequestId, genReqId } from '../http/fastify/request-id.js';
import { registerSecurityHeaders } from '../http/fastify/security.js';
import { registerAccessLog } from '../http/fastify/access-log.js';
import { registerCsrf } from '../http/fastify/csrf.js';
import { registerAuthGuard, loadDefaultAuthService } from '../http/fastify/auth.js';
import { registerRequestGuards } from '../http/fastify/request-guards.js';
import { registerRateLimit } from '../http/fastify/rate-limit.js';
import {
  registerErrorHandling,
  createFrameworkErrors,
  MAX_PARAM_LENGTH,
} from '../http/fastify/errors.js';
import { registerJsonParser } from '../http/fastify/json-parser.js';
import { parseQuery } from '../http/fastify/query-parser.js';
import { registerQuerySemantics } from '../http/fastify/query-semantics.js';
import { registerSurface } from '../http/fastify/surface.js';

export { MAX_PARAM_LENGTH };

const DEFAULT_STATIC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../public',
);

const AJV_CUSTOM_OPTIONS = {
  removeAdditional: false,
  coerceTypes: false,
  useDefaults: true,
  allErrors: true,
};

function createAuthServiceProvider(authService) {
  if (authService) return async () => authService;
  return () => loadDefaultAuthService();
}

/**
 * @param {object} [options]
 * @param {string} [options.staticRoot] 静态根目录（测试注入临时夹具，默认仓库 public/）
 * @param {object} [options.authService] 注入 auth 服务（测试用；默认懒加载 src/auth.js）
 * @param {(token: string, request: object) => Promise<object|null>} [options.resolveSession] B0 兼容的会话查询
 * @param {string} [options.sessionCookieName] 会话 Cookie 名（默认取 auth 服务 SESSION_COOKIE）
 * @param {string} [options.cookieDomain] Set-Cookie Domain（默认取 infra/config 的 COOKIE_DOMAIN）
 * @param {(event: object) => void} [options.auditSink] 认证审计 sink（默认 no-op）
 * @param {(record: object) => void} [options.accessLogSink] 访问日志 sink（默认结构化日志）
 * @param {(record: object) => void} [options.accessLogErrorSink] 访问日志 sink 异常 sink
 * @param {(record: object) => void} [options.internalErrorSink] 500 内部错误日志 sink
 * @param {() => number} [options.rateLimitNow] 限流时钟注入
 * @param {Record<string, Function>} [options.contentTypeParsers] 额外内容类型解析器
 */
function createFastifyInstance(fastifyOptions, internalErrorSink) {
  return Fastify({
    ...fastifyOptions,
    // 安全默认值放在展开之后，调用方不得通过选项关闭。
    logger: false,
    bodyLimit: BODY_LIMIT,
    exposeHeadRoutes: false,
    trustProxy: false,
    requestIdHeader: false,
    genReqId,
    frameworkErrors: createFrameworkErrors({ internalErrorSink }),
    routerOptions: {
      maxParamLength: MAX_PARAM_LENGTH,
      querystringParser: parseQuery,
    },
    ajv: { customOptions: AJV_CUSTOM_OPTIONS },
  });
}

function registerRouteManifest(app) {
  const routeManifest = [];
  app.decorate('routeManifest', routeManifest);
  app.addHook('onRoute', (route) => {
    routeManifest.push({
      methods: Array.isArray(route.method) ? route.method : [route.method],
      url: route.url,
      config: route.config || {},
      auth: route.config?.auth,
    });
  });
  return routeManifest;
}

async function registerCrossCutting(app, options) {
  await app.register(cookie);
  registerRequestId(app);
  registerSecurityHeaders(app);
  registerAccessLog(app, {
    sink: options.accessLogSink,
    errorSink: options.accessLogErrorSink,
  });
  registerCsrf(app);
  registerAuthGuard(app, {
    authService: options.authService,
    resolveSession: options.resolveSession,
    sessionCookieName: options.sessionCookieName,
  });
  registerRequestGuards(app, {
    contentTypes: ['application/json', ...Object.keys(options.contentTypeParsers)],
  });
  registerRateLimit(app, { now: options.rateLimitNow });
  registerErrorHandling(app, {
    internalErrorSink: options.internalErrorSink,
    routeManifest: app.routeManifest,
  });
  registerJsonParser(app);
  for (const [contentType, parser] of Object.entries(options.contentTypeParsers)) {
    app.addContentTypeParser(contentType, { parseAs: 'string' }, parser);
  }
  registerQuerySemantics(app);
}

export async function buildApp(options = {}) {
  const {
    staticRoot = DEFAULT_STATIC_ROOT,
    authService,
    resolveSession,
    sessionCookieName,
    cookieDomain = process.env.COOKIE_DOMAIN || '',
    auditSink,
    accessLogSink,
    accessLogErrorSink,
    internalErrorSink,
    rateLimitNow,
    contentTypeParsers = {},
    ...fastifyOptions
  } = options;
  const app = createFastifyInstance(fastifyOptions, internalErrorSink);
  registerRouteManifest(app);
  await registerCrossCutting(app, {
    authService,
    resolveSession,
    sessionCookieName,
    accessLogSink,
    accessLogErrorSink,
    internalErrorSink,
    rateLimitNow,
    contentTypeParsers,
  });
  const surfaceOptions = {
    staticRoot,
    getAuthService: createAuthServiceProvider(authService),
    auditSink,
    cookieDomain,
  };
  await app.register(registerSurface, { ...surfaceOptions, mountPath: '/' });
  await app.register(registerSurface, {
    ...surfaceOptions,
    mountPath: '/deck',
    prefix: '/deck',
  });
  return app;
}
