import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusLamp, type LampStatus } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import { cn } from '@/lib/utils';
import {
  AI_TARGET_ISSUE_TEXT,
  aiTargetStatus,
  aiTargetViewOf,
  aiTypeShort,
  targetKeyOf,
  type AiTargetForm,
  type AiTargetResolution,
} from './ai-aggregate-model';
import { isTargetRangeInvalid } from './ai-target-row-model';

export const PRIORITY_ERROR = '优先级需为 1–100 的整数';
export const WEIGHT_ERROR = '权重需为 1–100 的整数';

/** 行网格模板：列头与行共用，主备 5 列、常规 7 列（≥1200 单行）。 */
export const AI_TARGET_GRID_ORDERED = 'xl:grid-cols-[40px_minmax(0,1fr)_90px_120px_auto]';
export const AI_TARGET_GRID_GROUPED = 'xl:grid-cols-[40px_minmax(0,1fr)_90px_84px_84px_120px_auto]';

const TONE_LAMP: Record<'success' | 'warn' | 'danger' | 'muted', LampStatus> = {
  success: 'ok',
  warn: 'warn',
  danger: 'error',
  muted: 'idle',
};

function resourceName(resolution: AiTargetResolution): string {
  return resolution.resource?.name || '未知资源';
}

/** 无障碍对象名：「{对外名}，{资源名} {上游模型名}」，上游名恒包含。 */
function ariaTarget(resolution: AiTargetResolution): string {
  const mapping = resolution.target.mapping.trim() || '—';
  return `${mapping}，${resourceName(resolution)} ${resolution.target.model}`;
}

function TargetIdentity({
  resolution,
  showMapping,
}: {
  resolution: AiTargetResolution;
  showMapping: boolean;
}) {
  const mapping = resolution.target.mapping.trim();
  const upstream = resolution.target.model;
  const upstreamDiffers = upstream !== mapping;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {showMapping ? (
        <>
          <span
            className="line-clamp-2 break-all font-mono text-body text-text"
            title={mapping || '—'}
          >
            {mapping || '—'}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted">
            <span className="truncate" title={resourceName(resolution)}>
              {resourceName(resolution)}
            </span>
            {upstreamDiffers ? (
              <>
                <span aria-hidden>·</span>
                <span className="truncate font-mono" title={upstream}>
                  {upstream}
                </span>
              </>
            ) : null}
          </span>
        </>
      ) : (
        <>
          <span
            className="truncate text-body font-medium text-text"
            title={resourceName(resolution)}
          >
            {resourceName(resolution)}
          </span>
          {upstreamDiffers ? (
            <span className="truncate font-mono text-meta text-muted" title={upstream}>
              {upstream}
            </span>
          ) : null}
        </>
      )}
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
  className?: string;
}) {
  const errorId = invalid ? `${testId}-error` : undefined;
  return (
    <label className={cn('flex min-w-0 flex-col gap-0.5', className)}>
      <span className="text-meta text-muted xl:sr-only">{label}</span>
      <Input
        data-testid={testId}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        aria-describedby={errorId}
        className="h-9 w-16 max-lg:h-11 text-center font-mono num xl:w-full"
        inputMode="numeric"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid ? (
        <span id={errorId} className="text-meta text-danger">
          {error}
        </span>
      ) : null}
    </label>
  );
}

