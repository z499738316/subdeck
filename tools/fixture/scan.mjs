// 夹具输出敏感扫描：URL/IP（含 IPv6）/代理 URI/结构化键值/OPML/逐行 UA/密文。
// 扫描器只输出计数，不输出任何命中值。
import {
  HASH_COLUMNS,
  PRODUCTION_DOMAIN_PATTERNS,
  SAFE_URL_PATH_SEGMENTS,
  TABLE_NAMES,
  UA_SIGNATURES,
} from './constants.mjs';
import { decryptWithKey, looksLikeV1Ciphertext } from './crypto.mjs';
import { isSensitiveKey } from './key-policy.mjs';
import { isStrictSentinel } from './sentinel.mjs';

export const LONG_HEX_EXEMPT = new Set(['holiday_cache.etag', 'mcp_tokens.token_prefix']);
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

export function emptyScan() {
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

export function isAllowedHost(hostname) {
  const host = String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!host) return false;
  if (host === '127.0.0.1' || host === '::1') return true;
  if (host.endsWith(ALLOWED_SUFFIX)) return true;
  if (TEST_NET_V4.some((re) => re.test(host))) return true;
  if (host.startsWith('2001:db8:')) return true;
  return false;
}

export function isAllowedIp(text) {
  const value = String(text || '').toLowerCase();
  if (value === '127.0.0.1' || value === '::1') return true;
  if (TEST_NET_V4.some((re) => re.test(value))) return true;
  return value.startsWith('2001:db8:');
}

export function isSentinelPlaintext(plain) {
  if (!plain) return false;
  if (isStrictSentinel(plain)) return true;
  if (/^https?:\/\/[^/]*\.example\.test(?::\d+)?(\/|$)/i.test(plain)) return true;
  // v1 payload 是结构化 JSON，只认本工具写入的 fixture:true 标记，不做 fixture 子串豁免。
  if (String(plain).startsWith('{')) {
    try {
      return JSON.parse(plain)?.fixture === true;
    } catch {
      return false;
    }
  }
  return false;
}

function stripUrlTail(value) {
  return value.replace(/[.,;:!?)\]}>]+$/, '');
}

export function hostPartAllowed(value) {
  const text = String(value || '').trim();
  if (!text) return true;
  const bracketed = text.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) return isAllowedHost(bracketed[1]);
  const withPort = text.match(/^([^:]+)(?::\d+)?$/);
  return isAllowedHost(withPort ? withPort[1] : text);
}

