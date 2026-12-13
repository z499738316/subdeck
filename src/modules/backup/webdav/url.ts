/*
 * WebDAV 地址校验与 SSRF（R11/R12）：
 * - 只接受 https://；拒绝 userinfo/query/fragment/控制字符/超长 URL；
 * - 拒绝 localhost/.local/.internal/.lan 与字面量私网/保留地址；
 * - 每次请求前重新解析 DNS，任一解析结果为私网即拒绝；连接固定到已校验地址。
 * 不复用 tvbox/b3c 带 fake-IP 例外（198.18/15、fdfe:dcba:9876::/48）的 assertSafeUrl。
 */
import dns from 'node:dns';
import net from 'node:net';
import { promisify } from 'node:util';
import { isBlockedHostname, isPrivateIp } from '../../../shared/net-guard.js';

export type LookupOptions = { all: true; verbatim: true };
export type LookupAddress = { address: string; family: number };
export type LookupFn = (host: string, options: LookupOptions) => Promise<LookupAddress[]>;
export type PinnedAddress = { address: string; family: number };
export type BackupUrlReason =
  'scheme' | 'userinfo' | 'query' | 'fragment' | 'length' | 'format' | 'private';
type AddressLike = string | { address?: unknown; family?: unknown };

const lookupAsync = promisify(dns.lookup) as LookupFn;

export const lookupAddresses = (host: string, options: LookupOptions): Promise<LookupAddress[]> =>
  lookupAsync(host, options);

// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
export const MAX_REMOTE_URL_LENGTH = 2048;

export class BackupUrlError extends Error {
  declare reason: BackupUrlReason;

  constructor(reason: BackupUrlReason, message: string) {
    super(message);
    this.name = 'BackupUrlError';
    this.reason = reason;
  }
}

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

/** 校验并归一 WebDAV 目录地址；返回 URL（path 以 / 结尾）。 */
export function validateRemoteUrl(raw: unknown): URL {
  const text = String(raw ?? '');
  if (text.length === 0) throw new BackupUrlError('format', '地址不能为空');
  if (text.length > MAX_REMOTE_URL_LENGTH) throw new BackupUrlError('length', '地址过长');
  if (CONTROL_PATTERN.test(text)) throw new BackupUrlError('format', '地址包含控制字符');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new BackupUrlError('format', '地址格式无效');
  }
  if (url.protocol !== 'https:') throw new BackupUrlError('scheme', '地址需以 https:// 开头');
  if (url.username || url.password) {
    throw new BackupUrlError('userinfo', '地址不能包含用户名或密码');
  }
  if (url.search) throw new BackupUrlError('query', '地址不能带查询参数');
  if (url.hash) throw new BackupUrlError('fragment', '地址不能带片段');
  const host = hostnameOf(url);
  if (!host) throw new BackupUrlError('format', '地址缺少域名');
  if (isBlockedHostname(host)) {
    throw new BackupUrlError('private', '地址需为公网 HTTPS 目标');
  }
  if (net.isIP(host) && isPrivateIp(host)) {
    throw new BackupUrlError('private', '地址需为公网 HTTPS 目标');
  }
  if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`;
  if (url.pathname.length > MAX_REMOTE_URL_LENGTH) {
    throw new BackupUrlError('length', '地址过长');
  }
  return url;
}

/** 公网可路由校验：空结果/任一私网/保留/链路本地/CGNAT/元数据地址都拒绝。 */
export function assertPublicAddresses(addresses: unknown): unknown[] {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new BackupUrlError('private', '无法解析目标域名');
  }
  const list: unknown[] = addresses;
  for (const item of list) {
    const address =
      typeof item === 'string' ? item : (item as { address?: unknown } | null | undefined)?.address;
    if (!address || isPrivateIp(address)) {
      throw new BackupUrlError('private', '地址需为公网 HTTPS 目标');
    }
  }
  return list;
}

/**
 * 解析并固定连接地址：字面量 IP 直接校验；域名每次请求前全量解析并校验。
 */
export async function pinAddress(
  url: URL,
  { lookup = lookupAsync }: { lookup?: LookupFn } = {},
): Promise<PinnedAddress> {
  const host = hostnameOf(url);
  const literal = net.isIP(host);
  if (literal) {
    if (isPrivateIp(host)) throw new BackupUrlError('private', '地址需为公网 HTTPS 目标');
    return { address: host, family: literal };
  }
  let addresses: unknown;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new BackupUrlError('private', '无法解析目标域名');
  }
  const safe = assertPublicAddresses(addresses);
  const first = safe[0] as AddressLike | null | undefined;
  const address = (
    typeof first === 'string' ? first : (first as { address?: unknown } | null | undefined)?.address
  ) as string;
  const family =
    typeof first === 'string'
      ? net.isIP(first)
      : Number((first as { family?: unknown })?.family) || 0;
  return { address, family };
}

/** 同源判断：协议 + 主机 + 端口。 */
export function sameOrigin(left: URL, right: URL): boolean {
  return left.origin === right.origin;
}

/** 由目录 URL 与单层文件名拼出对象 URL，拒绝任何路径分隔符。 */
export function objectUrl(dirUrl: URL, name: unknown): URL {
  const text = String(name ?? '');
  if (!text || text.includes('/') || text.includes('\\') || text.includes('..')) {
    throw new BackupUrlError('format', '对象名非法');
  }
  return new URL(text, dirUrl);
}
