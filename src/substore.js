/**
 * Sub-Store 门面（S6-6b-1）：实现归位 src/modules/substore/core/，hidden-links 私有目录
 * owner 改为 core/shared-deps.js。本文件只做 re-export；apiUrlOverride 单例、请求超时/
 * 错误映射、隐藏链接与访问令牌语义保持不变。
 */
export {
  SUBSCRIPTION_ACCESS_TOKEN_MAX,
  SUBSCRIPTION_ACCESS_TOKEN_MIN,
  aggregateCollectionName,
  assertSubscriptionUrls,
  createCollection,
  createSubscription,
  deleteAggregateCollection,
  deleteCollection,
  deleteSubscription,
  ensureAggregateCollection,
  fetchCollectionContent,
  fetchCollectionProxies,
  findHiddenSubscriptionLink,
  getSubStoreApiUrl,
  getSubStoreOverview,
  getSubscription,
  getSubscriptionAuditSnapshot,
  isSubStoreConfigured,
  listCollectionSummaries,
  listCollections,
  listSubscriptionDetails,
  listSubscriptionSummaries,
  listSubscriptions,
  previewSubscription,
  setSubStoreApiUrl,
  setSubscriptionEnabled,
  subscriptionAccessInfo,
  subscriptionAccessTokenForLink,
  syncHiddenLinkAccessToken,
  updateCollection,
  updateSubscription,
} from './modules/substore/core/index.js';
