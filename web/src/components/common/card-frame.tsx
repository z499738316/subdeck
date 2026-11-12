import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * 2.4.0 统一卡片外框（02-ui §2）：资源/聚合/MCP 卡唯一的外框实现。
 * 固定高度、固定槽位、固定操作区；卡内内容按类型差异化，但不得撑高外框。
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
  container,
}: CardShellProps) {
  return (
    <article
      aria-label={label}
      className={cn(
        'sd-card sd-hover-line sd-card-paper',
        container && '@container',
        'rounded-lg border border-border-soft bg-surface shadow-panel hover:border-border-control',
        className,
      )}
      style={style}
      data-sd-spotlight="true"
      data-testid={testId}
      data-kind={kind}
    >
      {children}
    </article>
  );
}

/** ① 头部：左侧徽标（≤3，超出裁掉），右侧启停开关 40×40 命中区。 */
export function CardHead({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2">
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
    <p className="truncate font-mono text-meta text-text-soft" title={title}>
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
    <div
      className="flex h-[var(--sd-card-desc-h)] flex-col overflow-hidden text-body text-muted"
      title={title}
    >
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

/** 卡片骨架：与真实卡同列、同高，数据到达不跳版。 */
export function CardSkeleton() {
  return (
    <div
      aria-hidden
      className="h-[var(--sd-card-h)] rounded-lg border border-border-soft bg-surface shadow-panel"
    />
  );
}
