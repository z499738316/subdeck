// 路由项构造器：管理端路由统一 auth=true，减少重复对象字面量。
export function authRoute(method, path, handler) {
  return { method, path, auth: true, handler };
}
