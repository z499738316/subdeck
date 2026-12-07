/*
 * 可注入的认证服务（3.0-B3a）：密码哈希、会话、登录失败限流与初始化状态
 * 只有这一份实现；3.0 组合根（src/composition/b3a-services.js）用 3.0 数据
 * 基线注入依赖并绑定自己的实例。
 * 本文件不依赖 3.0 之前的 DB/crypto/paths 单例。
 */
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword, randomToken, verifyPassword } from '../../../infra/passwords.js';
import { createLoginAttempts } from './attempts.js';
import { createSessions, SESSION_COOKIE, SESSION_MAX_AGE } from './sessions.js';
import { createDbSessions } from './session-store.js';
import { createTwoFactor } from './two-factor.js';

export { SESSION_COOKIE, SESSION_MAX_AGE };

const DEFAULT_USERNAME = 'admin';

function normalizeUsername(value) {
  return String(value || '').trim();
}

function isInitialized(settings) {
  return Boolean(settings.get('password_hash'));
}

async function ensureAdminPassword(ctx, log = () => {}) {
  const { settings, passwords, env } = ctx;
  const hash = settings.get('password_hash');
  const envPassword = env.ADMIN_PASSWORD;
  if (envPassword !== undefined && envPassword !== '') {
    if (!hash || !(await passwords.verifyPassword(envPassword, hash))) {
      settings.set('password_hash', await passwords.hashPassword(envPassword));
      log('[auth] 管理员密码已同步为 ADMIN_PASSWORD 环境变量的值');
    }
    return;
  }
  if (!hash) {
    log('========================================================');
    log('  首次部署尚未设置管理员账号');
    log('  请打开 Sub-Deck 页面，按页面提示设置账号和密码。');
    log('  也可以通过 ADMIN_PASSWORD 环境变量指定初始密码。');
    log('========================================================');
  }
}

async function initializeAdmin(ctx, username, password) {
  if (isInitialized(ctx.settings) || ctx.state.initializing) return false;
  ctx.state.initializing = true;
  try {
    if (isInitialized(ctx.settings)) return false;
    setAdminUsername(ctx, username);
    await setAdminPassword(ctx, password);
    return true;
  } finally {
    ctx.state.initializing = false;
  }
}

async function verifyAdminPassword(ctx, password) {
  return ctx.passwords.verifyPassword(String(password || ''), ctx.settings.get('password_hash'));
}

function getAdminUsername(settings) {
  return settings.get('admin_username') || DEFAULT_USERNAME;
}

function isValidAdminUsername(value) {
  const username = normalizeUsername(value);
  return username.length >= 3 && username.length <= 32 && !/[\s\x00-\x1f]/.test(username); // eslint-disable-line no-control-regex -- 有意匹配空白和 C0 控制字符，用于拒绝管理员用户名中的这类字符
}

async function verifyAdminCredentials(ctx, username, password) {
  const provided = normalizeUsername(username).toLowerCase();
  const expected = getAdminUsername(ctx.settings).toLowerCase();
  const passwordOk = await verifyAdminPassword(ctx, password);
  return provided === expected && passwordOk;
}

function setAdminUsername(ctx, username) {
  ctx.settings.set('admin_username', normalizeUsername(username));
}

async function setAdminPassword(ctx, newPassword) {
  ctx.settings.set('password_hash', await ctx.passwords.hashPassword(newPassword));
  ctx.sessions.destroyAll();
  if (ctx.dataDir) {
    try {
      fs.rmSync(path.join(ctx.dataDir, 'admin-password.txt'), { force: true });
    } catch {
      /* 忽略 */
    }
  }
}

function buildSessions({ db, settings, now, passwords }) {
  // 3.0 组合根注入 db 后会话落库（重启不掉线）；无 db 的单测/旧门面继续用内存实现。
  if (!db) return createSessions({ now, randomToken: passwords.randomToken });
  return createDbSessions({
    db,
    now,
    randomToken: passwords.randomToken,
    getUsername: () => getAdminUsername(settings),
  });
}

