// 本地/内网地址判定纯函数：tvbox 拉源 SSRF 防护、模板 URL 校验与 MCP 等共用。
// 只依赖 node:net，不得反向 import 领域模块（避免导入环）。
import net from 'node:net';

/**
 * 取 URL 主机名并转小写；解析失败返回空串（S6-Opt-5 D7 单副本）。
 * @param {unknown} value
 * @returns {string}
 */
export function safeHost(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isBlockedHostname(value) {
  const host = String(value || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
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
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeHostname(value) {
  let host = String(value ?? '')
    .trim()
    .toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host.replace(/\.+$/, '');
}

/**
 * IPv4 点分十进制解析；拒绝前导零等歧义写法。
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseIpv4(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(value ?? ''));
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  if (match.slice(1).some((part) => part.length > 1 && part.startsWith('0'))) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/**
 * @param {string} part
 * @returns {number[] | null}
 */
function parseGroups(part) {
  if (!part) return [];
  const groups = [];
  for (const item of part.split(':')) {
    if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
    groups.push(Number.parseInt(item, 16));
  }
  return groups;
}

/**
 * IPv6 解析为 8 个 16 位分组；支持 `::` 压缩与内嵌 IPv4，拒绝 zone id。
 * @param {unknown} value
 * @returns {number[] | null}
 */
export function parseIpv6(value) {
  let text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!text || text.includes('%')) return null;
  const v4Tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4Tail) {
    const v4 = parseIpv4(v4Tail[2]);
    if (v4 === null) return null;
    text = `${v4Tail[1]}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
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

/**
 * 提取 IPv6 中内嵌的 IPv4（mapped / NAT64 / 6to4 / Teredo），返回去重点分地址。
 * @param {ReadonlyArray<number>} groups
 * @returns {string[]}
 */
export function extractEmbeddedIpv4(groups) {
  /** @type {string[]} */
  const found = [];
  /**
   * @param {number} hi
   * @param {number} lo
   */
  const push = (hi, lo) => {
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

/**
 * IPv4 私网/保留段判定：段集合、边界与顺序与原实现逐项一致。
 * @param {string} value
 * @returns {boolean}
 */
function isPrivateIpv4(value) {
  const [a, b, c] = value.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

/**
 * IPv6 私网/保留段判定；内嵌 IPv4（NAT64/6to4/Teredo）按其中嵌入的地址判定。
 * @param {string} value
 * @returns {boolean}
 */
function isPrivateIpv6(value) {
  const groups = parseIpv6(value);
  if (!groups) return true;
  if (groups.every((item) => item === 0)) return true;
  if (groups.slice(0, 7).every((item) => item === 0) && groups[7] === 1) return true;
  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local（已废弃）
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32
  if (
    first === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups.slice(2, 7).every((item) => item === 0) &&
    groups[7] === 0x0254
  ) {
    return true; // 云元数据 fd00:ec2::254
  }
  return extractEmbeddedIpv4(groups).some((address) => isPrivateIpv4(address));
}

/**
 * @param {unknown} address
 * @returns {boolean}
 */
export function isPrivateIp(address) {
  const value = String(address || '')
    .trim()
    .toLowerCase();
  if (!value) return true;

  if (net.isIPv4(value)) return isPrivateIpv4(value);
  if (net.isIPv6(value)) return isPrivateIpv6(value);

  return true;
}

/**
 * Clash/mihomo TUN 的 fake-IP 段（198.18.0.0/15、fdfe:dcba:9876::/48）。
 * 只允许作为「域名解析结果」的例外；字面量 fake-IP 仍按私网拒绝。
 * 全仓唯一实现：tvbox/b3c 校验与统一出站层共用。
 * @param {unknown} address
 * @returns {boolean}
 */
export function isFakeIp(address) {
  const value = String(address || '')
    .trim()
    .toLowerCase();
  if (net.isIPv4(value)) {
    const [a, b] = value.split('.').map(Number);
    return a === 198 && (b === 18 || b === 19);
  }
  return net.isIPv6(value) && value.startsWith('fdfe:dcba:9876:');
}
