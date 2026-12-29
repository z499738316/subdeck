/*
 * 工具出参白名单模板（Phase 1 批次 2）：资源配置 / 聚合 / 本地订阅登记 / 主机 / 监控。
 * - 每个键都是显式保留声明；源响应中未列出的字段（sourceUrl、ai.baseUrl、
 *   ai.endpoints、ai.typeConfig、tokenHint、last.ip、series、slug、publicPath、
 *   config 原文等）一律不进模型（T7-01 / F23）。
 * - 名称与自由文本叶子带 redact（URL/IPv4 归零）；AI 模型类资源只留
 *   协议类型、模型名与是否已配置密钥（布尔）。
 */
import {
  arr,
  bool,
  num,
  numArr,
  obj,
  opt,
  shortText,
  str,
  strArr,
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

const RESOURCE_LIST_ITEM: TemplateFields = {
  id: num(),
  name: shortText(),
  kind: str({ max: 40 }),
  ruleType: str({ max: 20 }),
  enabled: bool(),
  description: text(),
  modelType: str({ max: 20 }),
  models: strArr(),
  hasKey: bool(),
  revision: num(),
  createdAt: str({ max: 40 }),
  updatedAt: str({ max: 40 }),
};

export const LIST_RESOURCES: TemplateFields = {
  items: arr(RESOURCE_LIST_ITEM),
  pagination: obj(PAGINATION),
};

// 批次 5 validate_resource：能力出参模板（裁决 5）——不含 slug（公开路径）；
// AI 模型行在管线已排除；issues 文本为脱敏原因清单。
const VALIDATION_ISSUE: TemplateFields = {
  level: str({ max: 10 }),
  message: text(),
};
const VALIDATION_ITEM: TemplateFields = {
  id: num(),
  name: shortText(),
  kind: str({ max: 40 }),
  ruleType: str({ max: 20 }),
  enabled: bool(),
  errors: num(),
  warnings: num(),
  issues: arr(VALIDATION_ISSUE),
};

export const VALIDATE_RESOURCE: TemplateFields = {
  items: arr(VALIDATION_ITEM),
  pagination: obj(PAGINATION),
  summary: obj({
    resources: num(),
    clean: num(),
    withIssues: num(),
    errors: num(),
    warnings: num(),
  }),
};

// 批次 6（01 §4.1 #1）analyze_mihomo_rules：能力出参模板——只含统计、分布与问题位置；
// 不含规则原文/规则 payload、slug（公开路径）、来源地址与资源内容。
const RULES_AUDIT_RESOURCE: TemplateFields = {
  id: num(),
  name: shortText(),
  kind: str({ max: 40 }),
  ruleType: str({ max: 20 }),
  enabled: bool(),
  revision: num(),
  updatedAt: str({ max: 40 }),
};

export const RULES_AUDIT: TemplateFields = {
  found: bool(),
  reason: str({ max: 40 }),
  resource: opt(RULES_AUDIT_RESOURCE),
  stats: opt({
    lines: num(),
    entries: num(),
    comments: num(),
    blank: num(),
    uniqueEntries: num(),
    duplicateLines: num(),
    conflictCount: num(),
    malformedCount: num(),
    duplicateGroupsTruncated: bool(),
    conflictsTruncated: bool(),
    malformedTruncated: bool(),
  }),
  typeCounts: arr({ name: str({ max: 40 }), count: num() }),
  policyCounts: arr({ name: str({ max: 200 }), count: num() }),
  duplicates: arr({
    type: str({ max: 40 }),
    policy: str({ max: 200 }),
    count: num(),
    lines: numArr(),
  }),
  conflicts: arr({
    type: str({ max: 40 }),
    policies: arr({ policy: str({ max: 200 }), lines: numArr() }),
  }),
  malformedLines: numArr(),
};

export const GET_RESOURCE: TemplateFields = {
  found: bool(),
  id: num(),
  name: shortText(),
  kind: str({ max: 40 }),
  ruleType: str({ max: 20 }),
  enabled: bool(),
  description: text(),
  revision: num(),
  createdAt: str({ max: 40 }),
  updatedAt: str({ max: 40 }),
  content: str({ max: 20000 }),
  ai: opt({
    type: str({ max: 20 }),
    models: strArr(),
    hasKey: bool(),
  }),
};

const AGGREGATE_ITEM: TemplateFields = {
  id: num(),
  name: shortText(),
  kind: str({ max: 20 }),
  enabled: bool(),
  expiresAt: str({ max: 40 }),
  revision: num(),
  createdAt: str({ max: 40 }),
  updatedAt: str({ max: 40 }),
  description: text(),
};

export const LIST_AGGREGATES: TemplateFields = {
  items: arr(AGGREGATE_ITEM),
  pagination: obj(PAGINATION),
};

export const GET_AGGREGATE: TemplateFields = {
  found: bool(),
  id: num(),
  name: shortText(),
  kind: str({ max: 20 }),
  enabled: bool(),
  expiresAt: str({ max: 40 }),
  revision: num(),
  createdAt: str({ max: 40 }),
  updatedAt: str({ max: 40 }),
  members: obj({
    subscriptions: strArr(),
    resources: strArr(),
  }),
};

const SUBSCRIPTION_ITEM: TemplateFields = {
  id: str({ max: 60 }),
  name: shortText(),
  enabled: bool(),
  updatedAt: str({ max: 40 }),
  hasAccessToken: bool(),
  lastCheck: opt({
    status: str({ max: 20 }),
    checkedAt: str({ max: 40 }),
    errorKind: str({ max: 60 }),
  }),
};

export const LIST_SUBSCRIPTIONS: TemplateFields = {
  items: arr(SUBSCRIPTION_ITEM),
  truncated: bool(),
};

export const GET_SUBSCRIPTION: TemplateFields = {
  found: bool(),
  id: str({ max: 60 }),
  name: shortText(),
  enabled: bool(),
  updatedAt: str({ max: 40 }),
  hasAccessToken: bool(),
  checks: arr({
    status: str({ max: 20 }),
    checkedAt: str({ max: 40 }),
    errorKind: str({ max: 60 }),
  }),
};

const HOST_ITEM: TemplateFields = {
  id: num(),
  name: shortText(),
  group: shortText(),
  tags: strArr(),
  status: str({ max: 20 }),
  version: str({ max: 60 }),
  lastSeenAt: str({ max: 40 }),
  metrics: obj({
    cpuPct: num(),
    cpuCores: num(),
    memTotalBytes: num(),
    memUsedBytes: num(),
    diskTotalBytes: num(),
    diskUsedBytes: num(),
    load1: num(),
    uptimeSeconds: num(),
  }),
};

export const LIST_HOSTS: TemplateFields = {
  items: arr(HOST_ITEM),
  total: num(),
};

const MONITOR_ITEM: TemplateFields = {
  id: num(),
  name: shortText(),
  group: shortText(),
  type: str({ max: 20 }),
  enabled: bool(),
  status: str({ max: 20 }),
  availability24h: num(),
  availability30d: num(),
  lastCheck: opt({
    status: str({ max: 20 }),
    at: str({ max: 40 }),
    latencyMs: num(),
  }),
};

export const LIST_MONITORS: TemplateFields = {
  items: arr(MONITOR_ITEM),
  total: num(),
};

// 批次 3（N2 / T-L-02）：list_triggers 出参白名单模板——只含编号、名称、类型、
// 时间表达式或事件键、启停、最近触发与可读描述；不含 promptTemplate / filter /
// delivery / dedupe / agent（01 §4 「投影不含提示词与投递配置」）。
export const LIST_TRIGGERS: TemplateFields = {
  items: arr({
    id: num(),
    name: shortText(),
    type: str({ max: 20 }),
    schedule: str({ max: 520 }),
    eventKey: str({ max: 70 }),
    enabled: bool(),
    lastFiredAt: num(),
    readable: str({ max: 200 }),
  }),
  truncated: bool(),
};

// Phase 3 批 1：list_outputs 出参白名单模板（与 list_triggers 同型）——只含编号、标题、
// 类型、时间表达式、启停、最近生成时间与可读计划说明；不含 definition / delivery /
// content 及任何正文、指标配置、渠道编号或名称。
export const LIST_OUTPUTS: TemplateFields = {
  items: arr({
    id: num(),
    title: shortText(),
    type: str({ max: 20 }),
    schedule: str({ max: 520 }),
    enabled: bool(),
    lastGeneratedAt: num(),
    readable: str({ max: 200 }),
  }),
  truncated: bool(),
};
