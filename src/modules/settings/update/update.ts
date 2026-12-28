/*
 * settings 更新域（S4-13 自 src/settings.js updateSettings 原样移出）。
 *
 * 字段处理顺序与 base 完全一致（无重排、无新增事务、非法值忽略语义不变）；
 * 批次 5：模型三键（aiBaseUrl/aiModel/aiApiKey）从通用更新移除，改走本文件
 * 导出的专用写方法 updateAiConfigWithDeps（工作台配置端点唯一调用方，T24-03）：
 *   publicBaseUrl → icpNumber → policeNumber →
 *   aiThinkingOverride → aiThinkingMode → aiThinkingMinMaxTokens →
 *   logRetentionDays → checkAutoEnabled → checkIntervalHours →
 *   checkFlowThreshold → checkExpireDays → notificationDedupeMinutes →
 *   bookSourceCheckAutoEnabled → aiBudgetEnforcement →
 *   bookSourceCheckIntervalHours → versionRetentionCount →
 *   versionRetentionDays → aiWorkbenchRetentionDays → speedtestTarget → 返回 deps.getSettingsForClient()。
 *
 * 为满足新函数 ≤60 行，按上述原顺序做无重排分段（01 §3.2 已冻结授权）：
 *   applyPublicSettings → applyThinkingAndLogSettings → applyCheckSettings →
 *   applyAiKeyAndRetention；每段只消费原函数的连续字段区间，写入顺序不变。
 *   applyAiKeyAndRetention 批次 5 起不再含 aiApiKey（三键走专用写方法）。
 *
 * 无环接线（01 §3.2 / test-plan §0.3）：
 * - HttpError / encryptSecret 由 deps 注入（3.0 使用固定安全错误与平台密钥）；
 *   normalizePublicBaseUrl 是无环叶依赖，直接 import；
 * - 读取域 helper 与常量（parseLogRetentionDays / parseThinkingThreshold /
 *   parseBoundedInt / parseRetentionValue / normalizeFilingNumber /
 *   getSettingsForClient / setSetting / 白名单与默认常量）由根门面组装为同一
 *   deps 对象、作为各段函数首参传入；deps 由门面 Object.freeze 冻结，
 *   不复制读取实现、不反向 import src/settings.js。
 * - AI Key 语义（专用写方法）：undefined/未提供保持；空串（含纯空白 trim 后）清除；
 *   其他 trim 后 encryptSecret 保存；非法 publicBaseUrl 抛出前已写字段不回滚。
 */
import { normalizePublicBaseUrl } from '../../../infra/public-url.js';
import type { HttpError } from '../../../infra/errors.js';

export interface SettingsWriteDeps {
  AI_THINKING_MODES: string[];
  AI_THINKING_OVERRIDES: string[];
  AI_WORKBENCH_RETENTION_DAYS_MAX: number;
  AI_WORKBENCH_RETENTION_DAYS_MIN: number;
  BOOK_SOURCE_CHECK_INTERVAL_HOURS: number[];
  CHECK_INTERVAL_HOURS: number[];
  DEFAULT_AI_BASE_URL: string;
  HttpError: typeof HttpError;
  VERSION_RETENTION_COUNT_MAX: number;
  VERSION_RETENTION_COUNT_MIN: number;
  VERSION_RETENTION_DAYS_MAX: number;
  VERSION_RETENTION_DAYS_MIN: number;
  encryptSecret: (plain: string) => string;
  getSettingsForClient: () => Record<string, unknown>;
  normalizeFilingNumber: (raw: unknown) => string;
  parseBoundedInt: (raw: unknown, min: number, max: number) => number | null;
  parseLogRetentionDays: (raw: unknown) => number | null;
  parseRetentionValue: (raw: unknown, min: number, max: number) => number | null;
  parseThinkingThreshold: (raw: unknown) => number | null;
  setSetting: (key: string, value: string) => void;
}

