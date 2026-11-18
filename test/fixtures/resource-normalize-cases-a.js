/*
 * normalizeResourceInput 特征测试用例矩阵 A（S4-5）：公共字段、缺省值、existing 更新语义、
 * 访问密钥、来源链接四项校验、名称控制字符。
 *
 * 只描述输入：每个用例 { id, input, existing?, randomSlug? }。除 randomSlug 用例外都显式提交
 * s45- 前缀 slug 或给 existing.slug。所有 token、地址都是假值，不联网。
 */

export const TOKEN = 's45tok-abcdef';
export const TOKEN_SHORT = 's45t5';
export const SRC = 'https://src.example.test/conf.json';
export const USERINFO_MARK = 'u45:p45';

const RAW = { name: 's45 raw', slug: 's45-raw', kind: 'raw', content: 'hello\n' };

export function existingRaw(extra = {}) {
  return {
    slug: 's45-old-raw',
    name: 's45 old raw',
    kind: 'raw',
    ruleType: '',
    behavior: 'domain',
    format: 'yaml',
    interval: 7200,
    description: 'old description',
    content: 'old content\n',
    sourceUrl: 'https://src.example.test/old.txt',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    accessToken: TOKEN,
    enabled: false,
    ...extra,
  };
}

const emoji80 = `${'n'.repeat(78)}😀`;
const emoji81 = `${'n'.repeat(79)}😀`;

export const COMMON_CASES = [
  { id: 'R-name-empty', input: { ...RAW, name: '' } },
  { id: 'R-name-spaces', input: { ...RAW, name: '   ' } },
  { id: 'R-name-80', input: { ...RAW, name: 'n'.repeat(80) } },
  { id: 'R-name-81', input: { ...RAW, name: 'n'.repeat(81) } },
  { id: 'R-name-emoji-80', input: { ...RAW, name: emoji80 } },
  { id: 'R-name-emoji-81', input: { ...RAW, name: emoji81 } },
  { id: 'R-name-number', input: { ...RAW, name: 12345 } },
  { id: 'R-slug-upper', input: { ...RAW, slug: 'S45-BAD' } },
  { id: 'R-slug-57', input: { ...RAW, slug: `s45-${'a'.repeat(53)}` } },
  { id: 'R-slug-56', input: { ...RAW, slug: `s45-${'a'.repeat(52)}` } },
  { id: 'R-slug-reserved', input: { ...RAW, slug: 'api' } },
  { id: 'R-slug-trim', input: { ...RAW, slug: '  s45-trim  ' } },
  { id: 'R-slug-empty-new', input: { ...RAW, slug: '' }, randomSlug: true },
  { id: 'R-slug-null-new', input: { ...RAW, slug: null }, randomSlug: true },
  { id: 'R-slug-random-raw', input: { name: 'r', kind: 'raw' }, randomSlug: true },
  { id: 'R-slug-random-tvbox', input: { name: 'r', kind: 'tvbox_json' }, randomSlug: true },
  {
    id: 'R-slug-random-rules-toc',
    input: { name: 'r', kind: 'rules', ruleType: 'toc' },
    randomSlug: true,
  },
  { id: 'R-order-name-slug-kind', input: { name: '', slug: 'BAD', kind: 'substore' } },
  { id: 'R-unknown-kind-no-slug', input: { name: 'x', kind: 'substore' } },
  {
    id: 'R-unknown-kind-continues',
    input: {
      name: 'x',
      slug: 's45-unknown',
      kind: 'substore',
      sourceUrl: 'ftp://src.example.test/a',
      accessToken: TOKEN_SHORT,
      content: 'x'.repeat(10),
    },
  },
  { id: 'R-kind-number', input: { name: 'x', slug: 's45-kn', kind: 7 } },
  { id: 'R-kind-null', input: { name: 'x', slug: 's45-kn', kind: null } },
  { id: 'D-minimal', input: { name: 'only', slug: 's45-min' } },
  { id: 'D-interval-59', input: { ...RAW, interval: 59 } },
  { id: 'D-interval-60', input: { ...RAW, interval: 60 } },
  { id: 'D-interval-abc', input: { ...RAW, interval: 'abc' } },
  { id: 'D-interval-max-plus', input: { ...RAW, interval: 30 * 86400 + 1 } },
  { id: 'D-interval-round', input: { ...RAW, interval: 3600.6 } },
  { id: 'D-interval-string', input: { ...RAW, interval: ' 7200 ' } },
  { id: 'D-interval-null-existing', input: { interval: null }, existing: existingRaw() },
  { id: 'D-source-interval-0', input: { ...RAW, sourceInterval: 0 } },
  { id: 'D-source-interval-neg', input: { ...RAW, sourceInterval: -1 } },
  { id: 'D-source-interval-1', input: { ...RAW, sourceInterval: 1 } },
  { id: 'D-source-interval-max-plus', input: { ...RAW, sourceInterval: 30 * 86400 + 1 } },
  { id: 'D-source-interval-round', input: { ...RAW, sourceInterval: 4000.5 } },
  { id: 'D-auto-update-0', input: { ...RAW, sourceAutoUpdate: 0 } },
  { id: 'D-auto-update-str', input: { ...RAW, sourceAutoUpdate: 'false' } },
  {
    id: 'D-auto-update-existing-undef',
    input: {},
    existing: existingRaw({ sourceAutoUpdate: undefined }),
  },
  { id: 'D-auto-update-existing-false', input: {}, existing: existingRaw() },
  {
    id: 'D-auto-update-existing-override',
    input: { sourceAutoUpdate: true },
    existing: existingRaw(),
  },
  { id: 'D-enabled-0', input: { ...RAW, enabled: 0 } },
  { id: 'D-enabled-existing-undef', input: {}, existing: existingRaw({ enabled: undefined }) },
  {
    id: 'D-enabled-existing-true',
    input: { enabled: undefined },
    existing: existingRaw({ enabled: true }),
  },
  { id: 'D-desc-500', input: { ...RAW, description: 'd'.repeat(501) } },
  { id: 'D-desc-null-existing', input: { description: null }, existing: existingRaw() },
  { id: 'D-desc-empty-existing', input: { description: '' }, existing: existingRaw() },
  { id: 'D-desc-number', input: { ...RAW, description: 42 } },
  { id: 'D-content-number', input: { ...RAW, content: 42 } },
  { id: 'D-content-null-existing', input: { content: null }, existing: existingRaw() },
  { id: 'D-content-empty-existing', input: { content: '' }, existing: existingRaw() },
  { id: 'D-behavior-raw-invalid', input: { ...RAW, behavior: 'xx', format: 'json' } },
  { id: 'D-behavior-raw-valid', input: { ...RAW, behavior: 'ipcidr', format: 'yaml' } },
];

