/*
 * 设置域 3.0 服务（B3a）：严格语义校验 + 复用单一写入规则 + reveal/公开地址。
 * 字段校验在 validate-update.js，读取投影在 read-service.js；本文件只做接线。
 * 本文件不 import 旧 src/db.js、src/settings.js、src/infra/crypto.js 或 src/infra/paths.js。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import { resolvePublicUrl } from '../../../infra/public-url.js';
import { createSettingsReadService } from './read-service.js';
import { validateUpdate, validateUpdateAutomation } from './validate-update.js';
import {
  AI_THINKING_MODES,
  AI_THINKING_OVERRIDES,
  AI_WORKBENCH_RETENTION_DAYS_MAX,
  AI_WORKBENCH_RETENTION_DAYS_MIN,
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
import {
  updateAiConfigWithDeps,
  updateAutomationWithDeps,
  updateSettingsWithDeps,
} from './shared-deps.js';
import type { SettingsWriteDeps } from './shared-deps.js';

export { validateUpdate };

type GetSetting = (key: string, fallback?: string) => string;
type SettingsReader = ReturnType<typeof createSettingsReadService>;
type PublicRequest = Parameters<typeof resolvePublicUrl>[0];

const RETENTION_CLEANUP_FAILED_MESSAGE = '清理旧版本失败，请稍后重试';

interface WarningLogger {
  warn?: (message?: unknown, context?: unknown) => void;
}

type RetentionCleanupResult = { deleted?: number; error?: unknown };
type RetentionCleanupFn = () => RetentionCleanupResult | null | undefined;

interface RetentionCleanupOutcome {
  status: 'done' | 'failed';
  deleted: number;
  error?: string;
}

let fallbackLog: WarningLogger | null = null;

function cleanupLogger(): WarningLogger {
  if (!fallbackLog) fallbackLog = moduleLogger('settings');
  return fallbackLog;
}

interface SettingsServiceDeps {
  getSetting: GetSetting;
  setSetting: (key: string, value: string) => void;
  encryptSecret: (plain: string) => string;
  decryptSecret: (payload: string) => string | null;
  maskSecret?: (secret: string) => string;
  env?: NodeJS.ProcessEnv;
  onRetentionChange?: (() => void) | null;
  runRetentionCleanup?: RetentionCleanupFn | null;
  logger?: WarningLogger | null;
  transaction?: (<T>(fn: () => T) => T) | null;
}

interface SettingsServiceContext {
  reader: SettingsReader;
  writerDeps: SettingsWriteDeps;
  onRetentionChange: (() => void) | null;
  encryptSecret: (plain: string) => string;
  runRetentionCleanup: RetentionCleanupFn | null;
  log: WarningLogger | null;
  transaction: (<T>(fn: () => T) => T) | null;
}

function buildWriterDeps(
  deps: Pick<SettingsServiceDeps, 'setSetting' | 'encryptSecret'>,
  reader: SettingsReader,
): SettingsWriteDeps {
  const { setSetting, encryptSecret } = deps;
  return Object.freeze({
    AI_THINKING_MODES,
    AI_THINKING_OVERRIDES,
    AI_WORKBENCH_RETENTION_DAYS_MAX,
    AI_WORKBENCH_RETENTION_DAYS_MIN,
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

function publicBaseOf(reader: SettingsReader, rawRequest: PublicRequest) {
  const info = resolvePublicUrl(rawRequest, { configured: reader.getPublicBaseUrl() });
  return {
    baseUrl: info.baseUrl,
    urlSource: info.urlSource,
    publicUrlAvailable: info.publicUrlAvailable,
    warning: info.warning,
    configuredInvalid: info.configuredInvalid,
  };
}

function cleanupErrorMeta(err: unknown) {
  const source = err && typeof err === 'object' ? (err as { name?: unknown; code?: unknown }) : {};
  return {
    name: typeof source.name === 'string' && source.name ? source.name : 'Error',
    code: typeof source.code === 'string' ? source.code : '',
  };
}

function cleanupFailed(ctx: SettingsServiceContext, err: unknown): RetentionCleanupOutcome {
  try {
    const log = ctx.log || cleanupLogger();
    log.warn?.('版本保留清理失败', cleanupErrorMeta(err));
  } catch {
    /* 日志失败不影响设置保存 */
  }
  return { status: 'failed', deleted: 0, error: RETENTION_CLEANUP_FAILED_MESSAGE };
}

function performRetentionCleanup(ctx: SettingsServiceContext): RetentionCleanupOutcome {
  const cleanup = ctx.runRetentionCleanup;
  if (typeof cleanup !== 'function') return { status: 'done', deleted: 0 };
  try {
    const result = cleanup();
    if (result && typeof result === 'object' && result.error != null) {
      return cleanupFailed(ctx, result.error);
    }
    const raw = result && typeof result === 'object' ? result.deleted : undefined;
    const deleted = Number(raw);
    return {
      status: 'done',
      deleted: Number.isSafeInteger(deleted) && deleted > 0 ? deleted : 0,
    };
  } catch (err) {
    return cleanupFailed(ctx, err);
  }
}

