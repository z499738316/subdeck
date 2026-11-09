// 源库敏感值残留检查：从敏感列/结构化文本抽取 token，扫描输出库全部文本列。
// 只返回表名/列名/计数，不返回任何原始值。
import {
  PUBLIC_ENUM_COLUMNS,
  SAFE_URL_PATH_SEGMENTS,
  SENSITIVE_COLUMN_ACTIONS,
  TABLE_NAMES,
} from './constants.mjs';
import { isCanonicalContentType } from './content-type.mjs';
import { isPublicModelName } from './deterministic.mjs';
import { SAFE_ENUM_VALUES } from './json-sanitize.mjs';
import { isSensitiveKey } from './key-policy.mjs';
import { buildMultiMatcher } from './multi-match.mjs';
import { columnValues, isAllowedHost, isAllowedIp, tableColumns } from './scan.mjs';
import { isStrictSentinel } from './sentinel.mjs';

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
// 与 SECRET_PATTERNS 等价的廉价前置判断；不命中就不用逐个跑 6 个正则。
const SECRET_HINT_RE =
  /\bsk-|\b(?:ghp|gho|ghu|ghs|ghr)_|\bxox[baprs]-|\bBearer\s|\bsdk_[0-9a-f]{8}_|[0-9a-f]{8}-[0-9a-f]{4}-/i;
const CJK_HINT_RE = /[一-龥]/;
const COMMENT_HINT_RE = /#|<!--/;
const PAIR_HINT_RE = /[:=]/;
const OPML_TEXT_RE = /<(?:opml|outline)[\s>]/i;
const OPML_ATTR_RE = /\b[^\s=/>]+\s*=\s*("([^"]*)"|'([^']*)')/g;
const OPML_NODE_TEXT_RE = />([^<]+)</g;
// E 动作（密文）与 R 动作（重算哈希/签名）的列不参与等值比较：
// 两侧都是随机/重算结果，比较只会产生碰撞噪声；v1 解密检查仍独立执行。
const EQUALITY_EXCLUDED_COLUMN_RE = /(?:cipher|encrypted|(?:^|_)hash$|signature$|key_prefix$)/i;

export function isEqualityExcludedColumn(table, column) {
  const action = SENSITIVE_COLUMN_ACTIONS[table]?.[column];
  if (action === 'E' || action === 'R') return true;
  return EQUALITY_EXCLUDED_COLUMN_RE.test(column);
}

export function isPublicEnumColumn(table, column) {
  return PUBLIC_ENUM_COLUMNS.has(`${table}.${column}`);
}

export function shouldScanEqualityColumn(table, column) {
  return !isPublicEnumColumn(table, column) && !isEqualityExcludedColumn(table, column);
}

// 输出等值扫描只看“叶子值”：字符串/数字标量。JSON 键名与结构不算；
// OPML 只看属性值与文本节点；解析失败时退回整值扫描（fail-closed）。
function forEachJsonLeaf(value, callback, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) forEachJsonLeaf(item, callback, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) forEachJsonLeaf(item, callback, depth + 1);
    return;
  }
  if (typeof value === 'string' || typeof value === 'number') callback(String(value));
}

function forEachOpmlLeaf(text, callback) {
  for (const match of text.matchAll(OPML_ATTR_RE)) callback(match[2] ?? match[3] ?? '');
  for (const match of text.matchAll(OPML_NODE_TEXT_RE)) {
    const nodeText = match[1].trim();
    if (nodeText) callback(nodeText);
  }
}

export function forEachEqualityValue(table, column, value, callback) {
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
  // 非 JSON/OPML 的普通列与结构化列都退回整值（fail-closed）。
  callback(text);
}

function newTokenSet() {
  return { exact: new Set(), sub: new Set(), public: new Set() };
}

