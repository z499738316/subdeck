// R6：严格哨兵形状。只有本工具实际生成的固定前缀/精确形状才算哨兵；
// 值里只要含 `fixture` 子串（如 `MyFixtureNode`）不算，必须继续脱敏/扫描。
// 与 deterministic.mjs 的生成规则保持同步，测试会覆盖每个形状。

const STRICT_PATTERNS = [
  // mapName 固定为 `Fixture-<8hex>`，可能追加 `-<digest>`；不接受任意 `Fixture-` 前缀。
  /^Fixture-[0-9a-f]{8}(?:-|$)/,
  // 只认本工具实际生成的 kind，避免 `fixture-<任意私名>` 被误当哨兵。
  /^fixture-(?:secret|token|status-token|api-key|uuid|header|header-value|arg|hash|mcp-token|request|key|setting|ai-key|upstream-key|opaque|email|phone|node|userinfo|comment|command|env|tvbox|signing-secret|topic|bark-key|gotify-token|pushplus-token|tool-description|source|actor)(?:-|$)/,
  /^sdtest_[0-9a-f]{16}$/, // mapToken 默认前缀
  /^sdk_[0-9a-f]{8}(?:_|$)/, // MCP token 前缀（token_prefix 无尾下划线）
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
export function isStrictSentinel(value) {
  const text = String(value ?? '')
    .trim()
    .replace(/^["'([{<]+/, '')
    .replace(/[)"'\]}>.,;:]+$/, '');
  if (!text) return false;
  return STRICT_PATTERNS.some((pattern) => pattern.test(text));
}

/** token 是否以严格哨兵形状开头（用于 `fixture-secret-...` 之外的前缀判断）。 */
export function hasStrictSentinelPrefix(value) {
  const text = String(value ?? '').trim();
  if (!text) return false;
  return STRICT_PATTERNS.some((pattern) => {
    const match = text.match(pattern);
    return Boolean(match) && match[0].length > 0;
  });
}
