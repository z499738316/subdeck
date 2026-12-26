/*
 * 3.0 公共面插件：只挂根路径（4.1 起 /deck 全部 404）。
 * 注册顺序：显式路由（/health、/api/v1/auth/*）在前，静态 wildcard 在后。
 */
import { registerHealth } from './health.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerStatic } from './static.js';
import { registerSettingsRoutes } from './routes/settings-routes.js';
import { registerBackupAutoRoutes } from './routes/backup-auto-routes.js';
import { registerAccessTokenRoutes } from './routes/access-token-routes.js';
import { registerHolidayRoutes } from './routes/holiday-routes.js';
import { registerLogsRoutes } from './routes/logs-routes.js';
import { registerResourcesRoutes } from './routes/resources-routes.js';
import { registerAggregatesRoutes } from './routes/aggregates-routes.js';
import { registerSubscriptionsRoutes } from './routes/subscriptions-routes.js';
import { registerNotificationsRoutes } from './routes/notifications-routes.js';
import { registerB3cCheckRunRoutes } from './routes/b3c-check-runs-routes.js';
import { registerB3cCheckViewRoutes } from './routes/b3c-check-view-routes.js';
import { registerB3cAiRoutes } from './routes/b3c-ai-routes.js';
import { registerAiSamplingRoutes } from './routes/ai-sampling-routes.js';
import { registerB4HostsRoutes } from './routes/b4-hosts-routes.js';
import { registerB4MonitorsRoutes } from './routes/b4-monitors-routes.js';
import { registerB4StatusPagesRoutes } from './routes/b4-status-pages-routes.js';
import { registerB4MaintenanceRoutes } from './routes/b4-maintenance-routes.js';
import { registerB4StatusEventRoutes } from './routes/b4-status-events-routes.js';
import { registerB4ExternalRoutes } from './routes/b4-external-routes.js';
import { registerB5bMcpRoutes } from './routes/b5b-mcp-routes.js';
import { registerAiWorkbenchRoutes } from './routes/ai-workbench-routes.js';
import { registerPluginHostRoutes } from './routes/plugin-host-routes.js';
import { registerPluginHostSurfaceRoutes } from './routes/plugin-host-surface-routes.js';
import type { PluginHostService } from '../../modules/plugin-host/service.js';

// 注册面类型从各注册入口推导，保证门面与实现同源（只用于编译期）。
type HealthApp = Parameters<typeof registerHealth>[0];
type AuthRoutesApp = Parameters<typeof registerAuthRoutes>[0];
type AuthRoutesOptions = NonNullable<Parameters<typeof registerAuthRoutes>[1]>;
type StaticApp = Parameters<typeof registerStatic>[0];
type SettingsCtx = Parameters<typeof registerSettingsRoutes>[1];
type BackupCtx = Parameters<typeof registerBackupAutoRoutes>[1];
type AccessTokenCtx = Parameters<typeof registerAccessTokenRoutes>[1];
type HolidayCtx = Parameters<typeof registerHolidayRoutes>[1];
type LogsCtx = Parameters<typeof registerLogsRoutes>[1];
type ResourcesCtx = Parameters<typeof registerResourcesRoutes>[1];
type AggregatesCtx = Parameters<typeof registerAggregatesRoutes>[1];
type SubscriptionsCtx = Parameters<typeof registerSubscriptionsRoutes>[1];
type NotificationsCtx = Parameters<typeof registerNotificationsRoutes>[1];
type B3cRunsCtx = Parameters<typeof registerB3cCheckRunRoutes>[1];
type B3cViewCtx = Parameters<typeof registerB3cCheckViewRoutes>[1];
type B3cAiCtx = Parameters<typeof registerB3cAiRoutes>[1];
type AiSamplingCtx = Parameters<typeof registerAiSamplingRoutes>[1];
type B4HostsCtx = Parameters<typeof registerB4HostsRoutes>[1];
type B4MonitorsCtx = Parameters<typeof registerB4MonitorsRoutes>[1];
type B4StatusPagesCtx = Parameters<typeof registerB4StatusPagesRoutes>[1];
type B4MaintenanceCtx = Parameters<typeof registerB4MaintenanceRoutes>[1];
type B4StatusEventsCtx = Parameters<typeof registerB4StatusEventRoutes>[1];
type B4ExternalCtx = Parameters<typeof registerB4ExternalRoutes>[1];
type B5bCtx = Parameters<typeof registerB5bMcpRoutes>[1];
type AiWorkbenchCtx = Parameters<typeof registerAiWorkbenchRoutes>[1];

