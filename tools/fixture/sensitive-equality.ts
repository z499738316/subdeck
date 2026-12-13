// 源库敏感值残留检查：从敏感列/结构化文本抽取 token，扫描输出库全部文本列。
// 只返回表名/列名/计数，不返回任何原始值。
import type { Database } from 'node:sqlite';
import {
  PUBLIC_ENUM_COLUMNS,
  SAFE_URL_PATH_SEGMENTS,
  SENSITIVE_COLUMN_ACTIONS,
  TABLE_NAMES,
  UA_SIGNATURES,
} from './constants.ts';
import { PUBLIC_MIME_TYPES, SAFE_MIME_CHARSETS, isCanonicalContentType } from './content-type.ts';
import { PUBLIC_MODEL_NAMES, PUBLIC_QUERY_KEYS, isPublicModelName } from './deterministic.ts';
import { createPublicSpanScanner } from './equality-spans.ts';
import {
  HEADER_TEXT_LINE_RE,
  forEachHeaderLeaf,
  forEachJsonLeaf,
  forEachOpmlLeaf,
  forEachUrlLeaf,
  isHeaderStructureKey,
} from './equality-values.ts';
import { SAFE_ENUM_VALUES } from './json-sanitize.ts';
import { isSensitiveKey } from './key-policy.ts';
import { buildMultiMatcher } from './multi-match.ts';
import { columnValues, isAllowedHost, isAllowedIp, tableColumns } from './scan.ts';
import { isStrictSentinel } from './sentinel.ts';
type TokenSet = { exact: Set<string>; sub: Set<string>; public: Set<string> };
type Options = { allowShortAlpha?: boolean; nameContext?: boolean; skipExact?: boolean };
type Cb = (value: string) => void; // 叶子值回调
const HOST_KEY_RE = /^(host|hostname|server|sni|servername|server-name|add|address)$/i;
const PATH_KEY_RE = /(path|ws-path|ws_path|grpc-service-name|service-name|servicename)/i;
const URL_KEY_RE =
  /(url|uri|endpoint|webhook|website|homepage|api|ext|jar|logo|epg|playurl|spider)/i;
// T3/R2：model/upstream/provider 上下文中的自定义模型名、供应商名也按源敏感值处理；
// 通用枚举与数字由 usableToken/GENERIC_WORDS 过滤，避免误报。
export const SENSITIVE_KEY_RE =
  /(password|passwd|secret|token|apikey|api_key|authorization|cookie|credential|private.?key|uuid|psk|obfs|short.?id|host|hostname|server|sni|servername|address|path|ws-path|ws_path|name|title|ps|tag|remark|desc|description|url|uri|endpoint|webhook|website|homepage|user.?agent|model|provider|vendor|supplier|query|email|phone)/i;
const PUBLIC_VALUES = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'none',
  'auto',
  'direct',
  'proxy',
  'reject',
  'select',
  'url-test',
  'load-balance',
  'fallback',
  'match',
  'global',
  'rule',
  'pass',
  'compatible',
  'set',
  'updated',
  'cleared',
  'ok',
  'error',
  'success',
  'failed',
  'pending',
  'enabled',
  'disabled',
  'active',
  'inactive',
  'admin',
  'get',
  'post',
  'put',
  'delete',
  'patch',
  'head',
  'options',
  'source',
  'builtin',
  'subscription',
  'profile',
  'substore',
  'webhook',
  'feishu',
  'ntfy',
  'bark',
  'gotify',
  'pushplus',
]);
const SAFE_PATH_SEGMENTS = new Set(SAFE_URL_PATH_SEGMENTS);
const UA_VALUE_RE =
  /(Mozilla\/|curl\/|Wget\/|python-requests|okhttp\/|Go-http-client|Clash|sing-box|Surge|Quantumult|Shadowrocket|v2rayN|Stash|Hiddify|Mihomo)/;
