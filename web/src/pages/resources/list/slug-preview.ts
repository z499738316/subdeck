const RESERVED = new Set([
  'subdeck',
  'api',
  'deck',
  'mcp',
  'sub',
  'rules',
  'tvbox',
  'booksource',
  'profile',
  'cc',
  'raw',
  'opml',
  'assets',
  'favicon.ico',
]);

const COMBINING = /[̀-ͯ]/g;
const NON_SLUG = /[^a-z0-9]+/g;
const EDGE_HYPHENS = /^-+|-+$/g;
const TRAILING_HYPHENS = /-+$/;

/** 与后端 slugifyName 同口径的基础片段（不含冲突后缀）。 */
export function slugifyPreview(name: string): string {
  const normalized = name
    .normalize('NFKD')
    .replace(COMBINING, '')
    .toLowerCase()
    .replace(NON_SLUG, '-');
  return normalized.replace(EDGE_HYPHENS, '').slice(0, 48).replace(TRAILING_HYPHENS, '');
}

const PREFIXES: Record<string, string> = {
  'rules:proxy': '/rules/proxy/',
  'rules:replace': '/rules/replacerule/',
  'rules:toc': '/rules/tocrule/',
  tvbox_json: '/tvbox/',
  legado_book_source: '/booksource/',
  opml: '/opml/',
  raw: '/raw/',
};

/** 后端 buildSlug 回退前缀（shared/slug.js resourceSlugPrefix）。 */
const FALLBACK_PREFIXES: Record<string, string> = {
  'rules:proxy': 'rules',
  'rules:replace': 'rules-replace',
  'rules:toc': 'rules-toc',
  tvbox_json: 'tvbox',
  legado_book_source: 'booksrc',
  opml: 'opml',
  raw: 'raw',
};

const EXTENSIONS: Record<string, string> = {
  'rules:proxy': '.list',
  'rules:replace': '.json',
  'rules:toc': '.json',
  tvbox_json: '.json',
  legado_book_source: '.json',
  opml: '.xml',
  raw: '.txt',
};

/**
 * 只读公开地址预览：名称可生成 slug 时给出预计路径；否则提示后端回退。
 * 不提交 slug，最终地址以创建结果为准（冲突由后端追加 -2…-999）。
 */
export function publicPathPreview(kind: string, ruleType: string, name: string): string {
  if (kind === 'ai_model') return 'AI 模型不生成公开文件，保存后在 AI 聚合中发布网关地址。';
  const key = kind === 'rules' ? `rules:${ruleType || 'proxy'}` : kind;
  const prefix = PREFIXES[key];
  const ext = EXTENSIONS[key];
  if (!prefix || !ext) return '';
  const slug = slugifyPreview(name);
  const reserved = RESERVED.has(slug);
  if (!slug || reserved) {
    const fallback = FALLBACK_PREFIXES[key] || 'resource';
    return `名称无法直接生成地址，后端会使用「${fallback}-<编号>」；最终地址以创建结果为准。`;
  }
  return `预计公开地址：${prefix}${slug}${ext}（冲突时后端自动追加 -2…-999，最终以创建结果为准）`;
}
