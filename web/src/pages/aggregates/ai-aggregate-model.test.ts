import { describe, expect, it } from 'vitest';
import type { Resource } from '@/pages/aggregates/aggregate-types';
import {
  aiAggregateSummary,
  aiModeHint,
  aiTargetViewOf,
  aiTargetsPayload,
  createAiTargets,
  normalizeAiMode,
  resolveAiTarget,
  resolveAiTargets,
  targetKeyOf,
  validateAiTargets,
  type AiTargetForm,
} from './ai-aggregate-model';

function target(overrides: Partial<AiTargetForm> = {}): AiTargetForm {
  return {
    resourceId: 61,
    model: 'chat-a',
    type: 'chat',
    mapping: 'chat-a',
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
      models: [
        { model: 'chat-a', mappings: ['chat-a', 'family-chat'], enabled: true, type: 'chat' },
      ],
    },
    stats: {},
  } as unknown as Resource;
}

describe('AI 聚合模式派生：hint 与校验', () => {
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

  it('空目标与重复目标两种模式都阻断，重复按四元组判定', () => {
    expect(validateAiTargets([], null, 'primary_backup')).toEqual(['请至少添加一个目标']);
    expect(validateAiTargets([target(), target()], null, 'primary_backup')).toEqual([
      '同一目标不能重复添加',
    ]);
    // 同资源同模型行、不同对外名：不是重复目标。
    expect(validateAiTargets([target(), target({ mapping: 'family-chat' })], null)).toEqual([]);
  });
});

describe('AI 聚合模式派生：目标键与归一', () => {
  it('目标键为四元组：追加对外名后同资源同模型行不再同键', () => {
    expect(targetKeyOf(target())).toBe('61-chat-a-chat-chat-a');
    expect(targetKeyOf(target({ mapping: 'family-chat' }))).toBe('61-chat-a-chat-family-chat');
  });

  it('缺 mapping 的目标归一不丢弃，保留空串待解析判失效', () => {
    const form = createAiTargets({
      targets: [{ resourceId: 61, model: 'chat-a', type: 'chat', priority: 30, weight: 40 }],
    });
    expect(form).toEqual([
      { resourceId: 61, model: 'chat-a', type: 'chat', mapping: '', priority: '30', weight: '40' },
    ]);
  });

  it('缺少对外名与对外名失配两种失效都阻断并给原因，判定顺序在行定位之后', () => {
    expect(validateAiTargets([target({ mapping: '' })], [resource()])).toEqual([
      '目标 #1：缺少对外名，保存前请移除或修复',
    ]);
    expect(validateAiTargets([target({ mapping: 'gone-name' })], [resource()])).toEqual([
      '目标 #1：对外名不存在于该模型行，保存前请移除或修复',
    ]);
    // 行不存在时仍先判「模型行」。
    expect(validateAiTargets([target({ model: 'no-row', mapping: '' })], [resource()])).toEqual([
      '目标 #1：模型行已删除，或 model / 类型已变化，保存前请移除或修复',
    ]);
  });
});

describe('AI 聚合模式派生：解析、payload 与汇总', () => {
  it('解析：命中行 mappings 才可用；资源侧恢复对外名后目标自动可用', () => {
    const bad = resolveAiTarget(target({ mapping: 'family-chat' }), resource());
    expect(bad.issue).toBeNull();
    expect(bad.available).toBe(true);
    const renamedResource = resource();
    renamedResource.ai = {
      ...renamedResource.ai,
      models: [{ model: 'chat-a', mappings: ['renamed'], enabled: true, type: 'chat' }],
    };
    const renamed = resolveAiTarget(target({ mapping: 'chat-a' }), renamedResource);
    expect(renamed.issue).toBe('mappingInvalid');
    expect(resolveAiTargets([target({ mapping: '' })], [resource()])[0].issue).toBe(
      'mappingMissing',
    );
  });

  it('提交 payload 保留 priority/weight 数字转换并带 mapping', () => {
    expect(aiTargetsPayload([target({ priority: '35', weight: '70' })])).toEqual([
      {
        resourceId: 61,
        model: 'chat-a',
        type: 'chat',
        mapping: 'chat-a',
        priority: 35,
        weight: 70,
      },
    ]);
    expect(aiTargetsPayload([target({ mapping: '  chat-a  ' })])[0].mapping).toBe('chat-a');
  });

  it('汇总：对外名数取有效目标对外名去重，失效目标不计入', () => {
    const resolutions = resolveAiTargets(
      [
        target(),
        target({ mapping: 'family-chat' }),
        target({ mapping: 'family-chat' }),
        target({ mapping: 'gone' }),
        target({ mapping: '' }),
        target({ resourceId: 999 }),
      ],
      [resource()],
    );
    const summary = aiAggregateSummary(resolutions);
    expect(summary.targets).toBe(6);
    expect(summary.names).toBe(2);
    expect(summary.invalid).toBe(3);
    expect(summary.healthy).toBe(3);
  });
});