/** 组合根 settings 服务：settings 自身方法 + check-view 要求的 string 化 baseUrl。 */
type SurfaceSettingsService = Omit<SettingsCtx['services']['settingsService'], 'publicBase'> & {
  publicBase(raw: unknown): { baseUrl: string; [key: string]: unknown };
};

/** 组合根 traffic-stats 服务：logs 的宽松入参与 b3c-ai 的具体返回同源。 */
interface SurfaceTrafficStatsService {
  computeTrafficStats(query?: {
    range?: unknown;
    tzMinutes?: unknown;
  }): ReturnType<B3cAiCtx['services']['trafficStatsService']['computeTrafficStats']>;
}

/** 组合根 auth 服务：auth-routes 的会话方法与 settings 的账号方法交集。 */
type SurfaceAuthService = Awaited<ReturnType<NonNullable<AuthRoutesOptions['getAuthService']>>> &
  Awaited<ReturnType<SettingsCtx['getAuthService']>>;

/** 组合根服务集合：取各注册入口 context.services / b3c / b3b / b4 / b5a / b5b 的交集。 */
type SurfaceServices = Omit<
  SettingsCtx['services'] &
    BackupCtx['services'] &
    AccessTokenCtx['services'] &
    HolidayCtx['services'] &
    LogsCtx['services'] &
    B3cViewCtx['services'] &
    SubscriptionsCtx['services'] &
    AiSamplingCtx['services'] &
    AiWorkbenchCtx['services'],
  'settingsService' | 'trafficStatsService'
> & {
  settingsService: SurfaceSettingsService;
  trafficStatsService: SurfaceTrafficStatsService;
  b3c: B3cRunsCtx['b3c'] & B3cViewCtx['b3c'] & B3cAiCtx['b3c'];
  b3b: ResourcesCtx['b3b'] &
    AggregatesCtx['b3b'] &
    SubscriptionsCtx['b3b'] &
    NotificationsCtx['b3b'];
  b4: B4HostsCtx['b4'] &
    B4MonitorsCtx['b4'] &
    B4StatusPagesCtx['b4'] &
    B4MaintenanceCtx['b4'] &
    B4StatusEventsCtx['b4'] &
    B4ExternalCtx['b4'];
  b5a: { runtime: unknown };
  b5b: B5bCtx['b5b'];
  auditWriter: SettingsCtx['auditWriter'];
  pluginHost?: PluginHostService;
};

/** registerSurface 选项 seam（由组合根传入）。 */
interface SurfaceOptions {
  getAuthService?: () => Promise<SurfaceAuthService>;
  auditSink?: NonNullable<AuthRoutesOptions['auditSink']>;
  cookieDomain?: string;
  /** 会话 Cookie 名（批次 4：工作台 SSE 心跳重校验绑定原会话）。 */
  sessionCookieName?: string;
  /** Cookie 令牌 → SHA-256 哈希（auth 服务公开面注入；路由不 import auth 模块）。 */
  sessionHashToken?: (token: unknown) => string;
  /** 只读会话复核（哈希 → 是否有效；不续期、失败关闭）。 */
  sessionCheck?: (
    tokenHash: string,
    now: number,
    onStorageError?: (err: unknown) => void,
  ) => boolean;
  getFilingNumbers?: NonNullable<AuthRoutesOptions['getFilingNumbers']>;
  services?: SurfaceServices;
  staticRoot?: string;
  internalErrorSink?: unknown;
}

/** 未注入 auth 服务时保持 base 的 fail-closed：调用即抛 TypeError（500 固定错误体）。 */
function createSurfaceAuthProvider(
  provider: (() => Promise<SurfaceAuthService>) | undefined,
): () => Promise<SurfaceAuthService> {
  if (typeof provider === 'function') return provider;
  return () => {
    throw new TypeError('context.getAuthService is not a function');
  };
}

