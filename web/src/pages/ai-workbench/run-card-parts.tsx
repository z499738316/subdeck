/**
 * 运行卡片内部件（批次 4，02-ui §6.6）：工具调用列表、诊断结论、失败与超限块、
 * 能力未启用提示、运行详情弹窗。全部内容按纯文本节点渲染（T17-05）。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import {
  BUDGET_EXCEEDED_DIMENSIONS,
  budgetExceededLine,
  isCapabilityDisabledFailure,
  isUnsupportedToolsError,
} from './workbench-model';
import type { ToolRow } from './use-run-stream';
import { formatTime } from './timeline-messages';
import type { ToolRow as ReducerToolRow } from './use-timeline-reducer';
import {
  externalRowSummary,
  externalRowSummaryTone,
  isExternalToolRow,
} from './external-tool-row-model';
import { EXTERNAL_SOURCE_LABEL } from '@/lib/ai-workbench-external-labels';

export type AnyToolRow = ToolRow | ReducerToolRow;

export interface ToolCallListProps {
  rows: AnyToolRow[];
  loading: boolean;
  failed: boolean;
  onRetry(): void;
}

/** 工具调用列表：三态；成功与失败不只靠颜色（状态点加文字）。 */
export function ToolCallList({
  rows,
  loading,
  failed,
  onRetry,
}: ToolCallListProps): React.ReactElement {
  if (loading) {
    return (
      <div
        role="status"
        aria-busy="true"
        className="space-y-1 py-1"
        data-testid="tool-list-loading"
      >
        {[0, 1, 2].map((index) => (
          <div key={index} className="sd-skeleton h-5 w-full" />
        ))}
      </div>
    );
  }
  if (failed)
    return <InlineError message="工具调用读取失败" onRetry={onRetry} testId="tool-list-error" />;
  if (rows.length === 0) return <p className="py-1 text-meta text-muted">没有工具调用</p>;
  return (
    <ul className="space-y-1 py-1" data-testid="tool-call-list">
      {rows.map((row) => (
        <ToolCallRowView key={`${row.call}-${row.seq}`} row={row} />
      ))}
    </ul>
  );
}

interface ToolRowViewProps {
  row: AnyToolRow;
  external: boolean;
}

function ToolRowIdentity({ row, external }: ToolRowViewProps): React.ReactElement {
  const stateText = row.ok === null ? '进行中' : row.ok ? '成功' : '失败';
  return (
    <>
      <time className="font-mono text-dim">
        {formatTime('at' in row && typeof row.at === 'number' ? (row.at as number) : 0)}
      </time>
      <span
        className={
          row.ok === false
            ? 'font-medium text-danger'
            : row.ok === true
              ? 'text-success'
              : 'text-muted'
        }
      >
        ● {stateText}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1">
        {external ? (
          <Badge tone="info" data-testid="tool-call-external-badge">
            {EXTERNAL_SOURCE_LABEL}
          </Badge>
        ) : null}
        <code
          className={external ? 'min-w-0 break-all font-mono text-text' : 'font-mono text-text'}
          title={external ? row.tool : undefined}
        >
          {row.tool}
        </code>
      </span>
    </>
  );
}

function ToolRowSummary({ row, external }: ToolRowViewProps): React.ReactElement {
  if (external) {
    const shape = 'shape' in row ? (row.shape ?? null) : null;
    const text = externalRowSummary({
      tool: row.tool,
      source: row.source ?? null,
      failure: row.failure,
      resultSummary: row.resultSummary,
      shape,
    });
    const tone = externalRowSummaryTone({ failure: row.failure });
    return (
      <>
        <span className="truncate text-muted" />
        <span
          className={tone === 'danger' ? 'truncate text-danger' : 'truncate text-muted'}
          title={text}
          data-testid="tool-call-result"
        >
          {text}
        </span>
      </>
    );
  }
  return (
    <>
      <span className="truncate text-muted" title={row.argSummary}>
        {row.argSummary}
      </span>
      <span
        className="truncate text-muted"
        title={row.resultSummary}
        data-testid="tool-call-result"
      >
        {row.resultSummary}
      </span>
    </>
  );
}

