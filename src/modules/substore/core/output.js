// 聚合输出读取与 Sub-Store 概览（S6-6b-1 自 src/substore.js 搬入）。
import { HttpError } from '../../../errors.js';
import { DOWNLOAD_TIMEOUT, isSubStoreConfigured, request } from './client.js';
import { listCollections } from './collections.js';
import { listSubscriptions } from './subscriptions.js';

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
    {
      timeout: DOWNLOAD_TIMEOUT,
      headers: { Accept: '*/*' },
    },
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
          if (
            proxy &&
            typeof proxy === 'object' &&
            typeof proxy.name === 'string' &&
            proxy.name.trim()
          ) {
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

  const collections = collectionsResult.status === 'fulfilled' ? collectionsResult.value : [];
  const subscriptions = subscriptionsResult.status === 'fulfilled' ? subscriptionsResult.value : [];
  const error =
    collectionsResult.status === 'rejected'
      ? collectionsResult.reason?.message || '无法连接订阅引擎'
      : '';

  return {
    configured: true,
    reachable: collectionsResult.status === 'fulfilled',
    collections,
    subscriptions,
    error,
  };
}
