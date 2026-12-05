import type { AggregateKind } from '@/pages/aggregates/aggregate-types';
import { AGGREGATE_KINDS, KIND_DESCRIPTIONS, KIND_LABELS } from './aggregate-model';
import { cn } from '@/lib/utils';

export function AggregateKindPicker({
  kind,
  onChange,
  onMcp,
  locked,
}: {
  kind: AggregateKind;
  onChange: (kind: AggregateKind) => void;
  onMcp: () => void;
  locked?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="聚合类型"
      className="flex gap-1.5 overflow-x-auto lg:w-[200px] lg:shrink-0 lg:flex-col lg:overflow-visible"
    >
      {AGGREGATE_KINDS.map((value) => {
        const active = kind === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={locked}
            onClick={() => onChange(value)}
            className={cn(
              'flex min-h-10 shrink-0 flex-col items-start gap-0.5 rounded-sm border px-3 py-1.5 text-left',
              active
                ? 'border-accent-border bg-accent-soft text-text'
                : 'border-border bg-surface text-muted hover:border-border-control hover:text-text',
              locked && !active && 'opacity-60',
              locked && 'cursor-not-allowed',
            )}
          >
            <span className="text-label font-semibold">{KIND_LABELS[value]}</span>
            <span className="hidden text-meta text-dim lg:block">{KIND_DESCRIPTIONS[value]}</span>
          </button>
        );
      })}
      <button
        type="button"
        onClick={onMcp}
        className="flex min-h-10 shrink-0 flex-col items-start gap-0.5 rounded-sm border border-border bg-surface px-3 py-1.5 text-left text-muted hover:border-border-control hover:text-text"
      >
        <span className="text-label font-semibold">MCP 聚合</span>
        <span className="hidden text-meta text-dim lg:block">
          成员、工具与 Token 在 MCP 编辑器中配置。
        </span>
      </button>
    </div>
  );
}
