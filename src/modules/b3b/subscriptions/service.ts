/*
 * B3b subscriptions 3.0 管理服务：不可变 ID、引擎 CRUD、本地状态/密钥与隐藏链接。
 * 只使用注入 db/crypto/substore；所有 ID→名称在请求内解析；响应白名单在 views.js。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { SubstoreClient, UpstreamRecord } from '../substore-client.js';
import type { PreviewResult, SubscriptionEngine } from './engine.js';
import type { SubscriptionPayload } from './input.js';
import type { LinkOptions, SubscriptionFormat } from './links.js';
import type { SubscriptionCrypto, SubscriptionRepository } from './repository.js';
import type { CollectionView, SubscriptionDetail, SubscriptionFields } from './views.js';
import { HttpError } from '../../../infra/errors.js';
import { internalErrorLogFields, moduleLogger } from '../../../infra/logger.js';
import { paginationOf, readPagination } from '../service.js';
import {
  effectiveSubscriptionState,
  normalizeSubscriptionInput,
  readAccessTokenChange,
  readSubscriptionName,
  validateSubscriptionState,
} from './input.js';
import {
  activeRawName,
  cleanupRemovedEngine,
  createSubscriptionEngine,
  engineSnapshot,
  reconcileGhostSubscriptions,
  reconcilePendingCleanup,
} from './engine.js';
import { createSubscriptionRepository } from './repository.js';
import { hasSubscriptionContentChanged } from './content-change.js';
import {
  applyTokenChange,
  collectionView,
  contextOf,
  filterSubscriptions,
  localSubscriptions,
  subscriptionDetail,
  summaryOf,
  tokenChangeLabel,
} from './views.js';
import {
  ensureSubscriptionLink,
  readFormatOptions,
  removeLocalSubscriptionData,
  resolveLinkFormat,
  subscriptionLinkUrl,
} from './links.js';

interface ServiceContext {
  db: PlatformDatabase;
  repo: SubscriptionRepository;
  engine: SubscriptionEngine;
  clock: () => number;
  onMembersRemoved?: ((aggregateIds: number[]) => void) | null;
  lock: { tail: Promise<unknown> };
}

export interface SubscriptionsOverview {
  configured: boolean;
  reachable: boolean;
  collections: CollectionView[];
  subscriptions: SubscriptionFields[];
  error: string;
}

export interface SubscriptionsListResult {
  items: SubscriptionFields[];
  pagination: ReturnType<typeof paginationOf>;
}

export interface SubscriptionMutationResult {
  subscription: SubscriptionFields;
  audit: {
    enabled: boolean;
    source: 'local' | 'remote';
    accessTokenChange: string;
  };
  warnings?: string[];
}

export interface SubscriptionUpdateResult {
  subscription: SubscriptionFields;
  audit: {
    accessTokenChange: string;
    accessTokenRequested: boolean;
    displayNameChanged: boolean;
  };
}

export interface SubscriptionRemoveResult {
  name: string;
  displayName: string;
  clearedAggregates: number;
  hiddenIds: number[];
  profilesUpdated: number;
  engineSyncPending: boolean;
}

export interface SubscriptionEnabledResult {
  subscription: SubscriptionFields;
  audit: { enabled: boolean; localOnly?: boolean };
  warnings?: string[];
}

export interface SubscriptionLinkResult {
  url: string;
  hasAccessToken: boolean;
  link: {
    id: number;
    slug: string;
    name: string;
    publicPath: string;
  };
  format: { id: string; label: string };
  audit: {
    created: boolean;
    hasAccessToken: boolean;
    target: string;
    includeUnsupportedProxy: boolean | undefined;
    prettyYaml: boolean | undefined;
    noFlow: boolean | undefined;
  };
}

export interface CreateSubscriptionsServicesOptions {
  db: PlatformDatabase;
  crypto: SubscriptionCrypto;
  substore: SubstoreClient;
  clock?: () => number;
  onMembersRemoved?: ((aggregateIds: number[]) => void) | null;
}

export interface SubscriptionsServices {
  configured: boolean;
  overview(): Promise<SubscriptionsOverview>;
  list(query: Record<string, unknown>): Promise<SubscriptionsListResult>;
  create(input: Record<string, unknown>): Promise<SubscriptionMutationResult>;
  preview(input: Record<string, unknown>): Promise<PreviewResult>;
  get(id: string): Promise<SubscriptionDetail>;
  update(id: string, input: Record<string, unknown>): Promise<SubscriptionUpdateResult>;
  remove(id: string): Promise<SubscriptionRemoveResult>;
  setEnabled(id: string, enabled: boolean): Promise<SubscriptionEnabledResult>;
  createLink(
    id: string,
    input: Record<string, unknown>,
    baseUrl: string,
  ): Promise<SubscriptionLinkResult>;
  reconcilePending(): Promise<void>;
  reconcileAll(): Promise<{ reachable: boolean; removed: number; pending: boolean }>;
  dispose(): void;
}

function unavailable(): HttpError {
  return new HttpError(503, '订阅引擎尚未启动', { code: 'unavailable' });
}

function notFound(): HttpError {
  return new HttpError(404, '订阅不存在', { code: 'not_found' });
}

function nameImmutable(): HttpError {
  return new HttpError(422, '订阅名称不可修改', {
    code: 'subscription_name_immutable',
    fieldErrors: [{ path: 'body.name', message: '订阅名称创建后不可修改，请改用 displayName' }],
  });
}

function disabled(): HttpError {
  return new HttpError(409, '代理订阅停用，请先启用后再创建公开链接', {
    code: 'subscription_disabled',
  });
}

function unavailableUnknown(): HttpError {
  return new HttpError(503, '订阅引擎不可用或订阅不存在', { code: 'unavailable' });
}

function unavailableEdit(): HttpError {
  return new HttpError(503, '订阅引擎不可达，修改未保存', { code: 'unavailable' });
}

function errorCodeOf(err: unknown): string {
  const extra = (err as { extra?: { code?: unknown } } | null | undefined)?.extra;
  return String(extra?.code || '');
}

function isEngineNetworkError(err: unknown): boolean {
  if (!(err instanceof HttpError)) return true;
  if (err.status === 404) return false;
  const code = errorCodeOf(err);
  return (
    err.status >= 500 || code === 'unavailable' || code === 'upstream_error' || code === 'timeout'
  );
}

function withLock<T>(ctx: ServiceContext, fn: () => Promise<T>): Promise<T> {
  const next = ctx.lock.tail.then(fn, fn);
  ctx.lock.tail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function reconcileLocked(ctx: ServiceContext): Promise<void> {
  await reconcilePendingCleanup(ctx.repo, ctx.engine);
}

async function reconcileGhostLocked(
  ctx: ServiceContext,
  { skipNames = [] }: { skipNames?: Iterable<string> } = {},
): Promise<{
  reachable: boolean;
  removed: number;
}> {
  try {
    const result = await reconcileGhostSubscriptions(ctx.repo, ctx.engine, { skipNames });
    return { reachable: result.reachable, removed: result.removed };
  } catch (err) {
    // 失败不阻断订阅操作；后台定期对账会继续重试（日志只含脱敏字段）。
    moduleLogger('subscriptions').warn('幽灵订阅对账失败', internalErrorLogFields(err));
    return { reachable: false, removed: 0 };
  }
}

async function resolveActiveRaw(
  ctx: ServiceContext,
  id: string,
): Promise<{ name: string; raw: UpstreamRecord }> {
  const raws = await ctx.engine.listRaw();
  const hit = activeRawName(ctx.repo, raws)(id);
  if (!hit) throw notFound();
  return hit;
}

async function overview(ctx: ServiceContext): Promise<SubscriptionsOverview> {
  return withLock(ctx, async () => {
    await reconcileLocked(ctx);
    const { repo, engine } = ctx;
    if (!engine.configured) {
      return {
        configured: false,
        reachable: false,
        collections: [],
        subscriptions: localSubscriptions(ctx.repo),
        error: '',
      };
    }
    const pending = new Set(repo.pendingCleanup().names);
    const [collectionsResult, subscriptionsResult] = await Promise.allSettled([
      engine.listCollections(),
      engine.listRaw(),
    ]);
    const collections =
      collectionsResult.status === 'fulfilled'
        ? collectionsResult.value.map(collectionView).filter((item) => item.name)
        : [];
    const subscriptions =
      subscriptionsResult.status === 'fulfilled'
        ? subscriptionsResult.value
            .filter((raw) => {
              const name = String(raw?.name || '').trim();
              return Boolean(name && !pending.has(name));
            })
            .map((raw) => summaryOf(repo, raw))
        : localSubscriptions(ctx.repo);
    const reached =
      collectionsResult.status === 'fulfilled' && subscriptionsResult.status === 'fulfilled';
    return {
      configured: true,
      reachable: reached,
      collections,
      subscriptions,
      error: reached ? '' : '无法连接订阅引擎',
    };
  });
}

async function list(
  ctx: ServiceContext,
  query: Record<string, unknown> = {},
): Promise<SubscriptionsListResult> {
  if (!ctx.engine.configured) throw unavailable();
  return withLock(ctx, async () => {
    await reconcileLocked(ctx);
    const { repo, engine } = ctx;
    const pending = new Set(repo.pendingCleanup().names);
    const { page, pageSize } = readPagination(query);
    const raws = (await engine.listRaw()).filter((raw) => {
      const name = String(raw?.name || '').trim();
      return Boolean(name && !pending.has(name));
    });
    const items = filterSubscriptions(
      raws.map((raw) => ({ raw, view: summaryOf(repo, raw) })),
      query,
    );
    const slice = items.slice((page - 1) * pageSize, page * pageSize).map((item) => item.view);
    return { items: slice, pagination: paginationOf({ page, pageSize, total: items.length }) };
  });
}

async function create(
  ctx: ServiceContext,
  input: Record<string, unknown> = {},
): Promise<SubscriptionMutationResult> {
  if (!ctx.engine.configured) throw unavailable();
  return withLock(ctx, async () => {
    const { repo, engine } = ctx;
    // 同名重建先与待删标记对账，禁止旧待清理任务误删新建副本。
    await reconcileLocked(ctx);
    const body: SubscriptionPayload = normalizeSubscriptionInput(input, { create: true });
    const requestedName = body.name;
    if (requestedName === undefined) {
      // create:true 的归一化已要求 name；缺失属归一化契约被破坏，与 base 后续读取抛错同为 5xx。
      throw new TypeError('订阅名称缺失');
    }
    if ((await engine.names()).has(requestedName)) {
      throw new HttpError(409, `订阅「${body.name}」已存在`, { code: 'conflict' });
    }
    const change = readAccessTokenChange(input);
    const data = await engine.create(body);
    const name = String(data?.name || body.name);
    applyTokenChange(repo, name, change);
    await reconcileGhostLocked(ctx, { skipNames: [name] });
    const raw: UpstreamRecord = { ...data, name };
    return {
      subscription: summaryOf(repo, raw),
      audit: {
        enabled: repo.isEnabled(name),
        source: raw.source === 'local' ? 'local' : 'remote',
        accessTokenChange: change ? (change.clear ? 'cleared' : 'set') : '',
      },
    };
  });
}

async function preview(
  { engine }: ServiceContext,
  input: Record<string, unknown> = {},
): Promise<PreviewResult> {
  if (!engine.configured) throw unavailable();
  return engine.preview(normalizeSubscriptionInput(input, { create: true }));
}

async function get(ctx: ServiceContext, id: string): Promise<SubscriptionDetail> {
  if (!ctx.engine.configured) throw unavailable();
  return withLock(ctx, async () => {
    await reconcileLocked(ctx);
    const { raw } = await resolveActiveRaw(ctx, id);
    return subscriptionDetail(raw, contextOf(ctx.repo, raw));
  });
}

function assertSubmittedName(input: Record<string, unknown>, name: string): void {
  if (input.name === undefined) return;
  if (readSubscriptionName(input, { required: true }) !== name) throw nameImmutable();
}

async function update(
  ctx: ServiceContext,
  id: string,
  input: Record<string, unknown> = {},
): Promise<SubscriptionUpdateResult> {
  if (!ctx.engine.configured) throw unavailableEdit();
  return withLock(ctx, async () => {
    await reconcileLocked(ctx);
    const { repo, engine } = ctx;
    let hit: { name: string; raw: UpstreamRecord };
    try {
      hit = await resolveActiveRaw(ctx, id);
    } catch (err) {
      if (isEngineNetworkError(err)) throw unavailableEdit();
      throw err;
    }
    const { name, raw } = hit;
    assertSubmittedName(input, name);
    const body: SubscriptionPayload = normalizeSubscriptionInput(input, { create: false });
    delete body.name;
    // 更新按最终有效状态校验：未提交的来源/URL/内容/优先级字段沿用既有 raw。
    const effective = effectiveSubscriptionState(raw, body);
    validateSubscriptionState(effective);
    const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (body.url === undefined && effective.url !== rawUrl) {
      // 存量多行 URL 随本次更新统一为 LF，与 SubStore 消费口径一致。
      body.url = effective.url;
    }
    const change = readAccessTokenChange(input);
    const beforeToken = repo.getToken(name);
    let data: UpstreamRecord;
    try {
      data = await engine.update(name, body);
    } catch (err) {
      if (isEngineNetworkError(err)) throw unavailableEdit();
      throw err;
    }
    if (String(data?.name || name) !== name) {
      throw new HttpError(409, '订阅名称已被外部修改，请刷新后重试', { code: 'conflict' });
    }
    applyTokenChange(repo, name, change);
    const merged: UpstreamRecord = { ...raw, ...data, name };
    if (hasSubscriptionContentChanged(raw, merged)) {
      repo.clearReferencedContentCaches(name, { includeHidden: true });
    }
    await reconcileGhostLocked(ctx, { skipNames: [name] });
    return {
      subscription: summaryOf(repo, merged),
      audit: {
        accessTokenChange: tokenChangeLabel(beforeToken, repo.getToken(name)),
        accessTokenRequested: Boolean(change),
        displayNameChanged: String(merged.displayName || '') !== String(raw.displayName || ''),
      },
    };
  });
}

function resolveRemovalTarget(
  snapshot: { reachable: boolean; raws: UpstreamRecord[] },
  repo: SubscriptionRepository,
  id: string,
  localName: string | null,
): { name: string; raw: UpstreamRecord | null; nameInEngine: boolean } {
  if (snapshot.reachable) {
    const engineHit = activeRawName(repo, snapshot.raws)(id);
    if (engineHit) return { name: engineHit.name, raw: engineHit.raw, nameInEngine: true };
    if (localName) return { name: localName, raw: null, nameInEngine: false };
    throw notFound();
  }
  if (!localName) throw unavailableUnknown();
  return { name: localName, raw: null, nameInEngine: false };
}

async function removeLocked(ctx: ServiceContext, id: string): Promise<SubscriptionRemoveResult> {
  await reconcileLocked(ctx);
  const { repo, engine, db } = ctx;
  const snapshot = await engineSnapshot(ctx);
  const target = resolveRemovalTarget(snapshot, repo, id, repo.findNameById(id));
  const local = removeLocalSubscriptionData(db, repo, target.name);
  try {
    ctx.onMembersRemoved?.(local.referencedAggregateIds);
  } catch {
    /* 统计域失效失败不阻塞删除 */
  }
  if (snapshot.reachable) {
    await cleanupRemovedEngine(repo, engine, target.name, target.nameInEngine, local.hiddenIds);
  }
  await reconcileGhostLocked(ctx);
  const pendingFinal = repo.pendingCleanup();
  const pendingStill =
    !snapshot.reachable ||
    pendingFinal.names.includes(target.name) ||
    local.hiddenIds.some((item) => pendingFinal.hiddenIds.includes(item));
  return {
    name: target.name,
    displayName: String(target.raw?.displayName || ''),
    clearedAggregates: local.clearedAggregates,
    hiddenIds: local.hiddenIds,
    profilesUpdated: local.profilesUpdated,
    engineSyncPending: pendingStill,
  };
}

