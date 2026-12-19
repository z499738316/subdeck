/* B3b 订阅引擎操作层：只通过注入的 substore 客户端（每 app 实例）访问引擎，不 import 旧 src/substore.js。 */
import { HttpError } from '../../../infra/errors.js';
import type { SubstoreClient, UpstreamRecord } from '../substore-client.js';
import {
  PENDING_CLEANUP_META_KEY,
  sanitizePendingIds,
  sanitizePendingNames,
} from './repository.js';
import type { PendingCleanupState, SubscriptionRepository } from './repository.js';
import type { PlatformDatabase } from '../../../types/db.js';
import { SUBSCRIPTION_ID_PATTERN, resolveSubscriptionName } from '../subscription-id.js';
import {
  assertEngineDeadline,
  engineUnavailable,
  isEngineTimeoutError,
  remainingEngineTimeout,
  type EngineCallBudget,
} from './host-input.js';
const PREVIEW_TIMEOUT_MS = 90_000;
export type { EngineCallBudget } from './host-input.js';
export interface PreviewResult {
  originalCount: number;
  processedCount: number;
}
export interface SubscriptionEngine {
  configured: boolean;
  listRaw(timeoutMs?: number): Promise<UpstreamRecord[]>;
  listCollections(): Promise<UpstreamRecord[]>;
  names(timeoutMs?: number): Promise<Set<string>>;
  findByName(items: UpstreamRecord[], name: string): UpstreamRecord | null;
  requireRaw(name: string, timeoutMs?: number): Promise<UpstreamRecord>;
  create(body: Record<string, unknown>, timeoutMs?: number): Promise<UpstreamRecord>;
  update(name: string, body: Record<string, unknown>, timeoutMs?: number): Promise<UpstreamRecord>;
  remove(name: string, timeoutMs?: number): Promise<void>;
  preview(input: Record<string, unknown>): Promise<PreviewResult>;
  ensureCollection(name: string, members: string[], displayName?: unknown): Promise<string>;
  deleteCollection(name: string, timeoutMs?: number): Promise<void>;
}
function subscriptionName(item: UpstreamRecord | null | undefined): string {
  return String(item?.name || '').trim();
}
async function listRaw(substore: SubstoreClient, timeoutMs?: number): Promise<UpstreamRecord[]> {
  return timeoutMs === undefined
    ? substore.listSubscriptions()
    : substore.listSubscriptions(timeoutMs);
}
function findByName(items: UpstreamRecord[], name: string): UpstreamRecord | null {
  return items.find((item) => subscriptionName(item) === name) || null;
}
async function requireRaw(
  substore: SubstoreClient,
  name: string,
  timeoutMs?: number,
): Promise<UpstreamRecord> {
  const found = findByName(await listRaw(substore, timeoutMs), name);
  if (!found) throw new HttpError(404, `订阅「${name}」不存在`);
  return found;
}
function timeoutOption(timeoutMs: number | undefined): { timeout?: number } {
  return timeoutMs === undefined ? {} : { timeout: timeoutMs };
}
async function create(
  substore: SubstoreClient,
  body: Record<string, unknown>,
  timeoutMs?: number,
): Promise<UpstreamRecord> {
  const data = await substore.requestJson(
    '/api/subs',
    { method: 'POST', body, ...timeoutOption(timeoutMs) },
    '订阅',
  );
  return data && typeof data === 'object' ? data : body;
}
async function update(
  substore: SubstoreClient,
  name: string,
  body: Record<string, unknown>,
  timeoutMs?: number,
): Promise<UpstreamRecord> {
  const data = await substore.requestJson(
    `/api/sub/${encodeURIComponent(name)}`,
    { method: 'PATCH', body, ...timeoutOption(timeoutMs) },
    '订阅',
  );
  return data && typeof data === 'object' ? data : { ...body, name };
}
async function remove(substore: SubstoreClient, name: string, timeoutMs?: number): Promise<void> {
  await substore.requestJson(
    `/api/sub/${encodeURIComponent(name)}`,
    { method: 'DELETE', ...timeoutOption(timeoutMs) },
    '订阅',
  );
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
async function deleteCollection(
  substore: SubstoreClient,
  name: string,
  timeoutMs?: number,
): Promise<void> {
  try {
    await substore.requestJson(
      `/api/collection/${encodeURIComponent(name)}`,
      { method: 'DELETE', ...timeoutOption(timeoutMs) },
      '组合订阅',
    );
  } catch (err) {
    const error = err as { status?: unknown } | null | undefined;
    if (error?.status !== 404) throw err;
  }
}
export async function triggerSubscriptionSync(
  ctx: { repo: SubscriptionRepository; engine: SubscriptionEngine },
  rawId: unknown,
  options: { deadline?: number } = {},
): Promise<{ ok: true; id: string; synced: true }> {
  if (typeof rawId !== 'string' || !SUBSCRIPTION_ID_PATTERN.test(rawId)) {
    throw new HttpError(422, '订阅 ID 无效', { code: 'invalid_params' });
  }
  const { deadline } = options;
  await reconcilePendingCleanup(ctx.repo, ctx.engine, { deadline });
  assertEngineDeadline(deadline);
  if (!ctx.engine.configured) {
    throw engineUnavailable();
  }
  let raws: UpstreamRecord[];
  try {
    raws = await ctx.engine.listRaw(remainingEngineTimeout(deadline));
  } catch {
    throw engineUnavailable();
  }
  assertEngineDeadline(deadline);
  const pending = new Set(ctx.repo.pendingCleanup().names);
  const names = raws
    .map((raw) => String(raw?.name || '').trim())
    .filter((name) => name && !pending.has(name));
  const name = resolveSubscriptionName(rawId, names);
  if (!name) throw new HttpError(404, '订阅不存在', { code: 'not_found' });
  ctx.repo.clearReferencedContentCaches(name, { includeHidden: true });
  return { ok: true as const, id: rawId, synced: true as const };
}
export function createSubscriptionEngine(substore: SubstoreClient): SubscriptionEngine {
  return {
    configured: Boolean(substore.configured),
    listRaw: (timeoutMs) => listRaw(substore, timeoutMs),
    listCollections: () => substore.listCollections(),
    names: (timeoutMs) =>
      timeoutMs === undefined
        ? substore.subscriptionNames()
        : substore.subscriptionNames(timeoutMs),
    findByName,
    requireRaw: (name, timeoutMs) => requireRaw(substore, name, timeoutMs),
    create: (body, timeoutMs) => create(substore, body, timeoutMs),
    update: (name, body, timeoutMs) => update(substore, name, body, timeoutMs),
    remove: (name, timeoutMs) => remove(substore, name, timeoutMs),
    preview: (input) => preview(substore, input),
    ensureCollection: (name, members, displayName) =>
      ensureCollection(substore, name, members, displayName),
    deleteCollection: (name, timeoutMs) => deleteCollection(substore, name, timeoutMs),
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
export function resolveRemovalTarget(
  snapshot: { reachable: boolean; raws: UpstreamRecord[] },
  repo: Pick<SubscriptionRepository, 'pendingCleanup'>,
  id: string,
  localName: string | null,
): { name: string; raw: UpstreamRecord | null; nameInEngine: boolean } {
  if (snapshot.reachable) {
    const engineHit = activeRawName(repo, snapshot.raws)(id);
    if (engineHit) return { name: engineHit.name, raw: engineHit.raw, nameInEngine: true };
    if (localName) return { name: localName, raw: null, nameInEngine: false };
    throw new HttpError(404, '订阅不存在', { code: 'not_found' });
  }
  if (!localName) {
    throw new HttpError(503, '订阅引擎不可用或订阅不存在', { code: 'unavailable' });
  }
  return { name: localName, raw: null, nameInEngine: false };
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
> & { deleteMeta?: SubscriptionRepository['deleteMeta'] };
/** 引擎恢复后对账待删订阅/隐藏集合：仅删除仍待删且本地不存在的副本。 */
async function cleanupPendingHiddenId(
  repo: PendingRepo,
  engine: SubscriptionEngine,
  id: number,
  deadline?: number,
): Promise<boolean> {
  assertEngineDeadline(deadline);
  if (repo.aggregateRowExists(id)) return true;
  try {
    await engine.deleteCollection(`__subdeck_agg_${id}`, remainingEngineTimeout(deadline));
  } catch (err) {
    if (deadline !== undefined && (isEngineTimeoutError(err) || Date.now() >= deadline)) {
      throw engineUnavailable();
    }
    /* 保留待清理，不放大重试 */
    return false;
  }
  assertEngineDeadline(deadline);
  return true;
}
async function removePendingName(
  engine: SubscriptionEngine,
  name: string,
  deadline: number | undefined,
  engineNames: Set<string>,
  markDone: (name: string) => void,
): Promise<void> {
  try {
    await engine.remove(name, remainingEngineTimeout(deadline));
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) {
      engineNames.delete(name);
      markDone(name);
      return;
    }
    if (deadline !== undefined && (isEngineTimeoutError(err) || Date.now() >= deadline)) {
      throw engineUnavailable();
    }
    return;
  }
  assertEngineDeadline(deadline);
  engineNames.delete(name);
  markDone(name);
}
export async function reconcilePendingCleanup(
  repo: PendingRepo,
  engine: SubscriptionEngine,
  { deadline }: EngineCallBudget = {},
): Promise<void> {
  if (!engine.configured) return;
  const pending = repo.pendingCleanup();
  if (!pending.names.length && !pending.hiddenIds.length) return;
  assertEngineDeadline(deadline);
  let raws: UpstreamRecord[];
  try {
    raws = await engine.listRaw(remainingEngineTimeout(deadline));
  } catch (err) {
    if (deadline !== undefined && (isEngineTimeoutError(err) || Date.now() >= deadline)) {
      throw engineUnavailable();
    }
    return;
  }
  assertEngineDeadline(deadline);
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
        repo.deleteMeta?.(name);
      } catch {
        /* 体检/元数据残留清理失败不阻断待删对账 */
      }
    }
  };
  for (const name of pending.names) {
    assertEngineDeadline(deadline);
    if (local.has(name) || !engineNames.has(name)) {
      done(name);
      continue;
    }
    await removePendingName(engine, name, deadline, engineNames, done);
  }
  for (const id of pending.hiddenIds) {
    assertEngineDeadline(deadline);
    if (!(await cleanupPendingHiddenId(repo, engine, id, deadline))) continue;
    next.hiddenIds = next.hiddenIds.filter((item) => item !== id);
    changed = true;
  }
  assertEngineDeadline(deadline);
  if (changed) repo.savePendingCleanup(next);
}
/** 引擎可达删除时同步清理引擎副本与隐藏集合；失败保留待清理标记。 */
export async function cleanupRemovedEngine(
  repo: PendingRepo,
  engine: SubscriptionEngine,
  name: string,
  nameInEngine: boolean,
  hiddenIds: number[],
  { deadline }: EngineCallBudget = {},
): Promise<void> {
  let nameDone = !nameInEngine;
  if (nameInEngine) {
    assertEngineDeadline(deadline);
    try {
      await engine.remove(name, remainingEngineTimeout(deadline));
      assertEngineDeadline(deadline);
      nameDone = true;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) nameDone = true;
      else if (deadline !== undefined && (isEngineTimeoutError(err) || Date.now() >= deadline)) {
        throw engineUnavailable();
      }
    }
  }
  const doneIds = new Set<number>();
  for (const aggregateId of hiddenIds) {
    assertEngineDeadline(deadline);
    if (repo.aggregateRowExists(aggregateId)) {
      doneIds.add(aggregateId);
      continue;
    }
    try {
      await engine.deleteCollection(
        `__subdeck_agg_${aggregateId}`,
        remainingEngineTimeout(deadline),
      );
      assertEngineDeadline(deadline);
      doneIds.add(aggregateId);
    } catch (err) {
      if (deadline !== undefined && (isEngineTimeoutError(err) || Date.now() >= deadline)) {
        throw engineUnavailable();
      }
      /* 保留待清理 */
    }
  }
  assertEngineDeadline(deadline);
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
  deleteMeta(name: string): void;
  pruneMeta(keepNames: Iterable<string>): number;
}
export interface GhostReconcileResult {
  reachable: boolean;
  removed: number;
  skipped: boolean;
}
/** 引擎可达时以引擎名称列表为权威清理本地幽灵残留；不可达/非法响应零删除，排除待清理名称。 */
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
      repo.deleteMeta(name);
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
  const protectedNames = protectedGhostNames(skipNames);
  const keepMeta = new Set([...engineNames, ...pending.names, ...protectedNames]);
  repo.pruneMeta(keepMeta);
  const ghosts = selectGhostNames(repo, engineNames, new Set(pending.names), protectedNames);
  if (!ghosts.length) return { reachable: true, removed: 0, skipped: false };
  const hiddenIds = deleteGhostLocalRecords(repo, ghosts);
  await cleanupGhostHiddenCollections(repo, engine, hiddenIds);
  return { reachable: true, removed: ghosts.length, skipped: false };
}
/** 一次性启动整理：旧格式/损坏待清理元数据直接清空或归一化，可重复执行且不阻塞启动。 */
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
