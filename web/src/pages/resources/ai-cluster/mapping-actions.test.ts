import { describe, expect, it } from 'vitest';
import type { AiModelRowValues } from '../ai-model/schema';
import { mappingIssues } from './mapping-actions';
import {
  addMappingRow,
  flatMappingIssues,
  flatMappingRows,
  mappingIssueAt,
  moveMappingRow,
  removeMappingRow,
  setMappingOriginal,
  suggestedOriginal,
} from './mapping-table';

function row(
  model: string,
  mappings: string[],
  partial: Partial<AiModelRowValues> = {},
): AiModelRowValues {
  return {
    model,
    mappings,
    enabled: true,
    type: 'chat',
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    ...partial,
  } as AiModelRowValues;
}

describe('flatMappingRows', () => {
  it('按模型顺序展开 (模型行, mappings[j])，替换索引=模型行索引', () => {
    const models = [
      row('glm-5', ['glm-5', 'glm-5-latest']),
      row('bge-m3', ['bge-m3'], { type: 'embedding', enabled: false }),
    ];
    expect(flatMappingRows(models)).toEqual([
      {
        key: '0:0',
        modelIndex: 0,
        mappingIndex: 0,
        original: 'glm-5',
        replacementIndex: 0,
        replacementModel: 'glm-5',
        replacementType: 'chat',
        replacementEnabled: true,
      },
      {
        key: '0:1',
        modelIndex: 0,
        mappingIndex: 1,
        original: 'glm-5-latest',
        replacementIndex: 0,
        replacementModel: 'glm-5',
        replacementType: 'chat',
        replacementEnabled: true,
      },
      {
        key: '1:0',
        modelIndex: 1,
        mappingIndex: 0,
        original: 'bge-m3',
        replacementIndex: 1,
        replacementModel: 'bge-m3',
        replacementType: 'embedding',
        replacementEnabled: false,
      },
    ]);
  });

  it('空模型/空 mappings 返回空表', () => {
    expect(flatMappingRows([])).toEqual([]);
    expect(flatMappingRows([row('a', [])])).toEqual([]);
  });
});

describe('setMappingOriginal', () => {
  it('只改目标行且不改原数组', () => {
    const models = [row('up-a', ['a', 'b']), row('up-b', ['c'])];
    const next = setMappingOriginal(models, 0, 1, 'b2');
    expect(next[0].mappings).toEqual(['a', 'b2']);
    expect(next[1].mappings).toEqual(['c']);
    expect(models[0].mappings).toEqual(['a', 'b']);
    expect(next[0]).not.toBe(models[0]);
  });

  it('无效索引原样返回', () => {
    const models = [row('up', ['a'])];
    expect(setMappingOriginal(models, 2, 0, 'x')).toBe(models);
    expect(setMappingOriginal(models, 0, 5, 'x')).toBe(models);
  });
});

describe('removeMappingRow', () => {
  it('非最后 1 个可删除；最后 1 个原样返回', () => {
    const models = [row('up', ['a', 'b'])];
    expect(removeMappingRow(models, 0, 0)[0].mappings).toEqual(['b']);
    const single = [row('up', ['only'])];
    expect(removeMappingRow(single, 0, 0)).toBe(single);
  });
});

describe('addMappingRow', () => {
  it('默认与替换模型同名；已占用时 -2/-3', () => {
    expect(addMappingRow([row('glm-5', [])], 0)[0].mappings).toEqual(['glm-5']);
    expect(addMappingRow([row('glm-5', ['glm-5'])], 0)[0].mappings).toEqual(['glm-5', 'glm-5-2']);
    expect(addMappingRow([row('glm-5', ['glm-5', 'glm-5-2'])], 0)[0].mappings).toEqual([
      'glm-5',
      'glm-5-2',
      'glm-5-3',
    ]);
  });

  it('显式原始名可用则直接使用，重复时取建议名', () => {
    expect(addMappingRow([row('glm-5', [])], 0, ' alias ')[0].mappings).toEqual(['alias']);
    expect(addMappingRow([row('glm-5', ['alias'])], 0, 'alias')[0].mappings).toEqual([
      'alias',
      'alias-2',
    ]);
  });

  it('替换模型不存在时原样返回', () => {
    const models = [row('up', [])];
    expect(addMappingRow(models, 3)).toBe(models);
  });
});