// publicBaseUrl → icpNumber → policeNumber（批次 5：aiBaseUrl/aiModel 移入专用写方法）。
function applyPublicSettings(deps: SettingsWriteDeps, input: Record<string, unknown>) {
  const { HttpError, normalizeFilingNumber, setSetting } = deps;
  if (typeof input.publicBaseUrl === 'string') {
    const raw = input.publicBaseUrl.trim();
    if (!raw) {
      setSetting('public_base_url', '');
    } else {
      const value = normalizePublicBaseUrl(raw);
      if (!value) {
        throw new HttpError(
          400,
          '对外地址必须是完整的 http(s) 地址，且不能包含查询参数、锚点或账号密码',
          {
            code: 'invalid_public_base_url',
            field: 'publicBaseUrl',
          },
        );
      }
      setSetting('public_base_url', value);
    }
  }
  if (typeof input.icpNumber === 'string') {
    setSetting('icp_number', normalizeFilingNumber(input.icpNumber));
  }
  if (typeof input.policeNumber === 'string') {
    setSetting('police_number', normalizeFilingNumber(input.policeNumber));
  }
}

// aiThinkingOverride → aiThinkingMode → aiThinkingMinMaxTokens → logRetentionDays。
function applyThinkingAndLogSettings(deps: SettingsWriteDeps, input: Record<string, unknown>) {
  const {
    AI_THINKING_MODES,
    AI_THINKING_OVERRIDES,
    parseLogRetentionDays,
    parseThinkingThreshold,
    setSetting,
  } = deps;
  if (typeof input.aiThinkingOverride === 'string') {
    const value = input.aiThinkingOverride.trim();
    // 白名单外的值直接忽略，保持现有设置不变（与其他字段的宽松风格一致）。
    if (AI_THINKING_OVERRIDES.includes(value)) {
      setSetting('ai_thinking_override', value);
    }
  }
  if (typeof input.aiThinkingMode === 'string') {
    const value = input.aiThinkingMode.trim();
    // 空串 = 清除 DB 设置（回落 env）；白名单外的值直接忽略。
    if (value === '' || AI_THINKING_MODES.includes(value)) {
      setSetting('ai_thinking_mode', value);
    }
  }
  if (typeof input.aiThinkingMinMaxTokens === 'string') {
    const value = input.aiThinkingMinMaxTokens.trim();
    // 空串 = 清除 DB 设置（回落 env/默认）；只接受非负整数字符串（'0' 合法，
    // 语义 = 从不注入），其余（含超出安全整数范围的数字串）直接忽略。
    if (value === '' || parseThinkingThreshold(value) !== null) {
      setSetting('ai_thinking_min_max_tokens', value);
    }
  }
  if (typeof input.logRetentionDays === 'string') {
    const value = input.logRetentionDays.trim();
    // 空串 = 清除 DB 设置（回落默认 90 天）；只接受 7-365 的整数字符串，
    // 越界或非法值直接忽略，保持现有设置不变（与其他白名单字段风格一致）。
    if (value === '' || parseLogRetentionDays(value) !== null) {
      setSetting('log_retention_days', value);
    }
  }
}

