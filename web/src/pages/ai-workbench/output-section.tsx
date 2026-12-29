/**
 * 右栏产出段（Phase 3 批 3，02-ui §4.1）：段头（计数 + ＋ 新建）→ 未开启说明行（无按钮）→
 * 条目列表（紧凑 ≤3 / 完整每批 20）→ 查看全部；开关不翻转（经提案预填）；三态独立；
 * 界面零写入口（前端无任何产出写请求）。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { OutputListBody } from './output-list-body';
import { outputsKey, useOutputList, type OutputListItem } from './use-outputs';
import { TriggerToggleDialog } from './trigger-toggle-dialog';

const COMPACT_LIMIT = 3;
const PAGE_SIZE = 20;
const NEW_OUTPUT_PREFILL = '新建产出：每周一 9 点生成上周 AI 费用周报，发到飞书';

export type OutputPrefillAction = {
  kind: 'new' | 'toggle';
  prefix: string;
  reference: { type: 'output'; id: string; label: string } | null;
  announce: string;
};

export interface OutputSectionProps {
  schedulerEnabled: boolean | null;
  onPrefill(request: OutputPrefillAction): void;
  onOpenDetail(output: OutputListItem, entry: HTMLElement | null): void;
}

function OutputHeader({
  isLoading,
  isError,
  enabledCount,
  onNew,
}: {
  isLoading: boolean;
  isError: boolean;
  enabledCount: number;
  onNew(): void;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between">
      <h2 id="rail-outputs-title" tabIndex={-1} className="text-sm font-medium text-text">
        {isLoading || isError ? '产出' : `产出 · ${enabledCount} 个启用`}
      </h2>
      <Button
        variant="secondary"
        size="sm"
        aria-label="新建产出"
        data-testid="output-new"
        onClick={onNew}
      >
        ＋ 新建
      </Button>
    </div>
  );
}

function SchedulerOffNotice(): React.ReactElement {
  return (
    <p className="mt-1 flex items-center gap-1.5 text-meta text-warn">
      <span aria-hidden className="inline-block size-1.5 shrink-0 rounded-full bg-warn" />
      自动运行未开启，报表与复盘不会生成；看板读数不受影响
    </p>
  );
}

function useOutputOrder(
  items: OutputListItem[],
  full: boolean,
): {
  ordered: OutputListItem[];
  visibleCount: number;
  showMore(): void;
} {
  const [visibleCount, setVisibleCount] = React.useState(PAGE_SIZE);
  const ordered = React.useMemo(
    () =>
      full
        ? [...items].sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.id - a.id)
        : items.filter((item) => item.enabled).sort((a, b) => b.id - a.id),
    [items, full],
  );
  return { ordered, visibleCount, showMore: () => setVisibleCount((count) => count + PAGE_SIZE) };
}

function useOutputToggle(
  pending: { item: OutputListItem; next: boolean } | null,
  setPending: React.Dispatch<React.SetStateAction<{ item: OutputListItem; next: boolean } | null>>,
  onPrefill: OutputSectionProps['onPrefill'],
): { handleToggle(item: OutputListItem, next: boolean): void; confirmToggle(): void } {
  const queryClient = useQueryClient();
  const handleToggle = React.useCallback(
    (item: OutputListItem, next: boolean) => {
      if (next === item.enabled) return; // 开关不翻转：只开说明弹窗（受控）
      setPending({ item, next });
    },
    [setPending],
  );
  const confirmToggle = React.useCallback(() => {
    if (!pending) return;
    const { item, next } = pending;
    setPending(null);
    const action = next ? '启用' : '停用';
    onPrefill({
      kind: 'toggle',
      prefix: `${action}产出「${item.title}」：`,
      reference: { type: 'output', id: String(item.id), label: `产出「${item.title}」` },
      announce: `${action}产出「${item.title}」：发送后生成提案`,
    });
    void queryClient.invalidateQueries({ queryKey: outputsKey() });
  }, [onPrefill, pending, queryClient]);
  return { handleToggle, confirmToggle };
}

export function OutputSection({
  schedulerEnabled,
  onPrefill,
  onOpenDetail,
}: OutputSectionProps): React.ReactElement {
  const { data, isLoading, isError, refetch } = useOutputList();
  const [full, setFull] = React.useState(false);
  const [pending, setPending] = React.useState<{ item: OutputListItem; next: boolean } | null>(
    null,
  );
  const items = data ?? [];
  const enabledCount = items.filter((item) => item.enabled).length;
  const { ordered, visibleCount, showMore } = useOutputOrder(items, full);
  const shown = full ? ordered.slice(0, visibleCount) : ordered.slice(0, COMPACT_LIMIT);
  const hidden = items.length - shown.length;
  const { handleToggle, confirmToggle } = useOutputToggle(pending, setPending, onPrefill);
  return (
    <section aria-labelledby="rail-outputs-title" data-testid="output-section">
      <OutputHeader
        isLoading={isLoading}
        isError={isError}
        enabledCount={enabledCount}
        onNew={() =>
          onPrefill({
            kind: 'new',
            prefix: NEW_OUTPUT_PREFILL,
            reference: null,
            announce: '新建产出：',
          })
        }
      />
      {schedulerEnabled === false ? <SchedulerOffNotice /> : null}
      <OutputListBody
        isLoading={isLoading}
        isError={isError}
        full={full}
        shown={shown}
        hidden={hidden}
        total={items.length}
        enabledCount={enabledCount}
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
          testId="output-toggle-dialog"
          pending={{ name: pending.item.title, next: pending.next }}
          onCancel={() => setPending(null)}
          onConfirm={confirmToggle}
        />
      ) : null}
    </section>
  );
}
