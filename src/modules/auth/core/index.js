/*
 * auth 实现域（S4-19 自 src/auth.js 整迁，owner=src/auth.js，prep §0.3）。
 *
 * sessions/attempts Map、initializing 标志与 60s 清理 interval 随本文件
 * 整迁且 ESM 唯一实例；经根门面 src/auth.js 与经 modules/auth/{handlers,session}.js
 * 所在路径读写的是同一份状态。本目录不反向 import 根门面或 handlers/session，
 * 依赖只有 db/infra（modules→infra/legacy 合法边，与 base 等价仅改相对路径）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../../infra/paths.js';
import { getSetting, setSetting } from '../../../db.js';
import { hashPassword, verifyPassword, randomToken } from '../../../infra/crypto.js';

const SESSION_TTL = 7 * 24 * 3600 * 1000;
const sessions = new Map();

const DEFAULT_USERNAME = 'admin';

const attempts = new Map();
const MAX_ATTEMPTS = 6;
const LOCK_MS = 60 * 1000;
// 失败记录只需保留到锁定结束后的观察期，避免被大量来源撑大内存。
const ATTEMPT_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPT_ENTRIES = 10_000;

function pruneAttempts(now = Date.now()) {
  for (const [ip, record] of attempts) {
    if (Number(record?.pending) > 0) continue;
    const until = Number(record?.until) || 0;
    const lastSeen = Number(record?.lastSeen) || 0;
    if (until > now) continue;
    if (!lastSeen || lastSeen < now - ATTEMPT_TTL_MS) attempts.delete(ip);
  }
  if (attempts.size <= MAX_ATTEMPT_ENTRIES) return;
  const excess = attempts.size - MAX_ATTEMPT_ENTRIES;
  let removed = 0;
  for (const [ip, record] of attempts) {
    if (Number(record?.pending) > 0) continue;
    attempts.delete(ip);
    removed += 1;
    if (removed >= excess) break;
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [token, s] of sessions) if (s.expires < now) sessions.delete(token);
  pruneAttempts(now);
}, 60 * 1000).unref();

export function isInitialized() {
  return Boolean(getSetting('password_hash'));
}

/**
 * 启动时检查管理员凭据：
 * - 设置了 ADMIN_PASSWORD 环境变量：每次启动同步（可用于找回密码）
 * - 从未初始化：不生成随机密码，等待用户在首次部署页面自行设置账号和密码
 * - log：启动提示输出，由 infra/lifecycle.js 显式传入 console（启动横幅）；默认 no-op
 */
export async function ensureAdminPassword(log = () => {}) {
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
    log('  请打开 Sub-Deck 页面，按页面提示设置账号和密码。');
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
  return username.length >= 3 && username.length <= 32 && !/[\s\x00-\x1f]/.test(username); // eslint-disable-line no-control-regex -- 有意匹配空白和 C0 控制字符，用于拒绝管理员用户名中的这类字符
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

/**
 * 在 await 密码校验之前同步占用一次尝试名额。
 * 这样同一 IP 的并发请求无法在首次失败写入之前一起通过检查，
 * 也就不能把 6 次/分钟的锁定窗口放大成任意并发。
 */
export function beginLoginAttempt(ip) {
  const now = Date.now();
  const record = attempts.get(ip) || { count: 0, until: 0, lastSeen: now, pending: 0 };
  if (record.until > now) return false;
  if (record.count + record.pending >= MAX_ATTEMPTS) return false;
  record.pending += 1;
  record.lastSeen = now;
  attempts.set(ip, record);
  return true;
}

/** 校验结束后释放占位；失败时累加计数，达到上限后锁定。 */
export function finishLoginAttempt(ip, success) {
  const now = Date.now();
  const record = attempts.get(ip);
  if (!record) return;
  record.pending = Math.max(0, Number(record.pending) - 1);
  if (success) {
    record.count = 0;
    record.until = 0;
  } else {
    record.count += 1;
    record.lastSeen = now;
    if (record.count >= MAX_ATTEMPTS) {
      record.until = now + LOCK_MS;
      record.count = 0;
    }
  }
  if (record.pending === 0 && record.until <= now && record.count === 0) {
    attempts.delete(ip);
  }
  if (attempts.size > MAX_ATTEMPT_ENTRIES) pruneAttempts(now);
}

/** 校验过程自身异常时只释放占位，不把基础设施错误算成密码错误。 */
export function abandonLoginAttempt(ip) {
  const record = attempts.get(ip);
  if (!record) return;
  record.pending = Math.max(0, Number(record.pending) - 1);
  if (record.pending === 0 && record.until <= Date.now() && record.count === 0) {
    attempts.delete(ip);
  }
}

export function clearLoginFailures(ip) {
  const record = attempts.get(ip);
  if (!record) return;
  if (Number(record.pending) > 0) {
    record.count = 0;
    record.until = 0;
    return;
  }
  attempts.delete(ip);
}

export const SESSION_COOKIE = 'cd_session';
export const SESSION_MAX_AGE = Math.floor(SESSION_TTL / 1000);
