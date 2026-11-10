export const AI_GATEWAY_ERROR_EVENT = 'ai_gateway_error_burst';
export const AI_GATEWAY_ERROR_WINDOW_MS = 10 * 60 * 1000;
export const AI_GATEWAY_ERROR_THRESHOLD = 5;
export const AI_GATEWAY_ERROR_COOLDOWN_MINUTES = 30;

/* 类别顺序固定，用于正文排序的稳定 tie-break；不改变阈值。 */
export const AI_GATEWAY_ERROR_CATEGORY_ORDER = [
  'stream_error',
  'upstream_rate_limited',
  'upstream_rejected',
  'upstream_auth',
  'upstream_unavailable',
  'gateway_error',
];

export const ALERT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ALERT_MODEL_KEY_MAX = 120;
export const ALERT_NAME_MAX = 60;
export const ALERT_TITLE_MAX = 100;

export const PRODUCTION_LIMITS = Object.freeze({
  windowMs: AI_GATEWAY_ERROR_WINDOW_MS,
  threshold: AI_GATEWAY_ERROR_THRESHOLD,
  cooldownMinutes: AI_GATEWAY_ERROR_COOLDOWN_MINUTES,
  maxGroups: 200,
  maxFailuresPerGroup: 100,
  maxGroupIdleMs: 60 * 60 * 1000,
});
