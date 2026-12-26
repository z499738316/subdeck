/**
 * 报表「AI 工作台用量」表格（批次 4，02-ui §9）：按角色分行，无预算与限额列，
 * 费用一律「未定价」（弱色文字，不显示 0）；按请求数从多到少排序。
 * 表格主体拆分为同文件 UsageTable 组件（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import type { AiBudgetRow } from './log-model';

/** 工作台用量行（复用 AiBudgetRow 的数值字段；费用与预算列不渲染）。 */
export interface WorkbenchUsageRow {
  name: string;
  tokensIn: number;
  tokensOut: number;
  requests: number;
}

function toRows(items: AiBudgetRow[]): WorkbenchUsageRow[] {
  return [...items]
    .map((item) => ({
      name: item.name,
      tokensIn: item.tokensIn,
      tokensOut: item.tokensOut,
      requests: item.requests,
    }))
    .sort((a, b) => b.requests - a.requests);
}

/** 用量表格主体（行视图：角色、输入/输出 Token、请求数、费用未定价）。 */
function UsageTable({
  rows,
  periodKey,
}: {
  rows: WorkbenchUsageRow[];
  periodKey: string;
}): React.ReactElement {
  return (
    <div data-testid="workbench-usage" aria-label="AI 工作台用量">
      <p className="mb-2 text-meta text-muted">
        {rows.length} 个角色 · 周期 {periodKey || '—'}
      </p>
      <table className="w-full border-collapse text-sm" data-testid="workbench-usage-table">
        <caption className="sr-only">AI 工作台用量：按角色分行，费用未定价</caption>
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className="px-2 py-1.5 text-left font-medium">
              角色
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              输入 Token
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              输出 Token
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              请求数
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              费用
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name} className="border-b border-border-soft">
              <th
                scope="row"
                className="max-w-[200px] truncate px-2 py-1.5 text-left font-normal"
                title={row.name}
              >
                {row.name}
              </th>
              <td className="px-2 py-1.5 text-right font-mono tabular-nums">{row.tokensIn}</td>
              <td className="px-2 py-1.5 text-right font-mono tabular-nums">{row.tokensOut}</td>
              <td className="px-2 py-1.5 text-right font-mono tabular-nums">{row.requests}</td>
              <td className="px-2 py-1.5 text-right text-muted" data-testid="workbench-usage-cost">
                未定价
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WorkbenchUsageTable({
  items,
  periodKey,
  onGoWorkbench,
}: {
  items: AiBudgetRow[];
  periodKey: string;
  onGoWorkbench(): void;
}): React.ReactElement {
  if (items.length === 0) {
    return (
      <EmptyState
        title="当前周期没有工作台用量"
        primary={
          <Button variant="secondary" onClick={onGoWorkbench} data-testid="workbench-usage-go">
            前往 AI 工作台
          </Button>
        }
        testId="workbench-usage-empty"
      />
    );
  }
  return <UsageTable rows={toRows(items)} periodKey={periodKey} />;
}
