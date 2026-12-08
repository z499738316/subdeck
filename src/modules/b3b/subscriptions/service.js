/*
 * B3b subscriptions 3.0 管理服务：不可变 ID、引擎 CRUD、本地状态/密钥与隐藏链接。
 * 只使用注入 db/crypto/substore；所有 ID→名称在请求内解析；响应白名单在 views.js。
 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../service.js';
import { resolveSubscriptionName } from '../service.js';
import {
  normalizeSubscriptionInput,
  readAccessTokenChange,
  readSubscriptionName,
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

function unavailable() {
  return new HttpError(503, '订阅引擎尚未启动', { code: 'unavailable' });
}

function notFound() {
  return new HttpError(404, '订阅不存在', { code: 'not_found' });
}

function nameImmutable() {
  return new HttpError(422, '订阅名称不可修改', {
    code: 'subscription_name_immutable',
    fieldErrors: [{ path: 'body.name', message: '订阅名称创建后不可修改，请改用 displayName' }],
  });
}

function disabled() {
  return new HttpError(409, '代理订阅停用，请先启用后再创建公开链接', {
    code: 'subscription_disabled',
  });
}

function contextOf(repo, raw) {
  const name = String(raw?.name || '');
  return {
    enabled: repo.isEnabled(name),
    link: repo.findHiddenLink(name),
    hasAccessToken: repo.hasToken(name),
  };
}

function summaryOf(repo, raw) {
  return subscriptionSummary(raw, contextOf(repo, raw));
}

function applyTokenChange(repo, name, change) {
  if (!change) return;
  const token = change.clear ? '' : change.token || '';
  repo.setToken(name, token);
  repo.syncHiddenToken(name, token);
}

function tokenChangeLabel(before, after) {
  if (before === after) return '';
  if (!before) return 'set';
  if (!after) return 'cleared';
  return 'updated';
}

async function resolveRaw({ engine }, id) {
  const name = resolveSubscriptionName(id, await engine.names());
  if (!name) throw notFound();
  return { name, raw: await engine.requireRaw(name) };
}

async function overview({ repo, engine }) {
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

async function list({ repo, engine }, query = {}) {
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

async function create({ repo, engine }, input = {}) {
  if (!engine.configured) throw unavailable();
  const body = normalizeSubscriptionInput(input, { create: true });
  if ((await engine.names()).has(body.name)) {
    throw new HttpError(409, `订阅「${body.name}」已存在`, { code: 'conflict' });
  }
  const change = readAccessTokenChange(input);
  const data = await engine.create(body);
  const name = String(data?.name || body.name);
  applyTokenChange(repo, name, change);
  const raw = { ...data, name };
  return {
    subscription: summaryOf(repo, raw),
    audit: {
      enabled: repo.isEnabled(name),
      source: raw.source === 'local' ? 'local' : 'remote',
      accessTokenChange: change ? (change.clear ? 'cleared' : 'set') : '',
    },
  };
}

async function preview({ engine }, input = {}) {
  if (!engine.configured) throw unavailable();
  return engine.preview(normalizeSubscriptionInput(input, { create: true }));
}

async function get({ repo, engine }, id) {
  if (!engine.configured) throw unavailable();
  const { raw } = await resolveRaw({ repo, engine }, id);
  return subscriptionDetail(raw, contextOf(repo, raw));
}

function assertSubmittedName(input, name) {
  if (input.name === undefined) return;
  if (readSubscriptionName(input, { required: true }) !== name) throw nameImmutable();
}

async function update({ repo, engine }, id, input = {}) {
  if (!engine.configured) throw unavailable();
  const { name, raw } = await resolveRaw({ repo, engine }, id);
  assertSubmittedName(input, name);
  const body = normalizeSubscriptionInput(input, { create: false });
  delete body.name;
  const change = readAccessTokenChange(input);
  const beforeToken = repo.getToken(name);
  const data = await engine.update(name, body);
  if (String(data?.name || name) !== name) {
    throw new HttpError(409, '订阅名称已被外部修改，请刷新后重试', { code: 'conflict' });
  }
  applyTokenChange(repo, name, change);
  const merged = { ...raw, ...data, name };
  return {
    subscription: summaryOf(repo, merged),
    audit: {
      accessTokenChange: tokenChangeLabel(beforeToken, repo.getToken(name)),
      accessTokenRequested: Boolean(change),
      displayNameChanged: String(merged.displayName || '') !== String(raw.displayName || ''),
    },
  };
}

async function remove({ repo, engine, onMembersRemoved }, id) {
  if (!engine.configured) throw unavailable();
  let name;
  let raw = null;
  try {
    ({ name, raw } = await resolveRaw({ repo, engine }, id));
  } catch (err) {
    // 引擎不可达时按本地引用反查名称（与旧降级口径一致）；查不到才按 404/502 处理。
    name = repo.findNameById?.(id) || null;
    if (!name) throw err;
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

async function setEnabled({ repo, engine }, id, enabled) {
  if (!engine.configured) throw unavailable();
  const { name, raw } = await resolveRaw({ repo, engine }, id);
  repo.setState(name, enabled);
  return { subscription: summaryOf(repo, raw), audit: { enabled: Boolean(enabled) } };
}

async function createLink({ repo, engine }, id, input = {}, baseUrl = '') {
  if (!engine.configured) throw unavailable();
  const { name, raw } = await resolveRaw({ repo, engine }, id);
  if (!repo.isEnabled(name)) throw disabled();
  // 格式/选项必须在任何写操作之前校验，错误请求不得产生副作用。
  const format = resolveLinkFormat(input);
  const options = readFormatOptions(input);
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
}) {
  if (!db) throw new Error('createSubscriptionsServices 需要 db');
  const ctx = {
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
