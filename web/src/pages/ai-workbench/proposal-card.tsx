/**
 * 提案卡片（批次 4，02-ui §6.7）：按钮矩阵 7 态；界面决定全部取后端字段
 * （R11/T18-03）；执行完成的卡片没有回滚按钮也不出现「可回滚」字样（U4）。
 */
import * as React from 'react';
import { Link2, Lock } from 'lucide-react';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import { ProposalFoldText } from './proposal-fold-text';
import { proposalTone, isIrrecoverable, type ProposalView } from './workbench-model';
import { isRollback, rollbackViewOf } from './proposal-rollback-model';
import { ProposalRollbackContent } from './proposal-rollback-content';
import { tvboxViewOf } from './proposal-tvbox-model';
import { ProposalTvboxContent } from './proposal-tvbox-content';
import { adoptDraftViewOf } from './proposal-adopt-model';
import { ProposalAdoptContent } from './proposal-adopt-content';

export interface ProposalCardProps {
  proposal: ProposalView;
  children: React.ReactNode;
  /** 计划步骤序号（Phase 4 批 6）：标题前 20×20 方标 + 读屏「第 k 步」。 */
  stepNo?: number;
  /** 依赖前序步骤序号：header 下一行依赖说明。 */
  dependsOnStep?: number | null;
}

/** 卡片外壳与内容区：字段表与变更对比（等宽井、增删行靠符号不只靠颜色）。 */
function ProposalStepPrefix({ stepNo }: { stepNo: number }): React.ReactElement {
  return (
    <>
      <span
        aria-hidden
        className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-xs bg-surface-sunken align-middle font-mono text-meta"
      >
        {stepNo}
      </span>
      <span className="sr-only">第 {stepNo} 步 </span>
    </>
  );
}

function ProposalBadges({ proposal }: { proposal: ProposalView }): React.ReactElement {
  return (
    <>
      {isRollback(proposal) ? (
        <span
          className="shrink-0 rounded-sm border border-border-strong px-1 text-meta text-text-soft"
          data-testid="proposal-rollback-badge"
        >
          回滚
        </span>
      ) : null}
      {isIrrecoverable(proposal) ? (
        <span
          className="shrink-0 rounded-sm border px-1 text-meta text-danger"
          data-testid="proposal-irrecoverable"
        >
          不可恢复
        </span>
      ) : null}
    </>
  );
}

function ProposalCardHeader({
  proposal,
  stepNo,
}: {
  proposal: ProposalView;
  stepNo?: number;
}): React.ReactElement {
  const awaiting = proposal.status === 'awaiting_approval' || proposal.status === 'pending';
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <div className="flex min-w-0 items-center gap-2">
        {proposal.requiresConfirm && awaiting ? (
          <>
            <Lock aria-hidden className="size-3.5 shrink-0 text-warn" />
            <span className="sr-only">需要二次确认</span>
          </>
        ) : null}
        <h3 className="truncate text-sm font-medium" title={proposal.title}>
          {stepNo !== undefined ? <ProposalStepPrefix stepNo={stepNo} /> : null}
          {proposal.number} · {proposal.title}
        </h3>
        <ProposalBadges proposal={proposal} />
      </div>
      <div data-testid="proposal-status-label" tabIndex={-1}>
        <StatusChip tone={proposalTone(proposal)}>{proposal.statusLabel}</StatusChip>
      </div>
    </header>
  );
}

