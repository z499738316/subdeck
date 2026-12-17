import { describe, expect, it, vi } from 'vitest';
import type { McpAggregation } from '@/components/mcp/types';
import { endOfLocalDay } from '@/pages/aggregates/aggregate-expiry-model';
import {
  aggregationCheckToast,
  aggregationError,
  aggregationLink,
  aggregationStatus,
  asMember,
  buildAggregationPayload,
  filterAggregations,
  healthLamp,
  initAggregationForm,
  memberPrefix,
  publicEndpoint,
} from './aggregation-model';

function aggregation(partial: Partial<McpAggregation> = {}): McpAggregation {
  return {
    id: 1,
    name: '工具聚合',
    slug: 'tools',
    description: '团队工具',
    enabled: true,
    expiresAt: null,
    path: '/mcp/g/tools',
    directPath: '/mcp/g/tools',
    url: 'https://deck.example.com/mcp/g/tools',
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    serverCount: 1,
    enabledServerCount: 1,
    toolCount: 3,
    health: {
      status: 'on',
      lastCheckAt: '2026-11-10T10:00:00.000Z',
      lastError: '',
      toolCount: 3,
    },
    tokenCount: 1,
    activeTokenCount: 1,
    expiredTokenCount: 0,
    revokedTokenCount: 0,
    members: [],
    revision: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  };
}

describe('aggregation helpers', () => {
  it('filters by name, slug and description', () => {
    const items = [
      aggregation(),
      aggregation({ id: 2, name: '天气', slug: 'weather', description: 'forecast' }),
    ];
    expect(filterAggregations(items, 'tools')).toHaveLength(1);
    expect(filterAggregations(items, '天气')[0]?.id).toBe(2);
    expect(filterAggregations(items, 'forecast')[0]?.id).toBe(2);
    expect(filterAggregations(items, '')).toHaveLength(2);
  });

  it('keeps the public endpoint free of tokens and query strings', () => {
    const item = aggregation();
    expect(publicEndpoint(item)).toBe('https://deck.example.com/mcp/g/tools');
    expect(publicEndpoint(item)).not.toContain('token');
  });

  it('derives status and lamp from enabled and health', () => {
    expect(aggregationStatus(aggregation())).toEqual({ label: '可用', tone: 'ok' });
    expect(aggregationStatus(aggregation({ enabled: false })).tone).toBe('idle');
    expect(healthLamp('bad')).toBe('error');
    expect(healthLamp('unknown')).toBe('idle');
  });

  it('builds the member tool prefix from the slug', () => {
    expect(memberPrefix(asMember({ serverId: 1, slug: 'github' }))).toBe('github__');
  });
});

describe('aggregation warnings and public links', () => {
  it('keeps page-level warnings out of the card error line', () => {
    const withWarning = aggregation({
      warning: { code: 'public_url_unavailable', message: '无法生成绝对地址' },
      health: { status: 'bad', lastCheckAt: '', lastError: '', toolCount: 0 },
    });
    expect(aggregationError(withWarning)).toBe('');

    const withError = aggregation({
      warning: { code: 'public_url_unavailable', message: '无法生成绝对地址' },
      health: { status: 'bad', lastCheckAt: '', lastError: '  上游 501  ', toolCount: 0 },
    });
    expect(aggregationError(withError)).toBe('上游 501');
  });

  it('only copies an absolute public url when the backend says it is available', () => {
    expect(aggregationLink(aggregation())).toEqual({
      display: 'https://deck.example.com/mcp/g/tools',
      copyable: true,
      reason: '',
    });

    const relative = aggregation({
      url: '/mcp/g/tools',
      urlSource: 'relative',
      publicUrlAvailable: false,
      warning: { code: 'public_url_unavailable', message: '无法生成绝对地址' },
    });
    expect(aggregationLink(relative)).toEqual({
      display: '/mcp/g/tools',
      copyable: false,
      reason: '对外地址未配置',
    });

    expect(aggregationLink(aggregation({ url: '', path: '/mcp/g/tools' })).copyable).toBe(false);
    expect(aggregationLink(aggregation({ url: '', path: '' })).display).toBe('');
  });
});

