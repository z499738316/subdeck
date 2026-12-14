import type { CSSProperties } from 'react';

export type HostBarTone = 'cpu' | 'mem' | 'disk';

const TONE_COLOR: Record<HostBarTone, string> = {
  cpu: 'var(--color-accent)',
  mem: 'var(--color-chart-2)',
  disk: 'var(--color-chart-3)',
};

/** 块状进度条：8 高、块 4 / 隙 3；0% 只留轨道；aria-hidden + data-percent。 */
export function HostSegmentedBar({
  tone,
  percent,
  testId,
}: {
  tone: HostBarTone;
  percent: number | null;
  testId: string;
}) {
  const safe =
    percent === null || !Number.isFinite(percent) ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div
      aria-hidden
      data-testid={testId}
      data-percent={Math.round(safe)}
      style={{ '--bar-color': TONE_COLOR[tone] } as CSSProperties}
      className="host-bar"
    >
      {safe > 0 ? <i className="host-bar-fill" style={{ width: `${safe}%` }} /> : null}
    </div>
  );
}
