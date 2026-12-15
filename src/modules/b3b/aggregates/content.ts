/* B3b aggregates profile 内容/隐藏链接：只读预览与显式 prepare-links 写路径。 */
import { createHash } from 'node:crypto';
import { normalizeProfileConfigCore } from '../../profile/service.js';
import { buildProfileContentCore } from '../../profile/service.js';
import { subscriptionIdForName } from '../service.js';
import { collectProfileRuleIds, hiddenLinkMap, parseJson } from './repository.js';
import type { ProfileContentResult } from '../../profile/content/core.js';
import type { B3bCrypto } from '../crypto.js';
import type { AggregateRow } from './repository.js';
import type {
  HiddenLinkEntry,
  HiddenLinkInput,
  HiddenLinkView,
  ResourceRow,
} from './repository-data.js';
import type { AggregateReadOverrides, InternalAggregate, ResourceView } from './views.js';

interface ProfileConfigLike {
  subscriptions?: { length?: number } | null;
  rules?: { length?: number } | null;
  groups?: { length?: number } | null;
  settings?: object | null;
  final?: unknown;
  [key: string]: unknown;
}

interface ProfileHelpersRepository {
  isSubscriptionEnabled(name: unknown): boolean;
  listSubscriptionStates(): Map<string, boolean>;
  findSubscriptionAccessToken(name: unknown): string;
  findSubscriptionAccessTokens(names: string[]): Map<string, string>;
  findHiddenLink(name: unknown): HiddenLinkView | null;
  listHiddenLinkEntries(): HiddenLinkEntry[];
  updateHiddenLinkToken(name: unknown, token: string | null, now: string): number;
  updateHiddenLinkTokenById(id: unknown, token: string | null | undefined, now: string): number;
  allocateSubscriptionSlug(): string;
  insertHiddenLink(link: HiddenLinkInput): number;
  findResourceRowsByIds(ids: number[]): Map<number, ResourceRow>;
  findAggregateRowsByIds(ids: number[]): Map<number, AggregateRow>;
  listEnabledUpstreamKeyCounts(ids: number[]): Map<number, number>;
}

interface ProfileHelpersViews {
  findAggregateById(id: unknown): InternalAggregate | null;
  findResourceById(id: unknown): ResourceView | null;
  rowToAggregate(
    row: AggregateRow | null,
    overrides?: AggregateReadOverrides,
  ): InternalAggregate | null;
  rowToResource(
    row: ResourceRow | null,
    upstreamKeyCounts?: Map<number, number>,
  ): ResourceView | null;
}

interface ProfileHelpersContext {
  repository: ProfileHelpersRepository;
  views: ProfileHelpersViews;
  crypto: B3bCrypto;
  clock: () => number;
}

interface ProfileHelpersDeps {
  repository: ProfileHelpersRepository;
  views: ProfileHelpersViews;
  crypto: B3bCrypto;
  clock?: () => number;
}

export function profileVersionText(config: ProfileConfigLike | null | undefined): string {
  const raw: ProfileConfigLike =
    config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const safe = {
    subscriptions: Array.isArray(raw.subscriptions)
      ? raw.subscriptions.map((item) => ({
          name: String(item?.name || ''),
          interval: Number(item?.interval) || 3600,
        }))
      : [],
    rules: Array.isArray(raw.rules)
      ? raw.rules.map((item) => ({
          type: item?.type === 'aggregate' ? 'aggregate' : 'resource',
          id: Number(item?.id) || 0,
          name: String(item?.name || ''),
          interval: Number(item?.interval) || 86400,
        }))
      : [],
    groups: Array.isArray(raw.groups)
      ? raw.groups.map((group) => ({
          name: String(group?.name || ''),
          type: String(group?.type || 'select'),
          builtin: Boolean(group?.builtin),
          members: Array.isArray(group?.members)
            ? group.members.map((member: { type?: unknown; name?: unknown } | null) => ({
                type: String(member?.type || ''),
                name: String(member?.name || ''),
              }))
            : [],
          testUrl: String(group?.testUrl || ''),
          interval: Number(group?.interval) || 300,
        }))
      : [],
    settings: { ...(raw.settings || {}) },
    final: String(raw.final || 'DIRECT'),
  };
  return `${JSON.stringify(safe, null, 2)}\n`;
}

