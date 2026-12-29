/**
 * 工作台栏（批次 3，02-ui §3.1/§4；Phase 3 批 3 替换产出占位）：触发器段 + 产出段
 * （真实列表，端点 19；＋ 新建 / 开关经提案 / 未开启说明）；≥1200 常驻 / <1200 抽屉内容共用。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { settingsApi } from '@/lib/api/settings';
import { TriggerSection, type TriggerPrefillAction } from './trigger-section';
import { OutputSection, type OutputPrefillAction } from './output-section';
import type { TriggerListItem } from './use-triggers';
import type { OutputListItem } from './use-outputs';

/** 总开关状态（与设置页共用 queryKeys.settings；读取失败不显示提示——宁可少说）。 */
function useSchedulerEnabled(): boolean | null {
  const query = useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => settingsApi.settings(signal),
    staleTime: 30_000,
  });
  const raw = (query.data?.data.settings as Record<string, unknown> | undefined)
    ?.aiTriggerSchedulerEnabled;
  return typeof raw === 'boolean' ? raw : null;
}

export interface WorkbenchRailProps {
  variant: 'rail' | 'drawer-content';
  /** 深链/抽屉打开详情；entry 为入口条目元素（焦点回归）。 */
  onOpenDetail?: (trigger: TriggerListItem, entry: HTMLElement | null) => void;
  /** 预填草稿（开关经提案 / ＋ 新建）。 */
  onPrefill?: (request: TriggerPrefillAction) => void;
  /** Phase 3 批 3：产出条目打开详情抽屉。 */
  onOpenOutput?: (output: OutputListItem, entry: HTMLElement | null) => void;
  /** Phase 3 批 3：产出预填（＋ 新建 / 开关去对话）。 */
  onOutputPrefill?: (request: OutputPrefillAction) => void;
}

function RailSections({
  onOpenDetail,
  onPrefill,
  onOpenOutput,
  onOutputPrefill,
}: {
  onOpenDetail?: (trigger: TriggerListItem, entry: HTMLElement | null) => void;
  onPrefill?: (request: TriggerPrefillAction) => void;
  onOpenOutput?: (output: OutputListItem, entry: HTMLElement | null) => void;
  onOutputPrefill?: (request: OutputPrefillAction) => void;
}): React.ReactElement {
  const schedulerEnabled = useSchedulerEnabled();
  const fallbackPrefill = React.useCallback(() => undefined, []);
  const fallbackDetail = React.useCallback(() => undefined, []);
  return (
    <div className="space-y-6" data-testid="workbench-rail-content">
      <TriggerSection
        schedulerEnabled={schedulerEnabled}
        variant="compact"
        onPrefill={onPrefill ?? fallbackPrefill}
        onOpenDetail={onOpenDetail ?? fallbackDetail}
      />
      <OutputSection
        schedulerEnabled={schedulerEnabled}
        onPrefill={onOutputPrefill ?? fallbackPrefill}
        onOpenDetail={onOpenOutput ?? fallbackDetail}
      />
    </div>
  );
}

export function WorkbenchRail({
  variant,
  onOpenDetail,
  onPrefill,
  onOpenOutput,
  onOutputPrefill,
}: WorkbenchRailProps): React.ReactElement {
  if (variant === 'rail') {
    return (
      <aside
        className="hidden w-[var(--layout-workbench-rail)] shrink-0 xl:block"
        aria-label="工作台"
        data-testid="workbench-rail"
      >
        <div className="rounded-md border border-border bg-surface-raised p-4">
          <RailSections
            onOpenDetail={onOpenDetail}
            onPrefill={onPrefill}
            onOpenOutput={onOpenOutput}
            onOutputPrefill={onOutputPrefill}
          />
        </div>
      </aside>
    );
  }
  return (
    <RailSections
      onOpenDetail={onOpenDetail}
      onPrefill={onPrefill}
      onOpenOutput={onOpenOutput}
      onOutputPrefill={onOutputPrefill}
    />
  );
}
