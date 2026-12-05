import { describe, expect, it } from 'vitest';
import type { Resource } from '@/pages/aggregates/aggregate-types';
import {
  aiModeHint,
  aiTargetViewOf,
  aiTargetsPayload,
  normalizeAiMode,
  validateAiTargets,
  type AiTargetForm,
} from './ai-aggregate-model';

function target(overrides: Partial<AiTargetForm> = {}): AiTargetForm {
  return {
    resourceId: 61,
    model: 'chat-a',
    type: 'chat',
    priority: '10',
    weight: '10',
    ...overrides,
  };
}

function resource(): Resource {
  return {
    id: 61,
    slug: 'ai-61',
    name: '模型甲',
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      endpoints: [],
      model: '',
      modelType: 'chat',
      auth: 'auto',
      hasKey: true,
      models: [{ model: 'chat-a', mappings: ['chat-a'], enabled: true, type: 'chat' }],
    },
    stats: {},
  } as unknown as Resource;
}

describe('AI 聚合模式派生', () => {
  it('模式 hint 与新语义一致，视图由模式派生', () => {
    expect(aiModeHint('primary_backup')).toBe('忽略客户端模型名。按顺序第一为主，失败依次切换。');
    expect(aiModeHint('regular')).toBe(
      '按客户端模型名匹配（精确、区分大小写）。优先级数字越大越先，同层按权重随机。',
    );
    expect(aiTargetViewOf('primary_backup')).toBe('ordered');
    expect(aiTargetViewOf('regular')).toBe('grouped');
    expect(normalizeAiMode('unknown')).toBe('primary_backup');
  });

  it('主备不校验隐藏的优先级/权重，常规严格校验', () => {
    const invalid = [target({ priority: '0', weight: '200' })];
    expect(validateAiTargets(invalid, null, 'primary_backup')).toEqual([]);
    expect(validateAiTargets(invalid, null, 'regular')).toEqual([
      '优先级需为 1–100 的整数',
      '权重需为 1–100 的整数',
    ]);
    expect(validateAiTargets([target()], [resource()], 'primary_backup')).toEqual([]);
    expect(
      validateAiTargets([target({ resourceId: 999 })], [resource()], 'primary_backup'),
    ).toEqual(['目标 #1：资源已删除或不是 AI 模型，保存前请移除或修复']);
  });

  it('空目标与重复目标两种模式都阻断', () => {
    expect(validateAiTargets([], null, 'primary_backup')).toEqual(['请至少添加一个目标']);
    expect(validateAiTargets([target(), target()], null, 'primary_backup')).toEqual([
      '同一目标不能重复添加',
    ]);
  });

  it('提交 payload 保留 priority/weight 数字转换', () => {
    expect(aiTargetsPayload([target({ priority: '35', weight: '70' })])).toEqual([
      { resourceId: 61, model: 'chat-a', type: 'chat', priority: 35, weight: 70 },
    ]);
  });
});
