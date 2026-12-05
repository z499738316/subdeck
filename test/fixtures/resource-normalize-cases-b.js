/*
 * normalizeResourceInput 特征测试用例矩阵 B（S4-5）：各资源类型分支（代理规则、Legado 规则、
 * TVBox、书源、订阅清单、通用、AI 模型）、TVBox 多仓/相对地址、4 MB 上限。
 *
 * TVBox 多仓的私网子地址按现状锁定为「保存时原样保留」（net-guard 只在拉取侧生效）。
 */
import { existingRaw, SRC, TOKEN, USERINFO_MARK } from './resource-normalize-cases-a.js';

export const FAKE_AI_KEY = 'sk-s45-fake-0001';
export const MIB4 = 4 * 1024 * 1024;

const named = (kind, extra = {}) => ({ name: `s45 ${kind}`, slug: `s45-${kind}`, kind, ...extra });
const rules = (ruleType, extra = {}) => named('rules', { ruleType, ...extra });
const json = (value) => JSON.stringify(value);

const replaceRule = (extra = {}) => ({
  name: '去广告',
  pattern: '广告',
  replacement: '',
  ...extra,
});
const tocRule = (extra = {}) => ({ name: '章节', rule: '^第.+章', enable: true, ...extra });
const bookSource = (extra = {}) => ({
  bookSourceUrl: 'https://book.example.test',
  bookSourceName: '示例书源',
  ...extra,
});
const opmlDoc = (feeds, extra = {}) => json({ version: 1, title: 'S45 清单', feeds, ...extra });
const feed = (title, xmlUrl) => ({ title, xmlUrl });

const YAML_RULES = "payload:\n  - 'DOMAIN-SUFFIX,a.example'\n  - 'DOMAIN,b.example'\n";

export const PROXY_CASES = [
  {
    id: 'K1-proxy-valid',
    input: rules('proxy', { content: 'DOMAIN,a.example\nIP-CIDR,198.51.100.0/24\n' }),
  },
  { id: 'K1-proxy-default', input: named('rules', { content: 'DOMAIN,a.example' }) },
  { id: 'K1-proxy-empty', input: rules('proxy', { content: '' }) },
  { id: 'K1-proxy-bad-behavior', input: rules('proxy', { content: 'a.example', behavior: 'xx' }) },
  { id: 'K1-proxy-bad-format', input: rules('proxy', { content: 'a.example', format: 'json' }) },
  {
    id: 'K1-proxy-bad-both',
    input: rules('proxy', { behavior: 'xx', format: 'json', content: '' }),
  },
  {
    id: 'K1-proxy-domain-yaml',
    input: rules('proxy', {
      behavior: 'domain',
      format: 'yaml',
      content: '+.a.example\nb.example',
    }),
  },
  { id: 'K1-proxy-yaml-converted', input: rules('proxy', { content: YAML_RULES }) },
  { id: 'K1-proxy-yaml-empty', input: rules('proxy', { content: 'payload:\n' }) },
  {
    id: 'K1-proxy-yaml-rules-key',
    input: rules('proxy', { content: 'rules:\n  - DOMAIN,c.example\n' }),
  },
  {
    id: 'K1-proxy-ipcidr-domain',
    input: rules('proxy', { behavior: 'ipcidr', content: 'a.example\n' }),
  },
  { id: 'K1-proxy-classical-bad', input: rules('proxy', { content: 'NOT-A-RULE\nDOMAIN\n' }) },
  {
    id: 'K1-proxy-rule-type-alias',
    input: named('rules', { rule_type: 'toc', content: json([tocRule()]) }),
  },
  { id: 'K1-proxy-unknown-ruletype', input: rules('bogus', { content: 'DOMAIN,a.example' }) },
  { id: 'K1-proxy-null-ruletype', input: rules(null, { content: 'DOMAIN,a.example' }) },
  { id: 'K1-proxy-number-ruletype', input: rules(5, { content: 'DOMAIN,a.example' }) },
  {
    id: 'K1-proxy-existing-format',
    input: { content: 'DOMAIN,a.example' },
    existing: existingRaw({ kind: 'rules', ruleType: 'proxy', behavior: 'weird', format: 'odd' }),
  },
];

