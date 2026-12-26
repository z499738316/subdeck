// 夹具输出敏感扫描：URL/IP（含 IPv6）/代理 URI/结构化键值/OPML/逐行 UA/密文。
// 扫描器只输出计数，不输出任何命中值。
import type { Database } from 'node:sqlite';
import {
  HASH_COLUMNS,
  SAFE_URL_PATH_SEGMENTS,
  STRUCTURED_COLUMNS,
  TABLE_NAMES,
  UA_SIGNATURES,
} from './constants.ts';
import { decryptWithKey, looksLikeV1Ciphertext } from './crypto.ts';
import { SAFE_ENUM_VALUES } from './json-sanitize.ts';
import { isSensitiveKey, normalizeKey } from './key-policy.ts';
import { isStrictSentinel } from './sentinel.ts';

// 重算哈希/摘要列的输出豁免：只允许 表.列 作用域（禁止加进跨表的 HASH_COLUMNS）。
// 每条来源：对应表的动作列均为 R（重算摘要），输出为哨兵派生摘要。
export const LONG_HEX_EXEMPT = new Set([
  'holiday_cache.etag',
  'mcp_tokens.token_prefix',
  'aggregate_access_keys.key_digest',
  'host_install_links.id_hash',
  'host_plugins.source_commit',
  'host_plugins.archive_sha256',
  'host_plugins.lockfile_sha256',
  'host_plugin_versions.source_commit',
  'host_plugin_versions.archive_sha256',
  'host_plugin_versions.lockfile_sha256',
  'subscription_node_stats.member_sequence',
  'ai_workbench_capabilities.schema_hash',
  'ai_workbench_proposals.capability_hash',
  'ai_workbench_proposals.target_fingerprint',
  'schema_migrations.checksum',
]);

/** 单次扫描的计数集合；hits 由 addScanHits 汇总。 */
export interface ScanCounts {
  [counter: string]: number;
  v1_total: number;
  scrypt: number;
  v1_undecryptable_with_fixture_key: number;
  v1_decrypted_non_sentinel: number;
  bearer: number;
  token: number;
  long_hex: number;
  url_outside_allowlist: number;
  ip_outside_allowlist: number;
  ipv6_outside_allowlist: number;
  real_user_agent: number;
  production_domain: number;
  email: number;
  phone: number;
  proxy_uri_unsanitized: number;
  structured_secret: number;
  structured_private_name: number;
  uuid: number;
  comment_body: number;
  hits: number;
}

/** 密文分类所需的最小计数形状（audit-checks 只用这两项）。 */
export interface CiphertextScan {
  v1_undecryptable_with_fixture_key: number;
  v1_decrypted_non_sentinel: number;
}

