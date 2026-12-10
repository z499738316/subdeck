import { randomBytes } from 'node:crypto';

/*
 * 统一随机访问令牌格式（唯一实现）。
 *
 * 新生成的 MCP Token 与聚合/订阅访问令牌统一为 `sk-` + 48 位 base62，
 * 总长 51；`sk-` 后只允许 A-Za-z0-9，不含 `-`/`_`。旧生成值（MCP 的
 * `sdk_` 前缀、聚合的 base64url）继续有效，本模块只约束新生成值。
 *
 * - 随机源只用 node:crypto；base62 采用拒绝采样：字节 < 248（62*4）才接受
 *   并 `% 62`，避免取模偏差；不使用 Math.random，不新增依赖。
 * - 本模块必须保持无副作用，供 scripts 直接 import（不得依赖 src/infra/*）。
 */

export const ACCESS_TOKEN_PREFIX = 'sk-';
export const ACCESS_TOKEN_BODY_LENGTH = 48;
export const ACCESS_TOKEN_LENGTH = ACCESS_TOKEN_PREFIX.length + ACCESS_TOKEN_BODY_LENGTH;
export const ACCESS_TOKEN_PATTERN = /^sk-[A-Za-z0-9]{48}$/;

const BASE62_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const BASE62 = BASE62_ALPHABET.length;
// 248 = 62 * 4：>= 248 的字节会让 256 不能均分 62 个字符，直接拒绝。
const REJECTION_LIMIT = Math.floor(256 / BASE62) * BASE62;

/**
 * 生成 length 位 base62 随机串（拒绝采样，无取模偏差）。
 * @param {number} length
 * @returns {string}
 */
export function randomBase62(length) {
  const size = Number(length);
  if (!Number.isInteger(size) || size < 0) {
    throw new RangeError('base62 长度必须是非负整数');
  }
  let output = '';
  while (output.length < size) {
    const bytes = randomBytes(size - output.length);
    for (const byte of bytes) {
      if (byte >= REJECTION_LIMIT) continue;
      output += BASE62_ALPHABET[byte % BASE62];
      if (output.length === size) break;
    }
  }
  return output;
}

/** 生成统一格式访问令牌：`sk-` + 48 位 base62（总长 51）。 */
export function generateAccessToken() {
  return `${ACCESS_TOKEN_PREFIX}${randomBase62(ACCESS_TOKEN_BODY_LENGTH)}`;
}
