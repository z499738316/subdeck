/*
 * 整包配置 YAML 生成旧门面：注入旧 db/门面实现，导出名/签名/行为不变。
 */
import { findResourceById, isSubscriptionEnabled } from '../../../db.js';
import { normalizeProfileConfig } from '../normalize/index.js';
import { readAggregateRow } from '../aggregate-row.js';
import { subscriptionLinkInfo } from './links.js';
import { buildProfileContentCore } from './core.js';

const LEGACY_DEPS = Object.freeze({
  normalizeProfileConfig,
  findResourceById,
  isSubscriptionEnabled,
  readAggregateRow,
  subscriptionLinkInfo,
});

export function buildProfileContent(aggregate, options = {}) {
  return buildProfileContentCore(aggregate, options, LEGACY_DEPS);
}
