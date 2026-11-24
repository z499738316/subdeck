/*
 * Sub-Store 隐藏链接/访问令牌私有目录桥（S6-6b-1）。
 * 只做 import/re-export，不含领域逻辑；同时是 src/modules/substore/hidden-links/ 的
 * 唯一 owner（PRIVATE_DIRS）。
 */
export {
  SUBSCRIPTION_ACCESS_TOKEN_MAX,
  SUBSCRIPTION_ACCESS_TOKEN_MIN,
  applyAccessTokenChange,
  deleteHiddenLinkAggregates,
  findHiddenSubscriptionLink,
  hiddenSubscriptionLinks,
  hostOf,
  readAccessTokenChange,
  subscriptionAccessInfo,
  subscriptionAccessTokenForLink,
  syncHiddenLinkAccessToken,
  updateHiddenLinkSubscriptionName,
} from '../hidden-links/hidden-links.js';
