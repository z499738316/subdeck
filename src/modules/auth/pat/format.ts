/*
 * 管理 API 访问令牌格式（PAT，4.7.0）：`pat_` + 48 位 base62，总长 52。
 *
 * - 随机源只用 node:crypto（复用 shared 的拒绝采样 randomBase62），不使用
 *   Math.random/时间戳；服务端生成，不接受自定义令牌值。
 * - 只保存 SHA-256 小写 hex；不存明文、前缀、末四位或可逆密文，不依赖
 *   secret.key。48 位 base62 约 285 位熵，裸 SHA-256 足够且可按索引精确查找。
 * - 本模块无副作用，供路由/服务/扫描脚本复用。
 */
import { createHash } from 'node:crypto';
import { randomBase62 } from '../../../shared/token-format.js';

export const PAT_PREFIX = 'pat_';
export const PAT_BODY_LENGTH = 48;
export const PAT_LENGTH = PAT_PREFIX.length + PAT_BODY_LENGTH;
export const PAT_PATTERN = /^pat_[A-Za-z0-9]{48}$/;
/** 列表固定掩码：不显示末四位或任何可区分片段。 */
export const PAT_MASK = 'pat_****';

/** 生成新令牌明文（只在创建响应返回一次）。 */
export function generatePatToken(): string {
  return `${PAT_PREFIX}${randomBase62(PAT_BODY_LENGTH)}`;
}

/** 计算令牌哈希：仓库唯一算法，认证与落库都必须走这里。 */
export function hashPatToken(token: unknown): string {
  return createHash('sha256').update(String(token)).digest('hex');
}

/** 严格格式校验：长度、前缀、字符集；不做 trim/大小写归一/URL 解码。 */
export function isPatToken(value: unknown): boolean {
  return typeof value === 'string' && value.length === PAT_LENGTH && PAT_PATTERN.test(value);
}