function ToolCallRowView({ row }: { row: AnyToolRow }): React.ReactElement {
  const external = isExternalToolRow({
    tool: row.tool,
    source: 'source' in row ? (row.source ?? null) : null,
  });
  return (
    <li className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-meta md:grid-cols-[auto_auto_auto_1fr_auto_auto] md:items-baseline">
      <ToolRowIdentity row={row} external={external} />
      <ToolRowSummary row={row} external={external} />
      <span className="text-dim">{row.durationMs > 0 ? `${row.durationMs}ms` : ''}</span>
    </li>
  );
}

export interface DiagnosisData {
  conclusion: string;
  confidence: string;
  evidence: string[];
}

/** 诊断结论解析（消息 meta.diagnosis）；解析不出降级纯文本不判失败。 */
export function parseDiagnosis(meta: Record<string, unknown> | null): DiagnosisData | null {
  if (meta === null) return null;
  const diagnosis = meta.diagnosis;
  if (typeof diagnosis !== 'object' || diagnosis === null) return null;
  const record = diagnosis as Record<string, unknown>;
  if (typeof record.conclusion !== 'string') return null;
  const evidence = Array.isArray(record.evidence)
    ? record.evidence.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    conclusion: record.conclusion,
    confidence: typeof record.confidence === 'string' ? record.confidence : 'suspected',
    evidence,
  };
}

