import { describe, expect, it } from 'vitest';
import { ttsNeedsProviderReconfig } from './tts-reconfig';

describe('ttsNeedsProviderReconfig · 基础判定', () => {
  it('非 TTS 或缺失输入不判定需重配', () => {
    expect(ttsNeedsProviderReconfig(null)).toEqual({
      needsReconfig: false,
      state: 'ok',
      rawProvider: '',
      hasTts: false,
    });
    const chat = {
      modelType: 'chat',
      models: [{ model: 'gpt', type: 'chat' }],
      typeConfig: { provider: 'openai' },
    };
    expect(ttsNeedsProviderReconfig(chat)).toMatchObject({
      needsReconfig: false,
      hasTts: false,
    });
  });
});

describe('ttsNeedsProviderReconfig · 资源与表单', () => {
  it('资源 ai 视图：TTS 行/类型缺或非法 provider 判定需重配', () => {
    const missing = {
      modelType: 'tts',
      models: [],
      typeConfig: {},
    };
    expect(ttsNeedsProviderReconfig(missing)).toEqual({
      needsReconfig: true,
      state: 'missing',
      rawProvider: '',
      hasTts: true,
    });
    const invalid = {
      modelType: 'chat',
      models: [{ model: 'tts-1', type: 'tts' }],
      typeConfig: { provider: 'unknown-provider' },
    };
    expect(ttsNeedsProviderReconfig(invalid)).toEqual({
      needsReconfig: true,
      state: 'invalid',
      rawProvider: 'unknown-provider',
      hasTts: true,
    });
  });

  it('合法 provider（含残留 sse 协议）不并入需重新配置 provider', () => {
    const valid = {
      modelType: 'tts',
      models: [],
      typeConfig: { provider: 'volcengine-v3', protocol: 'sse' },
    };
    expect(ttsNeedsProviderReconfig(valid)).toEqual({
      needsReconfig: false,
      state: 'ok',
      rawProvider: 'volcengine-v3',
      hasTts: true,
    });
  });
});

describe('ttsNeedsProviderReconfig · 表单值', () => {
  it('表单值 {tts} 与资源 ai 视图同口径', () => {
    const missing = {
      modelType: 'tts',
      models: [{ model: 'tts-1', type: 'tts', enabled: true }],
      tts: { provider: '' },
    };
    expect(ttsNeedsProviderReconfig(missing)).toMatchObject({
      needsReconfig: true,
      state: 'missing',
      hasTts: true,
    });
    const valid = {
      modelType: 'tts',
      models: [{ model: 'tts-1', type: 'tts', enabled: true }],
      tts: { provider: 'minimax' },
    };
    expect(ttsNeedsProviderReconfig(valid)).toMatchObject({
      needsReconfig: false,
      state: 'ok',
      rawProvider: 'minimax',
    });
  });
});
