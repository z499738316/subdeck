import type { SubscriptionOverviewResponse } from '@/lib/contracts/generated';
import { formatBytes, formatPercent } from '@/lib/format';

export interface SubscriptionTrafficView {
  noFlow: boolean;
  present: boolean;
  used: number | null;
  total: number | null;
  percent: number | null;
  stale: boolean;
}

export interface SubscriptionExpireView {
  known: boolean;
  expired: boolean;
  daysLeft: number | null;
  noExpiry: boolean;
  stale: boolean;
  /** API 的到期时间戳（毫秒）；0/未知时为 null 或 0。 */
  value: number | null;
}

export interface SubscriptionLatestView {
  status: string;
  statusLabel: string;
  httpStatus: number;
  ttfbMs: number;
  errorLabel: string;
  checkedAt: string;
}

export interface SubscriptionCheckView {
  id: string;
  name: string;
  displayName: string;
  source: string;
  mergeSources: '' | 'localFirst' | 'remoteFirst';
  host: string;
  enabled: boolean;
  noFlow: boolean;
  status: string;
  statusLabel: string;
  checkState: string;
  traffic: SubscriptionTrafficView;
  expire: SubscriptionExpireView;
  attention: { any: boolean; flowHit: boolean; expireHit: boolean; reasons: string[] };
  ttfb: { recent: number | null; median: number | null; sampleCount: number };
  lastSuccessAt: string;
  latest: SubscriptionLatestView | null;
}