export function DiagnosisBlock({ data }: { data: DiagnosisData }): React.ReactElement {
  const rootCause = data.confidence === 'root_cause';
  return (
    <section className="mb-2" data-testid="diagnosis-block">
      <h3 className="text-meta font-medium text-muted">诊断结论</h3>
      <div
        className="mt-1 rounded-sm bg-surface-sunken p-2.5"
        style={{ borderLeft: '2px solid var(--color-warn)' }}
      >
        <p className="text-body text-text">
          {rootCause ? '根因：' : '疑似：'}
          {data.conclusion}
        </p>
      </div>
      {data.evidence.length > 0 ? (
        <ul className="mt-1 space-y-0.5">
          {data.evidence.map((item, index) => (
            <li key={index} className="text-meta text-text-soft">
              {item}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export interface RunOutcomeBlockProps {
  run: AiWorkbenchRunView;
  hasCapabilityDisabled: boolean;
  onRetry(): void;
  /** 触发器来源变体（批次 3，02-ui §7.3）：无「重试」，失败块换「下次触发」一行。 */
  triggerSource?: boolean;
  nextFire?: string | null;
  onOpenDetail(): void;
}

/** 失败块：错误文案 + 更换模型（不支持工具）或重试/查看详情。 */
function RunFailedBlock({
  run,
  onRetry,
  onOpenDetail,
  triggerSource = false,
  nextFire = null,
}: {
  run: AiWorkbenchRunView;
  onRetry(): void;
  onOpenDetail(): void;
  triggerSource?: boolean;
  nextFire?: string | null;
}): React.ReactElement {
  const unsupported = isUnsupportedToolsError(run.error);
  return (
    <div
      className="mb-2 rounded-sm border border-danger-soft bg-danger-soft/40 p-2.5"
      data-testid="run-failed-block"
    >
      <p className="text-meta font-medium text-danger">失败</p>
      <p className="mt-0.5 line-clamp-2 text-body">{run.error ?? '运行失败'}</p>
      {triggerSource && nextFire ? (
        <p className="mt-1 text-meta text-muted" data-testid="run-next-fire">
          下次触发：{nextFire}
        </p>
      ) : null}
      <div className="mt-2 flex gap-2">
        {triggerSource ? null : unsupported ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => window.location.assign('#/settings?section=ai-workbench&panel=model')}
            data-testid="run-change-model"
          >
            更换模型
          </Button>
        ) : (
          <>
            <Button variant="secondary" size="sm" onClick={onRetry} data-testid="run-retry">
              重试
            </Button>
            <Button variant="ghost" size="sm" onClick={onOpenDetail} data-testid="run-detail-open">
              查看详情
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** 预算超限块：只列触达维度，固定顺序与中文名（02-ui §2.1；无「继续」）。 */
function RunBudgetBlock({ run }: { run: AiWorkbenchRunView }): React.ReactElement {
  const dimensions = readBudgetDimensions(run.budgetUsage);
  return (
    <div
      className="mb-2 rounded-sm border p-2.5"
      style={{ borderColor: 'var(--color-warn)' }}
      data-testid="run-budget-block"
    >
      <p className="text-meta font-medium text-warn">预算超限</p>
      {dimensions.length > 0 ? (
        <ul className="mt-1 space-y-0.5">
          {dimensions.map((row) => (
            <li key={row.key} className="break-words text-body">
              {row.text}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1 text-meta text-muted">缩小问题范围后重发</p>
    </div>
  );
}

/** 能力未启用提示（无「继续」，E2 勘误）。 */
function RunCapabilityHint({ onOpenDetail }: { onOpenDetail(): void }): React.ReactElement {
  return (
    <p className="mb-2 text-meta text-muted" data-testid="capability-disabled-hint">
      写操作能力默认关闭
      <Button
        variant="link"
        size="sm"
        className="ml-1 px-0"
        onClick={onOpenDetail}
        data-testid="capability-go-settings"
      >
        去设置
      </Button>
    </p>
  );
}

/** 失败块 / 预算超限块 / 能力未启用提示（无「继续」，E2 勘误）。 */
export function RunOutcomeBlock({
  run,
  hasCapabilityDisabled,
  onRetry,
  onOpenDetail,
  triggerSource = false,
  nextFire = null,
}: RunOutcomeBlockProps): React.ReactElement | null {
  if (run.status === 'failed') {
    return (
      <RunFailedBlock
        run={run}
        onRetry={onRetry}
        onOpenDetail={onOpenDetail}
        triggerSource={triggerSource}
        nextFire={nextFire}
      />
    );
  }
  if (run.status === 'budget_exceeded') {
    return <RunBudgetBlock run={run} />;
  }
  if (hasCapabilityDisabled) {
    return <RunCapabilityHint onOpenDetail={onOpenDetail} />;
  }
  return null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readBudgetDimensions(
  budgetUsage: Record<string, unknown> | null | undefined,
): Array<{ key: string; text: string }> {
  if (budgetUsage === null || budgetUsage === undefined) return [];
  if (typeof budgetUsage !== 'object' || Array.isArray(budgetUsage)) return [];
  const exceededRaw = budgetUsage.exceeded;
  const hasExplicit = Array.isArray(exceededRaw) && exceededRaw.length > 0;
  const exceeded = new Set(
    hasExplicit
      ? (exceededRaw as unknown[]).filter((item): item is string => typeof item === 'string')
      : [],
  );
  const rows: Array<{ key: string; text: string }> = [];
  for (const spec of BUDGET_EXCEEDED_DIMENSIONS) {
    const raw = budgetUsage[spec.sourceKey];
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const used = finiteNumber(record.used) ?? finiteNumber(record.current);
    const limit = finiteNumber(record.limit);
    if (used === null || limit === null || limit <= 0) continue;
    if (hasExplicit) {
      if (!exceeded.has(spec.key)) continue;
    } else if (used < limit) {
      continue;
    }
    rows.push({ key: spec.key, text: budgetExceededLine(spec, used, limit) });
  }
  return rows;
}

/** 运行详情弹窗：只读定义列表（02-ui §6.6）。 */
export function RunDetailDialog({
  run,
  open,
  onOpenChange,
}: {
  run: AiWorkbenchRunView | null;
  open: boolean;
  onOpenChange(open: boolean): void;
}): React.ReactElement {
  if (run === null) return <Dialog open={false} onOpenChange={onOpenChange} />;
  const rows: Array<[string, string]> = [
    ['编号', `#${run.id}`],
    ['角色', run.agent.name.trim() === '' ? '已删除角色' : run.agent.name],
    ['模型', run.model === '' ? '未配置' : run.model],
    ['状态', run.statusLabel],
    [
      '用时',
      run.finishedAt !== null && run.startedAt !== null
        ? `${Math.max(0, Math.round((run.finishedAt - run.startedAt) / 1000))} 秒`
        : '—',
    ],
    ['输入 Token', String(run.usage.inputTokens)],
    ['输出 Token', String(run.usage.outputTokens)],
    ['轮次', String(run.usage.rounds)],
    ['工具调用', String(run.usage.toolCalls)],
    ['失败原因', run.error ?? '—'],
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" data-testid="run-detail-dialog">
        <DialogHeader>
          <DialogTitle>运行详情</DialogTitle>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 pb-2 text-sm">
          {rows.map(([label, value]) => (
            <React.Fragment key={label}>
              <dt className="text-muted">{label}</dt>
              <dd className="break-words text-text">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
        <div className="pb-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export { isCapabilityDisabledFailure };
