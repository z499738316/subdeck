// resources.content 的节点感知清洗：JSON / OPML / YAML / 代理 URI / 规则行。
// 无法可靠识别的内容一律 fail-closed（返回 null，由调用方清空并计数）。
import {
  digest,
  mapName,
  mapSecret,
  mapUserAgent,
  sanitizeApiPath,
  sanitizeHost,
  sanitizeText,
  sanitizeUrl,
} from './deterministic.ts';
import { isSensitiveKey, normalizeKey } from './key-policy.ts';
import { scanFragmentHits } from './scan.ts';
import { isStrictSentinel } from './sentinel.ts';

/** 清洗上下文：调用方（masker）注入计数、允许清空与一致性映射；成员均可缺省。 */
interface RawContentContext {
  bumpClass?(name: string): void;
  allowedClear?(name: string): void;
  note?(table: string, message: string): void;
  classes?: { content_comment?: unknown };
  consistency?: { mapKnownName(value: string, seed: string): string };
}

/** sanitizeRawContent 的入参；text 允许任意原始值，内部统一 String() 归一化。 */
interface SanitizeRawContentInput {
  kind: string;
  text: unknown;
  seed: string;
  ctx: RawContentContext;
}

export const OPML_FALLBACK = '<opml version="2.0"><body></body></opml>';

const HOST_KEY_RE = /^(host|hostname|server|sni|servername|server-name|add|address)$/i;
const NAME_KEY_RE = /^(name|title|ps|tag|remark|remarks)$/i;
const PATH_KEY_RE = /(path|ws-path|ws_path|grpc-service-name|service-name|servicename)/i;
const SAFE_ENUM_KEYS = new Set([
  'alpn',
  'alterid',
  'alter-id',
  'cipher',
  'client-fingerprint',
  'congestion-controller',
  'encryption',
  'fingerprint',
  'flow',
  'level',
  'mode',
  'mptcp',
  'net',
  'network',
  'obfs',
  'plugin',
  'port',
  'protocol',
  'security',
  'skip-cert-verify',
  'tfo',
  'tls',
  'type',
  'udp',
  'udp-over-tcp',
  'udp-relay-mode',
]);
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
const SAFE_RULE_VALUES = new Set([
  'AUTO',
  'DIRECT',
  'PASS',
  'PROXY',
  'REJECT',
  'REJECT-DROP',
  'COMPATIBLE',
]);
const UA_TEXT_RE =
  /(Mozilla\/|curl\/|Wget\/|python-requests|okhttp\/|Go-http-client|Clash|sing-box|Surge|Quantumult|Shadowrocket|v2rayN|Stash|Hiddify|Mihomo)/;
