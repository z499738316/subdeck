/**
 * 右栏触发器段（批次 3，02-ui §3.1/§4）：段头（计数 + ＋ 新建）→ 未开启提示 →
 * 条目列表（紧凑 ≤3 / 完整模式分批 20）→ 查看全部；开关不翻转（经提案预填）；
 * 三态（空 / 骨架 / 失败重试）；界面零写入口（T-F-08：点开关只开说明弹窗）。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { TriggerListBody } from './trigger-list-body';
import { useTriggerList, triggersKey, type TriggerListItem } from './use-triggers';
import { TriggerToggleDialog } from './trigger-toggle-dialog';

const COMPACT_LIMIT = 3;
const PAGE_SIZE = 20;

export type TriggerPrefillAction = {
  kind: 'new' | 'toggle';
  prefix: string;
  reference: { type: 'trigger'; id: string; label: string } | null;
  announce: string;
};

export interface TriggerSectionProps {
  /** 总开关状态（与设置页共用同一查询；读取失败不显示提示——宁可少说）。 */
  schedulerEnabled: boolean | null;
  variant: 'compact' | 'full';
  onPrefill(request: TriggerPrefillAction): void;
  onOpenDetail(trigger: TriggerListItem, entry: HTMLElement | null): void;
}

function TriggerSectionHeader({
  isLoading,
  enabledCount,
  schedulerEnabled,
  onNew,
}: {
  isLoading: boolean;
  enabledCount: number;
  schedulerEnabled: boolean | null;
  onNew(): void;
}): React.ReactElement {
  const statusWord = isLoading ? '触发器' : `触发器 · ${enabledCount} 个启用`;
  return (
    <>
      <div className="flex items-center justify-between">
        <h2 id="rail-triggers-title" className="text-sm font-medium text-text">
          {statusWord}
        </h2>
        <Button
          variant="secondary"
          size="sm"
          aria-label="新建触发器"
          data-testid="trigger-new"
          onClick={onNew}
        >
          ＋ 新建
        </Button>
      </div>
      {schedulerEnabled === false ? (
        <p className="mt-1 flex items-center gap-1.5 text-meta text-warn">
          <span aria-hidden className="inline-block size-1.5 rounded-full bg-warn" />
          自动运行未开启
          <a
            href="#/settings?section=ai-workbench&panel=automation"
            className="text-meta text-text underline decoration-border underline-offset-2"
            data-testid="trigger-enable-link"
          >
            去开启
          </a>
        </p>
      ) : null}
    </>
  );
}

/** 条目排序与分批（紧凑：仅启用中、≤3；完整：启用在前、每批 20）。 */
function useTriggerOrder(
  items: TriggerListItem[],
  full: boolean,
): {
  ordered: TriggerListItem[];
  visibleCount: number;
  showMore(): void;
} {
  const [visibleCount, setVisibleCount] = React.useState(PAGE_SIZE);
  const ordered = React.useMemo(
    () =>
      full
        ? [...items].sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.id - a.id)
        : items.filter((item) => item.enabled),
    [items, full],
  );
  return { ordered, visibleCount, showMore: () => setVisibleCount((count) => count + PAGE_SIZE) };
}

export function TriggerSection({
  schedulerEnabled,
  variant,
  onPrefill,
  onOpenDetail,
}: TriggerSectionProps): React.ReactElement {
  const { data, isLoading, isError, refetch } = useTriggerList();
  const [full, setFull] = React.useState(variant === 'full');
  const [pending, setPending] = React.useState<{ item: TriggerListItem; next: boolean } | null>(
    null,
  );
  const items = data ?? [];
  const enabledCount = items.filter((item) => item.enabled).length;
  const { ordered, visibleCount, showMore } = useTriggerOrder(items, full);
  const shown = full ? ordered.slice(0, visibleCount) : ordered.slice(0, COMPACT_LIMIT);
  // Phase 3 批 3（S5 同址修复）：隐藏数按总数计（停用条目也计入，保证全部停用时仍可「查看全部」）。
  const hidden = items.length - shown.length;

  const { handleToggle, confirmToggle } = useToggleConfirm(setPending, pending, onPrefill);

  return (
    <section aria-labelledby="rail-triggers-title" data-testid="trigger-section">
      <TriggerSectionHeader
        isLoading={isLoading}
        enabledCount={enabledCount}
        schedulerEnabled={schedulerEnabled}
        onNew={() =>
          onPrefill({
            kind: 'new',
            prefix: '新建触发器：',
            reference: null,
            announce: '新建触发器：',
          })
        }
      />
      <TriggerListBody
        isLoading={isLoading}
        isError={isError}
        full={full}
        shown={shown}
        hidden={hidden}
        total={items.length}
        visibleCount={visibleCount}
        orderedCount={ordered.length}
        onRetry={() => refetch()}
        onOpenDetail={onOpenDetail}
        onToggleRequest={handleToggle}
        onExpandFull={() => setFull(true)}
        onShowMore={showMore}
      />
      {pending ? (
        <TriggerToggleDialog
          pending={{ name: pending.item.name, next: pending.next }}
          onCancel={() => setPending(null)}
          onConfirm={confirmToggle}
        />
      ) : null}
    </section>
  );
}

/** 开关点击（不翻转）→ 说明弹窗 → 确认后预填启停草稿并失效触发器查询。 */
function useToggleConfirm(
  setPending: React.Dispatch<React.SetStateAction<{ item: TriggerListItem; next: boolean } | null>>,
  pending: { item: TriggerListItem; next: boolean } | null,
  onPrefill: TriggerSectionProps['onPrefill'],
): {
  handleToggle(item: TriggerListItem, next: boolean): void;
  confirmToggle(): void;
} {
  const queryClient = useQueryClient();
  const handleToggle = React.useCallback(
    (item: TriggerListItem, next: boolean) => {
      if (next === item.enabled) return; // 开关不翻转：点开关只开说明弹窗（受控）
      setPending({ item, next });
    },
    [setPending],
  );
  const confirmToggle = React.useCallback(() => {
    if (!pending) return;
    const { item, next } = pending;
    setPending(null);
    onPrefill({
      kind: 'toggle',
      prefix: `${next ? '启用' : '停用'}触发器「${item.name}」：`,
      reference: { type: 'trigger', id: String(item.id), label: `触发器「${item.name}」` },
      announce: `${next ? '启用' : '停用'}触发器「${item.name}」：发送后生成提案`,
    });
    // 提案批准后失效触发器查询（02-ui §4.6-5：开关状态随列表刷新变化）。
    void queryClient.invalidateQueries({ queryKey: triggersKey() });
  }, [onPrefill, pending, queryClient]);
  return { handleToggle, confirmToggle };
}
