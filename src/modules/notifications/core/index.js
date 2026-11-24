// 通知域公共导出（S6-6b-1）：只做 re-export，由根门面 src/notifications.js 转出。
export {
  BARK_DEFAULT_SERVER,
  NTFY_DEFAULT_SERVER,
  PUSHPLUS_ENDPOINT,
  SIGNATURE_HEADER,
  SIGNING_SECRET_MAX,
  SIGNING_SECRET_MIN,
  TIMESTAMP_HEADER,
  errorReason,
  resetNotificationTimingForTest,
  setNotificationTimingForTest,
} from './shared-deps.js';
export { clearNotificationEventState } from '../event-state.js';
export {
  FEISHU_WEBHOOK_PREFIX,
  LEGACY_TYPE_LABEL,
  NOTIFICATION_EVENTS,
  NOTIFICATION_MAX_CHANNELS,
  NOTIFICATION_TYPES,
} from './constants.js';
export { isOfficialChannelHost, isSupportedType, maskChannelTarget } from './channel-utils.js';
export { channelAuditState, getChannel, listChannels, publicChannel } from './public-channel.js';
export {
  createChannel,
  deleteChannel,
  normalizeChannelInput,
  setChannelEnabled,
  updateChannel,
} from './channels.js';
export {
  cancelPendingNotifications,
  listDeliveries,
  renameNotificationEventState,
} from './deliveries.js';
export {
  buildChannelRequest,
  deliverOnce,
  dispatchEvent,
  waitForNotificationsIdle,
} from './dispatch.js';
export {
  TEST_NOTIFICATION_PAYLOAD,
  testDraftChannel,
  testSavedChannel,
} from './test-notification.js';
