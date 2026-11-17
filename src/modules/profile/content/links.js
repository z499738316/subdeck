import { db, isSubscriptionEnabled } from '../../../db.js';
import { allocateSlugOrConflict } from '../../../slug-input.js';
import { findHiddenSubscriptionLink, subscriptionAccessTokenForLink } from '../../../substore.js';

/*
 * 隐藏订阅链接使用统一 slug 内核：前缀 sub、随机 8 位小写 base36，
 * 在资源/聚合共享命名空间内查重；耗尽转 409 SLUG_COLLISION_EXHAUSTED。
 */
function hiddenLinkSlugTaken(slug) {
  if (db.prepare('SELECT 1 AS found FROM aggregates WHERE slug = ?').get(slug)) return true;
  return Boolean(db.prepare('SELECT 1 AS found FROM resources WHERE slug = ?').get(slug));
}

function allocateSubscriptionLinkSlug() {
  return allocateSlugOrConflict({ prefix: 'sub', exists: hiddenLinkSlugTaken });
}

/**
 * 保证订阅有一个可公开访问的隐藏单订阅链接。只做数据库操作，不触发
 * Sub-Store 网络请求；第一次访问该 /sub 链接时才由原流程解析订阅。
 */
export function ensureProfileSubscriptionLink(name) {
  const subscriptionName = String(name || '').trim();
  const existing = findHiddenSubscriptionLink(subscriptionName);
  const accessToken = subscriptionAccessTokenForLink(subscriptionName);
  if (existing) {
    return {
      slug: existing.slug,
      publicPath: existing.publicPath,
      accessToken,
      created: false,
    };
  }
  const slug = allocateSubscriptionLinkSlug();
  const now = new Date().toISOString();
  const displayName = `${subscriptionName.slice(0, 70)} · 订阅链接`;
  db.prepare(
    `INSERT INTO aggregates
      (slug, name, kind, collection, rule_ids, rule_policies, options, config,
       access_token, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, ?, 1, 1, 1, ?, ?)`,
  ).run(
    slug,
    displayName,
    JSON.stringify({ subscriptions: [subscriptionName] }),
    accessToken || null,
    now,
    now,
  );
  return {
    slug,
    publicPath: `/sub/${slug}.yaml`,
    accessToken,
    created: true,
  };
}

/** 保存时预创建隐藏链接；停用订阅不创建，避免无意义记录。 */
export function ensureProfileSubscriptionLinks(config) {
  const list = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
  for (const item of list) {
    const name = String(item?.name || '').trim();
    if (!name || !isSubscriptionEnabled(name)) continue;
    ensureProfileSubscriptionLink(name);
  }
}

export function subscriptionLinkInfo(name, { create = true } = {}) {
  if (create) return ensureProfileSubscriptionLink(name);
  const existing = findHiddenSubscriptionLink(name);
  if (existing) {
    return {
      slug: existing.slug,
      publicPath: existing.publicPath,
      accessToken: subscriptionAccessTokenForLink(name),
      created: false,
    };
  }
  const slug = allocateSubscriptionLinkSlug();
  return {
    slug,
    publicPath: `/sub/${slug}.yaml`,
    accessToken: subscriptionAccessTokenForLink(name),
    created: false,
  };
}