// checkAutoEnabled → … → bookSourceCheckIntervalHours（原顺序的体检/预算区间）。
function applyCheckSettings(deps: SettingsWriteDeps, input: Record<string, unknown>) {
  const { BOOK_SOURCE_CHECK_INTERVAL_HOURS, CHECK_INTERVAL_HOURS, parseBoundedInt, setSetting } =
    deps;
  if (typeof input.checkAutoEnabled === 'boolean') {
    setSetting('subscription_check_auto', input.checkAutoEnabled ? '1' : '0');
  }
  if (input.checkIntervalHours !== undefined) {
    // 只接受 6/12/24，非法值直接忽略，保持现有设置不变。
    const value = Number(String(input.checkIntervalHours).trim());
    if (CHECK_INTERVAL_HOURS.includes(value)) {
      setSetting('subscription_check_interval_hours', String(value));
    }
  }
  if (input.checkFlowThreshold !== undefined) {
    const value = parseBoundedInt(input.checkFlowThreshold, 50, 95);
    if (value !== null) setSetting('subscription_check_flow_threshold', String(value));
  }
  if (input.checkExpireDays !== undefined) {
    const value = parseBoundedInt(input.checkExpireDays, 1, 30);
    if (value !== null) setSetting('subscription_check_expire_days', String(value));
  }
  if (input.notificationDedupeMinutes !== undefined) {
    const value = parseBoundedInt(input.notificationDedupeMinutes, 1, 60);
    if (value !== null) setSetting('notification_dedupe_minutes', String(value));
  }
  if (input.aggregateExpiryReminderDays !== undefined) {
    // 4.5.0：聚合到期提前提醒天数（1–60，默认 7），对下一轮扫描生效。
    const value = parseBoundedInt(input.aggregateExpiryReminderDays, 1, 60);
    if (value !== null) setSetting('aggregate_expiry_reminder_days', String(value));
  }
  if (input.resourceChangeCooldownHours !== undefined) {
    // 4.10.0：资源变更摘要冷却（1–168 小时，默认 6），对下一轮同步生效。
    const value = parseBoundedInt(input.resourceChangeCooldownHours, 1, 168);
    if (value !== null) setSetting('resource_change_cooldown_hours', String(value));
  }
  if (typeof input.bookSourceCheckAutoEnabled === 'boolean') {
    setSetting('book_source_check_auto', input.bookSourceCheckAutoEnabled ? '1' : '0');
  }
  if (typeof input.aiBudgetEnforcement === 'boolean') {
    // D8 全局执行开关：只控制 429 与告警，不删除预算配置，计数继续。
    setSetting('ai_budget_enforcement', input.aiBudgetEnforcement ? '1' : '0');
  }
  if (input.bookSourceCheckIntervalHours !== undefined) {
    // 只接受 24/72/168，非法值直接忽略，保持现有设置不变。
    const value = Number(String(input.bookSourceCheckIntervalHours).trim());
    if (BOOK_SOURCE_CHECK_INTERVAL_HOURS.includes(value)) {
      setSetting('book_source_check_interval_hours', String(value));
    }
  }
}

// versionRetentionCount → versionRetentionDays → aiWorkbenchRetentionDays → speedtestTarget。
function applyAiKeyAndRetention(deps: SettingsWriteDeps, input: Record<string, unknown>) {
  const {
    AI_WORKBENCH_RETENTION_DAYS_MAX,
    AI_WORKBENCH_RETENTION_DAYS_MIN,
    VERSION_RETENTION_COUNT_MAX,
    VERSION_RETENTION_COUNT_MIN,
    VERSION_RETENTION_DAYS_MAX,
    VERSION_RETENTION_DAYS_MIN,
    parseRetentionValue,
    setSetting,
  } = deps;
  /*
   * 保留策略由接口层先用 validateVersionRetention 校验；这里只写入合法值，
   * 保持 updateSettings 对其他调用方的宽松风格。
   */
  if (input.versionRetentionCount !== undefined) {
    const value = parseRetentionValue(
      input.versionRetentionCount,
      VERSION_RETENTION_COUNT_MIN,
      VERSION_RETENTION_COUNT_MAX,
    );
    if (value !== null) setSetting('version_retention_count', String(value));
  }
  if (input.versionRetentionDays !== undefined) {
    const value = parseRetentionValue(
      input.versionRetentionDays,
      VERSION_RETENTION_DAYS_MIN,
      VERSION_RETENTION_DAYS_MAX,
    );
    if (value !== null) setSetting('version_retention_days', String(value));
  }
  if (input.aiWorkbenchRetentionDays !== undefined) {
    // 批次 4：AI 工作台对话保留天数（7–365，默认 90）。越界/非法静默忽略不改库
    // （与版本保留策略同风格）；读取侧回落默认，绝不解释为 0。
    const value = parseRetentionValue(
      input.aiWorkbenchRetentionDays,
      AI_WORKBENCH_RETENTION_DAYS_MIN,
      AI_WORKBENCH_RETENTION_DAYS_MAX,
    );
    if (value !== null) setSetting('ai_workbench_retention_days', String(value));
  }
  // B-1 终审修复：自动化两键（aiTriggerSchedulerEnabled / aiTriggerDailyRunLimit）已
  // 移出通用更新——validate-update.ts 白名单同步移除，通用 PUT 提交两键回 422
  // 「不支持的字段」且库值不变；即使绕过校验直调本函数，两键也被静默忽略（不写库，
  // fail-closed）。唯一写入口为本文件 updateAutomationWithDeps（专用端点经
  // service.updateAutomation 调用）。
  if (typeof input.speedtestTarget === 'string') {
    // 节点测速探测目标（015）：空串恢复默认；https/私网校验在保存入口走统一出站校验链。
    setSetting('speedtest_target', input.speedtestTarget.trim());
  }
}