export function profileVersionHash(config: ProfileConfigLike | null | undefined): string {
  return createHash('sha1').update(profileVersionText(config)).digest('hex');
}

export function summarizeProfileVersion(
  previousConfig: ProfileConfigLike | null | undefined,
  nextConfig: ProfileConfigLike | null | undefined,
) {
  const changed: string[] = [];
  for (const key of ['subscriptions', 'rules', 'groups', 'settings', 'final']) {
    if (JSON.stringify(previousConfig?.[key]) !== JSON.stringify(nextConfig?.[key]))
      changed.push(key);
  }
  return {
    subscriptions: nextConfig?.subscriptions?.length || 0,
    rules: nextConfig?.rules?.length || 0,
    groups: nextConfig?.groups?.length || 0,
    changed,
  };
}

function readAggregateRow(ctx: ProfileHelpersContext, id: unknown) {
  const aggregate = ctx.views.findAggregateById(id);
  if (!aggregate) return null;
  return {
    id: aggregate.id,
    slug: aggregate.slug,
    name: aggregate.name,
    kind: aggregate.kind,
    config: aggregate.config,
    enabled: aggregate.enabled,
    accessToken: aggregate.accessToken,
  };
}

function normalizeProfileConfig(
  ctx: ProfileHelpersContext,
  raw: unknown,
  options: { strict?: boolean; previous?: unknown } | undefined,
) {
  return normalizeProfileConfigCore(raw, options, {
    findResourceById: ctx.views.findResourceById,
    isSubscriptionEnabled: ctx.repository.isSubscriptionEnabled,
    readAggregateRow: (id: unknown) => readAggregateRow(ctx, id),
  });
}

function accessTokenFor(ctx: ProfileHelpersContext, name: unknown): string {
  const cipher = ctx.repository.findSubscriptionAccessToken(name);
  return cipher ? ctx.crypto.decryptSecret(cipher) || '' : '';
}

function ensureLink(ctx: ProfileHelpersContext, name: unknown) {
  const subscriptionName = String(name || '').trim();
  const accessToken = accessTokenFor(ctx, subscriptionName);
  const existing = ctx.repository.findHiddenLink(subscriptionName);
  if (existing) {
    if (existing.accessToken !== accessToken) {
      ctx.repository.updateHiddenLinkToken(
        subscriptionName,
        accessToken,
        new Date(ctx.clock()).toISOString(),
      );
    }
    return { link: existing, accessToken, created: false };
  }
  const slug = ctx.repository.allocateSubscriptionSlug();
  const displayName = `${subscriptionName.slice(0, 70)} · 订阅链接`;
  ctx.repository.insertHiddenLink({
    slug,
    name: displayName,
    subscriptionName,
    accessToken,
    now: new Date(ctx.clock()).toISOString(),
  });
  return {
    link: { slug, publicPath: `/sub/${slug}`, name: displayName },
    accessToken,
    created: true,
  };
}

