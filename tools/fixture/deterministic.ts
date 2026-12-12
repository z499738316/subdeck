// 确定性哨兵：只从表名/主键/列名/规则版本派生，绝不以真实值作为哈希输入。
import crypto from 'node:crypto';
import { ALLOWED_HOST_SUFFIXES, SAFE_URL_PATH_SEGMENTS } from './constants.ts';
import { isStrictSentinel } from './sentinel.mjs';

export function digest(...parts: unknown[]): string {
  return crypto
    .createHash('sha256')
    .update(parts.map((item) => String(item)).join('\0'))
    .digest('hex');
}

function short(seed: string, length = 10): string {
  return digest(seed).slice(0, length);
}

export function fitLength(base: string, targetLength: unknown, maxLength = 200): string {
  const target = Math.min(Math.max(Number(targetLength) || 0, 0), maxLength);
  if (target <= 0) return '';
  if (base.length >= target) return base.slice(0, target);
  const source = `${base}-${digest(base)}`;
  return source.slice(0, target);
}

export function mapName(seed: string, originalLength: unknown): string {
  const target = Math.min(Math.max(Number(originalLength) || 0, 0), 200);
  if (target <= 0) return '';
  const base = `Fixture-${short(seed, 8)}`;
  // 短名称也保留完整哨兵前缀，避免被扫描器误判为私有名称。
  if (target < base.length) return base;
  return fitLength(base, target);
}

export function mapSlug(seed: string, prefix = 'fx', maxLength: unknown = 64): string {
  // R6：固定 `prefix-<10hex>` 形状，避免 fitLength 追加 `-` 或截断后不再像哨兵。
  const base = `${prefix}-${short(seed, 10)}`;
  const target = Math.min(Math.max(Number(maxLength) || 0, 0), base.length);
  return base.slice(0, target);
}

export function mapRunId(seed: string, prefix = 'run'): string {
  return `${prefix}-${short(seed, 12)}`;
}

export function mapToken(seed: string, prefix = 'sdtest'): string {
  return `${prefix}_${short(seed, 16)}`;
}

export function mapHash(seed: string, length = 64): string {
  return digest(seed).slice(0, length);
}

export function mapSecret(seed: string, kind = 'key'): string {
  return `fixture-${kind}-${short(seed, 16)}`;
}

export function mapUrlPathSegment(seed: string): string {
  return `p${short(seed, 8)}`;
}

export function mapQueryValue(seed: string): string {
  return `q${short(seed, 8)}`;
}

// 邮箱/手机号不在允许清单内，统一替换为非邮箱/非手机形状的哨兵。
export function mapEmail(seed: string): string {
  return `fixture-email-${short(seed, 8)}`;
}

export function mapPhone(): string {
  return 'fixture-phone';
}

/** IP 匿名化：空值保留，IPv4 → TEST-NET-3，IPv6 → 2001:db8::/32。 */
export function mapIp(raw: unknown, seed: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return text;
  const n = (Number.parseInt(short(`ip:${seed}`, 8), 16) % 254) + 1;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return `203.0.113.${n}`;
  if (text.includes(':')) return `2001:db8::${n.toString(16)}`;
  return text;
}

// RP-12b：公开模型名精确白名单。只收录产品文档/界面明确展示、Sub-Deck
// 实际支持的上游模型名；匹配只做 trim + 小写归一，不做前缀、provider/
// 或版本分隔推导。未列出的公开模型、自定义模型、公开前缀 + 私有后缀一律
// 按私有名称脱敏；脱敏、C1 审计与等值检查共用本判定。
export const PUBLIC_MODEL_NAMES = Object.freeze([
  'claude-sonnet-5', // public/js/app.js 模型占位符与默认模型
  'claude-sonnet-5-5', // README 模型名称示例
  'deepseek-chat', // README 常见配置 + AI 设置占位符
  'gpt-4.1', // README 模型名称示例
  'gpt-4o', // 产品 AI 模型测试与夹具使用的公开模型名
  'gpt-image-1', // public/js/app.js 图像模型占位符
  'moonshot-v1-8k', // README 常见配置
  'qwen3-tts-flash', // public/js/app.js TTS 模型占位符
]);
const PUBLIC_MODEL_NAME_SET = new Set(PUBLIC_MODEL_NAMES);

