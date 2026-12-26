import type { ColumnDef } from '@tanstack/react-table';
import { Link } from 'react-router-dom';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { FilterChip } from '@/components/common/filter-bar';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { formatCompact, formatCost, formatDateTime } from '@/lib/format';
import { AiBudgetPredictionCell } from './ai-budget-prediction';
import { AiBudgetScale } from './ai-budget-scale';
import { AiUsageExportButton } from './ai-usage-export-button';
import { BUDGET_STATUS_LABELS } from './logs-labels';
import { WorkbenchUsageTable } from './workbench-usage-table';
import type { AiBudgetRow, AiUsageData } from './log-model';

export type BudgetScope = 'aggregate' | 'model' | 'key' | 'workbench';

function budgetMeta(data: AiUsageData, canExport: boolean): string {
  return `${data.items.length} 项 · 周期 ${data.periodKey || '—'}${
    canExport ? '' : ' · 当前筛选没有可导出的数据'
  }`;
}

function BudgetFootnotes({ scope }: { scope: BudgetScope }) {
  return (
    <>
      <p className="text-meta text-muted">
        CSV 导出按当前筛选包含全部分页，上限 20,000 行；每次导出写入审计，不含明细内容。
      </p>
      <p className="text-meta text-muted">
        预测按当前用量线性外推，仅供参考；不写库、不告警。50%
        只做刻度提示，不发通知；告警仍按软阈值与 100% 硬限额。
      </p>
      {scope === 'key' ? (
        <p className="text-meta text-muted">
          密钥限额启用后从后续请求累计，不回算启用前同周期用量。
        </p>
      ) : null}
    </>
  );
}

type BudgetColumn = ColumnDef<typeof dataTableFeatures, AiBudgetRow>;

const STATUS_TONES: Record<string, BadgeProps['tone']> = {
  ok: 'success',
  warn: 'warn',
  limit: 'danger',
  paused: 'neutral',
};

const BILLING_ACTION_LABELS: Record<string, string> = {
  reject: '超限拒绝（429）',
  warn: '超限仅告警',
};

function periodLabel(period: string): string {
  return period === 'month' ? '按月' : '按日';
}

function KeyBudgetTarget({ row }: { row: AiBudgetRow }) {
  const name = row.keyName || row.name || '—';
  const mask = row.keyMask || '—';
  const action = BILLING_ACTION_LABELS[row.hardAction] || row.hardAction || '—';
  const meta = [
    row.aggregateName || '—',
    periodLabel(row.period),
    action,
    ...(row.keyEnabled === false ? ['密钥停用'] : []),
  ];
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className="min-w-0 max-w-full truncate text-label font-semibold text-text"
          title={name}
        >
          {name}
        </span>
        <span className="shrink-0 font-mono text-meta text-muted" title={mask}>
          {mask}
        </span>
      </div>
      <div className="break-words text-meta text-muted" title={meta.join(' · ')}>
        {meta.join(' · ')}
      </div>
    </div>
  );
}

const targetAggregateColumn: BudgetColumn = {
  header: '目标',
  meta: { mobileLabel: '目标' },
  cell: ({ row }) => (
    <div className="min-w-0">
      <div className="truncate text-label font-semibold text-text">{row.original.name}</div>
      <div className="text-meta text-muted">
        {periodLabel(row.original.period)} ·{' '}
        {BILLING_ACTION_LABELS[row.original.hardAction] || row.original.hardAction || '—'}
      </div>
    </div>
  ),
};

const targetKeyColumn: BudgetColumn = {
  header: '目标',
  meta: { mobileLabel: '目标' },
  cell: ({ row }) => <KeyBudgetTarget row={row.original} />,
};

const budgetSharedColumns: BudgetColumn[] = [
  {
    header: 'Token 已用',
    meta: { mobileLabel: 'Token 已用', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text num" title={String(row.original.tokens)}>
        {formatCompact(row.original.tokens)}
        <span className="ml-1 text-dim">
          / {row.original.tokenLimit === null ? '不限' : formatCompact(row.original.tokenLimit)}
        </span>
      </span>
    ),
  },
  {
    header: '预估费用',
    meta: { mobileLabel: '预估费用', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatCost(row.original.cost)}
        <span className="ml-1 text-dim">
          / {row.original.costLimit === null ? '不限' : formatCost(row.original.costLimit)}
        </span>
      </span>
    ),
  },
  {
    header: '使用率',
    meta: { mobileLabel: '使用率' },
    cell: ({ row }) =>
      row.original.percent === null ? (
        <span className="text-meta text-muted">—</span>
      ) : (
        <AiBudgetScale
          percent={row.original.percent}
          softPercent={row.original.softPercent}
          status={row.original.status}
        />
      ),
  },
  {
    header: '预测',
    meta: { mobileLabel: '预测' },
    cell: ({ row }) => (
      <AiBudgetPredictionCell
        prediction={row.original.prediction}
        softPercent={row.original.softPercent}
      />
    ),
  },
  {
    header: '状态',
    meta: { mobileLabel: '状态' },
    cell: ({ row }) => (
      <Badge tone={STATUS_TONES[row.original.status] || 'neutral'}>
        {BUDGET_STATUS_LABELS[row.original.status] || row.original.status}
      </Badge>
    ),
  },
  {
    header: '最近告警',
    meta: { mobileLabel: '最近告警', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta text-muted">
        {row.original.lastAlertAt ? formatDateTime(row.original.lastAlertAt) : '—'}
      </span>
    ),
  },
];

const budgetColumns: BudgetColumn[] = [targetAggregateColumn, ...budgetSharedColumns];
const keyBudgetColumns: BudgetColumn[] = [targetKeyColumn, ...budgetSharedColumns];