export const EXISTING_CASES = [
  { id: 'E-raw-kind-tvbox', input: { kind: 'tvbox_json', content: '{' }, existing: existingRaw() },
  { id: 'E-raw-all-null', input: { name: null, content: null }, existing: existingRaw() },
  { id: 'E-raw-name-empty', input: { name: '' }, existing: existingRaw() },
  { id: 'E-raw-slug-kept', input: { name: 'renamed' }, existing: existingRaw() },
  { id: 'E-raw-slug-explicit', input: { slug: 's45-new-slug' }, existing: existingRaw() },
  { id: 'E-raw-slug-empty', input: { slug: '' }, existing: existingRaw() },
  { id: 'E-no-slug-anywhere', input: { name: 'x' }, existing: existingRaw({ slug: '' }) },
  {
    id: 'E-rules-replace-ruletype-proxy',
    input: { ruleType: 'proxy', kind: 'raw', content: '' },
    existing: existingRaw({ kind: 'rules', ruleType: 'replace', content: '' }),
  },
  {
    id: 'E-rules-toc-invalid-ruletype',
    input: { ruleType: 'bogus', content: '' },
    existing: existingRaw({ kind: 'rules', ruleType: 'toc', content: '' }),
  },
  {
    id: 'E-rules-existing-invalid-ruletype',
    input: { content: 'DOMAIN,a.example' },
    existing: existingRaw({
      kind: 'rules',
      ruleType: 'bogus',
      behavior: 'classical',
      format: 'text',
    }),
  },
  {
    id: 'E-mihomo-rules',
    input: { content: 'DOMAIN-SUFFIX,a.example' },
    existing: existingRaw({
      kind: 'mihomo_rules',
      ruleType: undefined,
      behavior: 'classical',
      format: 'text',
    }),
  },
  {
    id: 'E-mihomo-rules-new',
    input: { name: 'm', slug: 's45-mihomo', kind: 'mihomo_rules', content: 'DOMAIN,a.example' },
  },
  {
    id: 'E-tvbox-kind-raw',
    input: { kind: 'raw', content: 'not json' },
    existing: existingRaw({ kind: 'tvbox_json', content: '{"sites":[]}' }),
  },
  {
    id: 'E-unknown-existing-kind',
    input: {},
    existing: existingRaw({ kind: 'substore' }),
  },
];

export const TOKEN_CASES = [
  { id: 'U-new-token', input: { ...RAW, accessToken: TOKEN } },
  { id: 'U-new-token-spaced', input: { ...RAW, accessToken: ' abcdef ' } },
  { id: 'U-new-token-5', input: { ...RAW, accessToken: TOKEN_SHORT } },
  { id: 'U-new-token-6', input: { ...RAW, accessToken: 's45t6x' } },
  { id: 'U-new-token-emoji', input: { ...RAW, accessToken: '😀😀😀' } },
  { id: 'U-new-token-1', input: { ...RAW, accessToken: 'a' } },
  { id: 'U-new-token-number', input: { ...RAW, accessToken: 123456 } },
  { id: 'U-keep', input: {}, existing: existingRaw() },
  { id: 'U-clear-empty', input: { accessToken: '' }, existing: existingRaw() },
  { id: 'U-clear-spaces', input: { accessToken: '   ' }, existing: existingRaw() },
  { id: 'U-null-fallback', input: { accessToken: null }, existing: existingRaw() },
  { id: 'U-replace-5', input: { accessToken: TOKEN_SHORT }, existing: existingRaw() },
  {
    id: 'U-ai-model-short',
    input: { accessToken: 'abc' },
    existing: existingRaw({ kind: 'ai_model', ai: { hasKey: true } }),
  },
];

