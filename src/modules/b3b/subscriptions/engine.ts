/*
 * B3b 订阅引擎操作层：只通过注入的 substore 客户端（每 app 实例）访问引擎，
 * 不 import 旧 src/substore.js；上游返回只做白名单投影，错误沿用客户端固定文案。
 */
import { HttpError } from '../../../infra/errors.js';
import type { SubstoreClient, UpstreamRecord } from '../substore-client.js';
import {
  PENDING_CLEANUP_META_KEY,
  sanitizePendingIds,
  sanitizePendingNames,
} from './repository.js';
import type { PendingCleanupState, SubscriptionRepository } from './repository.js';
import type { PlatformDatabase } from '../../../types/db.js';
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

interface GhostReconcileRepo {
  localSubscriptionNames(): Set<string>;
  pendingCleanup(): PendingCleanupState;
  savePendingCleanup(state: PendingCleanupState): void;
  transaction<T>(fn: () => T): T;
  deleteState(name: string): void;
  setToken(name: string, token: string): void;
  deleteCheckData(name: string): void;
  deleteHiddenLinks(name: string): number[];
  clearReferencedContentCaches(name: string, options?: { includeHidden?: boolean }): number;
  cleanProfileReferences(name: string): number;
}

export interface GhostReconcileResult {
  reachable: boolean;
  removed: number;
  skipped: boolean;
}

/**
 * 引擎可达时以引擎成功返回的订阅名列表为权威，清理本地幽灵订阅残留：
 * state / access token / 隐藏链接（含引擎集合）/ 体检记录 / 关联引用。
 * 引擎未配置/不可达/超时/响应非法 → 零删除；空数组成功视为权威空。
 * 只删除引擎确认缺失的名称，且排除待清理名称（防同名重建误删）。
 */
function authoritativeEngineNames(raws: UpstreamRecord[]): Set<string> | null {
  if (!Array.isArray(raws)) return null;
  const names = new Set<string>();
  for (const raw of raws) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String((raw as { name?: unknown }).name ?? '').trim();
    if (!name) return null;
    names.add(name);
  }
  return names;
}

function protectedGhostNames(skipNames: Iterable<string>): Set<string> {
  const names = new Set<string>();
  for (const name of skipNames) {
    const value = String(name ?? '').trim();
    if (value) names.add(value);
  }
  return names;
}

function selectGhostNames(
  repo: GhostReconcileRepo,
  engineNames: Set<string>,
  pendingNames: Set<string>,
  protectedNames: Set<string>,
): string[] {
  return [...repo.localSubscriptionNames()]
    .filter(
      (name) => !engineNames.has(name) && !pendingNames.has(name) && !protectedNames.has(name),
    )
    .sort();
}

function deleteGhostLocalRecords(repo: GhostReconcileRepo, ghosts: string[]): number[] {
  const hiddenIds: number[] = [];
  repo.transaction(() => {
    for (const name of ghosts) {
      repo.deleteState(name);
      repo.setToken(name, '');
      repo.deleteCheckData(name);
      hiddenIds.push(...repo.deleteHiddenLinks(name));
      repo.clearReferencedContentCaches(name, { includeHidden: true });
      repo.cleanProfileReferences(name);
    }
    if (hiddenIds.length) {
      // 与本地删除同一事务先登记待清理，避免事务后 savePendingCleanup 失败丢 id。
      const current = repo.pendingCleanup();
      repo.savePendingCleanup({
        names: current.names,
        hiddenIds: [...new Set([...current.hiddenIds, ...hiddenIds])],
      });
    }
  });
  return hiddenIds;
}

async function cleanupGhostHiddenCollections(
  repo: GhostReconcileRepo,
  engine: SubscriptionEngine,
  hiddenIds: number[],
): Promise<void> {
  const succeeded: number[] = [];
  for (const id of hiddenIds) {
    try {
      await engine.deleteCollection(`__subdeck_agg_${id}`);
      succeeded.push(id);
    } catch {
      /* 未成功删除的 id 保留在待清理元数据里，下次对账重试 */
    }
  }
  if (!succeeded.length) return;
  try {
    const current = repo.pendingCleanup();
    const succeededSet = new Set(succeeded);
    repo.savePendingCleanup({
      names: current.names,
      hiddenIds: current.hiddenIds.filter((id) => !succeededSet.has(id)),
    });
  } catch {
    /* 移除已删除 id 失败时保留待清理；下次 deleteCollection 对 404 幂等 */
  }
}

export async function reconcileGhostSubscriptions(
  repo: GhostReconcileRepo,
  engine: SubscriptionEngine,
  { skipNames = [] }: { skipNames?: Iterable<string> } = {},
): Promise<GhostReconcileResult> {
  if (!engine.configured) return { reachable: false, removed: 0, skipped: true };
  let raws: UpstreamRecord[];
  try {
    raws = await engine.listRaw();
  } catch {
    return { reachable: false, removed: 0, skipped: true };
  }
  const engineNames = authoritativeEngineNames(raws);
  if (!engineNames) return { reachable: false, removed: 0, skipped: true };
  const pending = repo.pendingCleanup();
  const ghosts = selectGhostNames(
    repo,
    engineNames,
    new Set(pending.names),
    protectedGhostNames(skipNames),
  );
  if (!ghosts.length) return { reachable: true, removed: 0, skipped: false };
  const hiddenIds = deleteGhostLocalRecords(repo, ghosts);
  await cleanupGhostHiddenCollections(repo, engine, hiddenIds);
  return { reachable: true, removed: ghosts.length, skipped: false };
}

/**
 * 一次性启动整理：旧格式/损坏的待清理元数据直接清空或归一化；
 * 可按本地残留重建（空状态删除键），重复执行无变化，不阻塞启动/订阅操作。
 */
export function normalizePendingCleanupMetadata(db: PlatformDatabase, now: string): boolean {
  void now;
  const row = db
    .prepare('SELECT value FROM app_meta WHERE key = ?')
    .get(PENDING_CLEANUP_META_KEY) as { value?: string } | undefined;
  if (!row || row.value === undefined) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    db.prepare('DELETE FROM app_meta WHERE key = ?').run(PENDING_CLEANUP_META_KEY);
    return true;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    db.prepare('DELETE FROM app_meta WHERE key = ?').run(PENDING_CLEANUP_META_KEY);
    return true;
  }
  const record = parsed as Record<string, unknown>;
  const clean = {
    names: sanitizePendingNames(record.names),
    hiddenIds: sanitizePendingIds(record.hiddenIds),
  };
  // 只原样保留当前精确格式；旧格式/含额外键/重复/非法条目直接清空，避免误删引擎中的有效订阅，
  // 后续由幽灵对账按本地残留与引擎权威列表重算。
  const canonical =
    Object.keys(record).every((key) => key === 'names' || key === 'hiddenIds') &&
    JSON.stringify(record.names) === JSON.stringify(clean.names) &&
    JSON.stringify(record.hiddenIds) === JSON.stringify(clean.hiddenIds);
  if (canonical) return false;
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(PENDING_CLEANUP_META_KEY);
  return true;
}