const PROXY_URI_DETECT_RE =
  /\b(?:ss|ssr|vmess|vless|trojan|hysteria2|hysteria|tuic):\/\/[^\s"'<>`]+/i;
// R1：非引号裸值必须吃到行尾，避免 `name: Alice Smith` 只替换首 token。
const PAIR_RE =
  /(^|[\s-])(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2(\s*:\s*)("([^"]*)"|'([^']*)'|([^\r\n]+?))\s*$/g;
const RESIDUAL_SAFE_VALUES = new Set([
  ...[...SAFE_NAME_VALUES, ...SAFE_RULE_VALUES].map((value) => value.toLowerCase()),
  'true',
  'false',
  'null',
  'none',
  'http',
  'https',
  'tls',
  'ws',
  'grpc',
  'h2',
  'quic',
  'reality',
  'tcp',
  'udp',
  'mptcp',
  'desktop',
  'mobile',
  'bot',
  'other',
]);
const RESIDUAL_RULE_TYPES = new Set([
  'AND',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'DOMAIN-SUFFIX',
  'DEST-PORT',
  'FINAL',
  'GEOIP',
  'GEOSITE',
  'HOST',
  'HOST-KEYWORD',
  'HOST-SUFFIX',
  'HOST-WILDCARD',
  'INCLUDE',
  'INCLUDE-ALL',
  'IP-ASN',
  'IP-CIDR',
  'IP-CIDR6',
  'IPSET',
  'MATCH',
  'NETWORK',
  'NOT',
  'OR',
  'PROCESS-NAME',
  'PROCESS-PATH',
  'PROTOCOL',
  'RULE-SET',
  'SCRIPT',
  'SRC-GEOIP',
  'SRC-IP-ASN',
  'SRC-IP-CIDR',
  'SRC-IPSET',
  'SRC-PORT',
  'SUB-RULE',
  'URL-REGEX',
  'USER-AGENT',
]);
// R1/T1：YAML/代理/规则/Clash/sing-box/Xray 的结构键白名单（归一化后比较）。
// 不在白名单的 `key: value` 键名视为潜在私名，必须映射，不能只清值保留键名。
export const SAFE_STRUCTURAL_KEYS = new Set(
  [
    // 通用代理节点与规则字段
    'name',
    'title',
    'ps',
    'tag',
    'remark',
    'remarks',
    'description',
    'desc',
    'type',
    'kind',
    'mode',
    'network',
    'net',
    'protocol',
    'security',
    'tls',
    'sni',
    'servername',
    'server-name',
    'host',
    'hostname',
    'server',
    'address',
    'add',
    'port',
    'path',
    'ws-path',
    'grpc-service-name',
    'service-name',
    'servicename',
    'cipher',
    'password',
    'passwd',
    'pass',
    'uuid',
    'alterid',
    'alter-id',
    'level',
    'udp',
    'tfo',
    'mptcp',
    'udp-over-tcp',
    'udp-relay-mode',
    'congestion-controller',
    'up',
    'down',
    'flow',
    'plugin',
    'plugin-opts',
    'obfs',
    'obfs-password',
    'auth',
    'key',
    'token',
    'secret',
    'psk',
    'shortid',
    'short-id',
    'public-key',
    'fingerprint',
    'client-fingerprint',
    'alpn',
    'skip-cert-verify',
    'allow-insecure',
    'insecure',
    'method',
    'headers',
    'header',
    'host-header',
    'value',
    'cwd',
    'command',
    'env',
    'args',
    'variables',
    'variable',
    // Clash / Mihomo 配置
    'proxies',
    'proxy-groups',
    'proxy-providers',
    'rules',
    'sub-rules',
    'rule-providers',
    'mixed-port',
    'socks-port',
    'redir-port',
    'tproxy-port',
    'allow-lan',
    'bind-address',
    'log-level',
    'ipv6',
    'unified-delay',
    'tcp-concurrent',
    'external-controller',
    'external-ui',
    'authentication',
    'lan-allowed-ips',
    'interface',
    'routing-mark',
    'dns',
    'nameserver',
    'fallback',
    'fallback-filter',
    'default-nameserver',
    'nameserver-policy',
    'fake-ip-filter',
    'fake-ip-range',
    'hosts',
    'tun',
    'stack',
    'auto-route',
    'auto-detect-interface',
    'strict-route',
    'dns-hijack',
    'enable',
    'listen',
    'profile',
    'store',
    'selected',
    'enhanced-mode',
    'geodata-mode',
    'geox-url',
    'geosite',
    'geoip',
    'mmdb',
    'disable-geodata',
    'experimental',
    'log',
    'inbounds',
    'outbounds',
    'route',
    'endpoints',
    'sniffing',
    'domain-strategy',
    'final',
    // sing-box / Xray 常见字段
    'inbound',
    'outbound',
    'settings',
    'stream',
    'clients',
    'reality-settings',
    'spiderx',
    'grpc-settings',
    'ws-settings',
    'http-settings',
    'tls-settings',
    'multiplex',
    'smux',
    'brutal',
    'utls',
    'reality',
    'handshake',
    'detour',
    'into',
    'domain',
    'strategy',
    'server-port',
    'listen-port',
    'users',
    'auth-user',
    'email',
    'expiry',
    // 项目规则字段
    'url',
    'interval',
    'enabled',
    'format',
    'behavior',
    'rule-type',
    'source',
    'sources',
    'filter',
    'exclude',
    'include',
    'groups',
    'group',
  ].map((key) => normalizeKey(key)),
);
export const OPML_STRUCTURAL_WORDS = new Set([
  'atom',
  'body',
  'category',
  'datecreated',
  'datemodified',
  'description',
  'docs',
  'email',
  'encoding',
  'generator',
  'head',
  'href',
  'html',
  'htmlurl',
  'lang',
  'opml',
  'outline',
  'owneremail',
  'ownername',
  'rel',
  'rss',
  'title',
  'type',
  'url',
  'version',
  'xml',
  'xmlns',
  'xmlurl',
]);
const RESIDUAL_HOST_RE = /^(?:[A-Za-z0-9-]+\.)*example\.test$/i;
const ASCII_WORD_RE = /[A-Za-z][A-Za-z0-9_./-]*/g;
const PROXY_URI_STRIP_RE =
  /\b(?:ss|ssr|vmess|vless|trojan|hysteria2|hysteria|tuic):\/\/[^\s"'<>`]+/gi;
const URL_STRIP_RE = /https?:\/\/[^\s"'<>`]+/gi;

function bump(ctx: RawContentContext, name: string): void {
  if (typeof ctx?.bumpClass === 'function') ctx.bumpClass(name);
}

function isSentinelish(value: unknown): boolean {
  return isStrictSentinel(value);
}

/** token 后紧跟 `:`（YAML 键）或 `=`（URL/查询参数键）时视为结构键。 */
function isKeyToken(line: string, endIndex: number): boolean {
  let index = endIndex;
  while (index < line.length && /[ \t"']/.test(line[index])) index += 1;
  return line[index] === ':' || line[index] === '=';
}

function isSafeResidualToken(token: string, extraWords?: Set<string>): boolean {
  const word = token.replace(/[.,;:!?]+$/, '');
  if (!word) return true;
  if (isStrictSentinel(word)) return true;
  const lower = word.toLowerCase();
  if (extraWords?.has(lower)) return true;
  if (RESIDUAL_SAFE_VALUES.has(lower)) return true;
  if (RESIDUAL_RULE_TYPES.has(word.toUpperCase())) return true;
  if (/^[A-Z]{2}$/.test(word)) return true;
  return RESIDUAL_HOST_RE.test(word);
}

/** R1/C1 共用的整行残留 token 判定：只返回英文/拼音 token，不返回值给日志。 */
export function residualTokens(line: unknown, extraWords?: Set<string>): string[] {
  const text = String(line ?? '')
    .replace(PROXY_URI_STRIP_RE, ' ')
    .replace(URL_STRIP_RE, ' ');
  const found: string[] = [];
  for (const match of text.matchAll(ASCII_WORD_RE)) {
    const token = match[0].replace(/[.,;:!?]+$/, '');
    if (!token) continue;
    if (isKeyToken(text, match.index + match[0].length)) continue;
    if (isSafeResidualToken(token, extraWords)) continue;
    found.push(token);
  }
  return found;
}

function clearResidualLine(lines: string[], index: number, ctx: RawContentContext): void {
  bump(ctx, 'content_residual');
  if (typeof ctx?.allowedClear === 'function') ctx.allowedClear('resources.content.residual');
  lines[index] = '';
}

function commentCount(ctx: RawContentContext): number {
  return Number(ctx?.classes?.content_comment) || 0;
}

function countComment(ctx: RawContentContext): void {
  bump(ctx, 'content_comment');
  if (typeof ctx?.allowedClear === 'function') ctx.allowedClear('resources.content.comment');
}

/** 引号外的“前置空白 + #”视为注释；返回注释体与去注释后的正文。 */
function splitInlineComment(line: string): { body: string; comment: string | null } {
  let quote = '';
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === quote && line[index - 1] !== '\\') quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '#' && index > 0 && /\s/.test(line[index - 1])) {
      return { body: line.slice(0, index).trimEnd(), comment: line.slice(index + 1).trim() };
    }
  }
  return { body: line, comment: null };
}

function sanitizePathValue(value: unknown, seed: string, ctx: RawContentContext): string {
  bump(ctx, 'url');
  const text = String(value || '');
  const index = text.indexOf('?');
  if (index < 0) return sanitizeText(text, seed);
  const pathname = text.slice(0, index);
  const params = new URLSearchParams(text.slice(index + 1));
  const pairs: string[] = [];
  let position = 0;
  for (const [key] of params) {
    const suffix = digest(`${seed}:${key}:${position}`).slice(0, 8);
    pairs.push(`${encodeURIComponent(key)}=q${suffix}`);
    position += 1;
  }
  return `${sanitizeApiPath(pathname, seed)}?${pairs.join('&')}`;
}

function sanitizePairValue(
  key: string,
  raw: unknown,
  seed: string,
  ctx: RawContentContext,
): string {
  const value = String(raw);
  const lower = key.toLowerCase();
  if (!value) return value;
  if (/^[|>][+-]?$/.test(value)) return value;
  if (lower === 'user-agent') {
    bump(ctx, 'user_agent');
    return mapUserAgent(`${seed}:ua`, value);
  }
  if (isSensitiveKey(lower)) {
    bump(ctx, 'plaintext_token');
    const normalized = normalizeKey(lower);
    const kind = /uuid|shortid/.test(normalized) ? 'uuid' : 'secret';
    return mapSecret(`${seed}:${normalized}`, kind);
  }
  if (HOST_KEY_RE.test(lower)) {
    bump(ctx, 'host');
    return sanitizeHost(value, `${seed}:${lower}`);
  }
  if (PATH_KEY_RE.test(lower)) return sanitizePathValue(value, seed, ctx);
  if (NAME_KEY_RE.test(lower)) {
    if (SAFE_NAME_VALUES.has(value.toUpperCase()) || isSentinelish(value)) return value;
    bump(ctx, 'name');
    return mapName(`${seed}:${lower}`, value.length);
  }
  if (/^(true|false|\d+(\.\d+)?)$/i.test(value)) return value;
  if (SAFE_ENUM_KEYS.has(lower) && /^[A-Za-z0-9._/-]{1,48}$/.test(value)) return value;
  if (isSentinelish(value) || SAFE_RULE_VALUES.has(value.toUpperCase())) return value;
  bump(ctx, 'name');
  return mapName(`${seed}:${lower}`, value.length);
}

/** R1/T1：未知结构键名按潜在私名映射；已知键名保留（值仍按 column 策略处理）。 */
function sanitizeStructuralKey(key: string, seed: string, ctx: RawContentContext): string {
  if (SAFE_STRUCTURAL_KEYS.has(normalizeKey(key))) return key;
  bump(ctx, 'content_private_key');
  if (typeof ctx?.allowedClear === 'function') ctx.allowedClear('resources.content.key');
  return mapName(`${seed}:key:${normalizeKey(key)}`, key.length);
}

function sanitizePairLine(
  line: string,
  seed: string,
  ctx: RawContentContext,
): { line: string; pairs: number } {
  let pairs = 0;
  const replaced = line.replace(
    PAIR_RE,
    (
      whole: string,
      prefix: string,
      keyQuote: string,
      key: string,
      colon: string,
      valueWhole: string,
      dq: string,
      sq: string,
      bare: string,
    ) => {
      pairs += 1;
      const raw = dq ?? sq ?? bare ?? '';
      if (!raw) return whole;
      const quote = valueWhole.startsWith('"') ? '"' : valueWhole.startsWith("'") ? "'" : '';
      const mapped = sanitizePairValue(key, raw, seed, ctx);
      const safeKey = sanitizeStructuralKey(key, seed, ctx);
      return `${prefix}${keyQuote}${safeKey}${keyQuote}${colon}${quote}${mapped}${quote}`;
    },
  );
  return { line: replaced, pairs };
}

/** 无值的映射容器行（`proxy:` / `  headers:`）；键名同样需要脱敏。 */
function sanitizeContainerLine(
  line: string,
  seed: string,
  ctx: RawContentContext,
): { line: string; structured: boolean; block: boolean } | null {
  const match = line.match(/^(\s*)(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2(\s*:)\s*$/);
  if (!match) return null;
  const safeKey = sanitizeStructuralKey(match[3], seed, ctx);
  return {
    line: `${match[1]}${match[2]}${safeKey}${match[2]}${match[4]}`,
    structured: true,
    block: false,
  };
}

function sanitizeRuleLine(line: string, seed: string, ctx: RawContentContext): string | null {
  const match = line.match(/^(\s*-\s*)?([A-Z][A-Z0-9-]*),(.*)$/);
  if (!match) return null;
  const parts = match[3].split(',');
  const mapped = parts.map((part: string, index: number) => {
    const value = part.trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) {
      bump(ctx, 'url');
      return sanitizeUrl(value, `${seed}:rule:${index}`);
    }
    if (SAFE_RULE_VALUES.has(value.toUpperCase()) || /^[A-Z]{2}$/.test(value)) return value;
    if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(value) || value.includes(':')) {
      bump(ctx, 'ip');
      const [host, suffix] = value.split('/');
      return `${sanitizeHost(host, `${seed}:rule:${index}`)}${suffix ? `/${suffix}` : ''}`;
    }
    if (/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(value)) {
      bump(ctx, 'host');
      return sanitizeHost(value, `${seed}:rule:${index}`);
    }
    bump(ctx, 'name');
    return mapName(`${seed}:rule:${index}`, value.length);
  });
  return `${match[1] || ''}${match[2]},${mapped.join(',')}`;
}

function sanitizeProxyLine(line: string, seed: string, ctx: RawContentContext): string | null {
  const match = line.match(/^(\s*-\s*)?(.*)$/s);
  const prefix = match?.[1] || '';
  const body = match?.[2] || '';
  if (!PROXY_URI_DETECT_RE.test(body)) return null;
  const sanitized = sanitizeText(body, seed);
  if (sanitized === body && scanFragmentHits(body) > 0) return null;
  bump(ctx, 'url');
  return `${prefix}${sanitized}`;
}

function sanitizeBlockLines(
  lines: string[],
  startIndex: number,
  indent: number,
  seed: string,
  ctx: RawContentContext,
): number {
  let index = startIndex;
  while (index < lines.length) {
    const line = lines[index];
    const currentIndent = (line.match(/^\s*/) || [''])[0].length;
    if (line.trim() && currentIndent <= indent) break;
    if (line.trim()) {
      if (line.trim().startsWith('#')) {
        countComment(ctx);
        lines[index] = `${line.match(/^\s*/)?.[0] ?? ''}# fixture-comment`;
      } else if (UA_TEXT_RE.test(line)) {
        bump(ctx, 'user_agent');
        lines[index] = `${line.match(/^\s*/)?.[0] ?? ''}User-Agent: ${mapUserAgent(seed, line)}`;
      } else if (PROXY_URI_DETECT_RE.test(line)) {
        lines[index] = sanitizeText(line, seed);
        bump(ctx, 'url');
      } else {
        bump(ctx, 'name');
        lines[index] =
          `${line.match(/^\s*/)?.[0] ?? ''}${mapName(`${seed}:block:${index}`, line.trim().length)}`;
      }
    }
    index += 1;
  }
  return index;
}

function blockScalarAt(line: string): boolean {
  const match = line.match(/:\s*([|>][+-]?)\s*$/);
  return Boolean(match);
}

function classifyStructuredLine(
  line: string,
  seed: string,
  ctx: RawContentContext,
): { line: string; structured: boolean; block: boolean } | null {
  const plain = (value: string) => ({ line: value, structured: false, block: false });
  if (UA_TEXT_RE.test(line) && !/^\s*[\w-]+\s*:/.test(line)) {
    bump(ctx, 'user_agent');
    return {
      line: `${line.match(/^\s*/)?.[0] ?? ''}User-Agent: ${mapUserAgent(seed, line)}`,
      structured: true,
      block: false,
    };
  }
  const proxy = sanitizeProxyLine(line, seed, ctx);
  if (proxy !== null) return { line: proxy, structured: true, block: false };
  const rule = sanitizeRuleLine(line, seed, ctx);
  if (rule !== null) return { line: rule, structured: true, block: false };
  const container = sanitizeContainerLine(line, seed, ctx);
  if (container !== null) return container;
  const pair = sanitizePairLine(line, seed, ctx);
  if (pair.pairs > 0) {
    return { line: pair.line, structured: true, block: blockScalarAt(line) };
  }
  if (/^\s*-\s+/.test(line)) {
    bump(ctx, 'name');
    const prefix = line.match(/^\s*-\s+/)?.[0] ?? '';
    return plain(`${prefix}${mapName(`${seed}:item:${line.trim().length}`, line.trim().length)}`);
  }
  return null;
}

function structuredLine(
  line: string,
  seed: string,
  ctx: RawContentContext,
): { line: string; structured: boolean; block: boolean } | null {
  if (!line.trim() || /^\s*(---|\.\.\.)\s*$/.test(line)) {
    return { line, structured: false, block: false };
  }
  if (/^\s*#/.test(line)) {
    countComment(ctx);
    return {
      line: `${line.match(/^\s*/)?.[0] ?? ''}# fixture-comment`,
      structured: false,
      block: false,
    };
  }
  const { body, comment } = splitInlineComment(line);
  if (comment !== null) countComment(ctx);
  const result = classifyStructuredLine(body, seed, ctx);
  if (result === null) return null;
  if (comment !== null) result.line = `${result.line} # fixture-comment`;
  return result;
}

export function sanitizeStructuredContent(
  text: unknown,
  seed: string,
  ctx: RawContentContext,
): string | null {
  const value = String(text ?? '');
  if (!value.trim()) return '';
  const lines = value.split(/\r?\n/);
  let blockIndent = null;
  let structured = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = (line.match(/^\s*/) || [''])[0].length;
    if (blockIndent !== null && (!line.trim() || indent > blockIndent)) {
      index = sanitizeBlockLines(lines, index, blockIndent, seed, ctx) - 1;
      blockIndent = null;
      continue;
    }
    blockIndent = null;
    const result = structuredLine(line, seed, ctx);
    if (result === null) return null;
    lines[index] = result.line;
    if (result.structured) structured = true;
    if (result.block) blockIndent = indent;
  }
  if (!structured) return null;
  let residual = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (!residualTokens(lines[index]).length) continue;
    clearResidualLine(lines, index, ctx);
    residual += 1;
  }
  if (residual > 0 && typeof ctx?.note === 'function') {
    ctx.note('resources', `content 有 ${residual} 行残留英文/拼音 token，已整行清空`);
  }
  const output = lines.join('\n');
  return scanFragmentHits(output) === 0 ? output : null;
}

