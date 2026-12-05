import { parseTvboxJson } from '../../tvbox/core/index.js';
import { resolveToolData } from '../data.js';

export function yamlSafeName(value) {
  return String(value ?? '')
    .trim()
    .slice(0, 80);
}

export function isHttpUrl(value) {
  try {
    const parsed = new URL(String(value));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeKeyValue(value, fallback = 'ai_site') {
  const key = String(value ?? '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return key || fallback;
}

function keyFromApi(api) {
  try {
    const url = new URL(String(api));
    return sanitizeKeyValue(`${url.hostname.replace(/^www\./i, '')}_${url.pathname}`, 'ai_site');
  } catch {
    return sanitizeKeyValue(api, 'ai_site');
  }
}

export function siteIdentity(site) {
  const api = String(site?.api ?? '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
  if (api) return `api:${api}`;
  const key = String(site?.key ?? '')
    .trim()
    .toLowerCase();
  if (key) return `key:${key}`;
  return `name:${String(site?.name ?? '')
    .trim()
    .toLowerCase()}`;
}

export function liveIdentity(live) {
  const url = String(live?.url ?? '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
  if (url) return `url:${url}`;
  return `name:${String(live?.name ?? '')
    .trim()
    .toLowerCase()}`;
}

function uniqueKey(base, usedKeys) {
  let key = base || 'ai_site';
  let index = 2;
  while (usedKeys.has(key.toLowerCase())) {
    key = `${base}_${index}`;
    index += 1;
  }
  usedKeys.add(key.toLowerCase());
  return key;
}

export function normalizeSite(raw, usedKeys) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '站点项必须是对象' };
  }
  const name = yamlSafeName(raw.name);
  const api = String(raw.api ?? '').trim();
  if (!name) return { error: '站点缺少 name' };
  if (!api) return { error: `站点「${name}」缺少 api` };
  const type = [0, 1, 3].includes(Number(raw.type)) ? Number(raw.type) : 1;
  if (type !== 3 && !isHttpUrl(api)) {
    return { error: `站点「${name}」的 api 必须是 http/https 地址` };
  }
  const key = uniqueKey(sanitizeKeyValue(raw.key, '') || keyFromApi(api), usedKeys);
  const site = { key, name, type, api };
  for (const field of ['searchable', 'quickSearch', 'filterable']) {
    if (raw[field] !== undefined) site[field] = Number(raw[field]) ? 1 : 0;
  }
  if (raw.ext !== undefined) site.ext = String(raw.ext).slice(0, 4000);
  if (isHttpUrl(raw.logo)) site.logo = String(raw.logo);
  return { site };
}

export function normalizeLive(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '直播项必须是对象' };
  }
  const name = yamlSafeName(raw.name);
  const url = String(raw.url ?? '').trim();
  if (!name) return { error: '直播项缺少 name' };
  if (!url) return { error: `直播项「${name}」缺少 url` };
  if (!isHttpUrl(url)) return { error: `直播项「${name}」的 url 必须是 http/https 地址` };
  const live = { name, url };
  if (isHttpUrl(raw.logo)) live.logo = String(raw.logo);
  if (isHttpUrl(raw.epg)) live.epg = String(raw.epg);
  return { live };
}

export function tvboxStats(content) {
  try {
    const config = parseTvboxJson(content, 'TVBox 配置');
    if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
    return {
      sites: Array.isArray(config.sites) ? config.sites.length : 0,
      lives: Array.isArray(config.lives) ? config.lives.length : 0,
      parses: Array.isArray(config.parses) ? config.parses.length : 0,
      urls: Array.isArray(config.urls) ? config.urls.length : 0,
    };
  } catch {
    return null;
  }
}

export function sourceSyncWarnings(target) {
  if (target.sourceUrl && target.sourceAutoUpdate !== false) {
    return [
      '该资源开启了第三方来源自动更新，保存后可能在下次同步时被覆盖；建议先关闭自动更新，或复制为自定义源后再修改',
    ];
  }
  return [];
}

export function resourceInfo(row) {
  return {
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    updatedAt: row.updated_at || '',
  };
}

export function resolveTargetResource(args, ctx, data = null) {
  const store = data || resolveToolData(ctx);
  const id = args.resource_id ?? args.resourceId;
  if (id !== undefined && id !== null && id !== '') {
    return store.findResourceById(id);
  }
  const slug = String(args.slug ?? '').trim();
  if (slug) return store.findResourceBySlug(slug);
  if (ctx?.currentResource?.id) return store.findResourceById(ctx.currentResource.id);
  return null;
}

export function safeHost(value) {
  try {
    return new URL(String(value)).hostname;
  } catch {
    return '';
  }
}

/** 展示给模型的 URL：去掉账号密码、hash，并对敏感查询参数打码。 */
export function safeUrlForModel(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    url.username = '';
    url.password = '';
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/token|key|secret|pass|auth|sign/i.test(key)) url.searchParams.set(key, '***');
    }
    return url.href;
  } catch {
    return '';
  }
}

export function normalizeApiIdentity(value) {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
}

export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}
