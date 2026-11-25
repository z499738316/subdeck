// 本地/内网地址判定纯函数：tvbox 拉源 SSRF 防护、模板 URL 校验与 MCP 等共用。
// 只依赖 node:net，不得反向 import 领域模块（避免导入环）。
import net from 'node:net';

/** 取 URL 主机名并转小写；解析失败返回空串（S6-Opt-5 D7 单副本）。 */
export function safeHost(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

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

/** IPv4 私网/保留段判定：段集合、边界与顺序与原实现逐项一致。 */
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

/** IPv6 私网/保留段判定；`::ffff:` 映射沿用递归归一化，保持 fail-closed。 */
function isPrivateIpv6(value) {
  if (value === '::' || value === '::1') return true;
  if (value.startsWith('::ffff:')) {
    const mapped = value.slice('::ffff:'.length);
    const dotted = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (dotted) {
      const hi = Number.parseInt(dotted[1], 16);
      const lo = Number.parseInt(dotted[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return isPrivateIp(mapped);
  }
  if (value.startsWith('fc') || value.startsWith('fd')) return true;
  if (
    value.startsWith('fe8') ||
    value.startsWith('fe9') ||
    value.startsWith('fea') ||
    value.startsWith('feb')
  ) {
    return true;
  }
  if (value.startsWith('ff')) return true;
  if (value.startsWith('2001:db8')) return true;
  return false;
}

export function isPrivateIp(address) {
  const value = String(address || '')
    .trim()
    .toLowerCase();
  if (!value) return true;

  if (net.isIPv4(value)) return isPrivateIpv4(value);
  if (net.isIPv6(value)) return isPrivateIpv6(value);

  return true;
}
