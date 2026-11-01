import { HttpError } from './errors.js';

/* ------------------------------------------------------------------ */
/* Sub-Store 连接                                                      */
/* ------------------------------------------------------------------ */

const DEFAULT_TIMEOUT = 20 * 1000;
const DOWNLOAD_TIMEOUT = 90 * 1000;

function trimBase(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

// 内置前端服务启动后，用它替代 SUBSTORE_FRONTEND_URL。
let frontendUrlOverride = '';

export function setSubStoreFrontendUrl(url) {
  frontendUrlOverride = trimBase(url);
}

export function getSubStoreApiUrl() {
  return trimBase(process.env.SUBSTORE_API_URL);
}

export function getSubStoreFrontendUrl() {
  return frontendUrlOverride || trimBase(process.env.SUBSTORE_FRONTEND_URL);
}

export function isSubStoreConfigured() {
  return Boolean(getSubStoreApiUrl() && getSubStoreFrontendUrl());
}

async function request(
  path,
  { method = 'GET', body, timeout = DEFAULT_TIMEOUT, headers: extraHeaders } = {}
) {
  const base = getSubStoreApiUrl();
  if (!base) throw new HttpError(503, '尚未配置 Sub-Store');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const headers = { Accept: 'application/json', ...(extraHeaders || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  try {
    const response = await fetch(`${base}${path.startsWith('/') ? path : `/${path}`}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = '';
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.error?.message || parsed?.message || '';
      } catch {
        /* 非 JSON 错误体 */
      }
      throw new HttpError(502, `Sub-Store 返回 ${response.status}${detail ? `：${detail}` : ''}`);
    }
    return text;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err.name === 'AbortError') throw new HttpError(504, 'Sub-Store 请求超时');
    throw new HttpError(502, `无法连接 Sub-Store：${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

function parseList(text, label) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(502, `Sub-Store ${label}数据格式异常`);
  }
  if (!parsed || parsed.status !== 'success') {
    throw new HttpError(502, `Sub-Store ${label}读取失败`);
  }
  return Array.isArray(parsed.data) ? parsed.data : [];
}

export async function listCollections() {
  const data = parseList(await request('/api/collections'), '组合订阅');
  return data
    .map((item) => ({
      name: String(item?.name || '').trim(),
      subscriptions: Array.isArray(item?.subscriptions) ? item.subscriptions.map(String) : [],
    }))
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function listSubscriptions() {
  const data = parseList(await request('/api/subs'), '单订阅');
  return data
    .map((item) => ({
      name: String(item?.name || '').trim(),
      source: String(item?.source || '').trim(),
    }))
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * 读取组合订阅在指定 Sub-Store target 下的原始输出。
 * target 为空时使用 Sub-Store 的默认输出（通常是 Base64 通用订阅）。
 */
export async function fetchCollectionContent(name, target = '', options = {}) {
  const collection = String(name || '').trim();
  if (!collection) throw new HttpError(400, '组合订阅名称不能为空');

  const params = new URLSearchParams();
  if (target) params.set('target', String(target));
  if (options.includeUnsupportedProxy) params.set('includeUnsupportedProxy', 'true');
  if (options.prettyYaml) params.set('prettyYaml', 'true');
  if (options.noFlow) params.set('noFlow', 'true');
  const query = params.toString();

  return request(
    `/download/collection/${encodeURIComponent(collection)}${query ? `?${query}` : ''}`,
    { timeout: DOWNLOAD_TIMEOUT, headers: { Accept: '*/*' } }
  );
}

/**
 * 读取组合订阅的节点。使用 ClashMeta 输出可以拿到已经按 mihomo 规范
 * 清洗过的节点对象，避免把 Sub-Store 的内部字段写进最终配置。
 */
export async function fetchCollectionProxies(name) {
  const collection = String(name || '').trim();
  if (!collection) throw new HttpError(400, '组合订阅名称不能为空');

  const text = await fetchCollectionContent(collection, 'ClashMeta');

  const proxies = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ')) continue;
    try {
      const proxy = JSON.parse(trimmed.slice(2).trim());
      if (
        proxy &&
        typeof proxy === 'object' &&
        !Array.isArray(proxy) &&
        typeof proxy.name === 'string' &&
        proxy.name.trim()
      ) {
        proxies.push(proxy);
      }
    } catch {
      /* 忽略无法解析的行 */
    }
  }

  // 兼容 Sub-Store 后续把 ClashMeta 输出改成纯 JSON 数组的情况。
  if (!proxies.length) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        for (const proxy of parsed) {
          if (proxy && typeof proxy === 'object' && typeof proxy.name === 'string' && proxy.name.trim()) {
            proxies.push(proxy);
          }
        }
      }
    } catch {
      /* 保持为空，由调用方给出可读错误 */
    }
  }

  return proxies;
}

export async function getSubStoreOverview() {
  if (!isSubStoreConfigured()) {
    return {
      configured: false,
      reachable: false,
      collections: [],
      subscriptions: [],
      error: '',
    };
  }

  const [collectionsResult, subscriptionsResult] = await Promise.allSettled([
    listCollections(),
    listSubscriptions(),
  ]);

  const collections =
    collectionsResult.status === 'fulfilled' ? collectionsResult.value : [];
  const subscriptions =
    subscriptionsResult.status === 'fulfilled' ? subscriptionsResult.value : [];
  const error =
    collectionsResult.status === 'rejected'
      ? collectionsResult.reason?.message || '无法连接 Sub-Store'
      : '';

  return {
    configured: true,
    reachable: collectionsResult.status === 'fulfilled',
    collections,
    subscriptions,
    error,
  };
}
