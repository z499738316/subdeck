/**
 * 工作台栏（批次 4，02-ui §6.8）：宽屏常驻右栏 / 窄屏抽屉共用两段占位；
 * 无触发器与产出实体（E4），没有「＋ 新建」，无可点元素。
 */
import * as React from 'react';

function RailSections(): React.ReactElement {
  return (
    <div className="space-y-6" data-testid="workbench-rail-content">
      <section aria-labelledby="rail-triggers-title">
        <h2 id="rail-triggers-title" className="text-sm font-medium text-text">
          触发器
        </h2>
        <p className="mt-1 text-meta text-muted">触发器将在后续版本提供</p>
      </section>
      <section aria-labelledby="rail-outputs-title">
        <h2 id="rail-outputs-title" className="text-sm font-medium text-text">
          产出
        </h2>
        <p className="mt-1 text-meta text-muted">产出将在后续版本提供</p>
      </section>
    </div>
  );
}

export interface WorkbenchRailProps {
  /** ≥1200 常驻形态。 */
  variant: 'rail' | 'drawer-content';
}

export function WorkbenchRail({ variant }: WorkbenchRailProps): React.ReactElement {
  if (variant === 'rail') {
    return (
      <aside
        className="hidden w-[var(--layout-workbench-rail)] shrink-0 xl:block"
        aria-label="工作台"
        data-testid="workbench-rail"
      >
        <div className="rounded-md border border-border bg-surface-raised p-4">
          <RailSections />
        </div>
      </aside>
    );
  }
  return <RailSections />;
}
