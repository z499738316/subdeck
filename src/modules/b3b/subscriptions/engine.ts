/*
 * B3b 订阅引擎操作层：只通过注入的 substore 客户端（每 app 实例）访问引擎，
 * 不 import 旧 src/substore.js；上游返回只做白名单投影，错误沿用客户端固定文案。
 */
import { HttpError } from '../../../infra/errors.js';
import type { SubstoreClient, UpstreamRecord } from '../substore-client.js';

const PREVIEW_TIMEOUT_MS = 90_000;

export interface PreviewResult {
  originalCount: number;
  processedCount: number;
}

export interface SubscriptionEngine {
  configured: boolean;
  listRaw(): Promise<UpstreamRecord[]>;
  listCollections(): Promise<UpstreamRecord[]>;
  names(): Promise<Set<string>>;
  findByName(items: UpstreamRecord[], name: string): UpstreamRecord | null;
  requireRaw(name: string): Promise<UpstreamRecord>;
  create(body: Record<string, unknown>): Promise<UpstreamRecord>;
  update(name: string, body: Record<string, unknown>): Promise<UpstreamRecord>;
  remove(name: string): Promise<void>;
  preview(input: Record<string, unknown>): Promise<PreviewResult>;
  ensureCollection(name: string, members: string[], displayName?: unknown): Promise<string>;
  deleteCollection(name: string): Promise<void>;
}

function subscriptionName(item: UpstreamRecord | null | undefined): string {
  return String(item?.name || '').trim();
}

async function listRaw(substore: SubstoreClient): Promise<UpstreamRecord[]> {
  return substore.listSubscriptions();
}

function findByName(items: UpstreamRecord[], name: string): UpstreamRecord | null {
  return items.find((item) => subscriptionName(item) === name) || null;
}

async function requireRaw(substore: SubstoreClient, name: string): Promise<UpstreamRecord> {
  const found = findByName(await listRaw(substore), name);
  if (!found) throw new HttpError(404, `订阅「${name}」不存在`);
  return found;
}

async function create(
  substore: SubstoreClient,
  body: Record<string, unknown>,
): Promise<UpstreamRecord> {
  const data = await substore.requestJson('/api/subs', { method: 'POST', body }, '订阅');
  return data && typeof data === 'object' ? data : body;
}

async function update(
  substore: SubstoreClient,
  name: string,
  body: Record<string, unknown>,
): Promise<UpstreamRecord> {
  const data = await substore.requestJson(
    `/api/sub/${encodeURIComponent(name)}`,
    { method: 'PATCH', body },
    '订阅',
  );
  return data && typeof data === 'object' ? data : { ...body, name };
}

async function remove(substore: SubstoreClient, name: string): Promise<void> {
  await substore.requestJson(`/api/sub/${encodeURIComponent(name)}`, { method: 'DELETE' }, '订阅');
}

async function preview(
  substore: SubstoreClient,
  input: Record<string, unknown>,
): Promise<PreviewResult> {
  const body: Record<string, unknown> = {
    name: 'preview',
    source: 'remote',
    process: [],
    ...input,
  };
  const data = await substore.requestJson(
    '/api/preview/sub?target=JSON',
    { method: 'POST', body, timeout: PREVIEW_TIMEOUT_MS },
    '订阅预览',
  );
  const original = Array.isArray(data?.original) ? data.original.length : 0;
  const processed = Array.isArray(data?.processed) ? data.processed.length : 0;
  return { originalCount: original, processedCount: processed };
}

async function collectionByName(
  substore: SubstoreClient,
  name: string,
): Promise<UpstreamRecord | null> {
  const collections = await substore.listCollections();
  return collections.find((item) => subscriptionName(item) === name) || null;
}

async function createCollection(
  substore: SubstoreClient,
  name: string,
  members: string[],
  displayName: unknown,
): Promise<void> {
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

async function ensureCollection(
  substore: SubstoreClient,
  name: string,
  members: string[],
  displayName: unknown = '',
): Promise<string> {
  let existing = await collectionByName(substore, name);
  if (!existing) {
    try {
      await createCollection(substore, name, members, displayName);
      return name;
    } catch (err) {
      // 并发创建：已存在时改为更新成员。
      const error = err as { status?: unknown } | null | undefined;
      if (error?.status !== 409) throw err;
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

async function deleteCollection(substore: SubstoreClient, name: string): Promise<void> {
  try {
    await substore.requestJson(
      `/api/collection/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
      '组合订阅',
    );
  } catch (err) {
    const error = err as { status?: unknown } | null | undefined;
    if (error?.status !== 404) throw err;
  }
}

export function createSubscriptionEngine(substore: SubstoreClient): SubscriptionEngine {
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
