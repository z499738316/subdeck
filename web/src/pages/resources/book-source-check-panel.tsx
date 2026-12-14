import { History, Play, Settings2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import type { ResourceAuxPanelProps } from './types';
import { formatNumber } from '@/lib/format';
import { BookSourcePanelBody } from './editor/book-source/book-source-panel-body';
import { BookSourcePanelDialogs } from './editor/book-source/book-source-panel-dialogs';
import { useBookSourcePanel } from './editor/book-source/use-book-source-panel';

export function BookSourceCheckPanel({ resource }: ResourceAuxPanelProps) {
  const panel = useBookSourcePanel(resource);
  if (resource.kind !== 'legado_book_source') return null;
  return <BookSourcePanelShell resource={resource} panel={panel} />;
}

function bookSourcePanelActions({
  panel,
  disabled,
}: {
  panel: ReturnType<typeof useBookSourcePanel>;
  disabled: boolean;
}) {
  return (
    <>
      <Button
        variant="primary"
        size="sm"
        onClick={() => panel.setStartOpen(true)}
        disabled={disabled}
      >
        <Play aria-hidden className="size-3.5" />
        立即体检
      </Button>
      <Button variant="secondary" size="sm" onClick={() => panel.setHistoryOpen(true)}>
        <History aria-hidden className="size-3.5" />
        历史
      </Button>
      <Button variant="secondary" size="sm" onClick={() => panel.setSettingsOpen(true)}>
        <Settings2 aria-hidden className="size-3.5" />
        设置
      </Button>
    </>
  );
}

function BookSourcePanelShell({
  resource,
  panel,
}: {
  resource: ResourceAuxPanelProps['resource'];
  panel: ReturnType<typeof useBookSourcePanel>;
}) {
  const overview = panel.overview;
  const data = overview.data;
  return (
    <SectionPanel
      dense
      data-testid="panel-book-source-checks"
      title={
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck aria-hidden className="size-4 text-accent" />
          书源体检
        </span>
      }
      meta={data ? `${formatNumber(data.summary.sourceTotal ?? 0)} 个书源` : null}
      actions={bookSourcePanelActions({ panel, disabled: Boolean(data?.activeRun) })}
    >
      {overview.isPending ? <LoadingState variant="table" rows={6} /> : null}
      {overview.isError ? (
        <ErrorState error={overview.error} compact onRetry={() => void overview.refetch()} />
      ) : null}
      {data ? (
        <BookSourcePanelBody
          data={data}
          status={panel.status}
          q={panel.q}
          recheckingHash={panel.recheckingHash}
          onStatus={(next) => {
            panel.setStatus(next);
            panel.setPage(1);
          }}
          onQ={(next) => {
            panel.setQ(next);
            panel.setPage(1);
          }}
          onPage={panel.setPage}
          onOpen={panel.setDetailHash}
          onRecheck={(hash) => void panel.recheck(hash)}
          onCancel={panel.setCancelTarget}
        />
      ) : null}
      <BookSourcePanelDialogs resource={resource} panel={panel} />
    </SectionPanel>
  );
}