export function pathValueSafe(value) {
  const text = String(value || '');
  const [pathname, search = ''] = text.split('?');
  for (const raw of pathname.split('/')) {
    if (!raw) continue;
    const segment = decodeURIComponent(raw);
    if (SAFE_PATH_SEGMENTS.has(segment)) continue;
    if (/^p[0-9a-f]{8}(\.[a-z0-9]+)?$/i.test(segment)) continue;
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

function isSentinelish(value) {
  return isStrictSentinel(value);
}

function tryBase64Decode(text) {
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

function vmessPayloadSafe(payload) {
  const raw = String(payload || '').split('#')[0];
  if (isStrictSentinel(raw)) return true;
  const decoded = tryBase64Decode(raw);
  if (!decoded) return false;
  let node;
  try {
    node = JSON.parse(decoded);
  } catch {
    return false;
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  for (const key of ['add', 'host', 'sni']) {
    if (node[key] && !isAllowedHost(String(node[key]))) return false;
  }
  if (node.id && !isSentinelish(node.id)) return false;
  if (node.ps && !isSentinelish(node.ps)) return false;
  if (node.path && !pathValueSafe(node.path)) return false;
  return true;
}

function ssPayloadSafe(payload) {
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

function urlStyleProxySafe(match) {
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

function proxyUriSafe(match) {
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

function scanProxyUris(value, scan) {
  for (const match of value.match(PROXY_URI_RE) || []) {
    if (!proxyUriSafe(stripUrlTail(match))) scan.proxy_uri_unsanitized += 1;
  }
}

function scanIpv6Tokens(value, scan) {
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

function unsafeCommentBody(body) {
  const text = String(body || '').trim();
  return Boolean(text) && !isSentinelish(text);
}

function scanComments(value, scan) {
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

function scanStructuredPairs(value, scan) {
  PAIR_RE.lastIndex = 0;
  let match = PAIR_RE.exec(value);
  while (match) {
    const key = match[3];
    const raw = match[5] ?? match[6] ?? match[7] ?? '';
    if (raw) {
      if (isSensitiveKey(key)) {
        if (!isSentinelish(raw) && !SAFE_SECRET_VALUES.has(raw.toLowerCase())) {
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

function scanOpmlNames(value, scan) {
  if (!/<opml[\s>]/i.test(value) && !/<outline[\s>]/i.test(value)) return;
  const names = [];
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

function scanUserAgents(value, scan) {
  for (const line of value.split(/\r?\n/)) {
    if (!line || isStrictSentinel(line.trim())) continue;
    if (UA_SIGNATURES.some((signature) => line.includes(signature))) scan.real_user_agent += 1;
  }
}

export function scanTextValues(text, scan, { skipLongHex = false, structured = true } = {}) {
  const value = String(text ?? '');
  if (!value) return;
  if (/scrypt\$/.test(value)) scan.scrypt += (value.match(/scrypt\$/g) || []).length;
  if (/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(value)) scan.bearer += 1;
  if (/\bsk-[A-Za-z0-9_-]{16,}/.test(value)) scan.token += 1;
  if (/\bsdk_[0-9a-f]{8}_[0-9a-f]{16,}/.test(value)) scan.token += 1;
  scan.uuid += (value.match(UUID_RE) || []).length;
  scanComments(value, scan);
  if (!skipLongHex && /\b[A-Fa-f0-9]{32,}\b/.test(value)) scan.long_hex += 1;
  if (PRODUCTION_DOMAIN_PATTERNS.some((re) => re.test(value))) scan.production_domain += 1;
  scanUserAgents(value, scan);
  for (const match of value.match(/https?:\/\/[^\s"'<>`]+/g) || []) {
    try {
      if (!isAllowedHost(new URL(stripUrlTail(match)).hostname)) scan.url_outside_allowlist += 1;
    } catch {
      scan.url_outside_allowlist += 1;
    }
  }
  for (const match of value.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []) {
    if (!isAllowedIp(match)) scan.ip_outside_allowlist += 1;
  }
  scanIpv6Tokens(value, scan);
  scanProxyUris(value, scan);
  if (structured) {
    scanStructuredPairs(value, scan);
    scanOpmlNames(value, scan);
  }
  for (const match of value.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
    const at = match.lastIndexOf('@');
    const host = match.slice(at + 1).toLowerCase();
    // R6：只豁免允许域名或严格哨兵 local part，不再豁免 `fixture-` 子串。
    if (isAllowedHost(host) || isStrictSentinel(match.slice(0, at))) continue;
    scan.email += 1;
  }
  if (/\b1[3-9]\d{9}\b/.test(value)) scan.phone += 1;
  scan.v1_total += (
    value.match(/\bv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g) || []
  ).length;
}

export function tableColumns(db, table) {
  return db
    .prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`)
    .all()
    .map((row) => row.name);
}

export function* columnValues(db, table, column) {
  const statement = db.prepare(
    `SELECT "${column.replace(/"/g, '""')}" AS value FROM "${table.replace(/"/g, '""')}"`,
  );
  for (const row of statement.iterate()) {
    if (typeof row.value === 'string') yield row.value;
  }
}

export function scanCiphertexts(db, key, scan) {
  // 不依赖列名：settings.value / resources.ai_key 等列名不含 encrypted/cipher。
  for (const table of TABLE_NAMES) {
    for (const column of tableColumns(db, table)) {
      for (const value of columnValues(db, table, column)) {
        if (!looksLikeV1Ciphertext(value)) continue;
        const plain = decryptWithKey(key, value);
        if (plain === null) scan.v1_undecryptable_with_fixture_key += 1;
        else if (!isSentinelPlaintext(plain)) scan.v1_decrypted_non_sentinel += 1;
      }
    }
  }
}

export function addScanHits(scan) {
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

export function scanDatabase(db, key) {
  const scan = emptyScan();
  for (const table of TABLE_NAMES) {
    const structured = table !== 'holiday_cache';
    for (const column of tableColumns(db, table)) {
      const skipLongHex = HASH_COLUMNS.has(column) || LONG_HEX_EXEMPT.has(`${table}.${column}`);
      for (const value of columnValues(db, table, column)) {
        scanTextValues(value, scan, { skipLongHex, structured });
      }
    }
  }
  scanCiphertexts(db, key, scan);
  return addScanHits(scan);
}

export function scanManifestText(text) {
  const scan = emptyScan();
  scanTextValues(text, scan, { skipLongHex: true, structured: false });
  return addScanHits(scan);
}

/** 片段残留检查：用于 raw/OPML 清洗后的 fail-closed 判定。 */
export function scanFragmentHits(text) {
  const scan = emptyScan();
  scanTextValues(text, scan, { skipLongHex: false, structured: true });
  return addScanHits(scan).hits;
}