function usableToken(token, tokens) {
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

function addExact(tokens, value) {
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

function addSub(tokens, value, { allowShortAlpha = false } = {}) {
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
function addSensitiveWords(tokens, value) {
  const text = String(value ?? '');
  // 词级正则要求“1 个字母 + 共 ≥3 字符”；用等价的更宽松前置判断，避免漏掉 a12/x-y 这类词。
  if (text.length < 3 || !/[A-Za-z]/.test(text)) return;
  for (const word of text.match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) || []) {
    addSub(tokens, word, { allowShortAlpha: true });
  }
}

/** 注释体是独立的一类源值：整段 + 姓名样词进入 token 集。 */
function addCommentBodies(tokens, value) {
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

function addCjk(tokens, value) {
  const text = String(value);
  if (!CJK_HINT_RE.test(text)) return;
  for (const match of text.match(CJK_RE) || []) {
    if (tokens.public.has(match)) continue;
    tokens.sub.add(match);
  }
}

function addPattern(tokens, value, pattern) {
  for (const match of String(value).match(pattern) || []) addSub(tokens, match);
}

function addNetwork(tokens, value) {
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

function addPathComponents(tokens, pathname) {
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

function addUrlComponents(tokens, rawUrl) {
  let url;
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

function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// 只有以 { / [ 开头（允许前置空白）才可能解析成对象/数组；其余值跳过 JSON.parse。
function looksLikeJsonText(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    return code === 123 || code === 91;
  }
  return false;
}

function walkJson(tokens, value, sensitive, depth, nameContext = false) {
  if (depth > 8 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) walkJson(tokens, item, sensitive, depth + 1, nameContext);
    return;
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const sensitiveKey = sensitive || isSensitiveKey(key) || SENSITIVE_KEY_RE.test(key);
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

function addPairValues(tokens, value) {
  const text = String(value);
  if (!PAIR_HINT_RE.test(text)) return;
  PAIR_RE.lastIndex = 0;
  let match = PAIR_RE.exec(text);
  while (match) {
    const key = match[3];
    const raw = match[5] ?? match[6] ?? match[7] ?? '';
    // R2：`[12`、`{"12":10` 这类结构化片段不是源敏感值，不能当 token。
    if (raw && !/^[[{]/.test(raw.trim()) && (isSensitiveKey(key) || SENSITIVE_KEY_RE.test(key))) {
      addSub(tokens, raw, { allowShortAlpha: NAME_CONTEXT_KEY_RE.test(key) });
      addExact(tokens, raw);
      addSensitiveWords(tokens, raw);
      if (HOST_KEY_RE.test(key) && !isAllowedHost(raw)) addSub(tokens, raw);
      if (PATH_KEY_RE.test(key) || URL_KEY_RE.test(key)) addUrlComponents(tokens, raw);
    }
    match = PAIR_RE.exec(text);
  }
}

function addDecodedProxy(tokens, raw) {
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

function addProxyComponents(tokens, value) {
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

function addUserAgent(tokens, value) {
  const text = String(value);
  if (!UA_VALUE_RE.test(text)) return;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    // R6：只跳过严格哨兵 UA，不再按 `SubDeckFixture/` 子串豁免。
    if (!trimmed || isStrictSentinel(trimmed) || !UA_VALUE_RE.test(trimmed)) continue;
    addSub(tokens, trimmed);
  }
}

function addExtracted(tokens, value, { nameContext = false } = {}) {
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

function collectPublicTokens(sourceDb) {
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

function sensitiveColumns() {
  const pairs = [];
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

function addSourceValue(tokens, value, { nameContext = false, skipExact = false } = {}) {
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
function addClientLabelTokens(tokens, value) {
  let parsed;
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

export function collectSensitiveSourceTokens(sourceDb) {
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
      addClientLabelTokens(tokens, row.value);
      continue;
    }
    addSourceValue(tokens, row.value);
  }
  return { exact: tokens.exact, sub: tokens.sub };
}

function buildMatchers(tokens) {
  const entries = [];
  for (const token of tokens.sub) {
    if (token.length < 3) continue;
    entries.push({ text: token, boundary: /^[A-Za-z]+$/.test(token) });
  }
  return { exact: tokens.exact, matcher: buildMultiMatcher(entries) };
}

/** 源敏感值建索引：exact 整值 Set + sub 多模式自动机。 */
export function buildSensitiveMatchers(sourceDb) {
  const tokens = collectSensitiveSourceTokens(sourceDb);
  const matchers = buildMatchers(tokens);
  matchers.token_counts = { exact: tokens.exact.size, sub: tokens.sub.size };
  return matchers;
}

/** 在任意输出文本里查找源敏感值（子串/词边界均按源 token 命中）。 */
export function forEachSensitiveHit(value, matchers, onHit) {
  const text = String(value ?? '');
  const trimmed = text.trim();
  if (matchers.exact.has(trimmed)) onHit(trimmed);
  matchers.matcher.match(text, onHit);
}

function matchTokens(value, matchers) {
  const hits = new Set();
  forEachSensitiveHit(value, matchers, (hit) => hits.add(hit));
  return hits;
}

function scanOutputColumns(outputDb, matchers) {
  const locations = new Map();
  for (const table of TABLE_NAMES) {
    for (const column of tableColumns(outputDb, table)) {
      if (!shouldScanEqualityColumn(table, column)) continue;
      const key = `${table}.${column}`;
      for (const raw of columnValues(outputDb, table, column)) {
        forEachEqualityValue(table, column, raw, (leaf) => {
          const hits = matchTokens(leaf, matchers);
          if (!hits.size) return;
          if (!locations.has(key)) locations.set(key, new Set());
          const set = locations.get(key);
          for (const hit of hits) set.add(hit);
        });
      }
    }
  }
  return locations;
}

export function countSensitiveEquality(sourceDb, outputDb) {
  const tokens = collectSensitiveSourceTokens(sourceDb);
  const matchers = buildMatchers(tokens);
  const locations = scanOutputColumns(outputDb, matchers);
  let hits = 0;
  const columns = [];
  for (const [key, set] of locations) {
    hits += set.size;
    const [table, column] = key.split('.');
    columns.push({ table, column, count: set.size });
  }
  return { hits, columns };
}
