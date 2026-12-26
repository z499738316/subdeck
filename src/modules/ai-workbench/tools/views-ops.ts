/*
 * 工具出参白名单模板（Phase 1 批次 2）：访问汇总 / 归因 / 审计 / 用量 / 流量 /
 * 体检作业 / 状态页事件 / 维护窗口。
 * - 归因剔除密钥掩码与上游密钥 id/名称/前缀、公开 slug（取舍 3）；审计剔除
 *   ip/userAgent/username/requestId/detail（取舍 2）；用量剔除密钥三项（F23）。
 * - 流量统计只保留聚合计数与模型 / 聚合名称维度，不保留渠道成本明细与
 *   aggregateKey（键名含词根会误触发复扫，且非趋势所需）。
 */
import {
  arr,
  bool,
  num,
  obj,
  opt,
  rec,
  scalar,
  shortText,
  str,
  text,
  type TemplateFields,
} from './templates.js';

const PAGINATION: TemplateFields = {
  page: num(),
  pageSize: num(),
  total: num(),
  totalPages: num(),
  hasMore: bool(),
};

export const GET_ACCESS_SUMMARY: TemplateFields = {
  range: obj({
    label: str({ max: 10 }),
    from: num(),
    to: num(),
  }),
  total: num(),
  errors: num(),
  byStatusClass: arr({ statusClass: str({ max: 10 }), count: num() }),
  byKind: arr({ kind: str({ max: 30 }), count: num(), errors: num() }),
  byRoute: arr({
    route: str({ max: 120 }),
    method: str({ max: 10 }),
    count: num(),
    errors: num(),
    lastErrorAt: num(),
  }),
  errorFirstAt: num(),
  buckets: arr({ at: num(), count: num(), errors: num() }),
  truncated: bool(),
};

export const GET_ACCESS_ATTRIBUTION: TemplateFields = {
  available: bool(),
  reason: str({ max: 40 }),
  request: obj({
    at: str({ max: 40 }),
    aggregateId: num(),
    aggregateName: shortText(),
    clientModel: str({ max: 120 }),
    protocol: str({ max: 30 }),
    isStream: bool(),
    status: num(),
    errorCategory: str({ max: 60 }),
    durationMs: num(),
    responseType: str({ max: 30 }),
    inputTokens: num(),
    outputTokens: num(),
    cost: num(),
    costUnknown: num(),
  }),
  candidates: arr({
    index: num(),
    resourceId: num(),
    resourceName: shortText(),
    model: str({ max: 120 }),
    modelType: str({ max: 20 }),
    targetType: str({ max: 30 }),
    mode: str({ max: 30 }),
    attempted: bool(),
    skipReason: str({ max: 60 }),
  }),
  attempts: arr({
    index: num(),
    candidateIndex: num(),
    resourceName: shortText(),
    model: str({ max: 120 }),
    upstreamStatus: num(),
    errorCategory: str({ max: 60 }),
    durationMs: num(),
    retry: bool(),
    failover: bool(),
    result: str({ max: 30 }),
  }),
  final: opt({
    clientStatus: num(),
    errorCategory: str({ max: 60 }),
    finalCandidateIndex: num(),
    finalResourceName: shortText(),
    finalModel: str({ max: 120 }),
    retryCount: num(),
    failoverCount: num(),
  }),
  truncated: bool(),
  candidatesTotal: num(),
  attemptsTotal: num(),
};

export const QUERY_AUDIT_LOGS: TemplateFields = {
  items: arr({
    id: num(),
    createdAt: str({ max: 40 }),
    action: str({ max: 80 }),
    targetType: str({ max: 40 }),
    targetId: num(),
    targetName: shortText(),
  }),
  pagination: obj(PAGINATION),
};

const USAGE_PREDICTION: TemplateFields = {
  status: str({ max: 20 }),
  percent: num(),
  projectedTokens: num(),
  projectedCost: num(),
  elapsedPercent: num(),
};

const USAGE_ITEM: TemplateFields = {
  scope: str({ max: 20 }),
  scopeId: num(),
  name: shortText(),
  period: str({ max: 10 }),
  periodKey: str({ max: 20 }),
  resetAt: str({ max: 40 }),
  enabled: bool(),
  tokensIn: num(),
  tokensOut: num(),
  tokens: num(),
  requests: num(),
  cost: num(),
  costUnknown: num(),
  percent: num(),
  status: str({ max: 20 }),
  prediction: obj(USAGE_PREDICTION),
  aggregateName: shortText(),
};