/**
 * aiApiKey：
 * - undefined 或未提供：保持不变
 * - 空字符串：清除
 * - 其他：加密保存
 */
export function updateSettingsWithDeps(
  deps: SettingsWriteDeps,
  input: Record<string, unknown> = {},
) {
  applyPublicSettings(deps, input);
  applyThinkingAndLogSettings(deps, input);
  applyCheckSettings(deps, input);
  applyAiKeyAndRetention(deps, input);
  return deps.getSettingsForClient();
}

/**
 * 模型三键专用写方法（批次 5，T24-03）：工作台配置端点的唯一写入口；
 * 通用更新路径（updateSettingsWithDeps）不再接受三键。语义与原 aiBaseUrl/aiModel/
 * aiApiKey 分支逐项等价：地址 trim 后空串回落默认值并去尾部斜杠；模型 trim；
 * Key trim 后空串清除、否则 encryptSecret 保存（加密探测由服务层在写入前完成）。
 */
export function updateAiConfigWithDeps(
  deps: SettingsWriteDeps,
  input: { aiBaseUrl?: unknown; aiModel?: unknown; aiApiKey?: unknown },
) {
  const { DEFAULT_AI_BASE_URL, encryptSecret, setSetting } = deps;
  if (typeof input.aiBaseUrl === 'string') {
    const value = input.aiBaseUrl.trim() || DEFAULT_AI_BASE_URL;
    setSetting('ai_base_url', value.replace(/\/+$/, ''));
  }
  if (typeof input.aiModel === 'string') {
    setSetting('ai_model', input.aiModel.trim());
  }
  if (typeof input.aiApiKey === 'string') {
    const key = input.aiApiKey.trim();
    setSetting('ai_api_key', key ? encryptSecret(key) : '');
  }
}

/**
 * 自动运行两键专用写方法（B-1 终审修复）：`PUT /api/v1/settings/automation` 的唯一
 * 写入口；通用更新路径不再接受两键（validate-update.ts 白名单已移除 → 通用 PUT
 * 提交回 422「不支持的字段」，库值不变）。语义与原通用分支等价：总开关只存 '1'/'0'
 * （T-S-03(b) 写入层窄值域，读取端 triggerDailyRunLimitOf 同口径解析）；日上限只存
 * 1–200 十进制整数字符串。
 */
export function updateAutomationWithDeps(
  deps: SettingsWriteDeps,
  input: { aiTriggerSchedulerEnabled?: unknown; aiTriggerDailyRunLimit?: unknown },
) {
  const { setSetting } = deps;
  if (input.aiTriggerSchedulerEnabled !== undefined) {
    setSetting(
      'ai_trigger_scheduler_enabled',
      input.aiTriggerSchedulerEnabled === true ? '1' : '0',
    );
  }
  if (input.aiTriggerDailyRunLimit !== undefined) {
    setSetting('ai_trigger_daily_run_limit', String(input.aiTriggerDailyRunLimit));
  }
}
