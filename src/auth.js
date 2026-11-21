/*
 * 鉴权与会话门面（S4-19 实现整迁 src/modules/auth/core/，owner=src/auth.js）。
 *
 * sessions/attempts Map、initializing 标志与 60s 清理 interval 随实现迁入
 * core 且 ESM 唯一实例；本文件只做纯 re-export，公共导出名/typeof/arity、
 * 常量值与错误文案零变化。modules/auth/{handlers,session}.js 与全部 src
 * importer 继续经本门面取实现；core 目录不反向 import 本门面。
 */
export {
  isInitialized,
  ensureAdminPassword,
  initializeAdmin,
  createSession,
  getSession,
  destroySession,
  destroyAllSessions,
  verifyAdminPassword,
  getAdminUsername,
  normalizeAdminUsername,
  isValidAdminUsername,
  verifyAdminCredentials,
  setAdminUsername,
  setAdminPassword,
  beginLoginAttempt,
  finishLoginAttempt,
  abandonLoginAttempt,
  clearLoginFailures,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
} from './modules/auth/core/index.js';