function configuredSubscriptionNames(
  config: { subscriptions?: unknown } | null | undefined,
): string[] {
  const list = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
  const names: string[] = [];
  for (const item of list) {
    const name = String(item?.name || item || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function enabledSubscriptionNames(
  ctx: ProfileHelpersContext,
  config: { subscriptions?: unknown } | null | undefined,
): string[] {
  return configuredSubscriptionNames(config).filter((name) =>
    ctx.repository.isSubscriptionEnabled(name),
  );
}

function subscriptionLinkInfo(
  ctx: ProfileHelpersContext,
  name: unknown,
  { create = true }: { create?: boolean } = {},
) {
  if (create) {
    const result = ensureLink(ctx, name);
    return {
      slug: result.link.slug,
      publicPath: result.link.publicPath,
      accessToken: result.accessToken,
      created: result.created,
    };
  }
  const existing = ctx.repository.findHiddenLink(name);
  const accessToken = accessTokenFor(ctx, name);
  if (existing) {
    return { slug: existing.slug, publicPath: existing.publicPath, accessToken, created: false };
  }
  return { slug: '', publicPath: '/sub/', accessToken, created: false };
}

function buildProfileContent(
  ctx: ProfileHelpersContext,
  aggregate: InternalAggregate,
  options: { baseUrl?: unknown; maskTokens?: boolean; createLinks?: boolean } = {},
): ProfileContentResult {
  return buildProfileContentCore(aggregate, options, {
    normalizeProfileConfig: (raw: unknown, opts: { strict?: boolean } | undefined) =>
      normalizeProfileConfig(ctx, raw, opts),
    findResourceById: ctx.views.findResourceById,
    isSubscriptionEnabled: ctx.repository.isSubscriptionEnabled,
    readAggregateRow: (id: unknown) => readAggregateRow(ctx, id),
    subscriptionLinkInfo: (name: string, opts: { create?: boolean } | undefined) =>
      subscriptionLinkInfo(ctx, name, opts),
  });
}

interface ProfileRequestStore {
  hiddenEntries: HiddenLinkEntry[];
  hiddenByName: Map<string, HiddenLinkView[]>;
  tokenCiphers: Map<string, string>;
  plainTokens: Map<string, string>;
  resourceRows: Map<number, ResourceRow>;
  resourceViews: Map<number, ResourceView | null>;
  resourceIds: Set<number>;
  upstreamCounts: Map<number, number>;
  aggregateRows: Map<number, AggregateRow>;
  aggregateViews: Map<number, InternalAggregate | null>;
  aggregateIds: Set<number>;
  updatedLinkIds: Set<number>;
  isEnabled(name: unknown): boolean;
}

interface ProfileRequestHandle {
  aggregate: InternalAggregate;
  buildProfile(
    aggregate: InternalAggregate,
    options: { baseUrl?: unknown; maskTokens?: boolean },
  ): ProfileContentResult;
}

function createProfileRequestStore(
  ctx: ProfileHelpersContext,
  config: { subscriptions?: unknown; rules?: unknown } | null | undefined,
): ProfileRequestStore {
  const names = configuredSubscriptionNames(config);
  const ruleIds = collectProfileRuleIds(config);
  const states = ctx.repository.listSubscriptionStates();
  const tokenCiphers = names.length
    ? ctx.repository.findSubscriptionAccessTokens(names)
    : new Map<string, string>();
  const hiddenEntries = ctx.repository.listHiddenLinkEntries();
  const resourceRows = ruleIds.resourceIds.length
    ? ctx.repository.findResourceRowsByIds(ruleIds.resourceIds)
    : new Map<number, ResourceRow>();
  const upstreamCounts = ruleIds.resourceIds.length
    ? ctx.repository.listEnabledUpstreamKeyCounts(ruleIds.resourceIds)
    : new Map<number, number>();
  const aggregateRows = ruleIds.aggregateIds.length
    ? ctx.repository.findAggregateRowsByIds(ruleIds.aggregateIds)
    : new Map<number, AggregateRow>();
  return {
    hiddenEntries,
    hiddenByName: hiddenLinkMap(hiddenEntries),
    tokenCiphers,
    plainTokens: new Map<string, string>(),
    resourceRows,
    resourceViews: new Map<number, ResourceView | null>(),
    resourceIds: new Set(ruleIds.resourceIds),
    upstreamCounts,
    aggregateRows,
    aggregateViews: new Map<number, InternalAggregate | null>(),
    aggregateIds: new Set(ruleIds.aggregateIds),
    updatedLinkIds: new Set<number>(),
    isEnabled: (name: unknown) => {
      const key = String(name ?? '');
      return states.has(key) ? states.get(key) === true : true;
    },
  };
}

function requestAccessToken(
  ctx: ProfileHelpersContext,
  store: ProfileRequestStore,
  name: unknown,
): string {
  const key = String(name ?? '').trim();
  if (store.plainTokens.has(key)) return store.plainTokens.get(key) || '';
  const cipher = store.tokenCiphers.get(key) || '';
  const plain = cipher ? ctx.crypto.decryptSecret(cipher) || '' : '';
  store.plainTokens.set(key, plain);
  return plain;
}

function requestFindResource(
  ctx: ProfileHelpersContext,
  store: ProfileRequestStore,
  id: unknown,
): ResourceView | null {
  const key = Number(id);
  if (store.resourceViews.has(key)) return store.resourceViews.get(key) ?? null;
  let value: ResourceView | null;
  if (store.resourceRows.has(key)) {
    value = ctx.views.rowToResource(store.resourceRows.get(key) || null, store.upstreamCounts);
  } else if (store.resourceIds.has(key)) {
    value = null;
  } else {
    value = ctx.views.findResourceById(id);
  }
  store.resourceViews.set(key, value);
  return value;
}

function requestReadAggregate(
  ctx: ProfileHelpersContext,
  store: ProfileRequestStore,
  id: unknown,
): InternalAggregate | null {
  const key = Number(id);
  if (store.aggregateViews.has(key)) return store.aggregateViews.get(key) ?? null;
  let value: InternalAggregate | null;
  if (store.aggregateRows.has(key)) {
    value = ctx.views.rowToAggregate(
      store.aggregateRows.get(key) || null,
      requestOverrides(ctx, store),
    );
  } else if (store.aggregateIds.has(key)) {
    value = null;
  } else {
    value = ctx.views.findAggregateById(id);
  }
  store.aggregateViews.set(key, value);
  return value;
}

function requestOverrides(
  ctx: ProfileHelpersContext,
  store: ProfileRequestStore,
): AggregateReadOverrides {
  return {
    findResourceById: (id: unknown) => requestFindResource(ctx, store, id),
    isSubscriptionEnabled: (name: unknown) => store.isEnabled(name),
    readAggregateRow: (id: unknown) => requestReadAggregate(ctx, store, id),
  };
}

function syncProfileRequestLinks(
  ctx: ProfileHelpersContext,
  store: ProfileRequestStore,
  config: { subscriptions?: unknown } | null | undefined,
): void {
  const enabled = new Set(
    configuredSubscriptionNames(config).filter((name) => store.isEnabled(name)),
  );
  if (!enabled.size) return;
  for (const entry of store.hiddenEntries) {
    const candidate = entry.subscriptionNames.find((name) => enabled.has(name));
    if (!candidate || store.updatedLinkIds.has(entry.link.id)) continue;
    const token = requestAccessToken(ctx, store, candidate);
    if (entry.link.accessToken === token) continue;
    ctx.repository.updateHiddenLinkTokenById(
      entry.link.id,
      token || null,
      new Date(ctx.clock()).toISOString(),
    );
    store.updatedLinkIds.add(entry.link.id);
    entry.link.accessToken = token;
  }
}

function buildProfileRequestContent(
  ctx: ProfileHelpersContext,
  store: ProfileRequestStore,
  aggregate: InternalAggregate,
  options: { baseUrl?: unknown; maskTokens?: boolean } = {},
): ProfileContentResult {
  syncProfileRequestLinks(ctx, store, aggregate.config);
  const findResourceById = (id: unknown) => requestFindResource(ctx, store, id);
  const isSubscriptionEnabled = (name: unknown) => store.isEnabled(name);
  const readAggregateRow = (id: unknown) => requestReadAggregate(ctx, store, id);
  const linkInfo = (name: unknown) => {
    const subscriptionName = String(name ?? '').trim();
    const link = (store.hiddenByName.get(subscriptionName) || [])[0] || null;
    if (!link) return null;
    return {
      slug: link.slug,
      publicPath: link.publicPath,
      accessToken: requestAccessToken(ctx, store, subscriptionName),
      created: false,
    };
  };
  return buildProfileContentCore(
    aggregate,
    { baseUrl: options.baseUrl, maskTokens: Boolean(options.maskTokens), createLinks: false },
    {
      normalizeProfileConfig: (raw: unknown, opts: { strict?: boolean } | undefined) =>
        normalizeProfileConfigCore(raw, opts, {
          findResourceById,
          isSubscriptionEnabled,
          readAggregateRow,
        }),
      findResourceById,
      isSubscriptionEnabled,
      readAggregateRow,
      subscriptionLinkInfo: (name: string) => linkInfo(name),
    },
  );
}

function buildPublicRequestContent(
  ctx: ProfileHelpersContext,
  aggregate: InternalAggregate,
  options: { baseUrl?: unknown; maskTokens?: boolean } = {},
): ProfileContentResult {
  const store = createProfileRequestStore(ctx, aggregate.config);
  return buildProfileRequestContent(ctx, store, aggregate, options);
}

function quickProfileAggregate(
  row: AggregateRow,
  config: Record<string, unknown>,
): InternalAggregate {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    collection: row.collection || '',
    config,
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: Boolean(row.enabled),
    hidden: Boolean(row.hidden),
    expiresAt: row.expires_at ?? null,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    accessToken: row.access_token || '',
    accessKeysMigrated: Boolean(row.access_keys_migrated),
  };
}

function openProfileRequest(ctx: ProfileHelpersContext, row: AggregateRow): ProfileRequestHandle {
  const config = parseJson(row.config, {}) as Record<string, unknown>;
  let store: ProfileRequestStore | null = null;
  const storeOf = () => {
    if (!store) store = createProfileRequestStore(ctx, config);
    return store;
  };
  return {
    aggregate: quickProfileAggregate(row, config),
    buildProfile: (allowed, options) => {
      const requestStore = storeOf();
      const normalized = ctx.views.rowToAggregate(row, requestOverrides(ctx, requestStore));
      const aggregate = normalized
        ? { ...normalized, accessToken: allowed.accessToken ?? normalized.accessToken }
        : allowed;
      return buildProfileRequestContent(ctx, requestStore, aggregate, options);
    },
  };
}

function linksPrepared(
  ctx: ProfileHelpersContext,
  config: { subscriptions?: unknown } | null | undefined,
): boolean {
  return enabledSubscriptionNames(ctx, config).every((name) =>
    Boolean(ctx.repository.findHiddenLink(name)),
  );
}

function missingLinks(
  ctx: ProfileHelpersContext,
  config: { subscriptions?: unknown } | null | undefined,
): string[] {
  return enabledSubscriptionNames(ctx, config)
    .filter((name) => !ctx.repository.findHiddenLink(name))
    .map((name) => subscriptionIdForName(name));
}

function prepareLinks(
  ctx: ProfileHelpersContext,
  config: { subscriptions?: unknown } | null | undefined,
) {
  const links: Array<{
    subscriptionId: string;
    subscriptionName: string;
    slug: string;
    publicPath: string;
    created: boolean;
    hasAccessToken: boolean;
  }> = [];
  let created = 0;
  for (const name of enabledSubscriptionNames(ctx, config)) {
    const result = ensureLink(ctx, name);
    if (result.created) created += 1;
    links.push({
      subscriptionId: subscriptionIdForName(name),
      subscriptionName: name,
      slug: result.link.slug,
      publicPath: result.link.publicPath,
      created: result.created,
      hasAccessToken: Boolean(result.accessToken),
    });
  }
  return { created, links };
}

export function createProfileHelpers({
  repository,
  views,
  crypto,
  clock = Date.now,
}: ProfileHelpersDeps) {
  const ctx: ProfileHelpersContext = { repository, views, crypto, clock };
  return {
    normalizeProfileConfig: (
      ...args: [raw: unknown, options?: { strict?: boolean; previous?: unknown }]
    ) => normalizeProfileConfig(ctx, ...args),
    profileVersionText,
    profileVersionHash,
    summarizeProfileVersion,
    buildProfileContent: (
      ...args: [
        aggregate: InternalAggregate,
        options?: { baseUrl?: unknown; maskTokens?: boolean; createLinks?: boolean },
      ]
    ) => buildProfileContent(ctx, ...args),
    buildPublicProfileContent: (
      ...args: [aggregate: InternalAggregate, options?: { baseUrl?: unknown; maskTokens?: boolean }]
    ) => buildPublicRequestContent(ctx, ...args),
    openProfileRequest: (...args: [row: AggregateRow]) => openProfileRequest(ctx, ...args),
    subscriptionLinkInfo: (...args: [name: unknown, options?: { create?: boolean }]) =>
      subscriptionLinkInfo(ctx, ...args),
    linksPrepared: (...args: [config: { subscriptions?: unknown } | null | undefined]) =>
      linksPrepared(ctx, ...args),
    missingLinks: (...args: [config: { subscriptions?: unknown } | null | undefined]) =>
      missingLinks(ctx, ...args),
    prepareLinks: (...args: [config: { subscriptions?: unknown } | null | undefined]) =>
      prepareLinks(ctx, ...args),
    configuredSubscriptionNames,
    enabledSubscriptionNames: (...args: [config: { subscriptions?: unknown } | null | undefined]) =>
      enabledSubscriptionNames(ctx, ...args),
  };
}
