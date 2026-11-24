/*
 * 通知域私有依赖桥（S6-6b-1）：把既有 normalize/、delivery/ 私有目录符号集中转出。
 * 只做 import/re-export，不含领域逻辑；同时是这两个私有目录的唯一 owner（PRIVATE_DIRS）。
 */
export { BARK_LEVELS } from '../normalize/readers.js';
export {
  NEW_CHANNEL_TYPES,
  normalizeChannelFields,
  BARK_DEFAULT_SERVER,
  NTFY_DEFAULT_SERVER,
  SIGNING_SECRET_MAX,
  SIGNING_SECRET_MIN,
} from '../normalize/index.js';
export {
  cancelQueuedDeliveries,
  dispatchEventWithDeps,
  hasPendingDeliveryWork,
} from '../delivery/queue.js';
export {
  sleep,
  resetNotificationTimingForTest,
  setNotificationTimingForTest,
} from '../delivery/timing.js';
export { ERROR_MESSAGES, errorReason } from '../delivery/errors.js';
export {
  PUSHPLUS_ENDPOINT,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  buildChannelRequestWithDeps,
} from '../delivery/request.js';
export { deliverOnceWithDeps } from '../delivery/deliver.js';