export const LEGADO_RULE_CASES = [
  {
    id: 'K2-replace-array',
    input: rules('replace', {
      content: json([replaceRule(), replaceRule({ name: 'b', pattern: 'x' })]),
    }),
  },
  { id: 'K2-replace-object', input: rules('replace', { content: json(replaceRule()) }) },
  { id: 'K2-replace-bad-json', input: rules('replace', { content: '[{' }) },
  { id: 'K2-replace-not-object', input: rules('replace', { content: '[1, 2]' }) },
  {
    id: 'K2-replace-missing',
    input: rules('replace', { content: json([{ name: 'x' }, replaceRule(), replaceRule()]) }),
  },
  { id: 'K2-replace-empty', input: rules('replace', { content: '   ' }) },
  {
    id: 'K2-replace-forced',
    input: rules('replace', {
      behavior: 'domain',
      format: 'yaml',
      interval: 600,
      content: json([replaceRule()]),
    }),
  },
  { id: 'K3-toc-valid', input: rules('toc', { content: json([tocRule()]) }) },
  { id: 'K3-toc-bad-json', input: rules('toc', { content: 'nope' }) },
  { id: 'K3-toc-missing', input: rules('toc', { content: json([{ name: '' }]) }) },
  { id: 'K3-toc-empty', input: rules('toc', { content: '' }) },
];

export const DOCUMENT_CASES = [
  {
    id: 'K5-book-array',
    input: named('booksource', { kind: 'legado_book_source', content: json([bookSource()]) }),
  },
  {
    id: 'K5-book-object',
    input: named('booksource', { kind: 'legado_book_source', content: json(bookSource()) }),
  },
  {
    id: 'K5-book-bad-json',
    input: named('booksource', { kind: 'legado_book_source', content: '[{' }),
  },
  {
    id: 'K5-book-missing',
    input: named('booksource', {
      kind: 'legado_book_source',
      content: json([{ bookSourceName: 'x' }, bookSource({ bookSourceName: '' })]),
    }),
  },
  { id: 'K5-book-empty', input: named('booksource', { kind: 'legado_book_source', content: '' }) },
  {
    id: 'K5-book-forced-unnamed',
    input: {
      slug: 's45-book',
      name: '',
      kind: 'legado_book_source',
      behavior: 'ipcidr',
      format: 'yaml',
      interval: 600,
      content: '{',
    },
  },
  {
    id: 'K6-opml-valid',
    input: named('opml', {
      kind: 'opml',
      content: opmlDoc([feed('A', 'https://a.example.test/feed')]),
    }),
  },
  { id: 'K6-opml-bad-json', input: named('opml', { kind: 'opml', content: '<opml>' }) },
  {
    id: 'K6-opml-bad-feeds',
    input: named('opml', { kind: 'opml', content: opmlDoc([{ title: '', xmlUrl: 'ftp://x' }]) }),
  },
  {
    id: 'K6-opml-fallback-title',
    input: named('opml', {
      kind: 'opml',
      content: json({ feeds: [feed('A', 'https://a.example.test/f')] }),
    }),
  },
  { id: 'K6-opml-empty-new', input: named('opml', { kind: 'opml', content: '' }) },
  {
    id: 'K6-opml-cleared',
    input: { content: '  ' },
    existing: existingRaw({
      kind: 'opml',
      content: opmlDoc([feed('A', 'https://a.example.test/f')]),
    }),
  },
  {
    id: 'K6-opml-forced',
    input: named('opml', { kind: 'opml', behavior: 'domain', interval: 600, content: opmlDoc([]) }),
  },
  { id: 'K7-raw-text', input: named('raw', { content: '任意文本\r\n第二行', behavior: 'domain' }) },
  { id: 'K7-raw-empty', input: named('raw', { content: '' }) },
  { id: 'K7-raw-invalid-common', input: named('raw', { accessToken: 'abc', sourceUrl: 'nope' }) },
];

const AI_INPUT = { baseUrl: 'https://api.example.test', model: 's45-model', apiKey: FAKE_AI_KEY };
const AI_EXISTING = {
  protocol: 'openai',
  baseUrl: 'https://old.example.test/v1',
  model: 's45-old',
  modelType: 'chat',
  auth: 'auto',
  hasKey: true,
};

