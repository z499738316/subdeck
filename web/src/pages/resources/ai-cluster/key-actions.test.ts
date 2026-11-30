import { describe, expect, it } from 'vitest';
import type { AiModelFormValues } from '../ai-model/schema';
import type { UpstreamKeyItem, UpstreamKeyTestResult } from '../ai-model/types';
import {
  formatCooldownRemaining,
  hasTestableModelRow,
  isKeyCooling,
  isTestableModelType,
  keyMetaLabels,
  keyStatusView,
  keyTestResultLabel,
  keyTestRowState,
} from './key-actions';

const NOW = Date.parse('2026-01-01T00:00:00.000Z');

function key(partial: Partial<UpstreamKeyItem> = {}): UpstreamKeyItem {
  return {
    id: 1,
    name: '主账号',
    mask: 'sk-…a1b2',
    enabled: true,
    sort: 0,
    createdAt: '',
    lastUsedAt: '',
    cooldownUntil: '',
    cooling: false,
    failureCount: 0,
    lastErrorCode: '',
    ...partial,
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function testResult(partial: Partial<UpstreamKeyTestResult> = {}): UpstreamKeyTestResult {
  return { ok: true, latencyMs: 12, status: 200, errorKind: '', key: null, ...partial };
}

function values(
  models: Array<Record<string, unknown>>,
  modelType: AiModelFormValues['modelType'] = 'chat',
): AiModelFormValues {
  return {
    name: '',
    description: '',
    enabled: true,
    modelType,
    protocol: 'anthropic',
    baseUrl: 'https://api.example.com/v1',
    auth: 'auto',
    models,
  } as unknown as AiModelFormValues;
}

function row(type: string, enabled = true): Record<string, unknown> {
  return { model: 'up', mappings: ['up'], enabled, type, endpoints: [] };
}

describe('keyStatusView · 状态优先级与冷却剩余', () => {
  it('停用 > 冷却 > 启用；冷却中按截止时间显示剩余分钟', () => {
    const cooling = key({ cooling: true, cooldownUntil: iso(NOW + 270_000) });
    expect(keyStatusView(cooling, NOW)).toEqual({ tone: 'warn', label: '冷却 · 剩 5 分钟' });

    const disabledCooling = key({
      enabled: false,
      cooling: true,
      cooldownUntil: iso(NOW + 270_000),
    });
    expect(keyStatusView(disabledCooling, NOW)).toEqual({ tone: 'neutral', label: '停用' });

    expect(keyStatusView(key(), NOW)).toEqual({ tone: 'success', label: '启用' });
  });

  it('剩余 <60 秒按秒向上取整；到 0 立即回到启用', () => {
    expect(keyStatusView(key({ cooling: true, cooldownUntil: iso(NOW + 30_000) }), NOW)).toEqual({
      tone: 'warn',
      label: '冷却 · 剩 30 秒',
    });
    expect(keyStatusView(key({ cooling: true, cooldownUntil: iso(NOW + 400) }), NOW)).toEqual({
      tone: 'warn',
      label: '冷却 · 剩 1 秒',
    });
    const expired = key({ cooling: true, cooldownUntil: iso(NOW - 1) });
    expect(isKeyCooling(expired, NOW)).toBe(false);
    expect(keyStatusView(expired, NOW)).toEqual({ tone: 'success', label: '启用' });
    expect(keyStatusView({ ...expired, enabled: false }, NOW)).toEqual({
      tone: 'neutral',
      label: '停用',
    });
  });

  it('cooldownUntil 缺失但 cooling 时回退「冷却」，不伪造剩余时间', () => {
    const missing = key({ cooling: true, cooldownUntil: '' });
    expect(keyStatusView(missing, NOW)).toEqual({ tone: 'warn', label: '冷却' });
    expect(isKeyCooling(missing, NOW)).toBe(true);
  });

  it('冷却文案：≥60 秒按分钟、<60 秒按秒，均向上取整', () => {
    expect(formatCooldownRemaining(270_000)).toBe('冷却 · 剩 5 分钟');
    expect(formatCooldownRemaining(90_000)).toBe('冷却 · 剩 2 分钟');
    expect(formatCooldownRemaining(59_000)).toBe('冷却 · 剩 59 秒');
    expect(formatCooldownRemaining(1_000)).toBe('冷却 · 剩 1 秒');
    expect(formatCooldownRemaining(0)).toBe('冷却 · 剩 0 秒');
  });
});

describe('keyMetaLabels · 元信息', () => {
  it('未使用只在没有最近使用且失败次数为 0 时显示', () => {
    expect(keyMetaLabels(key())).toEqual(['未使用']);
    expect(keyMetaLabels(key({ lastUsedAt: iso(NOW - 60_000) }))[0]).toMatch(/^最近使用 /);
    expect(keyMetaLabels(key({ lastUsedAt: iso(NOW - 60_000), failureCount: 2 }))).toEqual([
      expect.stringMatching(/^最近使用 /),
      '失败 2 次',
    ]);
  });

  it('失败过但从未使用时不显示「未使用」，也不再有冷却小字', () => {
    const failed = key({
      failureCount: 2,
      cooling: true,
      cooldownUntil: iso(NOW + 60_000),
      lastErrorCode: '401',
    });
    const labels = keyMetaLabels(failed);
    expect(labels).toEqual(['失败 2 次']);
    expect(labels.join(' ')).not.toContain('冷却');
  });
});

describe('keyTestResultLabel · 结果文案', () => {
  it('通过显示耗时；失败只显示状态码或固定原因', () => {
    expect(keyTestResultLabel(testResult({ latencyMs: 123 }))).toBe('通过 · 123 ms');
    expect(keyTestResultLabel(testResult({ latencyMs: 123.6 }))).toBe('通过 · 124 ms');
    expect(keyTestResultLabel(testResult({ ok: false, status: 401 }))).toBe('失败 · 401');
    expect(keyTestResultLabel(testResult({ ok: false, status: 500 }))).toBe('失败 · 500');
    expect(keyTestResultLabel(testResult({ ok: false, status: 0, errorKind: 'timeout' }))).toBe(
      '失败 · 超时',
    );
    expect(keyTestResultLabel(testResult({ ok: false, status: 0, errorKind: 'network' }))).toBe(
      '失败 · 网络错误',
    );
    expect(
      keyTestResultLabel(testResult({ ok: false, status: 0, errorKind: 'invalid_response' })),
    ).toBe('失败 · 响应异常');
    expect(keyTestResultLabel(testResult({ ok: false, status: 0, errorKind: '' }))).toBe(
      '失败 · 响应异常',
    );
  });

  it('结果状态按 ok 分 passed/failed，文案不含密钥与地址', () => {
    const passed = keyTestRowState(testResult({ latencyMs: 9 }));
    expect(passed).toEqual({ phase: 'passed', text: '通过 · 9 ms' });
    const failed = keyTestRowState(testResult({ ok: false, status: 429 }));
    expect(failed).toEqual({ phase: 'failed', text: '失败 · 429' });
    expect(JSON.stringify([passed, failed])).not.toMatch(/sk-|https?:\/\//);
  });
});

describe('测试按钮显示矩阵', () => {
  it('七类可测，视频不可测', () => {
    for (const type of ['chat', 'embedding', 'rerank', 'tts', 'asr', 'image', 'moderation']) {
      expect(isTestableModelType(type)).toBe(true);
    }
    expect(isTestableModelType('video')).toBe(false);
  });

  it('有启用且可测的模型行才显示', () => {
    expect(hasTestableModelRow(values([row('chat')]))).toBe(true);
    expect(hasTestableModelRow(values([row('video')]))).toBe(false);
    expect(hasTestableModelRow(values([row('video'), row('embedding')]))).toBe(true);
    expect(hasTestableModelRow(values([row('chat', false), row('image')]))).toBe(true);
    expect(hasTestableModelRow(values([row('chat', false), row('video')]))).toBe(false);
    expect(hasTestableModelRow(values([]))).toBe(false);
  });

  it('行类型为空时回退资源类型判断', () => {
    expect(hasTestableModelRow(values([row('')], 'chat'))).toBe(true);
    expect(hasTestableModelRow(values([row('')], 'video'))).toBe(false);
  });
});
