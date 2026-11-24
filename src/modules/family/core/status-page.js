/*
 * family 公开状态页配置/链接/数据（S6-6b-3 自 src/family.js 移出）。
 *
 * token 仍 randomToken(24)+encryptSecret、列表只 hasToken/maskedToken、token 只在
 * 更新/链接响应出现一次；清除仍原子事务（BEGIN IMMEDIATE/COMMIT/ROLLBACK）且不依赖
 * 解密。1 处 .prepare 与事务边界的文本/顺序与 base 逐字一致。
 */
import { db, deleteSetting, getSetting, setSetting } from '../../../db.js';
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  randomToken,
  safeEqual,
} from '../../../infra/crypto.js';
import { HttpError } from '../../../errors.js';
import { STATUS_PAGE_DEFAULT_SLUG, statusPageSlug } from '../family-status-slug.js';
import {
  STATUS_PAGE_ENABLED_KEY,
  STATUS_PAGE_SLUG_KEY,
  STATUS_PAGE_TOKEN_KEY,
} from './constants.js';
import { listFamilyServices } from './crud.js';

export function getFamilyStatusPageConfig() {
  const enabled = getSetting(STATUS_PAGE_ENABLED_KEY, '0') === '1';
  const slug = getSetting(STATUS_PAGE_SLUG_KEY, '') || '';
  const cipher = getSetting(STATUS_PAGE_TOKEN_KEY, '') || '';
  let maskedToken = '';
  if (cipher) {
    try {
      maskedToken = maskSecret(decryptSecret(cipher));
    } catch {
      maskedToken = '';
    }
  }
  return {
    enabled,
    slug,
    hasToken: Boolean(cipher),
    maskedToken,
    publicPath: slug ? `/status/${slug}` : '',
  };
}

/**
 * 更新公开状态页配置。token 只在首次启用/轮换时返回一次，之后只返回掩码。
 */
export function updateFamilyStatusPage(input = {}) {
  const current = getFamilyStatusPageConfig();
  const source = input && typeof input === 'object' ? input : {};
  const enabled = source.enabled === undefined ? current.enabled : Boolean(source.enabled);
  let slug = current.slug;
  if (source.slug !== undefined) slug = statusPageSlug(source.slug);
  // 空且启用时回退默认值；空且停用保持空，避免停用页面继续暴露旧地址。
  if (!slug && enabled) slug = STATUS_PAGE_DEFAULT_SLUG;

  const rotate = source.rotateToken === true;
  let token = '';
  let cipher = getSetting(STATUS_PAGE_TOKEN_KEY, '') || '';
  if (rotate || (enabled && !cipher)) {
    token = randomToken(24);
    cipher = encryptSecret(token);
  }

  setSetting(STATUS_PAGE_ENABLED_KEY, enabled ? '1' : '0');
  setSetting(STATUS_PAGE_SLUG_KEY, slug);
  if (cipher) setSetting(STATUS_PAGE_TOKEN_KEY, cipher);
  return { config: getFamilyStatusPageConfig(), token };
}

/**
 * 清除公开状态页访问密钥（不可逆）。
 *
 * 原子完成：停用状态页并删除 token 密文设置项；slug、家庭服务、检查历史和其他
 * 设置全部保持不变。不清除密文行、也不依赖解密结果，因此密文损坏时仍可删除。
 * 返回值只包含状态摘要，绝不包含 token 明文/密文/掩码。
 */
export function clearFamilyStatusPageToken() {
  db.exec('BEGIN IMMEDIATE');
  try {
    const previousEnabled = getSetting(STATUS_PAGE_ENABLED_KEY, '0') === '1';
    const previousSlug = getSetting(STATUS_PAGE_SLUG_KEY, '') || '';
    // 以设置行是否存在判断，而不是以解密结果/非空值判断：空值或损坏密文
    // 同样属于需要清除的残留行。
    const tokenRow = db
      .prepare('SELECT 1 AS present FROM settings WHERE key = ?')
      .get(STATUS_PAGE_TOKEN_KEY);
    const hadToken = Boolean(tokenRow);
    if (hadToken) deleteSetting(STATUS_PAGE_TOKEN_KEY);
    setSetting(STATUS_PAGE_ENABLED_KEY, '0');
    db.exec('COMMIT');
    return {
      cleared: hadToken,
      previousEnabled,
      previousSlug,
      config: getFamilyStatusPageConfig(),
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已结束 */
    }
    throw err;
  }
}

export function validateFamilyStatusPageToken(slug, providedToken) {
  const config = getFamilyStatusPageConfig();
  if (!config.enabled || !config.slug || !config.hasToken) return false;
  if (!safeEqual(config.slug, String(slug || ''))) return false;
  let expected;
  try {
    expected = decryptSecret(getSetting(STATUS_PAGE_TOKEN_KEY, '') || '');
  } catch {
    return false;
  }
  return Boolean(expected) && safeEqual(expected, String(providedToken || ''));
}

/** 管理端一次性复制公开状态页链接；token 只出现在这次响应里。 */
export function getFamilyStatusPageLink() {
  const config = getFamilyStatusPageConfig();
  if (!config.enabled) throw new HttpError(400, '公开状态页未启用');
  if (!config.slug) throw new HttpError(400, '公开状态页缺少路径');
  let token;
  try {
    token = decryptSecret(getSetting(STATUS_PAGE_TOKEN_KEY, '') || '');
  } catch {
    token = '';
  }
  if (!token) throw new HttpError(400, '公开状态页缺少访问密钥，请先轮换 token');
  return {
    path: config.publicPath,
    queryPath: `${config.publicPath}?token=${encodeURIComponent(token)}`,
  };
}

function overallStatus(services) {
  if (!services.length) return 'unknown';
  const statuses = services.map((item) => item.lastStatus);
  if (statuses.some((status) => status === 'offline')) return 'offline';
  if (statuses.some((status) => status === 'error')) return 'error';
  if (statuses.some((status) => status === 'unknown')) return 'unknown';
  if (statuses.some((status) => status === 'auth')) return 'auth';
  return 'online';
}

export function familyStatusPageData() {
  const services = listFamilyServices().filter((item) => item.enabled);
  const groups = new Map();
  for (const service of services) {
    const key = service.group || '未分组';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(service);
  }
  return {
    services,
    groups: [...groups.entries()].map(([name, items]) => ({ name, items })),
    overall: overallStatus(services),
    updatedAt: services.reduce(
      (latest, item) => (item.lastCheckedAt > latest ? item.lastCheckedAt : latest),
      '',
    ),
  };
}
