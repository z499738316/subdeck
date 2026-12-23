/*
 * Fastify 应用装配根（3.0 重写，B1 横切契约）。
 * 只负责创建实例、注册全局插件与公共面；业务域路由由后续批次注册到这里。
 * 默认入口是 server.js → src/entry/fastify-entry.js（B6a 起）。
 *
 * 装配顺序（语义冻结）：cookie → requestId → security → access-log 上下文
 * → csrf → auth guard → body/query 准入 → rate limit → 错误处理器/404/405
 * → JSON parser → query 语义(preValidation) → 根 surface。
 * 默认不产生 DB/文件副作用：auth 服务由 3.0 组合根（db 注入）构造。
 * 领域服务构建在 runtime-services.js，B5b runtime 由 b5b-services.js 组装。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import env from '@fastify/env';
import multipart from '@fastify/multipart';
import { BODY_LIMIT } from '../infra/config.js';
import { registerRequestId, genReqId } from '../http/fastify/request-id.js';
import { registerSecurityHeaders } from '../http/fastify/security.js';
import { registerAccessLog } from '../http/fastify/access-log.js';
import { registerCsrf } from '../http/fastify/csrf.js';
import { registerAuthGuard, AuthServiceMissingError } from '../http/fastify/auth.js';
import { registerRequestGuards } from '../http/fastify/request-guards.js';
import { registerRateLimit } from '../http/fastify/rate-limit.js';
import { createPatRateLimiter } from '../http/fastify/pat-rate-limit.js';
import {
  registerErrorHandling,
  createFrameworkErrors,
  MAX_PARAM_LENGTH,
  logInternalError,
} from '../http/fastify/errors.js';
import { registerJsonParser } from '../http/fastify/json-parser.js';
import { parseQuery } from '../http/fastify/query-parser.js';
import { registerQuerySemantics } from '../http/fastify/query-semantics.js';
import { registerSurface } from '../http/fastify/surface.js';
import { registerPublicHttpConnectHandler } from '../http/fastify/routes/plugin-host-surface-routes.js';
import { registerPublicSubscriptions } from '../modules/b6a/public/plugin.js';
import { createRuntimeServices, splitAppOptions } from './runtime-services.js';
import type { RuntimeServiceOptions, RuntimeServices } from './runtime-services.js';
import { registerB5aAiRoutes } from '../modules/b5a/gateway/plugin.js';
import {
  registerB5bMcpGateway,
  createMcpProtocolHandler,
} from '../modules/b5b/mcp/gateway/plugin.js';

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

// 启动期环境变量校验：类型/默认值/范围；只校验、不消费（运行时仍直接读 process.env）。
// 未列出的变量（HOST_AGENT_ASSET_DIR、PROXY_SECRET、VM_LATENCY_OFFSET、SUB_DECK_* 等）
// 保持透传，由运行时/启动早期各自处理。
const ENV_SCHEMA = {
  type: 'object',
  properties: {
    PORT: { type: 'integer', minimum: 1, maximum: 65535, default: 8787 },
    HOST: { type: 'string', default: '0.0.0.0' },
    COOKIE_DOMAIN: { type: 'string', default: '' },
    PROXY_SOCKET: { type: 'string', default: '' },
    DATA_DIR: { type: 'string' },
    TRUST_PROXY: { type: 'string', default: '' },
    VM_ENABLED: { type: 'string', default: '1' },
    VM_URL: { type: 'string', default: '' },
  },
};

/** 路由清单条目：onRoute 记录的方法/URL/config/auth/schema。 */
export interface RouteManifestEntry {
  methods: unknown[];
  url: string;
  config: unknown;
  auth: unknown;
  schema: unknown;
}

/**
 * Fastify 实例类型增强（纯类型层）：装配根在实例上挂 services 与 routeManifest，
 * 供入口/路由/错误出口读取；运行期仍由 decorate/addHook 产生。
 */
declare module 'fastify' {
  interface FastifyInstance {
    services: RuntimeServices | null;
    routeManifest: RouteManifestEntry[];
  }
}

interface AuthServiceProviderInput {
  getAdminUsername?: () => string;
}

