/*
 * 服务监控目标分类器（纯函数，可单测）。
 *
 * 安全红线 R-01：元数据判定优先于「允许私网」；覆盖尾点/大小写/方括号、
 * IPv4 嵌入 IPv6（mapped / NAT64 / 6to4 / Teredo）、解析失败 fail-closed。
 * 保存、DNS 解析结果、每跳重定向、连接与 Ping 参数都复用这一份判定。
 * 本文件不读环境、不访问数据库、不发网络请求。
 */
import ipaddr from 'ipaddr.js';
import {
  extractEmbeddedIpv4,
  normalizeHostname,
  parseIpv4,
  parseIpv6,
} from '../../shared/net-guard.js';

export { extractEmbeddedIpv4, normalizeHostname, parseIpv4, parseIpv6 };

export interface IpVerdict {
  allowed: boolean;
  reason: string;
}

export interface HostVerdict extends IpVerdict {
  needsDns: boolean;
}

export interface ResolvedVerdict extends IpVerdict {
  address?: unknown;
}

const METADATA_HOSTS = new Set(['metadata', 'metadata.goog', 'metadata.google.internal']);
const METADATA_SUFFIX = '.metadata.google.internal';
const METADATA_IPV4 = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200']);
const METADATA_IPV6_GROUPS = [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254];

function groupsEqual(groups: readonly number[], expected: readonly number[]): boolean {
  return (
    groups.length === expected.length && groups.every((item, index) => item === expected[index])
  );
}

function classifyIpv4Int(int: number): IpVerdict {
  const octets = [(int >>> 24) & 255, (int >>> 16) & 255, (int >>> 8) & 255, int & 255];
  const [a, b, c, d] = octets;
  const range = new ipaddr.IPv4(octets).range();
  if (int === 0) return { allowed: false, reason: 'unspecified' };
  if (int === 0xffffffff) return { allowed: false, reason: 'broadcast' };
  if (range === 'loopback' || a === 0 || a === 127) {
    return { allowed: false, reason: 'loopback' };
  }
  if (range === 'linkLocal') return { allowed: false, reason: 'linklocal' };
  if (a === 100 && b === 100 && c === 100 && d === 200) {
    return { allowed: false, reason: 'metadata' };
  }
  if (range === 'multicast' || a >= 224) return { allowed: false, reason: 'multicast' };
  const isPrivate = range === 'private' || range === 'carrierGradeNat';
  return { allowed: true, reason: isPrivate ? 'private' : 'public' };
}

function classifyIpv6Groups(groups: readonly number[]): IpVerdict {
  if (groups.every((item) => item === 0)) return { allowed: false, reason: 'unspecified' };
  const range = new ipaddr.IPv6([...groups]).range();
  if (range === 'loopback') return { allowed: false, reason: 'loopback' };
  if (groupsEqual(groups, METADATA_IPV6_GROUPS)) return { allowed: false, reason: 'metadata' };
  if (range === 'linkLocal') return { allowed: false, reason: 'linklocal' };
  if (range === 'multicast') return { allowed: false, reason: 'multicast' };
  const embedded = extractEmbeddedIpv4(groups);
  for (const ip of embedded) {
    // 等价：内嵌 IPv4 由点分十进制分组生成，parseIpv4 必成功；Number() 与位运算对 null 的收窄一致。
    const verdict = classifyIpv4Int(Number(parseIpv4(ip)));
    if (!verdict.allowed) return { allowed: false, reason: verdict.reason };
  }
  if (range === 'uniqueLocal') return { allowed: true, reason: 'private' };
  return { allowed: true, reason: 'public' };
}

/** 字面 IP 分类（IPv4/IPv6，含内嵌 IPv4）；无法解析时 fail-closed。 */
export function classifyIpAddress(value: unknown): IpVerdict {
  const ipv4 = parseIpv4(value);
  if (ipv4 !== null) return classifyIpv4Int(ipv4);
  const groups = parseIpv6(value);
  if (!groups) return { allowed: false, reason: 'invalid' };
  return classifyIpv6Groups(groups);
}

/** 是否为写死的元数据主机名/IP（判定优先于私网允许规则）。 */
export function isMetadataHostname(value: unknown): boolean {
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
export function classifyHost(value: unknown): HostVerdict {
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
export function classifyResolvedAddresses(addresses: unknown): ResolvedVerdict {
  const list = Array.isArray(addresses) ? addresses : [];
  if (list.length === 0) return { allowed: false, reason: 'empty' };
  for (const entry of list) {
    // 边界：DNS 结果项为字符串或 { address } 对象；非字符串项与既有实现同样按对象读取。
    const address =
      typeof entry === 'string'
        ? entry
        : (entry as { address?: unknown } | null | undefined)?.address;
    const verdict = classifyIpAddress(address);
    if (!verdict.allowed) return { allowed: false, reason: verdict.reason, address };
  }
  return { allowed: true, reason: 'resolved' };
}
