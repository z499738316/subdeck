import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { LampStatus } from '@/components/common/status-lamp';
import { cn } from '@/lib/utils';

/** 保存状态：页头与 Sheet 保存条共用同一视图模型。 */
export interface ResourceEditorSaveState {
  status: LampStatus;
  label: string;
  title?: string;
  testId?: string;
}

export interface ResourceEditorSaveAction {
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  title?: string;
  label?: string;
  testId?: string;
}

const SAVE_TONE: Record<LampStatus, string> = {
  ok: 'text-muted',
  warn: 'text-warn',
  error: 'text-danger',
  busy: 'text-muted',
  idle: 'text-muted',
};

export function ResourceSaveState({
  state,
  className,
}: {
  state: ResourceEditorSaveState;
  className?: string;
}) {
  return (
    <span
      role="status"
      aria-live="polite"
      data-testid={state.testId}
      title={state.title}
      className={cn('text-meta', SAVE_TONE[state.status], className)}
    >
      {state.label}
    </span>
  );
}

function BackLink({
  to,
  label,
  onClick,
}: {
  to: string;
  label: string;
  onClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <Button asChild variant="ghost" size="sm" className="h-10 w-10 px-0">
      <Link to={to} aria-label={label} data-testid="action-back" onClick={onClick}>
        <ArrowLeft aria-hidden className="size-4" />
        <span className="max-lg:sr-only">返回</span>
      </Link>
    </Button>
  );
}

function saveButton(save?: ResourceEditorSaveAction) {
  if (!save) return null;
  return (
    <Button
      variant="primary"
      size="lg"
      className="h-11 max-lg:h-11"
      loading={save.loading}
      disabled={save.disabled}
      title={save.title}
      onClick={save.onClick}
      data-testid={save.testId ?? 'action-save-resource'}
    >
      <Save aria-hidden className="size-4" />
      {save.label ?? '保存'}
    </Button>
  );
}

/** 主操作：保存 + 更多。390 与标题同排；≥900 贴右。 */
function PrimaryActions({ save, more }: { save?: ResourceEditorSaveAction; more?: ReactNode }) {
  if (!save && !more) return null;
  return (
    <div className="order-2 ml-auto flex shrink-0 items-center gap-1.5 lg:order-3">
      {saveButton(save)}
      {more}
    </div>
  );
}

/** 次操作：徽标/状态/保存状态/脏标记/启用/复制。390 独占一行，≥900 与标题同排。 */
function SecondaryActions({
  badges,
  status,
  saveState,
  dirty,
  enabled,
  actions,
}: {
  badges?: ReactNode;
  status?: ReactNode;
  saveState?: ResourceEditorSaveState;
  dirty?: ReactNode;
  enabled?: ReactNode;
  actions?: ReactNode;
}) {
  if (!badges && !status && !saveState && !dirty && !enabled && !actions) return null;
  return (
    <div className="order-3 flex min-w-0 flex-wrap items-center gap-2 [&>*]:shrink-0 max-lg:min-h-10 max-lg:w-full max-lg:flex-nowrap max-lg:justify-start max-lg:overflow-x-auto max-lg:overflow-y-hidden lg:order-2">
      {badges}
      {status}
      {saveState ? <ResourceSaveState state={saveState} /> : null}
      {dirty}
      {enabled}
      {actions}
    </div>
  );
}

function HeaderTitle({ title, titleTestId }: { title?: ReactNode; titleTestId?: string }) {
  if (!title) return null;
  return (
    <h1
      data-testid={titleTestId}
      title={typeof title === 'string' ? title : undefined}
      className="order-1 min-w-0 flex-1 truncate text-title-lg font-semibold text-text lg:max-w-[520px]"
    >
      {title}
    </h1>
  );
}

/**
 * 1b 统一编辑器页头（02-ui §3.1.1）：返回/标题/类型/状态/脏标记/能力槽位/保存/更多。
 * 保存入口唯一：页面在页头，Sheet 在页脚保存条；不再有第二种页头或第二个保存条。
 */
export interface ResourceEditorHeaderProps {
  variant?: 'page' | 'sheet';
  testId?: string;
  backTo?: string;
  backLabel?: string;
  /** 有合法来路时由页面 preventDefault() 并走 history 返回（02-ui §4.3 / R1）；`backTo` 仍是静态 fallback。 */
  onBack?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
  /** 页面必填；Sheet 变体省略（标题由 DialogHeader 提供）。 */
  title?: ReactNode;
  titleTestId?: string;
  /** 标题前的类型图标座（装饰，名称由标题承担）。 */
  titleIcon?: ReactNode;
  badges?: ReactNode;
  status?: ReactNode;
  saveState?: ResourceEditorSaveState;
  dirty?: ReactNode;
  summary?: string;
  /** 能力槽位：有启用字段的类型传入开关；订阅 Sheet 不传。 */
  enabled?: ReactNode;
  /** 能力槽位：次要动作（如去聚合发布）。 */
  actions?: ReactNode;
  save?: ResourceEditorSaveAction;
  more?: ReactNode;
}

function HeaderSummary({ summary }: { summary?: string }) {
  if (!summary) return null;
  return (
    <p className="min-w-0 truncate text-meta text-muted" title={summary}>
      {summary}
    </p>
  );
}

function SheetHeader({
  testId,
  badges,
  status,
  saveState,
  dirty,
  summary,
}: Omit<ResourceEditorHeaderProps, 'variant' | 'title' | 'titleTestId'> & { testId: string }) {
  return (
    <div data-testid={testId} data-editor-header="sheet" className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {badges}
        {status}
        {saveState ? <ResourceSaveState state={saveState} /> : null}
        {dirty}
      </div>
      <HeaderSummary summary={summary} />
    </div>
  );
}

function PageHeader({
  testId,
  backTo,
  backLabel,
  onBack,
  title,
  titleTestId,
  titleIcon,
  badges,
  status,
  saveState,
  dirty,
  summary,
  enabled,
  actions,
  save,
  more,
}: ResourceEditorHeaderProps & { testId: string }) {
  return (
    <div
      data-testid={testId}
      data-editor-header="page"
      className="sticky top-0 z-[var(--z-sticky)] mb-4 flex min-h-16 min-w-0 flex-col justify-center gap-1 border-b border-border-soft bg-surface px-3 py-2 lg:px-4"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        {backTo ? (
          <div className="order-0 shrink-0">
            <BackLink to={backTo} label={backLabel ?? '返回'} onClick={onBack} />
          </div>
        ) : null}
        {titleIcon ? <div className="shrink-0">{titleIcon}</div> : null}
        <HeaderTitle title={title} titleTestId={titleTestId} />
        <PrimaryActions save={save} more={more} />
        <SecondaryActions
          badges={badges}
          status={status}
          saveState={saveState}
          dirty={dirty}
          enabled={enabled}
          actions={actions}
        />
      </div>
      <HeaderSummary summary={summary} />
    </div>
  );
}

export function ResourceEditorHeader(props: ResourceEditorHeaderProps) {
  const testId = props.testId ?? 'resource-editor-header';
  if (props.variant === 'sheet') return <SheetHeader {...props} testId={testId} />;
  return <PageHeader {...props} testId={testId} />;
}
