import type { ResourceView } from '@/lib/contracts/generated';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { BookSourceDetailDialog } from './book-source-detail-dialog';
import { BookSourceHistoryDialog } from './book-source-history-dialog';
import { BookSourceSettingsDialog } from './book-source-settings-dialog';
import { BookSourceStartDialog } from './book-source-start-dialog';
import type { useBookSourcePanel } from './use-book-source-panel';

export function BookSourcePanelDialogs({
  resource,
  panel,
}: {
  resource: ResourceView;
  panel: ReturnType<typeof useBookSourcePanel>;
}) {
  return (
    <>
      <BookSourceStartDialog
        open={panel.startOpen}
        onOpenChange={panel.setStartOpen}
        resource={resource}
        onStart={panel.start}
      />
      <BookSourceHistoryDialog open={panel.historyOpen} onOpenChange={panel.setHistoryOpen} />
      <BookSourceSettingsDialog open={panel.settingsOpen} onOpenChange={panel.setSettingsOpen} />
      <BookSourceDetailDialog
        open={Boolean(panel.detailHash)}
        onOpenChange={(open) => (!open ? panel.setDetailHash(null) : undefined)}
        hash={panel.detailHash}
        onRechecked={panel.refresh}
      />
      <ConfirmDialog
        open={Boolean(panel.cancelTarget)}
        onOpenChange={(open) => (!open ? panel.setCancelTarget(null) : undefined)}
        title="取消当前书源体检批次？"
        description="已完成的检查结果会保留，未开始的书源不会继续执行。"
        tone="danger"
        confirmLabel="取消批次"
        onConfirm={() => void panel.cancel()}
      />
    </>
  );
}