function MoveButtons({
  keyId,
  name,
  first,
  last,
  onMove,
}: {
  keyId: string;
  name: string;
  first: boolean;
  last: boolean;
  onMove: (offset: number) => void;
}) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid={`ai-target-up-ordered-${keyId}`}
        aria-label={`上移目标 ${name}`}
        disabled={first}
        onClick={() => onMove(-1)}
      >
        <ArrowUp aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid={`ai-target-down-ordered-${keyId}`}
        aria-label={`下移目标 ${name}`}
        disabled={last}
        onClick={() => onMove(1)}
      >
        <ArrowDown aria-hidden className="size-3.5" />
      </Button>
    </>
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
  const name = ariaTarget(resolution);
  return (
    <div
      className={cn(
        'ml-auto flex items-center gap-1 justify-self-end xl:ml-0',
        view === 'ordered' ? 'xl:col-start-5' : 'xl:col-start-7',
      )}
    >
      {view === 'ordered' ? (
        <MoveButtons keyId={key} name={name} first={first} last={last} onMove={onMove} />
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
  mode: 'primary_backup' | 'regular';
  /** 是否渲染对外名主标题：主备恒显示，常规仅「需要处理」区显示。 */
  showMapping: boolean;
  showErrors: boolean;
  first: boolean;
  last: boolean;
  onPriority: (value: string) => void;
  onWeight: (value: string) => void;
  onMove: (offset: number) => void;
  onRemove: () => void;
}

function RangeFields({
  target,
  invalid,
  aria,
  showErrors,
  groupKey,
  onPriority,
  onWeight,
}: {
  target: AiTargetForm;
  invalid: boolean;
  aria: string;
  showErrors: boolean;
  groupKey: string;
  onPriority: (value: string) => void;
  onWeight: (value: string) => void;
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
        className="xl:col-start-4 xl:row-start-1"
      />
      <NumberField
        label="权重"
        value={target.weight}
        testId={`ai-weight-${groupKey}-${key}`}
        ariaLabel={`权重，${aria}`}
        disabled={invalid}
        invalid={isTargetRangeInvalid(target.weight) && (showErrors || target.weight !== '')}
        error={WEIGHT_ERROR}
        onChange={onWeight}
        className="xl:col-start-5 xl:row-start-1"
      />
    </>
  );
}

function RowFields({
  resolution,
  groupKey,
  mode,
  showErrors,
  first,
  last,
  onPriority,
  onWeight,
  onMove,
  onRemove,
}: Omit<AiTargetRowProps, 'index' | 'showMapping'>) {
  const target = resolution.target;
  const invalid = Boolean(resolution.issue);
  const aria = ariaTarget(resolution);
  const view = aiTargetViewOf(mode);
  return (
    <div className="col-span-3 flex min-w-0 flex-wrap items-end gap-2 xl:contents">
      <div className="xl:col-start-3 xl:row-start-1">
        <TypeBadge code={target.type} label={aiTypeShort(target.type)} />
      </div>
      {view === 'grouped' ? (
        <RangeFields
          target={target}
          invalid={invalid}
          aria={aria}
          showErrors={showErrors}
          groupKey={groupKey}
          onPriority={onPriority}
          onWeight={onWeight}
        />
      ) : null}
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

function StatusCell({
  resolution,
  view,
}: {
  resolution: AiTargetResolution;
  view: 'grouped' | 'ordered';
}) {
  return (
    <div
      className={cn(
        'justify-self-end xl:row-start-1 xl:justify-self-start',
        view === 'ordered' ? 'xl:col-start-4' : 'xl:col-start-6',
      )}
    >
      <RowStatus resolution={resolution} />
    </div>
  );
}

/** 目标行：视图由模式派生；主备 5 列（顺序/上下移），常规 7 列（优先级/权重）。 */
export function AiTargetRow({
  resolution,
  index,
  groupKey,
  mode,
  showMapping,
  showErrors,
  first,
  last,
  onPriority,
  onWeight,
  onMove,
  onRemove,
}: AiTargetRowProps) {
  const key = targetKeyOf(resolution.target);
  const invalid = Boolean(resolution.issue);
  const view = aiTargetViewOf(mode);
  return (
    <li
      data-testid={
        view === 'ordered' ? `ai-target-row-ordered-${key}` : `ai-target-row-${groupKey}-${key}`
      }
      className={cn(
        'relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 border-b border-border-soft px-3 py-2.5 last:border-b-0 hover:bg-surface-hover xl:items-center xl:px-4',
        view === 'ordered' ? AI_TARGET_GRID_ORDERED : AI_TARGET_GRID_GROUPED,
        invalid && 'bg-danger-soft/40',
      )}
    >
      {invalid ? <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-danger" /> : null}
      <span className="pt-0.5 font-mono text-meta text-muted num xl:col-start-1 xl:row-start-1 xl:pt-0">
        {index + 1}
      </span>
      <div className="min-w-0 xl:col-start-2 xl:row-start-1">
        <TargetIdentity resolution={resolution} showMapping={showMapping} />
      </div>
      <StatusCell resolution={resolution} view={view} />
      <RowFields
        resolution={resolution}
        groupKey={groupKey}
        mode={mode}
        showErrors={showErrors}
        first={first}
        last={last}
        onPriority={onPriority}
        onWeight={onWeight}
        onMove={onMove}
        onRemove={onRemove}
      />
    </li>
  );
}
