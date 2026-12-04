// 设置更新入口（S6-6b-1 自 src/settings.js 搬入）。
// 实现仍在 modules/settings/update/（私有目录，owner core/shared-deps.js），
// 读取 helper/常量以冻结 deps 首参注入，写入顺序与加密/返回语义不变。
import { setSetting } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { encryptSecret } from '../../../infra/crypto.js';
import {
  AI_THINKING_MODES,
  AI_THINKING_OVERRIDES,
  BOOK_SOURCE_CHECK_INTERVAL_HOURS,
  CHECK_INTERVAL_HOURS,
  DEFAULT_AI_BASE_URL,
  VERSION_RETENTION_COUNT_MAX,
  VERSION_RETENTION_COUNT_MIN,
  VERSION_RETENTION_DAYS_MAX,
  VERSION_RETENTION_DAYS_MIN,
} from './constants.js';
import {
  normalizeFilingNumber,
  parseBoundedInt,
  parseLogRetentionDays,
  parseRetentionValue,
  parseThinkingThreshold,
} from './parse.js';
import { getSettingsForClient } from './readers.js';
import { updateSettingsWithDeps } from './shared-deps.js';

const UPDATE_SETTINGS_DEPS = Object.freeze({
  AI_THINKING_MODES,
  AI_THINKING_OVERRIDES,
  BOOK_SOURCE_CHECK_INTERVAL_HOURS,
  CHECK_INTERVAL_HOURS,
  DEFAULT_AI_BASE_URL,
  HttpError,
  VERSION_RETENTION_COUNT_MAX,
  VERSION_RETENTION_COUNT_MIN,
  VERSION_RETENTION_DAYS_MAX,
  VERSION_RETENTION_DAYS_MIN,
  encryptSecret,
  getSettingsForClient,
  normalizeFilingNumber,
  parseBoundedInt,
  parseLogRetentionDays,
  parseRetentionValue,
  parseThinkingThreshold,
  setSetting,
});

export function updateSettings(input = {}) {
  return updateSettingsWithDeps(UPDATE_SETTINGS_DEPS, input);
}
