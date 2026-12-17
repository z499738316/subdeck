// 发布版本一致性校验的公开地址/SSRF 防护：与 src/shared/net-guard.ts 同一组规则
// （禁止私网、回环、链路本地、CGNAT、多播、保留段、云元数据、IPv6 与内嵌 IPv4），
// 并校验 API base 与 DNS 解析结果均为公网地址。纯函数 + 可注入 DNS lookup，便于测试。
import dns from 'node:dns';
import net from 'node:net';

export class QueryError extends Error {
  kind: 'missing' | 'unavailable';

  constructor(kind: 'missing' | 'unavailable', message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface LookupAddressLike {
  address?: unknown;
  family?: unknown;
}

export type LookupLike = (hostname: string) => Promise<unknown>;

export const defaultLookup: LookupLike = (hostname) =>
  dns.promises.lookup(hostname, { all: true, verbatim: true });

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127 || code === 0x85 || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

function normalizeHostname(value: unknown): string {
  let host = String(value ?? '')
    .trim()
    .toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host.replace(/\.+$/, '');
}

function parseIpv4(value: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  if (match.slice(1).some((part) => part.length > 1 && part.startsWith('0'))) return null;
  return parts;
}

function parseGroups(part: string): number[] | null {
  if (!part) return [];
  const groups: number[] = [];
  for (const item of part.split(':')) {
    if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
    groups.push(Number.parseInt(item, 16));
  }
  return groups;
}

function parseIpv6(value: string): number[] | null {
  let text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!text || text.includes('%')) return null;
  const v4Tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4Tail) {
    const v4 = parseIpv4(v4Tail[2]);
    if (!v4) return null;
    text = `${v4Tail[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  if (text.includes('.')) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = parseGroups(halves[0]);
  const tail = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  if (head.length + tail.length > 7) return null;
  return [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail];
}

function extractEmbeddedIpv4(groups: number[]): string[] {
  const found: string[] = [];
  const push = (hi: number, lo: number): void => {
    const ip = `${(hi >>> 8) & 255}.${hi & 255}.${(lo >>> 8) & 255}.${lo & 255}`;
    if (!found.includes(ip)) found.push(ip);
  };
  const firstFiveZero = groups.slice(0, 5).every((item) => item === 0);
  if (firstFiveZero && groups[5] === 0xffff) push(groups[6], groups[7]);
  if (firstFiveZero && groups[5] !== 0xffff) push(groups[6], groups[7]);
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((x) => x === 0)) {
    push(groups[6], groups[7]);
  }
  if (groups[0] === 0x2002) push(groups[1], groups[2]);
  if (groups[0] === 0x2001 && groups[1] === 0) {
    push(groups[2], groups[3]);
    push(~groups[6] & 0xffff, ~groups[7] & 0xffff);
    push(groups[6], groups[7]);
  }
  return found;
}

function isPrivateIpv4(parts: number[]): boolean {
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(value: string): boolean {
  const groups = parseIpv6(value);
  if (!groups) return true;
  if (groups.every((item) => item === 0)) return true;
  if (groups.slice(0, 7).every((item) => item === 0) && groups[7] === 1) return true;
  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xffc0) === 0xfec0) return true;
  if ((first & 0xff00) === 0xff00) return true;
  if (first === 0x2001 && groups[1] === 0x0db8) return true;
  if (
    first === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups.slice(2, 7).every((item) => item === 0) &&
    groups[7] === 0x0254
  ) {
    return true;
  }
  return extractEmbeddedIpv4(groups).some((address) => {
    const parts = parseIpv4(address);
    return parts ? isPrivateIpv4(parts) : true;
  });
}

/** 私网/保留/回环/元数据/链路本地/多播地址判定（含 IPv6 与内嵌 IPv4）。 */
export function isPrivateIpAddress(address: unknown): boolean {
  const value = String(address ?? '')
    .trim()
    .toLowerCase();
  if (!value) return true;
  if (net.isIPv4(value)) {
    const parts = parseIpv4(value);
    return parts ? isPrivateIpv4(parts) : true;
  }
  if (net.isIPv6(value)) return isPrivateIpv6(value);
  return true;
}

export function isBlockedHostname(value: unknown): boolean {
  const host = normalizeHostname(value);
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  if (net.isIP(host) === 0) {
    if (!host.includes('.')) return true;
    if (host.split('.').some((label) => !label || label.length > 63)) return true;
  }
  return false;
}

function privateHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (isBlockedHostname(host)) return true;
  return net.isIP(host) > 0 ? isPrivateIpAddress(host) : false;
}

export function validateApiBase(base: string): string {
  if (
    typeof base !== 'string' ||
    !base ||
    base.length > 2048 ||
    hasControlChars(base) ||
    /\s/.test(base)
  ) {
    throw new Error('API 地址格式非法');
  }
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error('API 地址格式非法');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    privateHost(url.hostname)
  ) {
    throw new Error('API 地址必须是公开 https:// 地址（无凭据、查询或片段）');
  }
  return base.replace(/\/+$/, '');
}

export async function assertPublicResolution(
  hostname: string,
  lookupImpl: LookupLike,
): Promise<void> {
  const host = normalizeHostname(hostname);
  if (net.isIP(host) > 0) {
    if (isPrivateIpAddress(host)) throw new QueryError('unavailable', '目标地址不是公网地址');
    return;
  }
  let addresses: unknown;
  try {
    addresses = await lookupImpl(host);
  } catch {
    throw new QueryError('unavailable', '域名解析失败');
  }
  const list = Array.isArray(addresses) ? addresses : addresses ? [addresses] : [];
  if (!list.length) throw new QueryError('unavailable', '域名解析无结果');
  for (const item of list) {
    const address =
      typeof item === 'string' ? item : (item as LookupAddressLike | null | undefined)?.address;
    if (typeof address !== 'string' || !address || isPrivateIpAddress(address)) {
      throw new QueryError('unavailable', '目标地址不是公网地址');
    }
  }
}