/** 公开模型名：trim + 小写归一后与精确白名单完全相等才保留。 */
export function isPublicModelName(value: unknown): boolean {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  return text.length > 0 && PUBLIC_MODEL_NAME_SET.has(text);
}

export function mapModelName(value: unknown, seed: string): string {
  const text = String(value ?? '');
  if (!text) return text;
  if (isPublicModelName(text)) return text;
  return mapName(seed, text.length);
}

export function mapUserAgent(seed: string, original = ''): string {
  const ua = String(original || '');
  let category = 'other';
  if (/mobile|android|iphone|ipad/i.test(ua)) category = 'mobile';
  else if (/bot|spider|crawl/i.test(ua)) category = 'bot';
  else if (/windows|macintosh|linux|mozilla/i.test(ua)) category = 'desktop';
  return `SubDeckFixture/1.0 (${category})`;
}

export function isPrivateHostname(hostname: unknown): boolean {
  const host = String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
  if (/^127\./.test(host)) return true;
  if (host.startsWith('10.')) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
  if (/\.(local|lan|internal|home|corp)$/.test(host)) return true;
  return !host.includes('.');
}

function mapHostname(hostname: unknown, seed: string): string {
  const host = String(hostname || '').replace(/^\[|\]$/g, '');
  if (!host) return 'example.test';
  if (host === '127.0.0.1' || host === '::1') return host;
  const n = Number.parseInt(short(`host:${seed}`, 8), 16) % 254;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return `192.0.2.${n + 1}`;
  }
  if (host.includes(':')) {
    return `2001:db8::${(n + 1).toString(16)}`;
  }
  return `h${n + 1}${ALLOWED_HOST_SUFFIXES[0]}`;
}

/** host 列（host[:port] 或裸 host）脱敏，保留端口。 */
export function sanitizeHost(raw: unknown, seed: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return text;
  const ipv6 = text.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (ipv6) {
    const host = mapHostname(ipv6[1], seed);
    return ipv6[2] ? `[${host}]:${ipv6[2]}` : `[${host}]`;
  }
  const withPort = text.match(/^([^:]+):(\d+)$/);
  if (withPort && !text.includes('::')) {
    return `${mapHostname(withPort[1], seed)}:${withPort[2]}`;
  }
  return mapHostname(text, seed);
}

const SAFE_PATH_SEGMENTS = new Set(SAFE_URL_PATH_SEGMENTS);

function sanitizeSegments(pathname: unknown, seed: string): string {
  const segments = String(pathname || '').split('/');
  return segments
    .map((segment, index) => {
      if (!segment || SAFE_PATH_SEGMENTS.has(segment)) return segment;
      const ext = segment.match(/\.(json|yaml|yml|list|txt|xml|js|css|png|jpg)$/i);
      return `${mapUrlPathSegment(`${seed}:${index}`)}${ext ? ext[0] : ''}`;
    })
    .join('/');
}

/** 供 AI endpoints 等只存路径的字段复用。 */
export function sanitizeApiPath(pathname: unknown, seed: string): string {
  return sanitizeSegments(pathname, seed);
}

// R9：query 键名默认 fail-closed。仅保留明确的公开结构键；未知/私有键名
// 统一按原键名哈希映射为 `qk<8hex>`（同键同映射，保留顺序/重复键结构）。
// 等值检查不把 query 键名当值参与比较。
export const PUBLIC_QUERY_KEYS = new Set([
  // 代理协议结构键
  'type',
  'security',
  'sni',
  'host',
  'hostname',
  'server',
  'servername',
  'add',
  'path',
  'ws-path',
  'ws_path',
  'servicename',
  'service-name',
  'alpn',
  'fp',
  'flow',
  'encryption',
  'mode',
  'network',
  'protocol',
  'level',
  'allowinsecure',
  'insecure',
  'skip-cert-verify',
  'tfo',
  'udp',
  'mptcp',
  'client-fingerprint',
  'obfs',
  'obfs-password',
  'plugin',
  'plugin-opts',
]);