function applyUpdate(ctx: SettingsServiceContext, input: unknown) {
  const validation = validateUpdate(input);
  if (validation.ok === false) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: validation.fieldErrors,
    });
  }
  const before = ctx.reader.getSettingsForClient();
  // 批次 5：三键不再经通用更新（白名单已移除）；加密探测移入专用方法 updateAiWorkbenchConfig。
  const write = () => updateSettingsWithDeps(ctx.writerDeps, validation.mapped);
  const after = ctx.transaction ? ctx.transaction(write) : write();
  const retentionCleanup = validation.retentionChanged ? performRetentionCleanup(ctx) : null;
  const onRetentionChange = ctx.onRetentionChange;
  if (validation.retentionChanged && typeof onRetentionChange === 'function') {
    setImmediate(() => {
      try {
        onRetentionChange();
      } catch {
        /* 清理失败不影响响应，由后续清理重试。 */
      }
    });
  }
  return {
    before,
    after,
    ...(retentionCleanup ? { retentionCleanup } : {}),
  };
}

/** 三键写入的宽松形状校验：非字符串即 422（配置端点已做封闭请求体与语义校验）。 */
function assertAiConfigStrings(input: {
  aiBaseUrl?: unknown;
  aiModel?: unknown;
  aiApiKey?: unknown;
}) {
  for (const field of ['aiBaseUrl', 'aiModel', 'aiApiKey'] as const) {
    const value = input[field];
    if (value !== undefined && typeof value !== 'string') {
      throw new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: `body.${field}`, message: '类型不正确（需要 字符串）' }],
      });
    }
  }
}

/**
 * 模型三键专用更新（批次 5，T24-03）：通用更新路径对三键回「不支持的字段」；
 * 本方法先做密钥加密探测（secret.key 缺失/无效在任何 setSetting 之前失败），
 * 再事务写入，行为与原通用路径三键分支等价。
 */
function applyAiConfigUpdate(
  ctx: SettingsServiceContext,
  input: { aiBaseUrl?: unknown; aiModel?: unknown; aiApiKey?: unknown },
) {
  assertAiConfigStrings(input);
  const before = ctx.reader.readAiWorkbenchConfigView();
  if (typeof input.aiApiKey === 'string' && input.aiApiKey.trim()) {
    // 先完成密钥加密探测：不出现“其他键已写 + 500”的半写；随后事务兜底。
    ctx.encryptSecret(input.aiApiKey);
  }
  const write = () => updateAiConfigWithDeps(ctx.writerDeps, input);
  if (ctx.transaction) ctx.transaction(write);
  else write();
  const after = ctx.reader.readAiWorkbenchConfigView();
  return { before, after };
}

/**
 * 自动运行两键专用更新（B-1 终审修复）：`PUT /api/v1/settings/automation` 的唯一
 * 写入口。通用更新路径（applyUpdate / validateUpdate 白名单）不再接受两键——读写
 * PAT 经通用 `PUT /api/v1/settings` 提交两键回 422「不支持的字段」且库值不变
 * （T-S-01 不再成立）。行为与原通用分支等价：422 语义校验 → 事务写入 → 返回改前
 * 改后视图；审计仍由路由层以 settings.detail 白名单登记。
 */
function applyAutomationUpdate(
  ctx: SettingsServiceContext,
  input: unknown,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const validation = validateUpdateAutomation(input);
  if (validation.ok === false) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: validation.fieldErrors,
    });
  }
  const before = ctx.reader.getSettingsForClient();
  const write = (): Record<string, unknown> => {
    updateAutomationWithDeps(ctx.writerDeps, validation.mapped);
    return ctx.reader.getSettingsForClient();
  };
  const after = ctx.transaction ? ctx.transaction(write) : write();
  return { before, after };
}

export function createSettingsService(deps: SettingsServiceDeps) {
  const {
    getSetting,
    setSetting,
    encryptSecret,
    decryptSecret,
    maskSecret,
    env = process.env,
    onRetentionChange = null,
    runRetentionCleanup = null,
    logger = null,
    transaction = null,
  } = deps;
  const reader = createSettingsReadService({ getSetting, decryptSecret, maskSecret, env });
  const writerDeps = buildWriterDeps({ setSetting, encryptSecret }, reader);
  const ctx = {
    reader,
    writerDeps,
    onRetentionChange,
    encryptSecret,
    runRetentionCleanup,
    log: logger,
    transaction,
  };

  return {
    view: reader.getSettingsForClient,
    publicBase: (rawRequest: PublicRequest) => publicBaseOf(reader, rawRequest),
    update: (input: unknown) => applyUpdate(ctx, input),
    // B-1 终审修复：自动运行两键唯一写入口（专用 Cookie-only 端点消费）。
    updateAutomation: (input: unknown) => applyAutomationUpdate(ctx, input),
    validateUpdate,
    // 批次 5（T24-03/T25-05）：模型三键唯一写入口与专用读取投影（通用视图不再含三键）。
    updateAiWorkbenchConfig: (input: {
      aiBaseUrl?: unknown;
      aiModel?: unknown;
      aiApiKey?: unknown;
    }) => applyAiConfigUpdate(ctx, input),
    aiConfigView: () => reader.readAiWorkbenchConfigView(),
    readAiConfig: reader.readAiConfig,
    readLogRetentionDays: reader.readLogRetentionDays,
    readAiWorkbenchRetentionDays: reader.readAiWorkbenchRetentionDays,
    readAggregateExpiryReminderDays: reader.readAggregateExpiryReminderDays,
    getIcpNumber: reader.getIcpNumber,
    getPoliceNumber: reader.getPoliceNumber,
  };
}
