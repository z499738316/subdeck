import { randomBase62, sha256Hex, safeEqualText } from './base62.js';

/*
 * 主机上报凭据（hk_）的纯格式规则（B4）。
 *
 * 这里是 token 前缀/长度/正则/掩码的唯一事实源：旧 `monitor-hosts/token.js`
 * 与 3.0-B4 主机服务共用，避免 install-command 为了一个正则去 import 旧
 * `infra/crypto.js` / `src/db.js`（传递旧单例）。
 *
 * - 生成：`hk_` + 32 位 base62（拒绝采样），仅字母数字，总长 35；
 * - 掩码：`hk_••••<末4>`；查找哈希为 SHA-256 hex（大小写敏感、定长）；
 * - 常量时间比较：长度不同返回 false，不泄露差异位置。
 */

export { randomBase62, safeEqualText };

export const HOST_TOKEN_PREFIX = 'hk_';
export const HOST_TOKEN_BODY_LENGTH = 32;
// 01 §6.1：`hk_` + 恰好 32 位字母数字（总长 35）；不做超长兼容。
export const HOST_TOKEN_PATTERN = /^hk_[A-Za-z0-9]{32}$/;

/** 拒绝采样生成 base62；结果只含字母数字。 */
export function generateHostToken() {
  return `${HOST_TOKEN_PREFIX}${randomBase62(HOST_TOKEN_BODY_LENGTH)}`;
}

/**
 * 主机 token 的查找哈希（SHA-256 hex）。
 * @param {unknown} token
 * @returns {string}
 */
export function hashHostToken(token) {
  return sha256Hex(token);
}

/**
 * 取 token 末 4 位作为展示提示。
 * @param {unknown} token
 * @returns {string}
 */
export function hostTokenHint(token) {
  return String(token).slice(-4);
}

/**
 * 列表/卡片只展示 `hk_••••1a2b`，完整 token 不进列表响应。
 * @param {unknown} hint
 * @returns {string}
 */
export function maskHostToken(hint) {
  return `${HOST_TOKEN_PREFIX}••••${String(hint || '')}`;
}

/**
 * 只接受 `Authorization: Bearer hk_...`；Cookie/query/其他头一律不认。
 * @param {{ headers?: { authorization?: string | string[] } }} [req]
 * @returns {string | null}
 */
export function extractBearerHostToken(req) {
  const raw = req?.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (typeof header !== 'string') return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  return HOST_TOKEN_PATTERN.test(match[1]) ? match[1] : null;
}