/** query 键名映射：公开键保留，其余按原键名确定性映射为 `qk<8hex>`。 */
export function mapQueryKey(key: unknown): string {
  const text = String(key ?? '');
  if (PUBLIC_QUERY_KEYS.has(text.toLowerCase())) return encodeURIComponent(text);
  return `qk${digest(`query-key:${text}`).slice(0, 8)}`;
}

function sanitizeQuery(search: string, seed: string): string {
  if (!search) return '';
  const params = new URLSearchParams(search);
  const pairs: string[] = [];
  let index = 0;
  for (const [key] of params) {
    pairs.push(`${mapQueryKey(key)}=${mapQueryValue(`${seed}:${key}:${index}`)}`);
    index += 1;
  }
  return pairs.length ? `?${pairs.join('&')}` : '';
}

/** 绝对 URL 脱敏：保留 scheme/端口/路径层级；query 键名默认映射，主机落入允许清单。 */
export function sanitizeUrl(raw: unknown, seed: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return text;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return `https://example.test/fx-${short(seed, 8)}`;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `https://example.test/fx-${short(seed, 8)}`;
  }
  const host = sanitizeHost(parsed.hostname, seed);
  const port = parsed.port ? `:${parsed.port}` : '';
  const path = sanitizeSegments(parsed.pathname, seed);
  const query = sanitizeQuery(parsed.search, seed);
  const hash = parsed.hash ? `#f${short(`${seed}:frag`, 8)}` : '';
  return `${parsed.protocol}//${host}${port}${path}${query}${hash}`;
}

/** 允许 {{name}}/{name} 等模板占位符的 URL 模板脱敏。 */
export function sanitizeUrlTemplate(raw: unknown, seed: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return text;
  const placeholders: string[] = [];
  const shielded = text.replace(/\{\{?[A-Za-z0-9_]+\}?\}/g, (match) => {
    placeholders.push(match);
    return `__PH${placeholders.length - 1}__`;
  });
  const sanitized = sanitizeUrl(shielded, seed).replace(/__PH(\d+)__/g, (_, index) => {
    return placeholders[Number(index)] || '';
  });
  return sanitized;
}

function stripTrailingPunctuation(match: string): { url: string; tail: string } {
  const trailing = match.match(/[.,;:!?)\]}]+$/);
  if (!trailing) return { url: match, tail: '' };
  return { url: match.slice(0, -trailing[0].length), tail: trailing[0] };
}

function sanitizeUrlInText(match: string, seed: string): string {
  const { url, tail } = stripTrailingPunctuation(match);
  return `${sanitizeUrl(url, `${seed}:${url.length}`)}${tail}`;
}

const PROXY_SCHEMES = new Set([
  'ss',
  'ssr',
  'vmess',
  'vless',
  'trojan',
  'hysteria2',
  'hysteria',
  'tuic',
]);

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

function proxyNodeSuffix(seed: string): string {
  return `fixture-node-${short(seed, 10)}`;
}

function formatHostPort(host: unknown, port: unknown): string {
  const text = String(host || '');
  const bracketed = text.startsWith('[') || !text.includes(':') ? text : `[${text}]`;
  return port ? `${bracketed}:${port}` : bracketed;
}

function parseHostPort(text: unknown): { host: string; port: string } {
  const value = String(text || '');
  const bracketed = value.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (bracketed) return { host: bracketed[1], port: bracketed[2] || '' };
  const index = value.lastIndexOf(':');
  if (index > 0 && /^\d+$/.test(value.slice(index + 1))) {
    return { host: value.slice(0, index), port: value.slice(index + 1) };
  }
  return { host: value, port: '' };
}

