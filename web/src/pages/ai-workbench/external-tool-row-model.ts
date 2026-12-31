/**
 * 外部 MCP 运行时间线行模型（Phase 4 批 7，02-ui §5.1/§5.3）：
 * - 来源判定：优先 source==='external-mcp'；仅 source 缺失时用 ^ext_[1-9][0-9]*_ 兜底；
 * - 外部行只展示安全摘要/固定失败文案，不渲染 argSummary、结果正文、参数值与原始外部名。
 */
import {
  EXTERNAL_FAILURE_TEXT,
  EXTERNAL_SOURCE,
  formatExternalShape,
  isExternalToolName,
} from '@/lib/ai-workbench-external-labels';

export interface ExternalRowLike {
  tool?: string;
  source?: string | null;
  failure?: string | null;
  resultSummary?: string;
  shape?: Record<string, unknown> | null;
}

export function isExternalToolRow(row: ExternalRowLike): boolean {
  if (row.source === EXTERNAL_SOURCE) return true;
  if (row.source === null || row.source === undefined || row.source === '') {
    return isExternalToolName(row.tool);
  }
  return false;
}

export function externalRowSummary(row: ExternalRowLike): string {
  if (row.failure) {
    return Object.hasOwn(EXTERNAL_FAILURE_TEXT, row.failure)
      ? EXTERNAL_FAILURE_TEXT[row.failure]
      : String(row.resultSummary ?? '');
  }
  if (!row.shape || typeof row.shape !== 'object') return '';
  return formatExternalShape(row.shape);
}

export function externalRowSummaryTone(row: ExternalRowLike): 'danger' | 'muted' {
  return row.failure ? 'danger' : 'muted';
}

export function externalArgSummary(_row: ExternalRowLike): string {
  return '';
}