function AggregateBudgetEmpty() {
  return (
    <EmptyState
      compact
      title="尚未配置预算"
      description="在 AI 模型或聚合配置中设置日/月 Token 或费用预算后，这里会显示用量与告警状态。"
      primary={
        <Button variant="secondary" size="sm" asChild>
          <Link to="/settings?section=ai-budget">前往 AI 预算设置</Link>
        </Button>
      }
    />
  );
}

function KeyBudgetEmpty() {
  return (
    <EmptyState
      compact
      title="尚未配置密钥限额"
      description="在 AI 聚合的访问密钥里启用费用/用量限额后，这里会显示用量与告警。"
      primary={
        <Button variant="secondary" size="sm" asChild>
          <Link to="/aggregates?kind=ai">查看 AI 聚合</Link>
        </Button>
      }
    />
  );
}

function BudgetEmpty({ scope }: { scope: BudgetScope }) {
  return scope === 'key' ? <KeyBudgetEmpty /> : <AggregateBudgetEmpty />;
}

function budgetScopeActions({
  scope,
  period,
  onScope,
  onPeriod,
  canExport,
}: {
  scope: BudgetScope;
  period: 'day' | 'month';
  onScope: (value: BudgetScope) => void;
  onPeriod: (value: 'day' | 'month') => void;
  canExport: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <FilterChip active={scope === 'aggregate'} onClick={() => onScope('aggregate')}>
        聚合
      </FilterChip>
      <FilterChip active={scope === 'model'} onClick={() => onScope('model')}>
        模型
      </FilterChip>
      <FilterChip active={scope === 'key'} onClick={() => onScope('key')}>
        密钥
      </FilterChip>
      <FilterChip
        active={scope === 'workbench'}
        onClick={() => onScope('workbench')}
        data-testid="budget-scope-workbench"
      >
        AI 工作台
      </FilterChip>
      <span aria-hidden className="mx-1 h-4 w-px bg-border-soft" />
      <FilterChip active={period === 'day'} onClick={() => onPeriod('day')}>
        日
      </FilterChip>
      <FilterChip active={period === 'month'} onClick={() => onPeriod('month')}>
        月
      </FilterChip>
      <AiUsageExportButton
        section="budget"
        query={{ section: 'budget', scope: scope as 'aggregate' | 'model' | 'key', period }}
        canExport={canExport}
        sectionLabel="预算与限额"
      />
    </div>
  );
}

function BudgetTable({ data, scope }: { data: AiUsageData; scope: BudgetScope }) {
  const isKey = scope === 'key';
  return (
    <DataTable
      columns={isKey ? keyBudgetColumns : budgetColumns}
      data={data.items}
      getRowId={(row) => (isKey ? `key-${row.keyId ?? row.scopeId}` : String(row.scopeId))}
      empty={<BudgetEmpty scope={scope} />}
      ariaLabel="AI 预算用量"
      caption="AI 预算用量，包含目标、Token、费用、使用率、预测与状态"
      testId="ai-budget-table"
    />
  );
}

function BudgetContent({ data, scope }: { data: AiUsageData; scope: BudgetScope }) {
  return (
    <div className="flex flex-col gap-2">
      {!data.enforcement ? (
        <p className="rounded-sm border border-warn bg-warn-soft px-2 py-1.5 text-meta text-warn">
          预算执行已在全局关闭：不会返回 429 或告警，但用量仍会继续计数。
        </p>
      ) : null}
      {data.items.length ? (
        <BudgetTable data={data} scope={scope} />
      ) : (
        <BudgetEmpty scope={scope} />
      )}
      <BudgetFootnotes scope={scope} />
    </div>
  );
}

export function AiBudgetPanel({
  data,
  loading,
  error,
  onRetry,
  scope,
  period,
  onScope,
  onPeriod,
}: {
  data: AiUsageData | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  scope: BudgetScope;
  period: 'day' | 'month';
  onScope: (value: BudgetScope) => void;
  onPeriod: (value: 'day' | 'month') => void;
}) {
  const canExport = data !== undefined && !loading && data.items.length > 0;
  const meta = data ? budgetMeta(data, canExport) : '已配置预算的作用域';
  if (scope === 'workbench') {
    // 该范围下没有预算与限额：面板标题切「工作台用量」，不渲染预算列与全局提示条（02-ui §9.2）。
    return (
      <SectionPanel
        title="工作台用量"
        meta={data ? `${data.items.length} 个角色 · 周期 ${data.periodKey || '—'}` : '工作台用量'}
        actions={budgetScopeActions({ scope, period, onScope, onPeriod, canExport })}
      >
        {loading ? <LoadingState variant="line" label="正在读取工作台用量" /> : null}
        {error ? (
          <ErrorState compact title="工作台用量读取失败" error={error} onRetry={onRetry} />
        ) : null}
        {data ? (
          <WorkbenchUsageTable
            items={data.items}
            periodKey={data.periodKey}
            onGoWorkbench={() => window.location.assign('#/ai')}
          />
        ) : null}
      </SectionPanel>
    );
  }
  return (
    <SectionPanel
      title="预算与限额"
      meta={meta}
      actions={budgetScopeActions({ scope, period, onScope, onPeriod, canExport })}
    >
      {loading ? <LoadingState variant="line" label="正在读取预算用量" /> : null}
      {error ? (
        <ErrorState compact title="预算用量读取失败" error={error} onRetry={onRetry} />
      ) : null}
      {data ? <BudgetContent data={data} scope={scope} /> : null}
    </SectionPanel>
  );
}
