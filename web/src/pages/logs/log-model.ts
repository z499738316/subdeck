import type {
  AccessLogsResponse,
  AiUsageKeysResponse,
  AiUsageResponse,
  AuditLogsResponse,
  NotificationDeliveryListResponse,
} from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';
import {
  KEY_USAGE_PAGE_SIZE,
  type AiKeyUsageData,
  type AiKeyUsageMeta,
  type AiKeyUsageRow,
} from './ai-key-usage-model';
import { num, optNumber, optText, record, records, text } from './logs-util';
import { parseUnits, type AiUnitTotals } from './traffic-model';

export interface AccessLog {
  id: number;
  createdAt: string;
  kind: string;
  targetType: string;
  targetId: number | null;
  targetName: string;
  slug: string;
  variant: string;
  method: string;
  path: string;
  status: number;
  bytes: number;
  durationMs: number;
  ip: string;
  userAgent: string;
  model: string;
  upstreamModel: string;
  inputTokens: number;
  outputTokens: number;
  isStream: boolean;
  firstByteMs: number;
  channelName: string;
  accessKeyId: number | null;
  accessKeyName: string;
  accessKeyMask: string;
  detail: JsonObject;
}

/** 访问日志筛选下拉选项：当前筛选范围内出现过的聚合访问密钥。 */
export interface AccessKeyOption {
  id: number;
  name: string;
  aggregateId: number | null;
  aggregateName: string;
}

export interface AccessPage extends LogPage<AccessLog> {
  /** 老响应没有 meta.accessKeys 时为 undefined，页面据此隐藏下拉。 */
  accessKeys?: AccessKeyOption[];
}

export interface AuditChange {
  field: string;
  label?: string;
  type?: string;
  secret?: boolean;
  change?: string;
  from?: unknown;
  to?: unknown;
  added?: unknown[];
  removed?: unknown[];
  truncated?: boolean;
}

export interface AuditContent {
  bytes: number;
  bytesDelta: number;
  versionNo: number;
  previousVersionNo: number;
  hash: string;
  sourceHost: string;
  changedFields: string[];
  added: number;
  removed: number;
  modified: number;
  truncated: boolean;
}

export interface AuditLog {
  id: number;
  createdAt: string;
  action: string;
  targetType: string;
  targetName: string;
  changes: AuditChange[];
  content: AuditContent | null;
  snapshot: boolean;
  summary: string;
  structured: boolean;
  truncated: boolean;
  omitted: number;
  username: string;
  ip: string;
  userAgent: string;
  /** PAT 归属：业务写展示「经访问令牌」；pat.* 生命周期记录不使用。 */
  via: string;
  tokenId: number | null;
  tokenName: string;
  reason: string;
  method: string;
  path: string;
  /** 原始 detail 对象（Phase 3 批 3：产出审计 detail 字段展示用，纯文本渲染）。 */
  detail?: JsonObject;
}

export interface LogPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface NotifyLog {
  id: number;
  createdAt: string;
  eventLabel: string;
  objectName: string;
  channelName: string;
  result: string;
  reason: string;
  attempts: number;
  durationMs: number;
}

export interface AiBudgetPrediction {
  status: 'unavailable' | 'exhausted' | 'none' | 'zero' | 'ok' | string;
  percent: number | null;
  projectedTokens: number | null;
  projectedCost: number | null;
  limitAt: string;
  elapsedPercent: number;
}

export interface AiBudgetRow {
  scopeId: number;
  name: string;
  period: string;
  enabled: boolean;
  active: boolean;
  hardAction: string;
  softPercent: number;
  tokenLimit: number | null;
  costLimit: number | null;
  tokenBudgetApplicable: boolean;
  tokens: number;
  tokensIn: number;
  tokensOut: number;
  requests: number;
  billableRequests: number;
  units: AiUnitTotals;
  cost: number;
  costUnknown: number;
  percent: number | null;
  status: string;
  lastAlertAt: string;
  prediction: AiBudgetPrediction | null;
  aggregateId?: number | null;
  aggregateName?: string;
  keyId?: number | null;
  keyName?: string;
  keyMask?: string;
  keyEnabled?: boolean;
}