/** Fastify 实例 seam：取所有注册入口 app 参数的交集。 */
type SurfaceApp = HealthApp &
  AuthRoutesApp &
  StaticApp &
  Parameters<typeof registerSettingsRoutes>[0] &
  Parameters<typeof registerBackupAutoRoutes>[0] &
  Parameters<typeof registerAccessTokenRoutes>[0] &
  Parameters<typeof registerHolidayRoutes>[0] &
  Parameters<typeof registerLogsRoutes>[0] &
  Parameters<typeof registerResourcesRoutes>[0] &
  Parameters<typeof registerAggregatesRoutes>[0] &
  Parameters<typeof registerSubscriptionsRoutes>[0] &
  Parameters<typeof registerNotificationsRoutes>[0] &
  Parameters<typeof registerB3cCheckRunRoutes>[0] &
  Parameters<typeof registerB3cCheckViewRoutes>[0] &
  Parameters<typeof registerB3cAiRoutes>[0] &
  Parameters<typeof registerAiSamplingRoutes>[0] &
  Parameters<typeof registerB4HostsRoutes>[0] &
  Parameters<typeof registerB4MonitorsRoutes>[0] &
  Parameters<typeof registerB4StatusPagesRoutes>[0] &
  Parameters<typeof registerB4MaintenanceRoutes>[0] &
  Parameters<typeof registerB4StatusEventRoutes>[0] &
  Parameters<typeof registerB4ExternalRoutes>[0] &
  Parameters<typeof registerB5bMcpRoutes>[0] &
  Parameters<typeof registerAiWorkbenchRoutes>[0] &
  Parameters<typeof registerPluginHostRoutes>[0] &
  Parameters<typeof registerPluginHostSurfaceRoutes>[0];

/** 组合根公共 routeContext：services + auth 兜底 provider + 会话复核注入缝（批次 4）。 */
function buildRouteContext(options: SurfaceOptions, services: SurfaceServices) {
  return {
    services,
    getAuthService: createSurfaceAuthProvider(options.getAuthService),
    auditWriter: services.auditWriter,
    cookieDomain: options.cookieDomain,
    sessionCookieName: options.sessionCookieName,
    sessionHashToken: options.sessionHashToken,
  };
}

/** services 注入后的业务路由注册：settings/插件宿主/备份/令牌/节假日/日志 + b3c/b3b/b4/b5a/b5b/工作台。 */
function registerServiceRoutes(
  app: SurfaceApp,
  options: SurfaceOptions,
  routeContext: ReturnType<typeof buildRouteContext>,
  services: SurfaceServices,
) {
  registerSettingsRoutes(app, routeContext);
  registerPluginHostRoutes(app, routeContext as never);
  registerPluginHostSurfaceRoutes(app, routeContext as never);
  registerBackupAutoRoutes(app, routeContext);
  registerAccessTokenRoutes(app, routeContext);
  registerHolidayRoutes(app, routeContext);
  registerLogsRoutes(app, routeContext);
  if (services.b3c) {
    const b3cContext = { ...routeContext, b3c: services.b3c };
    registerB3cCheckRunRoutes(app, b3cContext);
    registerB3cCheckViewRoutes(app, b3cContext);
    registerB3cAiRoutes(app, b3cContext);
  }
  if (services.b3b) {
    const b3bContext = { ...routeContext, b3b: services.b3b };
    registerResourcesRoutes(app, b3bContext);
    registerAggregatesRoutes(app, b3bContext);
    registerSubscriptionsRoutes(app, b3bContext);
    registerNotificationsRoutes(app, b3bContext);
  }
  if (services.b4) {
    const b4Context = {
      ...routeContext,
      b4: services.b4,
      internalErrorSink: options.internalErrorSink,
    };
    registerB4HostsRoutes(app, b4Context);
    registerB4MonitorsRoutes(app, b4Context);
    registerB4StatusPagesRoutes(app, b4Context);
    registerB4MaintenanceRoutes(app, b4Context);
    registerB4StatusEventRoutes(app, b4Context);
    // 外部冻结面逐方法显式注册（只注册 4.1 新路径）。
    registerB4ExternalRoutes(app, b4Context);
  }
  if (services.b5a) {
    // 批次 5：旧对话路由随旧助手下线删除；采样/配额仍按「有 b5a 才注册」。
    registerAiSamplingRoutes(app, routeContext);
  }
  if (services.b5b) {
    registerB5bMcpRoutes(app, { ...routeContext, b5b: services.b5b });
  }
  registerAiWorkbenchRoutes(app, routeContext);
}

export async function registerSurface(app: SurfaceApp, options: SurfaceOptions = {}) {
  registerHealth(app);
  registerAuthRoutes(app, {
    getAuthService: options.getAuthService,
    auditSink: options.auditSink,
    cookieDomain: options.cookieDomain,
    getFilingNumbers: options.getFilingNumbers,
  });
  const services = options.services;
  if (services) {
    registerServiceRoutes(app, options, buildRouteContext(options, services), services);
  }
  await registerStatic(app, { staticRoot: options.staticRoot });
}
