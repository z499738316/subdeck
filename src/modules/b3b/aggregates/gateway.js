/*
 * B3b aggregates 的 Sub-Store 操作（每 app 实例状态，不用模块级单例）：
 * 内部组合订阅名称/确保成员/删除 + 节点读取。错误脱敏由 client 统一处理。
 */
import { HttpError } from '../../../infra/errors.js';

export function collectionName(aggregateId) {
  const id = Number(aggregateId);
  return Number.isInteger(id) && id > 0 ? `__subdeck_agg_${id}` : '__subdeck_preview';
}

function readName(name) {
  const key = String(name ?? '').trim();
  if (!key) throw new HttpError(400, '组合订阅名称不能为空', { code: 'validation_failed' });
  return key;
}

async function listCollections(ctx) {
  const rows = await ctx.client.parseList('/api/collections', '组合订阅');
  return rows
    .map((item) => ({
      name: String(item?.name || '').trim(),
      displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
      subscriptions: Array.isArray(item?.subscriptions) ? item.subscriptions.map(String) : [],
    }))
    .filter((item) => item.name);
}

async function createCollection(ctx, name, displayName, subscriptions) {
  await ctx.client.requestJson(
    '/api/collections',
    { method: 'POST', body: { name, displayName, subscriptions } },
    '组合订阅',
  );
}

async function updateCollection(ctx, name, subscriptions) {
  await ctx.client.requestJson(
    `/api/collection/${encodeURIComponent(name)}`,
    { method: 'PATCH', body: { subscriptions } },
    '组合订阅',
  );
}

function normalizeMemberNames(subscriptions) {
  const names = [];
  for (const item of Array.isArray(subscriptions) ? subscriptions : []) {
    const value = String(item ?? '').trim();
    if (!value) continue;
    if (value.includes('/')) {
      throw new HttpError(422, '代理订阅名称不能包含 /', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.subscriptions', message: '代理订阅名称不能包含 /' }],
      });
    }
    if (!names.includes(value)) names.push(value);
  }
  if (!names.length) {
    throw new HttpError(422, '请至少选择一个代理订阅', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.subscriptions', message: '请至少选择一个代理订阅' }],
    });
  }
  return names;
}

async function syncCollection(ctx, key, names, displayName) {
  const collections = await listCollections(ctx);
  const existing = collections.find((item) => item.name === key);
  if (!existing) {
    try {
      await createCollection(ctx, key, String(displayName || '').slice(0, 200), names);
    } catch (err) {
      if (err.status !== 409) throw err;
      await updateCollection(ctx, key, names);
    }
    return;
  }
  const current = existing.subscriptions;
  const same =
    current.length === names.length && current.every((value, index) => value === names[index]);
  if (!same) await updateCollection(ctx, key, names);
}

async function ensureAggregateCollection(
  ctx,
  name,
  subscriptions,
  { displayName = '', force = false } = {},
) {
  const key = readName(name);
  const names = normalizeMemberNames(subscriptions);
  const signature = JSON.stringify(names);
  if (!force && ctx.synced.get(key) === signature) return key;
  const pending = ctx.inflight.get(key);
  if (pending) return pending;
  const task = (async () => {
    await syncCollection(ctx, key, names, displayName);
    ctx.synced.set(key, signature);
    return key;
  })().finally(() => ctx.inflight.delete(key));
  ctx.inflight.set(key, task);
  return task;
}

async function deleteAggregateCollection(ctx, name) {
  const key = String(name || '').trim();
  if (!key) return;
  ctx.synced.delete(key);
  try {
    await ctx.client.requestJson(
      `/api/collection/${encodeURIComponent(key)}`,
      { method: 'DELETE' },
      '组合订阅',
    );
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}

function parseProxyLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('- ')) return null;
  try {
    const proxy = JSON.parse(trimmed.slice(2).trim());
    return proxy &&
      typeof proxy === 'object' &&
      !Array.isArray(proxy) &&
      String(proxy.name || '').trim()
      ? proxy
      : null;
  } catch {
    return null;
  }
}

async function fetchCollectionProxies(ctx, name) {
  const key = readName(name);
  const path = `/download/collection/${encodeURIComponent(key)}`;
  const options = { headers: { Accept: '*/*' } };
  let text;
  try {
    text = await ctx.client.request(path, options);
  } catch (err) {
    // 严格生成失败且是引擎内容错误时，忽略失效的远端子订阅再取一次，避免整包生成失败。
    if (!(err instanceof HttpError) || err.status !== 502) throw err;
    text = await ctx.client.request(`${path}?ignoreFailedRemoteSub=true`, options);
  }
  const proxies = [];
  for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const proxy = parseProxyLine(line);
    if (proxy) proxies.push(proxy);
  }
  if (!proxies.length) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        for (const proxy of parsed) {
          if (proxy && typeof proxy === 'object' && String(proxy.name || '').trim())
            proxies.push(proxy);
        }
      }
    } catch {
      /* 保持为空，由调用方给出固定错误 */
    }
  }
  return proxies;
}

export function createSubstoreGateway(client) {
  const ctx = { client, synced: new Map(), inflight: new Map() };
  return {
    configured: client.configured,
    aggregateCollectionName: collectionName,
    listCollections: () => listCollections(ctx),
    ensureAggregateCollection: (...args) => ensureAggregateCollection(ctx, ...args),
    deleteAggregateCollection: (...args) => deleteAggregateCollection(ctx, ...args),
    fetchCollectionProxies: (...args) => fetchCollectionProxies(ctx, ...args),
  };
}
