import { parseTvboxJson } from '../../tvbox/core/index.js';
import { resolveToolData } from '../data.js';
import type { resolveToolIo } from '../io.js';

/** AI 资源视图：AI 工具只读取这些字段，值保持原样（运行期由注入 seam 提供）。 */
type AiResourceView = {
  protocol?: unknown;
  model?: unknown;
  endpoints?: { type?: unknown }[];
  baseUrl?: unknown;
  auth?: unknown;
  hasKey?: unknown;
  thinkingPolicy?: unknown;
};

/** 资源行视图：读取前保留字段原样；computeStats 需要的可选字段按同形声明。 */
export type ResourceView = {
  id?: unknown;
  name?: string;
  slug?: unknown;
  kind?: string;
  revision?: unknown;
  content?: string | null;
  ruleType?: unknown;
  behavior?: unknown;
  enabled?: unknown;
  description?: unknown;
  sourceUrl?: string | null;
  sourceAutoUpdate?: unknown;
  sourceInterval?: unknown;
  sourceError?: unknown;
  updated_at?: unknown;
  updatedAt?: unknown;
  ai?: AiResourceView;
};

/** 聚合 options/custom 子对象视图（只读取既有字段）。 */
type AggregateOptionsView = {
  cacheTtl?: unknown;
  dedupe?: unknown;
  tagNames?: unknown;
  mixedPort?: unknown;
  allowLan?: unknown;
  ipv6?: unknown;
  dns?: unknown;
};

type AggregateCustomView = {
  sites?: unknown;
  lives?: unknown;
  parses?: unknown;
};

/** 聚合配置视图：只声明工具实际读取的字段，其余原样保留。 */
type AggregateConfigView = {
  ruleType?: unknown;
  format?: unknown;
  behavior?: unknown;
  sources?: unknown;
  customResourceIds?: unknown;
  resourceIds?: unknown;
  targets?: unknown;
  mode?: unknown;
  options?: AggregateOptionsView | null;
  custom?: AggregateCustomView | null;
  subscriptions?: unknown;
};

/** 聚合行视图：id/name/slug 等既有字段；ruleIds 由工具按 base 直接读取。 */
export type AggregateRowView = {
  id?: unknown;
  name?: string;
  slug?: unknown;
  kind?: string;
  enabled?: unknown;
  hidden?: unknown;
  revision?: unknown;
  updatedAt?: unknown;
  config?: AggregateConfigView | null;
  ruleIds: unknown[];
  cachedAt?: unknown;
  cachedContent?: unknown;
  options?: AggregateOptionsView | null;
};

/** 访问日志聚合行视图（数据库聚合行在边界按此视图读取）。 */
type AccessLogRowView = {
  total?: unknown;
  errors?: unknown;
  serverErrors?: unknown;
  avgDurationMs?: unknown;
  kind?: unknown;
  status?: unknown;
  count?: unknown;
  path?: unknown;
  lastAt?: unknown;
  maxDurationMs?: unknown;
  model?: unknown;
};

/** 注入的工具数据 seam 视图（方法由组合根提供，调用前无额外运行期校验，与 base 相同）。 */
export type ToolDataView = {
  resourceSlugTaken?: (slug: string) => unknown;
  assertSubmittedResourceSlug?: (slug: string) => unknown;
  findResourceById: (id: unknown) => ResourceView | null;
  findResourceBySlug: (slug: unknown) => ResourceView | null;
  listResources: (options?: { kind?: string; limit?: unknown }) => {
    total: number;
    resources: ResourceView[];
  };
  listTvboxResources: (limit?: unknown) => ResourceView[];
  findAggregateById: (id: unknown) => AggregateRowView | null;
  findAggregateBySlug: (slug: unknown) => AggregateRowView | null;
  listAggregates: () => AggregateRowView[];
  getSetting: (key: string, fallback?: unknown) => unknown;
  listSubscriptions: () => Promise<unknown>;
  testAiUpstream: (request: unknown) => Promise<{
    latencyMs?: unknown;
    status?: unknown;
    results?: unknown;
  }>;
  flushAccessLogs: () => void;
  db: {
    prepare: (sql: string) => {
      get: (...params: unknown[]) => AccessLogRowView | undefined;
      all: (...params: unknown[]) => AccessLogRowView[];
    };
  };
};

