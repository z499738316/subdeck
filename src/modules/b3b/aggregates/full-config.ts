/*
 * 订阅聚合「完整配置」模板契约（纯函数）：六客户端白名单、模板 URL 校验与解析。
 * 保存校验（normalize）与公开读取（运行时模板解析）共用同一实现，口径一致：
 * - 仅允许 mihomo / loon / surge / singbox / shadowrocket / quantumultx 六个客户端键；
 * - 模板 URL 去首尾空白后 1–2048 字符，拒绝控制字符/空白/片段；
 * - 只接受同实例 `/raw/<slug>`（可选唯一 `?token=`）或 http(s):// 外部地址（无 userinfo）。
 */
import { isValidSlug } from '../../../shared/slug.js';

export const FULL_CONFIG_CLIENTS = [
  'mihomo',
  'loon',
  'surge',
  'singbox',
  'shadowrocket',
  'quantumultx',
] as const;

export type FullConfigClient = (typeof FULL_CONFIG_CLIENTS)[number];

export const FULL_CONFIG_CLIENT_LABELS: Readonly<Record<FullConfigClient, string>> = Object.freeze({
  mihomo: 'Clash / mihomo',
  loon: 'Loon',
  surge: 'Surge',
  singbox: 'sing-box',
  shadowrocket: 'Shadowrocket',
  quantumultx: 'Quantumult X',
});

export const FULL_CONFIG_TEMPLATE_MAX_LENGTH = 2048;
export const FULL_CONFIG_TOKEN_MAX_LENGTH = 512;
// eslint-disable-next-line no-control-regex -- 拒绝模板 URL 中的 C0/DEL 控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface ParsedFullConfigRaw {
  kind: 'raw';
  slug: string;
  token: string;
}

export interface ParsedFullConfigExternal {
  kind: 'external';
  url: string;
}

export type ParsedFullConfigTemplate = ParsedFullConfigRaw | ParsedFullConfigExternal;

export type FullConfigTemplateParseResult =
  { ok: true; value: ParsedFullConfigTemplate } | { ok: false; message: string };

export function isFullConfigClient(value: unknown): value is FullConfigClient {
  return typeof value === 'string' && (FULL_CONFIG_CLIENTS as readonly string[]).includes(value);
}

export function fullConfigClientLabel(client: FullConfigClient): string {
  return FULL_CONFIG_CLIENT_LABELS[client];
}

function parseRawTemplateUrl(url: string): FullConfigTemplateParseResult {
  if (url.includes('#')) return { ok: false, message: '地址不能包含 # 片段' };
  const queryIndex = url.indexOf('?');
  const pathPart = queryIndex >= 0 ? url.slice(0, queryIndex) : url;
  const queryPart = queryIndex >= 0 ? url.slice(queryIndex + 1) : '';
  const match = /^\/raw\/([A-Za-z0-9_-]+)$/.exec(pathPart);
  if (!match || !isValidSlug(match[1]) || match[1].length < 3) {
    return { ok: false, message: '仅支持 /raw/<slug>（可带 ?token=）' };
  }
  const slug = match[1];
  if (queryIndex < 0) return { ok: true, value: { kind: 'raw', slug, token: '' } };
  if (!queryPart || queryPart.includes('&') || !queryPart.startsWith('token=')) {
    return { ok: false, message: '/raw 地址只允许带 token 参数' };
  }
  const rawToken = queryPart.slice('token='.length);
  if (!rawToken || rawToken.includes('?') || rawToken.includes('#')) {
    return { ok: false, message: '/raw 地址只允许带 token 参数' };
  }
  let token: string;
  try {
    token = decodeURIComponent(rawToken);
  } catch {
    return { ok: false, message: '/raw 地址只允许带 token 参数' };
  }
  if (
    !token ||
    token.length > FULL_CONFIG_TOKEN_MAX_LENGTH ||
    CONTROL_CHARS.test(token) ||
    /\s/.test(token) ||
    token.includes('&') ||
    token.includes('#')
  ) {
    return { ok: false, message: '/raw 地址只允许带 token 参数' };
  }
  return { ok: true, value: { kind: 'raw', slug, token } };
}

function parseExternalTemplateUrl(url: string): FullConfigTemplateParseResult {
  if (url.includes('#')) return { ok: false, message: '地址不能包含 # 片段' };
  if (url.includes('\\')) return { ok: false, message: '地址格式无效' };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, message: '地址格式无效' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: '仅支持 /raw/<slug> 或 http(s):// 地址' };
  }
  if (!parsed.hostname) return { ok: false, message: '地址格式无效' };
  if (parsed.username || parsed.password) {
    return { ok: false, message: '外部地址不能包含账号密码' };
  }
  return { ok: true, value: { kind: 'external', url } };
}

export function parseFullConfigTemplateUrl(raw: unknown): FullConfigTemplateParseResult {
  if (typeof raw !== 'string') return { ok: false, message: '模板地址必须是字符串' };
  if (CONTROL_CHARS.test(raw)) return { ok: false, message: '模板地址不能包含控制字符' };
  const url = raw.trim();
  if (!url) return { ok: false, message: '模板地址不能为空' };
  if (url.length > FULL_CONFIG_TEMPLATE_MAX_LENGTH) {
    return { ok: false, message: '模板地址过长（最多 2048 个字符）' };
  }
  if (/\s/.test(url)) return { ok: false, message: '模板地址不能包含空白字符' };
  if (url.startsWith('/raw/')) return parseRawTemplateUrl(url);
  if (/^https?:\/\//i.test(url)) return parseExternalTemplateUrl(url);
  return { ok: false, message: '仅支持 /raw/<slug> 或 http(s):// 地址' };
}

/** 读取已保存配置中的合法模板映射（忽略未知键/非字符串/空串，保持固定客户端顺序）。 */
export function fullConfigTemplatesFromConfig(
  config: unknown,
): Partial<Record<FullConfigClient, string>> {
  const templates = readRawTemplates(config);
  const out: Partial<Record<FullConfigClient, string>> = {};
  if (!templates) return out;
  for (const client of FULL_CONFIG_CLIENTS) {
    const value = templates[client];
    if (typeof value === 'string' && value.trim()) out[client] = value.trim();
  }
  return out;
}

function readRawTemplates(config: unknown): Record<string, unknown> | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const fullConfig = (config as Record<string, unknown>).fullConfig;
  if (!fullConfig || typeof fullConfig !== 'object' || Array.isArray(fullConfig)) return null;
  const templates = (fullConfig as Record<string, unknown>).templates;
  if (!templates || typeof templates !== 'object' || Array.isArray(templates)) return null;
  return templates as Record<string, unknown>;
}

/** 配置里的模板键数量（含未知键），用于未知键提示/校验测试。 */
export function fullConfigTemplateKeyCount(config: unknown): number {
  const templates = readRawTemplates(config);
  return templates ? Object.keys(templates).length : 0;
}