export const SOURCE_URL_CASES = [
  { id: 'S-valid', input: { ...RAW, sourceUrl: ` ${SRC} ` } },
  { id: 'S-2048', input: { ...RAW, sourceUrl: `https://src.example.test/${'a'.repeat(2023)}` } },
  { id: 'S-2049', input: { ...RAW, sourceUrl: `https://src.example.test/${'a'.repeat(2024)}` } },
  { id: 'S-2049-invalid', input: { ...RAW, sourceUrl: `ftp://${'a'.repeat(2043)}` } },
  { id: 'S-not-url', input: { ...RAW, sourceUrl: 'not a url' } },
  { id: 'S-ftp', input: { ...RAW, sourceUrl: 'ftp://src.example.test/a' } },
  { id: 'S-javascript', input: { ...RAW, sourceUrl: 'javascript:alert(1)' } },
  { id: 'S-file', input: { ...RAW, sourceUrl: 'file:///etc/passwd' } },
  { id: 'S-userinfo', input: { ...RAW, sourceUrl: `https://${USERINFO_MARK}@src.example.test/` } },
  { id: 'S-user-only', input: { ...RAW, sourceUrl: 'https://u45@src.example.test/' } },
  {
    id: 'S-ftp-userinfo',
    input: { ...RAW, sourceUrl: `ftp://${USERINFO_MARK}@src.example.test/` },
  },
  { id: 'S-tab-inside', input: { ...RAW, sourceUrl: 'https://src.exa\tmple.test/a' } },
  { id: 'S-private', input: { ...RAW, sourceUrl: 'http://127.0.0.1/a.txt' } },
  { id: 'S-metadata', input: { ...RAW, sourceUrl: 'http://169.254.169.254/latest' } },
  { id: 'S-existing-keep', input: {}, existing: existingRaw() },
  { id: 'S-existing-clear', input: { sourceUrl: '' }, existing: existingRaw() },
  {
    id: 'S-existing-invalid-kept',
    input: {},
    existing: existingRaw({ sourceUrl: 'ftp://src.example.test/x' }),
  },
  {
    id: 'S-ai-model-ftp',
    input: { sourceUrl: 'ftp://src.example.test/a' },
    existing: existingRaw({ kind: 'ai_model', ai: { hasKey: true } }),
  },
  {
    id: 'S-multi-errors',
    input: { ...RAW, accessToken: TOKEN_SHORT, sourceUrl: `ftp://${USERINFO_MARK}@h/` },
  },
];

// 控制字符边界码点：control-char-validation 的 BOUNDARY，加 trim 会去掉的空白类边界。
export const CONTROL_CODES = [
  0x00, 0x1f, 0x20, 0x7e, 0x7f, 0x80, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0xa0, 0x2028, 0x3000, 0xfeff,
];

function controlCase(code, position) {
  const ch = String.fromCodePoint(code);
  const hex = code.toString(16).padStart(4, '0');
  const name = { start: `${ch}ab`, middle: `a${ch}b`, end: `ab${ch}` }[position];
  return { id: `C-name-${hex}-${position}`, input: { ...RAW, name } };
}

function controlFieldCases() {
  const cases = [];
  for (const code of [0x00, 0x7f]) {
    const ch = String.fromCodePoint(code);
    const hex = code.toString(16).padStart(4, '0');
    cases.push({ id: `C-only-${hex}`, input: { ...RAW, name: ch } });
    cases.push({ id: `C-slug-${hex}`, input: { ...RAW, slug: `s45-${ch}x` } });
    cases.push({ id: `C-token-${hex}`, input: { ...RAW, accessToken: `s45tok${ch}xyz` } });
    cases.push({
      id: `C-source-${hex}`,
      input: { ...RAW, sourceUrl: `https://src.example.test/${ch}` },
    });
    cases.push({ id: `C-desc-${hex}`, input: { ...RAW, description: `d${ch}d` } });
  }
  cases.push({ id: 'C-only-tab', input: { ...RAW, name: '\t' } });
  return cases;
}

export function controlCases() {
  const cases = [];
  for (const code of CONTROL_CODES) {
    for (const position of ['start', 'middle', 'end']) cases.push(controlCase(code, position));
  }
  return [...cases, ...controlFieldCases()];
}

export const CASE_GROUPS_A = [
  () => COMMON_CASES,
  () => EXISTING_CASES,
  () => TOKEN_CASES,
  () => SOURCE_URL_CASES,
  controlCases,
];
