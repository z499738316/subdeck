import type {
  ClientLabelsResponse,
  ClientStatus,
  FamilyServicesResponse,
  FamilyStatus,
} from '@/lib/api-types';
import {
  CLIENT_TARGET_TYPE_MAX,
  FAMILY_INTERVAL_DEFAULT,
  type ClientLabelRow,
  type ClientRow,
  type ClientStatusData,
  type FamilyCheckRow,
  type FamilyListData,
  type FamilyServiceRow,
  type FamilyServiceStatus,
  type FamilySummary,
  type StatusPageConfig,
} from './services-types';

/* ------------------------------------------------------------------ */
/* 空值安全读取                                                        */
/* ------------------------------------------------------------------ */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function asBoolean(value: unknown): boolean {
  return value === true;
}

function statusOf(value: unknown): FamilyServiceStatus {
  return value === 'online' ||
    value === 'auth' ||
    value === 'error' ||
    value === 'offline' ||
    value === 'unknown'
    ? value
    : 'unknown';
}

/* ------------------------------------------------------------------ */
/* API → 本地模型                                                      */
/* ------------------------------------------------------------------ */

export function normalizeStatusPage(raw: unknown): StatusPageConfig {
  const item = isRecord(raw) ? raw : {};
  return {
    enabled: asBoolean(item.enabled),
    slug: asText(item.slug),
    hasToken: asBoolean(item.hasToken),
    maskedToken: asText(item.maskedToken),
    publicPath: asText(item.publicPath),
  };
}

function normalizeFamilyService(raw: unknown): FamilyServiceRow {
  const item = isRecord(raw) ? raw : {};
  return {
    id: asNumber(item.id),
    name: asText(item.name),
    group: asText(item.group),
    host: asText(item.host),
    enabled: asBoolean(item.enabled),
    allowPrivate: asBoolean(item.allowPrivate),
    intervalSeconds: asNumber(item.intervalSeconds, FAMILY_INTERVAL_DEFAULT),
    lastStatus: statusOf(item.lastStatus),
    lastElapsedMs: asNumber(item.lastElapsedMs),
    lastErrorCode: asText(item.lastErrorCode),
    lastCheckedAt: asText(item.lastCheckedAt),
    updatedAt: asText(item.updatedAt),
  };
}

export function normalizeFamilyList(raw: FamilyServicesResponse | undefined): FamilyListData {
  const source: Record<string, unknown> = isRecord(raw) ? raw : {};
  const items = Array.isArray(source.items)
    ? (source.items as unknown[]).map(normalizeFamilyService)
    : [];
  return {
    items,
    probeEnabled: asBoolean(source.probeEnabled),
    statusPage: normalizeStatusPage(source.statusPage),
  };
}

export function normalizeFamilySummary(raw: FamilyStatus | undefined): FamilySummary {
  const source: Record<string, unknown> = isRecord(raw) ? raw : {};
  const counts = isRecord(source.counts) ? source.counts : {};
  return {
    probeEnabled: asBoolean(source.probeEnabled),
    statusPage: normalizeStatusPage(source.statusPage),
    overall: asText(source.overall),
    updatedAt: asText(source.updatedAt),
    total: asNumber(source.total),
    counts: {
      online: asNumber(counts.online),
      auth: asNumber(counts.auth),
      error: asNumber(counts.error),
      offline: asNumber(counts.offline),
      unknown: asNumber(counts.unknown),
      disabled: asNumber(counts.disabled),
    },
  };
}

export function normalizeFamilyChecks(raw: unknown): FamilyCheckRow[] {
  const source: Record<string, unknown> = isRecord(raw) ? raw : {};
  if (!Array.isArray(source.items)) return [];
  return (source.items as unknown[]).map((rawItem) => {
    const item = isRecord(rawItem) ? rawItem : {};
    return {
      status: statusOf(item.status),
      httpStatus: asNumber(item.httpStatus),
      elapsedMs: asNumber(item.elapsedMs),
      errorCode: asText(item.errorCode),
      checkedAt: asText(item.checkedAt),
    };
  });
}

export function normalizeClientStatus(raw: ClientStatus | undefined): ClientStatusData {
  const source: Record<string, unknown> = isRecord(raw) ? raw : {};
  const entries = Array.isArray(source.entries)
    ? (source.entries as unknown[]).map((rawEntry): ClientRow => {
        const item = isRecord(rawEntry) ? rawEntry : {};
        const targetTypes = Array.isArray(item.targetTypes)
          ? (item.targetTypes as unknown[]).slice(0, CLIENT_TARGET_TYPE_MAX).map((rawTarget) => {
              const target = isRecord(rawTarget) ? rawTarget : {};
              return {
                type: asText(target.type),
                label: asText(target.label) || asText(target.type),
                count: asNumber(target.count),
              };
            })
          : [];
        return {
          family: asText(item.family, 'unknown'),
          displayName: asText(item.displayName) || asText(item.name) || asText(item.family),
          confirmed: asBoolean(item.confirmed),
          requestCount: asNumber(item.requestCount),
          latestAt: asText(item.latestAt),
          lastStatus: asNumber(item.lastStatus),
          statusClass: asText(item.statusClass, 'unknown'),
          targetTypes,
        };
      })
    : [];
  return {
    days: asNumber(source.days, 7),
    updatedAt: asText(source.updatedAt),
    totalRequests: asNumber(source.totalRequests),
    entries,
  };
}

function normalizeClientLabel(raw: unknown): ClientLabelRow {
  const item = isRecord(raw) ? raw : {};
  const family = asText(item.family, 'unknown');
  const defaultLabel = asText(item.defaultLabel) || family;
  return {
    family,
    defaultLabel,
    label: asText(item.label) || defaultLabel,
    confirmed: asBoolean(item.confirmed),
    customized: asBoolean(item.customized),
  };
}

export function normalizeClientLabels(raw: ClientLabelsResponse | undefined): ClientLabelRow[] {
  const source: Record<string, unknown> = isRecord(raw) ? raw : {};
  return Array.isArray(source.labels) ? (source.labels as unknown[]).map(normalizeClientLabel) : [];
}
