/*
 * TVBox 站点 / 直播源输入项校验（Phase 4 批 6；从 merge.ts 拆出守函数/文件行数上限）：
 * 逐字段控制 / 不可见字符、协议、枚举与规范化（normalizeSite / normalizeLive），错误文案不变。
 */
import { isHttpUrl, normalizeLive, normalizeSite } from '../../ai-tools/tools/shared.js';
import {
  TVBOX_MESSAGES,
  charLength,
  hasInvisible,
  hasUnknownBodyKeys,
  isPlainBody,
} from './messages.js';

const SITE_KEYS = [
  'alias',
  'name',
  'api',
  'siteType',
  'searchable',
  'quickSearch',
  'filterable',
  'ext',
  'logo',
] as const;
const LIVE_KEYS = ['name', 'link', 'logo', 'epg'] as const;
const ALIAS_PATTERN = /^[A-Za-z0-9_]{1,40}$/;

export interface AddedSite {
  key: string;
  name: string;
  type: number;
  api: string;
  ext: string;
  config: Record<string, unknown>;
}

export interface AddedLive {
  name: string;
  url: string;
  config: Record<string, unknown>;
}

export interface SkippedItem {
  kind: 'site' | 'live';
  name: string;
  reason: string;
}

function parseSiteIdentity(
  raw: Record<string, unknown>,
  label: string,
): { error?: string; name?: string; alias?: string } {
  const visibleName = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (typeof raw.name !== 'string' || visibleName === '') return { error: `${label}缺少名称` };
  if (charLength(visibleName) > 80) return { error: `${label}的名称超过 80 字` };
  if (hasInvisible(visibleName)) return { error: `${label}的名称包含不支持的字符` };
  let alias: string | undefined;
  if (raw.alias !== undefined) {
    if (typeof raw.alias !== 'string') return { error: `${label}的站点标识必须是字符串` };
    if (raw.alias !== '' && !ALIAS_PATTERN.test(raw.alias)) {
      return { error: `${label}的站点标识只能包含字母、数字和下划线，且不超过 40 字` };
    }
    if (raw.alias !== '') alias = raw.alias;
  }
  if (alias !== undefined && hasInvisible(alias)) {
    return { error: `${label}的站点标识包含不支持的字符` };
  }
  return { name: visibleName, ...(alias === undefined ? {} : { alias }) };
}

function parseSiteEndpoint(
  raw: Record<string, unknown>,
  label: string,
): { error?: string; api?: string; siteType?: number } {
  if (typeof raw.api !== 'string') return { error: `${label}缺少接口地址` };
  const api = raw.api.trim();
  if (api === '') return { error: `${label}缺少接口地址` };
  if (hasInvisible(api)) return { error: `${label}的接口地址包含不支持的字符` };
  let siteType = 1;
  if (raw.siteType !== undefined) {
    if (raw.siteType !== 0 && raw.siteType !== 1 && raw.siteType !== 3) {
      return { error: `${label}的站点类型只能是 0、1 或 3` };
    }
    siteType = raw.siteType;
  }
  if (siteType !== 3 && !isHttpUrl(api)) {
    return { error: `${label}的接口地址必须是 http/https 地址` };
  }
  return { api, siteType };
}

function parseSiteExtras(
  raw: Record<string, unknown>,
  label: string,
): { error?: string; ext?: string; extras?: Record<string, unknown> } {
  for (const flag of ['searchable', 'quickSearch', 'filterable'] as const) {
    if (raw[flag] !== undefined && raw[flag] !== 0 && raw[flag] !== 1) {
      return { error: `${label}的开关字段只能是 0 或 1` };
    }
  }
  let ext = '';
  if (raw.ext !== undefined) {
    if (typeof raw.ext !== 'string' || hasInvisible(raw.ext)) {
      return { error: TVBOX_MESSAGES.extInvalid };
    }
    if (charLength(raw.ext) > 4000) return { error: TVBOX_MESSAGES.extInvalid };
    ext = raw.ext;
  }
  if (raw.logo !== undefined && raw.logo !== '') {
    if (typeof raw.logo !== 'string' || hasInvisible(raw.logo) || !isHttpUrl(raw.logo)) {
      return { error: `${label}的图标地址必须是 http/https 地址` };
    }
  }
  const extras: Record<string, unknown> = {};
  for (const flag of ['searchable', 'quickSearch', 'filterable'] as const) {
    if (raw[flag] !== undefined) extras[flag] = raw[flag];
  }
  if (typeof raw.logo === 'string' && raw.logo !== '') extras.logo = raw.logo;
  return { ext, extras };
}

