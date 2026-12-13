// R6：严格哨兵形状。只有本工具实际生成的固定前缀/精确形状才算哨兵；
// 值里只要含 `fixture` 子串（如 `MyFixtureNode`）不算，必须继续脱敏/扫描。
// 与 deterministic.mjs 的生成规则保持同步，测试会覆盖每个形状。

// 只认本工具实际生成的 kind，避免 `fixture-<任意私名>` 被误当哨兵。
const STRICT_FIXTURE_KINDS =
  'secret|token|status-token|api-key|uuid|header|header-value|arg|hash|mcp-token|request|key|setting|ai-key|upstream-key|opaque|email|phone|node|userinfo|comment|command|env|tvbox|signing-secret|topic|bark-key|gotify-token|pushplus-token|tool-description|source|actor';

const STRICT_PATTERNS = [
  // mapName 固定为 `Fixture-<8hex>`，可能追加 `-<digest>`；不接受任意 `Fixture-` 前缀。
  /^Fixture-[0-9a-f]{8}(?:-|$)/,
  new RegExp(`^fixture-(?:${STRICT_FIXTURE_KINDS})(?:-|$)`),
  /^sdtest_[0-9a-f]{16}$/, // mapToken 默认前缀
  /^sdk_[0-9a-f]{8}(?:_|$)/, // MCP token 前缀（token_prefix 无尾下划线）
  // 新 sk- 格式的精确夹具哨兵：仅此形状放行，近似哨兵/真实值仍扫描。
  /^sk-fixture-token-[0-9a-f]{16}$/,
  /^SubDeckFixture\//, // mapUserAgent
  /^status-fixture$/, // settings.family_status_page_slug 兜底
  /^(?:fx|res|agg|mcp|mcpagg)-[0-9a-f]{10}$/, // mapSlug 各前缀
  /^tool-[0-9a-f]{10}(?:-[0-9a-f]{12})?$/, // MCP 工具名；碰撞时带确定性后缀
  /^(?:run|brun|trun)-[0-9a-f]{12}$/, // mapRunId 各前缀
  /^req-[0-9a-f]{10}$/, // request_id
  /^p[0-9a-f]{8}(?:\.[a-z0-9]+)?$/i, // URL 路径段
  /^q[0-9a-f]{8}$/i, // query 值
  /^f[0-9a-f]{8}$/i, // URL fragment
  /^h\d+\.example\.test$/, // 映射后的主机名
];

/** 去掉包裹标点后判断是否为严格哨兵。 */
export function isStrictSentinel(value: unknown): boolean {
  const text = String(value ?? '')
    .trim()
    .replace(/^["'([{<]+/, '')
    .replace(/[)"'\]}>.,;:]+$/, '');
  if (!text) return false;
  return STRICT_PATTERNS.some((pattern) => pattern.test(text));
}

// 等值检查用：严格哨兵的“跨度”形状。只覆盖本工具实际生成的固定部分，
// 不把哨兵后的任意后缀吞进跨度；匹配区间必须完整落在某个跨度内才跳过。
export const STRICT_SENTINEL_SPAN_PATTERNS = Object.freeze([
  /\bFixture-[0-9a-f]{8}(?:-[0-9a-f]+)*/g,
  new RegExp(`\\bfixture-(?:${STRICT_FIXTURE_KINDS})(?:-[0-9a-f]{8,16})?`, 'g'),
  /\bsdtest_[0-9a-f]{16}/g,
  /\bsdk_[0-9a-f]{8}(?:_[0-9a-f]+)?/g,
  // 只覆盖完整精确哨兵，15 位 hex / 追加字符 / 宽前缀都不算。
  /\bsk-fixture-token-[0-9a-f]{16}\b/g,
  // mapUserAgent 的固定输出；只认完整固定形状，避免把后面的私有文本吞掉。
  /SubDeckFixture\/1\.0 \((?:desktop|mobile|bot|other)\)/g,
  /\bstatus-fixture\b/g,
  /\b(?:fx|res|agg|mcp|mcpagg)-[0-9a-f]{10}\b/g,
  /\btool-[0-9a-f]{10}(?:-[0-9a-f]{12})?\b/g,
  /\b(?:run|brun|trun)-[0-9a-f]{12}\b/g,
  /\breq-[0-9a-f]{10}\b/g,
  /\bp[0-9a-f]{8}(?:\.[a-z0-9]+)?\b/gi,
  /\bq[0-9a-f]{8}\b/gi,
  /\bqk[0-9a-f]{8}\b/g,
  /\bf[0-9a-f]{8}\b/gi,
  /\bh\d+\.example\.test\b/g,
]);

/** token 是否以严格哨兵形状开头（用于 `fixture-secret-...` 之外的前缀判断）。 */
export function hasStrictSentinelPrefix(value: unknown): boolean {
  const text = String(value ?? '').trim();
  if (!text) return false;
  return STRICT_PATTERNS.some((pattern) => {
    const match = text.match(pattern);
    return Boolean(match && match[0].length > 0);
  });
}
