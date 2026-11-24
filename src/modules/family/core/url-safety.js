/*
 * family URL 安全链（S6-6b-3 自 src/family.js 移出）：元数据地址判定与家庭服务
 * 专用 URL 校验，语义与 base 逐字一致；tvbox 的 assertSafeUrl 仍是唯一 SSRF 实现。
 */
import { HttpError } from '../../../errors.js';
import { assertSafeUrl } from '../../../tvbox.js';
import { METADATA_HOSTS } from './constants.js';

/** 去掉 IPv6 方括号并忽略大小写，用于元数据地址比较。 */
export function normalizedHostname(parsed) {
  return String(parsed.hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
}

export function isMetadataHost(hostname) {
  const host = String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!host) return false;
  if (METADATA_HOSTS.has(host)) return true;
  return host.endsWith('.metadata.google.internal');
}

/**
 * 家庭服务专用的 URL 校验：
 * 1. 始终只允许 http/https，且不能带账号密码；
 * 2. 始终阻断云元数据地址；
 * 3. allow_private=false 时复用现有 SSRF 校验（DNS、私网、组播等）。
 */
export async function assertFamilyUrl(value, { allowPrivate = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new HttpError(400, '服务 URL 不合法');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, '服务 URL 只支持 http/https 地址');
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, '服务 URL 不能包含账号密码');
  }
  if (isMetadataHost(normalizedHostname(parsed))) {
    throw new HttpError(400, '云元数据地址不允许探测');
  }
  if (!allowPrivate) {
    await assertSafeUrl(parsed.toString());
  }
  return parsed;
}

export function familyMetadataHostname(hostname) {
  return isMetadataHost(hostname);
}
