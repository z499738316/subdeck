import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import type { PluginHostLogEntry } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { copyText } from '@/lib/copy';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LogsToolbar } from './plugin-logs-toolbar';

const LEVEL_TONE: Record<string, string> = {
  debug: 'text-muted',
  info: 'text-info',
  warn: 'text-warn',
  error: 'text-danger',
};

function LogRow({ entry }: { entry: PluginHostLogEntry }) {
  const date = new Date(entry.time);
  const display = Number.isNaN(date.getTime())
    ? entry.time
    : `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
  return (
    <li className="border-b border-border-soft px-3 py-2 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 md:grid md:grid-cols-[150px_64px_72px_minmax(0,1fr)] md:gap-2">
        <time className="font-mono text-meta text-muted" dateTime={entry.time} title={entry.time}>
          {display}
        </time>
        <span className={`text-meta font-medium ${LEVEL_TONE[entry.level] || ''}`}>
          {entry.level}
        </span>
        <span className="font-mono text-meta text-muted">{entry.source}</span>
        <span className="whitespace-pre-wrap break-all font-mono text-meta text-text-soft md:break-words">
          {entry.message}
        </span>
      </div>
    </li>
  );
}

function LogsSkeleton() {
  return (
    <div
      role="status"
      aria-label="正在读取日志"
      className="space-y-2 rounded-md border border-border-soft bg-surface p-3"
    >
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className="sd-skeleton h-4 w-full rounded-xs" />
      ))}
    </div>
  );
}

function LogsEmptyState({ level, onClearLevel }: { level: string; onClearLevel: () => void }) {
  if (level) {
    return (
      <EmptyState
        compact
        icon={<ScrollText className="size-5" />}
        title="该级别暂无日志"
        description="切换到其他级别查看。"
        primary={
          <Button variant="secondary" size="sm" onClick={onClearLevel}>
            查看全部
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      compact
      icon={<ScrollText className="size-5" />}
      title="暂无日志"
      description="插件运行后的输出会显示在这里。"
    />
  );
}

function LogsBody({
  items,
  loading,
  error,
  level,
  onRetry,
  onClearLevel,
}: {
  items: PluginHostLogEntry[];
  loading: boolean;
  error: unknown;
  level: string;
  onRetry: () => void;
  onClearLevel: () => void;
}) {
  if (loading && !items.length) return <LogsSkeleton />;
  if (error && !items.length)
    return <ErrorState compact title="日志读取失败" error={error} onRetry={onRetry} />;
  if (!items.length) {
    return <LogsEmptyState level={level} onClearLevel={onClearLevel} />;
  }
  return (
    <div className="max-h-[min(56dvh,560px)] overflow-y-auto rounded-md border border-border-soft bg-surface p-1">
      {error ? (
        <div role="alert" className="mb-1 text-meta text-danger">
          日志刷新失败，显示上次结果
        </div>
      ) : null}
      <ul aria-label="插件日志" className="divide-y divide-border-soft">
        {items.map((entry, index) => (
          <LogRow key={`${entry.time}-${index}`} entry={entry} />
        ))}
      </ul>
    </div>
  );
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function copyLogs(items: PluginHostLogEntry[]) {
  const text = items
    .map((item) => `${item.time}\t${item.level}\t${item.source}\t${item.message}`)
    .join('\n');
  try {
    await copyText(text);
    toast.success('日志复制成功', `共 ${items.length} 条`);
  } catch {
    toast.error('复制失败', '请检查浏览器剪贴板权限');
  }
}

function useLogsDownload(pluginId: string) {
  return useMutation({
    mutationFn: () => api.downloadPluginHostLogs(pluginId),
    retry: false,
    onSuccess: (file) => downloadBlob(file.blob, file.filename),
    onError: (error) => toast.error('日志下载失败', errorMessage(error)),
  });
}

function LogsFooter({ count, onClose }: { count: number; onClose: () => void }) {
  return (
    <DialogFooter>
      <span className="mr-auto text-meta text-muted">当前显示 {count} 条（上限 1000）</span>
      <Button variant="secondary" onClick={onClose}>
        关闭
      </Button>
    </DialogFooter>
  );
}

export interface PluginLogsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pluginId: string;
  pluginName: string;
}

export function PluginLogsDialog({
  open,
  onOpenChange,
  pluginId,
  pluginName,
}: PluginLogsDialogProps) {
  const [level, setLevel] = useState('');
  const [limit, setLimit] = useState(200);
  const query = useQuery({
    queryKey: ['extensions', 'plugin', pluginId, 'logs', level, limit],
    queryFn: ({ signal }) =>
      api.pluginHostLogs(pluginId, { ...(level ? { level } : {}), limit }, signal),
    enabled: open,
    retry: false,
  });
  const items = useMemo(() => query.data?.data?.items ?? [], [query.data]);
  const download = useLogsDownload(pluginId);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="dialog-plugin-logs">
        <DialogHeader>
          <DialogTitle>日志 · {pluginName}</DialogTitle>
          <DialogDescription>
            宿主捕获 stdout / stderr 与 log.write 输出；保存前已脱敏。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <LogsToolbar
            level={level}
            onLevel={(next) => {
              setLevel(next);
              setLimit(200);
            }}
            onRefresh={() => void query.refetch()}
            onCopy={() => void copyLogs(items)}
            onDownload={() => download.mutate()}
            canCopy={items.length > 0}
            loading={query.isFetching}
            downloading={download.isPending}
          />
          <LogsBody
            items={items}
            loading={query.isPending || query.isFetching}
            error={query.error}
            level={level}
            onRetry={() => void query.refetch()}
            onClearLevel={() => setLevel('')}
          />
          {items.length >= 200 && limit === 200 ? (
            <Button variant="secondary" size="sm" onClick={() => setLimit(1000)}>
              显示最多 1000 条
            </Button>
          ) : null}
        </DialogBody>
        <LogsFooter count={items.length} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
