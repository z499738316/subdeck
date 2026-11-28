/*
 * 模型映射扁平表（P1a 1a，01 §3.2）：行 = 一个 (模型行, mappings[j]) 对。
 * 纯函数，不依赖 React；增删改/移动/建议名/资源内唯一。
 */
import { nextAvailableMappingName, validateMappingName } from '@/lib/ai-model-mappings';
import type { AiModelRowValues } from '../ai-model/schema';

export interface FlatMappingRow {
  /** 稳定 key（modelIndex:mappingIndex），仅用于 React key。 */
  key: string;
  modelIndex: number;
  mappingIndex: number;
  original: string;
  replacementIndex: number;
  replacementModel: string;
  replacementType: string;
  replacementEnabled: boolean;
}

export function flatMappingRows(models: AiModelRowValues[]): FlatMappingRow[] {
  const rows: FlatMappingRow[] = [];
  (models ?? []).forEach((row, modelIndex) => {
    (row.mappings ?? []).forEach((original, mappingIndex) => {
      rows.push({
        key: `${modelIndex}:${mappingIndex}`,
        modelIndex,
        mappingIndex,
        original,
        replacementIndex: modelIndex,
        replacementModel: String(row.model ?? ''),
        replacementType: String(row.type ?? ''),
        replacementEnabled: row.enabled !== false,
      });
    });
  });
  return rows;
}

function clone(models: AiModelRowValues[]): AiModelRowValues[] {
  return models.map((row) => ({ ...row, mappings: [...(row.mappings ?? [])] }));
}

function usedNames(
  models: AiModelRowValues[],
  skip?: { modelIndex: number; mappingIndex: number },
): Set<string> {
  const used = new Set<string>();
  (models ?? []).forEach((row, modelIndex) => {
    (row.mappings ?? []).forEach((raw, mappingIndex) => {
      if (skip && skip.modelIndex === modelIndex && skip.mappingIndex === mappingIndex) return;
      const name = String(raw ?? '').trim();
      if (name) used.add(name);
    });
  });
  return used;
}

export function setMappingOriginal(
  models: AiModelRowValues[],
  modelIndex: number,
  mappingIndex: number,
  value: string,
): AiModelRowValues[] {
  const next = clone(models);
  const row = next[modelIndex];
  if (!row || mappingIndex < 0 || mappingIndex >= row.mappings.length) return models;
  row.mappings[mappingIndex] = value;
  return next;
}

export function removeMappingRow(
  models: AiModelRowValues[],
  modelIndex: number,
  mappingIndex: number,
): AiModelRowValues[] {
  const next = clone(models);
  const row = next[modelIndex];
  if (!row || row.mappings.length <= 1) return models;
  row.mappings.splice(mappingIndex, 1);
  return next;
}

/** 新增映射：替换模型必须是已存在模型行；原始名默认=替换名（占用时 -2/-3…）。 */
export function addMappingRow(
  models: AiModelRowValues[],
  modelIndex: number,
  original?: string,
): AiModelRowValues[] {
  const next = clone(models);
  const row = next[modelIndex];
  if (!row) return models;
  const preferred = String(original ?? '').trim() || String(row.model ?? '').trim() || 'model';
  const name = nextAvailableMappingName(preferred, usedNames(next));
  row.mappings.push(name);
  return next;
}

export function suggestedOriginal(
  models: AiModelRowValues[],
  modelIndex: number,
  mappingIndex: number,
): string {
  const row = models[modelIndex];
  const current = String(row?.mappings?.[mappingIndex] ?? '').trim();
  const base = String(row?.model ?? '').trim() || current || 'model';
  return nextAvailableMappingName(base, usedNames(models, { modelIndex, mappingIndex }));
}

/**
 * 把一条映射移动到另一个模型行：目标行已有同名原始（trim、区分大小写）时拒绝；
 * 源行只剩这条映射时禁止移走。返回 null 表示不允许。
 */
export function moveMappingRow(
  models: AiModelRowValues[],
  modelIndex: number,
  mappingIndex: number,
  targetModelIndex: number,
): AiModelRowValues[] | null {
  if (modelIndex === targetModelIndex) return models;
  const source = models[modelIndex];
  const target = models[targetModelIndex];
  if (!source || !target) return null;
  if ((source.mappings ?? []).length <= 1) return null;
  const original = String(source.mappings[mappingIndex] ?? '').trim();
  if (!original) return null;
  if ((target.mappings ?? []).some((name) => String(name ?? '').trim() === original)) return null;
  const next = clone(models);
  next[modelIndex].mappings.splice(mappingIndex, 1);
  next[targetModelIndex].mappings.push(original);
  return next;
}

/** 扁平行校验：空/超长/控制字符 + 资源内唯一（跨全部模型、trim、区分大小写）。 */
export function flatMappingIssues(
  models: AiModelRowValues[],
): Array<{ modelIndex: number; mappingIndex: number; message: string; suggestion?: string }> {
  const issues: Array<{
    modelIndex: number;
    mappingIndex: number;
    message: string;
    suggestion?: string;
  }> = [];
  const seen = new Map<string, { modelIndex: number; mappingIndex: number }>();
  (models ?? []).forEach((row, modelIndex) => {
    (row.mappings ?? []).forEach((raw, mappingIndex) => {
      const name = String(raw ?? '').trim();
      const problem = validateMappingName(name);
      if (problem) {
        issues.push({ modelIndex, mappingIndex, message: problem });
        return;
      }
      const first = seen.get(name);
      if (!first) {
        seen.set(name, { modelIndex, mappingIndex });
        return;
      }
      issues.push({
        modelIndex,
        mappingIndex,
        message: `与模型 ${first.modelIndex + 1} 的原始模型重复`,
        suggestion: suggestedOriginal(models, modelIndex, mappingIndex),
      });
    });
  });
  return issues;
}

export function mappingIssueAt(
  issues: ReturnType<typeof flatMappingIssues>,
  modelIndex: number,
  mappingIndex: number,
) {
  return issues.find(
    (issue) => issue.modelIndex === modelIndex && issue.mappingIndex === mappingIndex,
  );
}
