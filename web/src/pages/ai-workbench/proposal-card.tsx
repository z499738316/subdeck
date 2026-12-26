/**
 * 提案卡片（批次 4，02-ui §6.7）：按钮矩阵 7 态；界面决定全部取后端字段
 * （R11/T18-03）；执行完成的卡片没有回滚按钮也不出现「可回滚」字样（U4）。
 */
import * as React from 'react';
import { Lock } from 'lucide-react';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import { proposalTone, isIrrecoverable, type ProposalView } from './workbench-model';

export interface ProposalCardProps {
  proposal: ProposalView;
  children: React.ReactNode;
}

/** 卡片外壳与内容区：字段表与变更对比（等宽井、增删行靠符号不只靠颜色）。 */
export function ProposalCard({ proposal, children }: ProposalCardProps): React.ReactElement {
  return (
    <section
      className="mb-2 rounded-sm border border-border bg-surface p-3 focus-within:outline-2 focus-within:outline-focus-ring"
      data-testid="proposal-card"
      data-proposal-id={proposal.id}
    >
      <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">
          {proposal.requiresConfirm &&
          (proposal.status === 'awaiting_approval' || proposal.status === 'pending') ? (
            <>
              <Lock aria-hidden className="size-3.5 shrink-0 text-warn" />
              <span className="sr-only">需要二次确认</span>
            </>
          ) : null}
          <h3 className="truncate text-sm font-medium" title={proposal.title}>
            {proposal.number} · {proposal.title}
          </h3>
          {isIrrecoverable(proposal) ? (
            <span
              className="shrink-0 rounded-sm border px-1 text-meta text-danger"
              data-testid="proposal-irrecoverable"
            >
              不可恢复
            </span>
          ) : null}
        </div>
        <div data-testid="proposal-status-label" tabIndex={-1}>
          <StatusChip tone={proposalTone(proposal)}>{proposal.statusLabel}</StatusChip>
        </div>
      </header>
      <p className="mt-1 line-clamp-2 text-meta text-muted">{proposal.summary}</p>
      <div
        className="mt-2 rounded-sm bg-code-bg p-2.5 font-mono text-code"
        data-testid="proposal-content"
      >
        {children}
      </div>
    </section>
  );
}

/** 内容区渲染：修改前后字段表 / 将创建 / 将删除 / 预算配置 / 字段名列表 / 其他等宽文本。 */
export function ProposalContent({ proposal }: { proposal: ProposalView }): React.ReactElement {
  const lines = contentLines(proposal);
  if (lines.length === 0) return <p className="text-meta text-muted">没有内容差异</p>;
  const visible = lines.slice(0, 8);
  return (
    <div className="space-y-0.5 break-words whitespace-pre-wrap">
      {visible.map((line, index) => (
        <div
          key={index}
          className={
            line.tone === 'add' ? 'bg-success-soft' : line.tone === 'remove' ? 'bg-danger-soft' : ''
          }
        >
          <span className="mr-1 text-code-gutter">{line.marker}</span>
          <span className="break-all">{line.text}</span>
        </div>
      ))}
      {lines.length > 8 ? (
        <p className="pt-1 text-meta text-muted">显示全部 {lines.length} 项</p>
      ) : null}
    </div>
  );
}

interface ContentLine {
  marker: string;
  text: string;
  tone: 'add' | 'remove' | 'plain';
}

/** 自由结构 → 行列表（值一律文本节点；嵌套序列化截断，02-ui §6.7）。 */
function contentLines(proposal: ProposalView): ContentLine[] {
  const lines: ContentLine[] = [];
  const diff = proposal.diff as Record<string, unknown> | null;
  if (proposal.risk === 'delete' || proposal.kind === 'delete') {
    lines.push({ marker: '', text: `将删除：${proposal.title}`, tone: 'plain' });
    return lines;
  }
  if (diff !== null && typeof diff === 'object') {
    for (const [key, value] of Object.entries(diff)) {
      if (
        typeof value === 'object' &&
        value !== null &&
        'before' in (value as Record<string, unknown>)
      ) {
        const pair = value as Record<string, unknown>;
        lines.push({ marker: '−', text: `${key}: ${scalar(pair.before)}`, tone: 'remove' });
        lines.push({ marker: '+', text: `${key}: ${scalar(pair.after)}`, tone: 'add' });
      } else {
        lines.push({ marker: '', text: `${key}: ${scalar(value)}`, tone: 'plain' });
      }
    }
    return lines;
  }
  const payload = proposal.payload as Record<string, unknown> | null;
  if (payload !== null && typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload)) {
      if (key === 'body' && typeof value === 'object' && value !== null) {
        for (const [bodyKey, bodyValue] of Object.entries(value as Record<string, unknown>)) {
          lines.push({ marker: '', text: `${bodyKey}: ${scalar(bodyValue)}`, tone: 'plain' });
        }
        continue;
      }
      lines.push({ marker: '', text: `${key}: ${scalar(value)}`, tone: 'plain' });
    }
  }
  return lines;
}

function scalar(value: unknown): string {
  if (value === null || value === undefined) return '空';
  if (typeof value === 'string') return value.slice(0, 200);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const text = JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

export { Button };
