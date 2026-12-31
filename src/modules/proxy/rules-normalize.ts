/*
 * 代理规则（classical）输出规范化（唯一实现，规则聚合 / 规则格式转换 / 预览共用）。
 *
 * 只处理可识别的简写形态；合法 TYPE,payload 行、注释与空行由调用方按既有规则处理：
 * - `+.domain` / `*.domain` / `.domain` / 裸域名 → `DOMAIN-SUFFIX,<domain>`
 * - 裸 IPv4 → `IP-CIDR,<ip>/32`；裸 IPv4 CIDR → `IP-CIDR,<cidr>`
 * - 裸 IPv6 → `IP-CIDR6,<ip>/128`；裸 IPv6 CIDR → `IP-CIDR6,<cidr>`
 * 不加 `no-resolve`；无法识别且不含逗号的未知裸串原样返回（不猜测、不丢弃）。
 * 资源原文与保存校验（analyzeProxyRules）不经过本函数，不在保存时改写存量内容。
 */
import { parseIpv4, parseIpv6 } from '../../shared/net-guard.js';

// eslint-disable-next-line no-control-regex -- 拒绝含控制字符的裸串
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const UNSAFE_BARE = /[\s;'"\\]/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const DOMAIN_MAX_LENGTH = 253;
const PREFIX_MAX_LENGTH = 128;

function isDomainName(value: string): boolean {
  if (!value || value.length > DOMAIN_MAX_LENGTH) return false;
  if (value.startsWith('.') || value.endsWith('.') || value.includes('..')) return false;
  const labels = value.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((label) => DOMAIN_LABEL.test(label))) return false;
  // 末级标签必须含字母：拒绝末级为纯数字的“伪 IP”被当成域名改写。
  return /[A-Za-z]/.test(labels[labels.length - 1]);
}

function stripDomainPrefix(text: string): string | null {
  for (const prefix of ['+.', '*.', '.']) {
    if (!text.startsWith(prefix)) continue;
    const rest = text.slice(prefix.length);
    return isDomainName(rest) ? rest : null;
  }
  return null;
}

function ipRuleOf(text: string): string | null {
  if (text.includes('/')) {
    const parts = text.split('/');
    if (parts.length !== 2) return null;
    const [address, prefix] = parts;
    if (!/^\d{1,3}$/.test(prefix)) return null;
    const length = Number(prefix);
    if (length > PREFIX_MAX_LENGTH) return null;
    if (parseIpv4(address)) return length <= 32 ? `IP-CIDR,${text}` : null;
    if (parseIpv6(address)) return `IP-CIDR6,${text}`;
    return null;
  }
  if (parseIpv4(text)) return `IP-CIDR,${text}/32`;
  if (parseIpv6(text)) return `IP-CIDR6,${text}/128`;
  return null;
}

/** 将单行 classical 规则规范化为等价的完整规则行；已带类型/无法识别时原样返回。 */
export function normalizeClassicalRuleLine(line: string): string {
  const text = String(line ?? '').trim();
  if (!text) return text;
  // 已带逗号的规则（合法或畸形）一律不改写，保留既有字段顺序/大小写/参数。
  if (text.includes(',')) return text;
  if (CONTROL_CHARS.test(text) || UNSAFE_BARE.test(text) || text.includes('://')) return text;
  if (text.length > DOMAIN_MAX_LENGTH + 16) return text;
  const prefixed = stripDomainPrefix(text);
  if (prefixed !== null) return `DOMAIN-SUFFIX,${prefixed}`;
  const ip = ipRuleOf(text);
  if (ip) return ip;
  if (isDomainName(text)) return `DOMAIN-SUFFIX,${text}`;
  return text;
}