export const GET_AI_USAGE: TemplateFields = {
  items: arr(USAGE_ITEM),
  pagination: obj(PAGINATION),
  meta: obj({
    scope: str({ max: 20 }),
    period: str({ max: 10 }),
    periodKey: str({ max: 20 }),
    resetAt: str({ max: 40 }),
    enforcement: bool(),
  }),
};

const TRAFFIC_SERIES_ITEM: TemplateFields = {
  bucket: str({ max: 40 }),
  label: str({ max: 40 }),
  requests: num(),
  bytes: num(),
  errors: num(),
};

export const GET_TRAFFIC_STATS: TemplateFields = {
  range: str({ max: 10 }),
  since: str({ max: 40 }),
  totals: obj({
    requests: num(),
    bytes: num(),
    errors: num(),
    targets: num(),
    aiRequests: num(),
  }),
  series: arr(TRAFFIC_SERIES_ITEM),
  kinds: arr({ kind: str({ max: 30 }), requests: num(), bytes: num(), errors: num() }),
  variants: arr({
    kind: str({ max: 30 }),
    variant: str({ max: 60 }),
    requests: num(),
    bytes: num(),
  }),
  ai: obj({
    requests: num(),
    billableRequests: num(),
    countRequests: num(),
    errors: num(),
    tokens: obj({
      input: num(),
      billableInput: num(),
      output: num(),
      cacheRead: num(),
      cacheWrite: num(),
      total: num(),
    }),
    streamRequests: num(),
    streamRatio: num(),
    avgFirstByteMs: num(),
    models: arr({
      model: str({ max: 120 }),
      requests: num(),
      inputTokens: num(),
      outputTokens: num(),
      errors: num(),
      avgFirstByteMs: num(),
      streamRequests: num(),
    }),
    aggregates: arr({
      aggregate: shortText(),
      aggregateId: num(),
      requests: num(),
      errors: num(),
      totalTokens: num(),
      lastAt: str({ max: 40 }),
    }),
  }),
  targets: arr({
    kind: str({ max: 30 }),
    targetType: str({ max: 30 }),
    targetId: num(),
    targetName: shortText(),
    requests: num(),
    bytes: num(),
    errors: num(),
    lastAt: str({ max: 40 }),
  }),
};

export const LIST_CHECK_RUNS: TemplateFields = {
  items: arr({
    id: str({ max: 80 }),
    type: str({ max: 20 }),
    status: str({ max: 20 }),
    createdAt: str({ max: 40 }),
    startedAt: str({ max: 40 }),
    finishedAt: str({ max: 40 }),
    progress: obj({ total: num(), checked: num(), percent: num() }),
    summary: rec(scalar()),
    error: opt({ code: str({ max: 60 }), message: text() }),
  }),
  pagination: obj(PAGINATION),
};

export const LIST_STATUS_EVENTS: TemplateFields = {
  items: arr({
    id: num(),
    title: shortText(),
    status: str({ max: 20 }),
    statusLabel: str({ max: 20 }),
    scopeType: str({ max: 20 }),
    scopeLabel: str({ max: 120 }),
    createdAt: str({ max: 40 }),
    updatedAt: str({ max: 40 }),
    resolvedAt: str({ max: 40 }),
    latestNote: text(),
    updateCount: num(),
  }),
  total: num(),
  active: num(),
  resolved: num(),
};

export const LIST_MAINTENANCE_WINDOWS: TemplateFields = {
  items: arr({
    id: num(),
    title: shortText(),
    scopeType: str({ max: 20 }),
    scopeLabel: str({ max: 120 }),
    startsAt: str({ max: 40 }),
    endsAt: str({ max: 40 }),
    note: text(),
    status: str({ max: 20 }),
  }),
  active: num(),
  upcoming: num(),
  ended: num(),
};

/** 知识检索工具：片段投影（docPath / title / snippet / version；信封包裹由运行时完成）。 */
export const SEARCH_KNOWLEDGE: TemplateFields = {
  ready: bool(),
  message: str({ max: 40 }),
  hits: arr({
    docPath: str({ max: 300 }),
    title: shortText(),
    snippet: text(),
    version: str({ max: 32 }),
  }),
};
