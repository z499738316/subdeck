/*
 * 裸 PAT 令牌脱敏唯一实现（4.7.0 安全补修，06-decision-03）：
 * 日志/审计/错误体/投递记录/访问日志共用，任何输出都不出现完整 `pat_` 令牌。
 *
 * - 只匹配 `pat_` + 48 位 base62（与创建/认证/扫描口径一致）；
 * - `github_pat_` 等带单词字符前缀的标识不命中；
 * - 纯函数、无副作用，可在 shared 层被 infra/http/modules 引用。
 */
export const PAT_TOKEN_PATTERN = /\bpat_[A-Za-z0-9]{48}\b/g;
export const PAT_TOKEN_REPLACEMENT = 'pat_[REDACTED]';

/**
 * 替换文本中的完整 PAT；非字符串原样返回。
 * 字符串入参保持 string 返回，调用方可直接当字符串使用。
 */
export function redactPatTokens(value: string): string;
export function redactPatTokens(value: unknown): unknown;
export function redactPatTokens(value: unknown): unknown {
  if (typeof value !== 'string' || value.length === 0) return value;
  return value.replace(PAT_TOKEN_PATTERN, PAT_TOKEN_REPLACEMENT);
}