export const AI_CASES = [
  { id: 'A-new-valid', input: named('ai', { kind: 'ai_model', ai: AI_INPUT }) },
  { id: 'A-new-no-key', input: named('ai', { kind: 'ai_model', ai: { ...AI_INPUT, apiKey: '' } }) },
  { id: 'A-new-no-ai', input: named('ai', { kind: 'ai_model' }) },
  {
    id: 'A-new-private-warn',
    input: named('ai', { kind: 'ai_model', ai: { ...AI_INPUT, baseUrl: 'http://192.0.2.5/v1' } }),
  },
  {
    id: 'A-new-reset-fields',
    input: named('ai', {
      kind: 'ai_model',
      ai: AI_INPUT,
      content: 'x'.repeat(100),
      sourceUrl: 'ftp://u:p@h/',
      accessToken: 'abc',
      behavior: 'domain',
      format: 'yaml',
      interval: 600,
      sourceAutoUpdate: true,
      sourceInterval: 900,
    }),
  },
  {
    id: 'A-order-name-slug-ai',
    input: { name: '', slug: 'BAD', kind: 'ai_model', ai: { model: '' } },
  },
  {
    id: 'A-existing-has-key',
    input: { ai: { model: 's45-renamed' } },
    existing: existingRaw({ kind: 'ai_model', ai: AI_EXISTING }),
  },
  {
    id: 'A-existing-no-key',
    input: { ai: { model: 's45-renamed' } },
    existing: existingRaw({ kind: 'ai_model', ai: { ...AI_EXISTING, hasKey: false } }),
  },
  { id: 'A-existing-no-ai', input: {}, existing: existingRaw({ kind: 'ai_model', ai: undefined }) },
  {
    id: 'A-existing-kind-raw',
    input: { kind: 'raw', content: 'x' },
    existing: existingRaw({ kind: 'ai_model', ai: AI_EXISTING }),
  },
];

export const TVBOX_CASES = [
  {
    id: 'T-strict-kept',
    input: named('tvbox', {
      kind: 'tvbox_json',
      content: '{"sites":[{"key":"a","name":"A","api":"csp_A"}],  "lives":[]}',
    }),
  },
  { id: 'T-empty', input: named('tvbox', { kind: 'tvbox_json', content: '  ' }) },
  { id: 'T-array', input: named('tvbox', { kind: 'tvbox_json', content: '[]' }) },
  { id: 'T-null', input: named('tvbox', { kind: 'tvbox_json', content: 'null' }) },
  { id: 'T-string', input: named('tvbox', { kind: 'tvbox_json', content: '"str"' }) },
  { id: 'T-urls-object', input: named('tvbox', { kind: 'tvbox_json', content: '{"urls":{}}' }) },
  {
    id: 'T-sites-object',
    input: named('tvbox', { kind: 'tvbox_json', content: '{"sites":{},"lives":1}' }),
  },
  {
    id: 'T-no-sites-lives',
    input: named('tvbox', { kind: 'tvbox_json', content: '{"spider":"x.jar"}' }),
  },
  {
    id: 'T-site-warnings',
    input: named('tvbox', {
      kind: 'tvbox_json',
      content: json({ sites: [{ key: 'a' }, { key: 'a', name: 'B', api: 'x' }, 1], spider: 1 }),
    }),
  },
  {
    id: 'T-loose-comment',
    input: named('tvbox', { kind: 'tvbox_json', content: '{\n// comment\n"sites":[]}' }),
  },
  {
    id: 'T-loose-control',
    input: named('tvbox', { kind: 'tvbox_json', content: '{"sites":[],"x":"a\tb"}' }),
  },
  { id: 'T-loose-not-object', input: named('tvbox', { kind: 'tvbox_json', content: '// c\n[1]' }) },
  { id: 'T-bad-json', input: named('tvbox', { kind: 'tvbox_json', content: '{' }) },
  {
    id: 'T-unnamed',
    input: { slug: 's45-tv', name: '', kind: 'tvbox_json', content: '{"sites":[{}]}' },
  },
  {
    id: 'T-relative',
    input: named('tvbox', {
      kind: 'tvbox_json',
      sourceUrl: SRC,
      content: json({
        spider: './s.jar',
        sites: [{ key: 'a', name: 'A', api: './a.py', ext: '../e.json' }],
        logo: 'img/l.png',
      }),
    }),
  },
  {
    id: 'T-relative-none',
    input: named('tvbox', {
      kind: 'tvbox_json',
      sourceUrl: SRC,
      content: json({ sites: [{ key: 'a', api: 'csp_A' }] }),
    }),
  },
  {
    id: 'T-relative-no-source',
    input: named('tvbox', { kind: 'tvbox_json', content: json({ spider: './s.jar', sites: [] }) }),
  },
  {
    id: 'T-relative-bad-source',
    input: named('tvbox', {
      kind: 'tvbox_json',
      sourceUrl: 'ftp://src.example.test/c.json',
      content: json({ spider: './s.jar', sites: [] }),
    }),
  },
  {
    id: 'T-relative-unparsable-source',
    input: named('tvbox', {
      kind: 'tvbox_json',
      sourceUrl: 'not a url',
      content: json({ spider: './s.jar', sites: [] }),
    }),
  },
];

