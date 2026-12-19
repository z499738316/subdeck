// 本地/内网地址判定纯函数：tvbox 拉源 SSRF 防护、模板 URL 校验与 MCP 等共用。
// 地址解析/规范化/分类统一由 ipaddr.js 完成（薄策略层保留严格输入形态、内嵌 IPv4 与遗留边界）。
// 不得反向 import 领域模块（避免导入环）。
import ipaddr from 'ipaddr.js';

type IPv4 = ipaddr.IPv4;
type IPv6 = ipaddr.IPv6;
type Cidr4 = [IPv4, number];
type Cidr6 = [IPv6, number];

const STRICT_IPV4 =
  /^(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/;
const PRIVATE_IPV4_RANGES = new Set([
  'unspecified',
  'broadcast',
  'multicast',
  'linkLocal',
  'loopback',
  'carrierGradeNat',
  'private',
  'reserved',
]);
const FAKE_IPV4: Cidr4 = ipaddr.parseCIDR('198.18.0.0/15') as Cidr4;
const FAKE_IPV6: Cidr6 = ipaddr.parseCIDR('fdfe:dcba:9876::/48') as Cidr6;

/**
 * 取 URL 主机名并转小写；解析失败返回空串（S6-Opt-5 D7 单副本）。
 */
export function safeHost(value: unknown): string {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isBlockedHostname(value: unknown): boolean {
  // 先归一化（去空白/方括号/全部尾点/小写），避免 localhost.、x.local. 等绕过。
  const host = normalizeHostname(value);
  return (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan')
  );
}

/**
 * 归一化主机名：去首尾空白、去方括号、转小写、去掉所有尾部点。
 */
export function normalizeHostname(value: unknown): string {
  let host = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '');
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1).replace(/\.+$/, '');
  }
  return host;
}

function parseStrictIpv4(value: string): IPv4 | null {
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
 * IPv4 点分十进制解析；严格规范四位十进制，拒绝前导零/十六进制/缩写等歧义写法。
 */
export function parseIpv4(value: unknown): number | null {
  const parsed = parseStrictIpv4(String(value ?? ''));
  if (!parsed) return null;
  const [a, b, c, d] = parsed.octets;
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

/** 严格解析 IP 字面量并返回地址族；非规范形态返回 0（fail-closed）。 */
export function ipFamily(value: unknown): 0 | 4 | 6 {
  const text = String(value ?? '');
  if (parseStrictIpv4(text)) return 4;
  if (parseIpv6(text)) return 6;
  return 0;
}

/**
 * IPv6 解析为 8 个 16 位分组；支持 `::` 压缩与内嵌 IPv4，拒绝 zone id 与歧义 IPv4 写法。
 */
export function parseIpv6(value: unknown): number[] | null {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!text || text.includes('%')) return null;
  const v4Tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4Tail) {
    if (!parseStrictIpv4(v4Tail[2])) return null;
  } else if (text.includes('.')) {
    return null;
  }
  if (!text.includes(':')) return null;
  let addr: IPv6;
  try {
    addr = ipaddr.IPv6.parse(text);
  } catch {
    return null;
  }
  if (addr.zoneId) return null;
  const bytes = addr.toByteArray();
  const groups: number[] = [];
  for (let index = 0; index < 16; index += 2) {
    groups.push((bytes[index] << 8) | bytes[index + 1]);
  }
  return groups;
}

function ipv6FromGroups(groups: ReadonlyArray<number>): IPv6 | null {
  if (groups.length !== 8) return null;
  if (groups.some((item) => !Number.isInteger(item) || item < 0 || item > 0xffff)) return null;
  try {
    return new ipaddr.IPv6([...groups]);
  } catch {
    return null;
  }
}

/**
 * RFC 6052 NAT64 嵌入位布局：按前缀长度返回内嵌 IPv4 的高/低 16 位。
 * 仅用于显式已知前缀（/96 与 /48）；未知转换前缀在调用侧 fail-closed。
 */
function nat64Embedded(groups: ReadonlyArray<number>, prefixLen: number): [number, number] | null {
  switch (prefixLen) {
    case 32:
      return [groups[2], groups[3]];
    case 40:
      return [
        ((groups[2] & 0x00ff) << 8) | ((groups[3] >>> 8) & 0x00ff),
        ((groups[3] & 0x00ff) << 8) | (groups[4] & 0x00ff),
      ];
    case 48:
      // RFC 6052 /48：bits 48-63 = IPv4 高 16 位；bits 64-71 = u；bits 72-87 = IPv4 低 16 位。
      return [groups[3], ((groups[4] & 0x00ff) << 8) | ((groups[5] >>> 8) & 0x00ff)];
    case 56:
      return [((groups[3] & 0x00ff) << 8) | (groups[4] & 0x00ff), groups[5]];
    case 64:
      return [
        ((groups[4] & 0x00ff) << 8) | ((groups[5] >>> 8) & 0x00ff),
        ((groups[5] & 0x00ff) << 8) | ((groups[6] >>> 8) & 0x00ff),
      ];
    case 96:
      return [groups[6], groups[7]];
    default:
      return null;
  }
}

/** NAT64 前缀是否显式已知：64:ff9b::/96（RFC 6052 知名前缀）与 64:ff9b:1::/48（RFC 8215）。 */
export function isKnownNat64Prefix(groups: ReadonlyArray<number>): boolean {
  if (groups.length !== 8) return false;
  if (groups[0] !== 0x0064 || groups[1] !== 0xff9b) return false;
  const is96 = groups.slice(2, 6).every((item) => item === 0);
  const is48 = groups[2] === 0x0001;
  return is96 || is48;
}

