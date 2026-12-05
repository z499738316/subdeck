import type {
  AccessLogsResponse,
  AiUsageResponse,
  AuditLogsResponse,
  NotificationDeliveryListResponse,
} from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';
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
  detail: JsonObject;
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
}

export interface AiUsageData {
  scope: string;
  period: string;
  periodKey: string;
  resetAt: string;
  enforcement: boolean;
  items: AiBudgetRow[];
}

function parseAccessItem(value: JsonObject): AccessLog {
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
    detail: record(value.detail),
  };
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
  };
}

export function parseAccessPage(raw: AccessLogsResponse): LogPage<AccessLog> {
  return {
    items: raw.data.map(parseAccessItem),
    total: raw.pagination.total,
    page: raw.pagination.page,
    pageSize: raw.pagination.pageSize,
    totalPages: raw.pagination.totalPages,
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
