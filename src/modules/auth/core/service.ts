/*
 * 可注入的认证服务（3.0-B3a）：密码哈希、会话、登录失败限流与初始化状态
 * 只有这一份实现；3.0 组合根（src/composition/b3a-services.js）用 3.0 数据
 * 基线注入依赖并绑定自己的实例。
 * 本文件不依赖 3.0 之前的 DB/crypto/paths 单例。
 */
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword, randomToken, verifyPassword } from '../../../infra/passwords.js';
import type { PlatformDatabase } from '../../../types/db.js';
import { createLoginAttempts } from './attempts.js';
import type { LoginAttempts } from './attempts.js';
import { createSessions, SESSION_COOKIE, SESSION_MAX_AGE } from './sessions.js';
import type { SessionRecord, SessionStore } from './sessions.js';
import { createDbSessions, hashSessionToken, sessionTokenHashActive } from './session-store.js';
import { createTwoFactor } from './two-factor.js';
import type { TwoFactorCrypto } from './two-factor.js';

export { SESSION_COOKIE, SESSION_MAX_AGE };

const DEFAULT_USERNAME = 'admin';

interface SettingsStore {
  get(key: string): string;
  set(key: string, value: string): void;
  /** 可选事务能力（3.0 组合根注入的 settings store 提供）；缺失时退化为顺序写入。 */
  transaction?<T>(fn: () => T): T;
}

interface PasswordTools {
  hashPassword(password: unknown): Promise<string>;
  verifyPassword(password: unknown, stored?: string): Promise<boolean>;
  randomToken(bytes?: number): string;
}

interface AuthState {
  initializing: boolean;
}

interface AuthCtx {
  settings: SettingsStore;
  passwords: PasswordTools;
  env: Record<string, string | undefined>;
  dataDir: string;
  sessions: SessionStore;
  state: AuthState;
}

interface BuildSessionsOptions {
  db?: PlatformDatabase | null;
  settings: SettingsStore;
  now: () => number;
  passwords: PasswordTools;
}

interface BuildTwoFactorOptions {
  settings: SettingsStore;
  crypto: TwoFactorCrypto | null;
  now: () => number;
  twoFactorAttempts: LoginAttempts;
}

interface PruneInput {
  sessions: SessionStore;
  attempts: LoginAttempts;
  twoFactorAttempts: LoginAttempts;
}

interface PruneResult {
  sessions: number;
  attempts: number;
}

interface CreateAuthServiceOptions {
  settings?: SettingsStore;
  db?: PlatformDatabase | null;
  crypto?: TwoFactorCrypto | null;
  passwords?: PasswordTools;
  env?: Record<string, string | undefined>;
  dataDir?: string;
  now?: () => number;
  pruneIntervalMs?: number;
}

interface AuthService {
  isInitialized(): boolean;
  ensureAdminPassword(log?: (message: string) => void): Promise<void>;
  initializeAdmin(username: unknown, password: unknown): Promise<boolean>;
  createSession(): string;
  getSession(token: unknown): SessionRecord | null;
  destroySession(token: unknown): void;
  destroyAllSessions(): void;
  verifyAdminPassword(password: unknown): Promise<boolean>;
  getAdminUsername(): string;
  normalizeAdminUsername(value: unknown): string;
  isValidAdminUsername(value: unknown): boolean;
  verifyAdminCredentials(username: unknown, password: unknown): Promise<boolean>;
  setAdminUsername(username: unknown): void;
  setAdminPassword(newPassword: unknown): Promise<void>;
  beginLoginAttempt(ip: string): boolean;
  finishLoginAttempt(ip: string, success: boolean): void;
  abandonLoginAttempt(ip: string): void;
  clearLoginFailures(ip: string): void;
  prune(): PruneResult;
  SESSION_COOKIE: string;
  SESSION_MAX_AGE: number;
  /** 只读会话复核（批次 4 T19-01）：令牌哈希是否对应有效会话；不续期、失败关闭。 */
  sessionTokenHashActive(
    db: unknown,
    tokenHash: string,
    now: number,
    onStorageError?: (err: unknown) => void,
  ): boolean;
  /** Cookie 令牌 → SHA-256 哈希（与会话存储同口径；路由层经 context 注入取用，不 import auth）。 */
  hashSessionToken(token: unknown): string;
  dispose?: () => void;
}