function buildTwoFactorApi({ settings, crypto, now, twoFactorAttempts }) {
  const twoFactor = createTwoFactor({ settings, crypto, now });
  return {
    beginTwoFactorAttempt: twoFactorAttempts.begin,
    finishTwoFactorAttempt: twoFactorAttempts.finish,
    abandonTwoFactorAttempt: twoFactorAttempts.abandon,
    clearTwoFactorFailures: twoFactorAttempts.clear,
    twoFactorStatus: () => twoFactor.status(),
    twoFactorBeginSetup: (account) => twoFactor.beginSetup(account || getAdminUsername(settings)),
    twoFactorConfirmSetup: (code) => twoFactor.confirmSetup(code),
    twoFactorDisable: (code) => twoFactor.disable(code),
    twoFactorCreateChallenge: () => twoFactor.createChallenge(),
    twoFactorVerifyLogin: (challenge, code) => twoFactor.verifyLogin(challenge, code),
    twoFactorRequired: () => twoFactor.status().required,
    twoFactorEnabled: () => twoFactor.status().enabled,
  };
}

function pruneAuthState({ sessions, attempts, twoFactorAttempts }) {
  twoFactorAttempts.prune();
  return { sessions: sessions.prune(), attempts: attempts.prune() };
}

export function createAuthService({
  settings,
  db = null,
  crypto = null,
  passwords = { hashPassword, verifyPassword, randomToken },
  env = process.env,
  dataDir = '',
  now = () => Date.now(),
  pruneIntervalMs = 0,
} = {}) {
  if (!settings || typeof settings.get !== 'function' || typeof settings.set !== 'function') {
    throw new Error('createAuthService 需要 settings.get/set');
  }
  const sessions = buildSessions({ db, settings, now, passwords });
  const attempts = createLoginAttempts({ now });
  const twoFactorAttempts = createLoginAttempts({ now });
  const ctx = { settings, passwords, env, dataDir, sessions, state: { initializing: false } };
  const service = {
    isInitialized: () => isInitialized(settings),
    ensureAdminPassword: (log) => ensureAdminPassword(ctx, log),
    initializeAdmin: (username, password) => initializeAdmin(ctx, username, password),
    createSession: sessions.create,
    getSession: sessions.get,
    destroySession: sessions.destroy,
    destroyAllSessions: sessions.destroyAll,
    verifyAdminPassword: (password) => verifyAdminPassword(ctx, password),
    getAdminUsername: () => getAdminUsername(settings),
    normalizeAdminUsername: normalizeUsername,
    isValidAdminUsername,
    verifyAdminCredentials: (username, password) => verifyAdminCredentials(ctx, username, password),
    setAdminUsername: (username) => setAdminUsername(ctx, username),
    setAdminPassword: (newPassword) => setAdminPassword(ctx, newPassword),
    beginLoginAttempt: attempts.begin,
    finishLoginAttempt: attempts.finish,
    abandonLoginAttempt: attempts.abandon,
    clearLoginFailures: attempts.clear,
    prune: () => pruneAuthState({ sessions, attempts, twoFactorAttempts }),
    SESSION_COOKIE,
    SESSION_MAX_AGE,
  };
  Object.assign(service, buildTwoFactorApi({ settings, crypto, now, twoFactorAttempts }));
  /*
   * 3.0 组合根传入 pruneIntervalMs（60s）按 TTL 清理，避免会话表无界增长；
   * 旧门面不传，继续由 core/index.js 的既有 interval 驱动，行为不变。
   */
  let pruneTimer = null;
  if (Number.isFinite(pruneIntervalMs) && pruneIntervalMs > 0) {
    pruneTimer = setInterval(() => service.prune(), pruneIntervalMs);
    pruneTimer.unref?.();
  }
  service.dispose = () => {
    if (pruneTimer) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
  };
  return service;
}
