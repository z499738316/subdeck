import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { getSetting, setSetting } from './db.js';
import { hashPassword, verifyPassword, randomToken } from './crypto.js';

const SESSION_TTL = 7 * 24 * 3600 * 1000;
const sessions = new Map();

const DEFAULT_USERNAME = 'admin';

const attempts = new Map();
const MAX_ATTEMPTS = 6;
const LOCK_MS = 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [token, s] of sessions) if (s.expires < now) sessions.delete(token);
  for (const [ip, a] of attempts) if (a.until && a.until < now - 5 * 60 * 1000) attempts.delete(ip);
}, 60 * 1000).unref();

export function isInitialized() {
  return Boolean(getSetting('password_hash'));
}

/**
 * 启动时检查管理员凭据：
 * - 设置了 ADMIN_PASSWORD 环境变量：每次启动同步（可用于找回密码）
 * - 从未初始化：不生成随机密码，等待用户在首次部署页面自行设置账号和密码
 */
export async function ensureAdminPassword(log = console.log) {
  let hash = getSetting('password_hash');
  const envPassword = process.env.ADMIN_PASSWORD;

  if (envPassword !== undefined && envPassword !== '') {
    if (!hash || !(await verifyPassword(envPassword, hash))) {
      setSetting('password_hash', await hashPassword(envPassword));
      log('[auth] 管理员密码已同步为 ADMIN_PASSWORD 环境变量的值');
    }
    return;
  }

  if (!hash) {
    log('========================================================');
    log('  首次部署尚未设置管理员账号');
    log('  请打开 ConfigDeck 页面，按页面提示设置账号和密码。');
    log('  也可以通过 ADMIN_PASSWORD 环境变量指定初始密码。');
    log('========================================================');
  }
}

let initializing = false;

/**
 * 首次部署时用用户自选的账号和密码完成初始化。
 * 仅在尚未初始化时可用，并发请求只会有一个成功。
 */
export async function initializeAdmin(username, password) {
  if (isInitialized() || initializing) return false;
  initializing = true;
  try {
    if (isInitialized()) return false;
    setAdminUsername(username);
    await setAdminPassword(password);
    return true;
  } finally {
    initializing = false;
  }
}

export function createSession() {
  const token = randomToken(32);
  sessions.set(token, { expires: Date.now() + SESSION_TTL });
  return token;
}

export function getSession(token) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expires < Date.now()) {
    sessions.delete(token);
    return null;
  }
  session.expires = Date.now() + SESSION_TTL;
  return session;
}

export function destroySession(token) {
  if (token) sessions.delete(token);
}

export function destroyAllSessions() {
  sessions.clear();
}

export async function verifyAdminPassword(password) {
  return verifyPassword(String(password || ''), getSetting('password_hash'));
}

export function getAdminUsername() {
  return getSetting('admin_username') || DEFAULT_USERNAME;
}

export function normalizeAdminUsername(value) {
  return String(value || '').trim();
}

export function isValidAdminUsername(value) {
  const username = normalizeAdminUsername(value);
  return username.length >= 3 && username.length <= 32 && !/[\s\x00-\x1f]/.test(username);
}

/**
 * 同时校验账号与密码。即使账号不正确也会执行密码校验，
 * 避免通过响应时间判断账号是否存在。
 */
export async function verifyAdminCredentials(username, password) {
  const provided = normalizeAdminUsername(username).toLowerCase();
  const expected = getAdminUsername().toLowerCase();
  const passwordOk = await verifyAdminPassword(password);
  return provided === expected && passwordOk;
}

export function setAdminUsername(username) {
  setSetting('admin_username', normalizeAdminUsername(username));
}

export async function setAdminPassword(newPassword) {
  setSetting('password_hash', await hashPassword(newPassword));
  destroyAllSessions();
  try {
    fs.rmSync(path.join(DATA_DIR, 'admin-password.txt'), { force: true });
  } catch {
    /* 忽略 */
  }
}

export function checkLoginAllowed(ip) {
  const record = attempts.get(ip);
  return !(record && record.until && record.until > Date.now());
}

export function recordLoginFailure(ip) {
  const record = attempts.get(ip) || { count: 0, until: 0 };
  record.count += 1;
  if (record.count >= MAX_ATTEMPTS) {
    record.until = Date.now() + LOCK_MS;
    record.count = 0;
  }
  attempts.set(ip, record);
}

export function clearLoginFailures(ip) {
  attempts.delete(ip);
}

export const SESSION_COOKIE = 'cd_session';
export const SESSION_MAX_AGE = Math.floor(SESSION_TTL / 1000);