/** scanTextValues 的可选口径；默认值与 base 一致。 */
export interface ScanTextOptions {
  skipLongHex?: boolean;
  structured?: boolean;
  deniedDomains?: string[];
}
const V1_DECRYPT_CACHE_LIMIT = 50000;
// RFC 2606 保留的二级域名本身 + 其子域。
const ALLOWED_HOST = 'example.test';
const ALLOWED_SUFFIX = '.example.test';
const TEST_NET_V4 = [/^192\.0\.2\./, /^198\.51\.100\./, /^203\.0\.113\./, /^127\.0\.0\.1$/];
const SAFE_PATH_SEGMENTS = new Set(SAFE_URL_PATH_SEGMENTS);
const SAFE_NAME_VALUES = new Set([
  'AUTO',
  'COMPATIBLE',
  'DEBUG',
  'DEFAULT',
  'DIRECT',
  'ERROR',
  'FALLBACK',
  'GLOBAL',
  'INFO',
  'LOAD-BALANCE',
  'MATCH',
  'NONE',
  'PASS',
  'PROXY',
  'REJECT',
  'REJECT-DROP',
  'RULE',
  'SELECT',
  'URL-TEST',
  'WARNING',
]);
const PROXY_SAFE_VALUES = new Set([
  'false',
  'true',
  'tls',
  'none',
  'auto',
  'http',
  'ws',
  'grpc',
  'h2',
  'quic',
  'reality',
]);
const SAFE_SECRET_VALUES = new Set(['set', 'updated', 'cleared', 'true', 'false', 'null', 'none']);
const HOST_KEY_RE = /^(host|hostname|server|sni|servername|server-name|add|address)$/i;
const NAME_KEY_RE = /^(name|title|ps|tag|remark|remarks)$/i;
const PATH_KEY_RE = /(path|ws-path|ws_path|grpc-service-name|service-name|servicename)/i;
const PAIR_RE =
  /(^|[\s,{[-])(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2\s*:\s*("([^"]*)"|'([^']*)'|([^\s,}\]#]+))/g;
const PROXY_URI_RE = /\b(ss|ssr|vmess|vless|trojan|hysteria2|hysteria|tuic):\/\/[^\s"'<>`]+/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const OPML_COMMENT_RE = /<!--([\s\S]*?)(?:-->|$)/g;
// 与 constants 中的列表等价的单次判断；避免逐值跑 15 个 includes。
const UA_ANY_RE = new RegExp(UA_SIGNATURES.map((item) => escapeRegex(item)).join('|'));
const V1_RE = /\bv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const LONG_HEX_TOKEN_RE = /[A-Za-z0-9_.:-]+/g;
// 精确 sk- 夹具哨兵：只豁免完整固定形状；15 位 hex、追加字符、`sk-fixture-<16hex>`
// 宽形状与非夹具真实 sk- 值仍按原 16+ 阈值统计。
const EXACT_SK_SENTINEL_RE = /\bsk-fixture-token-[0-9a-f]{16}\b/g;

function escapeRegex(text: unknown): string {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const DENIED_DOMAIN_CACHE = new Map<string, RegExp>();
const DENIED_DOMAIN_CACHE_LIMIT = 16;

function normalizeDeniedDomains(input: unknown): string[] {
  const list = Array.isArray(input) ? input : String(input ?? '').split(',');
  return list
    .map((value) =>
      String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/^\.+/, ''),
    )
    .filter(Boolean);
}

// 生产域名 denylist：默认空；按 host 或子域后缀匹配，大小写不敏感。
// 公开仓库不内置任何真实域名，调用方通过选项/环境变量注入。
function deniedDomainMatcher(deniedDomains: unknown): RegExp | null {
  const domains = normalizeDeniedDomains(deniedDomains);
  if (!domains.length) return null;
  const cacheKey = domains.join('\0');
  const cached = DENIED_DOMAIN_CACHE.get(cacheKey);
  if (cached) return cached;
  const alternatives = domains.map((domain) => escapeRegex(domain));
  const re = new RegExp(
    `(?:^|[^a-z0-9-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)*(?:${alternatives.join(
      '|',
    )})(?![a-z0-9-])(?!\\.[a-z0-9])`,
    'i',
  );
  if (DENIED_DOMAIN_CACHE.size >= DENIED_DOMAIN_CACHE_LIMIT) DENIED_DOMAIN_CACHE.clear();
  DENIED_DOMAIN_CACHE.set(cacheKey, re);
  return re;
}

// 长 hex 只统计“非严格哨兵 token”里的 32+ hex：
// mapName 会生成 Fixture-<8hex>-<64hex> 这类补齐摘要，不是源数据残留。
function hasResidualLongHex(value: string): boolean {
  LONG_HEX_TOKEN_RE.lastIndex = 0;
  let match = LONG_HEX_TOKEN_RE.exec(value);
  while (match) {
    if (/\b[A-Fa-f0-9]{32,}\b/.test(match[0]) && !isStrictSentinel(match[0])) return true;
    match = LONG_HEX_TOKEN_RE.exec(value);
  }
  return false;
}

export function emptyScan(): ScanCounts {
  return {
    v1_total: 0,
    scrypt: 0,
    v1_undecryptable_with_fixture_key: 0,
    v1_decrypted_non_sentinel: 0,
    bearer: 0,
    token: 0,
    long_hex: 0,
    url_outside_allowlist: 0,
    ip_outside_allowlist: 0,
    ipv6_outside_allowlist: 0,
    real_user_agent: 0,
    production_domain: 0,
    email: 0,
    phone: 0,
    proxy_uri_unsanitized: 0,
    structured_secret: 0,
    structured_private_name: 0,
    uuid: 0,
    comment_body: 0,
    hits: 0,
  };
}

export function isAllowedHost(hostname: unknown): boolean {
  const host = String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!host) return false;
  if (host === '127.0.0.1' || host === '::1') return true;
  if (host === ALLOWED_HOST || host.endsWith(ALLOWED_SUFFIX)) return true;
  if (TEST_NET_V4.some((re) => re.test(host))) return true;
  if (host.startsWith('2001:db8:')) return true;
  return false;
}

export function isAllowedIp(text: unknown): boolean {
  const value = String(text || '').toLowerCase();
  if (value === '127.0.0.1' || value === '::1') return true;
  if (TEST_NET_V4.some((re) => re.test(value))) return true;
  return value.startsWith('2001:db8:');
}

export function isSentinelPlaintext(plain: unknown): boolean {
  if (!plain) return false;
  if (isStrictSentinel(plain)) return true;
  if (/^https?:\/\/(?:[^/]*\.)?example\.test(?::\d+)?(\/|$)/i.test(String(plain))) return true;
  // v1 payload 是结构化 JSON，只认本工具写入的 fixture:true 标记，不做 fixture 子串豁免。
  if (String(plain).startsWith('{')) {
    try {
      return JSON.parse(String(plain))?.fixture === true;
    } catch {
      return false;
    }
  }
  return false;
}

function stripUrlTail(value: string): string {
  return value.replace(/[.,;:!?)\]}>]+$/, '');
}