/**
 * 提取 IPv6 中内嵌的 IPv4（mapped / compatible / translated / NAT64 / 6to4 / Teredo / ISATAP），
 * 返回去重点分地址。NAT64 仅按 RFC 6052 /96 与 RFC 8215 /48 精确提取；其余 64:ff9b::/32
 * 子前缀 fail-closed 按所有合法前缀长度的候选布局提取（宁可误判内网/元数据）。
 */
export function extractEmbeddedIpv4(groups: ReadonlyArray<number>): string[] {
  const found: string[] = [];
  const addr = ipv6FromGroups(groups);
  if (!addr) return found;
  const range = addr.range();
  const push = (hi: number, lo: number): void => {
    const ip = `${(hi >>> 8) & 255}.${hi & 255}.${(lo >>> 8) & 255}.${lo & 255}`;
    if (!found.includes(ip)) found.push(ip);
  };
  const firstFiveZero = groups.slice(0, 5).every((item) => item === 0);
  const firstFourZero = groups.slice(0, 4).every((item) => item === 0);
  // IPv4-mapped ::ffff:0:0/96（ipaddr.js 分类 + 薄策略兜底）
  if (addr.isIPv4MappedAddress()) {
    const octets = addr.toIPv4Address().octets;
    push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
  } else if (firstFiveZero && groups[5] === 0xffff) {
    push(groups[6], groups[7]);
  }
  // IPv4-translated ::ffff:0:0:0/96（rfc6145）
  if (range === 'rfc6145' || (firstFourZero && groups[4] === 0xffff && groups[5] === 0)) {
    push(groups[6], groups[7]);
  }
  // IPv4-compatible 及历史实现覆盖的 ::x:hi:lo 形态
  if (firstFiveZero && groups[5] !== 0xffff) push(groups[6], groups[7]);
  // NAT64：64:ff9b::/96 与 64:ff9b:1::/48 精确按 RFC 6052；未知 64:ff9b::/32 前缀 fail-closed。
  if (range === 'rfc6052' || (groups[0] === 0x0064 && groups[1] === 0xff9b)) {
    const is96 = groups.slice(2, 6).every((item) => item === 0);
    if (is96) {
      const pair = nat64Embedded(groups, 96);
      if (pair) push(pair[0], pair[1]);
    } else if (groups[2] === 0x0001) {
      const pair = nat64Embedded(groups, 48);
      if (pair) push(pair[0], pair[1]);
    } else {
      for (const prefixLen of [32, 40, 48, 56, 64, 96]) {
        const pair = nat64Embedded(groups, prefixLen);
        if (pair) push(pair[0], pair[1]);
      }
    }
  }
  // 6to4 2002::/16
  if (range === '6to4' || groups[0] === 0x2002) push(groups[1], groups[2]);
  // Teredo 2001:0::/32
  if (range === 'teredo' || (groups[0] === 0x2001 && groups[1] === 0)) {
    push(groups[2], groups[3]);
    push(~groups[6] & 0xffff, ~groups[7] & 0xffff);
    push(groups[6], groups[7]);
  }
  // ISATAP 接口标识 0000:5efe / 0200:5efe（RFC 5214 U/L 位形式）
  if (groups[5] === 0x5efe && (groups[4] === 0 || groups[4] === 0x0200)) {
    push(groups[6], groups[7]);
  }
  return found;
}

/** IPv4 私网/保留段判定（ipaddr.js range 分类 + 既有边界口径）。 */
function isPrivateIpv4Addr(addr: IPv4): boolean {
  return PRIVATE_IPV4_RANGES.has(addr.range());
}

function isPrivateIpv4Value(value: string): boolean {
  const addr = parseStrictIpv4(value);
  return addr ? isPrivateIpv4Addr(addr) : true;
}

/** IPv6 私网/保留段判定：非全局单播/特殊用途段 fail-closed，内嵌 IPv4 按其中嵌入的地址判定。 */
function isPrivateIpv6Addr(addr: IPv6): boolean {
  if (addr.range() !== 'unicast') return true;
  const first = addr.parts[0];
  if ((first & 0xe000) !== 0x2000) return true;
  return extractEmbeddedIpv4(addr.parts).some((address) => isPrivateIpv4Value(address));
}

export function isPrivateIp(address: unknown): boolean {
  const value = String(address || '')
    .trim()
    .toLowerCase();
  if (!value) return true;
  const v4 = parseStrictIpv4(value);
  if (v4) return isPrivateIpv4Addr(v4);
  const groups = parseIpv6(value);
  if (!groups) return true;
  const addr = ipv6FromGroups(groups);
  return addr ? isPrivateIpv6Addr(addr) : true;
}

/**
 * Clash/mihomo TUN 的 fake-IP 段（198.18.0.0/15、fdfe:dcba:9876::/48）。
 * 只允许作为「域名解析结果」的例外；字面量 fake-IP 仍按私网拒绝。
 * 全仓唯一实现：tvbox/b3c 校验与统一出站层共用。
 */
export function isFakeIp(address: unknown): boolean {
  const value = String(address || '')
    .trim()
    .toLowerCase();
  if (!value) return false;
  const v4 = parseStrictIpv4(value);
  if (v4) return v4.match(FAKE_IPV4[0], FAKE_IPV4[1]);
  const groups = parseIpv6(value);
  if (!groups) return false;
  const v6 = ipv6FromGroups(groups);
  return Boolean(v6 && v6.match(FAKE_IPV6[0], FAKE_IPV6[1]));
}
