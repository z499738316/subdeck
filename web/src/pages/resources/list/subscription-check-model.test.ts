import { describe, expect, it } from 'vitest';
import type { SubscriptionOverviewResponse } from '@/lib/contracts/generated';
import {
  expireDateText,
  expireText,
  lampStatusOf,
  normalizeSubscriptionChecks,
  subscriptionMatchesQuery,
  trafficText,
  ttfbText,
  type SubscriptionCheckView,
} from './subscription-check-model';

/** 本地 2027-03-15 中午，避免时区把日期推到前后一天。 */
const EXPIRE_MS = new Date(2027, 2, 15, 12, 0, 0).getTime();

function rawItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'main',
    displayName: '主订阅',
    source: 'remote',
    mergeSources: '',
    host: 'example.com',
    enabled: true,
    status: 'ok',
    statusLabel: '正常',
    checkState: 'checked',
    traffic: { noFlow: false, present: true, used: 1024, total: 2048, percent: 50, stale: false },
    expire: {
      known: true,
      expired: false,
      daysLeft: 12,
      noExpiry: false,
      stale: false,
      value: EXPIRE_MS,
    },
    attention: { any: true, flowHit: true, expireHit: false, reasons: ['流量已用 50.0%'] },
    ttfb: { recent: 210, median: 180, sampleCount: 10 },
    lastSuccessAt: '2026-11-10T10:00:00.000Z',
    latest: {
      status: 'ok',
      statusLabel: '正常',
      httpStatus: 200,
      ttfbMs: 180,
      errorLabel: '',
      checkedAt: '2026-11-10T10:00:00.000Z',
    },
    ...overrides,
  };
}

function rawChecks(overrides: Record<string, unknown> = {}): SubscriptionOverviewResponse {
  return {
    data: [rawItem()],
    pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
    meta: {
      engineReady: true,
      summary: {
        total: 1,
        enabled: 1,
        ok: 1,
        failed: 0,
        unknown: 0,
        local: 0,
        attention: 1,
        flowWarn: 1,
        expireWarn: 0,
        never: 0,
        configChanged: 0,
        running: 0,
      },
      lastCheckedAt: '2026-11-10T10:00:00.000Z',
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
      auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
      activeRun: null,
      generatedAt: '2026-11-10T10:01:00.000Z',
    },
    ...overrides,
  } as SubscriptionOverviewResponse;
}

function view(overrides: Record<string, unknown> = {}): SubscriptionCheckView {
  return normalizeSubscriptionChecks(rawChecks({ data: [rawItem(overrides)] })).items[0];
}

describe('normalizeSubscriptionChecks', () => {
  it('parses overview and item fields', () => {
    const checks = normalizeSubscriptionChecks(rawChecks());
    expect(checks.engineReady).toBe(true);
    expect(checks.summary.total).toBe(1);
    expect(checks.summary.enabled).toBe(1);
    expect(checks.summary.flowWarn).toBe(1);
    expect(checks.activeRun).toBe(false);
    expect(checks.pagination).toEqual({ page: 1, pageSize: 50, total: 1, totalPages: 1 });
    const item = checks.items[0];
    expect(item.displayName).toBe('主订阅');
    expect(item.mergeSources).toBe('');
    expect(item.traffic).toEqual({
      noFlow: false,
      present: true,
      used: 1024,
      total: 2048,
      percent: 50,
      stale: false,
    });
    expect(item.expire.daysLeft).toBe(12);
    expect(item.expire.value).toBe(EXPIRE_MS);
    expect(item.attention.reasons).toEqual(['流量已用 50.0%']);
    expect(item.latest?.httpStatus).toBe(200);
  });

  it('解析合并优先级并忽略非法值', () => {
    expect(view({ mergeSources: 'localFirst' }).mergeSources).toBe('localFirst');
    expect(view({ mergeSources: 'remoteFirst' }).mergeSources).toBe('remoteFirst');
    expect(view({ mergeSources: 'both' }).mergeSources).toBe('');
    expect(view({ mergeSources: undefined }).mergeSources).toBe('');
  });
});