const PROXY_SAFE_QUERY_KEYS = new Set([
  'allowinsecure',
  'alpn',
  'client-fingerprint',
  'encryption',
  'flow',
  'fp',
  'insecure',
  'level',
  'mode',
  'mptcp',
  'net',
  'network',
  'protocol',
  'security',
  'skip-cert-verify',
  'tfo',
  'type',
  'udp',
]);

function sanitizeProxyQuery(search: unknown, seed: string): string {
  const text = String(search || '');
  if (!text || text === '?') return '';
  const params = new URLSearchParams(text.slice(1));
  const pairs: string[] = [];
  let index = 0;
  for (const [key, value] of params) {
    // R9：键名同样 fail-closed；宿主键/公开协议键保留，其余映射为 qk<8hex>。
    const encodedKey = mapQueryKey(key);
    if (/^(host|hostname|sni|server|servername|add)$/i.test(key) && value) {
      pairs.push(
        `${encodedKey}=${encodeURIComponent(sanitizeHost(value, `${seed}:q:${key}:${index}`))}`,
      );
    } else if (
      /^(true|false|\d{1,3})$/i.test(value) ||
      (PROXY_SAFE_QUERY_KEYS.has(key.toLowerCase()) && /^[A-Za-z0-9._-]{1,32}$/.test(value))
    ) {
      pairs.push(`${encodedKey}=${encodeURIComponent(value)}`);
    } else {
      pairs.push(`${encodedKey}=${mapQueryValue(`${seed}:${key}:${index}`)}`);
    }
    index += 1;
  }
  return pairs.length ? `?${pairs.join('&')}` : '';
}

function sanitizeProxyPath(pathname: unknown, seed: string): string {
  const text = String(pathname || '');
  const index = text.indexOf('?');
  if (index < 0) return sanitizeSegments(text, seed);
  return `${sanitizeSegments(text.slice(0, index), seed)}${sanitizeProxyQuery(text.slice(index), seed)}`;
}

function sanitizeSsPayload(payload: string, seed: string): string {
  const hashIndex = payload.indexOf('#');
  const name = hashIndex >= 0 ? payload.slice(hashIndex + 1) : '';
  let main = hashIndex >= 0 ? payload.slice(0, hashIndex) : payload;
  const queryIndex = main.indexOf('?');
  const query = queryIndex >= 0 ? main.slice(queryIndex) : '';
  main = queryIndex >= 0 ? main.slice(0, queryIndex) : main;
  if (!main.includes('@')) {
    const decoded = tryBase64Decode(main);
    if (!decoded || !decoded.includes('@')) return `ss://${proxyNodeSuffix(seed)}`;
    main = decoded.split('#')[0].split('?')[0];
  }
  const at = main.lastIndexOf('@');
  const hostport = parseHostPort(main.slice(at + 1));
  if (!hostport.host) return `ss://${proxyNodeSuffix(seed)}`;
  const host = sanitizeHost(hostport.host, `${seed}:ss-host`);
  const userinfo = `fixture-userinfo-${short(seed, 8)}`;
  const port = hostport.port || '443';
  const fragment = name ? `#${encodeURIComponent(mapName(`${seed}:ss-name`, name.length))}` : '';
  return `ss://${userinfo}@${formatHostPort(host, port)}${sanitizeProxyQuery(query, seed)}${fragment}`;
}

const VMESS_SAFE_KEYS = ['scy', 'net', 'type', 'tls', 'alpn', 'fp'];

