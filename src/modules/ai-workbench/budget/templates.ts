/*
 * 三个预算管家只读工具的出参白名单模板（Phase 4 批 4，01 §6.1 / 06-decision-02）：
 * - 键集合逐键冻结；键名避开三层复扫词表与信封保留键；
 * - 可空数值用 scalar()（未配置 / 无日志时保持 null，不误报为 0）；
 * - 字符串叶子经 redact 归零 URL / IPv4 并截断，整体再经投影复扫失败关闭。
 */
import {
  arr,
  bool,
  num,
  obj,
  scalar,
  shortText,
  str,
  strArr,
  type TemplateFields,
} from '../tools/templates.js';

const COMMON: TemplateFields = {
  ok: bool(),
  summary: str({ max: 200, redact: true }),
  checkedAt: str({ max: 40 }),
  latencyMs: num(),
  errors: arr({
    step: str({ max: 20 }),
    errorCode: str({ max: 40 }),
    httpStatus: num(),
    message: str({ max: 120, redact: true }),
  }),
  notes: strArr(),
};

const PERIOD_SLOT: TemplateFields = {
  limitTokens: scalar(),
  limitCost: scalar(),
  usedTokens: num(),
  usedCost: num(),
  percent: scalar(),
  status: str({ max: 10 }),
  prediction: obj({
    status: str({ max: 12 }),
    percent: scalar(),
    limitAt: str({ max: 40 }),
  }),
};

const ROUTING_TARGET: TemplateFields = {
  resourceId: num(),
  model: str({ max: 200, redact: true }),
  targetType: str({ max: 40 }),
  mapping: str({ max: 200, redact: true }),
  priority: num(),
  weight: num(),
};

const ROUTING: TemplateFields = {
  mode: str({ max: 20 }),
  targets: arr(ROUTING_TARGET),
};

const BUDGET_PACKAGE_SHARED: TemplateFields = {
  ...COMMON,
};

export const ANALYZE_AI_USAGE_TEMPLATE: TemplateFields = {
  ...BUDGET_PACKAGE_SHARED,
  window: obj({
    days: num(),
    startAt: str({ max: 40 }),
    endAt: str({ max: 40 }),
    timezone: str({ max: 16 }),
  }),
  coverage: obj({
    countersDays: num(),
    logRetentionDays: num(),
    notes: strArr(),
  }),
  overview: obj({
    requests: num(),
    billableRequests: num(),
    tokensIn: num(),
    tokensOut: num(),
    cost: num(),
    costUnknownRequests: num(),
    estimatedRequests: num(),
  }),
  costNote: str({ max: 80 }),
  trend: arr({
    day: str({ max: 10 }),
    requests: num(),
    tokensIn: num(),
    tokensOut: num(),
    cost: num(),
  }),
  byModel: arr({
    name: shortText(),
    requests: num(),
    tokens: num(),
    cost: num(),
  }),
  byAggregate: arr({
    id: num(),
    name: shortText(),
    requests: num(),
    tokens: num(),
    cost: num(),
  }),
  byRole: arr({
    id: num(),
    name: shortText(),
    requests: num(),
    tokensIn: num(),
    tokensOut: num(),
  }),
  quality: obj({
    qualitySource: str({ max: 10 }),
    successRate: scalar(),
    errorRate: scalar(),
    latencyAvgMs: scalar(),
    latencyP95Ms: scalar(),
    retryShare: scalar(),
    estimatedShare: scalar(),
    errorCategories: arr({
      category: str({ max: 40 }),
      count: num(),
    }),
  }),
  recommendations: arr({
    recommendationCode: str({ max: 40 }),
    message: str({ max: 120, redact: true }),
  }),
};

export const DETECT_AI_SPEND_ANOMALY_TEMPLATE: TemplateFields = {
  ...BUDGET_PACKAGE_SHARED,
  window: obj({
    days: num(),
    baselineStartAt: str({ max: 40 }),
    baselineEndAt: str({ max: 40 }),
    timezone: str({ max: 16 }),
  }),
  coverage: obj({
    countersDays: num(),
    logRetentionDays: num(),
    noBaselineCount: num(),
  }),
  hasAnomaly: bool(),
  anomalies: arr({
    anomalyCode: str({ max: 40 }),
    window: str({ max: 10 }),
    scope: str({ max: 12 }),
    scopeId: num(),
    scopeName: shortText(),
    metric: str({ max: 12 }),
    observed: num(),
    baselineAvg: num(),
    ratio: num(),
    message: str({ max: 120, redact: true }),
  }),
  thresholds: obj({
    ratio: num(),
    minRequests: num(),
    minTokens: num(),
    minCost: num(),
    errorRateRatio: num(),
    minErrorRate: num(),
    minRequestsForErrorRate: num(),
    maxAnomalies: num(),
  }),
  rules: arr({
    rule: str({ max: 40 }),
    evaluated: bool(),
    reason: str({ max: 20 }),
  }),
};

export const GET_AI_BUDGET_STATUS_TEMPLATE: TemplateFields = {
  ...BUDGET_PACKAGE_SHARED,
  scope: str({ max: 12 }),
  enforcement: bool(),
  periods: obj({
    day: obj({
      label: str({ max: 20 }),
      startAt: str({ max: 40 }),
      resetAt: str({ max: 40 }),
    }),
    month: obj({
      label: str({ max: 20 }),
      startAt: str({ max: 40 }),
      resetAt: str({ max: 40 }),
    }),
  }),
  aggregates: arr({
    id: num(),
    name: shortText(),
    enabled: bool(),
    budgetActive: bool(),
    routing: obj(ROUTING),
    day: obj(PERIOD_SLOT),
    month: obj(PERIOD_SLOT),
  }),
  accessKeys: obj({
    withLimits: num(),
    overLimit: num(),
    warned: num(),
  }),
  models: obj({
    budgetsConfigured: num(),
    executed: bool(),
    note: str({ max: 80 }),
  }),
  workbenchRoles: arr({
    id: num(),
    name: shortText(),
    enabled: bool(),
    budgetConfigured: bool(),
    day: obj(PERIOD_SLOT),
    month: obj(PERIOD_SLOT),
  }),
};

export const BUDGET_TEMPLATES: Readonly<Record<string, TemplateFields>> = Object.freeze({
  analyze_ai_usage: ANALYZE_AI_USAGE_TEMPLATE,
  detect_ai_spend_anomaly: DETECT_AI_SPEND_ANOMALY_TEMPLATE,
  get_ai_budget_status: GET_AI_BUDGET_STATUS_TEMPLATE,
});