export interface SubscriptionChecksPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface SubscriptionChecksView {
  engineReady: boolean;
  items: SubscriptionCheckView[];
  pagination: SubscriptionChecksPagination;
  summary: {
    total: number;
    /** 服务端全量启用订阅数；缺失为 null（UI 显示 —/统计不可用）。 */
    enabled: number | null;
    ok: number;
    failed: number;
    unknown: number;
    local: number;
    attention: number;
    flowWarn: number;
    expireWarn: number;
    never: number;
    configChanged: number;
    running: number;
  };
  lastCheckedAt: string;
  generatedAt: string;
  activeRun: boolean;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function bool(value: unknown): boolean {
  return value === true;
}

function recordOf(value: unknown): Record<string, unknown> {
  return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
}

export function normalizeSubscriptionChecks(
  response: SubscriptionOverviewResponse,
): SubscriptionChecksView {
  const meta = response.meta;
  const summary = meta.summary;
  const rawPagination = response.pagination as
    Partial<NonNullable<SubscriptionOverviewResponse['pagination']>> | null | undefined;
  return {
    engineReady: bool(meta.engineReady),
    items: response.data.map(itemOf),
    pagination: {
      page: num(rawPagination?.page) || 1,
      pageSize: num(rawPagination?.pageSize) || 50,
      total:
        typeof rawPagination?.total === 'number' && Number.isFinite(rawPagination.total)
          ? rawPagination.total
          : response.data.length,
      totalPages:
        typeof rawPagination?.totalPages === 'number' && Number.isFinite(rawPagination.totalPages)
          ? Math.max(1, rawPagination.totalPages)
          : 1,
    },
    summary: {
      total: num(summary.total),
      enabled: numOrNull(summary.enabled),
      ok: num(summary.ok),
      failed: num(summary.failed),
      unknown: num(summary.unknown),
      local: num(summary.local),
      attention: num(summary.attention),
      flowWarn: num(summary.flowWarn),
      expireWarn: num(summary.expireWarn),
      never: num(summary.never),
      configChanged: num(summary.configChanged),
      running: num(summary.running),
    },
    lastCheckedAt: str(meta.lastCheckedAt),
    generatedAt: str(meta.generatedAt),
    activeRun: Boolean(meta.activeRun),
  };
}

function itemOf(raw: unknown): SubscriptionCheckView {
  const record = recordOf(raw);
  const traffic = recordOf(record.traffic);
  const expire = recordOf(record.expire);
  const attention = recordOf(record.attention);
  const ttfb = recordOf(record.ttfb);
  const latest = record.latest ? latestOf(record.latest) : null;
  const mergeSources: SubscriptionCheckView['mergeSources'] =
    record.mergeSources === 'localFirst' || record.mergeSources === 'remoteFirst'
      ? record.mergeSources
      : '';
  return {
    id: str(record.subscriptionId) || str(record.id),
    name: str(record.name),
    displayName: str(record.displayName) || str(record.name),
    source: str(record.source),
    mergeSources,
    host: str(record.host),
    enabled: record.enabled !== false,
    noFlow: bool(record.noFlow),
    status: str(record.status),
    statusLabel: str(record.statusLabel),
    checkState: str(record.checkState),
    traffic: {
      noFlow: bool(traffic.noFlow),
      present: bool(traffic.present),
      used: numOrNull(traffic.used),
      total: numOrNull(traffic.total),
      percent: numOrNull(traffic.percent),
      stale: bool(traffic.stale),
    },
    expire: {
      known: bool(expire.known),
      expired: bool(expire.expired),
      daysLeft: numOrNull(expire.daysLeft),
      noExpiry: bool(expire.noExpiry),
      stale: bool(expire.stale),
      value: numOrNull(expire.value),
    },
    attention: {
      any: bool(attention.any),
      flowHit: bool(attention.flowHit),
      expireHit: bool(attention.expireHit),
      reasons: Array.isArray(attention.reasons) ? attention.reasons.map(String) : [],
    },
    ttfb: {
      recent: numOrNull(ttfb.recent),
      median: numOrNull(ttfb.median),
      sampleCount: num(ttfb.sampleCount),
    },
    lastSuccessAt: str(record.lastSuccessAt),
    latest,
  };
}

function latestOf(raw: unknown): SubscriptionLatestView {
  const record = recordOf(raw);
  return {
    status: str(record.status),
    statusLabel: str(record.statusLabel),
    httpStatus: num(record.httpStatus),
    ttfbMs: num(record.ttfbMs),
    errorLabel: str(record.errorLabel) || str(record.errorKind),
    checkedAt: str(record.checkedAt),
  };
}

export type LampTone = 'ok' | 'warn' | 'error' | 'idle' | 'busy';

export function lampStatusOf(item: SubscriptionCheckView): LampTone {
  if (item.checkState === 'running') return 'busy';
  if (item.status === 'ok') return 'ok';
  if (item.status === 'failed') return 'error';
  if (item.checkState === 'config_changed') return 'warn';
  return 'idle';
}

export function trafficText(item: SubscriptionCheckView): string {
  if (item.traffic.noFlow) return '不计流量';
  const { used, total, percent } = item.traffic;
  if (used === null && total === null) return '未知';
  const parts = [`${formatBytes(used)} / ${total === null ? '不限' : formatBytes(total)}`];
  if (percent !== null) parts.push(formatPercent(percent));
  return parts.join(' · ');
}

export function expireText(item: SubscriptionCheckView): string {
  const { expire } = item;
  if (expire.noExpiry) return '永久有效';
  if (!expire.known) return '未知';
  if (expire.expired) return '已到期';
  if (expire.daysLeft === null) return '未知';
  return `${expire.daysLeft} 天后到期`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 卡片事实区用的本地到期日期（YYYY/MM/DD）；title 用 expireText 给相对天数。 */
export function expireDateText(item: SubscriptionCheckView): string {
  const { expire } = item;
  if (expire.noExpiry) return '永久有效';
  if (expire.value === null || expire.value <= 0) return '未知';
  const date = new Date(expire.value);
  if (Number.isNaN(date.getTime())) return '未知';
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

export function ttfbText(item: SubscriptionCheckView): string {
  const value = item.ttfb.median ?? item.ttfb.recent;
  if (value === null || value <= 0) return '—';
  return `${Math.round(value)} ms`;
}

/** 「全部」列表搜索：同时匹配可见名称、内部标识与 host（不区分大小写）；内部标识不展示。 */
export function subscriptionMatchesQuery(item: SubscriptionCheckView, query: string): boolean {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return true;
  return [item.displayName, item.name, item.host].some((value) =>
    value.toLowerCase().includes(keyword),
  );
}