export function hostPartAllowed(value: unknown): boolean {
  const text = String(value || '').trim();
  if (!text) return true;
  const bracketed = text.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) return isAllowedHost(bracketed[1]);
  const withPort = text.match(/^([^:]+)(?::\d+)?$/);
  return isAllowedHost(withPort ? withPort[1] : text);
}

export function pathValueSafe(value: unknown): boolean {
  const text = String(value || '');
  const [pathname, search = ''] = text.split('?');
  for (const raw of pathname.split('/')) {
    if (!raw) continue;
    const segment = decodeURIComponent(raw);
    if (SAFE_PATH_SEGMENTS.has(segment)) continue;
    if (/^p[0-9a-f]{8}(\.[a-z0-9]+)?$/i.test(segment)) continue;
    // sanitizeUrl 解析失败/非 http(s) 时的兜底路径段。
    if (/^fx-[0-9a-f]{8}$/i.test(segment)) continue;
    return false;
  }
  if (!search) return true;
  for (const [key, raw] of new URLSearchParams(search)) {
    if (!raw) continue;
    if (/^q[0-9a-f]{8}$/i.test(raw)) continue;
    if (PROXY_SAFE_VALUES.has(raw.toLowerCase())) continue;
    if (HOST_KEY_RE.test(key) && isAllowedHost(raw)) continue;
    return false;
  }
  return true;
}

function isSentinelish(value: unknown): boolean {
  return isStrictSentinel(value);
}

