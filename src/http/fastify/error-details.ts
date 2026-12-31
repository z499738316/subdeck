/*
 * 错误 details 白名单（B1 + B3b）：只有登记过的 code 才允许携带 details，
 * 且每个 code 的字段/长度/元素数量都固定清洗，绝不透传任意对象。
 */
import { sanitizeText } from './text.js';

/*
 * AI 工作台管理与反馈固定错误文案（Phase 4 批 5，01 §4.9-a）：
 * 并入统一 ERROR_MESSAGES；均不带 details（error-details 不登记）。
 */
export const AI_WORKBENCH_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  agent_not_found: '指定的角色不存在或已停用，可在设置的角色管理中查看',
  revision_conflict: '角色在此期间被修改，请刷新后重试',
  agent_name_conflict: '角色名称已被使用',
  agent_builtin_protected: '内置角色不能删除',
  agent_in_use: '有触发器正在使用该角色，请先修改触发器',
  agent_last_enabled: '至少保留一个启用的角色',
  agent_visibility_residue: '该名称仍有能力可见性残留，请先在能力面板清理',
  export_too_large: '会话内容超过导出上限（1 MiB）',
  export_blocked: '导出内容未通过安全检查',
  // Phase 4 批 6：跨对象多步编排 6 个新错误码（固定文案，均不带 details）。
  plan_not_found: '该运行没有计划',
  plan_run_active: '运行结束后才能整体确认',
  plan_not_pending: '计划没有待执行的步骤',
  plan_stopped: '计划停在某个步骤，请先处理该步骤或取消剩余步骤',
  plan_step_blocked: '前序步骤尚未执行完成，请按顺序确认',
  plan_executing: '计划正在执行中，请稍后再试',
  // Phase 4 批 7：外部 MCP 授权两错误码（固定文案，均不带 details）。
  agent_disabled: '角色已停用，请先启用后再授权',
  external_tool_not_eligible: '所选外部工具不可授权，请刷新后重试',
});

/** details 入参 seam：只按登记字段读取，未知 code 不输出。 */
interface DetailBag {
  [key: string]: unknown;
}

/** 归一化结果：登记 code 只输出白名单字段。 */
type NormalizedDetails = Record<string, unknown> | null;

// B5b：MCP 网关 tool 相关错误只允许回传有界 tool 名。
function normalizeToolDetails(code: string, details: DetailBag): NormalizedDetails {
  if (
    code !== 'unknown_tool' &&
    code !== 'tool_disabled' &&
    code !== 'tool_not_found' &&
    code !== 'confirmation_required'
  ) {
    return null;
  }
  const tool = sanitizeText(details?.tool, 128);
  return tool ? { tool } : null;
}

const CHECK_RUN_STATUSES = ['queued', 'running', 'finished', 'failed', 'cancelled'];
const EXPORT_TYPES = ['subscription', 'book-source', 'tvbox'];
const UPSTREAM_ERROR_REASONS = ['auth', 'invalid_response', 'network'];

function normalizeQueryParameter(details: DetailBag): NormalizedDetails {
  const parameter = sanitizeText(details?.parameter, 128);
  return parameter ? { parameter } : null;
}

function normalizeInvalidExpression(details: DetailBag): NormalizedDetails {
  const index = Number(details?.index);
  const length = Number(details?.length);
  return {
    index: Number.isFinite(index) && index >= 0 ? Math.min(Math.floor(index), 1_000_000_000) : 0,
    length:
      Number.isFinite(length) && length >= 1 ? Math.min(Math.floor(length), 1_000_000_000) : 1,
  };
}

function normalizeCheckRunStatus(details: DetailBag): NormalizedDetails {
  const status = String(details?.status || '');
  return CHECK_RUN_STATUSES.includes(status) ? { status } : null;
}

function normalizeCheckRunActive(details: DetailBag): NormalizedDetails {
  const activeRunId = sanitizeText(details?.activeRunId, 64);
  return /^[A-Za-z0-9._-]{1,64}$/.test(activeRunId) ? { activeRunId } : null;
}

function normalizeExportType(details: DetailBag): NormalizedDetails {
  const type = String(details?.type || '');
  return EXPORT_TYPES.includes(type) ? { type } : null;
}

function normalizeRateLimited(details: DetailBag): NormalizedDetails {
  const nextAllowedAt = String(details?.nextAllowedAt || '');
  return /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(nextAllowedAt) ? { nextAllowedAt } : null;
}

function normalizeValidationFailed(details: DetailBag): NormalizedDetails {
  if (!Array.isArray(details?.reasons)) return null;
  const reasons = details.reasons
    .slice(0, 10)
    .map((item) => sanitizeText(item, 200))
    .filter(Boolean);
  return reasons.length ? { reasons } : null;
}

