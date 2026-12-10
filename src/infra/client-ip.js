import { timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';

/**
 * 去掉 IPv4-mapped IPv6 前缀、方括号、端口和 zone id，保留合法 IP。
 * @param {unknown} value
 * @returns {string}
 */
function normalizeIp(value) {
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
  if (/^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/i.test(text)) text = text.slice(7);
  return net.isIP(text) ? text : '';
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

/**
 * 常量时间比较请求头与配置的共享密钥，避免按字节泄露密钥。
 * @param {{ headers?: Record<string, string | string[] | undefined> }} req
 * @param {unknown} secret
 * @returns {boolean}
 */
function matchesProxySecret(req, secret) {
  const expected = String(secret || '');
  if (!expected) return false;
  const raw = req?.headers?.[PROXY_SECRET_HEADER];
  const supplied = Array.isArray(raw) ? raw[0] : raw;
  if (typeof supplied !== 'string' || !supplied) return false;
  const actual = Buffer.from(supplied, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/**
 * 可信代理地址集（net.BlockList 的只读结构类型）；用结构类型表达，避免 JSDoc 里出现
 * `import(...)` 被静态导入图扫描误判为动态 import。
 * @typedef {{ check: (address: string, version: 'ipv4' | 'ipv6') => boolean }} TrustBlockList
 */

/**
 * TRUST_PROXY 中主机名的解析结果：hostname -> 地址列表。
 * 由 refreshTrustProxyHosts() 维护，buildTrustList() 只读取缓存。
 * @type {Map<string, string[]>}
 */
const hostAddresses = new Map();
let hostAddressesVersion = 0;
/** @type {string | undefined} */
let cachedTrustValue;
/** @type {TrustBlockList | null | undefined} */
let cachedTrustList;

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function splitTrustEntries(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 解析单个信任条目，返回 address / subnet / host / invalid。
 * @param {string} item
 * @returns {{ kind: 'host', host: string } | { kind: 'invalid' } |
 *   { kind: 'address', address: string, family: 'ipv4' | 'ipv6' } |
 *   { kind: 'subnet', address: string, prefix: number, family: 'ipv4' | 'ipv6' }}
 */
function parseTrustEntry(item) {
  const slash = item.indexOf('/');
  const rawAddress = slash === -1 ? item : item.slice(0, slash);
  const address = normalizeIp(rawAddress);
  const version = net.isIP(address);
  if (!version) {
    // 不带斜杠的非法 IP 可能是主机名（例如 Docker 容器名 nginx）。
    return slash === -1 ? { kind: 'host', host: item } : { kind: 'invalid' };
  }
  if (slash === -1) {
    return { kind: 'address', address, family: version === 6 ? 'ipv6' : 'ipv4' };
  }
  const prefix = Number(item.slice(slash + 1));
  const max = version === 6 ? 128 : 32;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return { kind: 'invalid' };
  return { kind: 'subnet', address, prefix, family: version === 6 ? 'ipv6' : 'ipv4' };
}

/**
 * 解析 TRUST_PROXY 中的主机名并刷新缓存。
 *
 * Docker 部署里直接写容器名（如 `nginx`）比写容器 IP 稳定：容器重建后
 * Docker DNS 会给出新地址。服务启动时调用一次，之后定期调用即可跟随变化。
 * 解析失败的主机名会被移除，避免继续信任可能已经分配给其他容器的旧地址。
 *
 * @param {string} [value]
 * @param {{ lookup?: (host: string, options: { all: true, verbatim: true }) =>
 *   Promise<Array<{ address: string }>> }} [options]
 * @returns {Promise<{ hosts: string[], unresolved: string[] }>}
 */
export async function refreshTrustProxyHosts(
  value = process.env.TRUST_PROXY,
  { lookup = dns.promises.lookup } = {},
) {
  const hosts = new Set();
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

  /** @type {string[]} */
  const unresolved = [];
  await Promise.all(
    [...hosts].map(async (host) => {
      /** @type {string[]} */
      let addresses = [];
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
    cachedTrustList = undefined;
  }
  return { hosts: [...hosts], unresolved };
}

/**
 * 把 `TRUST_PROXY` 解析成 BlockList；空值或非法值表示不信任任何代理。
 * @param {unknown} value
 * @returns {TrustBlockList | null}
 */
function buildTrustList(value) {
  const key = `${String(value || '')}|${hostAddressesVersion}`;
  if (key === cachedTrustValue) return cachedTrustList;
  const list = new net.BlockList();
  let count = 0;
  for (const item of splitTrustEntries(value)) {
    const entry = parseTrustEntry(item);
    if (entry.kind === 'address') {
      list.addAddress(entry.address, entry.family);
      count += 1;
    } else if (entry.kind === 'subnet') {
      list.addSubnet(entry.address, entry.prefix, entry.family);
      count += 1;
    } else if (entry.kind === 'host') {
      for (const address of hostAddresses.get(entry.host) || []) {
        list.addAddress(address, net.isIP(address) === 6 ? 'ipv6' : 'ipv4');
        count += 1;
      }
    }
  }
  cachedTrustValue = key;
  cachedTrustList = count ? list : null;
  return cachedTrustList;
}

/**
 * @param {TrustBlockList | null | undefined} list
 * @param {string} address
 * @returns {boolean}
 */
function isTrusted(list, address) {
  if (!list || !address) return false;
  const version = net.isIP(address);
  if (!version) return false;
  return list.check(address, version === 6 ? 'ipv6' : 'ipv4');
}

/**
 * @typedef {{ socket?: { remoteAddress?: string, [key: symbol]: unknown },
 *   connection?: { remoteAddress?: string },
 *   headers?: Record<string, string | string[] | undefined> }} NodeRequestLike
 */

/**
 * 判断请求是否来自可信反向代理通道（与 resolveClientIp 使用同一套语义）。
 *
 * 只有可信代理发来的 `X-Forwarded-*` 才允许采信；普通直连一律忽略。
 * @param {NodeRequestLike} req
 * @param {{ trustProxy?: string, proxySecret?: string }} [options]
 * @returns {boolean}
 */
export function isTrustedProxyRequest(
  req,
  { trustProxy = process.env.TRUST_PROXY, proxySecret = process.env.PROXY_SECRET } = {},
) {
  const socketIp = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '');
  if (req?.socket?.[TRUSTED_PROXY_SOCKET]) return true;
  if (matchesProxySecret(req, proxySecret)) return true;
  const list = buildTrustList(trustProxy);
  return Boolean(list && socketIp && isTrusted(list, socketIp));
}

/**
 * 已确认来自可信代理通道时解析客户端地址：
 * XFF 从右向左取第一个不在信任列表里的地址；不可解析项失败关闭；
 * 无 XFF 时回退 X-Real-IP，再回退 socket 地址。
 * @param {NodeRequestLike} req
 * @param {string} socketIp
 * @param {TrustBlockList | null | undefined} list
 * @returns {string}
 */
function forwardedClientIp(req, socketIp, list) {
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
    if (!isTrusted(list, address)) return address;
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
 *
 * @param {NodeRequestLike} req
 * @param {{ trustProxy?: string, proxySecret?: string }} [options]
 * @returns {string}
 */
export function resolveClientIp(
  req,
  { trustProxy = process.env.TRUST_PROXY, proxySecret = process.env.PROXY_SECRET } = {},
) {
  const socketIp = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '');
  const trustedSocket = Boolean(req?.socket?.[TRUSTED_PROXY_SOCKET]);
  const trustedSecret = matchesProxySecret(req, proxySecret);
  const list = buildTrustList(trustProxy);
  if (!trustedSocket && !trustedSecret && (!list || !socketIp || !isTrusted(list, socketIp))) {
    return socketIp || 'unknown';
  }
  return forwardedClientIp(req, socketIp, list);
}
