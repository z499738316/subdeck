/*
 * 3.0 公共面插件：同一插件同时挂根路径与 /deck，保证两侧行为一致。
 * 注册顺序：显式路由（/health、/api/v1/auth/*）在前，静态 wildcard 在后。
 */
import { registerHealth } from './health.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerStatic } from './static.js';
import { registerSettingsRoutes } from './routes/settings-routes.js';
import { registerHolidayRoutes } from './routes/holiday-routes.js';
import { registerLogsRoutes } from './routes/logs-routes.js';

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
    registerHolidayRoutes(app, routeContext);
    registerLogsRoutes(app, routeContext);
  }
  registerStatic(app, { staticRoot: options.staticRoot, mountPath: options.mountPath });
}
