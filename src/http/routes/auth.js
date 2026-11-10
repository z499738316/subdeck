// 登录态与会话管理路由；前 4 条必须保持 auth: false 且顺序不变。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createAuthRoutes(handlers) {
  const { handleSetup, handleLogin, handleLogout, handleMe } = handlers;
  return [
    { method: 'POST', path: '/api/auth/setup', auth: false, handler: handleSetup },
    { method: 'POST', path: '/api/auth/login', auth: false, handler: handleLogin },
    { method: 'POST', path: '/api/auth/logout', auth: false, handler: handleLogout },
    { method: 'GET', path: '/api/auth/me', auth: false, handler: handleMe },
  ];
}
