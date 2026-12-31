/*
 * 配置回滚提案域公共片段（Phase 4 批 1，R-01..R-05 / R-12 / R-13 / R-18 / R-19）：
 * 固定文案、行查询与 dryRun 失败结果构造；供资源/聚合两域复用。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { DryRunResult } from './executors.js';
import type { RollbackField, RollbackLine } from './domain-config-shared.js';

export const ROLLBACK_NO_CHANGE = '该版本与当前内容一致，无需回滚';
export const ROLLBACK_NOT_FOUND = '对象或版本不存在';
export const ROLLBACK_AI_MODEL = '提案只支持内容类资源，不含 AI 模型';
export const ROLLBACK_OMITTED = '该版本未保存完整内容，无法回滚';
export const ROLLBACK_HIDDEN = '隐藏聚合不可由提案操作';

export interface ResourceRowLite {
  id: number;
  name: string;
  kind: string;
  revision: number;
}

export interface AggregateRowLite {
  id: number;
  name: string;
  kind: string;
  hidden: number;
  revision: number;
}

export function findResourceRow(db: PlatformDatabase, id: number): ResourceRowLite | null {
  const row = db.prepare('SELECT id, name, kind, revision FROM resources WHERE id = ?').get(id) as
    ResourceRowLite | undefined;
  return row ?? null;
}

export function findAggregateRow(db: PlatformDatabase, id: number): AggregateRowLite | null {
  const row = db
    .prepare('SELECT id, name, kind, hidden, revision FROM aggregates WHERE id = ?')
    .get(id) as AggregateRowLite | undefined;
  return row ?? null;
}

export function parseJsonObject(text: string | null | undefined): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(String(text ?? '{}')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function savedAtOf(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function failureResult(message: string, runFailureMessage?: string): DryRunResult {
  return { ok: false, errors: [message], ...(runFailureMessage ? { runFailureMessage } : {}) };
}

export interface RollbackCounts {
  added: number;
  removed: number;
  changedFields: number;
  fromBytes: number;
  toBytes: number;
  truncated: boolean;
  redacted: boolean;
}

export function emptyCounts(toBytes: number, redacted: boolean): RollbackCounts {
  return {
    added: 0,
    removed: 0,
    changedFields: 0,
    fromBytes: 0,
    toBytes,
    truncated: false,
    redacted,
  };
}

export interface ResourceDiffState {
  currentVersionNo: number;
  currentRecorded: boolean;
  sameContent: boolean;
  lines: RollbackLine[];
  fields: RollbackField[];
  counts: RollbackCounts;
}

export interface AggregateDiffState {
  currentVersionNo: number;
  currentRecorded: boolean;
  sameContent: boolean;
  fields: RollbackField[];
  counts: RollbackCounts;
}
