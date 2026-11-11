/**
 * 新建资源只展示公开地址的生成规则，不按名称预测具体链接。
 * 实际 slug 由后端在创建时生成（前缀 + 8 位随机 base36），创建后固定。
 */
const PUBLIC_PATH_PATTERNS: Record<string, string> = {
  'rules:proxy': '/rules/proxy/rules-7k2m9q1x',
  'rules:replace': '/rules/replacerule/rules-replace-7k2m9q1x',
  'rules:toc': '/rules/tocrule/rules-toc-7k2m9q1x',
  tvbox_json: '/tvbox/tvbox-7k2m9q1x',
  legado_book_source: '/booksource/booksrc-7k2m9q1x',
  opml: '/opml/opml-7k2m9q1x',
  raw: '/raw/raw-7k2m9q1x',
};

const FIXED_SUFFIX = '随机 8 位字符，创建后固定；名称修改不会改变地址。';

export function publicPathHint(kind: string, ruleType: string): string {
  if (kind === 'ai_model') {
    return 'AI 模型不生成公开文件；保存后在 AI 聚合中使用网关地址。';
  }
  const key = kind === 'rules' ? `rules:${ruleType || 'proxy'}` : kind;
  const pattern = PUBLIC_PATH_PATTERNS[key];
  return pattern
    ? `创建后自动生成（形如 ${pattern}）；${FIXED_SUFFIX}`
    : `创建后自动生成公开地址；${FIXED_SUFFIX}`;
}
