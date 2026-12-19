import { randomBytes } from 'node:crypto';
import { customRandom } from 'nanoid';

/*
 * 统一随机访问令牌格式（唯一实现）。
 *
 * 新生成的 MCP Token 与聚合/订阅访问令牌统一为 `sk-` + 48 位 base62，
 * 总长 51；`sk-` 后只允许 A-Za-z0-9，不含 `-`/`_`。旧生成值（MCP 的
 * `sdk_` 前缀、聚合的 base64url）继续有效，本模块只约束新生成值。
 *
 * - 随机源只用 node:crypto；采样由 nanoid customRandom 承担，以 randomBytes
 *   为随机源并按拒绝采样丢弃偏置字节，不使用弱随机。
 * - 本模块必须保持无副作用，供 scripts 直接 import（不得依赖 src/infra/*）。
 */

export const ACCESS_TOKEN_PREFIX = 'sk-';
export const ACCESS_TOKEN_BODY_LENGTH = 48;
export const ACCESS_TOKEN_LENGTH = ACCESS_TOKEN_PREFIX.length + ACCESS_TOKEN_BODY_LENGTH;
export const ACCESS_TOKEN_PATTERN = /^sk-[A-Za-z0-9]{48}$/;

const BASE62_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const generateBase62 = customRandom(BASE62_ALPHABET, ACCESS_TOKEN_BODY_LENGTH, (bytes) =>
  randomBytes(bytes),
);

/**
 * 生成 length 位 base62 随机串；长度须为非负整数（0 返回空串）。
 */
export function randomBase62(length: number): string {
  const size = Number(length);
  if (!Number.isInteger(size) || size < 0) {
    throw new RangeError('base62 长度必须是非负整数');
  }
  return generateBase62(size);
}

/** 生成统一格式访问令牌：`sk-` + 48 位 base62（总长 51）。 */
export function generateAccessToken(): string {
  return `${ACCESS_TOKEN_PREFIX}${randomBase62(ACCESS_TOKEN_BODY_LENGTH)}`;
}
