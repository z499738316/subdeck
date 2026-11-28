import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, type LucideIcon } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * 2.6.0 统一卡片外框 v2（02-ui §4.6）：资源/聚合/MCP 卡唯一的外框实现。
 * 自动高度 + 最小高 260/280、同行等高；顶光渐变 + shadow-card + hover 上浮。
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
  /* container 保留在 props 以兼容调用；卡片始终作为容器查询容器（CardFacts 2/3 列）。 */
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

/** ① 头部（44）：左侧徽标（≤2，超出裁掉），右侧启停开关 44×44 命中区。 */
export function CardHead({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center justify-between gap-2">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">{left}</span>
      {right ? (
        <span className="flex size-10 shrink-0 items-center justify-center">{right}</span>
      ) : null}
    </div>
  );
}

/** ② 标题：单行截断，title 保留全文。 */
export function CardTitle({ children, title }: { children: ReactNode; title: string }) {
  return (
    <h2 className="truncate text-title-sm font-semibold text-text" title={title}>
      {children}
    </h2>
  );
}

/** ③ 路径/公开地址：单行等宽截断。 */
export function CardPath({ children, title }: { children: ReactNode; title: string }) {
  return (
    <p className="truncate font-mono text-meta text-muted" title={title}>
      {children}
    </p>
  );
}

/** ④ 描述/错误：固定 2 行槽位，错误挤占本槽。 */
export function CardDesc({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div className="sd-card-desc text-body text-muted" title={title}>
      {children}
    </div>
  );
}

/** ④ 多行描述槽：每行独立截断（MCP 必显信息行 + 说明/错误行）。 */
export function CardDescLines({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div className="flex flex-col gap-0.5 overflow-hidden text-body text-muted" title={title}>
      {children}
    </div>
  );
}

/** ⑤ 元信息：单行，状态灯 + 统计，超出截断。 */
export function CardMeta({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div className="sd-card-meta text-meta text-muted" title={title}>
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
  variant?: ButtonProps['variant'];
  danger?: boolean;
  testId?: string;
}

export function CardIconAction({
  label,
  icon: Icon,
  hint,
  to,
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
        <Link to={to}>{content}</Link>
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
    <div className="sd-card-actions" data-testid={testId}>
      <div className="sd-card-actions-left">{left}</div>
      <div className="sd-card-actions-right">{right}</div>
    </div>
  );
}

/** 卡片骨架：与真实卡同列、同高（头/标题/两行/事实/操作条），数据到达不跳版。 */
export function CardSkeleton() {
  return (
    <div
      aria-hidden
      className="sd-card min-h-[var(--sd-card-min-h)] rounded-md border border-border-soft"
      data-testid="card-skeleton"
    >
      <div className="flex h-11 items-center justify-between">
        <span className="sd-skeleton h-5 w-16 rounded-xs bg-surface-active" />
        <span className="sd-skeleton size-10 rounded-full bg-surface-active" />
      </div>
      <div className="flex items-center gap-3">
        <span className="sd-skeleton size-10 rounded-md bg-surface-active" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="sd-skeleton h-4 w-1/2 rounded-xs bg-surface-active" />
          <span className="sd-skeleton h-3 w-2/3 rounded-xs bg-surface-active" />
        </div>
      </div>
      <span className="sd-skeleton h-3 w-full rounded-xs bg-surface-active" />
      <span className="sd-skeleton h-3 w-4/5 rounded-xs bg-surface-active" />
      <div className="sd-card-facts mt-auto">
        <span className="sd-skeleton h-8 rounded-xs bg-surface-active" />
        <span className="sd-skeleton h-8 rounded-xs bg-surface-active" />
        <span className="sd-skeleton h-8 rounded-xs bg-surface-active" />
      </div>
      <div className="sd-card-actions">
        <span className="sd-skeleton h-8 w-20 rounded-sm bg-surface-active" />
        <span className="sd-skeleton h-8 w-24 rounded-sm bg-surface-active" />
      </div>
    </div>
  );
}