function createAuthServiceProvider(authService: AuthServiceProviderInput | null | undefined) {
  if (authService) return async () => authService;
  // 未注入说明装配缺陷：fail closed，禁止回退旧 auth/旧 DB。
  return async () => {
    throw new AuthServiceMissingError();
  };
}

interface AuthSinkEvent {
  action?: unknown;
  username?: string;
  ip?: string;
  requestId?: string;
}

type AuditSink = (event: AuthSinkEvent) => void;

function createAuditSink(
  auditSink: AuditSink | undefined,
  services: RuntimeServices | null,
): AuditSink | undefined {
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

type AuthServicePort = NonNullable<RuntimeServiceOptions['authService']>;

/**
 * Fastify 实例的结构桥接（纯类型层）：既可从真实 FastifyInstance 赋值，
 * 也可赋给各注册入口的本地 app seam（7e 的 seam 只声明各自使用的方法）。
 * 运行期对象仍是同一个 Fastify 实例，不产生包装函数。
 */
interface AppBridge {
  register?: (...args: unknown[]) => unknown;
  route: (...args: unknown[]) => unknown;
  addHook?: (...args: unknown[]) => unknown;
  decorate: (...args: unknown[]) => unknown;
  decorateRequest?: (...args: unknown[]) => unknown;
  addContentTypeParser?: (...args: unknown[]) => unknown;
  setErrorHandler?: (...args: unknown[]) => unknown;
  setNotFoundHandler?: (...args: unknown[]) => unknown;
  services: RuntimeServices | null;
  routeManifest: RouteManifestEntry[];
  server?: {
    emit: (event: string, request: unknown, response: unknown) => unknown;
    on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  };
  listen: (options: unknown) => Promise<unknown>;
  close?: () => Promise<unknown>;
}

/** 所有注册入口 app 参数的交集（7e seam 的编译期合并，不改变运行期调用）。 */
type AppSeams = Parameters<typeof registerRequestId>[0] &
  Parameters<typeof registerSecurityHeaders>[0] &
  Parameters<typeof registerAccessLog>[0] &
  Parameters<typeof registerAuthGuard>[0] &
  Parameters<typeof registerCsrf>[0] &
  Parameters<typeof registerRequestGuards>[0] &
  Parameters<typeof registerRateLimit>[0] &
  Parameters<typeof registerErrorHandling>[0] &
  Parameters<typeof registerJsonParser>[0] &
  Parameters<typeof registerQuerySemantics>[0];

export type BuiltApp = AppSeams & AppBridge;

/**
 * 访问日志 sink 端口：真实 writer（createAccessLogSink）可带 dispose，
 * 关闭链末尾 flush 队列；数组收集器等测试 sink 无 dispose 时不参与关闭链。
 */
type AccessLogSinkPort = ((record: unknown) => unknown) & { dispose?: () => unknown };

interface BuildAppOptions {
  staticRoot?: string;
  authService?: AuthServicePort | null;
  resolveSession?: ((token: string, request: unknown) => Promise<unknown>) | null;
  sessionCookieName?: string;
  cookieDomain?: string;
  auditSink?: AuditSink;
  accessLogSink?: AccessLogSinkPort;
  accessLogErrorSink?: NonNullable<Parameters<typeof registerAccessLog>[1]>['errorSink'];
  internalErrorSink?: unknown;
  rateLimitNow?: () => number;
  patClock?: () => number;
  contentTypeParsers?: Record<string, (request: unknown, payload: string) => unknown>;
  failWithoutDb?: boolean;
  db?: RuntimeServiceOptions['db'];
  [key: string]: unknown;
}

type StatusPageLimitProvider = () => {
  consume(ip: unknown): { allowed: boolean; retryAfterSec?: number };
} | null;

function createFastifyInstance(
  fastifyOptions: Record<string, unknown>,
  internalErrorSink: unknown,
  getStatusPageLimit?: StatusPageLimitProvider,
  getPluginHost?: () => NonNullable<RuntimeServices['pluginHost']> | null | undefined,
): FastifyInstance {
  // 边界：实例选项 seam 与 FastifyServerOptions 同形，运行期同一对象传给 Fastify。
  return Fastify({
    ...fastifyOptions,
    // 安全默认值放在展开之后，调用方不得通过选项关闭。
    logger: false,
    bodyLimit: BODY_LIMIT,
    exposeHeadRoutes: false,
    trustProxy: false,
    requestIdHeader: false,
    genReqId,
    // 边界：7e frameworkErrors seam 与 Fastify 处理器类型不同，运行期同一处理器。
    frameworkErrors: createFrameworkErrors({
      internalErrorSink,
      ...(getStatusPageLimit ? { getStatusPageLimit } : {}),
      ...(getPluginHost ? { getPluginHost } : {}),
    }) as AnyFunction as FastifyServerOptions['frameworkErrors'],
    routerOptions: {
      maxParamLength: MAX_PARAM_LENGTH,
      querystringParser: parseQuery,
    },
    ajv: { customOptions: AJV_CUSTOM_OPTIONS },
  } as FastifyServerOptions);
}

function createBuiltAppInstance(
  fastifyOptions: Record<string, unknown>,
  internalErrorSink: unknown,
) {
  let services: RuntimeServices | null = null;
  const getStatusPageLimit: StatusPageLimitProvider = () => {
    const consume = services?.b4?.consumeStatusPageLimit;
    return typeof consume === 'function' ? { consume: (ip: unknown) => consume(ip) } : null;
  };
  const app = createFastifyInstance(
    fastifyOptions,
    internalErrorSink,
    getStatusPageLimit,
    () => services?.pluginHost,
  );
  return {
    app: app as AppBridge as BuiltApp,
    bindStatusPageLimit: (next: RuntimeServices | null) => {
      services = next;
    },
  };
}

function registerRouteManifest(app: BuiltApp): RouteManifestEntry[] {
  const routeManifest: RouteManifestEntry[] = [];
  app.decorate('routeManifest', routeManifest);
  app.addHook('onRoute', (route: RouteHookOptions) => {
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

interface RouteHookOptions {
  method?: unknown;
  url: string;
  config?: Record<string, unknown>;
  auth?: unknown;
  schema?: unknown;
}

interface CrossCuttingOptions {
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
  pluginHost?: RuntimeServices['pluginHost'] | null;
}

async function registerCrossCutting(app: BuiltApp, options: CrossCuttingOptions) {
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

async function registerRootSurface(app: BuiltApp, surfaceOptions: RootSurfaceOptions) {
  // 边界：surface 插件入参 seam 与 Fastify 插件类型不同，运行期同一插件函数。
  await app.register(registerSurface as AnyFunction, surfaceOptions);
}

async function registerBasePlugins(app: BuiltApp) {
  await app.register(env, { confKey: 'config', dotenv: false, schema: ENV_SCHEMA });
  await app.register(multipart, {
    attachFieldsToBody: false,
    limits: { fileSize: 32 * 1024 * 1024, files: 1, fields: 50 },
  });
}

interface PatGuardOptions {
  services: RuntimeServices | null;
  authService: AuthServiceProviderInput | null | undefined;
  patClock: (() => number) | undefined;
}

function createPatGuardOptions({ services, authService, patClock }: PatGuardOptions) {
  return {
    service: services?.patService,
    limiter: createPatRateLimiter({ clock: patClock }),
    auditWriter: services?.auditWriter,
    // 拒绝审计 60 秒节流与令牌限流共用注入时钟（测试可推进窗口）。
    now: patClock,
    getAdminUsername: () => {
      try {
        return authService?.getAdminUsername?.() || '';
      } catch {
        return '';
      }
    },
  };
}

function registerServiceLifecycle(
  app: BuiltApp,
  services: RuntimeServices | null,
  accessLogSink?: AccessLogSinkPort,
) {
  if (
    !services?.dispose &&
    !services?.b3b?.dispose &&
    !services?.b4?.dispose &&
    !services?.b3c?.dispose &&
    !accessLogSink?.dispose
  ) {
    return;
  }
  // 访问日志队列的 flush/终态直写挂 preClose：closing 置位后、server.close() 之前执行，
  // 不依赖 app.close() 是否在预算内完成（Fastify 的 onClose 排在 server.close() 之后，
  // 超时路径不会执行；安全审查 C1）。此时新请求已被 503 短路，在途请求完成后走直写。
  // 两处 dispose 均幂等：onClose 链的兜底调用与 services.b5a.dispose 里的重复调用无害。
  app.addHook('preClose', async () => {
    try {
      services?.b5a?.accessLogWriter?.dispose?.();
    } catch {
      /* flush 失败不阻塞关闭链 */
    }
    try {
      accessLogSink?.dispose?.();
    } catch {
      /* flush 失败不阻塞关闭链 */
    }
  });
  app.addHook('onClose', async () => {
    const steps: Array<(() => unknown) | undefined> = [
      () => services?.pluginHost?.dispose?.(),
      () => services?.b5b?.dispose?.(),
      () => services?.b4?.dispose?.(),
      () => services?.b5a?.dispose?.(),
      () => services?.b3c?.dispose?.(),
      () => services?.b3b?.dispose?.(),
      () => services?.dispose?.(),
      // 兜底：preClose 已 dispose 时此处幂等返回。
      () => accessLogSink?.dispose?.(),
    ];
    for (const step of steps) {
      try {
        await step?.();
      } catch {
        /* dispose 失败不阻塞关闭链 */
      }
    }
  });
}

interface PrepareServiceOptionsResult {
  serviceOptions: RuntimeServiceOptions;
  fastifyOptions: Record<string, unknown>;
}

function prepareServiceOptions(
  transportOptions: Record<string, unknown>,
  {
    authService,
    staticRoot,
  }: { authService: AuthServicePort | null | undefined; staticRoot: string },
): PrepareServiceOptionsResult {
  const { serviceOptions, fastifyOptions } = splitAppOptions(transportOptions);
  // authService 既用于横切 guard/路由，也必须回传给 B3a/B3b 服务装配；
  // 否则 createB3aServices 会自行构造默认 auth，覆盖注入的 stub。
  // null/undefined 在 createB3aServices 内同为 falsy（回退默认 auth），保持既有语义。
  serviceOptions.authService = authService ?? undefined;
  // B4 采集器产物默认根与静态根一致（public/agent）；测试可注入独立根。
  serviceOptions.staticRoot = staticRoot;
  return { serviceOptions, fastifyOptions };
}

function createInternalErrorReporter(sink: unknown) {
  return (error: unknown, request: { id?: unknown }) =>
    logInternalError(sink, error as Parameters<typeof logInternalError>[1], request);
}

function createMcpHandlerFor(services: RuntimeServices | null, sink: unknown) {
  if (!services?.b5b) return null;
  return createMcpProtocolHandler(services.b5b.gateway, createInternalErrorReporter(sink));
}

function registerApiGateways(
  app: BuiltApp,
  services: RuntimeServices | null,
  mcpProtocolHandler: ReturnType<typeof createMcpProtocolHandler> | null,
  internalErrorSink: unknown,
) {
  const reportInternalError = createInternalErrorReporter(internalErrorSink);
  if (services?.b5a) {
    // 边界：网关分发器入参是本地 raw seam，插件 seam 以 unknown 声明，运行期同一函数。
    registerB5aAiRoutes(app, {
      dispatcher: services.b5a.dispatcher as NonNullable<
        Parameters<typeof registerB5aAiRoutes>[1]
      >['dispatcher'],
      reportInternalError,
    });
  }
  if (services?.b5b) {
    registerB5bMcpGateway(app, {
      gateway: services.b5b.gateway,
      // 未装配协议处理器时传 undefined（插件按 falsy 走 createMcpProtocolHandler 兜底）。
      handleProtocolRequest: mcpProtocolHandler ?? undefined,
    });
  }
}

type RootSurfaceOptions = NonNullable<Parameters<typeof registerSurface>[1]>;
type ErrorFallback = NonNullable<Parameters<typeof registerErrorHandling>[1]>['mcpFallback'];
/** 通用函数 seam：用于 Fastify 插件/错误处理器与 7e seam 的类型桥接（运行期同一函数）。 */
type AnyFunction = (...args: never[]) => unknown;

interface PublicAndSurfacesContext {
  services: RuntimeServices | null;
  authService: AuthServicePort | null | undefined;
  mcpProtocolHandler?: unknown;
  options: RootSurfaceOptions & {
    staticRoot: string;
    cookieDomain: string;
    auditSink?: AuditSink;
    internalErrorSink?: unknown;
  };
}

/** 公开订阅注入 seam 的 publicBase 参数类型（来自 settings 服务的公开地址请求）。 */
type PublicBaseRequest = Parameters<RuntimeServices['settingsService']['publicBase']>[0];

async function registerPublicAndSurfaces(app: BuiltApp, context: PublicAndSurfacesContext) {
  const { services, authService, options } = context;
  // 公开订阅只在根路径注册，先于静态 wildcard；不进入 surface。
  // 边界：公开订阅只读取 b3b.aggregates/b6a.publicContent，服务集合以既有对象传入。
  // 边界：公开订阅插件只读取 b3b.aggregates/b6a.publicContent，运行期传入同一服务集合；
  // publicBase 形参在插件 seam 中声明为 unknown，调用点按 settings 的请求形状传入。
  type PublicSubscriptionsServices = NonNullable<
    Parameters<typeof registerPublicSubscriptions>[1]
  >['services'];
  const publicBase = (raw: unknown) =>
    services?.settingsService?.publicBase?.(raw as PublicBaseRequest)?.baseUrl || '';
  await registerPublicSubscriptions(app, {
    services: services as object as PublicSubscriptionsServices,
    publicBase,
  });
  // 边界：surface 只读取既有组合根字段，运行期同一服务对象。
  await registerRootSurface(app, {
    staticRoot: options.staticRoot,
    getAuthService: createAuthServiceProvider(authService),
    auditSink: createAuditSink(options.auditSink, services),
    cookieDomain: options.cookieDomain,
    services,
    getFilingNumbers: services?.getFilingNumbers,
    internalErrorSink: options.internalErrorSink,
  } as object as RootSurfaceOptions);
  const disposeConnectSockets = registerPublicHttpConnectHandler(
    app.server,
    () => services?.pluginHost ?? null,
    { getCloseTimeoutMs: () => services?.pluginHost?.publicHttpConnectCloseMs?.() },
  );
  app.addHook('preClose', async () => {
    disposeConnectSockets();
  });
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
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
    patClock,
    contentTypeParsers = {},
    failWithoutDb = false,
    ...transportOptions
  } = options;
  if (failWithoutDb && !options.db) {
    throw new Error('3.0 Fastify 入口需要 3.0 数据库连接（禁止回退旧 auth/db）');
  }
  const { serviceOptions, fastifyOptions } = prepareServiceOptions(
    { ...transportOptions, patClock },
    {
      authService: injectedAuthService,
      staticRoot,
    },
  );
  const { app, bindStatusPageLimit } = createBuiltAppInstance(fastifyOptions, internalErrorSink);
  await registerBasePlugins(app);
  registerRouteManifest(app);
  const services = createRuntimeServices(serviceOptions);
  bindStatusPageLimit(services);
  // 测试/排障注入点：显式读取每实例服务（冷却/ASR/日志等），不改变响应契约。
  app.decorate('services', services);
  const authService = services?.authService || injectedAuthService;
  // `/mcp` 协议处理器同时用于 7 方法路由与 notFound 兜底（TRACE/PROPFIND 等）。
  const mcpProtocolHandler = createMcpHandlerFor(services, internalErrorSink);
  registerServiceLifecycle(app, services, accessLogSink);
  await registerCrossCutting(app, {
    authService,
    resolveSession,
    sessionCookieName,
    accessLogSink,
    accessLogErrorSink,
    internalErrorSink,
    rateLimitNow,
    pat: createPatGuardOptions({ services, authService, patClock }),
    contentTypeParsers,
    mcpFallback: mcpProtocolHandler as AnyFunction as ErrorFallback,
    pluginHost: services?.pluginHost ?? null,
  });
  registerApiGateways(app, services, mcpProtocolHandler, internalErrorSink);
  await registerPublicAndSurfaces(app, {
    services,
    authService,
    mcpProtocolHandler,
    options: { staticRoot, cookieDomain, auditSink, internalErrorSink },
  });
  return app;
}