function tryBase64Decode(text: unknown): string | null {
  const normalized = String(text || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  try {
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    return decoded.includes('�') ? null : decoded;
  } catch {
    return null;
  }
}

function vmessPayloadSafe(payload: unknown): boolean {
  const raw = String(payload || '').split('#')[0];
  if (isStrictSentinel(raw)) return true;
  const decoded = tryBase64Decode(raw);
  if (!decoded) return false;
  let node: unknown;
  try {
    node = JSON.parse(decoded);
  } catch {
    return false;
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  const record = node as Record<string, unknown>;
  for (const key of ['add', 'host', 'sni']) {
    if (record[key] && !isAllowedHost(String(record[key]))) return false;
  }
  if (record.id && !isSentinelish(record.id)) return false;
  if (record.ps && !isSentinelish(record.ps)) return false;
  if (record.path && !pathValueSafe(record.path)) return false;
  return true;
}

function ssPayloadSafe(payload: unknown): boolean {
  const [main, fragment = ''] = String(payload || '').split('#');
  const body = main.split('?')[0];
  if (isStrictSentinel(body)) return true;
  if (!body.includes('@')) return false;
  const at = body.lastIndexOf('@');
  const userinfo = decodeURIComponent(body.slice(0, at));
  if (!isStrictSentinel(userinfo)) return false;
  if (!hostPartAllowed(body.slice(at + 1))) return false;
  return !fragment || isSentinelish(decodeURIComponent(fragment));
}

function urlStyleProxySafe(match: string): boolean {
  let url;
  try {
    url = new URL(match);
  } catch {
    return false;
  }
  if (!isAllowedHost(url.hostname)) return false;
  const username = decodeURIComponent(url.username || '');
  if (username && !isStrictSentinel(username)) return false;
  if (url.password) return false;
  for (const [key, value] of url.searchParams) {
    if (!value) continue;
    if (/^q[0-9a-f]{8}$/i.test(value)) continue;
    if (PROXY_SAFE_VALUES.has(value.toLowerCase())) continue;
    if (HOST_KEY_RE.test(key) && isAllowedHost(value)) continue;
    return false;
  }
  const fragment = decodeURIComponent(url.hash.slice(1));
  return !fragment || isSentinelish(fragment);
}

function proxyUriSafe(match: string): boolean {
  const scheme = match.slice(0, match.indexOf(':')).toLowerCase();
  const payload = match.slice(match.indexOf('://') + 3);
  if (scheme === 'vmess') return vmessPayloadSafe(payload);
  if (scheme === 'ss') return ssPayloadSafe(payload);
  if (scheme === 'ssr') {
    const decoded = tryBase64Decode(payload.split('#')[0]);
    // R6：只认严格哨兵形状，不用 `fixture-node-` 子串豁免。
    return Boolean(decoded && isStrictSentinel(decoded));
  }
  return urlStyleProxySafe(match);
}

function scanProxyUris(value: string, scan: ScanCounts): void {
  for (const match of value.match(PROXY_URI_RE) || []) {
    if (!proxyUriSafe(stripUrlTail(match))) scan.proxy_uri_unsanitized += 1;
  }
}

function scanIpv6Tokens(value: string, scan: ScanCounts): void {
  const tokens =
    value.match(
      /\[[0-9A-Fa-f:.]+\](?::\d+)?|(?:[0-9A-Fa-f]{1,4}:){2,}[0-9A-Fa-f]{0,4}(?::\d{1,5})?/g,
    ) || [];
  for (const token of tokens) {
    const colons = (token.match(/:/g) || []).length;
    if (!token.includes('::') && colons < 7) continue;
    const bare = token.startsWith('[') ? token.slice(1, token.indexOf(']')) : token;
    if (!isAllowedIp(bare)) scan.ipv6_outside_allowlist += 1;
  }
}

function unsafeCommentBody(body: unknown): boolean {
  const text = String(body || '').trim();
  return Boolean(text) && !isSentinelish(text);
}

function scanComments(value: string, scan: ScanCounts): void {
  for (const line of value.split(/\r?\n/)) {
    if (line.trimStart().startsWith('#')) {
      if (unsafeCommentBody(line.trimStart().replace(/^#+/, ''))) scan.comment_body += 1;
      continue;
    }
    const inline = line.match(/\s#+\s*(.*)$/);
    if (inline && unsafeCommentBody(inline[1])) scan.comment_body += 1;
  }
  for (const match of value.matchAll(OPML_COMMENT_RE)) {
    if (unsafeCommentBody(match[1])) scan.comment_body += 1;
  }
}

// 敏感键名但值是对象/数组/计数/布尔/公开枚举时，不是凭据残留：
// 例如 tokenId: 3、headerCount: 1、header: {}、tokenEnabled: true。
// 精确凭据键（token/secret/password/...）不受计数豁免，长 token 仍然命中。
const EXACT_CREDENTIAL_KEYS = new Set([
  'token',
  'secret',
  'password',
  'authorization',
  'cookie',
  'key',
  'auth',
  'pass',
  'pwd',
  'uuid',
  'psk',
]);
const NOISE_VALUE_KEY_RE = /(?:id|count|index|length|size|num|at|enabled|type|name|status)$/i;
const JSON_START_RE = /^\s*[{[]/;
const SAFE_STRUCTURED_NUMBER_RE = /^-?\d{1,3}$/;
// R9：header/headers 的字符串形态 JSON。只对这两个键做窄口径递归：
// 头名必须是 RFC 7230 token；叶值只允许严格哨兵/固定 UA/空串/null/布尔/元数据短数字。
const HEADER_OBJECT_KEYS = new Set(['header', 'headers']);
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function isNonSecretPairValue(key: string, raw: string): boolean {
  const text = raw.trim();
  if (!text) return true;
  // 对象/数组容器本身不判非秘密：交给递归叶值扫描；无法解析时由调用方 fail-closed 计数。
  if (text.startsWith('{') || text.startsWith('[')) return false;
  const normalized = normalizeKey(key);
  if (EXACT_CREDENTIAL_KEYS.has(normalized)) return false;
  if (!NOISE_VALUE_KEY_RE.test(normalized)) return false;
  if (/^\d{1,3}$/.test(text)) return true;
  if (/^(?:true|false)$/i.test(text)) return true;
  return SAFE_ENUM_VALUES.has(text.toLowerCase());
}

// JSON 叶值豁免：严格哨兵/公开枚举/安全短数字布尔；精确凭据键不做数字豁免。
function isSafeSensitiveScalar(key: string, value: unknown): boolean {
  if (value === null || typeof value === 'boolean') return true;
  const text = String(value ?? '');
  if (!text) return true;
  if (isStrictSentinel(text)) return true;
  if (SAFE_ENUM_VALUES.has(text.toLowerCase())) return true;
  if (SAFE_SECRET_VALUES.has(text.toLowerCase())) return true;
  const normalized = normalizeKey(key);
  if (EXACT_CREDENTIAL_KEYS.has(normalized)) return false;
  if (!NOISE_VALUE_KEY_RE.test(normalized)) return false;
  return SAFE_STRUCTURED_NUMBER_RE.test(text);
}

function isHeaderObjectKey(key: string): boolean {
  return HEADER_OBJECT_KEYS.has(normalizeKey(key));
}

function isHeaderNameSafe(name: unknown): boolean {
  return typeof name === 'string' && name.length > 0 && HEADER_NAME_RE.test(name);
}

// header/headers 字符串值若是 JSON 对象/数组，递归校验结构；返回 true 表示已按
// 结构化语义处理（不安全叶值/头名已逐项计数），调用方不再按普通标量计数。
function scanHeaderJsonText(text: string, scan: ScanCounts): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    scan.structured_secret += 1;
    return true;
  }
  if (parsed === null || typeof parsed !== 'object') {
    scan.structured_secret += 1;
    return true;
  }
  const stack: Array<{ value: unknown; key: string }> = [{ value: parsed, key: '' }];
  while (stack.length) {
    const node = stack.pop();
    if (node === undefined) break;
    const value = node.value;
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) {
        stack.push({ value: value[index], key: node.key });
      }
      continue;
    }
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (!isHeaderNameSafe(key)) scan.structured_secret += 1;
        stack.push({ value: child, key });
      }
      continue;
    }
    if (value === null || typeof value === 'boolean') continue;
    if (typeof value === 'number') {
      // 只允许元数据键上的安全短数字（与 isSafeSensitiveScalar 同口径）。
      if (!isSafeSensitiveScalar(node.key, value)) scan.structured_secret += 1;
      continue;
    }
    if (typeof value === 'string' && (!value || isStrictSentinel(value))) continue;
    // 任意非哨兵字符串、长数字、URL/邮箱/电话/自由文本都按结构化残留计数。
    scan.structured_secret += 1;
  }
  return true;
}

function scanJsonLeaf(key: string, sensitive: boolean, value: unknown, scan: ScanCounts): void {
  if (sensitive) {
    if (isHeaderObjectKey(key) && typeof value === 'string') {
      const text = value.trim();
      if (text.startsWith('{') || text.startsWith('[')) {
        scanHeaderJsonText(text, scan);
        return;
      }
    }
    if (!isSafeSensitiveScalar(key, value)) scan.structured_secret += 1;
    return;
  }
  if (HOST_KEY_RE.test(key)) {
    const text = String(value ?? '');
    if (!isSentinelish(text) && !hostPartAllowed(text)) scan.structured_secret += 1;
    return;
  }
  if (PATH_KEY_RE.test(key)) {
    const text = String(value ?? '');
    if (!isSentinelish(text) && !pathValueSafe(text)) scan.structured_secret += 1;
    return;
  }
  if (NAME_KEY_RE.test(key)) {
    const text = String(value ?? '');
    if (text && !isSentinelish(text) && !SAFE_NAME_VALUES.has(text.toUpperCase())) {
      scan.structured_private_name += 1;
    }
  }
}

function scanParsedJson(
  parsed: unknown,
  scan: ScanCounts,
  rootKey = '',
  rootSensitive = false,
): void {
  const stack: Array<{ value: unknown; key: string; sensitive: boolean }> = [
    { value: parsed, key: rootKey, sensitive: rootSensitive },
  ];
  while (stack.length) {
    const node = stack.pop();
    if (node === undefined) break;
    if (Array.isArray(node.value)) {
      for (let index = node.value.length - 1; index >= 0; index -= 1) {
        stack.push({ value: node.value[index], key: node.key, sensitive: node.sensitive });
      }
      continue;
    }
    if (node.value && typeof node.value === 'object') {
      const entries = Object.entries(node.value);
      const headerKeys = isHeaderObjectKey(node.key);
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const [childKey, child] = entries[index];
        // header/headers 对象形态头名同样必须是 RFC 7230 token。
        if (headerKeys && !isHeaderNameSafe(childKey)) scan.structured_secret += 1;
        stack.push({
          value: child,
          key: childKey,
          sensitive: node.sensitive || isSensitiveKey(childKey),
        });
      }
      continue;
    }
    scanJsonLeaf(node.key, node.sensitive, node.value, scan);
  }
}

// JSON 结构递归扫描：敏感键/敏感父级下的叶值计入 structured_secret；
// name/title 等私有名称计入 structured_private_name；容器/空结构本身不计数。
// 解析成功即完全替代逐对正则，避免 `token: {"v":"..."}` 这类对象包秘密漏计。
function scanJsonStructured(value: string, scan: ScanCounts): boolean {
  if (!JSON_START_RE.test(value)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== 'object') return false;
  scanParsedJson(parsed, scan);
  return true;
}

function findJsonSpanEnd(text: string, start: number): number {
  const opener = text[start];
  const closer = opener === '{' ? '}' : ']';
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === opener) depth += 1;
    else if (char === closer) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

// 混合文本中的对象/数组值（如 `token: {"v":"..."}`）：截取平衡 JSON 片段递归扫叶值。
// 解析失败返回 false，由逐对扫描按 fail-closed 计为敏感残留。
function scanEmbeddedJson(
  value: string,
  raw: string,
  match: RegExpExecArray,
  scan: ScanCounts,
): boolean {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  const start = match.index + match[0].indexOf(raw);
  const end = findJsonSpanEnd(value, start);
  const candidate = end > start ? value.slice(start, end) : raw;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== 'object') return false;
  scanParsedJson(parsed, scan, match[3], isSensitiveKey(match[3]));
  return true;
}

