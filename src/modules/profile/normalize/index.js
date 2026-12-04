/*
 * 整包配置归一化旧门面：注入旧 db 实现，导出名/签名/行为不变。
 * 新 3.0 代码请 import ./core.js。
 */
import { findResourceById, isSubscriptionEnabled } from '../../../db.js';
import { readAggregateRow } from '../aggregate-row.js';
import { normalizeProfileConfigCore } from './core.js';

const LEGACY_DEPS = Object.freeze({ findResourceById, isSubscriptionEnabled, readAggregateRow });

export function normalizeProfileConfig(rawConfig = {}, options = {}) {
  return normalizeProfileConfigCore(rawConfig, options, LEGACY_DEPS);
}