describe('aggregation payload', () => {
  it('creates a payload with the auto-filled slug and a permanent expiry', () => {
    const form = { ...initAggregationForm(null), name: '工具聚合', slug: 'tools' };
    const result = buildAggregationPayload(form, null);
    expect(result.errors).toEqual({});
    expect(result.payload).toEqual({
      name: '工具聚合',
      description: '',
      enabled: true,
      expiresAt: null,
      slug: 'tools',
    });
    expect(result.slugChanged).toBe(false);
  });

  it('rejects invalid slugs and empty names', () => {
    const form = { ...initAggregationForm(null), name: '', slug: 'Bad Slug' };
    const result = buildAggregationPayload(form, null);
    expect(result.errors.name).toContain('名称');
    expect(result.errors.slug).toContain('slug');
  });

  it('marks a slug change only when a new slug is submitted', () => {
    const initial = aggregation();
    const changed = buildAggregationPayload(
      { ...initAggregationForm(initial), slug: 'tools-v2' },
      initial,
    );
    expect(changed.slugChanged).toBe(true);
    const cleared = buildAggregationPayload({ ...initAggregationForm(initial), slug: '' }, initial);
    expect(cleared.slugChanged).toBe(false);
    expect(cleared.payload.slug).toBeUndefined();
  });
});

describe('MCP 聚合有效期（AC-07）', () => {
  const DAY = 86_400_000;
  const NOW = Date.parse('2026-11-30T10:00:00.000Z');

  it('默认永久；已保存值回填为自定义日期，不改时原样提交', () => {
    expect(initAggregationForm(null).expiry).toEqual({ preset: 'never', date: '' });
    const saved = aggregation({ expiresAt: '2026-12-30T15:59:59.999Z' });
    const form = initAggregationForm(saved);
    expect(form.expiry.preset).toBe('custom');
    const result = buildAggregationPayload(form, saved);
    expect(result.errors).toEqual({});
    expect(result.payload.expiresAt).toBe('2026-12-30T15:59:59.999Z');
  });

  it('快捷天数按保存时刻 + N 天；自定义按当天结束', () => {
    const quick = {
      ...initAggregationForm(null),
      name: '工具聚合',
      expiry: { preset: '7' as const, date: '' },
    };
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const quickPayload = buildAggregationPayload(quick, null);
    vi.useRealTimers();
    expect(quickPayload.payload.expiresAt).toBe(new Date(NOW + 7 * DAY).toISOString());

    const custom = {
      ...initAggregationForm(null),
      name: '工具聚合',
      expiry: { preset: 'custom' as const, date: '2026-12-30' },
    };
    const customPayload = buildAggregationPayload(custom, null);
    expect(customPayload.payload.expiresAt).toBe(
      new Date(endOfLocalDay('2026-12-30')!).toISOString(),
    );
  });

  it('自定义日期为空时给出「请选择到期日期」错误', () => {
    const form = {
      ...initAggregationForm(null),
      name: '工具聚合',
      expiry: { preset: 'custom' as const, date: '' },
    };
    const result = buildAggregationPayload(form, null);
    expect(result.errors.expiry).toBe('请选择到期日期');
  });
});

describe('aggregation check summary', () => {
  it('reports failures and warnings by member result', () => {
    const failed = aggregationCheckToast({
      results: [{ result: { status: 'on' } }, { result: { status: 'bad' } }],
    });
    expect(failed.kind).toBe('error');
    const warned = aggregationCheckToast({ results: [{ result: { status: 'warn' } }] });
    expect(warned.kind).toBe('warn');
    const passed = aggregationCheckToast({ results: [{ result: { status: 'on', toolCount: 2 } }] });
    expect(passed.kind).toBe('success');
  });

  it('warns when there is nothing to check', () => {
    expect(aggregationCheckToast({}).kind).toBe('warn');
  });
});