function normalizeUpstreamError(details: DetailBag): NormalizedDetails {
  const reason = String(details?.reason || '');
  return UPSTREAM_ERROR_REASONS.includes(reason) ? { reason } : null;
}

function normalizeConflict(details: DetailBag): NormalizedDetails {
  return details?.reason === 'source_disabled' ? { reason: 'source_disabled' } : null;
}

function normalizeLinksNotPrepared(details: DetailBag): NormalizedDetails {
  // B3b：只允许有界、脱敏的订阅标识数组（ID/显示名），不放过 token/URL/快照。
  if (!Array.isArray(details?.missing)) return null;
  const missing = details.missing
    .slice(0, 100)
    .map((item) => sanitizeText(item, 128))
    .filter(Boolean);
  return missing.length ? { missing } : null;
}

/** AI 工作台：运行并发超限只回传当前占用与上限两个整数（AI 工作台 03 错误码登记）。 */
function normalizeRunConcurrency(details: DetailBag): NormalizedDetails {
  const current = Number(details?.current);
  const limit = Number(details?.limit);
  if (!Number.isInteger(current) || current < 0) return null;
  if (!Number.isInteger(limit) || limit < 1) return null;
  return { current, limit };
}

/** AI 工作台：角色预算用尽 details 白名单（触达周期 / 上限 / 已用 / 周期重置时间）。 */
function normalizeAgentBudget(details: DetailBag): NormalizedDetails {
  const period = String(details?.period || '');
  if (period !== 'day' && period !== 'month') return null;
  const limit = Number(details?.limit);
  const used = Number(details?.used);
  if (!Number.isSafeInteger(limit) || limit < 0) return null;
  if (!Number.isSafeInteger(used) || used < 0) return null;
  const resetAt = String(details?.resetAt || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(resetAt)) return null;
  return { period, limit, used, resetAt };
}

const PLUGIN_HOST_ERROR_CODES = new Set([
  'invalid_package',
  'manifest_invalid',
  'incompatible',
  'already_installed',
  'version_not_higher',
  'dependency_install_failed',
  'download_failed',
  'start_timeout',
  'health_failed',
  'crash',
  'memory_limit',
  'config_required',
  'config_invalid',
  'data_migration_failed',
  'snapshot_failed',
  'plugin_busy',
  'invalid_state',
  'not_ready',
  'permission_denied',
  'network_denied',
  'rate_limited',
  'revision_conflict',
  'not_found',
  'version_missing',
  'unsupported',
  'internal',
  'confirmation_required',
  'data_loss_confirmation',
  'invalid_params',
  'invalid_token',
]);

function normalizePluginHostDetails(details: DetailBag): NormalizedDetails {
  const out: Record<string, unknown> = {};
  const booleans = [
    'rolledBack',
    'requiresDataLossConfirm',
    'requiresPermissionConfirm',
    'requiresConfirmation',
  ];
  for (const key of booleans) {
    if (typeof details?.[key] === 'boolean') out[key] = details[key];
  }
  const versions = ['previousVersion', 'currentVersion', 'fromVersion', 'toVersion'];
  for (const key of versions) {
    const value = sanitizeText(details?.[key], 40);
    if (value) out[key] = value;
  }
  const action = sanitizeText(details?.action, 32);
  if (action === 'install' || action === 'upgrade') out.action = action;
  return Object.keys(out).length ? out : null;
}

const DETAIL_NORMALIZERS: Record<string, (details: DetailBag) => NormalizedDetails> = Object.freeze(
  {
    unknown_query_parameter: normalizeQueryParameter,
    invalid_expression: normalizeInvalidExpression,
    invalid_state_transition: normalizeCheckRunStatus,
    check_run_not_finished: normalizeCheckRunStatus,
    check_run_active: normalizeCheckRunActive,
    unsupported_export_type: normalizeExportType,
    rate_limited: normalizeRateLimited,
    validation_failed: normalizeValidationFailed,
    upstream_error: normalizeUpstreamError,
    conflict: normalizeConflict,
    links_not_prepared: normalizeLinksNotPrepared,
    run_concurrency_exceeded: normalizeRunConcurrency,
    agent_budget_exceeded: normalizeAgentBudget,
  },
);

function mergePluginDetails(base: NormalizedDetails, plugin: NormalizedDetails): NormalizedDetails {
  if (!base) return plugin;
  if (!plugin) return base;
  return { ...base, ...plugin };
}

export function normalizeDetails(code: string, details: DetailBag): NormalizedDetails {
  const base = Object.hasOwn(DETAIL_NORMALIZERS, code)
    ? DETAIL_NORMALIZERS[code](details)
    : normalizeToolDetails(code, details);
  if (!PLUGIN_HOST_ERROR_CODES.has(code)) return base;
  return mergePluginDetails(base, normalizePluginHostDetails(details));
}
