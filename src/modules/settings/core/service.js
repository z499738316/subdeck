/*
 * 设置域 3.0 服务（B3a）：严格语义校验 + 复用单一写入规则 + reveal/公开地址。
 * 字段校验在 validate-update.js，读取投影在 read-service.js；本文件只做接线。
 * 本文件不 import 旧 src/db.js、src/settings.js、src/infra/crypto.js 或 src/infra/paths.js。
 */
import { HttpError } from '../../../infra/errors.js';
import { resolvePublicUrl } from '../../../infra/public-url.js';
import { createSettingsReadService } from './read-service.js';
import { validateUpdate } from './validate-update.js';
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
import { updateSettingsWithDeps } from './shared-deps.js';

export { validateUpdate };

function buildWriterDeps(deps, reader) {
  const { setSetting, encryptSecret } = deps;
  return Object.freeze({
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
    getSettingsForClient: reader.getSettingsForClient,
    normalizeFilingNumber,
    parseBoundedInt,
    parseLogRetentionDays,
    parseRetentionValue,
    parseThinkingThreshold,
    setSetting,
  });
}

function publicBaseOf(reader, rawRequest) {
  const info = resolvePublicUrl(rawRequest, { configured: reader.getPublicBaseUrl() });
  return {
    baseUrl: info.baseUrl,
    urlSource: info.urlSource,
    publicUrlAvailable: info.publicUrlAvailable,
    warning: info.warning,
    configuredInvalid: info.configuredInvalid,
  };
}

function applyUpdate(ctx, input) {
  const validation = validateUpdate(input);
  if (!validation.ok) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: validation.fieldErrors,
    });
  }
  const before = ctx.reader.getSettingsForClient();
  /*
   * 先完成密钥加密探测：secret.key 缺失/无效时在任何 setSetting 之前失败，
   * 不会出现“其他字段已写 + 500”的半写；随后的写入再由事务兜底。
   */
  if (typeof validation.mapped.aiApiKey === 'string' && validation.mapped.aiApiKey.trim()) {
    ctx.encryptSecret(validation.mapped.aiApiKey);
  }
  const write = () => updateSettingsWithDeps(ctx.writerDeps, validation.mapped);
  const after = ctx.transaction ? ctx.transaction(write) : write();
  if (validation.retentionChanged && typeof ctx.onRetentionChange === 'function') {
    setImmediate(() => {
      try {
        ctx.onRetentionChange();
      } catch {
        /* 清理失败不影响响应，由后续清理重试。 */
      }
    });
  }
  return { before, after };
}

export function createSettingsService(deps) {
  const {
    getSetting,
    setSetting,
    encryptSecret,
    decryptSecret,
    maskSecret,
    env = process.env,
    onRetentionChange = null,
    transaction = null,
  } = deps;
  const reader = createSettingsReadService({ getSetting, decryptSecret, maskSecret, env });
  const writerDeps = buildWriterDeps({ setSetting, encryptSecret }, reader);
  const ctx = { reader, writerDeps, onRetentionChange, encryptSecret, transaction };

  return {
    view: reader.getSettingsForClient,
    publicBase: (rawRequest) => publicBaseOf(reader, rawRequest),
    update: (input) => applyUpdate(ctx, input),
    validateUpdate,
    revealAiKey: () => reader.readAiConfig().apiKey,
    readAiConfig: reader.readAiConfig,
    readLogRetentionDays: reader.readLogRetentionDays,
    readAggregateExpiryReminderDays: reader.readAggregateExpiryReminderDays,
    getIcpNumber: reader.getIcpNumber,
    getPoliceNumber: reader.getPoliceNumber,
  };
}