/** 工具动作视图：提案动作由 handler 构造，结果整备按字段读取。 */
type ActionView = {
  id?: unknown;
  type?: unknown;
  slug?: unknown;
  stats?: unknown;
  warnings?: unknown;
  [key: string]: unknown;
};

/** 工具调用上下文视图（executor 构造的对象；读取前不做额外校验，与 base 相同）。 */
export type ToolContextView = {
  currentResource?: { id?: unknown } | null;
  currentContent?: unknown;
  io?: ReturnType<typeof resolveToolIo> | null;
  data?: { resourceSlugTaken?: (slug: string) => unknown } | null;
  actions: ActionView[];
};

/** 注入 data seam 在本模块内需要的方法视图（调用前无额外校验，与 base 相同）。 */
type TargetStoreView = {
  resourceSlugTaken?: (slug: string) => unknown;
  assertSubmittedResourceSlug?: (slug: string) => unknown;
  findResourceById: (id: unknown) => ResourceView | null;
  findResourceBySlug: (slug: unknown) => ResourceView | null;
};

type TargetArgsView = { resource_id?: unknown; resourceId?: unknown; slug?: unknown };

export function yamlSafeName(value: unknown): string {
  return String(value ?? '')
    .trim()
    .slice(0, 80);
}

export function isHttpUrl(value: unknown): boolean {
  try {
    const parsed = new URL(String(value));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeKeyValue(value: unknown, fallback = 'ai_site'): string {
  const key = String(value ?? '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return key || fallback;
}

function keyFromApi(api: unknown): string {
  try {
    const url = new URL(String(api));
    return sanitizeKeyValue(`${url.hostname.replace(/^www\./i, '')}_${url.pathname}`, 'ai_site');
  } catch {
    return sanitizeKeyValue(api, 'ai_site');
  }
}

export function siteIdentity(site: unknown): string {
  const view = (site || {}) as { api?: unknown; key?: unknown; name?: unknown };
  const api = String(view.api ?? '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
  if (api) return `api:${api}`;
  const key = String(view.key ?? '')
    .trim()
    .toLowerCase();
  if (key) return `key:${key}`;
  return `name:${String(view.name ?? '')
    .trim()
    .toLowerCase()}`;
}

export function liveIdentity(live: unknown): string {
  const view = (live || {}) as { url?: unknown; name?: unknown };
  const url = String(view.url ?? '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
  if (url) return `url:${url}`;
  return `name:${String(view.name ?? '')
    .trim()
    .toLowerCase()}`;
}

function uniqueKey(base: string, usedKeys: Set<string>): string {
  let key = base || 'ai_site';
  let index = 2;
  while (usedKeys.has(key.toLowerCase())) {
    key = `${base}_${index}`;
    index += 1;
  }
  usedKeys.add(key.toLowerCase());
  return key;
}

/** 归一后的站点：只保留既有字段；[key: string] 仅为按字段名动态写可选开关。 */
type NormalizedSite = {
  key: string;
  name: string;
  type: number;
  api: string;
  searchable?: number;
  quickSearch?: number;
  filterable?: number;
  ext?: string;
  logo?: string;
  [key: string]: unknown;
};

/** 归一后的直播源。 */
type NormalizedLive = {
  name: string;
  url: string;
  logo?: string;
  epg?: string;
  [key: string]: unknown;
};

export function normalizeSite(
  raw: unknown,
  usedKeys: Set<string>,
): { error?: string; site?: NormalizedSite } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '站点项必须是对象' };
  }
  // 边界：上面已判定为普通对象；按既有动态字段读取（同 base）。
  const view = raw as Record<string, unknown>;
  const name = yamlSafeName(view.name);
  const api = String(view.api ?? '').trim();
  if (!name) return { error: '站点缺少 name' };
  if (!api) return { error: `站点「${name}」缺少 api` };
  const type = [0, 1, 3].includes(Number(view.type)) ? Number(view.type) : 1;
  if (type !== 3 && !isHttpUrl(api)) {
    return { error: `站点「${name}」的 api 必须是 http/https 地址` };
  }
  const key = uniqueKey(sanitizeKeyValue(view.key, '') || keyFromApi(api), usedKeys);
  const site: NormalizedSite = { key, name, type, api };
  for (const field of ['searchable', 'quickSearch', 'filterable']) {
    if (view[field] !== undefined) site[field] = Number(view[field]) ? 1 : 0;
  }
  if (view.ext !== undefined) site.ext = String(view.ext).slice(0, 4000);
  if (isHttpUrl(view.logo)) site.logo = String(view.logo);
  return { site };
}

export function normalizeLive(raw: unknown): { error?: string; live?: NormalizedLive } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '直播项必须是对象' };
  }
  // 边界：上面已判定为普通对象；按既有动态字段读取（同 base）。
  const view = raw as Record<string, unknown>;
  const name = yamlSafeName(view.name);
  const url = String(view.url ?? '').trim();
  if (!name) return { error: '直播项缺少 name' };
  if (!url) return { error: `直播项「${name}」缺少 url` };
  if (!isHttpUrl(url)) return { error: `直播项「${name}」的 url 必须是 http/https 地址` };
  const live: NormalizedLive = { name, url };
  if (isHttpUrl(view.logo)) live.logo = String(view.logo);
  if (isHttpUrl(view.epg)) live.epg = String(view.epg);
  return { live };
}

