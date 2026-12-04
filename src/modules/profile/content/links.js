/*
 * 整包配置隐藏订阅链接旧门面：注入旧 db/substore/slug 实现，导出与行为不变。
 */
import { db, isSubscriptionEnabled } from '../../../db.js';
import { allocateSlugOrConflict } from '../../slug/service.js';
import { findHiddenSubscriptionLink, subscriptionAccessTokenForLink } from '../../../substore.js';
import { createLinkHelpers } from './links-core.js';

function hiddenLinkSlugTaken(slug) {
  if (db.prepare('SELECT 1 AS found FROM aggregates WHERE slug = ?').get(slug)) return true;
  return Boolean(db.prepare('SELECT 1 AS found FROM resources WHERE slug = ?').get(slug));
}

function insertHiddenLink({ name, slug, subscriptionName, accessToken, now }) {
  db.prepare(
    `INSERT INTO aggregates
      (slug, name, kind, collection, rule_ids, rule_policies, options, config,
       access_token, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, ?, 1, 1, 1, ?, ?)`,
  ).run(
    slug,
    name,
    JSON.stringify({ subscriptions: [subscriptionName] }),
    accessToken || null,
    now,
    now,
  );
}

const helpers = createLinkHelpers({
  findHiddenSubscriptionLink,
  subscriptionAccessTokenForLink,
  isSubscriptionEnabled,
  allocateSlug: () => allocateSlugOrConflict({ prefix: 'sub', exists: hiddenLinkSlugTaken }),
  insertHiddenLink,
});

export const {
  ensureProfileSubscriptionLink,
  ensureProfileSubscriptionLinks,
  subscriptionLinkInfo,
} = helpers;