export interface AiUsageData {
  scope: string;
  period: string;
  periodKey: string;
  resetAt: string;
  enforcement: boolean;
  items: AiBudgetRow[];
}

function positiveId(value: unknown): number | null {
  const id = optNumber(value);
  return id !== null && Number.isSafeInteger(id) && id >= 1 ? id : null;
}

function parseAccessItem(value: JsonObject): AccessLog {
  const detail = record(value.detail);
  return {
    id: num(value.id),
    createdAt: text(value.createdAt),
    kind: text(value.kind),
    targetType: text(value.targetType),
    targetId: optNumber(value.targetId),
    targetName: text(value.targetName),
    slug: text(value.slug),
    variant: text(value.variant),
    method: text(value.method),
    path: text(value.path),
    status: num(value.status),
    bytes: num(value.bytes),
    durationMs: num(value.durationMs),
    ip: text(value.ip),
    userAgent: text(value.userAgent),
    model: text(value.model),
    upstreamModel: text(value.upstreamModel),
    inputTokens: num(value.inputTokens),
    outputTokens: num(value.outputTokens),
    isStream: Boolean(value.isStream),
    firstByteMs: num(value.firstByteMs),
    channelName: text(value.channelName),
    // 契约已从 detail 提升到行字段；老响应只在 detail 里有时兜底解析。
    accessKeyId: positiveId(value.accessKeyId) ?? positiveId(detail.access_key_id),
    accessKeyName: text(value.accessKeyName) || text(detail.access_key_name),
    accessKeyMask: text(value.accessKeyMask) || text(detail.access_key_mask),
    detail,
  };
}

/** 「名称 (#id) · 掩码」；缺失掩码只显示名称与 id，无 id 只显示名称。 */
export function accessKeyLabel(id: number | null, name: string, mask = ''): string {
  if (id && name) return mask ? `${name} (#${id}) · ${mask}` : `${name} (#${id})`;
  return name || (id ? `#${id}` : '');
}

function parseAccessKeyOptions(raw: AccessLogsResponse): AccessKeyOption[] | undefined {
  const options = raw.meta?.accessKeys;
  if (!Array.isArray(options)) return undefined;
  const parsed: AccessKeyOption[] = [];
  for (const rawOption of options) {
    const option = record(rawOption);
    const id = positiveId(option.id);
    if (id === null) continue;
    parsed.push({
      id,
      name: text(option.name),
      aggregateId: positiveId(option.aggregateId),
      aggregateName: text(option.aggregateName),
    });
  }
  return parsed;
}

function parseAuditChange(value: JsonObject): AuditChange {
  return {
    field: text(value.field),
    label: optText(value.label),
    type: optText(value.type),
    secret: Boolean(value.secret),
    change: optText(value.change),
    from: value.from,
    to: value.to,
    added: Array.isArray(value.added) ? value.added : undefined,
    removed: Array.isArray(value.removed) ? value.removed : undefined,
    truncated: Boolean(value.truncated),
  };
}

function parseAuditContent(value: unknown): AuditContent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const content = value as JsonObject;
  return {
    bytes: num(content.bytes),
    bytesDelta: num(content.bytesDelta),
    versionNo: num(content.versionNo),
    previousVersionNo: num(content.previousVersionNo),
    hash: text(content.hash),
    sourceHost: text(content.sourceHost),
    changedFields: Array.isArray(content.changedFields) ? content.changedFields.map(text) : [],
    added: num(content.added),
    removed: num(content.removed),
    modified: num(content.modified),
    truncated: Boolean(content.truncated),
  };
}