async function remove(ctx: ServiceContext, id: string): Promise<SubscriptionRemoveResult> {
  return withLock(ctx, () => removeLocked(ctx, id));
}

function localSetEnabled(
  ctx: ServiceContext,
  id: string,
  enabled: boolean,
): SubscriptionEnabledResult {
  const name = ctx.repo.findNameById(id);
  if (!name) throw unavailableUnknown();
  ctx.repo.setState(name, enabled);
  const raw: UpstreamRecord = { name };
  return {
    subscription: summaryOf(ctx.repo, raw),
    audit: { enabled: Boolean(enabled), localOnly: true },
    warnings: ['engine_unavailable_local_only'],
  };
}

async function setEnabled(
  ctx: ServiceContext,
  id: string,
  enabled: boolean,
): Promise<SubscriptionEnabledResult> {
  return withLock(ctx, async () => {
    await reconcileLocked(ctx);
    if (!ctx.engine.configured) return localSetEnabled(ctx, id, enabled);
    const snapshot = await engineSnapshot(ctx);
    if (!snapshot.reachable) return localSetEnabled(ctx, id, enabled);
    const hit = activeRawName(ctx.repo, snapshot.raws)(id);
    if (!hit) throw notFound();
    ctx.repo.setState(hit.name, enabled);
    await reconcileGhostLocked(ctx, { skipNames: [hit.name] });
    return {
      subscription: summaryOf(ctx.repo, hit.raw),
      audit: { enabled: Boolean(enabled) },
    };
  });
}

