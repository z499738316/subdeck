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
import { resolvePublicUrl } from '../infra/public-url.js';
import { isTrustedProxyRequest } from '../infra/client-ip.js';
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
import { createB3aServices } from './b3a-services.js';
import { createB3bServices } from './b3b-services.js';
import { createB3cServices } from './b3c-services.js';
import { createB4Services } from './b4-services.js';
import { createB5aServicesFromApp } from './b5a-services.js';
import { registerB5aCcRoutes } from '../modules/b5a/gateway/plugin.js';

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

function createAuditSink(auditSink, services) {
  if (typeof auditSink === 'function') return auditSink;
  if (!services) return undefined;
  return (event) => {
    services.auditWriter.write({
      action: event.action,
      targetType: 'auth',
      targetName: event.username || '',
      username: event.username || '',
      ip: event.ip || '',
      requestId: event.requestId || '',
    });
  };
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
 * @param {object} [options.db] 3.0 initDb 连接（注入后装配 B3a/B3b 服务）
 * @param {object} [options.crypto] B3b 加密适配注入（默认由 keyPath/dataDir 构造平台 crypto）
 * @param {Function} [options.fetchImpl] 导入/同步/TVBox/AI 密钥测试的 fetch seam
 * @param {Function|{deliverOnce:Function}} [options.notificationDelivery] 通知投递 seam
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
      schema: route.schema || null,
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

async function registerMountedSurfaces(app, surfaceOptions) {
  await app.register(registerSurface, { ...surfaceOptions, mountPath: '/' });
  await app.register(registerSurface, {
    ...surfaceOptions,
    mountPath: '/deck',
    prefix: '/deck',
  });
}

function registerServiceLifecycle(app, services) {
  if (!services?.dispose && !services?.b3b?.dispose && !services?.b4?.dispose) return;
  app.addHook('onClose', async () => {
    services?.b4?.dispose?.();
    services?.b5a?.dispose?.();
    services?.b3c?.dispose?.();
    services?.b3b?.dispose?.();
    services?.dispose?.();
  });
}

function buildB3aRuntime(db, options) {
  return createB3aServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    authService: options.authService,
    holidaysFetchForYear: options.holidaysFetchForYear,
    onRetentionChange: options.onRetentionChange,
    aiTestTimeoutMs: options.aiTestTimeoutMs,
  });
}

function buildB3bRuntime(db, options) {
  return createB3bServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    substoreBaseUrl: options.substoreBaseUrl,
    substoreClient: options.substoreClient,
    fetchImpl: options.fetchImpl,
    notificationDelivery: options.notificationDelivery,
    clock: options.b3bClock,
    crypto: options.crypto,
  });
}

function buildB3cRuntime(db, options) {
  return createB3cServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    substoreBaseUrl: options.substoreBaseUrl,
    substoreClient: options.substoreClient,
    fetchImpl: options.fetchImpl,
    notificationDelivery: options.notificationDelivery,
    crypto: options.crypto,
    clock: options.b3cClock,
    dnsLookup: options.dnsLookup,
    timing: options.b3cTiming,
  });
}

function buildB4PublicUrlSeam(env) {
  const trustProxy = env?.TRUST_PROXY;
  const proxySecret = env?.PROXY_SECRET;
  return {
    resolvePublicUrl: (request, options = {}) =>
      resolvePublicUrl(request, { ...options, trustProxy, proxySecret }),
    isTrustedProxyRequest: (request) => isTrustedProxyRequest(request, { trustProxy, proxySecret }),
  };
}

function buildB4Runtime(db, options) {
  return createB4Services({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    staticRoot: options.staticRoot,
    crypto: options.b4Crypto,
    clock: options.b4Clock,
    agentAssetRoots: options.b4AgentAssetRoots,
    vmConfig: options.b4VmConfig,
    fetchImpl: options.fetchImpl,
    pingCapability: options.b4PingCapability,
    dnsLookup: options.b4DnsLookup,
    enqueueMetrics: options.b4ReportEnqueue,
    env: options.b4Env ?? process.env,
    publicUrl: buildB4PublicUrlSeam(options.b4Env ?? process.env),
  });
}

