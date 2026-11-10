import type { ResourceDetail } from '@/lib/api-types';
import { queryKeys } from '@/lib/query-keys';
import {
  TvboxCancelConfirm,
  TvboxHistoryDialog,
  TvboxStartDialog,
  TvboxTemplateDialog,
} from './tvbox-dialogs';
import { TvboxDetailDialog } from './tvbox-detail-dialog';
import type { useTvboxPanel } from './use-tvbox-panel';

export function TvboxPanelDialogs({
  resource,
  panel,
}: {
  resource: ResourceDetail;
  panel: ReturnType<typeof useTvboxPanel>;
}) {
  const templates = resource.tvbox as { epgTemplate?: string; logoTemplate?: string } | null;
  return (
    <>
      <TvboxStartDialog
        open={panel.startOpen}
        onOpenChange={panel.setStartOpen}
        resource={resource}
        onStart={panel.start}
      />
      <TvboxHistoryDialog
        open={panel.historyOpen}
        onOpenChange={panel.setHistoryOpen}
        onOpenRun={(id) => panel.setDetailRunId(id)}
      />
      <TvboxTemplateDialog
        open={panel.templateOpen}
        onOpenChange={panel.setTemplateOpen}
        resource={resource}
        initial={templates}
        onSaved={() =>
          void panel.queryClient.invalidateQueries({ queryKey: queryKeys.resource(resource.id) })
        }
      />
      <TvboxDetailDialog
        open={Boolean(panel.detailRunId)}
        onOpenChange={(open) => (!open ? panel.setDetailRunId(null) : undefined)}
        runId={panel.detailRunId}
        currentResourceId={resource.id}
        onEditTemplates={() => {
          panel.setDetailRunId(null);
          panel.setTemplateOpen(true);
        }}
      />
      <TvboxCancelConfirm
        open={Boolean(panel.cancelTarget)}
        onOpenChange={(open) => (!open ? panel.setCancelTarget(null) : undefined)}
        onConfirm={() => {
          if (panel.cancelTarget) void panel.cancel(panel.cancelTarget);
        }}
      />
    </>
  );
}
