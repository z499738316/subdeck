// Sub-Store 组合订阅与聚合内部组合（S6-6b-1 自 src/substore.js 搬入）。
// aggregateCollectionSync/Inflight 单例只在本文件出现一次。
import { HttpError } from '../../../errors.js';
import { collectionNames, parseList, request, requestJson } from './client.js';
import { normalizeCollectionInput, readName } from './input.js';

export async function listCollections() {
  const data = parseList(await request('/api/collections'), '组合订阅');
  return data
    .map((item) => ({
      name: String(item?.name || '').trim(),
      displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
      remark: String(item?.remark || '').trim(),
      subscriptions: Array.isArray(item?.subscriptions) ? item.subscriptions.map(String) : [],
    }))
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function listCollectionSummaries() {
  const data = parseList(await request('/api/collections'), '组合订阅');
  return data
    .map((item) => ({
      name: String(item?.name || '').trim(),
      displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
      remark: String(item?.remark || '').trim(),
      subscriptions: Array.isArray(item?.subscriptions) ? item.subscriptions.map(String) : [],
      tag: Array.isArray(item?.tag) ? item.tag.map(String) : [],
      processCount: Array.isArray(item?.process) ? item.process.length : 0,
      firstSubFlow: Boolean(item?.firstSubFlow),
      noFlow: Boolean(item?.noFlow),
    }))
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function createCollection(input) {
  const body = normalizeCollectionInput(input, { create: true });
  // 与订阅相同：避免同名覆盖已有组合订阅。
  if ((await collectionNames()).has(body.name)) {
    throw new HttpError(409, `组合订阅「${body.name}」已存在`);
  }
  const data = await requestJson('/api/collections', { method: 'POST', body }, '组合订阅');
  return data && typeof data === 'object' ? data : body;
}

export async function updateCollection(name, input) {
  const key = readName(name, '组合订阅名称');
  const body = normalizeCollectionInput(input);
  if (body.name && body.name !== key && (await collectionNames()).has(body.name)) {
    throw new HttpError(409, `组合订阅「${body.name}」已存在`);
  }
  const data = await requestJson(
    `/api/collection/${encodeURIComponent(key)}`,
    { method: 'PATCH', body },
    '组合订阅',
  );
  return data && typeof data === 'object' ? data : body;
}

export async function deleteCollection(name) {
  const key = readName(name, '组合订阅名称');
  await requestJson(`/api/collection/${encodeURIComponent(key)}`, { method: 'DELETE' }, '组合订阅');
}

/* ------------------------------------------------------------------ */
/* 聚合内部组合                                                        */
/*                                                                     */
/* 订阅聚合直接在界面里选择单条订阅。Sub-Store 只提供按组合订阅下载，   */
/* 因此每个聚合使用一个隐藏的内部组合，由聚合配置自动维护成员。         */
/* ------------------------------------------------------------------ */

const aggregateCollectionSync = new Map();
const aggregateCollectionInflight = new Map();

export function aggregateCollectionName(aggregateId) {
  const id = Number(aggregateId);
  return Number.isInteger(id) && id > 0 ? `__subdeck_agg_${id}` : '__subdeck_preview';
}

export async function ensureAggregateCollection(
  name,
  subscriptions,
  { displayName = '', force = false } = {},
) {
  const key = readName(name, '聚合内部集合名称');
  const names = [];
  for (const item of Array.isArray(subscriptions) ? subscriptions : []) {
    const value = String(item ?? '').trim();
    if (!value) continue;
    if (value.includes('/')) throw new HttpError(400, '代理订阅名称不能包含 /');
    if (value.length > 128) throw new HttpError(400, '代理订阅名称不能超过 128 个字符');
    if (!names.includes(value)) names.push(value);
  }
  if (!names.length) throw new HttpError(400, '请至少选择一个代理订阅');

  const signature = JSON.stringify(names);
  if (!force && aggregateCollectionSync.get(key) === signature) return key;

  const pending = aggregateCollectionInflight.get(key);
  if (pending) return pending;

  const task = (async () => {
    const collections = await listCollectionSummaries();
    const existing = collections.find((item) => item.name === key);
    if (!existing) {
      try {
        await createCollection({
          name: key,
          displayName: String(displayName || '').slice(0, 200),
          subscriptions: names,
        });
      } catch (err) {
        // 并发请求可能同时创建；已存在时改为更新成员。
        if (err.status !== 409) throw err;
        await updateCollection(key, { subscriptions: names });
      }
    } else {
      const current = Array.isArray(existing.subscriptions) ? existing.subscriptions : [];
      const same =
        current.length === names.length && current.every((value, index) => value === names[index]);
      if (!same) await updateCollection(key, { subscriptions: names });
    }
    aggregateCollectionSync.set(key, signature);
    return key;
  })().finally(() => {
    aggregateCollectionInflight.delete(key);
  });

  aggregateCollectionInflight.set(key, task);
  return task;
}

export async function deleteAggregateCollection(name) {
  const key = String(name || '').trim();
  if (!key) return;
  aggregateCollectionSync.delete(key);
  try {
    await deleteCollection(key);
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}
