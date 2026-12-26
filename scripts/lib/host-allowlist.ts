// 公开树 allowlist 匹配：CIDR / host 模式。供 scripts/lib/public-scan.ts 与测试复用。
// 只做纯计算，不读文件、不访问网络。
import net from 'node:net';

export interface HostPattern {
  pattern: string;
  reason?: string;
}

function ipv4ToInt(value: string): number | null {
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return null;
  if (parts.some((part) => part < 0 || part > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function ipv4InCidr(value: string, cidr: string): boolean {
  const [base, bitsText] = cidr.split('/');
  const bits = Number(bitsText);
  const ip = ipv4ToInt(value);
  const baseInt = ipv4ToInt(base);
  if (ip == null || baseInt == null || !Number.isInteger(bits) || bits < 0 || bits > 32)
    return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) === (baseInt & mask);
}

function normalizeIpv6(value: unknown): string {
  return String(value)
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
}

function ipv6InPrefix(value: string, prefix: string): boolean {
  const [baseText, bitsText] = prefix.split('/');
  const bits = Number(bitsText);
  if (!Number.isInteger(bits)) return false;
  const toBytes = (text: string): number[] | null => {
    const [head, tail = ''] = text.split('::');
    const left = head ? head.split(':').filter(Boolean) : [];
    const right = tail ? tail.split(':').filter(Boolean) : [];
    const groups = [
      ...left,
      ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'),
      ...right,
    ];
    const bytes: number[] = [];
    for (const group of groups) {
      const number = Number.parseInt(group || '0', 16);
      if (!Number.isInteger(number) || number < 0 || number > 0xffff) return null;
      bytes.push((number >> 8) & 255, number & 255);
    }
    return bytes.length === 16 ? bytes : null;
  };
  const valueBytes = toBytes(normalizeIpv6(value));
  const baseBytes = toBytes(normalizeIpv6(baseText));
  if (!valueBytes || !baseBytes) return false;
  const fullBytes = Math.floor(bits / 8);
  for (let i = 0; i < fullBytes; i += 1) if (valueBytes[i] !== baseBytes[i]) return false;
  const rest = bits % 8;
  if (!rest) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return (valueBytes[fullBytes] & mask) === (baseBytes[fullBytes] & mask);
}

export function ipAllowed(value: unknown, allowlist: readonly HostPattern[]): boolean {
  const text = String(value);
  if (net.isIPv4(text)) return allowlist.some((entry) => ipv4InCidr(text, entry.pattern));
  if (net.isIPv6(text)) {
    const normalized = normalizeIpv6(text);
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) return ipAllowed(mapped, allowlist);
      const hex = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hex) {
        const hi = Number.parseInt(hex[1], 16);
        const lo = Number.parseInt(hex[2], 16);
        return ipAllowed(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, allowlist);
      }
    }
    return allowlist.some((entry) => ipv6InPrefix(normalized, entry.pattern));
  }
  return false;
}

/** 精确 token 允许（MIN-8）：只做全等，不做后缀连带放行（代码字段路径 config.ai）。 */
const EXACT_HOST_TOKENS: ReadonlySet<string> = new Set(['config.ai']);

export function hostAllowed(
  host: unknown,
  allowlist: readonly HostPattern[],
  ips: readonly HostPattern[] = [],
): boolean {
  const value = String(host || '')
    .toLowerCase()
    .replace(/\.$/, '');
  if (!value) return true;
  if (EXACT_HOST_TOKENS.has(value)) return true;
  if (net.isIP(value)) return ipAllowed(value, ips);
  return allowlist.some((entry) => {
    const pattern = String(entry.pattern).toLowerCase();
    if (pattern.startsWith('*.'))
      return value === pattern.slice(2) || value.endsWith(pattern.slice(1));
    return value === pattern || value.endsWith(`.${pattern}`);
  });
}