function escapeXml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mapOutlineName(raw: unknown, seed: string, ctx: RawContentContext): string {
  const value = String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  if (!value || SAFE_NAME_VALUES.has(value.toUpperCase()) || isSentinelish(value)) return value;
  bump(ctx, 'name');
  return ctx?.consistency?.mapKnownName
    ? ctx.consistency.mapKnownName(value, `${seed}:name`)
    : mapName(`${seed}:name`, value.length);
}

function sanitizeOpmlComments(value: string, ctx: RawContentContext): string | null {
  const opens = (value.match(/<!--/g) || []).length;
  const closes = (value.match(/-->/g) || []).length;
  if (opens !== closes) return null;
  if (!opens) return value;
  return value.replace(/<!--[\s\S]*?-->/g, () => {
    countComment(ctx);
    return '<!-- fixture-comment -->';
  });
}

export function sanitizeOpmlContent(
  text: unknown,
  seed: string,
  ctx: RawContentContext,
): string | null {
  const input = String(text ?? '');
  if (!/<opml[\s>]/i.test(input) && !/<outline[\s>]/i.test(input)) return null;
  const value = sanitizeOpmlComments(input, ctx);
  if (value === null) return null;
  let output = value.replace(
    /\b(xmlUrl|htmlUrl)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (_whole: string, attr: string, quoted: string, dq: string, sq: string) => {
      const raw = dq ?? sq ?? '';
      bump(ctx, 'url');
      const quote = quoted.startsWith('"') ? '"' : "'";
      return `${attr}=${quote}${escapeXml(sanitizeUrl(raw, `${seed}:${attr}:${raw.length}`))}${quote}`;
    },
  );
  output = output.replace(
    /\b(text|title|description)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (_whole: string, attr: string, quoted: string, dq: string, sq: string) => {
      const quote = quoted.startsWith('"') ? '"' : "'";
      return `${attr}=${quote}${escapeXml(mapOutlineName(dq ?? sq, seed, ctx))}${quote}`;
    },
  );
  output = output.replace(
    /<(title|description)>([\s\S]*?)<\/\1>/gi,
    (_whole: string, tag: string, inner: string) => {
      return `<${tag}>${escapeXml(mapOutlineName(inner, seed, ctx))}</${tag}>`;
    },
  );
  output = sanitizeText(output, seed);
  if (residualTokens(output, OPML_STRUCTURAL_WORDS).length) {
    bump(ctx, 'content_residual');
    if (typeof ctx?.allowedClear === 'function') ctx.allowedClear('resources.content.residual');
    if (typeof ctx?.note === 'function') {
      ctx.note('resources', 'OPML 存在残留英文/拼音 token，已 fail-closed 清空');
    }
    return null;
  }
  return scanFragmentHits(output) === 0 ? output : null;
}

function rawResult(
  kind: string,
  value: string,
  seed: string,
  ctx: RawContentContext,
): { value: string; failClosed: boolean } {
  if (kind === 'opml') {
    const opml = sanitizeOpmlContent(value, seed, ctx);
    return opml === null
      ? { value: OPML_FALLBACK, failClosed: true }
      : { value: opml, failClosed: false };
  }
  const structured = sanitizeStructuredContent(value, seed, ctx);
  if (structured === null) {
    return { value: kind === 'ai_model' ? '{}' : '', failClosed: true };
  }
  return { value: structured, failClosed: false };
}

export function sanitizeRawContent({ kind, text, seed, ctx }: SanitizeRawContentInput): {
  value: string;
  failClosed: boolean;
} {
  const value = String(text ?? '');
  if (!value.trim()) return { value, failClosed: false };
  const before = commentCount(ctx);
  const result = rawResult(kind, value, seed, ctx);
  if (commentCount(ctx) > before && typeof ctx?.note === 'function') {
    ctx.note('resources', 'content 注释已替换为哨兵');
  }
  return result;
}