const URL_RE = /https?:\/\/[^\s"'<>`]+/gi;
const DOMAIN_RE = /\b(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6_RE =
  /\[[0-9A-Fa-f:.]+\](?::\d+)?|(?:[0-9A-Fa-f]{1,4}:){2,}[0-9A-Fa-f]{0,4}(?::\d{1,5})?/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /\b1[3-9]\d{9}\b/g;
const CJK_RE = /[一-龥]{2,}/g;
const HEX_RE = /\b[A-Fa-f0-9]{16,}\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const COMMENT_LINE_RE = /^[ \t]*#+[ \t]*(.*)$/gm;
const OPML_COMMENT_RE = /<!--([\s\S]*?)-->/g;
const NAME_CONTEXT_KEY_RE =
  /^(name|title|description|desc|remark|label|group|tag|username|source.?name|display.?name|channel.?name|object.?name|target.?name|resource.?name|slug)$/i;
const COMMENT_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'node',
  'server',
  'host',
  'port',
  'true',
  'false',
  'null',
  'none',
  'auto',
  'mode',
  'rule',
  'proxy',
  'direct',
  'reject',
  'http',
  'https',
  'example',
  'test',
  'fixture',
  'user',
  'password',
  'token',
  'secret',
  'update',
  'check',
  'config',
  'url',
  'api',
]);
// R9：公开结构名/公开词表。只按“精确 token”排除（不做子串），私有 token
// （Alice/AlicePrivate/长 hex/私有域名）仍进入 token 集合。
const PUBLIC_STRUCTURE_WORDS = new Set(
  [
    // URL scheme / 公开 MIME 组件 / 安全 charset
    'http',
    'https',
    'application',
    'plain',
    'html',
    'xml',
    'yaml',
    'json',
    'octet',
    'stream',
    'charset',
    'utf',
    'utf8',
    'utf-16',
    'utf-16le',
    'utf-16be',
    'us-ascii',
    'ascii',
    'iso-8859-1',
    'latin1',
    'gb2312',
    'gbk',
    'big5',
    // 公开模型名常见词
    'gpt',
    'claude',
    'qwen',
    'llama',
    'deepseek',
    'moonshot',
    'sonnet',
    'opus',
    'haiku',
    'flash',
    'mini',
    'instruct',
    // 公开 UA 词
    'clash',
    'mihomo',
    'v2rayn',
    'shadowrocket',
    'surge',
    'quantumult',
    'subdeck',
    'stash',
    'hiddify',
    'mozilla',
    'curl',
    'wget',
    'python',
    'requests',
    'okhttp',
    'client',
    'sing',
    'box',
    // 常见 HTTP 头词（头名是结构，不是值）
    'user',
    'agent',
    'content',
    'type',
    'accept',
    'encoding',
    'language',
    'authorization',
    'cookie',
    'referer',
    'referrer',
    'origin',
    'connection',
    'cache',
    'control',
    'pragma',
    'dnt',
    'te',
    'trailer',
    'transfer',
    'upgrade',
    'via',
    'warning',
    'forwarded',
    'sec',
    'ch',
    'ua',
    // 常见 JSON 结构键/公开协议词
    'method',
    'version',
    'uri',
    'body',
    'request',
    'response',
    'code',
    'message',
    'level',
    'event',
    'events',
    'timestamp',
    'time',
    'date',
    'created',
    'updated',
    'count',
    'size',
    'duration',
    'bytes',
    'format',
    'mode',
    'protocol',
    'network',
    'security',
    'flow',
    'encryption',
    'sni',
    'servicename',
    'alpn',
    'fp',
    'insecure',
    'allowinsecure',
    'tfo',
    'udp',
    'mptcp',
    'obfs',
    'plugin',
  ].map((word) => word.toLowerCase()),
);