function scanStructuredPairs(value: string, scan: ScanCounts): void {
  if (!value.includes(':')) return;
  PAIR_RE.lastIndex = 0;
  let match = PAIR_RE.exec(value);
  while (match) {
    const key = match[3];
    const raw = match[5] ?? match[6] ?? match[7] ?? '';
    if (raw) {
      if (scanEmbeddedJson(value, raw, match, scan)) {
        match = PAIR_RE.exec(value);
        continue;
      }
      if (isSensitiveKey(key)) {
        if (
          !isNonSecretPairValue(key, raw) &&
          !isSentinelish(raw) &&
          !SAFE_SECRET_VALUES.has(raw.toLowerCase())
        ) {
          scan.structured_secret += 1;
        }
      } else if (HOST_KEY_RE.test(key)) {
        if (!hostPartAllowed(raw) && !isSentinelish(raw)) scan.structured_secret += 1;
      } else if (PATH_KEY_RE.test(key)) {
        if (!pathValueSafe(raw) && !isSentinelish(raw)) scan.structured_secret += 1;
      } else if (NAME_KEY_RE.test(key)) {
        if (!isSentinelish(raw) && !SAFE_NAME_VALUES.has(raw.toUpperCase())) {
          scan.structured_private_name += 1;
        }
      }
    }
    match = PAIR_RE.exec(value);
  }
}

