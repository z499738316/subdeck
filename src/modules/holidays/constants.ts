/* 节假日远程拉取常量（3.0-B3a 从 core/index.js 抽出，供新旧实例共用）。 */
export const HOLIDAY_PRIMARY_SOURCE = 'holiday-cn';
export const HOLIDAY_BACKUP_SOURCE = 'timor';
export const HOLIDAY_PRIMARY_HOSTS = ['cdn.jsdelivr.net', 'raw.githubusercontent.com'];
export const HOLIDAY_BACKUP_HOST = 'timor.tech';
export const HOLIDAY_FETCH_TIMEOUT_MS = 10_000;
/* 旧门面/旧 HTTP 的远程源响应上限，保持 3.0 前行为不变。 */
export const HOLIDAY_MAX_BYTES = 1024 * 1024;
/* 3.0 实例的远程源响应上限（source 拉取）；旧门面仍用 HOLIDAY_MAX_BYTES。 */
export const HOLIDAY_SOURCE_RESPONSE_MAX_BYTES = 64 * 1024;
export const HOLIDAY_MAX_REDIRECTS = 3;
export const HOLIDAY_REFRESH_HOURS_DEFAULT = 24;
export const HOLIDAY_REFRESH_HOURS_MIN = 6;
export const HOLIDAY_REFRESH_HOURS_MAX = 168;
export const HOLIDAY_MANUAL_COOLDOWN_MS = 60_000;
export const HOLIDAY_REFRESH_TOTAL_MS = 30_000;
export const HOLIDAY_RETRY_MS = 60 * 60 * 1000;
export const HOLIDAY_WINDOW_BEFORE = 1;
export const HOLIDAY_WINDOW_AFTER = 2;
export const HOLIDAY_REMOTE_ENABLED_SETTING = 'ai_holiday_remote_enabled';
export const HOLIDAY_REFRESH_HOURS_SETTING = 'ai_holiday_refresh_hours';
export const HOLIDAY_LAST_MANUAL_SETTING = 'ai_holiday_last_manual_refresh_at';
export const HOLIDAY_UA = 'Sub-Deck-HolidayFetcher/1.0';