describe('normalizeSubscriptionChecks·空列表', () => {
  it('keeps empty lists and zero summary', () => {
    const checks = normalizeSubscriptionChecks(
      rawChecks({
        data: [],
        pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
        meta: {
          engineReady: false,
          summary: {},
          lastCheckedAt: '',
          settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
          auto: {
            enabled: false,
            intervalHours: 24,
            lastRunAt: '',
            nextRunAt: '',
            dueInSeconds: null,
          },
          activeRun: null,
          generatedAt: '',
        },
      }),
    );
    expect(checks.engineReady).toBe(false);
    expect(checks.items).toEqual([]);
    expect(checks.summary.total).toBe(0);
    expect(checks.summary.enabled).toBeNull();
    expect(checks.pagination).toEqual({ page: 1, pageSize: 50, total: 0, totalPages: 1 });
    expect(checks.lastCheckedAt).toBe('');
  });
});

describe('lampStatusOf', () => {
  it('maps check states to lamp tones', () => {
    expect(lampStatusOf(view({ status: 'ok' }))).toBe('ok');
    expect(lampStatusOf(view({ status: 'failed' }))).toBe('error');
    expect(lampStatusOf(view({ status: 'unknown' }))).toBe('idle');
    expect(lampStatusOf(view({ checkState: 'running' }))).toBe('busy');
    expect(lampStatusOf(view({ status: 'unknown', checkState: 'config_changed' }))).toBe('warn');
  });
});

describe('display helpers', () => {
  it('formats traffic', () => {
    expect(trafficText(view())).toBe('1.0 KB / 2.0 KB · 50.0%');
    expect(trafficText(view({ traffic: { noFlow: true } }))).toBe('不计流量');
    expect(trafficText(view({ traffic: {} }))).toBe('未知');
    expect(trafficText(view({ traffic: { used: 0, total: null, percent: 0 } }))).toBe(
      '0 B / 不限 · 0.0%',
    );
  });

  it('formats expiry', () => {
    expect(expireText(view())).toBe('12 天后到期');
    expect(expireText(view({ expire: { noExpiry: true } }))).toBe('永久有效');
    expect(expireText(view({ expire: { known: true, expired: true, daysLeft: 0 } }))).toBe(
      '已到期',
    );
    expect(expireText(view({ expire: {} }))).toBe('未知');
  });

  it('formats expiry date for the facts row', () => {
    expect(expireDateText(view())).toBe('2027/03/15');
    expect(expireDateText(view({ expire: { value: EXPIRE_MS, expired: true } }))).toBe(
      '2027/03/15',
    );
    expect(expireDateText(view({ expire: { noExpiry: true, value: 0 } }))).toBe('永久有效');
    expect(expireDateText(view({ expire: { known: false } }))).toBe('未知');
    expect(expireDateText(view({ expire: { value: null } }))).toBe('未知');
  });

  it('formats latency with median, recent fallback and none', () => {
    expect(ttfbText(view())).toBe('180 ms');
    expect(ttfbText(view({ ttfb: { median: null, recent: 95.4, sampleCount: 2 } }))).toBe('95 ms');
    expect(ttfbText(view({ ttfb: {} }))).toBe('—');
  });
});

describe('subscriptionMatchesQuery', () => {
  it('matches display name, internal name and host case-insensitively', () => {
    const item = view();
    expect(subscriptionMatchesQuery(item, '')).toBe(true);
    expect(subscriptionMatchesQuery(item, '主订阅')).toBe(true);
    expect(subscriptionMatchesQuery(item, 'MAIN')).toBe(true);
    expect(subscriptionMatchesQuery(item, 'example.com')).toBe(true);
    expect(subscriptionMatchesQuery(item, 'no-such')).toBe(false);
  });
});