export function validateSiteInput(
  raw: unknown,
  usedKeys: Set<string>,
): { error?: string; site?: AddedSite } {
  if (!isPlainBody(raw)) return { error: '站点项必须是对象' };
  if (hasUnknownBodyKeys(raw, SITE_KEYS)) return { error: '站点项包含未知字段' };
  const visibleName = typeof raw.name === 'string' ? raw.name.trim() : '';
  const label = visibleName === '' ? '站点' : `站点「${visibleName}」`;
  const identity = parseSiteIdentity(raw, label);
  if (identity.error || !identity.name) return { error: identity.error ?? `${label}缺少名称` };
  const endpoint = parseSiteEndpoint(raw, label);
  if (endpoint.error || !endpoint.api) return { error: endpoint.error ?? `${label}缺少接口地址` };
  const extras = parseSiteExtras(raw, label);
  if (extras.error || extras.ext === undefined || extras.extras === undefined) {
    return { error: extras.error ?? TVBOX_MESSAGES.extInvalid };
  }
  const normalizedRaw: Record<string, unknown> = {
    name: identity.name,
    api: endpoint.api,
    type: endpoint.siteType ?? 1,
    ...extras.extras,
  };
  if (identity.alias !== undefined) normalizedRaw.key = identity.alias;
  if (extras.ext !== '') normalizedRaw.ext = extras.ext;
  const result = normalizeSite(normalizedRaw, usedKeys);
  if (result.error || !result.site) return { error: `${label}的字段校验未通过` };
  return {
    site: {
      key: String(result.site.key),
      name: String(result.site.name),
      type: Number(result.site.type),
      api: String(result.site.api),
      ext: typeof result.site.ext === 'string' ? result.site.ext : extras.ext,
      config: result.site as unknown as Record<string, unknown>,
    },
  };
}

export function validateLiveInput(raw: unknown): { error?: string; live?: AddedLive } {
  if (!isPlainBody(raw)) return { error: '直播项必须是对象' };
  if (hasUnknownBodyKeys(raw, LIVE_KEYS)) return { error: '直播项包含未知字段' };
  const visibleName = typeof raw.name === 'string' ? raw.name.trim() : '';
  const label = visibleName === '' ? '直播源' : `直播源「${visibleName}」`;
  if (typeof raw.name !== 'string' || visibleName === '') return { error: `${label}缺少名称` };
  if (charLength(visibleName) > 80) return { error: `${label}的名称超过 80 字` };
  if (hasInvisible(visibleName)) return { error: `${label}的名称包含不支持的字符` };
  if (typeof raw.link !== 'string') return { error: `${label}缺少地址` };
  const link = raw.link.trim();
  if (link === '') return { error: `${label}缺少地址` };
  if (hasInvisible(link)) return { error: `${label}的地址包含不支持的字符` };
  if (!isHttpUrl(link)) return { error: `${label}的地址必须是 http/https 地址` };
  for (const field of ['logo', 'epg'] as const) {
    if (raw[field] !== undefined && raw[field] !== '') {
      if (
        typeof raw[field] !== 'string' ||
        hasInvisible(raw[field] as string) ||
        !isHttpUrl(raw[field])
      ) {
        return {
          error: `${label}的${field === 'logo' ? '图标' : '节目单'}地址必须是 http/https 地址`,
        };
      }
    }
  }
  const normalizedRaw: Record<string, unknown> = { name: visibleName, url: link };
  if (typeof raw.logo === 'string' && raw.logo !== '') normalizedRaw.logo = raw.logo;
  if (typeof raw.epg === 'string' && raw.epg !== '') normalizedRaw.epg = raw.epg;
  const result = normalizeLive(normalizedRaw);
  if (result.error || !result.live) return { error: `${label}的字段校验未通过` };
  return {
    live: {
      name: String(result.live.name),
      url: String(result.live.url),
      config: result.live as unknown as Record<string, unknown>,
    },
  };
}
