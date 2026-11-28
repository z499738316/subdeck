import { ArrowDown, ArrowUp, Link2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusLamp, type LampStatus } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import { cn } from '@/lib/utils';
import {
  AI_TARGET_ISSUE_TEXT,
  aiTargetStatus,
  aiTypeShort,
  targetKeyOf,
  type AiTargetForm,
  type AiTargetResolution,
} from './ai-aggregate-model';

export const PRIORITY_ERROR = '优先级需为 1–100 的整数';
export const WEIGHT_ERROR = '权重需为 1–100 的整数';

export function isTargetRangeInvalid(value: string): boolean {
  const number = Number(value);
  return !(Number.isInteger(number) && number >= 1 && number <= 100);
}

const TONE_LAMP: Record<'success' | 'warn' | 'danger' | 'muted', LampStatus> = {
  success: 'ok',
  warn: 'warn',
  danger: 'error',
  muted: 'idle',
};

function resourceName(resolution: AiTargetResolution): string {
  return resolution.resource?.name || '未知资源';
}

function ariaTarget(resolution: AiTargetResolution, duplicate: boolean, groupKey: string): string {
  const label = `${resourceName(resolution)} ${resolution.target.model} ${aiTypeShort(resolution.target.type)}`;
  return duplicate ? `${label}，对外名 ${groupKey}` : label;
}

function TargetIdentity({
  resolution,
  duplicate,
  view,
}: {
  resolution: AiTargetResolution;
  duplicate: boolean;
  view: 'grouped' | 'ordered';
}) {
  const mappings = resolution.row?.mappings || [];
  const visible = mappings.slice(0, 3);
  const title = mappings.join('、');
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-body font-medium text-text" title={resourceName(resolution)}>
        {resourceName(resolution)}
      </span>
      <span className="truncate font-mono text-meta text-muted" title={resolution.target.model}>
        {resolution.target.model}
      </span>
      {view === 'ordered' && mappings.length ? (
        <span className="truncate font-mono text-meta text-dim" title={title}>
          {visible.join('、')}
          {mappings.length > 3 ? ` +${mappings.length - 3}` : ''}
        </span>
      ) : null}
      {duplicate ? (
        <span
          className="inline-flex items-center gap-1 text-meta text-muted"
          title="优先级与权重在多个对外名下同步"
        >
          <Link2 aria-hidden className="size-3" />
          同一目标
        </span>
      ) : null}
      {resolution.issue ? (
        <span className="text-meta text-danger">{AI_TARGET_ISSUE_TEXT[resolution.issue]}</span>
      ) : null}
    </div>
  );
}

function RowStatus({ resolution }: { resolution: AiTargetResolution }) {
  const status = aiTargetStatus(resolution);
  const reason = resolution.issue ? AI_TARGET_ISSUE_TEXT[resolution.issue] : undefined;
  return (
    <StatusLamp
      status={TONE_LAMP[status.tone]}
      label={status.text}
      detail={reason}
      className="shrink-0"
      detailClassName="hidden xl:inline"
    />
  );
}

function NumberField({
  label,
  value,
  testId,
  ariaLabel,
  disabled,
  invalid,
  error,
  onChange,
  onCommit,
  className,
}: {
  label: string;
  value: string;
  testId: string;
  ariaLabel: string;
  disabled: boolean;
  invalid: boolean;
  error: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  className?: string;
}) {
  return (
    <label className={cn('flex min-w-0 flex-col gap-0.5', className)}>
      <span className="text-meta text-muted xl:sr-only">{label}</span>
      <Input
        data-testid={testId}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        className="h-9 w-16 max-lg:h-11 text-center font-mono num xl:w-full"
        inputMode="numeric"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onCommit}
      />
      {invalid ? <span className="text-meta text-danger">{error}</span> : null}
    </label>
  );
}