function sanitizeVmessPayload(payload: string, seed: string): string {
  const hashIndex = payload.indexOf('#');
  const raw = hashIndex >= 0 ? payload.slice(0, hashIndex) : payload;
  if (isStrictSentinel(raw)) return `vmess://${raw}`;
  const decoded = tryBase64Decode(raw);
  let node: Record<string, unknown> | null = null;
  if (decoded) {
    try {
      node = JSON.parse(decoded);
    } catch {
      node = null;
    }
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return `vmess://${proxyNodeSuffix(seed)}`;
  }
  const out: Record<string, unknown> = {};
  if (node.v !== undefined) out.v = String(node.v).slice(0, 8);
  out.ps = mapName(`${seed}:ps`, String(node.ps || '').length || 16);
  out.add = sanitizeHost(node.add || 'example.test', `${seed}:add`).replace(/^\[|\]$/g, '');
  out.port = /^\d{1,5}$/.test(String(node.port || '')) ? String(node.port) : '443';
  out.id = mapSecret(`${seed}:id`, 'uuid');
  if (node.aid !== undefined) {
    out.aid = /^\d{1,5}$/.test(String(node.aid)) ? Number(node.aid) : 0;
  }
  for (const key of VMESS_SAFE_KEYS) {
    if (typeof node[key] === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(node[key]))
      out[key] = node[key];
  }
  if (node.host) out.host = sanitizeHost(node.host, `${seed}:host`);
  if (node.sni) out.sni = sanitizeHost(node.sni, `${seed}:sni`).replace(/^\[|\]$/g, '');
  if (node.path) out.path = sanitizeProxyPath(node.path, `${seed}:path`);
  return `vmess://${Buffer.from(JSON.stringify(out), 'utf8').toString('base64')}`;
}

function sanitizeUrlStyleProxy(scheme: string, text: string, seed: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return `${scheme}://${proxyNodeSuffix(seed)}`;
  }
  const host = formatHostPort(sanitizeHost(url.hostname, `${seed}:host`), url.port);
  const userinfo = url.username || url.password ? `fixture-userinfo-${short(seed, 8)}@` : '';
  const path = sanitizeProxyPath(url.pathname || '/', seed);
  const fragment = url.hash
    ? `#${encodeURIComponent(mapName(`${seed}:name`, url.hash.length))}`
    : '';
  return `${scheme}://${userinfo}${host}${path}${sanitizeProxyQuery(url.search, seed)}${fragment}`;
}

/** 代理 URI 节点感知脱敏；非代理 scheme 返回 null。 */
export function sanitizeProxyUri(raw: unknown, seed: string): string | null {
  const text = String(raw ?? '').trim();
  const match = text.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\/([\s\S]*)$/);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  if (!PROXY_SCHEMES.has(scheme)) return null;
  if (scheme === 'ss') return sanitizeSsPayload(match[2], seed);
  if (scheme === 'ssr') {
    return `ssr://${Buffer.from(proxyNodeSuffix(seed), 'utf8').toString('base64')}`;
  }
  if (scheme === 'vmess') return sanitizeVmessPayload(match[2], seed);
  return sanitizeUrlStyleProxy(scheme, text, seed);
}

const IPV6_CANDIDATE_RE =
  /\[[0-9A-Fa-f:.]+\](?::\d+)?|(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){0,6}[0-9A-Fa-f]{0,4}:(?:[0-9A-Fa-f]{1,4}:){0,6}[0-9A-Fa-f]{0,4}(?::\d{1,5})?/g;

function sanitizeIpv6InText(text: string, seed: string): string {
  return text.replace(IPV6_CANDIDATE_RE, (match) => {
    if (!match.includes('::') && (match.match(/:/g) || []).length < 7) return match;
    const bracketed = match.match(/^\[([^\]]+)\](?::(\d+))?$/);
    if (bracketed) {
      const host = mapHostname(bracketed[1], `${seed}:v6:${match.length}`);
      return `[${host}]${bracketed[2] ? `:${bracketed[2]}` : ''}`;
    }
    const withPort = match.match(/^(.*::[0-9A-Fa-f:]*?):(\d{1,5})$/);
    const hostPart = withPort ? withPort[1] : match;
    const mapped = mapHostname(hostPart, `${seed}:v6:${match.length}`);
    return withPort ? `[${mapped}]:${withPort[2]}` : mapped;
  });
}