async function createLink(
  ctx: ServiceContext,
  id: string,
  input: Record<string, unknown> = {},
  baseUrl = '',
): Promise<SubscriptionLinkResult> {
  if (!ctx.engine.configured) throw unavailable();
  return withLock(ctx, async () => {
    await reconcileLocked(ctx);
    const { repo, engine } = ctx;
    const { name, raw } = await resolveActiveRaw(ctx, id);
    if (!repo.isEnabled(name)) throw disabled();
    // 格式/选项必须在任何写操作之前校验，错误请求不得产生副作用。
    const format: SubscriptionFormat = resolveLinkFormat(input);
    const options: LinkOptions = readFormatOptions(input);
    const token = repo.getToken(name);
    const { link, created } = await ensureSubscriptionLink({
      repo,
      engine,
      name,
      token,
      displayName: String(raw?.displayName || name),
    });
    repo.syncHiddenToken(name, token);
    await reconcileGhostLocked(ctx, { skipNames: [name] });
    return {
      url: subscriptionLinkUrl(baseUrl, link, token, format, options),
      hasAccessToken: Boolean(token),
      link: {
        id: Number(link.id),
        slug: link.slug,
        name: link.name,
        publicPath: link.publicPath,
      },
      format: { id: format.id, label: format.label },
      audit: {
        created,
        hasAccessToken: Boolean(token),
        target: format.id,
        includeUnsupportedProxy: options.includeUnsupportedProxy,
        prettyYaml: options.prettyYaml,
        noFlow: options.noFlow,
      },
    };
  });
}