// R2：通用词/枚举不参与等值比较；R1 的英文/拼音私名、多词密码仍按词级收录。
const EXTRA_GENERIC_WORDS = new Set(
  [
    'fixture',
    'comment',
    'unknown',
    'field',
    'value',
    'data',
    'text',
    'string',
    'number',
    'integer',
    'boolean',
    'array',
    'object',
    'item',
    'items',
    'key',
    'keys',
    'name',
    'names',
    'title',
    'description',
    'desc',
    'label',
    'group',
    'tag',
    'remark',
    'model',
    'models',
    'modelid',
    'modelids',
    'modelweight',
    'modelweights',
    'query',
    'param',
    'params',
    'header',
    'headers',
    'body',
    'request',
    'response',
    'status',
    'code',
    'message',
    'error',
    'warning',
    'info',
    'debug',
    'default',
    'source',
    'target',
    'email',
    'phone',
    'address',
    'username',
    'user',
    'password',
    'passwd',
    'token',
    'secret',
    'session',
    'auth',
    'path',
    'host',
    'port',
    'server',
    'node',
    'url',
    'uri',
    'api',
    'config',
    'comment',
    'test',
    'example',
    // 公共 URL 路径段（脱敏后允许保留）与常见状态词，避免把公开 API 路径误报为残留。
    ...SAFE_URL_PATH_SEGMENTS,
    // 节假日抓取允许保留的公开上游 host：保留列本身就是这些固定值，
    // 不作为源敏感 token 参与等值比较（私有 host 仍由 sanitizeHost 映射）。
    'cdn.jsdelivr.net',
    'fastly.jsdelivr.net',
    'raw.githubusercontent.com',
    'timor.tech',
    'slug',
    'fail',
    'failed',
    'success',
    'succeeded',
    ...PUBLIC_STRUCTURE_WORDS,
    ...PUBLIC_MODEL_NAMES,
    ...PUBLIC_MIME_TYPES,
    ...SAFE_MIME_CHARSETS,
    ...PUBLIC_QUERY_KEYS,
    ...UA_SIGNATURES.map((item) => item.replace(/\/$/, '')),
  ].map((word) => word.toLowerCase()),
);
const GENERIC_WORDS = new Set([
  ...PUBLIC_VALUES,
  ...SAFE_ENUM_VALUES,
  ...COMMENT_STOPWORDS,
  ...EXTRA_GENERIC_WORDS,
]);
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsdk_[0-9a-f]{8}_[0-9a-f]{16,}/g,
  UUID_RE,
];
const PROXY_URI_RE = /\b(?:ss|ssr|vmess|vless|trojan|hysteria2|hysteria|tuic):\/\/[^\s"'<>`]+/gi;
const PAIR_RE =
  /(^|[\s,{[-])(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2\s*[:=]\s*("([^"]*)"|'([^']*)'|([^\s,}\]]+))/g;
// R9：URL 内部的结构名（scheme/host/query 键）不作为源敏感词抽取；
// URL 的 host/path/query 值由 addUrlComponents 单独收录。
const URL_SPAN_RE = /(?:https?|[A-Za-z][A-Za-z0-9+.-]*):\/\/[^\s"'<>`]+/gi;
// 与 SECRET_PATTERNS 等价的廉价前置判断；不命中就不用逐个跑 6 个正则。
const SECRET_HINT_RE =
  /\bsk-|\b(?:ghp|gho|ghu|ghs|ghr)_|\bxox[baprs]-|\bBearer\s|\bsdk_[0-9a-f]{8}_|[0-9a-f]{8}-[0-9a-f]{4}-/i;
const CJK_HINT_RE = /[一-龥]/;
const COMMENT_HINT_RE = /#|<!--/;
const PAIR_HINT_RE = /[:=]/;
const OPML_TEXT_RE = /<(?:opml|outline)[\s>]/i;
// E 动作（密文）与 R 动作（重算哈希/签名）的列不参与等值比较：
// 两侧都是随机/重算结果，比较只会产生碰撞噪声；v1 解密检查仍独立执行。
const EQUALITY_EXCLUDED_COLUMN_RE = /(?:cipher|encrypted|(?:^|_)hash$|signature$|key_prefix$)/i;

export function isEqualityExcludedColumn(table: string, column: string) {
  const action = SENSITIVE_COLUMN_ACTIONS[table]?.[column];
  if (action === 'E' || action === 'R') return true;
  return EQUALITY_EXCLUDED_COLUMN_RE.test(column);
}

export function isPublicEnumColumn(table: string, column: string) {
  return PUBLIC_ENUM_COLUMNS.has(`${table}.${column}`);
}

export function shouldScanEqualityColumn(table: string, column: string) {
  return !isPublicEnumColumn(table, column) && !isEqualityExcludedColumn(table, column);
}

export function forEachEqualityValue(table: string, column: string, value: unknown, callback: Cb) {
  if (!shouldScanEqualityColumn(table, column)) return;
  const text = String(value ?? '');
  if (!text) return;
  const jsonLike = looksLikeJsonText(text);
  const opmlLike = OPML_TEXT_RE.test(text);
  if (jsonLike) {
    const parsed = tryJson(text);
    if (parsed !== null && typeof parsed === 'object') {
      forEachJsonLeaf(parsed, callback);
      return;
    }
    callback(text);
    return;
  }
  if (opmlLike) {
    forEachOpmlLeaf(text, callback);
    return;
  }
  if (forEachUrlLeaf(text, callback)) return;
  if (forEachHeaderLeaf(text, callback)) return;
  // 非 JSON/OPML/URL/header 的普通列与结构化列都退回整值（fail-closed）。
  callback(text);
}

function newTokenSet(): TokenSet {
  return { exact: new Set(), sub: new Set(), public: new Set() };
}

function usableToken(token: unknown, tokens: TokenSet): string {
  const text = String(token ?? '').trim();
  if (text.length < 3) return '';
  // R6：只豁免严格哨兵形状，含 fixture 子串的普通值仍参与检查。
  if (isStrictSentinel(text)) return '';
  // R2：JSON 结构片段/数字/布尔/短通用枚举不参与等值比较。
  if (/^[[{(<"'`]/.test(text)) return '';
  if (tokens.public.has(text)) return '';
  const lower = text.toLowerCase();
  if (GENERIC_WORDS.has(lower)) return '';
  if (isPublicModelName(text)) return '';
  if (isAllowedHost(text) || isAllowedIp(text)) return '';
  if (/^[^\p{L}\p{N}]+$/u.test(text)) return '';
  if (/^\d+(\.\d+)?$/.test(text)) return '';
  if (/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(text)) return '';
  if (/^(true|false|null|undefined|none)$/i.test(text)) return '';
  if ((text.match(/[[\]{}",:]/g) || []).length >= 2) return '';
  return text;
}

function addExact(tokens: TokenSet, value: unknown): void {
  const raw = String(value ?? '').trim();
  // 结构化 JSON 的脱敏结果会保留结构，不按整串比较；敏感叶子单独抽取。
  if (/^[{[]/.test(raw) && tryJson(raw) !== null) return;
  const text = usableToken(raw, tokens);
  if (!text) return;
  if (/^https?:\/\//i.test(text)) {
    try {
      if (isAllowedHost(new URL(text).hostname)) return;
    } catch {
      /* 非法 URL 仍按普通值比较 */
    }
  }
  tokens.exact.add(text);
}

function addSub(tokens: TokenSet, value: unknown, { allowShortAlpha = false }: Options = {}) {
  const text = usableToken(value, tokens);
  if (!text) return;
  // 纯字母短词默认只在 ≥6 时收录；私名/敏感上下文允许更短的词边界匹配。
  // 3 位全小写词的误报率偏高（可能与哨兵 hex 片段重合），仍要求 ≥4。
  // 非纯字母 token 同样要求 ≥4，避免 3 位随机片段在哈希/短 ID 中碰撞；
  // 整值 3 字符的残留仍由 addExact/usableToken 的 3 字符下限负责。
  if (!allowShortAlpha && /^[A-Za-z]+$/.test(text) && text.length < 6) return;
  if (allowShortAlpha && /^[a-z]+$/.test(text) && text.length < 4) return;
  if (!/^[A-Za-z]+$/.test(text) && text.length < 4) return;
  tokens.sub.add(text);
}

/** R1：多词密码/英文名/拼音名按词级收录，避免只比较首个 token。 */
function addSensitiveWords(tokens: TokenSet, value: unknown) {
  // 先去掉 URL 跨度：URL 的 schema/host/query 键是结构名，不应作为源敏感词；
  // URL 的值由 addUrlComponents 单独抽取。
  const text = String(value ?? '').replace(URL_SPAN_RE, ' ');
  // 词级正则要求“1 个字母 + 共 ≥3 字符”；用等价的更宽松前置判断，避免漏掉 a12/x-y 这类词。
  if (text.length < 3 || !/[A-Za-z]/.test(text)) return;
  for (const word of text.match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) || []) {
    addSub(tokens, word, { allowShortAlpha: true });
  }
}

/** 注释体是独立的一类源值：整段 + 姓名样词进入 token 集。 */
function addCommentBodies(tokens: TokenSet, value: unknown) {
  const text = String(value);
  if (!COMMENT_HINT_RE.test(text)) return;
  const bodies = [];
  for (const match of text.matchAll(COMMENT_LINE_RE)) bodies.push(match[1]);
  for (const match of text.matchAll(OPML_COMMENT_RE)) bodies.push(match[1]);
  for (const body of bodies) {
    const bodyText = body.trim();
    if (!bodyText || isStrictSentinel(bodyText)) continue;
    addSub(tokens, bodyText, { allowShortAlpha: true });
    addExact(tokens, bodyText);
    addCjk(tokens, bodyText);
    addNetwork(tokens, bodyText);
    for (const word of bodyText.match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) || []) {
      if (COMMENT_STOPWORDS.has(word.toLowerCase())) continue;
      const mixedCase = /[A-Z]/.test(word) && !/^[A-Z]+$/.test(word);
      if (!mixedCase && word.length < 6) continue;
      addSub(tokens, word, { allowShortAlpha: true });
    }
  }
}

function addCjk(tokens: TokenSet, value: unknown) {
  const text = String(value);
  if (!CJK_HINT_RE.test(text)) return;
  for (const match of text.match(CJK_RE) || []) {
    if (tokens.public.has(match)) continue;
    tokens.sub.add(match);
  }
}

function addPattern(tokens: TokenSet, value: unknown, pattern: RegExp) {
  for (const match of String(value).match(pattern) || []) addSub(tokens, match);
}
function addNetwork(tokens: TokenSet, value: unknown) {
  const text = String(value);
  if (text.includes('.')) {
    for (const match of text.match(DOMAIN_RE) || []) addSub(tokens, match);
    for (const match of text.match(IPV4_RE) || []) addSub(tokens, match);
  }
  if (text.includes(':')) {
    for (const match of text.match(IPV6_RE) || []) {
      const bare = match.startsWith('[') ? match.slice(1, match.indexOf(']')) : match;
      const colons = (bare.match(/:/g) || []).length;
      if (!bare.includes('::') && colons < 7) continue;
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(bare)) continue;
      if (isAllowedIp(bare)) continue;
      addSub(tokens, bare);
    }
  }
  if (text.includes('@')) {
    for (const match of text.match(EMAIL_RE) || []) addSub(tokens, match);
  }
  if (text.length >= 11 && text.includes('1')) {
    for (const match of text.match(PHONE_RE) || []) addSub(tokens, match);
  }
}

function addPathComponents(tokens: TokenSet, pathname: unknown) {
  for (const raw of String(pathname || '').split('/')) {
    if (!raw) continue;
    let segment = raw;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      /* 保留原值 */
    }
    if (SAFE_PATH_SEGMENTS.has(segment) || /^p[0-9a-f]{8}(\.[a-z0-9]+)?$/i.test(segment)) {
      continue;
    }
    if (segment.length >= 3) addSub(tokens, segment);
  }
}

function addUrlComponents(tokens: TokenSet, rawUrl: unknown) {
  let url: URL;
  try {
    url = new URL(String(rawUrl).replace(/[.,;:!?)\]}>]+$/, ''));
  } catch {
    addSub(tokens, rawUrl);
    return;
  }
  if (!isAllowedHost(url.hostname)) addSub(tokens, url.hostname);
  if (url.username) addSub(tokens, decodeURIComponent(url.username));
  if (url.password) addSub(tokens, decodeURIComponent(url.password));
  addPathComponents(tokens, url.pathname);
  for (const [, value] of url.searchParams) {
    if (value && !/^q[0-9a-f]{8}$/i.test(value) && value.length >= 3) addSub(tokens, value);
  }
  if (url.hash.length > 1) addSub(tokens, decodeURIComponent(url.hash.slice(1)));
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// 只有以 { / [ 开头（允许前置空白）才可能解析成对象/数组；其余值跳过 JSON.parse。
function looksLikeJsonText(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    return code === 123 || code === 91;
  }
  return false;
}

function addSensitiveValueTokens(tokens: TokenSet, value: unknown) {
  addSub(tokens, value);
  addExact(tokens, value);
  addExtracted(tokens, value);
  addSensitiveWords(tokens, value);
}

// R9：header/headers 的结构名（头名）不是源敏感值，只收头值。
// JSON 形态逐值下钻；文本形态按 `Name: value` 只收冒号后的值。
function addHeaderValueTokens(tokens: TokenSet, text: string) {
  const parsed = tryJson(text);
  if (parsed && typeof parsed === 'object') {
    const stack = [parsed];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) {
        for (const item of node) stack.push(item);
        continue;
      }
      if (node && typeof node === 'object') {
        for (const item of Object.values(node)) stack.push(item);
        continue;
      }
      if (typeof node === 'string' && node) addSensitiveValueTokens(tokens, node);
    }
    return true;
  }
  const lines = String(text)
    .split(/\r?\n/)
    .filter((line) => line.trim());
  let matched = 0;
  for (const line of lines) {
    const match = line.match(HEADER_TEXT_LINE_RE);
    if (!match) continue;
    matched += 1;
    if (match[2]) addSensitiveValueTokens(tokens, match[2]);
  }
  return matched > 0;
}

function walkJson(
  tokens: TokenSet,
  value: unknown,
  sensitive: boolean,
  depth: number,
  nameContext = false,
) {
  if (depth > 8 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) walkJson(tokens, item, sensitive, depth + 1, nameContext);
    return;
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const sensitiveKey = sensitive || isSensitiveKey(key) || SENSITIVE_KEY_RE.test(key);
      if (
        typeof item === 'string' &&
        isHeaderStructureKey(key) &&
        addHeaderValueTokens(tokens, item)
      ) {
        continue;
      }
      walkJson(tokens, item, sensitiveKey, depth + 1, NAME_CONTEXT_KEY_RE.test(key));
    }
    return;
  }
  if (typeof value !== 'string') return;
  addCommentBodies(tokens, value);
  if (sensitive) {
    addSub(tokens, value, { allowShortAlpha: nameContext });
    addExact(tokens, value);
    addExtracted(tokens, value, { nameContext });
    addSensitiveWords(tokens, value);
  } else {
    // 未声明键也可能夹带中文名/域名/token，只抽明显敏感的片段。
    addCjk(tokens, value);
    addNetwork(tokens, value);
    for (const pattern of SECRET_PATTERNS) addPattern(tokens, value, pattern);
  }
}

function addPairValues(tokens: TokenSet, value: unknown) {
  const text = String(value);
  if (!PAIR_HINT_RE.test(text)) return;
  PAIR_RE.lastIndex = 0;
  let match = PAIR_RE.exec(text);
  while (match) {
    const key = match[3];
    const raw = match[5] ?? match[6] ?? match[7] ?? '';
    // R9：`https://...` 不是 `key: value`。URL scheme 被 PAIR_RE 当成键
    // （`https` 会误命中 SENSITIVE_KEY_RE 的 `ps`），其值只是 URL 剩余片段，
    // 会把 scheme/query 键带回 token 集；URL 组件由 addUrlComponents 单独抽取。
    const keyStart = match.index + match[0].indexOf(key);
    const isUrlScheme = text.slice(keyStart + key.length, keyStart + key.length + 3) === '://';
    if (isUrlScheme) {
      match = PAIR_RE.exec(text);
      continue;
    }
    // R2：`[12`、`{"12":10` 这类结构化片段不是源敏感值，不能当 token。
    if (raw && !/^[[{]/.test(raw.trim()) && (isSensitiveKey(key) || SENSITIVE_KEY_RE.test(key))) {
      addSub(tokens, raw, { allowShortAlpha: NAME_CONTEXT_KEY_RE.test(key) });
      addExact(tokens, raw);
      addSensitiveWords(tokens, raw);
      if (HOST_KEY_RE.test(key) && !isAllowedHost(raw)) addSub(tokens, raw);
      if (PATH_KEY_RE.test(key) || URL_KEY_RE.test(key) || /https?:\/\//i.test(raw)) {
        addUrlComponents(tokens, raw);
      }
    }
    match = PAIR_RE.exec(text);
  }
}

function addDecodedProxy(tokens: TokenSet, raw: string) {
  const decoded = tryJson(raw);
  if (decoded && typeof decoded === 'object') {
    walkJson(tokens, decoded, true, 0);
    return;
  }
  const normalized = String(raw).replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return;
  try {
    const text = Buffer.from(
      normalized + '='.repeat((4 - (normalized.length % 4)) % 4),
      'base64',
    ).toString('utf8');
    if (!text || text.includes('�')) return;
    addSub(tokens, text);
    addPairValues(tokens, text);
  } catch {
    /* 忽略不可解码负载 */
  }
}

function addProxyComponents(tokens: TokenSet, value: unknown) {
  for (const match of String(value).match(PROXY_URI_RE) || []) {
    const raw = match.replace(/[.,;:!?)\]}>]+$/, '');
    const scheme = raw.slice(0, raw.indexOf(':')).toLowerCase();
    const payload = raw.slice(raw.indexOf('://') + 3);
    if (scheme === 'vmess' || scheme === 'ssr') addDecodedProxy(tokens, payload.split('#')[0]);
    if (raw.includes('@')) {
      const body = payload.split('#')[0].split('?')[0];
      const at = body.lastIndexOf('@');
      const userinfo = body.slice(0, at);
      try {
        for (const part of decodeURIComponent(userinfo).split(':')) addSub(tokens, part);
      } catch {
        addSub(tokens, userinfo);
      }
    }
    if (!raw.startsWith('ss://')) addUrlComponents(tokens, raw);
    if (raw.includes('#')) addSub(tokens, decodeURIComponent(raw.slice(raw.indexOf('#') + 1)));
  }
}

function addUserAgent(tokens: TokenSet, value: unknown) {
  const text = String(value);
  if (!UA_VALUE_RE.test(text)) return;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    // R6：只跳过严格哨兵 UA，不再按 `SubDeckFixture/` 子串豁免。
    if (!trimmed || isStrictSentinel(trimmed) || !UA_VALUE_RE.test(trimmed)) continue;
    addSub(tokens, trimmed);
  }
}

function addExtracted(tokens: TokenSet, value: unknown, { nameContext = false }: Options = {}) {
  const text = String(value);
  addUserAgent(tokens, text);
  if (SECRET_HINT_RE.test(text)) {
    for (const pattern of SECRET_PATTERNS) addPattern(tokens, text, pattern);
  }
  // URL_RE 是 /gi，前置门也必须大小写不敏感，否则 HTTP:// / hTtP:// 的
  // path/query/username/password/hash 不再进入等值 token 集合（相对旧实现收窄）。
  if (/https?:\/\//i.test(text)) {
    for (const match of text.match(URL_RE) || []) addUrlComponents(tokens, match);
  }
  if (text.includes('://')) addProxyComponents(tokens, text);
  addNetwork(tokens, text);
  if (text.length >= 16) addPattern(tokens, text, HEX_RE);
  addPairValues(tokens, text);
  addCommentBodies(tokens, text);
  if (nameContext) {
    addSub(tokens, text, { allowShortAlpha: true });
    addSensitiveWords(tokens, text);
  }
  if (looksLikeJsonText(text)) {
    const parsed = tryJson(text);
    if (parsed && typeof parsed === 'object') walkJson(tokens, parsed, false, 0);
  }
  addCjk(tokens, text);
}

function collectPublicTokens(sourceDb: Database): TokenSet {
  const tokens = newTokenSet();
  // 公开备案前缀等固定词不属于隐私。
  for (const word of ['京公网安备', '京ICP备']) tokens.public.add(word);
  for (const column of tableColumns(sourceDb, 'holiday_cache')) {
    for (const value of columnValues(sourceDb, 'holiday_cache', column)) {
      for (const match of String(value).match(CJK_RE) || []) tokens.public.add(match);
    }
  }
  try {
    for (const row of sourceDb
      .prepare("SELECT value FROM settings WHERE key = 'ai_holiday_overrides'")
      .iterate()) {
      for (const match of String(row.value ?? '').match(CJK_RE) || []) tokens.public.add(match);
    }
  } catch {
    /* settings 缺表时由 schema 预检负责 */
  }
  return tokens;
}

function sensitiveColumns(): Array<{ table: string; column: string }> {
  const pairs: Array<{ table: string; column: string }> = [];
  for (const [table, columns] of Object.entries(SENSITIVE_COLUMN_ACTIONS)) {
    if (table === 'settings') continue;
    for (const [column, action] of Object.entries(columns)) {
      if (action && action !== '保留') pairs.push({ table, column });
    }
  }
  return pairs;
}

const SETTINGS_SENSITIVE_KEYS = new Set(
  Object.keys(SENSITIVE_COLUMN_ACTIONS.settings || {}).filter((key) => key !== 'admin_username'),
);

// 节假日抓取允许保留的公开 host（与脱敏实现一致）。
const HOLIDAY_ALLOWED_HOSTS = new Set([
  'cdn.jsdelivr.net',
  'fastly.jsdelivr.net',
  'raw.githubusercontent.com',
  'timor.tech',
]);

function addSourceValue(
  tokens: TokenSet,
  value: string,
  { nameContext = false, skipExact = false }: Options = {},
) {
  // JSON 值只走 walkJson：键名/结构片段不是源敏感值；解析失败退回整值（fail-closed）。
  if (looksLikeJsonText(value)) {
    const parsed = tryJson(value);
    if (parsed !== null && typeof parsed === 'object') {
      walkJson(tokens, parsed, false, 0);
      return;
    }
  }
  // content_type 中已规范化的公开 MIME 会被脱敏器原样保留，整值和片段都不构成
  // 残留：公开 MIME 由固定白名单 + 安全 charset 组成，不含需比较的自由文本。
  // 非规范值（含被丢弃参数/长 token）仍走完整抽取，保持 R6-B 的检出能力。
  if (skipExact) return;
  addExact(tokens, value);
  addExtracted(tokens, value, { nameContext });
}

/** client_labels 的用户自由文本在 label 字段；逐条按 nameContext 收录。 */
function addClientLabelTokens(tokens: TokenSet, value: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = null;
  }
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (typeof item.label !== 'string' || !item.label) continue;
      addSourceValue(tokens, item.label, { nameContext: true });
    }
    return;
  }
  addSourceValue(tokens, value);
}

