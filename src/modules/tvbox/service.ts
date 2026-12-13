import net from 'node:net';
import { isBlockedHostname, isPrivateIp } from '../../shared/net-guard.js';

/*
 * W2-D4 · TVBox EPG / 台标模板（1.30.0）
 *
 * 资源级模板只用于补齐 `lives[]` 中为空的 epg / logo 字段。模板必须
 * http/https、长度 ≤ 500、至少包含 {name} 或 {id}；支持 {name} {id}
 * {group} {date}，替换值统一 encodeURIComponent。未配置模板时公开输出
 * 不做任何序列化，保持 1.29.1 逐字节一致。
 */

export const TVBOX_TEMPLATE_MAX_LENGTH = 500;
export const TVBOX_TEMPLATE_PLACEHOLDERS = Object.freeze(['name', 'id', 'group', 'date']);
export const TVBOX_TEMPLATE_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  epgTemplate: 'EPG 模板',
  logoTemplate: '台标模板',
});

export type TvboxTemplateValidation =
  { ok: true; value: string; error?: undefined } | { ok: false; error: string; value?: undefined };

export type TvboxTemplatesNormalization =
  | {
      ok: true;
      value: { epgTemplate: string; logoTemplate: string };
      field?: undefined;
      error?: undefined;
    }
  | { ok: false; field: string; error: string; value?: undefined };

export type TvboxTemplatesInput = { epgTemplate?: unknown; logoTemplate?: unknown };
export type PreviewChannelRow = {
  name: string;
  group: string;
  tvgId: string;
  epg: string;
  logo: string;
};

const PLACEHOLDER_SET = new Set(TVBOX_TEMPLATE_PLACEHOLDERS);
const PLACEHOLDER_RE = /\{([a-zA-Z][a-zA-Z0-9_-]*)\}/g;
const REQUIRED_PLACEHOLDER_RE = /\{(?:name|id)\}/;

/** 固定按 Asia/Shanghai 生成 YYYYMMDD，避免服务器时区影响结果。 */
export function templateDateStamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const pick = (type: string) => parts.find((item) => item.type === type)?.value || '';
  return `${pick('year')}${pick('month')}${pick('day')}`;
}

