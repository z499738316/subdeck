/*
 * 模型映射校验入口（薄封装）：页面 Tab 圆点与抽屉共用。
 * 扁平表纯函数在 mapping-table.ts；这里只把扁平坐标换回 {index, j} 供旧调用方使用。
 */
import type { AiModelRowValues } from '../ai-model/schema';
import { flatMappingIssues } from './mapping-table';

export interface MappingIssue {
  index: number;
  j: number;
  message: string;
  suggestion?: string;
}

export function mappingIssues(rows: AiModelRowValues[]): MappingIssue[] {
  return flatMappingIssues(rows).map((issue) => ({
    index: issue.modelIndex,
    j: issue.mappingIndex,
    message: issue.message,
    suggestion: issue.suggestion,
  }));
}
