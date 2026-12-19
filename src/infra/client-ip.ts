import { timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import ipaddr from 'ipaddr.js';
import proxyaddr from 'proxy-addr';

/*
 * 既有运行期事实：server.js/proxy-socket 会在连接对象上写一个 symbol 标记。
 * net.Socket 没有索引签名，这里以纯类型声明补上 symbol 读取能力（不 emit、不改运行期）。
 */
declare module 'node:net' {
  interface Socket {
    [key: symbol]: unknown;
  }
}

const STRICT_IPV4 =
  /^(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/;

function parseStrictIpv4(value: string): ipaddr.IPv4 | null {
  if (!STRICT_IPV4.test(value)) return null;
  const octets = value.split('.').map(Number);
  if (octets.some((part) => part > 255)) return null;
  try {
    return ipaddr.IPv4.parse(value);
  } catch {
    return null;
  }
}

/**
 * 去掉 IPv4-mapped IPv6 前缀、方括号、端口和 zone id，保留合法规范 IP。
 * 地址解析与规范化由 ipaddr.js 完成；非规范 IPv4/带 zone 输入 fail-closed。
 */
function normalizeIp(value: unknown): string {
  let text = String(value || '').trim();
  if (!text) return '';
  // 部分代理会在 XFF 中追加 ip:port 或 [ipv6]:port。
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(text)) {
    text = text.slice(0, text.lastIndexOf(':'));
  } else if (/^\[[0-9a-fA-F:.]+\]:\d{1,5}$/.test(text)) {
    text = text.slice(1, text.lastIndexOf(']'));
  }
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  const v4 = parseStrictIpv4(text);
  if (v4) return v4.toString();
  if (!text.includes(':')) return '';
  try {
    const v6 = ipaddr.IPv6.parse(text);
    if (v6.zoneId) return '';
    return v6.isIPv4MappedAddress() ? v6.toIPv4Address().toString() : v6.toString();
  } catch {
    return '';
  }
}

/** 可信代理主机名的刷新间隔。 */
export const TRUST_PROXY_HOST_REFRESH_MS = 30_000;

/**
 * 由 server.js 标记的、来自 PROXY_SOCKET 的连接。
 * 只有这种连接才被结构性地视为反向代理；TCP 直连（包括 nginx 自己发起的
 * 调用）不会仅因为来源地址是 nginx 就信任其 X-Forwarded-For。
 */
export const TRUSTED_PROXY_SOCKET = Symbol('subdeck.trustedProxySocket');

/**
 * 反向代理通道的共享密钥请求头。
 *
 * 设置 `PROXY_SECRET` 后，携带正确密钥的请求被视为来自反向代理通道，
 * 允许解析 `X-Forwarded-For`。密钥由 nginx 用 `proxy_set_header` 覆盖写入，
 * 客户端自带的同名头会被替换；不配置 `PROXY_SECRET` 时该头完全被忽略。
 */
export const PROXY_SECRET_HEADER = 'x-subdeck-proxy-token';

/** 请求 seam：只读取 headers 与 socket 既有字段。 */
interface NodeRequestLike {
  socket?: { remoteAddress?: string; encrypted?: unknown; [key: symbol]: unknown } | null;
  connection?: { remoteAddress?: string };
  headers?: Record<string, string | string[] | undefined>;
}

interface ProxySecretRequest {
  headers?: Record<string, string | string[] | undefined>;
}

/**
 * 常量时间比较请求头与配置的共享密钥，避免按字节泄露密钥。
 */
function matchesProxySecret(req: ProxySecretRequest | null | undefined, secret: unknown): boolean {
  const expected = String(secret || '');
  if (!expected) return false;
  const raw = req?.headers?.[PROXY_SECRET_HEADER];
  const supplied = Array.isArray(raw) ? raw[0] : raw;
  if (typeof supplied !== 'string' || !supplied) return false;
  const actual = Buffer.from(supplied, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

type TrustMatcher = (address: string) => boolean;

/**
 * TRUST_PROXY 中主机名的解析结果：hostname -> 地址列表。
 * 由 refreshTrustProxyHosts() 维护，buildTrustMatcher() 只读取缓存。
 */
const hostAddresses = new Map<string, string[]>();
let hostAddressesVersion = 0;
let cachedTrustValue: string | undefined;
let cachedTrustMatcher: TrustMatcher | null | undefined;

function splitTrustEntries(value: unknown): string[] {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

type TrustEntry =
  | { kind: 'host'; host: string }
  | { kind: 'invalid' }
  | { kind: 'address'; address: string; family: 'ipv4' | 'ipv6' }
  | { kind: 'subnet'; address: string; prefix: number; family: 'ipv4' | 'ipv6' };

function ipFamilyOf(address: string): 'ipv4' | 'ipv6' | null {
  if (parseStrictIpv4(address)) return 'ipv4';
  if (address.includes(':') && normalizeIp(address) === address) return 'ipv6';
  return null;
}

/**
 * 解析单个信任条目，返回 address / subnet / host / invalid。
 */
function parseTrustEntry(item: string): TrustEntry {
  const slash = item.indexOf('/');
  const rawAddress = slash === -1 ? item : item.slice(0, slash);
  const address = normalizeIp(rawAddress);
  const family = ipFamilyOf(address);
  if (!family) {
    // 不带斜杠的非法 IP 可能是主机名（例如 Docker 容器名 nginx）。
    return slash === -1 ? { kind: 'host', host: item } : { kind: 'invalid' };
  }
  if (slash === -1) return { kind: 'address', address, family };
  const prefix = Number(item.slice(slash + 1));
  const max = family === 'ipv6' ? 128 : 32;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return { kind: 'invalid' };
  return { kind: 'subnet', address, prefix, family };
}

interface TrustedHostLookup {
  (host: string, options: { all: true; verbatim: true }): Promise<Array<{ address: string }>>;
}

interface RefreshTrustOptions {
  lookup?: TrustedHostLookup;
}

/**
 * 解析 TRUST_PROXY 中的主机名并刷新缓存。
 *
 * Docker 部署里直接写容器名（如 `nginx`）比写容器 IP 稳定：容器重建后
 * Docker DNS 会给出新地址。服务启动时调用一次，之后定期调用即可跟随变化。
 * 解析失败的主机名会被移除，避免继续信任可能已经分配给其他容器的旧地址。
 */
export async function refreshTrustProxyHosts(
  value: unknown = process.env.TRUST_PROXY,
  { lookup = dns.promises.lookup }: RefreshTrustOptions = {},
): Promise<{ hosts: string[]; unresolved: string[] }> {
  const hosts = new Set<string>();
  for (const item of splitTrustEntries(value)) {
    const entry = parseTrustEntry(item);
    if (entry.kind === 'host') hosts.add(entry.host);
  }

  let changed = false;
  for (const host of [...hostAddresses.keys()]) {
    if (!hosts.has(host)) {
      hostAddresses.delete(host);
      changed = true;
    }
  }

  const unresolved: string[] = [];
  await Promise.all(
    [...hosts].map(async (host) => {
      let addresses: string[] = [];
      try {
        const result = await lookup(host, { all: true, verbatim: true });
        const list = Array.isArray(result) ? result : [result];
        addresses = [
          ...new Set(list.map((entry) => normalizeIp(entry?.address)).filter(Boolean)),
        ].sort();
      } catch {
        unresolved.push(host);
      }
      const previous = hostAddresses.get(host) || [];
      const same =
        previous.length === addresses.length &&
        previous.every((address, index) => address === addresses[index]);
      if (!same) changed = true;
      if (addresses.length) hostAddresses.set(host, addresses);
      else hostAddresses.delete(host);
    }),
  );
  unresolved.sort();

  if (changed) {
    hostAddressesVersion += 1;
    cachedTrustValue = undefined;
    cachedTrustMatcher = undefined;
  }
  return { hosts: [...hosts], unresolved };
}

/**
 * 把 `TRUST_PROXY` 解析成基于 proxy-addr 的信任匹配函数；空值或非法值表示不信任任何代理。
 * 主机名缓存来自 refreshTrustProxyHosts()；IPv4/IPv6/CIDR 由 proxy-addr.compile 匹配。
 */
function buildTrustMatcher(value: unknown): TrustMatcher | null {
  const key = `${String(value || '')}|${hostAddressesVersion}`;
  if (key === cachedTrustValue && cachedTrustMatcher !== undefined) return cachedTrustMatcher;
  const rules: string[] = [];
  let trustAnyV4 = false;
  let trustAnyV6 = false;
  for (const item of splitTrustEntries(value)) {
    const entry = parseTrustEntry(item);
    if (entry.kind === 'address') {
      rules.push(entry.address);
    } else if (entry.kind === 'subnet') {
      if (entry.prefix === 0) {
        if (entry.family === 'ipv4') trustAnyV4 = true;
        else trustAnyV6 = true;
      } else {
        rules.push(`${entry.address}/${entry.prefix}`);
      }
    } else if (entry.kind === 'host') {
      for (const address of hostAddresses.get(entry.host) || []) rules.push(address);
    }
  }
  let matcher: TrustMatcher | null = null;
  if (rules.length) {
    try {
      const compiled = proxyaddr.compile(rules);
      matcher = (address: string) => Boolean(compiled(address, 0));
    } catch {
      matcher = null;
    }
  }
  if (trustAnyV4 || trustAnyV6) {
    const base = matcher;
    matcher = (address: string) => {
      const family = ipFamilyOf(address);
      if (family === 'ipv4' && trustAnyV4) return true;
      if (family === 'ipv6' && trustAnyV6) return true;
      return base ? base(address) : false;
    };
  }
  cachedTrustValue = key;
  cachedTrustMatcher = matcher;
  return cachedTrustMatcher;
}

function isTrusted(matcher: TrustMatcher | null | undefined, address: string): boolean {
  if (!matcher || !address) return false;
  try {
    return matcher(address);
  } catch {
    return false;
  }
}

interface TrustOptions {
  trustProxy?: string;
  proxySecret?: string;
}

/**
 * 判断请求是否来自可信反向代理通道（与 resolveClientIp 使用同一套语义）。
 *
 * 只有可信代理发来的 `X-Forwarded-*` 才允许采信；普通直连一律忽略。
 */
export function isTrustedProxyRequest(
  req: NodeRequestLike | null | undefined,
  {
    trustProxy = process.env.TRUST_PROXY,
    proxySecret = process.env.PROXY_SECRET,
  }: TrustOptions = {},
): boolean {
  const socketIp = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '');
  if (req?.socket?.[TRUSTED_PROXY_SOCKET]) return true;
  if (matchesProxySecret(req, proxySecret)) return true;
  const matcher = buildTrustMatcher(trustProxy);
  return Boolean(matcher && socketIp && isTrusted(matcher, socketIp));
}

/**
 * 已确认来自可信代理通道时解析客户端地址：
 * XFF 从右向左取第一个不在信任列表里的地址；不可解析项失败关闭；
 * 无 XFF 时回退 X-Real-IP，再回退 socket 地址。
 */
function forwardedClientIp(
  req: NodeRequestLike | null | undefined,
  socketIp: string,
  matcher: TrustMatcher | null | undefined,
): string {
  const forwarded = String(req?.headers?.['x-forwarded-for'] || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (let index = forwarded.length - 1; index >= 0; index -= 1) {
    const address = normalizeIp(forwarded[index]);
    if (!address) {
      // 链中出现无法解析的条目时无法确认右侧地址，失败关闭：
      // 宁可记录代理地址，也不把左侧可伪造的值当成客户端。
      return socketIp || 'unknown';
    }
    if (!isTrusted(matcher, address)) return address;
  }
  if (forwarded.length) return normalizeIp(forwarded[0]) || socketIp || 'unknown';

  const realIp = normalizeIp(req?.headers?.['x-real-ip'] || '');
  return realIp || socketIp || 'unknown';
}

/**
 * 解析真实客户端 IP。
 *
 * 默认不信任 `X-Forwarded-For`：只有直连对端在 `TRUST_PROXY` 列表中时，
 * 才从右向左取第一个不在信任列表里的地址。这样客户端伪造的 XFF 首值
 * 不会绕过登录限流，也不会污染审计和访问日志。
 *
 * `TRUST_PROXY` 支持 IP、CIDR 和主机名。主机名由 refreshTrustProxyHosts()
 * 定期解析，未解析的主机名不会信任任何地址。
 *
 * 通过 `PROXY_SOCKET` 接入的请求由 server.js 在连接上标记
 * `TRUSTED_PROXY_SOCKET`，不需要把 nginx 写进 `TRUST_PROXY`；这样 nginx
 * 或其他容器直接走 TCP 调用 Sub-Deck 时，其 X-Forwarded-For 不会被采信。
 *
 * 不使用 Unix socket 时，可配置 `PROXY_SECRET` 并让 nginx 通过
 * `X-Subdeck-Proxy-Token` 携带同一密钥；密钥匹配的请求同样被视为代理通道。
 * 密钥只是“请求确实经过反向代理”的凭据，不会写入日志，也不会转发给上游。
 */
export function resolveClientIp(
  req: NodeRequestLike | null | undefined,
  {
    trustProxy = process.env.TRUST_PROXY,
    proxySecret = process.env.PROXY_SECRET,
  }: TrustOptions = {},
): string {
  const socketIp = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '');
  const trustedSocket = Boolean(req?.socket?.[TRUSTED_PROXY_SOCKET]);
  const trustedSecret = matchesProxySecret(req, proxySecret);
  const matcher = buildTrustMatcher(trustProxy);
  if (
    !trustedSocket &&
    !trustedSecret &&
    (!matcher || !socketIp || !isTrusted(matcher, socketIp))
  ) {
    return socketIp || 'unknown';
  }
  return forwardedClientIp(req, socketIp, matcher);
}
