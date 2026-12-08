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
import { registerB5aAiChatRoutes } from './routes/b5a-ai-chat-routes.js';
import { registerB5bMcpRoutes } from './routes/b5b-mcp-routes.js';

export async function registerSurface(app, options = {}) {
  registerHealth(app);
  registerAuthRoutes(app, {
    getAuthService: options.getAuthService,
    auditSink: options.auditSink,
    cookieDomain: options.cookieDomain,
    getFilingNumbers: options.getFilingNumbers,
  });
  if (options.services) {
    const routeContext = {
      services: options.services,
      getAuthService: options.getAuthService,
      auditWriter: options.services.auditWriter,
      cookieDomain: options.cookieDomain,
    };
    registerSettingsRoutes(app, routeContext);
    registerBackupAutoRoutes(app, routeContext);
    registerAccessTokenRoutes(app, routeContext);
    registerHolidayRoutes(app, routeContext);
    registerLogsRoutes(app, routeContext);
    if (options.services.b3c) {
      const b3cContext = { ...routeContext, b3c: options.services.b3c };
      registerB3cCheckRunRoutes(app, b3cContext);
      registerB3cCheckViewRoutes(app, b3cContext);
      registerB3cAiRoutes(app, b3cContext);
    }
    if (options.services.b3b) {
      const b3bContext = { ...routeContext, b3b: options.services.b3b };
      registerResourcesRoutes(app, b3bContext);
      registerAggregatesRoutes(app, b3bContext);
      registerSubscriptionsRoutes(app, b3bContext);
      registerNotificationsRoutes(app, b3bContext);
    }
    if (options.services.b4) {
      const b4Context = { ...routeContext, b4: options.services.b4 };
      registerB4HostsRoutes(app, b4Context);
      registerB4MonitorsRoutes(app, b4Context);
      registerB4StatusPagesRoutes(app, b4Context);
      registerB4MaintenanceRoutes(app, b4Context);
      registerB4StatusEventRoutes(app, b4Context);
      // 外部冻结面逐方法显式注册（只注册 4.1 新路径）。
      registerB4ExternalRoutes(app, b4Context);
    }
    if (options.services.b5a) {
      registerB5aAiChatRoutes(app, { ...routeContext, b5a: options.services.b5a });
      registerAiSamplingRoutes(app, routeContext);
    }
    if (options.services.b5b) {
      registerB5bMcpRoutes(app, { ...routeContext, b5b: options.services.b5b });
    }
  }
  await registerStatic(app, { staticRoot: options.staticRoot });
}