/** 卡片外壳与内容区：字段表与变更对比（等宽井、增删行靠符号不只靠颜色）。 */
export function ProposalCard({
  proposal,
  children,
  stepNo,
  dependsOnStep,
}: ProposalCardProps): React.ReactElement {
  return (
    <section
      className="mb-2 rounded-sm border border-border bg-surface p-3 focus-within:outline-2 focus-within:outline-focus-ring"
      data-testid="proposal-card"
      data-proposal-id={proposal.id}
    >
      <ProposalCardHeader proposal={proposal} stepNo={stepNo} />
      {dependsOnStep !== undefined && dependsOnStep !== null ? (
        <p
          className="mt-1 flex items-center gap-1 text-meta text-muted"
          data-testid="plan-step-dependency"
        >
          <Link2 aria-hidden className="size-3.5 shrink-0" />
          依赖第 {dependsOnStep} 步的结果，无预演差异
        </p>
      ) : null}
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
export function ProposalContent({
  proposal,
  dryRunDeferred = false,
  dependsOnStep,
}: {
  proposal: ProposalView;
  dryRunDeferred?: boolean;
  dependsOnStep?: number | null;
}): React.ReactElement {
  if (dryRunDeferred && dependsOnStep !== undefined && dependsOnStep !== null) {
    return (
      <p className="text-meta text-muted" data-testid="proposal-dry-run-deferred">
        本步引用第 {dependsOnStep} 步的结果，执行到本步时才复核最终改动；执行前不展示改动内容
      </p>
    );
  }
  const rollback = rollbackViewOf(proposal);
  if (rollback !== null) return <ProposalRollbackContent view={rollback} />;
  const tvbox = tvboxViewOf(proposal);
  if (tvbox !== null) return <ProposalTvboxContent view={tvbox} />;
  const adopt = adoptDraftViewOf(proposal);
  if (adopt !== null) return <ProposalAdoptContent view={adopt} />;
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
          {line.fold !== undefined ? (
            <div>
              <span className="break-all">{line.text}</span>
              <ProposalFoldText text={line.fold} />
            </div>
          ) : (
            <span className="break-all">{line.text}</span>
          )}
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
  /** 多行或超 200 码点的字符串值：可折叠纯文本块（text 为 `键:` 前缀）。 */
  fold?: string;
  tone: 'add' | 'remove' | 'plain';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 二级展平仅限 payload.body.definition / payload.body.delivery 的非数组普通对象。 */
const FLATTEN_BODY_KEYS = new Set(['definition', 'delivery']);

function pushValueLine(lines: ContentLine[], key: string, value: unknown): void {
  if (typeof value === 'string' && (value.includes('\n') || Array.from(value).length > 200)) {
    lines.push({ marker: '', text: `${key}:`, fold: value, tone: 'plain' });
    return;
  }
  lines.push({ marker: '', text: `${key}: ${scalar(value)}`, tone: 'plain' });
}

/** 一级对象展平：definition / delivery 非数组普通对象再展一层（点号键，Phase 3 批 3）。 */
function objectLines(source: Record<string, unknown>): ContentLine[] {
  const lines: ContentLine[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (FLATTEN_BODY_KEYS.has(key) && isPlainObject(value)) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        pushValueLine(lines, `${key}.${nestedKey}`, nestedValue);
      }
      continue;
    }
    pushValueLine(lines, key, value);
  }
  return lines;
}

/** 自由结构 → 行列表（值一律文本节点；嵌套序列化截断，02-ui §6.7 / §4.7）。 */
function contentLines(proposal: ProposalView): ContentLine[] {
  const lines: ContentLine[] = [];
  const diff = proposal.diff as Record<string, unknown> | null;
  if (proposal.risk === 'delete' || proposal.kind === 'delete') {
    lines.push({ marker: '', text: `将删除：${proposal.title}`, tone: 'plain' });
    return lines;
  }
  if (diff !== null && typeof diff === 'object') {
    for (const [key, value] of Object.entries(diff)) {
      if (isPlainObject(value) && 'before' in value) {
        lines.push({ marker: '−', text: `${key}: ${scalar(value.before)}`, tone: 'remove' });
        lines.push({ marker: '+', text: `${key}: ${scalar(value.after)}`, tone: 'add' });
      } else if (key === 'willCreate' && isPlainObject(value)) {
        // create 类 diff（含 create_output 复盘正文）：展平为点号键并折叠多行字符串。
        lines.push(...objectLines(value));
      } else {
        lines.push({ marker: '', text: `${key}: ${scalar(value)}`, tone: 'plain' });
      }
    }
    return lines;
  }
  const payload = proposal.payload as Record<string, unknown> | null;
  if (payload !== null && typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload)) {
      if (key === 'body' && isPlainObject(value)) {
        lines.push(...objectLines(value));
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
