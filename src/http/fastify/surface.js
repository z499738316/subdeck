/*
 * 3.0 公共面插件：同一插件同时挂根路径与 /deck，保证两侧行为一致。
 * 注册顺序：显式路由（/health、/api/v1/auth/*）在前，静态 wildcard 在后。
 */
import { registerHealth } from './health.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerStatic } from './static.js';

export async function registerSurface(app, options = {}) {
  registerHealth(app);
  registerAuthRoutes(app, {
    getAuthService: options.getAuthService,
    auditSink: options.auditSink,
    cookieDomain: options.cookieDomain,
  });
  registerStatic(app, { staticRoot: options.staticRoot, mountPath: options.mountPath });
}
