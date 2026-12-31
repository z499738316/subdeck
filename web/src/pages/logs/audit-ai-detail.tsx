/**
 * AI 工作台审计详情扁平键值明细（4.38.0 遗留清尾 D）：
 * 从 `ai.output.` 泛化到全部非结构化 `ai.*`（`structured=true` 仍走「字段变更」分支）。
 * 值一律纯文本（标量 / 顿号数组 / 紧凑 JSON），只进文本节点；信封键不进明细。
 */
import * as React from 'react';
import type { AuditLog } from './log-model';
import {
  outputDetailFieldLabel,
  tvboxDetailFieldLabel,
  workbenchDetailFieldLabel,
} from './logs-labels';

/** 信封键由既有分支消费，不在扁平明细重复展示。 */
const DETAIL_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'v',
  'changes',
  'content',
  'snapshot',
  'summary',
  'truncated',
  'omitted',
]);

/** 值 → 纯文本：空值「—」、布尔 / 数字原值、数组顿号连接、对象紧凑 JSON（失败兜底）。 */
export function detailValueText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) {
    return value.length === 0 ? '—' : value.map((item) => detailValueText(item)).join('、');
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      const text = JSON.stringify(value);
      return typeof text === 'string' ? text : '（结构化内容）';
    } catch {
      return '（结构化内容）';
    }
  }
  return String(value);
}

export function AuditAiDetail({ log }: { log: AuditLog }): React.ReactElement | null {
  // Phase 4 批 7：仅 ai.external_mcp.* 放行 truncated 键（全局 DETAIL_ENVELOPE_KEYS 不变）。
  const allowTruncated = log.action.startsWith('ai.external_mcp.');
  const rows = Object.entries(log.detail ?? {}).filter(
    ([key]) => !(DETAIL_ENVELOPE_KEYS.has(key) && !(allowTruncated && key === 'truncated')),
  );
  if (rows.length === 0) return null;
  const isOutput = log.action.startsWith('ai.output.');
  const isTvbox =
    log.action === 'resource.tvbox_merge' || log.action === 'resource.tvbox_sites_remove';
  const labelFor = isOutput
    ? outputDetailFieldLabel
    : isTvbox
      ? tvboxDetailFieldLabel
      : workbenchDetailFieldLabel;
  const testId = isOutput
    ? 'audit-output-detail'
    : isTvbox
      ? 'audit-tvbox-detail'
      : 'audit-ai-detail';
  return (
    <section className="mt-3" data-testid={testId}>
      <h3 className="mb-1 text-title-sm font-semibold text-text">操作详情</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-meta">
        {rows.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted">{labelFor(key)}</dt>
            <dd className="min-w-0 break-words font-mono text-text-soft">
              {detailValueText(value)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
