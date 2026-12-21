import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, type LucideIcon } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * 统一卡片骨架（2026-11-30 界面批）：资源/订阅/MCP/聚合卡唯一外框与 6 个固定槽位。
 * 顺序固定 head → identity → desc → facts → meta → actions；类型只决定槽位内容。
 * 总高由槽位相加得出：<720 为 340，≥720 为 356（见 tokens.css）。
 */
export interface CardShellProps {
  children: ReactNode;
  /** article 可访问名（含对象名称）。 */
  label: string;
  testId: string;
  kind: string;
  className?: string;
  style?: CSSProperties;
  container?: boolean;
}

export function CardShell({
  children,
  label,
  testId,
  kind,
  className,
  style,
  /* container 保留在 props 以兼容调用；卡片始终作为容器查询容器（数据格窄容器降 padding）。 */
}: CardShellProps) {
  return (
    <article
      aria-label={label}
      className={cn(
        'sd-card sd-card-paper @container',
        'rounded-md border border-border-soft hover:border-border-control',
        className,
      )}
      style={style}
      data-testid={testId}
      data-kind={kind}
    >
      {children}
    </article>
  );
}

/** ① 头部（44）：左侧徽标（≤2，超出裁掉），右侧启停开关 40×40 命中区。 */
export function CardHead({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  return (
    <div
      data-slot="head"
      className="flex h-[var(--sd-card-head-h)] shrink-0 items-center justify-between gap-2"
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">{left}</span>
      {right ? (
        <span className="flex size-10 shrink-0 items-center justify-center">{right}</span>
      ) : null}
    </div>
  );
}

/** ② 标题：单行截断，title 保留全文；标题列 min-w-0 flex-1 让位右侧可选插槽。 */
export function CardTitle({ children, title }: { children: ReactNode; title: string }) {
  return (
    <h2
      className="min-w-0 flex-1 truncate text-title-sm font-semibold leading-6 text-text"
      title={title}
    >
      {children}
    </h2>
  );
}

/** ② 路径/公开地址：单行等宽截断。 */
export function CardPath({ children, title }: { children: ReactNode; title: string }) {
  return (
    <p className="truncate font-mono text-meta leading-[18px] text-muted" title={title}>
      {children}
    </p>
  );
}

/** ② 标识行（44）：图标 40 + 标题 24 + 路径 18，纵向 gap 2；action 为标题行右侧可选插槽（插件卡铅笔），默认不渲染。 */
export function CardIdentity({
  icon,
  title,
  path,
  pathTitle,
  action,
}: {
  icon: ReactNode;
  title: string;
  path: string;
  pathTitle?: string;
  action?: ReactNode;
}) {
  return (
    <div
      data-slot="identity"
      className="flex h-[var(--sd-card-identity-h)] min-w-0 items-start gap-3"
    >
      {icon}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1">
          <CardTitle title={title}>{title}</CardTitle>
          {action ? <span className="shrink-0">{action}</span> : null}
        </div>
        <CardPath title={pathTitle ?? path}>{path}</CardPath>
      </div>
    </div>
  );
}

/** ③ 描述/错误：固定 2 行槽位，错误挤占本槽。 */
export function CardDesc({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div data-slot="desc" className="sd-card-desc text-body text-muted" title={title}>
      {children}
    </div>
  );
}

/** ③ 双行描述槽：2 行网格（每行 24px），缺行保留空行，每行独立截断。 */
export function CardDescLines({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div
      data-slot="desc"
      className="grid h-[var(--sd-card-desc-h)] grid-rows-2 overflow-hidden text-body leading-6 text-muted [&>*]:min-w-0 [&>*]:truncate"
      title={title}
    >
      {children}
    </div>
  );
}

/** ⑤ 元信息：单行 28，状态 chip + 说明，超出截断。 */
export function CardMeta({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div data-slot="meta" className="sd-card-meta text-meta text-muted" title={title}>
      {children}
    </div>
  );
}

/**
 * 卡片操作统一为 icon-only：`icon-sm`（390 命中区 40px）、图标 4、可访问名必填。
 * 左槽内容操作用 ghost；右槽编辑/管理用 secondary；删除用 danger。
 */
export interface CardIconActionProps extends Omit<
  ButtonProps,
  'children' | 'size' | 'variant' | 'aria-label' | 'title'
> {
  /** 可访问名，含对象名；同时作为 title 默认值。 */
  label: string;
  icon: LucideIcon;
  hint?: string;
  to?: string;
  /** 透传给 Link 的 router state（列表页编辑链接写入 state.from）。 */
  state?: object;
  variant?: ButtonProps['variant'];
  danger?: boolean;
  testId?: string;
}

export function CardIconAction({
  label,
  icon: Icon,
  hint,
  to,
  state,
  variant,
  danger,
  testId,
  loading,
  disabled,
  ...props
}: CardIconActionProps) {
  const actionVariant = danger ? 'danger-outline' : variant || 'ghost';
  const content = loading ? (
    <Loader2 aria-hidden className="size-4 animate-spin" />
  ) : (
    <Icon aria-hidden className="size-4" />
  );
  const shared = {
    size: 'icon' as const,
    variant: actionVariant,
    'aria-label': label,
    title: hint || label,
    'data-testid': testId,
  };
  if (to) {
    return (
      <Button asChild {...shared} {...props}>
        <Link to={to} state={state}>
          {content}
        </Link>
      </Button>
    );
  }
  return (
    <Button {...shared} {...props} disabled={disabled || loading} aria-busy={loading || undefined}>
      {content}
    </Button>
  );
}

/** ⑥ 操作区：左内容操作、右管理操作（删除、编辑），不换行。 */
export function CardActions({
  left,
  right,
  testId,
}: {
  left: ReactNode;
  right: ReactNode;
  testId?: string;
}) {
  return (
    <div data-slot="actions" className="sd-card-actions" data-testid={testId}>
      <div className="sd-card-actions-left">{left}</div>
      <div className="sd-card-actions-right">{right}</div>
    </div>
  );
}

/** 卡片骨架：严格 6 个槽位，与真实卡同列、同高，数据到达不跳版。 */
export function CardSkeleton() {
  return (
    <div
      aria-hidden
      className="sd-card rounded-md border border-border-soft"
      data-testid="card-skeleton"
    >
      <div className="flex h-[var(--sd-card-head-h)] items-center justify-between">
        <span className="sd-skeleton h-5 w-24 rounded-xs bg-surface-active" />
        <span className="sd-skeleton size-10 rounded-full bg-surface-active" />
      </div>
      <div className="flex h-[var(--sd-card-identity-h)] items-start gap-3">
        <span className="sd-skeleton size-10 rounded-md bg-surface-active" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="sd-skeleton h-4 w-1/2 rounded-xs bg-surface-active" />
          <span className="sd-skeleton h-3 w-2/3 rounded-xs bg-surface-active" />
        </div>
      </div>
      <div className="sd-card-desc flex flex-col gap-0.5">
        <span className="sd-skeleton h-3 w-full rounded-xs bg-surface-active" />
        <span className="sd-skeleton h-3 w-4/5 rounded-xs bg-surface-active" />
      </div>
      <div className="sd-card-facts">
        <span className="sd-skeleton rounded-xs bg-surface-active" />
        <span className="sd-skeleton rounded-xs bg-surface-active" />
        <span className="sd-skeleton rounded-xs bg-surface-active" />
      </div>
      <div className="sd-card-meta">
        <span className="sd-skeleton h-5 w-16 rounded-xs bg-surface-active" />
      </div>
      <div className="sd-card-actions">
        <span className="sd-skeleton h-8 w-20 rounded-sm bg-surface-active" />
        <span className="sd-skeleton h-8 w-24 rounded-sm bg-surface-active" />
      </div>
    </div>
  );
}