/** 读取频道字段；缺失时回退为空串。 */
function channelValue(channel: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = channel?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

export function channelTemplateValues(
  channel: Record<string, unknown> = {},
  { date = new Date() }: { date?: Date } = {},
) {
  const name = channelValue(channel, ['name', 'channelName']);
  const id = channelValue(channel, ['tvg-id', 'tvgId', 'id', 'channelId']);
  const group = channelValue(channel, ['group', 'groupName', 'group-title']);
  return {
    name,
    id,
    group,
    date: templateDateStamp(date),
  };
}

/**
 * 校验单个模板。返回 { ok, value, error }。
 * 空串合法（表示不配置）；错误信息用于 400 响应，不回显完整 URL。
 */
export function validateTvboxTemplate(
  raw: unknown,
  { field = 'epgTemplate' }: { field?: string } = {},
): TvboxTemplateValidation {
  const label = TVBOX_TEMPLATE_FIELDS[field] || '模板';
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  if (typeof raw !== 'string') return { ok: false, error: `${label}必须是字符串` };
  const value = raw.trim();
  if (!value) return { ok: true, value: '' };
  if (value.length > TVBOX_TEMPLATE_MAX_LENGTH) {
    return { ok: false, error: `${label}最多 ${TVBOX_TEMPLATE_MAX_LENGTH} 个字符` };
  }
  for (const match of value.matchAll(PLACEHOLDER_RE)) {
    if (!PLACEHOLDER_SET.has(match[1])) {
      return {
        ok: false,
        error: `${label}包含不支持的占位符 {${match[1]}}，仅支持 {name} {id} {group} {date}`,
      };
    }
  }
  if (!REQUIRED_PLACEHOLDER_RE.test(value)) {
    return { ok: false, error: `${label}必须包含 {name} 或 {id}` };
  }
  // 用样例值替换后按真实 URL 校验协议、账号密码与内网地址。
  const sample = value
    .replace(/\{name\}/g, 'CCTV1')
    .replace(/\{id\}/g, 'cctv1')
    .replace(/\{group\}/g, 'group')
    .replace(/\{date\}/g, '20260101');
  let parsed: URL;
  try {
    parsed = new URL(sample);
  } catch {
    return { ok: false, error: `${label}必须是合法 URL` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `${label}只支持 http/https 地址` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `${label}不能包含账号密码` };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return { ok: false, error: `${label}缺少域名` };
  if (isBlockedHostname(host) || (net.isIP(host) > 0 && isPrivateIp(host))) {
    return { ok: false, error: `${label}不能指向本地或内网地址` };
  }
  return { ok: true, value };
}

/** 同时校验两个模板；默认值允许 undefined（表示未配置）。 */
export function normalizeTvboxTemplates(
  input: TvboxTemplatesInput = {},
): TvboxTemplatesNormalization {
  const epg = validateTvboxTemplate(input.epgTemplate, { field: 'epgTemplate' });
  if (!epg.ok) return { ok: false, field: 'epgTemplate', error: epg.error };
  const logo = validateTvboxTemplate(input.logoTemplate, { field: 'logoTemplate' });
  if (!logo.ok) return { ok: false, field: 'logoTemplate', error: logo.error };
  return {
    ok: true,
    value: { epgTemplate: epg.value, logoTemplate: logo.value },
  };
}

/** 按模板渲染单个频道地址；值统一 URL 编码。 */
export function renderTvboxTemplate(
  template: unknown,
  channel: Record<string, unknown> = {},
  { date = new Date() }: { date?: Date } = {},
): string {
  if (!template) return '';
  const values = channelTemplateValues(channel, { date });
  const encoded: Record<string, string> = {
    name: encodeURIComponent(values.name),
    id: encodeURIComponent(values.id),
    group: encodeURIComponent(values.group),
    date: encodeURIComponent(values.date),
  };
  return String(template).replace(
    /\{(name|id|group|date)\}/g,
    (_, key: string) => encoded[key] || '',
  );
}

/** 结果/预览里隐藏查询串，避免 token 进入接口响应或日志。 */
export function maskTemplateUrl(value: unknown): string {
  const text = String(value || '');
  if (!text) return '';
  try {
    const parsed = new URL(text);
    if (parsed.search) parsed.search = '?****';
    return parsed.href;
  } catch {
    return text.split('?')[0];
  }
}

function isEmptyField(value: unknown): boolean {
  return value === undefined || value === null || String(value).trim() === '';
}

/**
 * 只能补齐空值，绝不覆盖原有 epg / logo。
 * 返回 { config, updated, changed }；updated 为实际写入的字段数。
 */
export function applyTvboxTemplates(
  config: Record<string, unknown> | null | undefined,
  templates: TvboxTemplatesInput = {},
  { date = new Date() }: { date?: Date } = {},
): { config: Record<string, unknown> | null | undefined; updated: number; changed: boolean } {
  const epgTemplate = String(templates.epgTemplate || '');
  const logoTemplate = String(templates.logoTemplate || '');
  let updated = 0;
  if (!config || typeof config !== 'object' || (!epgTemplate && !logoTemplate)) {
    return { config, updated, changed: false };
  }
  if (!Array.isArray(config.lives)) return { config, updated, changed: false };
  for (const live of config.lives) {
    if (!live || typeof live !== 'object' || Array.isArray(live)) continue;
    if (epgTemplate && isEmptyField(live.epg)) {
      live.epg = renderTvboxTemplate(epgTemplate, live, { date });
      updated += 1;
    }
    if (logoTemplate && isEmptyField(live.logo)) {
      live.logo = renderTvboxTemplate(logoTemplate, live, { date });
      updated += 1;
    }
  }
  return { config, updated, changed: updated > 0 };
}

/** 预览前 limit 个频道（只读，不修改原配置）。 */
export function previewTvboxChannels(
  config: unknown,
  templates: TvboxTemplatesInput = {},
  { limit = 20, date = new Date() }: { limit?: number; date?: Date } = {},
): PreviewChannelRow[] {
  // 边界：config 为外部配置对象；base 直接读取 lives（缺失按空数组）。
  const view = config as { lives?: unknown } | null | undefined;
  const lives = Array.isArray(view?.lives) ? view.lives : [];
  return previewTvboxChannelRows(lives, templates, { limit, date });
}

/**
 * 预览已解析的频道行：已有 epg/logo 优先展示，空值才展示模板结果。
 * 返回值中的 URL 只保留 host + 路径，查询串统一掩码。
 */
export function previewTvboxChannelRows(
  channels: unknown,
  templates: TvboxTemplatesInput = {},
  { limit = 20, date = new Date() }: { limit?: number; date?: Date } = {},
): PreviewChannelRow[] {
  const rows: PreviewChannelRow[] = [];
  for (const channel of (Array.isArray(channels) ? channels : []).slice(0, Math.max(0, limit))) {
    if (!channel || typeof channel !== 'object' || Array.isArray(channel)) continue;
    const values = channelTemplateValues(channel, { date });
    const existingEpg = String(channel.epg || '').trim();
    const existingLogo = String(channel.logo || '').trim();
    const epg =
      existingEpg || renderTvboxTemplate(String(templates.epgTemplate || ''), channel, { date });
    const logo =
      existingLogo || renderTvboxTemplate(String(templates.logoTemplate || ''), channel, { date });
    rows.push({
      name: values.name,
      group: values.group,
      tvgId: values.id,
      epg: maskTemplateUrl(epg),
      logo: maskTemplateUrl(logo),
    });
  }
  return rows;
}
