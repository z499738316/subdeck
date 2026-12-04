/*
 * B3b 订阅引擎操作层：只通过注入的 substore 客户端（每 app 实例）访问引擎，
 * 不 import 旧 src/substore.js；上游返回只做白名单投影，错误沿用客户端固定文案。
 */
import { HttpError } from '../../../infra/errors.js';

const PREVIEW_TIMEOUT_MS = 90_000;

function subscriptionName(item) {
  return String(item?.name || '').trim();
}

async function listRaw(substore) {
  return substore.listSubscriptions();
}

function findByName(items, name) {
  return items.find((item) => subscriptionName(item) === name) || null;
}

async function requireRaw(substore, name) {
  const found = findByName(await listRaw(substore), name);
  if (!found) throw new HttpError(404, `订阅「${name}」不存在`);
  return found;
}

async function create(substore, body) {
  const data = await substore.requestJson('/api/subs', { method: 'POST', body }, '订阅');
  return data && typeof data === 'object' ? data : body;
}

async function update(substore, name, body) {
  const data = await substore.requestJson(
    `/api/sub/${encodeURIComponent(name)}`,
    { method: 'PATCH', body },
    '订阅',
  );
  return data && typeof data === 'object' ? data : { ...body, name };
}

async function remove(substore, name) {
  await substore.requestJson(`/api/sub/${encodeURIComponent(name)}`, { method: 'DELETE' }, '订阅');
}

async function preview(substore, input) {
  const body = { name: 'preview', source: 'remote', process: [], ...input };
  const data = await substore.requestJson(
    '/api/preview/sub?target=JSON',
    { method: 'POST', body, timeout: PREVIEW_TIMEOUT_MS },
    '订阅预览',
  );
  const original = Array.isArray(data?.original) ? data.original.length : 0;
  const processed = Array.isArray(data?.processed) ? data.processed.length : 0;
  return { originalCount: original, processedCount: processed };
}

async function collectionByName(substore, name) {
  const collections = await substore.listCollections();
  return collections.find((item) => subscriptionName(item) === name) || null;
}

async function createCollection(substore, name, members, displayName) {
  await substore.requestJson(
    '/api/collections',
    {
      method: 'POST',
      body: {
        name,
        displayName: String(displayName || '').slice(0, 200),
        subscriptions: members,
      },
    },
    '组合订阅',
  );
}

async function ensureCollection(substore, name, members, displayName = '') {
  let existing = await collectionByName(substore, name);
  if (!existing) {
    try {
      await createCollection(substore, name, members, displayName);
      return name;
    } catch (err) {
      // 并发创建：已存在时改为更新成员。
      if (err?.status !== 409) throw err;
      existing = await collectionByName(substore, name);
    }
  }
  const current = Array.isArray(existing?.subscriptions) ? existing.subscriptions.map(String) : [];
  const same =
    current.length === members.length && current.every((value, index) => value === members[index]);
  if (!same) {
    await substore.requestJson(
      `/api/collection/${encodeURIComponent(name)}`,
      { method: 'PATCH', body: { subscriptions: members } },
      '组合订阅',
    );
  }
  return name;
}

async function deleteCollection(substore, name) {
  try {
    await substore.requestJson(
      `/api/collection/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
      '组合订阅',
    );
  } catch (err) {
    if (err?.status !== 404) throw err;
  }
}

export function createSubscriptionEngine(substore) {
  return {
    configured: Boolean(substore.configured),
    listRaw: () => listRaw(substore),
    listCollections: () => substore.listCollections(),
    names: () => substore.subscriptionNames(),
    findByName,
    requireRaw: (name) => requireRaw(substore, name),
    create: (body) => create(substore, body),
    update: (name, body) => update(substore, name, body),
    remove: (name) => remove(substore, name),
    preview: (input) => preview(substore, input),
    ensureCollection: (name, members, displayName) =>
      ensureCollection(substore, name, members, displayName),
    deleteCollection: (name) => deleteCollection(substore, name),
  };
}
