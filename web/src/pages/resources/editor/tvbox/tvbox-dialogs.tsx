import * as React from 'react';
import { Eye, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { FormField } from '@/components/common/form-field';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { ResourceView } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, formatNumber } from '@/lib/format';
import { useTvboxRuns, type TvboxRunPage } from './use-tvbox-data';
import { useTvboxTemplateForm } from './use-tvbox-template';
import { runStatusLabel } from './types';
import type { TvboxTemplateInfo, TvboxTemplatePreview } from './types';

function tvboxStartContent({
  mode,
  sample,
  resourceName,
  busy,
  error,
  onMode,
  onSample,
  onClose,
  onSubmit,
}: {
  mode: 'all' | 'selected';
  sample: boolean;
  resourceName: string;
  busy: boolean;
  error: string | null;
  onMode: (mode: 'all' | 'selected') => void;
  onSample: (sample: boolean) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>开始 TVBox 体检</DialogTitle>
        <DialogDescription>
          体检会请求资源中的站点与直播地址；同一时间只允许一个批次。
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <TvboxStartOptions
          mode={mode}
          sample={sample}
          resourceName={resourceName}
          onMode={onMode}
          onSample={onSample}
        />
        {error ? (
          <p
            role="alert"
            className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
          >
            {error}
          </p>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          取消
        </Button>
        <Button variant="primary" loading={busy} onClick={onSubmit}>
          开始体检
        </Button>
      </DialogFooter>
    </>
  );
}

export function TvboxStartDialog({
  open,
  onOpenChange,
  resource,
  onStart,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resource: ResourceView;
  onStart: (mode: 'all' | 'selected', sample: boolean) => Promise<boolean>;
}) {
  const [mode, setMode] = React.useState<'all' | 'selected'>('all');
  const [sample, setSample] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setMode('all');
    setSample(false);
    setError(null);
  }, [open]);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (await onStart(mode, sample)) onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="dialog-tvbox-start">
        {tvboxStartContent({
          mode,
          sample,
          resourceName: resource.name,
          busy,
          error,
          onMode: setMode,
          onSample: setSample,
          onClose: () => onOpenChange(false),
          onSubmit: () => void submit(),
        })}
      </DialogContent>
    </Dialog>
  );
}

