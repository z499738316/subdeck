/*
 * B3b 公共能力入口（跨模块只经 service.js）：分页、ETag、平台加密、设置读取、
 * 文本清洗、订阅 ID、Sub-Store 客户端。纯工具/注入实现，不读写旧库。
 */
export {
  PAGE_MAX,
  PAGE_SIZE_MAX,
  PAGE_SIZE_DEFAULT,
  readPagination,
  paginationOf,
} from './pagination.js';
export { etagForRevision, parseIfMatch, preconditionFailed, assertIfMatch } from './etag.js';
export { createB3bCrypto } from './crypto.js';
export { aiView, resourceView } from './resources/view.js';
export { findResourceRow } from './resources/repository.js';
export { normalizeAiModelConfig } from './resources/ai-config/model-config.js';
export { readSetting, readVersionRetention, NOTIFICATION_RETENTION_DAYS } from './settings.js';
export { clampText, hasControlChar, auditName } from './text.js';
export {
  SUBSCRIPTION_ID_PREFIX,
  SUBSCRIPTION_ID_PATTERN,
  subscriptionIdForName,
  resolveSubscriptionName,
} from './subscription-id.js';
export { createSubstoreClient } from './substore-client.js';