const multi = (urls, extra = {}) =>
  named('tvbox', { kind: 'tvbox_json', content: json({ urls }), ...extra });

export const MULTI_CASES = [
  {
    id: 'N-private-kept',
    input: multi([
      { name: 'L', url: 'http://127.0.0.1/a.json' },
      'http://192.0.2.1/b.json',
      { title: 'M', url: 'http://169.254.169.254/c.json' },
    ]),
  },
  {
    id: 'N-filtered-mixed',
    input: multi([
      'javascript:alert(1)',
      'ftp://src.example.test/x.json',
      `http://${USERINFO_MARK}@src.example.test/y.json`,
      '',
      123,
      { name: 'no url' },
      'https://a.example.test/z.json#one',
      'https://a.example.test/z.json#two',
      'http://[bad',
      'https://b.example.test/ok.json',
    ]),
  },
  {
    id: 'N-all-filtered',
    input: multi(['ftp://a.example.test/x', `http://${USERINFO_MARK}@h/`, 'javascript:void 0']),
  },
  {
    id: 'N-relative',
    input: multi(['./d.json', { name: 'E', url: '../e.json' }], { sourceUrl: SRC }),
  },
  { id: 'N-relative-no-source', input: multi(['./d.json']) },
  {
    id: 'N-relative-bad-source',
    input: multi(['./d.json', 'https://ok.example.test/a.json'], {
      sourceUrl: 'ftp://src.example.test/c.json',
    }),
  },
  {
    id: 'N-loose-multi',
    input: named('tvbox', {
      kind: 'tvbox_json',
      content: '// idx\n{"urls":["https://a.example.test/1.json"]}',
    }),
  },
  {
    id: 'N-unnamed',
    input: { slug: 's45-tvm', name: '', kind: 'tvbox_json', content: json({ urls: ['ftp://x'] }) },
  },
  { id: 'N-empty-urls', input: multi([]) },
  {
    id: 'N-existing-token',
    input: { content: json({ urls: ['https://a.example.test/1.json'] }) },
    existing: existingRaw({ kind: 'tvbox_json', accessToken: TOKEN }),
  },
];

const bigYaml = () => {
  const line = "  - 'DOMAIN-SUFFIX,yy.example'\n";
  const count = Math.ceil((MIB4 + 1) / line.length);
  return `payload:\n${line.repeat(count)}`;
};

export const SIZE_CASES = [
  { id: 'L-raw-exact', input: named('raw', { content: 'a'.repeat(MIB4) }) },
  { id: 'L-raw-plus-1', input: named('raw', { content: 'a'.repeat(MIB4 + 1) }) },
  { id: 'L-raw-2byte', input: named('raw', { content: 'é'.repeat(MIB4 / 2 + 1) }) },
  { id: 'L-raw-2byte-chars-under', input: named('raw', { content: 'é'.repeat(MIB4 / 2) }) },
  { id: 'L-yaml-shrinks', input: rules('proxy', { content: bigYaml() }) },
  {
    id: 'L-ai-model-big',
    input: named('ai', { kind: 'ai_model', ai: AI_INPUT, content: 'a'.repeat(MIB4 + 10) }),
  },
];

export const CASE_GROUPS_B = [
  () => PROXY_CASES,
  () => LEGADO_RULE_CASES,
  () => DOCUMENT_CASES,
  () => AI_CASES,
  () => TVBOX_CASES,
  () => MULTI_CASES,
  () => SIZE_CASES,
];
