import { RefreshCw, Download } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { Aggregate, JsonObject } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import { CodeEditor } from '@/components/common/code-editor';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { Alert, InlineNote } from './ui-bits';

function Stats({ stats }: { stats: JsonObject }) {
  const entries: [string, string][] = [
    ['subscriptions', '订阅'],
    ['rules', '规则集'],
    ['groups', '策略组'],
    ['bytes', '字节'],
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {entries.map(([key, label]) => (
        <div key={key} className="rounded-sm border border-border-soft bg-surface px-3 py-2">
          <div className="text-meta text-muted">{label}</div>
          <div className="font-mono text-title-sm font-semibold text-text num">
            {Number(stats[key]) || 0}
          </div>
        </div>
      ))}
    </div>
  );
}

function previewToolbar({
  fetching,
  content,
  onRefresh,
  onDownload,
}: {
  fetching: boolean;
  content?: string;
  onRefresh: () => void;
  onDownload: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" size="sm" loading={fetching} onClick={onRefresh}>
        <RefreshCw aria-hidden className="size-3.5" />
        刷新预览
      </Button>
      <Button variant="secondary" size="sm" onClick={onDownload}>
        <Download aria-hidden className="size-3.5" />
        下载完整 YAML
      </Button>
      {content ? <CopyButton value={content} label="复制脱敏 YAML" variant="ghost" /> : null}
      <InlineNote>预览始终脱敏；完整 YAML 含明文密钥，下载前需二次确认。</InlineNote>
    </div>
  );
}

function warningList(warnings: unknown[]) {
  return (
    <Alert tone="warn" title="生成警告">
      <ul className="list-disc pl-4">
        {warnings.map((warning, index) => (
          <li key={index}>{String(warning)}</li>
        ))}
      </ul>
    </Alert>
  );
}

function skippedList(items: unknown[]) {
  return (
    <Alert tone="info" title="已跳过">
      <ul className="list-disc pl-4">
        {items.map((item, index) => (
          <li key={index}>{String(item)}</li>
        ))}
      </ul>
    </Alert>
  );
}

export function ProfilePreviewSection({
  aggregate,
  active,
  onDownload,
}: {
  aggregate: Aggregate;
  active: boolean;
  onDownload: () => void;
}) {
  const preview = useQuery({
    queryKey: queryKeys.aggregateProfilePreview(aggregate.id),
    queryFn: () => api.aggregateProfilePreview(aggregate.id),
    enabled: active,
  });
  return (
    <div className="flex flex-col gap-3">
      {previewToolbar({
        fetching: preview.isFetching,
        content: preview.data?.data.content ? String(preview.data.data.content) : undefined,
        onRefresh: () => void preview.refetch(),
        onDownload,
      })}
      {preview.isPending ? <LoadingState variant="form" rows={5} /> : null}
      {preview.isError ? (
        <ErrorState compact error={preview.error} onRetry={() => void preview.refetch()} />
      ) : null}
      {preview.data ? (
        <>
          <Stats stats={(preview.data.data.stats as JsonObject) || {}} />
          {preview.data.data.warnings.length ? warningList(preview.data.data.warnings) : null}
          {Array.isArray(preview.data.data.skipped) && preview.data.data.skipped.length
            ? skippedList(preview.data.data.skipped)
            : null}
          {!preview.data.data.linksPrepared ? (
            <InlineNote>部分订阅链接尚未创建；下载完整 YAML 前会在服务端自动补建。</InlineNote>
          ) : null}
          <CodeEditor
            language="yaml"
            value={String(preview.data.data.content || '')}
            readOnly
            height={480}
            ariaLabel="整包配置脱敏预览"
          />
        </>
      ) : null}
    </div>
  );
}