const UA_TEXT_RE =
  /(Mozilla\/|curl\/|Wget\/|python-requests|okhttp\/|Go-http-client|Clash|sing-box|Surge|Quantumult|Shadowrocket|v2rayN|Stash|Hiddify|Mihomo)/;

function sanitizeUserAgentLines(text: string, seed: string): string {
  return text
    .split(/(\r?\n)/)
    .map((part) => {
      if (!UA_TEXT_RE.test(part)) return part;
      const indent = (part.match(/^\s*/) || [''])[0];
      return `${indent}User-Agent: ${mapUserAgent(seed, part)}`;
    })
    .join('');
}

/** 自由文本脱敏：代理 URI、URL、邮箱、手机号、Bearer/sk-/sdk_、长 hex、IPv4/IPv6、域名、逐行 UA。 */
export function sanitizeText(raw: unknown, seed: string): string {
  let text = String(raw ?? '');
  if (!text) return text;
  text = text.replace(
    /\b(?:ss|ssr|vmess|vless|trojan|hysteria2|hysteria|tuic):\/\/[^\s"'<>`]+/gi,
    (match) => {
      const { url, tail } = stripTrailingPunctuation(match);
      return `${sanitizeProxyUri(url, `${seed}:proxy:${url.length}`) || url}${tail}`;
    },
  );
  text = text.replace(/https?:\/\/[^\s"'<>`]+/gi, (match) => sanitizeUrlInText(match, seed));
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (match) => {
    // R6：只有“严格哨兵 local part + 允许域名”才保留（代理 URI 的 userinfo），
    // 不再用 `fixture-` 子串豁免真实邮箱。
    const at = match.lastIndexOf('@');
    const local = match.slice(0, at);
    const host = match.slice(at + 1).toLowerCase();
    const allowedHost = ALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
    if (allowedHost && isStrictSentinel(local)) return match;
    return mapEmail(`${seed}:${match.length}`);
  });
  text = text.replace(/\b1[3-9]\d{9}\b/g, mapPhone());
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, () =>
    mapSecret(`${seed}:bearer`, 'token'),
  );
  text = text.replace(/\bsk-[A-Za-z0-9_-]{16,}/g, () => mapSecret(`${seed}:sk`, 'api-key'));
  text = text.replace(/\bsdk_[0-9a-f]{8}_[0-9a-f]{16,}/g, () =>
    mapSecret(`${seed}:sdk`, 'mcp-token'),
  );
  text = text.replace(/\b[A-Fa-f0-9]{32,}\b/g, () => mapSecret(`${seed}:hex`, 'hash'));
  text = sanitizeIpv6InText(text, seed);
  text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (match) =>
    mapHostname(match, `${seed}:${match.length}`),
  );
  text = text.replace(/\b(?:[a-z0-9-]+\.)+(?:[a-z]{2,})\b/gi, (match) => {
    if (match.toLowerCase().endsWith(ALLOWED_HOST_SUFFIXES[0])) return match;
    return mapHostname(match, `${seed}:${match.length}`);
  });
  return sanitizeUserAgentLines(text, seed);
}

export function containsSensitiveText(value: unknown): boolean {
  const text = String(value ?? '');
  return (
    /https?:\/\//i.test(text) ||
    /\b(?:ss|ssr|vmess|vless|trojan|hysteria2|hysteria|tuic):\/\//i.test(text) ||
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text) ||
    /\b1[3-9]\d{9}\b/.test(text) ||
    /Bearer\s+/i.test(text) ||
    /\bsk-[A-Za-z0-9_-]{16,}/.test(text) ||
    /\bsdk_[0-9a-f]{8}_[0-9a-f]{16,}/.test(text) ||
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(text) ||
    /\b[A-Fa-f0-9]{32,}\b/.test(text) ||
    /(?:[0-9A-Fa-f]{1,4}:){0,6}[0-9A-Fa-f]{0,4}::/.test(text) ||
    /^\s*(?:password|passwd|uuid|psk|private-key|private_key|token|secret|sni|server|host)\s*:/im.test(
      text,
    )
  );
}
