/* B3b aggregates profile 内容/隐藏链接：只读预览与显式 prepare-links 写路径。 */
import { createHash } from 'node:crypto';
import { normalizeProfileConfigCore } from '../../profile/service.js';
import { buildProfileContentCore } from '../../profile/service.js';
import { subscriptionIdForName } from '../service.js';

export function profileVersionText(config) {
  const raw = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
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
            ? group.members.map((member) => ({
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

export function profileVersionHash(config) {
  return createHash('sha1').update(profileVersionText(config)).digest('hex');
}

export function summarizeProfileVersion(previousConfig, nextConfig) {
  const changed = [];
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

function readAggregateRow(ctx, id) {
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

function normalizeProfileConfig(ctx, raw, options) {
  return normalizeProfileConfigCore(raw, options, {
    findResourceById: ctx.views.findResourceById,
    isSubscriptionEnabled: ctx.repository.isSubscriptionEnabled,
    readAggregateRow: (id) => readAggregateRow(ctx, id),
  });
}

function accessTokenFor(ctx, name) {
  const cipher = ctx.repository.findSubscriptionAccessToken(name);
  return cipher ? ctx.crypto.decryptSecret(cipher) || '' : '';
}

function ensureLink(ctx, name) {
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

function configuredSubscriptionNames(config) {
  const list = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
  const names = [];
  for (const item of list) {
    const name = String(item?.name || item || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function enabledSubscriptionNames(ctx, config) {
  return configuredSubscriptionNames(config).filter((name) =>
    ctx.repository.isSubscriptionEnabled(name),
  );
}

function subscriptionLinkInfo(ctx, name, { create = true } = {}) {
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

function buildProfileContent(ctx, aggregate, options = {}) {
  return buildProfileContentCore(aggregate, options, {
    normalizeProfileConfig: (raw, opts) => normalizeProfileConfig(ctx, raw, opts),
    findResourceById: ctx.views.findResourceById,
    isSubscriptionEnabled: ctx.repository.isSubscriptionEnabled,
    readAggregateRow: (id) => readAggregateRow(ctx, id),
    subscriptionLinkInfo: (name, opts) => subscriptionLinkInfo(ctx, name, opts),
  });
}

function linksPrepared(ctx, config) {
  return enabledSubscriptionNames(ctx, config).every((name) =>
    Boolean(ctx.repository.findHiddenLink(name)),
  );
}

function missingLinks(ctx, config) {
  return enabledSubscriptionNames(ctx, config)
    .filter((name) => !ctx.repository.findHiddenLink(name))
    .map((name) => subscriptionIdForName(name));
}

function prepareLinks(ctx, config) {
  const links = [];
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

export function createProfileHelpers({ repository, views, crypto, clock = Date.now }) {
  const ctx = { repository, views, crypto, clock };
  return {
    normalizeProfileConfig: (...args) => normalizeProfileConfig(ctx, ...args),
    profileVersionText,
    profileVersionHash,
    summarizeProfileVersion,
    buildProfileContent: (...args) => buildProfileContent(ctx, ...args),
    subscriptionLinkInfo: (...args) => subscriptionLinkInfo(ctx, ...args),
    linksPrepared: (...args) => linksPrepared(ctx, ...args),
    missingLinks: (...args) => missingLinks(ctx, ...args),
    prepareLinks: (...args) => prepareLinks(ctx, ...args),
    configuredSubscriptionNames,
    enabledSubscriptionNames: (...args) => enabledSubscriptionNames(ctx, ...args),
  };
}
