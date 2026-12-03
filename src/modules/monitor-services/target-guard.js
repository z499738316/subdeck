/*
 * 服务监控目标分类器（纯函数，可单测）。
 *
 * 安全红线 R-01：元数据判定优先于「允许私网」；覆盖尾点/大小写/方括号、
 * IPv4 嵌入 IPv6（mapped / NAT64 / 6to4 / Teredo）、解析失败 fail-closed。
 * 保存、DNS 解析结果、每跳重定向、连接与 Ping 参数都复用这一份判定。
 * 本文件不读环境、不访问数据库、不发网络请求。
 */

const METADATA_HOSTS = new Set(['metadata', 'metadata.goog', 'metadata.google.internal']);
const METADATA_SUFFIX = '.metadata.google.internal';
const METADATA_IPV4 = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200']);
const METADATA_IPV6_GROUPS = [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254];

function groupsEqual(groups, expected) {
  return (
    groups.length === expected.length && groups.every((item, index) => item === expected[index])
  );
}

/** 归一化主机名：去首尾空白、去方括号、转小写、去掉所有尾部点。 */
export function normalizeHostname(value) {
  let host = String(value ?? '')
    .trim()
    .toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host.replace(/\.+$/, '');
}

/** IPv4 点分十进制解析；拒绝前导零/十六进制/八进制等歧义写法。 */
export function parseIpv4(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(value ?? ''));
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  if (match.slice(1).some((part) => part.length > 1 && part.startsWith('0'))) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function parseGroups(part) {
  if (!part) return [];
  const groups = [];
  for (const item of part.split(':')) {
    if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
    groups.push(Number.parseInt(item, 16));
  }
  return groups;
}

/** IPv6 解析为 8 个 16 位分组；支持 `::` 压缩与内嵌 IPv4，拒绝 zone id。 */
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

/** 提取 IPv6 中内嵌的 IPv4（返回去重后的点分字符串列表）。 */
export function extractEmbeddedIpv4(groups) {
  const found = [];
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

function classifyIpv4Int(int) {
  const a = (int >>> 24) & 255;
  const b = (int >>> 16) & 255;
  const c = (int >>> 8) & 255;
  const d = int & 255;
  if (int === 0) return { allowed: false, reason: 'unspecified' };
  if (int === 0xffffffff) return { allowed: false, reason: 'broadcast' };
  if (a === 0 || a === 127) return { allowed: false, reason: 'loopback' };
  if (a === 169 && b === 254) return { allowed: false, reason: 'linklocal' };
  if (a === 100 && b === 100 && c === 100 && d === 200) {
    return { allowed: false, reason: 'metadata' };
  }
  if (a >= 224) return { allowed: false, reason: 'multicast' };
  const isPrivate =
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127);
  return { allowed: true, reason: isPrivate ? 'private' : 'public' };
}

function classifyIpv6Groups(groups) {
  if (groups.every((item) => item === 0)) return { allowed: false, reason: 'unspecified' };
  if (groups.slice(0, 7).every((item) => item === 0) && groups[7] === 1) {
    return { allowed: false, reason: 'loopback' };
  }
  if (groupsEqual(groups, METADATA_IPV6_GROUPS)) return { allowed: false, reason: 'metadata' };
  if ((groups[0] & 0xffc0) === 0xfe80) return { allowed: false, reason: 'linklocal' };
  if ((groups[0] & 0xff00) === 0xff00) return { allowed: false, reason: 'multicast' };
  const embedded = extractEmbeddedIpv4(groups);
  for (const ip of embedded) {
    const verdict = classifyIpv4Int(parseIpv4(ip));
    if (!verdict.allowed) return { allowed: false, reason: verdict.reason };
  }
  if ((groups[0] & 0xfe00) === 0xfc00) return { allowed: true, reason: 'private' };
  return { allowed: true, reason: 'public' };
}

/** 字面 IP 分类（IPv4/IPv6，含内嵌 IPv4）；无法解析时 fail-closed。 */
export function classifyIpAddress(value) {
  const ipv4 = parseIpv4(value);
  if (ipv4 !== null) return classifyIpv4Int(ipv4);
  const groups = parseIpv6(value);
  if (!groups) return { allowed: false, reason: 'invalid' };
  return classifyIpv6Groups(groups);
}

/** 是否为写死的元数据主机名/IP（判定优先于私网允许规则）。 */
export function isMetadataHostname(value) {
  const host = normalizeHostname(value);
  if (!host) return false;
  if (METADATA_HOSTS.has(host) || host.endsWith(METADATA_SUFFIX)) return true;
  if (METADATA_IPV4.has(host)) return true;
  const groups = parseIpv6(host);
  if (groups) return groupsEqual(groups, METADATA_IPV6_GROUPS);
  return false;
}

/**
 * 主机名/字面 IP 分类。普通域名返回 allowed=true, needsDns=true，
 * 由调用方解析后再对每条地址调用 classifyIpAddress（任一受禁即拒绝）。
 */
export function classifyHost(value) {
  const host = normalizeHostname(value);
  if (!host) return { allowed: false, reason: 'invalid', needsDns: false };
  if (isMetadataHostname(host)) return { allowed: false, reason: 'metadata', needsDns: false };
  if (parseIpv4(host) !== null || parseIpv6(host)) {
    const verdict = classifyIpAddress(host);
    return { ...verdict, needsDns: false };
  }
  return { allowed: true, reason: 'hostname', needsDns: true };
}

/** 解析结果整体判定：任一地址受禁即拒绝（fail-closed）。 */
export function classifyResolvedAddresses(addresses) {
  const list = Array.isArray(addresses) ? addresses : [];
  if (list.length === 0) return { allowed: false, reason: 'empty' };
  for (const entry of list) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    const verdict = classifyIpAddress(address);
    if (!verdict.allowed) return { allowed: false, reason: verdict.reason, address };
  }
  return { allowed: true, reason: 'resolved' };
}
