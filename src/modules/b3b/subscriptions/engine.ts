/*
 * B3b 订阅引擎操作层：只通过注入的 substore 客户端（每 app 实例）访问引擎，
 * 不 import 旧 src/substore.js；上游返回只做白名单投影，错误沿用客户端固定文案。
 */
import { HttpError } from '../../../infra/errors.js';
import type { SubstoreClient, UpstreamRecord } from '../substore-client.js';
import type { PendingCleanupState, SubscriptionRepository } from './repository.js';
import { resolveSubscriptionName } from '../service.js';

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

export async function engineSnapshot(ctx: {
  engine: SubscriptionEngine;
}): Promise<{ reachable: boolean; raws: UpstreamRecord[] }> {
  if (!ctx.engine.configured) return { reachable: false, raws: [] };
  try {
    return { reachable: true, raws: await ctx.engine.listRaw() };
  } catch {
    return { reachable: false, raws: [] };
  }
}

export function activeRawName(
  repo: Pick<SubscriptionRepository, 'pendingCleanup'>,
  raws: UpstreamRecord[],
): (id: string) => { name: string; raw: UpstreamRecord } | null {
  const pending = new Set(repo.pendingCleanup().names);
  const active = raws.filter((raw) => {
    const name = String(raw?.name || '').trim();
    return name && !pending.has(name);
  });
  return (id: string) => {
    const names = active.map((raw) => String(raw?.name || '').trim());
    const name = resolveSubscriptionName(id, names);
    if (!name) return null;
    const raw = active.find((item) => String(item?.name || '').trim() === name);
    return raw ? { name, raw } : null;
  };
}

type PendingRepo = Pick<
  SubscriptionRepository,
  | 'pendingCleanup'
  | 'localSubscriptionNames'
  | 'aggregateRowExists'
  | 'savePendingCleanup'
  | 'deleteCheckData'
>;

/** 引擎恢复后对账待删订阅/隐藏集合：仅删除仍待删且本地不存在的副本。 */
async function cleanupPendingHiddenId(
  repo: PendingRepo,
  engine: SubscriptionEngine,
  id: number,
): Promise<boolean> {
  if (repo.aggregateRowExists(id)) return true;
  try {
    await engine.deleteCollection(`__subdeck_agg_${id}`);
    return true;
  } catch {
    /* 保留待清理，不放大重试 */
    return false;
  }
}

export async function reconcilePendingCleanup(
  repo: PendingRepo,
  engine: SubscriptionEngine,
): Promise<void> {
  if (!engine.configured) return;
  const pending = repo.pendingCleanup();
  if (!pending.names.length && !pending.hiddenIds.length) return;
  let raws: UpstreamRecord[];
  try {
    raws = await engine.listRaw();
  } catch {
    return;
  }
  const engineNames = new Set(raws.map((raw) => String(raw?.name || '').trim()).filter(Boolean));
  const local = repo.localSubscriptionNames();
  const next: PendingCleanupState = {
    names: [...pending.names],
    hiddenIds: [...pending.hiddenIds],
  };
  let changed = false;
  const done = (name: string): void => {
    next.names = next.names.filter((item) => item !== name);
    changed = true;
    if (!local.has(name)) {
      try {
        repo.deleteCheckData(name);
      } catch {
        /* 体检残留清理失败不阻断待删对账 */
      }
    }
  };
  for (const name of pending.names) {
    if (local.has(name) || !engineNames.has(name)) {
      done(name);
      continue;
    }
    try {
      await engine.remove(name);
      engineNames.delete(name);
      done(name);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        engineNames.delete(name);
        done(name);
      }
    }
  }
  for (const id of pending.hiddenIds) {
    if (!(await cleanupPendingHiddenId(repo, engine, id))) continue;
    next.hiddenIds = next.hiddenIds.filter((item) => item !== id);
    changed = true;
  }
  if (changed) repo.savePendingCleanup(next);
}

/** 引擎可达删除时同步清理引擎副本与隐藏集合；失败保留待清理标记。 */
export async function cleanupRemovedEngine(
  repo: PendingRepo,
  engine: SubscriptionEngine,
  name: string,
  nameInEngine: boolean,
  hiddenIds: number[],
): Promise<void> {
  let nameDone = !nameInEngine;
  if (nameInEngine) {
    try {
      await engine.remove(name);
      nameDone = true;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) nameDone = true;
    }
  }
  const doneIds = new Set<number>();
  for (const aggregateId of hiddenIds) {
    if (repo.aggregateRowExists(aggregateId)) {
      doneIds.add(aggregateId);
      continue;
    }
    try {
      await engine.deleteCollection(`__subdeck_agg_${aggregateId}`);
      doneIds.add(aggregateId);
    } catch {
      /* 保留待清理 */
    }
  }
  try {
    const pendingNow = repo.pendingCleanup();
    repo.savePendingCleanup({
      names: pendingNow.names.filter((item) => !(item === name && nameDone)),
      hiddenIds: pendingNow.hiddenIds.filter((item) => !doneIds.has(item)),
    });
  } catch {
    /* 状态更新失败保持待清理 */
  }
}