function scanOpmlNames(value: string, scan: ScanCounts): void {
  if (!/<opml[\s>]/i.test(value) && !/<outline[\s>]/i.test(value)) return;
  const names: string[] = [];
  for (const match of value.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)) names.push(match[1]);
  for (const match of value.matchAll(/\b(?:text|title)\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
    names.push(match[2] ?? match[3] ?? '');
  }
  for (const name of names) {
    const decoded = String(name)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
    if (decoded && !isSentinelish(decoded) && !SAFE_NAME_VALUES.has(decoded.toUpperCase())) {
      scan.structured_private_name += 1;
    }
  }
}

function scanUserAgents(value: string, scan: ScanCounts): void {
  if (!UA_ANY_RE.test(value)) return;
  for (const line of value.split(/\r?\n/)) {
    if (!line || isStrictSentinel(line.trim())) continue;
    if (UA_SIGNATURES.some((signature) => line.includes(signature))) scan.real_user_agent += 1;
  }
}

// 结构化解析只对已知 JSON/OPML 列或值本身带结构标记的文本执行。
export function isStructuredText(table: string, column: string, value: unknown): boolean {
  if (STRUCTURED_COLUMNS.has(`${table}.${column}`)) return true;
  const text = String(value ?? '');
  let index = 0;
  while (index < text.length && index < 8) {
    const code = text.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      index += 1;
      continue;
    }
    if (code === 123 || code === 91) return true;
    return code === 60 && /^<(?:opml|outline)[\s>]/i.test(text.slice(index, index + 10));
  }
  return false;
}

