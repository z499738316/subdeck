import { cn } from '@/lib/utils';

export type LampStatus = 'ok' | 'warn' | 'error' | 'idle' | 'busy';

const toneClass: Record<LampStatus, string> = {
  ok: 'bg-success',
  warn: 'bg-warn',
  error: 'bg-danger',
  idle: 'bg-dim',
  busy: 'bg-info',
};

const defaultLabel: Record<LampStatus, string> = {
  ok: '正常',
  warn: '注意',
  error: '异常',
  idle: '空闲',
  busy: '进行中',
};

export function StatusLamp({
  status,
  label,
  detail,
  className,
  detailClassName,
}: {
  status: LampStatus;
  label?: string;
  detail?: string;
  className?: string;
  /** 次要说明（长模型名等）的额外类名；窄屏场景头可收缩隐藏，保留 `title`。 */
  detailClassName?: string;
}) {
  const text = label ?? defaultLabel[status];
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-meta text-text-soft', className)}
      title={detail}
    >
      <span
        aria-hidden
        className={cn(
          'inline-block size-2 rounded-[1px]',
          toneClass[status],
          status === 'busy' && 'animate-pulse',
        )}
      />
      <span>{text}</span>
      {detail ? <span className={cn('text-dim', detailClassName)}>· {detail}</span> : null}
    </span>
  );
}

export function statusFromString(value: string | null | undefined): LampStatus {
  if (!value) return 'idle';
  if (
    ['ok', 'on', 'online', 'success', 'passed', 'enable', 'enabled', 'healthy', 'green'].includes(
      value,
    )
  )
    return 'ok';
  if (['warn', 'warning', 'attention', 'suspect', 'cooling', 'expired'].includes(value))
    return 'warn';
  if (['error', 'offline', 'failed', 'fail', 'disabled', 'revoked', 'red'].includes(value))
    return 'error';
  if (['running', 'busy', 'checking', 'pending', 'unknown', 'unchecked'].includes(value))
    return 'busy';
  return 'idle';
}
