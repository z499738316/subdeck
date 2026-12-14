import { History, Play, Settings2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import type { ResourceAuxPanelProps } from './types';
import { formatNumber } from '@/lib/format';
import { TvboxPanelBody } from './editor/tvbox/tvbox-panel-body';
import { TvboxPanelDialogs } from './editor/tvbox/tvbox-panel-dialogs';
import { useTvboxPanel } from './editor/tvbox/use-tvbox-panel';

export function TvboxCheckPanel({ resource }: ResourceAuxPanelProps) {
  const panel = useTvboxPanel(resource);
  if (resource.kind !== 'tvbox_json') return null;
  return <TvboxPanelShell resource={resource} panel={panel} />;
}

function tvboxPanelActions({
  panel,
  disabled,
}: {
  panel: ReturnType<typeof useTvboxPanel>;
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
      <Button variant="secondary" size="sm" onClick={() => panel.setTemplateOpen(true)}>
        <Settings2 aria-hidden className="size-3.5" />
        模板
      </Button>
    </>
  );
}

function TvboxPanelShell({
  resource,
  panel,
}: {
  resource: ResourceAuxPanelProps['resource'];
  panel: ReturnType<typeof useTvboxPanel>;
}) {
  const summary = panel.summary;
  const data = summary.data;
  return (
    <SectionPanel
      dense
      data-testid="panel-tvbox-checks"
      title={
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck aria-hidden className="size-4 text-accent" />
          TVBox 体检
        </span>
      }
      meta={
        data ? (
          <span>
            {formatNumber(data.resources ?? 0)} 个资源 · {formatNumber(data.targets ?? 0)} 个目标
          </span>
        ) : null
      }
      actions={tvboxPanelActions({ panel, disabled: Boolean(data?.activeRun) })}
    >
      {summary.isPending ? <LoadingState variant="line" /> : null}
      {summary.isError ? (
        <ErrorState error={summary.error} compact onRetry={() => void summary.refetch()} />
      ) : null}
      {data ? (
        <TvboxPanelBody
          summary={data}
          onCancel={panel.setCancelTarget}
          onOpenDetail={panel.setDetailRunId}
        />
      ) : null}
      <TvboxPanelDialogs resource={resource} panel={panel} />
    </SectionPanel>
  );
}
