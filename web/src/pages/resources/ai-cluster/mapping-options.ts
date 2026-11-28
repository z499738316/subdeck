/*
 * 模型映射扁平表共享的选项与默认值：替换 Select 标签、同名消歧、建议名。
 * 纯函数，不依赖 React；mapping-tab / mapping-table-row / mapping-add-row 共用。
 */
import { AI_MODEL_TYPE_SHORT, normalizeModelType } from '@/lib/ai-models';
import { nextAvailableMappingName } from '@/lib/ai-model-mappings';
import type { AiModelRowValues } from '../ai-model/schema';

function modelTypeLabel(row: AiModelRowValues | undefined, resourceType: string): string {
  const type = normalizeModelType(row?.type || resourceType);
  return AI_MODEL_TYPE_SHORT[type] ?? type;
}

export function duplicatedModelNames(models: AiModelRowValues[]): Set<string> {
  const counts = new Map<string, number>();
  for (const row of models) {
    const name = String(row?.model ?? '').trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [name, count] of counts) {
    if (count > 1) duplicates.add(name);
  }
  return duplicates;
}

/** 替换 Select 选项：模型名 · 类型；同名多行追加序号，停用追加文字。 */
export function modelOptionLabel(
  models: AiModelRowValues[],
  index: number,
  resourceType: string,
  duplicates: Set<string>,
): string {
  const row = models[index];
  const name = String(row?.model ?? '').trim() || '未命名';
  const parts = [name, modelTypeLabel(row, resourceType)];
  if (duplicates.has(name)) parts.push(`模型 ${index + 1}`);
  const label = parts.join(' · ');
  return row?.enabled === false ? `${label}（已停用）` : label;
}

export function usedMappingNames(models: AiModelRowValues[]): Set<string> {
  const used = new Set<string>();
  for (const row of models) {
    for (const raw of row?.mappings ?? []) {
      const name = String(raw ?? '').trim();
      if (name) used.add(name);
    }
  }
  return used;
}

export function defaultOriginalName(models: AiModelRowValues[], targetIndex: number): string {
  const base = String(models[targetIndex]?.model ?? '').trim() || 'model';
  return nextAvailableMappingName(base, usedMappingNames(models));
}
