/* L2 manifest network 规则与 permissions 校验（zod 结构校验 + 语义规则）。 */
import { z } from 'zod';
import { fieldError } from './errors.js';
import type { FieldError } from './errors.js';
import {
  ALLOWED_PERMISSIONS,
  CONTROL_PATTERN,
  IPV4_PATTERN,
  IPV6_PATTERN,
  NETWORK_HOST_PATTERN,
} from './manifest-common.js';
import { HOST_API_TOKENS } from './types.js';
import type { PluginPermissions } from './types.js';

export interface NetworkParse {
  ok: boolean;
  host?: string;
  port?: number | null;
  wildcard?: boolean;
  reason?: string;
}

/** network 项：精确主机、*. 通配或 *，可带 :port；禁止 URL 路径/凭据/空白。 */
export function parseNetworkRule(rule: unknown): NetworkParse {
  if (typeof rule !== 'string' || rule.length === 0 || rule.length > 255) {
    return { ok: false, reason: '网络规则格式无效' };
  }
  if (/[\s/@?#\\]/.test(rule) || CONTROL_PATTERN.test(rule)) {
    return { ok: false, reason: '网络规则不能包含路径、凭据或控制字符' };
  }
  let host = rule;
  let port: number | null = null;
  const bracket = /^(\[[^\]]+\])(?::(\d{1,5}))?$/.exec(rule);
  if (bracket) {
    host = bracket[1];
    if (bracket[2]) port = Number(bracket[2]);
  } else if (rule.includes(':')) {
    const parts = rule.split(':');
    if (parts.length !== 2) return { ok: false, reason: '网络规则端口格式无效' };
    host = parts[0];
    if (!/^\d{1,5}$/.test(parts[1])) return { ok: false, reason: '网络规则端口格式无效' };
    port = Number(parts[1]);
  }
  if (port !== null && (port < 1 || port > 65535)) {
    return { ok: false, reason: '网络规则端口超出范围' };
  }
  if (host === '*' || host.startsWith('*.')) {
    if (host !== '*' && !NETWORK_HOST_PATTERN.test(host.slice(2))) {
      return { ok: false, reason: '网络通配规则格式无效' };
    }
    return { ok: true, host: host.toLowerCase(), port, wildcard: true };
  }
  if (IPV6_PATTERN.test(host)) return { ok: true, host: host.toLowerCase(), port, wildcard: false };
  if (IPV4_PATTERN.test(host)) {
    const octets = host.split('.').map(Number);
    if (octets.some((item) => item > 255)) return { ok: false, reason: '网络规则 IP 无效' };
    return { ok: true, host, port, wildcard: false };
  }
  if (!NETWORK_HOST_PATTERN.test(host) || host.endsWith('.')) {
    return { ok: false, reason: '网络规则主机格式无效' };
  }
  return { ok: true, host: host.toLowerCase(), port, wildcard: false };
}

const permissionsSchema = z
  .object(
    {
      network: z
        .array(
          z.string({ error: 'network 必须是字符串数组（≤50）' }).superRefine((value, ctx) => {
            const parsed = parseNetworkRule(value);
            if (!parsed.ok) {
              ctx.addIssue({ code: 'custom', message: parsed.reason || '无效' });
            }
          }),
          { error: 'network 必须是字符串数组（≤50）' },
        )
        .max(50, 'network 必须是字符串数组（≤50）')
        .optional(),
      allowPrivateNetwork: z.boolean({ error: '必须是布尔值' }).optional(),
      publicHttp: z.boolean({ error: '必须是布尔值' }).optional(),
      hostApi: z
        .array(z.string({ error: 'hostApi 必须是字符串数组' }), {
          error: 'hostApi 必须是字符串数组',
        })
        .max(HOST_API_TOKENS.length, 'hostApi 必须是字符串数组')
        .superRefine((items, ctx) => {
          const seen = new Set<string>();
          items.forEach((item, index) => {
            if (!HOST_API_TOKENS.includes(item as never)) {
              ctx.addIssue({ code: 'custom', path: [index], message: '未知的宿主 API 权限' });
            } else if (seen.has(item)) {
              ctx.addIssue({ code: 'custom', path: [index], message: '权限重复' });
            }
            seen.add(item);
          });
        })
        .optional(),
    },
    { error: '权限必须是对象' },
  )
  .passthrough()
  .superRefine((value, ctx) => {
    for (const key of Object.keys(value)) {
      if (!ALLOWED_PERMISSIONS.has(key)) {
        ctx.addIssue({ code: 'custom', path: [key], message: '不支持的字段' });
      }
    }
    const networkLength = Array.isArray(value.network) ? value.network.length : 0;
    if (value.allowPrivateNetwork === true && networkLength === 0) {
      ctx.addIssue({ code: 'custom', path: ['network'], message: '允许内网时必须声明 network' });
    }
  });

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parsePermissions(raw: unknown, errors: FieldError[]): PluginPermissions {
  const empty: PluginPermissions = {
    network: [],
    allowPrivateNetwork: false,
    hostApi: [],
    publicHttp: false,
  };
  if (raw === undefined) return empty;
  if (!isRecord(raw)) {
    errors.push(fieldError('manifest.permissions', '权限必须是对象'));
    return empty;
  }
  const result = permissionsSchema.safeParse(raw);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const path = issue.path.length
        ? `manifest.permissions.${issue.path.join('.')}`
        : 'manifest.permissions';
      errors.push(fieldError(path, issue.message));
    }
    return empty;
  }
  const data = result.data;
  return {
    network: Array.isArray(data.network) ? data.network.map((item) => String(item)) : [],
    allowPrivateNetwork: data.allowPrivateNetwork === true,
    hostApi: (Array.isArray(data.hostApi) ? data.hostApi : []) as PluginPermissions['hostApi'],
    publicHttp: data.publicHttp === true,
  };
}
