/*
 * B3b subscriptions 3.0 管理服务：不可变 ID、引擎 CRUD、本地状态/密钥与隐藏链接。
 * 只使用注入 db/crypto/substore；所有 ID→名称在请求内解析；响应白名单在 views.js。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { SubstoreClient, UpstreamRecord } from '../substore-client.js';
import type { PreviewResult, SubscriptionEngine } from './engine.js';
import type { AccessTokenChange, SubscriptionPayload } from './input.js';
import type { LinkOptions, SubscriptionFormat } from './links.js';
import type { SubscriptionCrypto, SubscriptionRepository } from './repository.js';
import type {
  CollectionView,
  SubscriptionContext,
  SubscriptionDetail,
  SubscriptionFields,
} from './views.js';
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../service.js';
import { resolveSubscriptionName } from '../service.js';
import {
  effectiveSubscriptionState,
  normalizeSubscriptionInput,
  readAccessTokenChange,
  readSubscriptionName,
  validateSubscriptionState,
} from './input.js';
import { createSubscriptionEngine } from './engine.js';
import { createSubscriptionRepository } from './repository.js';
import {
  collectionView,
  filterSubscriptions,
  subscriptionDetail,
  subscriptionSummary,
} from './views.js';
import {
  ensureSubscriptionLink,
  readFormatOptions,
  resolveLinkFormat,
  subscriptionLinkUrl,
} from './links.js';

interface ServiceContext {
  repo: SubscriptionRepository;
  engine: SubscriptionEngine;
  onMembersRemoved?: ((aggregateIds: number[]) => void) | null;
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
}

export interface SubscriptionEnabledResult {
  subscription: SubscriptionFields;
  audit: { enabled: boolean };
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

function contextOf(repo: SubscriptionRepository, raw: UpstreamRecord): SubscriptionContext {
  const name = String(raw?.name || '');
  return {
    enabled: repo.isEnabled(name),
    link: repo.findHiddenLink(name),
    hasAccessToken: repo.hasToken(name),
  };
}

function summaryOf(repo: SubscriptionRepository, raw: UpstreamRecord): SubscriptionFields {
  return subscriptionSummary(raw, contextOf(repo, raw));
}

function applyTokenChange(
  repo: SubscriptionRepository,
  name: string,
  change: AccessTokenChange | null,
): void {
  if (!change) return;
  const token = change.clear ? '' : change.token || '';
  repo.setToken(name, token);
  repo.syncHiddenToken(name, token);
}

function tokenChangeLabel(before: string, after: string): string {
  if (before === after) return '';
  if (!before) return 'set';
  if (!after) return 'cleared';
  return 'updated';
}

async function resolveRaw(
  { engine }: ServiceContext,
  id: string,
): Promise<{ name: string; raw: UpstreamRecord }> {
  const name = resolveSubscriptionName(id, await engine.names());
  if (!name) throw notFound();
  return { name, raw: await engine.requireRaw(name) };
}

async function overview({ repo, engine }: ServiceContext): Promise<SubscriptionsOverview> {
  if (!engine.configured) {
    return { configured: false, reachable: false, collections: [], subscriptions: [], error: '' };
  }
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
      ? subscriptionsResult.value.filter((raw) => raw?.name).map((raw) => summaryOf(repo, raw))
      : [];
  return {
    configured: true,
    reachable: collectionsResult.status === 'fulfilled',
    collections,
    subscriptions,
    error:
      collectionsResult.status === 'rejected' || subscriptionsResult.status === 'rejected'
        ? '无法连接订阅引擎'
        : '',
  };
}

async function list(
  { repo, engine }: ServiceContext,
  query: Record<string, unknown> = {},
): Promise<SubscriptionsListResult> {
  if (!engine.configured) throw unavailable();
  const { page, pageSize } = readPagination(query);
  const raws = (await engine.listRaw()).filter((raw) => raw?.name);
  const items = filterSubscriptions(
    raws.map((raw) => ({ raw, view: summaryOf(repo, raw) })),
    query,
  );
  const slice = items.slice((page - 1) * pageSize, page * pageSize).map((item) => item.view);
  return { items: slice, pagination: paginationOf({ page, pageSize, total: items.length }) };
}

async function create(
  { repo, engine }: ServiceContext,
  input: Record<string, unknown> = {},
): Promise<SubscriptionMutationResult> {
  if (!engine.configured) throw unavailable();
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
  const raw: UpstreamRecord = { ...data, name };
  return {
    subscription: summaryOf(repo, raw),
    audit: {
      enabled: repo.isEnabled(name),
      source: raw.source === 'local' ? 'local' : 'remote',
      accessTokenChange: change ? (change.clear ? 'cleared' : 'set') : '',
    },
  };
}

async function preview(
  { engine }: ServiceContext,
  input: Record<string, unknown> = {},
): Promise<PreviewResult> {
  if (!engine.configured) throw unavailable();
  return engine.preview(normalizeSubscriptionInput(input, { create: true }));
}

async function get({ repo, engine }: ServiceContext, id: string): Promise<SubscriptionDetail> {
  if (!engine.configured) throw unavailable();
  const { raw } = await resolveRaw({ repo, engine }, id);
  return subscriptionDetail(raw, contextOf(repo, raw));
}

function assertSubmittedName(input: Record<string, unknown>, name: string): void {
  if (input.name === undefined) return;
  if (readSubscriptionName(input, { required: true }) !== name) throw nameImmutable();
}

async function update(
  { repo, engine }: ServiceContext,
  id: string,
  input: Record<string, unknown> = {},
): Promise<SubscriptionUpdateResult> {
  if (!engine.configured) throw unavailable();
  const { name, raw } = await resolveRaw({ repo, engine }, id);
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
  const data = await engine.update(name, body);
  if (String(data?.name || name) !== name) {
    throw new HttpError(409, '订阅名称已被外部修改，请刷新后重试', { code: 'conflict' });
  }
  applyTokenChange(repo, name, change);
  const merged: UpstreamRecord = { ...raw, ...data, name };
  return {
    subscription: summaryOf(repo, merged),
    audit: {
      accessTokenChange: tokenChangeLabel(beforeToken, repo.getToken(name)),
      accessTokenRequested: Boolean(change),
      displayNameChanged: String(merged.displayName || '') !== String(raw.displayName || ''),
    },
  };
}

async function remove(
  { repo, engine, onMembersRemoved }: ServiceContext,
  id: string,
): Promise<SubscriptionRemoveResult> {
  if (!engine.configured) throw unavailable();
  let name: string;
  let raw: UpstreamRecord | null = null;
  try {
    ({ name, raw } = await resolveRaw({ repo, engine }, id));
  } catch (err) {
    // 引擎不可达时按本地引用反查名称（与旧降级口径一致）；查不到才按 404/502 处理。
    const fallbackName = repo.findNameById?.(id) || null;
    if (!fallbackName) throw err;
    name = fallbackName;
  }
  await engine.remove(name);
  repo.deleteState(name);
  repo.setToken(name, '');
  repo.deleteCheckData(name);
  const hiddenIds = repo.deleteHiddenLinks(name);
  const referencedAggregateIds = repo.listReferencedAggregateIds(name);
  const clearedAggregates = repo.clearReferencedContentCaches(name);
  // 统计序列失效为 best-effort：失败不影响订阅删除。
  try {
    onMembersRemoved?.(referencedAggregateIds);
  } catch {
    /* 统计域失效失败不阻塞删除 */
  }
  for (const aggregateId of hiddenIds) {
    try {
      await engine.deleteCollection(`__subdeck_agg_${aggregateId}`);
    } catch {
      /* 引擎集合清理 best-effort，不回滚本地删除 */
    }
  }
  return {
    name,
    displayName: String(raw?.displayName || ''),
    clearedAggregates,
    hiddenIds,
  };
}

async function setEnabled(
  { repo, engine }: ServiceContext,
  id: string,
  enabled: boolean,
): Promise<SubscriptionEnabledResult> {
  if (!engine.configured) throw unavailable();
  const { name, raw } = await resolveRaw({ repo, engine }, id);
  repo.setState(name, enabled);
  return { subscription: summaryOf(repo, raw), audit: { enabled: Boolean(enabled) } };
}

async function createLink(
  { repo, engine }: ServiceContext,
  id: string,
  input: Record<string, unknown> = {},
  baseUrl = '',
): Promise<SubscriptionLinkResult> {
  if (!engine.configured) throw unavailable();
  const { name, raw } = await resolveRaw({ repo, engine }, id);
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
    repo: createSubscriptionRepository({ db, crypto, clock }),
    engine: createSubscriptionEngine(substore),
    onMembersRemoved,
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
    dispose() {},
  };
}