function TvboxStartOptions({
  mode,
  sample,
  resourceName,
  onMode,
  onSample,
}: {
  mode: 'all' | 'selected';
  sample: boolean;
  resourceName: string;
  onMode: (mode: 'all' | 'selected') => void;
  onSample: (sample: boolean) => void;
}) {
  return (
    <>
      <div>
        <div className="mb-1 text-label font-medium text-text-soft">范围</div>
        <div className="flex gap-2">
          <Button
            variant={mode === 'all' ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={mode === 'all'}
            onClick={() => onMode('all')}
          >
            全部 TVBox 资源
          </Button>
          <Button
            variant={mode === 'selected' ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={mode === 'selected'}
            onClick={() => onMode('selected')}
          >
            仅当前资源（{resourceName}）
          </Button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface p-3">
        <div>
          <div className="text-label font-medium text-text">抽样解析直播频道</div>
          <p className="text-meta text-muted">会额外请求直播源并解析频道，耗时更长。</p>
        </div>
        <Switch checked={sample} onCheckedChange={onSample} aria-label="抽样解析直播频道" />
      </div>
    </>
  );
}

function TvboxHistoryRows({
  data,
  onPick,
  onPageChange,
}: {
  data: TvboxRunPage;
  onPick: (runId: string) => void;
  onPageChange: (page: number) => void;
}) {
  return (
    <>
      <ul className="flex flex-col gap-1.5">
        {data.items.map((run) => (
          <li key={run.runId}>
            <button
              type="button"
              className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-border-soft bg-surface px-3 py-2 text-left text-meta hover:bg-surface-hover"
              onClick={() => onPick(run.runId)}
            >
              <span className="font-mono text-body text-text">{runStatusLabel(run)}</span>
              <span className="text-muted">{formatDateTime(run.startedAt)}</span>
              <span className="text-text-soft">
                {formatNumber(run.checked ?? 0)}/{formatNumber(run.total ?? 0)}
              </span>
              <span className="text-success">通过 {formatNumber(run.passed ?? 0)}</span>
              <span className="text-warn">疑似 {formatNumber(run.suspect ?? 0)}</span>
              <span className="ml-auto text-dim">{run.runId}</span>
            </button>
          </li>
        ))}
      </ul>
      <ListPagination
        total={data.pagination.total}
        page={data.pagination.page}
        pageSize={data.pagination.pageSize}
        pageCount={data.pagination.totalPages}
        unit="条"
        onPageChange={onPageChange}
      />
    </>
  );
}

export function TvboxHistoryDialog({
  open,
  onOpenChange,
  onOpenRun,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenRun: (runId: string) => void;
}) {
  const [page, setPage] = React.useState(1);
  React.useEffect(() => {
    if (!open) setPage(1);
  }, [open]);
  const runs = useTvboxRuns(open, page);
  const data = runs.data;
  const pickRun = (runId: string) => {
    onOpenRun(runId);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[1080px]" data-testid="dialog-tvbox-history">
        <DialogHeader>
          <DialogTitle>TVBox 体检历史</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {runs.isPending ? <LoadingState variant="table" rows={6} /> : null}
          {runs.isError ? (
            <ErrorState error={runs.error} compact onRetry={() => void runs.refetch()} />
          ) : null}
          {data?.items.length ? (
            <TvboxHistoryRows data={data} onPick={pickRun} onPageChange={setPage} />
          ) : null}
          {data && !data.items.length ? <EmptyState compact title="暂无体检历史" /> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TvboxTemplateDialog({
  open,
  onOpenChange,
  resource,
  initial,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resource: ResourceView;
  initial?: Pick<TvboxTemplateInfo, 'epgTemplate' | 'logoTemplate'> | null;
  onSaved?: () => void;
}) {
  const form = useTvboxTemplateForm(open, resource, initial, onSaved, () => onOpenChange(false));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="dialog-tvbox-template">
        <DialogHeader>
          <DialogTitle>EPG / 台标模板</DialogTitle>
          <DialogDescription>模板只补 live 列表中的空 epg/logo，已有值不覆盖。</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <TemplateFields form={form} />
          <TemplatePreview preview={form.preview} />
        </DialogBody>
        <DialogFooter>
          <Button
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={Boolean(form.busy)}
          >
            取消
          </Button>
          <Button variant="primary" loading={form.busy === 'save'} onClick={() => void form.save()}>
            <Save aria-hidden className="size-3.5" />
            保存模板
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TemplateFields({ form }: { form: ReturnType<typeof useTvboxTemplateForm> }) {
  return (
    <>
      <FormField label="EPG 模板" hint="支持 {name} / {id} / {group} / {date} 占位符。">
        <Input
          value={form.epg}
          onChange={(event) => form.setEpg(event.target.value)}
          data-testid="field-epg-template"
        />
      </FormField>
      <FormField label="台标模板" hint="支持 {name} / {id} / {group} 占位符。">
        <Input
          value={form.logo}
          onChange={(event) => form.setLogo(event.target.value)}
          data-testid="field-logo-template"
        />
      </FormField>
      {form.error ? (
        <p role="alert" className="text-meta text-danger">
          {form.error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <Button
          variant="secondary"
          size="sm"
          loading={form.busy === 'preview'}
          onClick={() => void form.runPreview()}
        >
          <Eye aria-hidden className="size-3.5" />
          预览前 20 个频道
        </Button>
      </div>
    </>
  );
}

function TemplatePreview({ preview }: { preview: TvboxTemplatePreview | null }) {
  if (!preview) return null;
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-3 text-meta">
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted">
        <span>来源：{preview.source || '未知'}</span>
        <span>频道：{formatNumber(preview.channelCount ?? 0)}</span>
        {preview.truncated ? <span className="text-warn">预览已截断</span> : null}
        {preview.multiRepo ? <span className="text-warn">多仓索引不支持模板预览</span> : null}
      </div>
      {preview.warnings?.map((warning) => (
        <p key={warning} className="mt-1 text-warn">
          {warning}
        </p>
      ))}
      {preview.channels?.length ? (
        <ul className="mt-2 max-h-40 overflow-y-auto font-mono text-text-soft">
          {preview.channels.map((channel, index) => (
            <li key={`${channel.name ?? index}-${index}`} className="truncate">
              {channel.name || '未命名'} · {channel.epg || '无 EPG'} · {channel.logo || '无台标'}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-muted">没有可预览频道（可能需要先体检或资源不是单仓直播）。</p>
      )}
    </div>
  );
}

export function TvboxCancelConfirm({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="取消当前体检批次？"
      description="已完成的检查结果会保留，未开始的目标不会继续执行。"
      tone="danger"
      confirmLabel="取消批次"
      onConfirm={onConfirm}
    />
  );
}
