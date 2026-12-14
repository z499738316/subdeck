/* 节假日远程源配置（3.0-B3a 从 holiday fetch service 抽出）。 */
import { HttpError } from '../../infra/errors.js';
import {
  HOLIDAY_LAST_MANUAL_SETTING,
  HOLIDAY_REFRESH_HOURS_DEFAULT,
  HOLIDAY_REFRESH_HOURS_MAX,
  HOLIDAY_REFRESH_HOURS_MIN,
  HOLIDAY_REFRESH_HOURS_SETTING,
  HOLIDAY_REMOTE_ENABLED_SETTING,
} from './constants.js';

export interface HolidayRemoteConfig {
  enabled: boolean;
  refreshHours: number;
  lastManualRefreshAt: string;
}

/** 管理端 PUT /ai-holidays/source 请求体：字段来源是 HTTP，进入后逐个运行期校验。 */
export interface HolidayRemoteConfigInput {
  enabled?: unknown;
  refreshHours?: unknown;
}

export interface HolidayRemoteConfigContext {
  getSetting: (key: string, fallback?: unknown) => unknown;
  setSetting: (key: string, value: string) => void;
  bumpCacheVersion: () => void;
}

export interface HolidayRemoteConfigApi {
  read: () => HolidayRemoteConfig;
  save: (input?: HolidayRemoteConfigInput) => HolidayRemoteConfig;
}

export function readHolidayRemoteConfig(
  getSetting: (key: string, fallback?: unknown) => unknown,
): HolidayRemoteConfig {
  const rawEnabled = String(getSetting(HOLIDAY_REMOTE_ENABLED_SETTING, '1') ?? '1');
  const enabled = rawEnabled !== '0';
  const rawHours = Number(getSetting(HOLIDAY_REFRESH_HOURS_SETTING, HOLIDAY_REFRESH_HOURS_DEFAULT));
  const refreshHours =
    Number.isInteger(rawHours) &&
    rawHours >= HOLIDAY_REFRESH_HOURS_MIN &&
    rawHours <= HOLIDAY_REFRESH_HOURS_MAX
      ? rawHours
      : HOLIDAY_REFRESH_HOURS_DEFAULT;
  return {
    enabled,
    refreshHours,
    lastManualRefreshAt: String(getSetting(HOLIDAY_LAST_MANUAL_SETTING, '') || ''),
  };
}

export function saveHolidayRemoteConfig(
  ctx: HolidayRemoteConfigContext,
  input: HolidayRemoteConfigInput = {},
): HolidayRemoteConfig {
  const current = readHolidayRemoteConfig(ctx.getSetting);
  let enabled = current.enabled;
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      throw new HttpError(400, '远程拉取开关必须是布尔值', {
        code: 'invalid_holiday_source',
        field: 'enabled',
      });
    }
    enabled = input.enabled;
  }
  let refreshHours = current.refreshHours;
  if (input.refreshHours !== undefined) {
    const value = input.refreshHours;
    if (
      !Number.isInteger(value) ||
      (value as number) < HOLIDAY_REFRESH_HOURS_MIN ||
      (value as number) > HOLIDAY_REFRESH_HOURS_MAX
    ) {
      throw new HttpError(
        400,
        `刷新间隔必须是 ${HOLIDAY_REFRESH_HOURS_MIN}–${HOLIDAY_REFRESH_HOURS_MAX} 小时的整数`,
        { code: 'invalid_holiday_source', field: 'refreshHours' },
      );
    }
    refreshHours = value as number;
  }
  ctx.setSetting(HOLIDAY_REMOTE_ENABLED_SETTING, enabled ? '1' : '0');
  ctx.setSetting(HOLIDAY_REFRESH_HOURS_SETTING, String(refreshHours));
  ctx.bumpCacheVersion();
  return readHolidayRemoteConfig(ctx.getSetting);
}

export function createHolidayRemoteConfig(ctx: HolidayRemoteConfigContext): HolidayRemoteConfigApi {
  return {
    read: () => readHolidayRemoteConfig(ctx.getSetting),
    save: (input) => saveHolidayRemoteConfig(ctx, input),
  };
}