export function collectSensitiveSourceTokens(sourceDb: Database) {
  const tokens = collectPublicTokens(sourceDb);
  for (const { table, column } of sensitiveColumns()) {
    if (!shouldScanEqualityColumn(table, column)) continue;
    const nameContext = /name|title|desc|remark|tag|label|slug|username/i.test(column);
    for (const value of columnValues(sourceDb, table, column)) {
      if (
        table === 'holiday_fetch_state' &&
        column === 'last_error_host' &&
        HOLIDAY_ALLOWED_HOSTS.has(String(value).toLowerCase())
      ) {
        continue;
      }
      const skipExact =
        table === 'subscription_checks' &&
        column === 'content_type' &&
        isCanonicalContentType(value);
      addSourceValue(tokens, value, { nameContext, skipExact });
    }
  }
  for (const row of sourceDb.prepare('SELECT key, value FROM settings').all()) {
    const key = String(row.key);
    if (!SETTINGS_SENSITIVE_KEYS.has(key) || !shouldScanEqualityColumn('settings', key)) continue;
    if (key === 'client_labels') {
      addClientLabelTokens(tokens, row.value as string);
      continue;
    }
    addSourceValue(tokens, row.value as string);
  }
  return { exact: tokens.exact, sub: tokens.sub };
}
type Matchers = ReturnType<typeof buildMatchers> & { token_counts?: Record<string, number> };
function buildMatchers(tokens: Pick<TokenSet, 'exact' | 'sub'>) {
  const entries: Array<{ text: string; boundary: boolean }> = [];
  for (const token of tokens.sub) {
    if (token.length < 3) continue;
    entries.push({ text: token, boundary: /^[A-Za-z]+$/.test(token) });
  }
  return { exact: tokens.exact, matcher: buildMultiMatcher(entries) };
}

