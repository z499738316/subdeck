// Sub-Store 域公共导出（S6-6b-1）：只做 re-export，由根门面 src/substore.js 转出。
export {
  SUBSCRIPTION_ACCESS_TOKEN_MAX,
  SUBSCRIPTION_ACCESS_TOKEN_MIN,
  findHiddenSubscriptionLink,
  subscriptionAccessInfo,
  subscriptionAccessTokenForLink,
  syncHiddenLinkAccessToken,
} from './shared-deps.js';
export { getSubStoreApiUrl, isSubStoreConfigured, setSubStoreApiUrl } from './client.js';
export { assertSubscriptionUrls } from './input.js';
export {
  createSubscription,
  deleteSubscription,
  getSubscription,
  getSubscriptionAuditSnapshot,
  listSubscriptionDetails,
  listSubscriptionSummaries,
  listSubscriptions,
  previewSubscription,
  setSubscriptionEnabled,
  updateSubscription,
} from './subscriptions.js';
export {
  aggregateCollectionName,
  createCollection,
  deleteAggregateCollection,
  deleteCollection,
  ensureAggregateCollection,
  listCollectionSummaries,
  listCollections,
  updateCollection,
} from './collections.js';
export { fetchCollectionContent, fetchCollectionProxies, getSubStoreOverview } from './output.js';
