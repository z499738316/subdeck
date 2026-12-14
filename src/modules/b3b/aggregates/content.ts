/* B3b aggregates profile 内容/隐藏链接：只读预览与显式 prepare-links 写路径。 */
import { createHash } from 'node:crypto';
import { normalizeProfileConfigCore } from '../../profile/service.js';
import { buildProfileContentCore } from '../../profile/service.js';
import { subscriptionIdForName } from '../service.js';
import type { ProfileContentResult } from '../../profile/content/core.js';
import type { B3bCrypto } from '../crypto.js';
import type { HiddenLinkInput, HiddenLinkView } from './repository-data.js';
import type { InternalAggregate, ResourceView } from './views.js';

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
  findSubscriptionAccessToken(name: unknown): string;
  findHiddenLink(name: unknown): HiddenLinkView | null;
  updateHiddenLinkToken(name: unknown, token: string | null, now: string): number;
  allocateSubscriptionSlug(): string;
  insertHiddenLink(link: HiddenLinkInput): number;
}

interface ProfileHelpersViews {
  findAggregateById(id: unknown): InternalAggregate | null;
  findResourceById(id: unknown): ResourceView | null;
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
    ctx.repository.updateHiddenLinkToken(
      subscriptionName,
      accessToken,
      new Date(ctx.clock()).toISOString(),
    );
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
  const slug = ctx.repository.allocateSubscriptionSlug();
  return { slug, publicPath: `/sub/${slug}`, accessToken, created: false };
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