function RowActions({
  resolution,
  groupKey,
  view,
  first,
  last,
  onMove,
  onRemove,
}: {
  resolution: AiTargetResolution;
  groupKey: string;
  view: 'grouped' | 'ordered';
  first: boolean;
  last: boolean;
  onMove: (offset: number) => void;
  onRemove: () => void;
}) {
  const key = targetKeyOf(resolution.target);
  const name = `${resourceName(resolution)} ${resolution.target.model}`;
  return (
    <div className="flex items-center gap-1 justify-self-end">
      {view === 'ordered' ? (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid={`ai-target-up-ordered-${key}`}
            aria-label={`上移目标 ${name}`}
            disabled={first}
            onClick={() => onMove(-1)}
          >
            <ArrowUp aria-hidden className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid={`ai-target-down-ordered-${key}`}
            aria-label={`下移目标 ${name}`}
            disabled={last}
            onClick={() => onMove(1)}
          >
            <ArrowDown aria-hidden className="size-3.5" />
          </Button>
        </>
      ) : null}
      <Button
        variant="danger-outline"
        size="icon-sm"
        data-testid={`ai-target-remove-${groupKey}-${key}`}
        aria-label={`移除目标 ${name}`}
        onClick={onRemove}
      >
        <Trash2 aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

export interface AiTargetRowProps {
  resolution: AiTargetResolution;
  index: number;
  groupKey: string;
  view: 'grouped' | 'ordered';
  mode: 'primary_backup' | 'regular';
  duplicate: boolean;
  showErrors: boolean;
  first: boolean;
  last: boolean;
  onPriority: (value: string) => void;
  onWeight: (value: string) => void;
  onCommit: () => void;
  onMove: (offset: number) => void;
  onRemove: () => void;
}

function RangeFields({
  target,
  invalid,
  aria,
  showErrors,
  groupKey,
  mode,
  onPriority,
  onWeight,
  onCommit,
}: {
  target: AiTargetForm;
  invalid: boolean;
  aria: string;
  showErrors: boolean;
  groupKey: string;
  mode: 'primary_backup' | 'regular';
  onPriority: (value: string) => void;
  onWeight: (value: string) => void;
  onCommit: () => void;
}) {
  const key = targetKeyOf(target);
  return (
    <>
      <NumberField
        label="优先级"
        value={target.priority}
        testId={`ai-priority-${groupKey}-${key}`}
        ariaLabel={`优先级，${aria}`}
        disabled={invalid}
        invalid={isTargetRangeInvalid(target.priority) && (showErrors || target.priority !== '')}
        error={PRIORITY_ERROR}
        onChange={onPriority}
        onCommit={onCommit}
        className="xl:col-start-4 xl:row-start-1"
      />
      {mode === 'regular' ? (
        <NumberField
          label="权重"
          value={target.weight}
          testId={`ai-weight-${groupKey}-${key}`}
          ariaLabel={`权重，${aria}`}
          disabled={invalid}
          invalid={isTargetRangeInvalid(target.weight) && (showErrors || target.weight !== '')}
          error={WEIGHT_ERROR}
          onChange={onWeight}
          onCommit={onCommit}
          className="xl:col-start-5 xl:row-start-1"
        />
      ) : null}
    </>
  );
}

function RowFields({
  resolution,
  groupKey,
  view,
  mode,
  duplicate,
  showErrors,
  first,
  last,
  onPriority,
  onWeight,
  onCommit,
  onMove,
  onRemove,
}: Omit<AiTargetRowProps, 'index'>) {
  const target = resolution.target;
  const invalid = Boolean(resolution.issue);
  const aria = ariaTarget(resolution, duplicate, groupKey);
  return (
    <div className="col-span-3 flex min-w-0 flex-wrap items-end gap-2 xl:contents">
      <div className="xl:col-start-3 xl:row-start-1">
        <TypeBadge code={target.type} label={aiTypeShort(target.type)} />
      </div>
      <RangeFields
        target={target}
        invalid={invalid}
        aria={aria}
        showErrors={showErrors}
        groupKey={groupKey}
        mode={mode}
        onPriority={onPriority}
        onWeight={onWeight}
        onCommit={onCommit}
      />
      <RowActions
        resolution={resolution}
        groupKey={groupKey}
        view={view}
        first={first}
        last={last}
        onMove={onMove}
        onRemove={onRemove}
      />
    </div>
  );
}

/** 目标行：分组/顺序视图共用；≥1200 单行，<1200 换行，<900 卡片行。 */
export function AiTargetRow({
  resolution,
  index,
  groupKey,
  view,
  mode,
  duplicate,
  showErrors,
  first,
  last,
  onPriority,
  onWeight,
  onCommit,
  onMove,
  onRemove,
}: AiTargetRowProps) {
  const key = targetKeyOf(resolution.target);
  const invalid = Boolean(resolution.issue);
  return (
    <li
      data-testid={`ai-target-row-${groupKey}-${key}`}
      className={cn(
        'relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 border-b border-border-soft px-3 py-2.5 last:border-b-0 hover:bg-surface-hover xl:grid-cols-[40px_minmax(0,1fr)_90px_84px_84px_120px_auto] xl:items-center xl:px-4',
        invalid && 'bg-danger-soft/40',
      )}
    >
      {invalid ? <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-danger" /> : null}
      <span className="pt-0.5 font-mono text-meta text-muted num xl:col-start-1 xl:row-start-1 xl:pt-0">
        {index + 1}
      </span>
      <div className="min-w-0 xl:col-start-2 xl:row-start-1">
        <TargetIdentity resolution={resolution} duplicate={duplicate} view={view} />
      </div>
      <div className="justify-self-end xl:col-start-6 xl:row-start-1">
        <RowStatus resolution={resolution} />
      </div>
      <RowFields
        resolution={resolution}
        groupKey={groupKey}
        view={view}
        mode={mode}
        duplicate={duplicate}
        showErrors={showErrors}
        first={first}
        last={last}
        onPriority={onPriority}
        onWeight={onWeight}
        onCommit={onCommit}
        onMove={onMove}
        onRemove={onRemove}
      />
    </li>
  );
}