export function createSubscriptionsServices({
  db,
  crypto,
  substore,
  clock = Date.now,
  onMembersRemoved = null,
}: CreateSubscriptionsServicesOptions): SubscriptionsServices {
  if (!db) throw new Error('createSubscriptionsServices 需要 db');
  const ctx: ServiceContext = {
    db,
    repo: createSubscriptionRepository({ db, crypto, clock }),
    engine: createSubscriptionEngine(substore),
    clock,
    onMembersRemoved,
    lock: { tail: Promise.resolve() },
  };
  return {
    configured: ctx.engine.configured,
    overview: () => overview(ctx),
    list: (query) => list(ctx, query),
    create: (input) => create(ctx, input),
    preview: (input) => preview(ctx, input),
    get: (id) => get(ctx, id),
    update: (id, input) => update(ctx, id, input),
    remove: (id) => remove(ctx, id),
    setEnabled: (id, enabled) => setEnabled(ctx, id, enabled),
    createLink: (id, input, baseUrl) => createLink(ctx, id, input, baseUrl),
    reconcilePending: () => withLock(ctx, () => reconcileLocked(ctx)),
    reconcileAll: () =>
      withLock(ctx, async () => {
        await reconcileLocked(ctx);
        const ghost = await reconcileGhostLocked(ctx);
        return {
          reachable: ghost.reachable,
          removed: ghost.removed,
          pending:
            ctx.repo.pendingCleanup().names.length + ctx.repo.pendingCleanup().hiddenIds.length > 0,
        };
      }),
    dispose() {},
  };
}