function scanTokenShapes(value: string, scan: ScanCounts): void {
  if (value.includes('scrypt$')) scan.scrypt += (value.match(/scrypt\$/g) || []).length;
  if (/bearer/i.test(value) && /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(value)) scan.bearer += 1;
  // 只从 sk- 计数中剔除精确夹具哨兵；其它 sk- 形状与旧 sdk_ 规则保持原阈值。
  const skScanValue = value.replace(EXACT_SK_SENTINEL_RE, '');
  if (skScanValue.includes('sk-') && /\bsk-[A-Za-z0-9_-]{16,}/.test(skScanValue)) scan.token += 1;
  if (value.includes('sdk_') && /\bsdk_[0-9a-f]{8}_[0-9a-f]{16,}/.test(value)) scan.token += 1;
  if (value.length >= 36 && value.includes('-')) scan.uuid += (value.match(UUID_RE) || []).length;
}

export function scanTextValues(
  text: unknown,
  scan: ScanCounts,
  { skipLongHex = false, structured = true, deniedDomains = [] }: ScanTextOptions = {},
): void {
  const value = String(text ?? '');
  if (!value) return;
  scanTokenShapes(value, scan);
  if (value.includes('#') || value.includes('<!--')) scanComments(value, scan);
  // 严格哨兵 token（如长名称补齐的 Fixture-<8hex>-<digest>）是本工具生成物，
  // 不算残留长 hex；含 fixture 子串或真实 token 的值仍按原规则扫描。
  if (!skipLongHex && value.length >= 32 && hasResidualLongHex(value)) {
    scan.long_hex += 1;
  }
  // 域名检查大小写不敏感；默认 denylist 为空，由调用方注入（每值最多计 1）。
  const deniedDomain = deniedDomainMatcher(deniedDomains);
  if (deniedDomain && deniedDomain.test(value)) scan.production_domain += 1;
  scanUserAgents(value, scan);
  if (/https?:\/\//i.test(value)) {
    for (const match of value.match(/https?:\/\/[^\s"'<>`]+/gi) || []) {
      try {
        if (!isAllowedHost(new URL(stripUrlTail(match)).hostname)) scan.url_outside_allowlist += 1;
      } catch {
        scan.url_outside_allowlist += 1;
      }
    }
  }
  if (value.includes('.')) {
    for (const match of value.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []) {
      if (!isAllowedIp(match)) scan.ip_outside_allowlist += 1;
    }
  }
  if (value.includes(':')) scanIpv6Tokens(value, scan);
  if (value.includes('://')) scanProxyUris(value, scan);
  if (structured) {
    // JSON 解析成功时按叶值递归扫描并跳过逐对正则，避免容器内秘密漏计与双计；
    // 解析失败（非法 JSON/普通文本/OPML）仍回退原有逐对扫描（fail-closed）。
    if (!scanJsonStructured(value, scan)) scanStructuredPairs(value, scan);
    scanOpmlNames(value, scan);
  }
  if (value.includes('@')) {
    for (const match of value.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
      const at = match.lastIndexOf('@');
      const host = match.slice(at + 1).toLowerCase();
      // R6：只豁免允许域名或严格哨兵 local part，不再豁免 `fixture-` 子串。
      if (isAllowedHost(host) || isStrictSentinel(match.slice(0, at))) continue;
      scan.email += 1;
    }
  }
  if (value.length >= 11 && value.includes('1') && /\b1[3-9]\d{9}\b/.test(value)) {
    scan.phone += 1;
  }
  if (value.includes('v1.')) scan.v1_total += (value.match(V1_RE) || []).length;
}

export function tableColumnInfos(db: Database, table: string): Array<Record<string, unknown>> {
  return db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all();
}

export function tableColumns(db: Database, table: string): string[] {
  return tableColumnInfos(db, table).map((row) => row.name as string);
}

/** 单次 SELECT * 遍历整表；调用方可在同一行上完成扫描/计数/等值检查。 */
export function* iterateTableRows(db: Database, table: string): Generator<Record<string, unknown>> {
  const statement = db.prepare(`SELECT * FROM "${table.replace(/"/g, '""')}"`);
  for (const row of statement.iterate()) yield row;
}

export function* columnValues(db: Database, table: string, column: string): Generator<string> {
  const statement = db.prepare(
    `SELECT "${column.replace(/"/g, '""')}" AS value FROM "${table.replace(/"/g, '""')}"`,
  );
  for (const row of statement.iterate()) {
    if (typeof row.value === 'string') yield row.value;
  }
}

/** 只对形如 v1.* 的值尝试解密；相同密文用有界缓存避免重复解密。 */
export function classifyV1Value(
  key: Buffer,
  value: string,
  cache?: Map<string, string>,
): string | undefined {
  if (cache && cache.has(value)) return cache.get(value);
  const plain = decryptWithKey(key, value);
  const kind = plain === null ? 'undecryptable' : isSentinelPlaintext(plain) ? 'sentinel' : 'other';
  if (cache && cache.size < V1_DECRYPT_CACHE_LIMIT) cache.set(value, kind);
  return kind;
}

export function applyCiphertextKind(scan: CiphertextScan, kind: string | undefined): void {
  if (kind === 'undecryptable') scan.v1_undecryptable_with_fixture_key += 1;
  else if (kind === 'other') scan.v1_decrypted_non_sentinel += 1;
}

export function looksLikeV1Value(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length >= 8 &&
    value.startsWith('v1.') &&
    looksLikeV1Ciphertext(value)
  );
}

function checkCiphertextValue(
  key: Buffer,
  value: string,
  cache: Map<string, string>,
  scan: CiphertextScan,
): void {
  applyCiphertextKind(scan, classifyV1Value(key, value, cache));
}

export function scanCiphertexts(db: Database, key: Buffer, scan: CiphertextScan): void {
  // 不依赖列名：settings.value / resources.ai_key 等列名不含 encrypted/cipher。
  const cache = new Map<string, string>();
  for (const table of TABLE_NAMES) {
    for (const column of tableColumns(db, table)) {
      for (const value of columnValues(db, table, column)) {
        if (!looksLikeV1Value(value)) continue;
        checkCiphertextValue(key, value, cache, scan);
      }
    }
  }
}

export function addScanHits(scan: ScanCounts): ScanCounts {
  scan.hits =
    scan.scrypt +
    scan.v1_undecryptable_with_fixture_key +
    scan.v1_decrypted_non_sentinel +
    scan.bearer +
    scan.token +
    scan.long_hex +
    scan.url_outside_allowlist +
    scan.ip_outside_allowlist +
    scan.ipv6_outside_allowlist +
    scan.real_user_agent +
    scan.production_domain +
    scan.email +
    scan.phone +
    scan.proxy_uri_unsanitized +
    scan.structured_secret +
    scan.structured_private_name +
    scan.uuid +
    scan.comment_body;
  return scan;
}

export function scanDatabase(
  db: Database,
  key: Buffer,
  { deniedDomains = [] }: { deniedDomains?: string[] } = {},
): ScanCounts {
  const scan = emptyScan();
  const cache = new Map<string, string>();
  for (const table of TABLE_NAMES) {
    const infos = tableColumnInfos(db, table);
    for (const row of iterateTableRows(db, table)) {
      for (const info of infos) {
        const column = String(info.name);
        const value = row[column];
        if (typeof value !== 'string' || !value) continue;
        // 与 output-scan 同口径：整值 V1 密文只做密文分类并跳过文本扫描，
        // 避免随机密文偶然命中文本规则；v1_total 仍按整值计 1。
        if (looksLikeV1Value(value)) {
          checkCiphertextValue(key, value, cache, scan);
          scan.v1_total += 1;
          continue;
        }
        const skipLongHex = HASH_COLUMNS.has(column) || LONG_HEX_EXEMPT.has(`${table}.${column}`);
        scanTextValues(value, scan, {
          skipLongHex,
          structured: isStructuredText(table, column, value),
          deniedDomains,
        });
      }
    }
  }
  return addScanHits(scan);
}

export function scanManifestText(
  text: string,
  { deniedDomains = [] }: { deniedDomains?: string[] } = {},
): ScanCounts {
  const scan = emptyScan();
  scanTextValues(text, scan, { skipLongHex: true, structured: false, deniedDomains });
  return addScanHits(scan);
}

/** 片段残留检查：用于 raw/OPML 清洗后的 fail-closed 判定。 */
export function scanFragmentHits(
  text: string,
  { deniedDomains = [] }: { deniedDomains?: string[] } = {},
): number {
  const scan = emptyScan();
  scanTextValues(text, scan, { skipLongHex: false, structured: true, deniedDomains });
  return addScanHits(scan).hits;
}