function parseAuditItem(value: JsonObject): AuditLog {
  const detail = record(value.detail);
  const structured = Boolean(
    detail.v === 1 ||
    Array.isArray(detail.changes) ||
    (detail.content && typeof detail.content === 'object'),
  );
  return {
    id: num(value.id),
    createdAt: text(value.createdAt),
    action: text(value.action),
    targetType: text(value.targetType),
    targetName: text(value.targetName),
    changes: records(detail.changes).map(parseAuditChange),
    content: parseAuditContent(detail.content),
    snapshot: Boolean(detail.snapshot),
    summary: text(detail.summary),
    structured,
    truncated: Boolean(detail.truncated),
    omitted: num(detail.omitted),
    username: text(value.username),
    ip: text(value.ip),
    userAgent: text(value.userAgent),
    via: text(value.via) || text(detail.via),
    tokenId: positiveId(value.tokenId) ?? positiveId(detail.tokenId),
    tokenName: text(value.tokenName) || text(detail.tokenName),
    reason: text(value.reason) || text(detail.reason),
    method: text(value.method) || text(detail.method),
    path: text(value.path) || text(detail.path),
    detail,
  };
}

export function parseAccessPage(raw: AccessLogsResponse): AccessPage {
  return {
    items: raw.data.map(parseAccessItem),
    total: raw.pagination.total,
    page: raw.pagination.page,
    pageSize: raw.pagination.pageSize,
    totalPages: raw.pagination.totalPages,
    accessKeys: parseAccessKeyOptions(raw),
  };
}

export function parseAuditPage(raw: AuditLogsResponse): LogPage<AuditLog> {
  return {
    items: raw.data.map(parseAuditItem),
    total: raw.pagination.total,
    page: raw.pagination.page,
    pageSize: raw.pagination.pageSize,
    totalPages: raw.pagination.totalPages,
  };
}

export interface NotifyPage {
  items: NotifyLog[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasMore: boolean;
  retentionDays: number | null;
}

function parseNotifyItem(item: JsonObject): NotifyLog {
  return {
    id: num(item.id),
    createdAt: text(item.createdAt),
    eventLabel: text(item.eventLabel) || '—',
    objectName: text(item.objectName),
    channelName: text(item.channelName) || '—',
    result: text(item.result) || 'skipped',
    reason: text(item.reason),
    attempts: num(item.attempts),
    durationMs: num(item.durationMs),
  };
}

export function parseNotifyPage(raw: NotificationDeliveryListResponse): NotifyPage {
  return {
    items: raw.data.map(parseNotifyItem),
    total: raw.pagination.total,
    page: raw.pagination.page,
    pageSize: raw.pagination.pageSize,
    totalPages: raw.pagination.totalPages,
    hasMore: raw.pagination.hasMore,
    retentionDays: optNumber(raw.meta.retentionDays),
  };
}

function parsePrediction(value: unknown): AiBudgetPrediction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as JsonObject;
  const status = text(raw.status);
  if (!status) return null;
  return {
    status,
    percent: optNumber(raw.percent),
    projectedTokens: optNumber(raw.projectedTokens),
    projectedCost: optNumber(raw.projectedCost),
    limitAt: text(raw.limitAt),
    elapsedPercent: num(raw.elapsedPercent),
  };
}