/** 源敏感值建索引：exact 整值 Set + sub 多模式自动机。 */
export function buildSensitiveMatchers(sourceDb: Database) {
  const tokens = collectSensitiveSourceTokens(sourceDb);
  const matchers: Matchers = buildMatchers(tokens);
  matchers.token_counts = { exact: tokens.exact.size, sub: tokens.sub.size };
  return matchers;
}

// R9：输出侧公开跨度。命中区间必须“完整落在”某个公开跨度内才跳过；
// 跨边界（如 `textAlice`/`Alicehttps`）仍按残留命中。
const PUBLIC_SPAN_WORDS = [
  ...new Set([
    ...GENERIC_WORDS,
    ...PUBLIC_STRUCTURE_WORDS,
    ...PUBLIC_MODEL_NAMES,
    ...PUBLIC_MIME_TYPES,
    ...SAFE_MIME_CHARSETS,
    ...PUBLIC_QUERY_KEYS,
    ...SAFE_ENUM_VALUES,
    ...PUBLIC_VALUES,
    ...SAFE_URL_PATH_SEGMENTS,
    ...UA_SIGNATURES,
    'http',
    'https',
  ]),
];
/** 在任意输出文本里查找源敏感值（子串/词边界均按源 token 命中）。 */
export const forEachSensitiveHit = createPublicSpanScanner(PUBLIC_SPAN_WORDS);