describe('moveMappingRow', () => {
  it('移动到另一模型行：源行移除、目标行追加', () => {
    const models = [row('up-a', ['a', 'b']), row('up-b', ['c'])];
    const next = moveMappingRow(models, 0, 1, 1)!;
    expect(next[0].mappings).toEqual(['a']);
    expect(next[1].mappings).toEqual(['c', 'b']);
    expect(models[0].mappings).toEqual(['a', 'b']);
  });

  it('源行最后 1 个不可移走', () => {
    const models = [row('up-a', ['only']), row('up-b', [])];
    expect(moveMappingRow(models, 0, 0, 1)).toBeNull();
  });

  it('目标已有同名原始模型（trim、区分大小写）时拒绝', () => {
    const models = [row('up-a', ['a', 'dup']), row('up-b', [' dup '])];
    expect(moveMappingRow(models, 0, 1, 1)).toBeNull();
    expect(moveMappingRow([row('a', ['x', 'Y']), row('b', ['y'])], 0, 1, 1)).not.toBeNull();
  });

  it('同一模型行返回原数组；目标不存在返回 null', () => {
    const models = [row('up-a', ['a', 'b'])];
    expect(moveMappingRow(models, 0, 0, 0)).toBe(models);
    expect(moveMappingRow(models, 0, 0, 9)).toBeNull();
  });
});

describe('suggestedOriginal', () => {
  it('基于替换模型名找资源内未占用名', () => {
    const models = [row('up-a', ['dup']), row('up-b', ['dup'])];
    expect(suggestedOriginal(models, 1, 0)).toBe('up-b');
    expect(suggestedOriginal([row('up', ['up']), row('x', ['up'])], 0, 0)).toBe('up-2');
  });
});

describe('flatMappingIssues', () => {
  it('空/超长/控制字符', () => {
    const issues = flatMappingIssues([row('up', ['', 'x'.repeat(201), 'bad\nname'])]);
    expect(issues.map((issue) => issue.message)).toEqual([
      '原始模型不能为空',
      '原始模型不能超过 200 字',
      '原始模型不能包含换行或控制字符',
    ]);
  });

  it('资源内重复只标记后出现行，并给出建议名', () => {
    const issues = flatMappingIssues([row('up-a', ['dup']), row('up-b', ['dup'])]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      modelIndex: 1,
      mappingIndex: 0,
      message: '与模型 1 的原始模型重复',
      suggestion: 'up-b',
    });
  });

  it('trim 后比较，区分大小写；同模型数组内重复同样报告', () => {
    expect(flatMappingIssues([row('up', ['a']), row('up2', [' A '])])).toEqual([]);
    const sameRow = flatMappingIssues([row('up', ['a', ' a '])]);
    expect(sameRow).toEqual([
      { modelIndex: 0, mappingIndex: 1, message: '与模型 1 的原始模型重复', suggestion: 'up' },
    ]);
  });

  it('mappingIssueAt 按模型/映射索引定位', () => {
    const issues = flatMappingIssues([row('up', ['', 'ok'])]);
    expect(mappingIssueAt(issues, 0, 0)?.message).toBe('原始模型不能为空');
    expect(mappingIssueAt(issues, 0, 1)).toBeUndefined();
  });
});

describe('mappingIssues（页面/抽屉薄封装）', () => {
  it('把扁平坐标换回 {index, j}', () => {
    const issues = mappingIssues([row('up', [''])]);
    expect(issues).toEqual([
      { index: 0, j: 0, message: '原始模型不能为空', suggestion: undefined },
    ]);
  });
});
