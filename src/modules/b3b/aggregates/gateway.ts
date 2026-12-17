/*
 * B3b aggregates 的 Sub-Store 操作（每 app 实例状态，不用模块级单例）：
 * 内部组合订阅名称/确保成员/删除 + 节点读取。错误脱敏由 client 统一处理。
 */
import { HttpError } from '../../../infra/errors.js';
import type { SubstoreClient, UpstreamRecord } from '../substore-client.js';

interface GatewayCollection {
  name: string;
  displayName: string;
  subscriptions: string[];
}

interface GatewayContext {
  client: SubstoreClient;
  synced: Map<string, string>;
  revisions: Map<string, number>;
  queues: Map<string, Promise<void>>;
}

interface EnsureCollectionOptions {
  displayName?: unknown;
  force?: boolean;
  revision?: unknown;
  readCurrentRevision?: (() => unknown) | null;
}

export function collectionName(aggregateId: unknown): string {
  const id = Number(aggregateId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, '聚合 ID 无效', { code: 'validation_failed' });
  }
  return `__subdeck_agg_${id}`;
}

function readName(name: unknown): string {
  const key = String(name ?? '').trim();
  if (!key) throw new HttpError(400, '组合订阅名称不能为空', { code: 'validation_failed' });
  return key;
}

async function listCollections(ctx: GatewayContext): Promise<GatewayCollection[]> {
  const rows = await ctx.client.parseList('/api/collections', '组合订阅');
  return rows
    .map((item) => ({
      name: String(item?.name || '').trim(),
      displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
      subscriptions: Array.isArray(item?.subscriptions) ? item.subscriptions.map(String) : [],
    }))
    .filter((item) => item.name);
}

async function createCollection(
  ctx: GatewayContext,
  name: string,
  displayName: unknown,
  subscriptions: string[],
): Promise<void> {
  await ctx.client.requestJson(
    '/api/collections',
    { method: 'POST', body: { name, displayName, subscriptions } },
    '组合订阅',
  );
}

async function updateCollection(
  ctx: GatewayContext,
  name: string,
  subscriptions: string[],
  displayName: string,
): Promise<void> {
  await ctx.client.requestJson(
    `/api/collection/${encodeURIComponent(name)}`,
    { method: 'PATCH', body: { subscriptions, ...(displayName ? { displayName } : {}) } },
    '组合订阅',
  );
}

function normalizeMemberNames(subscriptions: unknown): string[] {
  const names: string[] = [];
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

async function syncCollection(
  ctx: GatewayContext,
  key: string,
  names: string[],
  displayName: string,
): Promise<void> {
  const collections = await listCollections(ctx);
  const existing = collections.find((item) => item.name === key);
  if (!existing) {
    try {
      await createCollection(ctx, key, displayName, names);
    } catch (err) {
      const error = err as { status?: unknown } | null | undefined;
      if (error?.status !== 409) throw err;
      await updateCollection(ctx, key, names, displayName);
    }
    return;
  }
  const current = existing.subscriptions;
  const sameMembers =
    current.length === names.length && current.every((value, index) => value === names[index]);
  const sameDisplay = !displayName || existing.displayName === displayName;
  if (!sameMembers || !sameDisplay) {
    await updateCollection(ctx, key, names, displayName);
  }
}

function enqueueFor(ctx: GatewayContext, key: string, task: () => Promise<void>): Promise<void> {
  const previous = ctx.queues.get(key) || Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  ctx.queues.set(key, tail);
  const cleanup = () => {
    if (ctx.queues.get(key) === tail) ctx.queues.delete(key);
  };
  void tail.then(cleanup, cleanup);
  return run;
}

function revisionOf(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : undefined;
}

async function ensureAggregateCollection(
  ctx: GatewayContext,
  name: unknown,
  subscriptions: unknown,
  {
    displayName = '',
    force = false,
    revision: rawRevision,
    readCurrentRevision,
  }: EnsureCollectionOptions = {},
): Promise<string> {
  const key = readName(name);
  const names = normalizeMemberNames(subscriptions);
  const display = String(displayName || '').slice(0, 200);
  const signature = JSON.stringify({ subscriptions: names, displayName: display });
  const revision = revisionOf(rawRevision);
  const noteRevision = (value: number | undefined): void => {
    if (value === undefined) return;
    const current = ctx.revisions.get(key);
    if (current === undefined || value > current) ctx.revisions.set(key, value);
  };
  const isStale = (): boolean => {
    if (revision === undefined) return false;
    const latest = ctx.revisions.get(key);
    if (latest !== undefined && latest > revision) return true;
    if (typeof readCurrentRevision !== 'function') return false;
    try {
      const current = revisionOf(readCurrentRevision());
      if (current === undefined) return false;
      noteRevision(current);
      return current > revision;
    } catch {
      return false;
    }
  };
  if (revision !== undefined) noteRevision(revision);
  if (isStale()) return key;
  if (!force && ctx.synced.get(key) === signature) return key;
  await enqueueFor(ctx, key, async () => {
    if (isStale()) return;
    if (!force && ctx.synced.get(key) === signature) return;
    try {
      await syncCollection(ctx, key, names, display);
      // 同步期间若有更新的保存/公开快照代际，不得把旧签名写回 synced。
      if (!isStale()) {
        ctx.synced.set(key, signature);
        if (revision !== undefined) noteRevision(revision);
      }
    } catch (err) {
      ctx.synced.delete(key);
      throw err;
    }
  });
  return key;
}

async function deleteAggregateCollection(ctx: GatewayContext, name: unknown): Promise<void> {
  const key = String(name || '').trim();
  if (!key) return;
  await enqueueFor(ctx, key, async () => {
    ctx.synced.delete(key);
    try {
      await ctx.client.requestJson(
        `/api/collection/${encodeURIComponent(key)}`,
        { method: 'DELETE' },
        '组合订阅',
      );
    } catch (err) {
      const error = err as { status?: unknown } | null | undefined;
      if (error?.status !== 404) throw err;
    }
  });
}

function parseProxyLine(line: string): UpstreamRecord | null {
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

async function fetchCollectionProxies(
  ctx: GatewayContext,
  name: unknown,
): Promise<UpstreamRecord[]> {
  const key = readName(name);
  const path = `/download/collection/${encodeURIComponent(key)}`;
  const options = { headers: { Accept: '*/*' } };
  let text: string;
  try {
    text = await ctx.client.request(path, options);
  } catch (err) {
    // 严格生成失败且是引擎内容错误时，忽略失效的远端子订阅再取一次，避免整包生成失败。
    if (!(err instanceof HttpError) || err.status !== 502) throw err;
    text = await ctx.client.request(`${path}?ignoreFailedRemoteSub=true`, options);
  }
  const proxies: UpstreamRecord[] = [];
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

export function createSubstoreGateway(client: SubstoreClient) {
  const ctx: GatewayContext = {
    client,
    synced: new Map(),
    revisions: new Map(),
    queues: new Map(),
  };
  return {
    configured: client.configured,
    aggregateCollectionName: collectionName,
    listCollections: () => listCollections(ctx),
    ensureAggregateCollection: (
      ...args: [name: unknown, subscriptions: unknown, options?: EnsureCollectionOptions]
    ) => ensureAggregateCollection(ctx, ...args),
    deleteAggregateCollection: (...args: [name: unknown]) =>
      deleteAggregateCollection(ctx, ...args),
    fetchCollectionProxies: (...args: [name: unknown]) => fetchCollectionProxies(ctx, ...args),
  };
}