function matchTokens(value: string, matchers: Matchers): Set<string> {
  const hits = new Set<string>();
  forEachSensitiveHit(value, matchers, (hit) => hits.add(hit));
  return hits;
}

function scanOutputColumns(outputDb: Database, matchers: Matchers) {
  const locations = new Map<string, Set<string>>();
  for (const table of TABLE_NAMES) {
    for (const column of tableColumns(outputDb, table)) {
      if (!shouldScanEqualityColumn(table, column)) continue;
      const key = `${table}.${column}`;
      for (const raw of columnValues(outputDb, table, column)) {
        forEachEqualityValue(table, column, raw, (leaf) => {
          const hits = matchTokens(leaf, matchers);
          if (!hits.size) return;
          const set = locations.get(key) ?? new Set<string>();
          if (!locations.has(key)) locations.set(key, set);
          for (const hit of hits) set.add(hit);
        });
      }
    }
  }
  return locations;
}

export function countSensitiveEquality(sourceDb: Database, outputDb: Database) {
  const tokens = collectSensitiveSourceTokens(sourceDb);
  const matchers = buildMatchers(tokens);
  const locations = scanOutputColumns(outputDb, matchers);
  let hits = 0;
  const columns: Array<{ table: string; column: string; count: number }> = [];
  for (const [key, set] of locations) {
    hits += set.size;
    const [table, column] = key.split('.');
    columns.push({ table, column, count: set.size });
  }
  return { hits, columns };
}