function hasOwnField(value: JsonObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function optionalNumber(value: JsonObject, key: string): number | null | undefined {
  return hasOwnField(value, key) ? optNumber(value[key]) : undefined;
}

function optionalBool(value: JsonObject, key: string): boolean | undefined {
  return typeof value[key] === 'boolean' ? (value[key] as boolean) : undefined;
}

function parseBudgetItem(value: JsonObject): AiBudgetRow {
  const limits = record(value.limits);
  return {
    scopeId: num(value.scopeId),
    name: text(value.name) || '—',
    period: text(value.period),
    enabled: Boolean(value.enabled),
    active: Boolean(value.active),
    hardAction: text(value.hardAction),
    softPercent: num(value.softPercent),
    tokenLimit: optNumber(limits.tokens),
    costLimit: optNumber(limits.cost),
    tokenBudgetApplicable: Boolean(value.tokenBudgetApplicable),
    tokens: num(value.tokens),
    tokensIn: num(value.tokensIn),
    tokensOut: num(value.tokensOut),
    requests: num(value.requests),
    billableRequests: num(value.billableRequests),
    units: parseUnits(value),
    cost: num(value.cost),
    costUnknown: num(value.costUnknown),
    percent: optNumber(value.percent),
    status: text(value.status) || 'ok',
    lastAlertAt: text(value.lastAlertAt),
    prediction: parsePrediction(value.prediction),
    aggregateId: optionalNumber(value, 'aggregateId'),
    aggregateName: optText(value.aggregateName),
    keyId: optionalNumber(value, 'keyId'),
    keyName: optText(value.keyName),
    keyMask: optText(value.keyMask),
    keyEnabled: optionalBool(value, 'keyEnabled'),
  };
}

export function parseAiUsage(raw: AiUsageResponse): AiUsageData {
  return {
    scope: raw.meta.scope,
    period: raw.meta.period,
    periodKey: raw.meta.periodKey,
    resetAt: raw.meta.resetAt,
    enforcement: raw.meta.enforcement,
    items: raw.data.map(parseBudgetItem),
  };
}

function parseKeyUsageRow(value: unknown, index: number): AiKeyUsageRow {
  const row = record(value);
  const aggregateId = optNumber(row.aggregateId);
  const rawKeyId = optNumber(row.keyId);
  const keyId =
    rawKeyId !== null && Number.isSafeInteger(rawKeyId) && rawKeyId >= 1 ? rawKeyId : null;
  return {
    rowKey: `${aggregateId ?? 'na'}:${keyId ?? 'na'}:${index}`,
    aggregateId,
    aggregateName: text(row.aggregateName),
    keyId,
    keyName: text(row.keyName),
    keyMask: text(row.keyMask),
    keyStatus: text(row.keyStatus),
    requests: num(row.requests),
    billableRequests: num(row.billableRequests),
    failures: num(row.failures),
    inputTokens: num(row.inputTokens),
    outputTokens: num(row.outputTokens),
    cacheReadTokens: num(row.cacheReadTokens),
    cacheWriteTokens: num(row.cacheWriteTokens),
    characters: num(row.characters),
    audioSeconds: num(row.audioSeconds),
    images: num(row.images),
    videoSeconds: num(row.videoSeconds),
    estimatedRequests: num(row.estimatedRequests),
    cost: optNumber(row.cost),
    costUnknown: num(row.costUnknown),
    costStatus: text(row.costStatus),
  };
}

function parseKeyUsageMeta(value: unknown): AiKeyUsageMeta {
  const meta = record(value);
  return {
    range: text(meta.range),
    since: text(meta.since),
    totalRequests: optNumber(meta.totalRequests),
    attributedRequests: optNumber(meta.attributedRequests),
    unattributedRequests: optNumber(meta.unattributedRequests),
  };
}

/** 密钥用量响应解析：缺失/坏数据回退安全默认，不抛页面错误。 */
export function parseAiKeyUsage(raw: AiUsageKeysResponse): AiKeyUsageData {
  const source = record(raw);
  const pagination = record(source.pagination);
  const total = Math.max(0, Math.floor(num(pagination.total)));
  const pageSize = Math.max(1, Math.floor(num(pagination.pageSize) || KEY_USAGE_PAGE_SIZE));
  const page = Math.max(1, Math.floor(num(pagination.page) || 1));
  const totalPagesRaw = Math.floor(num(pagination.totalPages));
  const totalPages = totalPagesRaw > 0 ? totalPagesRaw : Math.max(1, Math.ceil(total / pageSize));
  return {
    items: records(source.data).map(parseKeyUsageRow),
    total,
    page,
    pageSize,
    totalPages,
    meta: parseKeyUsageMeta(source.meta),
  };
}

export function auditSummary(log: AuditLog): string {
  if (log.summary) return log.summary;
  if (log.changes.length) {
    const labels = [...new Set(log.changes.map((change) => change.label || change.field))];
    return labels.slice(0, 3).join('、');
  }
  if (log.content) {
    return log.content.versionNo ? `内容（v${log.content.versionNo}）` : '内容已更新';
  }
  return '';
}

export { parseAccessLogAttribution, parseAttribution } from './attribution-model';
