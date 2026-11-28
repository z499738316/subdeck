import { describe, expect, it } from 'vitest';
import {
  findDuplicateMappings,
  mappingCountOf,
  mappingSummary,
  mappingsOf,
  nextAvailableMappingName,
  validateMappingName,
} from './ai-model-mappings';

describe('mappingsOf', () => {
  it('trim、去空、数组内去重且保留顺序', () => {
    expect(mappingsOf([' alias-a ', 'alias-a', '', 'alias-b', 3, null])).toEqual([
      'alias-a',
      'alias-b',
    ]);
    expect(mappingsOf(undefined)).toEqual([]);
    expect(mappingsOf('alias-a')).toEqual([]);
  });
});

describe('mappingCountOf / mappingSummary', () => {
  it('统计全部模型的对外名总数', () => {
    expect(mappingCountOf([{ mappings: ['a', 'b'] }, { mappings: ['c'] }, { mappings: [] }])).toBe(
      3,
    );
    expect(mappingCountOf([])).toBe(0);
  });

  it('摘要最多 max 个，其余 +N；空数组为空串', () => {
    expect(mappingSummary(['a', 'b', 'c'])).toBe('a、b +1');
    expect(mappingSummary(['a'])).toBe('a');
    expect(mappingSummary([])).toBe('');
    expect(mappingSummary(['a', 'b', 'c'], 3)).toBe('a、b、c');
  });
});

describe('nextAvailableMappingName', () => {
  it('默认同名；冲突时递增 -2/-3', () => {
    expect(nextAvailableMappingName('glm-5', [])).toBe('glm-5');
    expect(nextAvailableMappingName('glm-5', ['glm-5'])).toBe('glm-5-2');
    expect(nextAvailableMappingName('glm-5', ['glm-5', 'glm-5-2'])).toBe('glm-5-3');
    expect(nextAvailableMappingName('glm-5', ['GLM-5'])).toBe('glm-5');
    expect(nextAvailableMappingName('', ['a'])).toBe('');
  });
});

describe('validateMappingName', () => {
  it('空/超长/控制字符给出文案，合法返回 null', () => {
    expect(validateMappingName('')).toBe('原始模型不能为空');
    expect(validateMappingName('   ')).toBe('原始模型不能为空');
    expect(validateMappingName('a'.repeat(201))).toBe('原始模型不能超过 200 字');
    expect(validateMappingName('a\nb')).toBe('原始模型不能包含换行或控制字符');
    expect(validateMappingName('glm-5')).toBeNull();
    expect(validateMappingName('a'.repeat(200))).toBeNull();
  });
});

describe('findDuplicateMappings', () => {
  it('资源内跨模型/数组内重复都报告，带首次位置且区分大小写', () => {
    const duplicates = findDuplicateMappings([
      { model: 'up-a', mappings: ['alias-a', 'alias-a'] },
      { model: 'up-b', mappings: ['alias-b'] },
      { model: 'up-c', mappings: ['alias-a', 'Alias-a'] },
    ]);
    expect(duplicates).toEqual([
      { index: 0, j: 1, name: 'alias-a', firstIndex: 0, firstJ: 0 },
      { index: 2, j: 0, name: 'alias-a', firstIndex: 0, firstJ: 0 },
    ]);
  });

  it('空名与未重复时返回空', () => {
    expect(
      findDuplicateMappings([
        { model: 'up-a', mappings: ['alias-a'] },
        { model: 'up-b', mappings: ['alias-b'] },
      ]),
    ).toEqual([]);
    expect(findDuplicateMappings([])).toEqual([]);
  });
});
