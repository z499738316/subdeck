import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  MODEL_TYPES,
  SCENES,
  TTS_PROVIDERS,
  billingUnitsFor,
  buildTimePresets,
  defaultBillingUnit,
  defaultEndpointsFor,
  defaultUnitSize,
  deriveProtocol,
  endpointSemantic,
  formatPrice,
  modelTypeAllowsMultiple,
  normalizeModelType,
} from './constants';

describe('AI 模型目录常量', () => {
  it('固定 8 种模型类型、13 项能力、7 个场景、5 个 TTS 供应商', () => {
    expect(MODEL_TYPES).toHaveLength(8);
    expect(CAPABILITIES).toHaveLength(13);
    expect(SCENES).toHaveLength(7);
    expect(TTS_PROVIDERS).toHaveLength(5);
  });

  it('未知类型回退 chat，只有对话类型允许多端点', () => {
    expect(normalizeModelType('bogus')).toBe('chat');
    expect(normalizeModelType(' embedding ')).toBe('embedding');
    expect(modelTypeAllowsMultiple('chat')).toBe(true);
    expect(modelTypeAllowsMultiple('embedding')).toBe(false);
  });

  it('按协议生成对话默认端点，非对话锁定单一端点', () => {
    expect(defaultEndpointsFor('chat', 'openai')).toEqual([
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ]);
    expect(defaultEndpointsFor('chat', 'anthropic')).toEqual([
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ]);
    expect(defaultEndpointsFor('embedding')).toEqual([
      { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
    ]);
  });

  it('端点语义优先按内置类型，其次按路径推断', () => {
    expect(endpointSemantic({ type: 'anthropic', path: '', method: 'POST' })).toBe('anthropic');
    expect(
      endpointSemantic({ type: 'custom-provider', path: '/v1/chat/completions', method: 'POST' }),
    ).toBe('openai');
    expect(endpointSemantic({ type: 'volc-tts', path: '/custom', method: 'POST' })).toBeNull();
    expect(deriveProtocol([{ type: 'anthropic', path: '', method: 'POST' }])).toBe('anthropic');
    expect(deriveProtocol([{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }])).toBe(
      'openai',
    );
  });
});

describe('AI 模型定价与时间预设', () => {
  it('计费单位按模型类型限定', () => {
    expect(defaultBillingUnit('tts')).toBe('characters');
    expect(billingUnitsFor('chat')).toEqual(['tokens']);
    expect(billingUnitsFor('tts')).toEqual(['characters', 'requests']);
    expect(defaultUnitSize('characters')).toBe(10_000);
    expect(defaultUnitSize('unknown')).toBe(1);
  });

  it('时间预设固定为 6 个北京时间样例', () => {
    const presets = buildTimePresets(new Date('2026-11-11T00:00:00Z'));
    expect(presets).toHaveLength(6);
    expect(presets[0]).toEqual({ label: '现在', value: '2026-11-11T08:00' });
    expect(presets[1]).toEqual({ label: '工作日 09:00', value: '2026-11-11T09:00' });
    expect(presets[3]).toEqual({ label: '周末 12:00', value: '2026-11-14T12:00' });
    expect(presets[4]).toEqual({ label: '国庆 10:00', value: '2026-10-01T10:00' });
    expect(presets[5]).toEqual({ label: '月末 23:59', value: '2026-11-30T23:59' });
  });

  it('价格展示按数量级保留小数', () => {
    expect(formatPrice(0)).toBe('¥0');
    expect(formatPrice(0.004)).toBe('¥0.0040');
    expect(formatPrice(1.239)).toBe('¥1.24');
    expect(formatPrice(Number.NaN)).toBe('—');
  });
});
