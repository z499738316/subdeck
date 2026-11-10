/*
 * 管理 API 调度：按 apiRoutes 的绝对顺序匹配 method/path，
 * 正则路由捕获 params 后交给 handler。鉴权在读取请求体之前完成。
 */
export function createApiHandler({ apiRoutes, getAuth, sendError }) {
  return async function handleApi(req, res, pathname, query) {
    for (const route of apiRoutes) {
      if (route.method !== req.method) continue;
      let params;
      if (typeof route.path === 'string') {
        if (route.path !== pathname) continue;
        params = [];
      } else {
        const match = pathname.match(route.path);
        if (!match) continue;
        params = match.slice(1);
      }

      if (route.auth) {
        const { session } = getAuth(req);
        if (!session) {
          sendError(res, 401, '请先登录', { code: 'unauthorized' });
          return;
        }
      }

      await route.handler(req, res, { params, query });
      return;
    }
    sendError(res, 404, '接口不存在');
  };
}
