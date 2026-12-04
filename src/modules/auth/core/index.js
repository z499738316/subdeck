/*
 * auth 实现域（S4-19 自 src/auth.js 整迁，owner=src/auth.js，prep §0.3）。
 *
 * 3.0-B3a：业务规则抽到可注入的 ./service.js（createAuthService），本文件只
 * 用旧 settings/crypto/DATA_DIR 绑定默认实例并保持原有导出名与行为：
 * sessions/attempts Map、initializing 标志与 60s 清理 interval 仍是进程内
 * 唯一实例；经根门面 src/auth.js 与 modules/auth/{handlers,session}.js 读写
 * 的是同一份状态。本目录不反向 import 根门面或 handlers/session。
 */
import { DATA_DIR } from '../../../infra/paths.js';
import { getSetting, setSetting } from '../../../db.js';
import { hashPassword, randomToken, verifyPassword } from '../../../infra/crypto.js';
import { createAuthService, SESSION_COOKIE, SESSION_MAX_AGE } from './service.js';

const service = createAuthService({
  settings: { get: (key, fallback) => getSetting(key, fallback), set: setSetting },
  passwords: { hashPassword, verifyPassword, randomToken },
  dataDir: DATA_DIR,
});

export { SESSION_COOKIE, SESSION_MAX_AGE };

export const isInitialized = service.isInitialized;
export const ensureAdminPassword = service.ensureAdminPassword;
export const initializeAdmin = service.initializeAdmin;
export const createSession = service.createSession;
export const getSession = service.getSession;
export const destroySession = service.destroySession;
export const destroyAllSessions = service.destroyAllSessions;
export const verifyAdminPassword = service.verifyAdminPassword;
export const getAdminUsername = service.getAdminUsername;
export const normalizeAdminUsername = service.normalizeAdminUsername;
export const isValidAdminUsername = service.isValidAdminUsername;
export const verifyAdminCredentials = service.verifyAdminCredentials;
export const setAdminUsername = service.setAdminUsername;
export const setAdminPassword = service.setAdminPassword;
export const beginLoginAttempt = service.beginLoginAttempt;
export const finishLoginAttempt = service.finishLoginAttempt;
export const abandonLoginAttempt = service.abandonLoginAttempt;
export const clearLoginFailures = service.clearLoginFailures;

setInterval(() => service.prune(), 60 * 1000).unref();
