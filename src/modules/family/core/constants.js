/*
 * family 常量与安全常量（S6-6b-3 自 src/family.js 移出，owner=src/family.js）。
 * 公共 FAMILY_* 常量值/键序与 base 逐字一致；设置键与元数据 host 集合为域私有。
 */
export const FAMILY_INTERVAL_MIN = 60;
export const FAMILY_INTERVAL_MAX = 3600;
export const FAMILY_INTERVAL_DEFAULT = 300;
export const FAMILY_HISTORY_LIMIT = 100;
export const FAMILY_HISTORY_DAYS = 30;
export const FAMILY_CHECK_TIMEOUT_MS = 5000;
export const FAMILY_CHECK_MAX_BYTES = 64 * 1024;
export const FAMILY_CHECK_MAX_REDIRECTS = 3;
export const FAMILY_CHECK_CONCURRENCY = 5;
export const FAMILY_CHECK_ALL_COOLDOWN_MS = 60 * 1000;
export const FAMILY_NAME_MAX = 60;
export const FAMILY_GROUP_MAX = 40;
export const FAMILY_URL_MAX = 1000;
export const FAMILY_STATUSES = ['online', 'auth', 'error', 'offline', 'unknown'];
export const FAMILY_STATUS_LABELS = {
  online: '在线',
  auth: '需登录',
  error: '异常',
  offline: '离线',
  unknown: '未检查',
};

export const PROBE_ENABLED_KEY = 'family_probe_enabled';
export const STATUS_PAGE_ENABLED_KEY = 'family_status_page_enabled';
export const STATUS_PAGE_SLUG_KEY = 'family_status_page_slug';
export const STATUS_PAGE_TOKEN_KEY = 'family_status_page_token_cipher';

/* 云元数据地址：任何 allow_private 设置都不能放行。 */
export const METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);