export function tvboxStats(content: unknown): {
  sites: number;
  lives: number;
  parses: number;
  urls: number;
} | null {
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

export function sourceSyncWarnings(target: unknown): string[] {
  // 边界：调用方传入既有资源行视图；只读取既有来源字段（同 base）。
  const view = target as { sourceUrl?: unknown; sourceAutoUpdate?: unknown };
  if (view.sourceUrl && view.sourceAutoUpdate !== false) {
    return [
      '该资源开启了第三方来源自动更新，保存后可能在下次同步时被覆盖；建议先关闭自动更新，或复制为自定义源后再修改',
    ];
  }
  return [];
}

export function resourceInfo(row: unknown) {
  // 边界：行来自资源视图或列表查询；兼容 updatedAt（resourceView）与 updated_at（裸行）。
  const view = row as {
    id?: unknown;
    name?: unknown;
    slug?: unknown;
    enabled?: unknown;
    revision?: unknown;
    updated_at?: unknown;
    updatedAt?: unknown;
  };
  return {
    id: Number(view.id),
    name: view.name,
    slug: view.slug,
    enabled: Boolean(view.enabled),
    revision: Number(view.revision),
    updatedAt: view.updatedAt || view.updated_at || '',
  };
}

export function resolveTargetResource(
  args: unknown,
  ctx: unknown,
  data: unknown = null,
): ResourceView | null {
  // 边界：data 为组合根注入的 seam（未注入时按 data.js 既有语义抛错）；ctx 由执行器构造。
  const store = (data ||
    resolveToolData(ctx as Parameters<typeof resolveToolData>[0])) as TargetStoreView;
  const parsed = args as TargetArgsView;
  const id = parsed.resource_id ?? parsed.resourceId;
  if (id !== undefined && id !== null && id !== '') {
    return store.findResourceById(id);
  }
  const slug = String(parsed.slug ?? '').trim();
  if (slug) return store.findResourceBySlug(slug);
  const current = ctx as { currentResource?: { id?: unknown } | null } | null | undefined;
  if (current?.currentResource?.id) {
    return store.findResourceById(current.currentResource.id);
  }
  return null;
}

export function safeHost(value: unknown): string {
  try {
    return new URL(String(value)).hostname;
  } catch {
    return '';
  }
}

/** 展示给模型的 URL：去掉账号密码、hash，并对敏感查询参数打码。 */
export function safeUrlForModel(value: unknown): string {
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

export function normalizeApiIdentity(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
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
