import * as React from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { checkCategory, checkStatusLabel, type CheckOutcome } from './check-model';

const NAME_PREVIEW = 5;
const NAME_LIMIT = 50;

function toneClasses(outcome: CheckOutcome): string {
  if (outcome.recovered) return 'border-success/40 bg-success-soft/70';
  if (outcome.status === 'bad') return 'border-danger/40 bg-danger-soft/50';
  if (outcome.status === 'warn') return 'border-warn/40 bg-warn-soft';
  return 'border-info/30 bg-info-soft';
}

function fixedNote(outcome: CheckOutcome): string {
  if (outcome.recovered) return '上游已恢复，工具缓存已更新。';
  if (outcome.status === 'bad') return '本次未更新工具缓存，旧工具开关保留。';
  if (outcome.status === 'warn') return '工具列表不完整，未计算删除、未清理开关；旧缓存继续生效。';
  return '';
}

function DiffNames({ names, tone }: { names: string[]; tone: 'info' | 'warn' }) {
  const [expanded, setExpanded] = React.useState(false);
  if (!names.length) return null;
  const shown = expanded ? names.slice(0, NAME_LIMIT) : names.slice(0, NAME_PREVIEW);
  return (
    <div className="mt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {shown.map((name) => (
          <span key={name} className="break-all font-mono text-meta text-text-soft">
            {name}
          </span>
        ))}
        {names.length > NAME_PREVIEW ? (
          <button
            type="button"
            className="inline-flex min-h-10 items-center gap-1 text-meta text-accent hover:underline"
            aria-expanded={expanded}
            onClick={(event) => {
              event.stopPropagation();
              setExpanded((value) => !value);
            }}
          >
            {expanded ? '收起' : '展开全部'}
            <ChevronDown
              aria-hidden
              className={`size-3 transition-transform ${expanded ? 'rotate-180' : ''}`}
            />
          </button>
        ) : null}
        {expanded && names.length > NAME_LIMIT ? (
          <span className={`text-meta ${tone === 'warn' ? 'text-warn' : 'text-info'}`}>
            等 {names.length} 个
          </span>
        ) : null}
      </div>
    </div>
  );
}

interface FeedbackBodyProps {
  outcome: CheckOutcome;
  title: string;
  note: string;
  category: string;
  added: string[];
  removed: string[];
  onDismiss: () => void;
}

function renderFeedbackBody(props: FeedbackBodyProps) {
  return (
    <div className="flex items-start gap-2">
      {props.outcome.status === 'bad' ? (
        <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />
      ) : (
        <CheckCircle2 aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
      )}
      <div className="min-w-0 flex-1">
        <p className="font-medium text-text">{props.title}</p>
        {props.category ? <p className="text-text-soft">错误类别：{props.category}</p> : null}
        {props.note ? <p className="text-text-soft">{props.note}</p> : null}
        {props.added.length ? (
          <div className="mt-1">
            <p className="text-info">新增 {props.added.length} 个工具，默认关闭</p>
            <DiffNames names={props.added} tone="info" />
          </div>
        ) : null}
        {props.removed.length ? (
          <div className="mt-1">
            <p className="text-warn">删除 {props.removed.length} 个工具，开关已清理</p>
            <DiffNames names={props.removed} tone="warn" />
          </div>
        ) : null}
        {props.outcome.diff ? (
          <p className="mt-1 text-muted">
            当前工具总数 {props.outcome.diff.toolCount ?? props.outcome.toolCount}
          </p>
        ) : null}
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="关闭检查结果"
        className="shrink-0 max-lg:size-10"
        onClick={(event) => {
          event.stopPropagation();
          props.onDismiss();
        }}
      >
        <X aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

export function CheckFeedbackPanel({
  outcome,
  onDismiss,
}: {
  outcome: CheckOutcome;
  onDismiss: () => void;
}) {
  const category = checkCategory(outcome.errorCode);
  const note = fixedNote(outcome);
  const added = outcome.diff?.added ?? [];
  const removed = outcome.diff?.removed ?? [];
  const title =
    outcome.status === 'on' && !outcome.recovered && (added.length || removed.length)
      ? '工具已更新'
      : checkStatusLabel(outcome.status, outcome.recovered);
  return (
    <div
      role="status"
      aria-live="polite"
      className={`mt-2 rounded-sm border px-2.5 py-2 text-meta ${toneClasses(outcome)}`}
      data-testid={`check-feedback-${outcome.key}`}
    >
      {renderFeedbackBody({ outcome, title, note, category, added, removed, onDismiss })}
    </div>
  );
}

/** 紧凑卡只显示一行摘要，按钮仍收在“更多”；不插入大面板。 */
export function CompactCheckFeedback({ outcome }: { outcome: CheckOutcome }) {
  const category = checkCategory(outcome.errorCode);
  if (outcome.recovered) return <p className="mt-1 text-meta text-success">已恢复</p>;
  if (outcome.status === 'bad') {
    return (
      <p className="mt-1 break-all text-meta text-danger" title={outcome.error || ''}>
        检查失败{category ? ` · ${category}` : ''}
      </p>
    );
  }
  if (outcome.status === 'warn') {
    return <p className="mt-1 text-meta text-warn">有警告{category ? ` · ${category}` : ''}</p>;
  }
  if (outcome.diff) {
    return (
      <p className="mt-1 text-meta text-info">
        新增 {outcome.diff.added.length} · 删除 {outcome.diff.removed.length}
      </p>
    );
  }
  return null;
}
