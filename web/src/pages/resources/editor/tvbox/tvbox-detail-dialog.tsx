import * as React from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBytes, formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useTvboxDetail, useTvboxRuns } from './use-tvbox-data';
import type { TvboxCheckItem, TvboxDetail, TvboxRun, TvboxTemplateInfo } from './types';
import { runDurationMs, runProgress, runScopeLabel, runStatusLabel } from './types';

const STATUS_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'pass', label: '通过' },
  { id: 'suspect', label: '疑似' },
  { id: 'unknown', label: '未知' },
];

export function TvboxDetailDialog({
  open,
  onOpenChange,
  runId,
  currentResourceId,
  onEditTemplates,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runId: string | null;
  currentResourceId: number;
  onEditTemplates?: () => void;
}) {
  const detail = useTvboxDetail(open ? runId : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" data-testid="dialog-tvbox-detail">
        <DialogHeader>
          <DialogTitle>TVBox 体检详情</DialogTitle>
          <DialogDescription>批次 {runId || '—'} · 进行中会自动刷新</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-col gap-3">
          {detail.isPending ? <LoadingState variant="table" rows={10} /> : null}
          {detail.isError ? (
            <ErrorState error={detail.error} compact onRetry={() => void detail.refetch()} />
          ) : null}
          {detail.data ? (
            <DetailBody
              detail={detail.data}
              currentResourceId={currentResourceId}
              onEditTemplates={onEditTemplates}
            />
          ) : null}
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

function DetailBody({
  detail,
  currentResourceId,
  onEditTemplates,
}: {
  detail: TvboxDetail;
  currentResourceId: number;
  onEditTemplates?: () => void;
}) {
  const run = detail.run;
  const checks = detail.checks || [];
  const liveLists = detail.liveLists || [];
  const templates = detail.templates || [];
  const [tab, setTab] = React.useState('targets');
  return (
    <>
      <RunOverview run={run} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="体检详情分区">
          <TabsTrigger value="targets">目标 {checks.length}</TabsTrigger>
          <TabsTrigger value="live">直播解析 {liveLists.length}</TabsTrigger>
          <TabsTrigger value="templates">模板 {templates.length}</TabsTrigger>
          <TabsTrigger value="history">历史</TabsTrigger>
        </TabsList>
        <TabsContent value="targets">
          <ChecksTable checks={checks} />
        </TabsContent>
        <TabsContent value="live">
          <LiveLists lists={liveLists} />
        </TabsContent>
        <TabsContent value="templates">
          <TemplateCards
            templates={templates}
            currentResourceId={currentResourceId}
            onEditTemplates={onEditTemplates}
          />
        </TabsContent>
        <TabsContent value="history">
          <RunHistory currentRunId={run?.runId} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function RunOverview({ run }: { run?: TvboxRun }) {
  if (!run) return null;
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
          <span className="font-mono text-body font-semibold text-text">{runStatusLabel(run)}</span>
          <span className="text-muted">{formatDateTime(run.startedAt)}</span>
          <span className="text-muted">耗时 {formatDuration(runDurationMs(run) / 1000)}</span>
        </div>
        <span className="font-mono text-meta text-text-soft">
          {formatNumber(run.checked ?? 0)}/{formatNumber(run.total ?? 0)}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-active">
        <div
          className="h-full rounded-full bg-accent-fill transition-[width]"
          style={{ width: `${runProgress(run)}%` }}
        />
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-meta text-muted sm:grid-cols-4">
        <div>
          <dt className="inline text-dim">范围 </dt>
          <dd className="inline text-text-soft">{runScopeLabel(run)}</dd>
        </div>
        <div>
          <dt className="inline text-dim">通过 </dt>
          <dd className="inline text-success">{formatNumber(run.passed ?? 0)}</dd>
        </div>
        <div>
          <dt className="inline text-dim">疑似 </dt>
          <dd className="inline text-warn">{formatNumber(run.suspect ?? 0)}</dd>
        </div>
        <div>
          <dt className="inline text-dim">请求 </dt>
          <dd className="inline text-text-soft">{formatNumber(run.requestCount ?? 0)}</dd>
        </div>
      </dl>
    </div>
  );
}

function ChecksTable({ checks }: { checks: TvboxCheckItem[] }) {
  const [status, setStatus] = React.useState('all');
  const filtered = status === 'all' ? checks : checks.filter((check) => check.status === status);
  if (!checks.length) return <EmptyState compact title="没有体检目标" />;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1">
        {STATUS_FILTERS.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={status === item.id ? 'primary' : 'secondary'}
            aria-pressed={status === item.id}
            onClick={() => setStatus(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <div className="max-h-[42dvh] overflow-auto rounded-sm border border-border-soft">
        <table className="w-full min-w-[620px] text-meta">
          <thead className="sticky top-0 bg-surface-sunken text-left text-muted">
            <tr>
              <th className="px-2 py-1.5 font-medium">目标</th>
              <th className="px-2 py-1.5 font-medium">状态</th>
              <th className="px-2 py-1.5 font-medium">原因</th>
              <th className="px-2 py-1.5 font-medium">HTTP</th>
              <th className="px-2 py-1.5 font-medium">耗时</th>
              <th className="px-2 py-1.5 font-medium">大小</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((check) => (
              <tr
                key={check.id ?? `${check.targetHash}-${check.targetName}`}
                className="border-t border-border-soft"
              >
                <td className="max-w-[260px] px-2 py-1.5">
                  <div className="truncate text-text-soft">{check.targetName || '—'}</div>
                  <div className="truncate text-dim">
                    {check.targetTypeLabel || check.targetType} · {check.host || '—'}
                  </div>
                </td>
                <td className="px-2 py-1.5">
                  <span
                    className={cn(
                      'font-medium',
                      check.status === 'pass' && 'text-success',
                      check.status === 'suspect' && 'text-warn',
                      check.status === 'unknown' && 'text-muted',
                    )}
                  >
                    {check.statusLabel || check.status}
                  </span>
                </td>
                <td className="max-w-[220px] truncate px-2 py-1.5 text-muted">
                  {check.reasonLabel || check.reasonCode || '—'}
                </td>
                <td className="px-2 py-1.5 font-mono text-text-soft">{check.httpStatus || '—'}</td>
                <td className="px-2 py-1.5 font-mono text-text-soft">
                  {formatNumber(check.elapsedMs ?? 0)}ms
                </td>
                <td className="px-2 py-1.5 font-mono text-text-soft">
                  {formatBytes(check.bodyBytes ?? 0)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LiveLists({ lists }: { lists: NonNullable<TvboxDetail['liveLists']> }) {
  if (!lists.length) return <EmptyState compact title="没有直播解析结果" />;
  return (
    <div className="flex max-h-[42dvh] flex-col gap-2 overflow-y-auto">
      {lists.map((list) => (
        <div
          key={list.id ?? list.targetHash}
          className="rounded-sm border border-border-soft bg-surface p-2.5"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta">
            <span className="font-medium text-text-soft">{list.targetName || '直播源'}</span>
            <span className="text-muted">{list.host}</span>
            <span className="text-text-soft">频道 {formatNumber(list.channelCount ?? 0)}</span>
            <span className="text-warn">坏行 {formatNumber(list.badLineCount ?? 0)}</span>
          </div>
          <ul className="mt-1 max-h-32 overflow-y-auto font-mono text-meta text-muted">
            {(list.channels || []).map((channel, index) => (
              <li key={`${channel.name ?? index}-${index}`} className="truncate">
                {channel.name || '未命名'} · {channel.group || '未分组'} · {channel.epg || '无 EPG'}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function TemplateCards({
  templates,
  currentResourceId,
  onEditTemplates,
}: {
  templates: TvboxTemplateInfo[];
  currentResourceId: number;
  onEditTemplates?: () => void;
}) {
  if (!templates.length) return <EmptyState compact title="没有可设置模板的 TVBox 资源" />;
  return (
    <div className="flex max-h-[42dvh] flex-col gap-2 overflow-y-auto">
      {templates.map((template) => (
        <div
          key={template.resourceId}
          className="rounded-sm border border-border-soft bg-surface p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-medium text-text">
              {template.resourceName}
              {template.multiRepo ? (
                <span className="ml-1.5 text-meta text-warn">多仓索引</span>
              ) : null}
            </span>
            {template.resourceId === currentResourceId && onEditTemplates ? (
              <Button variant="secondary" size="sm" onClick={onEditTemplates}>
                <ExternalLink aria-hidden className="size-3.5" />
                编辑模板
              </Button>
            ) : null}
          </div>
          <dl className="mt-1 grid gap-0.5 text-meta text-muted">
            <div className="truncate">
              <dt className="inline text-dim">EPG </dt>
              <dd className="inline font-mono text-text-soft">
                {template.epgTemplate || '未设置'}
              </dd>
            </div>
            <div className="truncate">
              <dt className="inline text-dim">台标 </dt>
              <dd className="inline font-mono text-text-soft">
                {template.logoTemplate || '未设置'}
              </dd>
            </div>
          </dl>
          {template.preview?.length ? (
            <ul className="mt-1 max-h-24 overflow-y-auto font-mono text-meta text-muted">
              {template.preview.map((channel, index) => (
                <li key={`${channel.name ?? index}-${index}`} className="truncate">
                  {channel.name || '未命名'} · {channel.epg || '无 EPG'} ·{' '}
                  {channel.logo || '无台标'}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function RunHistory({ currentRunId }: { currentRunId?: string }) {
  const runs = useTvboxRuns(true);
  if (runs.isPending) return <LoadingState variant="table" rows={5} />;
  if (runs.isError)
    return <ErrorState error={runs.error} compact onRetry={() => void runs.refetch()} />;
  if (!runs.data?.length) return <EmptyState compact title="暂无历史批次" />;
  return (
    <ul className="flex max-h-[42dvh] flex-col gap-1.5 overflow-y-auto">
      {runs.data.map((run) => (
        <li
          key={run.runId}
          className={cn(
            'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border px-2.5 py-1.5 text-meta',
            run.runId === currentRunId
              ? 'border-accent bg-accent-soft text-text'
              : 'border-border-soft bg-surface text-text-soft',
          )}
        >
          <span className="font-mono font-medium">{runStatusLabel(run)}</span>
          <span className="text-muted">{formatDateTime(run.startedAt)}</span>
          <span>
            {formatNumber(run.checked ?? 0)}/{formatNumber(run.total ?? 0)}
          </span>
          <span className="ml-auto font-mono text-dim">{run.runId}</span>
        </li>
      ))}
    </ul>
  );
}