function createRuntimeServices(options) {
  const runtime = {
    db: options.db ?? null,
    dataDir: options.dataDir ?? '',
    keyPath: options.keyPath ?? '',
    authService: options.authService,
    holidaysFetchForYear: options.holidaysFetchForYear ?? null,
    onRetentionChange: options.onRetentionChange ?? null,
    aiTestTimeoutMs: options.aiTestTimeoutMs ?? 30000,
    substoreBaseUrl: options.substoreBaseUrl ?? '',
    substoreClient: options.substoreClient ?? null,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    notificationDelivery: options.notificationDelivery ?? null,
    b3bClock: options.b3bClock ?? Date.now,
    crypto: options.crypto ?? null,
    b3cClock: options.b3cClock ?? Date.now,
    dnsLookup: options.dnsLookup,
    b3cTiming: options.b3cTiming ?? null,
    staticRoot: options.staticRoot ?? '',
    b4Clock: options.b4Clock ?? Date.now,
    b4AgentAssetRoots: options.b4AgentAssetRoots ?? null,
    b4VmConfig: options.b4VmConfig ?? null,
    b4PingCapability: options.b4PingCapability ?? null,
    b4ReportEnqueue: options.b4ReportEnqueue ?? null,
    b4Crypto: options.b4Crypto ?? null,
    b4DnsLookup: options.b4DnsLookup,
    b4Env: options.b4Env ?? null,
    b5aClock: options.b5aClock ?? null,
    b5aGetSetting: options.b5aGetSetting ?? null,
    b5aSecretKey: options.b5aSecretKey,
  };
  if (!runtime.db) return null;
  const b3a = buildB3aRuntime(runtime.db, runtime);
  const b3b = buildB3bRuntime(runtime.db, runtime);
  return {
    ...b3a,
    b3c: buildB3cRuntime(runtime.db, runtime),
    b3b,
    b4: buildB4Runtime(runtime.db, runtime),
    b5a: createB5aServicesFromApp({
      db: runtime.db,
      options: runtime,
      crypto: runtime.crypto || b3b.crypto,
      settingsService: b3a.settingsService,
      subscriptions: b3b.subscriptions,
      loadHolidayCalendar: b3a.holidaysService
        ? () => b3a.holidaysService.loadHolidayCalendar()
        : null,
    }),
  };
}

const SERVICE_OPTION_KEYS = [
  'db',
  'dataDir',
  'keyPath',
  'holidaysFetchForYear',
  'onRetentionChange',
  'aiTestTimeoutMs',
  'substoreBaseUrl',
  'substoreClient',
  'fetchImpl',
  'notificationDelivery',
  'b3bClock',
  'crypto',
  'b3cClock',
  'dnsLookup',
  'b3cTiming',
  'staticRoot',
  'b4Clock',
  'b4AgentAssetRoots',
  'b4VmConfig',
  'b4PingCapability',
  'b4ReportEnqueue',
  'b4Crypto',
  'b4DnsLookup',
  'b4Env',
  'b5aClock',
  'b5aGetSetting',
  'b5aSecretKey',
];

function splitAppOptions(options) {
  const rest = { ...options };
  const serviceOptions = {};
  for (const key of SERVICE_OPTION_KEYS) {
    serviceOptions[key] = rest[key];
    delete rest[key];
  }
  return { serviceOptions, fastifyOptions: rest };
}

export async function buildApp(options = {}) {
  const {
    staticRoot = DEFAULT_STATIC_ROOT,
    authService: injectedAuthService,
    resolveSession,
    sessionCookieName,
    cookieDomain = process.env.COOKIE_DOMAIN || '',
    auditSink,
    accessLogSink,
    accessLogErrorSink,
    internalErrorSink,
    rateLimitNow,
    contentTypeParsers = {},
    ...transportOptions
  } = options;
  const { serviceOptions, fastifyOptions } = splitAppOptions(transportOptions);
  // authService 既用于横切 guard/路由，也必须回传给 B3a/B3b 服务装配；
  // 否则 createB3aServices 会懒加载默认 src/auth.js，覆盖注入的 stub。
  serviceOptions.authService = injectedAuthService;
  // B4 采集器产物默认根与静态根一致（public/agent）；测试可注入独立根。
  serviceOptions.staticRoot = staticRoot;
  const app = createFastifyInstance(fastifyOptions, internalErrorSink);
  registerRouteManifest(app);
  const services = createRuntimeServices(serviceOptions);
  // 测试/排障注入点：显式读取每实例服务（冷却/ASR/日志等），不改变响应契约。
  app.decorate('services', services);
  const authService = services?.authService || injectedAuthService;
  registerServiceLifecycle(app, services);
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
  if (services?.b5a) {
    registerB5aCcRoutes(app, { dispatcher: services.b5a.dispatcher });
  }
  await registerMountedSurfaces(app, {
    staticRoot,
    getAuthService: createAuthServiceProvider(authService),
    auditSink: createAuditSink(auditSink, services),
    cookieDomain,
    services,
    getFilingNumbers: services?.getFilingNumbers,
  });
  return app;
}