function normalizeUsername(value: unknown): string {
  return String(value || '').trim();
}

function isInitialized(settings: SettingsStore): boolean {
  return Boolean(settings.get('password_hash'));
}

async function ensureAdminPassword(
  ctx: AuthCtx,
  log: (message: string) => void = () => {},
): Promise<void> {
  const { settings, passwords, env } = ctx;
  const hash = settings.get('password_hash');
  const envPassword = env.ADMIN_PASSWORD;
  if (envPassword !== undefined && envPassword !== '') {
    if (!hash || !(await passwords.verifyPassword(envPassword, hash))) {
      const nextHash = await passwords.hashPassword(envPassword);
      settings.set('password_hash', nextHash);
      // 密码找回/重置后必须作废既有会话（与 setAdminPassword 同口径），否则旧 Cookie 仍可继续访问。
      ctx.sessions.destroyAll();
      removeAdminPasswordFile(ctx);
      log('[auth] 管理员密码已同步为 ADMIN_PASSWORD 环境变量的值，既有会话已失效');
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

function writeSettingsAtomically(settings: SettingsStore, write: () => void): void {
  const transaction = settings.transaction;
  if (typeof transaction === 'function') transaction.call(settings, write);
  else write();
}

function removeAdminPasswordFile(ctx: AuthCtx): void {
  if (!ctx.dataDir) return;
  try {
    fs.rmSync(path.join(ctx.dataDir, 'admin-password.txt'), { force: true });
  } catch {
    /* 忽略 */
  }
}

async function initializeAdmin(
  ctx: AuthCtx,
  username: unknown,
  password: unknown,
): Promise<boolean> {
  if (isInitialized(ctx.settings) || ctx.state.initializing) return false;
  ctx.state.initializing = true;
  try {
    if (isInitialized(ctx.settings)) return false;
    // 先完成密码哈希，再在同一事务内写用户名与密码哈希；失败不留下半初始化状态。
    const passwordHash = await ctx.passwords.hashPassword(password);
    writeSettingsAtomically(ctx.settings, () => {
      setAdminUsername(ctx, username);
      ctx.settings.set('password_hash', passwordHash);
    });
    ctx.sessions.destroyAll();
    removeAdminPasswordFile(ctx);
    return true;
  } finally {
    ctx.state.initializing = false;
  }
}

async function verifyAdminPassword(ctx: AuthCtx, password: unknown): Promise<boolean> {
  return ctx.passwords.verifyPassword(String(password || ''), ctx.settings.get('password_hash'));
}

function getAdminUsername(settings: SettingsStore): string {
  return settings.get('admin_username') || DEFAULT_USERNAME;
}

function isValidAdminUsername(value: unknown): boolean {
  const username = normalizeUsername(value);
  return username.length >= 3 && username.length <= 32 && !/[\s\x00-\x1f]/.test(username); // eslint-disable-line no-control-regex -- 有意匹配空白和 C0 控制字符，用于拒绝管理员用户名中的这类字符
}

async function verifyAdminCredentials(
  ctx: AuthCtx,
  username: unknown,
  password: unknown,
): Promise<boolean> {
  const provided = normalizeUsername(username).toLowerCase();
  const expected = getAdminUsername(ctx.settings).toLowerCase();
  const passwordOk = await verifyAdminPassword(ctx, password);
  return provided === expected && passwordOk;
}

function setAdminUsername(ctx: AuthCtx, username: unknown): void {
  ctx.settings.set('admin_username', normalizeUsername(username));
}

async function setAdminPassword(ctx: AuthCtx, newPassword: unknown): Promise<void> {
  const passwordHash = await ctx.passwords.hashPassword(newPassword);
  writeSettingsAtomically(ctx.settings, () => ctx.settings.set('password_hash', passwordHash));
  ctx.sessions.destroyAll();
  removeAdminPasswordFile(ctx);
}

function buildSessions({ db, settings, now, passwords }: BuildSessionsOptions): SessionStore {
  // 3.0 组合根注入 db 后会话落库（重启不掉线）；无 db 的单测/旧门面继续用内存实现。
  if (!db) return createSessions({ now, randomToken: passwords.randomToken });
  return createDbSessions({
    db,
    now,
    randomToken: passwords.randomToken,
    getUsername: () => getAdminUsername(settings),
  });
}

function buildTwoFactorApi({ settings, crypto, now, twoFactorAttempts }: BuildTwoFactorOptions) {
  const twoFactor = createTwoFactor({ settings, crypto, now });
  return {
    beginTwoFactorAttempt: twoFactorAttempts.begin,
    finishTwoFactorAttempt: twoFactorAttempts.finish,
    abandonTwoFactorAttempt: twoFactorAttempts.abandon,
    clearTwoFactorFailures: twoFactorAttempts.clear,
    twoFactorStatus: () => twoFactor.status(),
    twoFactorBeginSetup: (account: unknown) =>
      twoFactor.beginSetup(account || getAdminUsername(settings)),
    twoFactorConfirmSetup: (code: unknown) => twoFactor.confirmSetup(code),
    twoFactorDisable: (code: unknown) => twoFactor.disable(code),
    twoFactorCreateChallenge: () => twoFactor.createChallenge(),
    twoFactorVerifyLogin: (challenge: unknown, code: unknown) =>
      twoFactor.verifyLogin(challenge, code),
    twoFactorRequired: () => twoFactor.status().required,
    twoFactorEnabled: () => twoFactor.status().enabled,
  };
}

function pruneAuthState({ sessions, attempts, twoFactorAttempts }: PruneInput): PruneResult {
  twoFactorAttempts.prune();
  return { sessions: sessions.prune(), attempts: attempts.prune() };
}

/**
 * 批次 4 T19-01：SSE 心跳重校验用的只读复核 + Cookie 令牌哈希（经服务公开面暴露；
 * core 私有目录不跨层 import，路由层经 context 注入取用，不 import auth）。
 */
function buildSessionRecheckApi(): Pick<
  AuthService,
  'sessionTokenHashActive' | 'hashSessionToken'
> {
  return {
    sessionTokenHashActive: (
      targetDb: unknown,
      tokenHash: string,
      now: number,
      onStorageError?: (err: unknown) => void,
    ) => sessionTokenHashActive(targetDb as PlatformDatabase, tokenHash, now, onStorageError),
    hashSessionToken: (token: unknown) => hashSessionToken(token),
  };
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
}: CreateAuthServiceOptions = {}): AuthService {
  if (!settings || typeof settings.get !== 'function' || typeof settings.set !== 'function') {
    throw new Error('createAuthService 需要 settings.get/set');
  }
  const sessions = buildSessions({ db, settings, now, passwords });
  const attempts = createLoginAttempts({ now });
  const twoFactorAttempts = createLoginAttempts({ now });
  const ctx = { settings, passwords, env, dataDir, sessions, state: { initializing: false } };
  const service: AuthService = {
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
    ...buildSessionRecheckApi(),
  };
  Object.assign(service, buildTwoFactorApi({ settings, crypto, now, twoFactorAttempts }));
  /*
   * 3.0 组合根传入 pruneIntervalMs（60s）按 TTL 清理，避免会话表无界增长；
   * 旧门面不传，继续由 core/index.js 的既有 interval 驱动，行为不变。
   */
  let pruneTimer: ReturnType<typeof setInterval> | null = null;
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
