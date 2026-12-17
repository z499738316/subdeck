import { RefreshCw, Download } from 'lucide-react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Aggregate, JsonObject } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import {
  aggregateErrorDescription,
  formatSkippedItem,
  profileErrorTitle,
} from '@/lib/aggregate-error-copy';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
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
  downloading,
  content,
  onRefresh,
  onDownload,
}: {
  fetching: boolean;
  downloading: boolean;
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
      <Button
        variant="secondary"
        size="sm"
        loading={downloading}
        aria-busy={downloading || undefined}
        onClick={onDownload}
      >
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

function visibleWarnings(warnings: unknown[]): string[] {
  return warnings
    .map((warning) => String(warning))
    .filter((warning) => !warning.startsWith('link_not_prepared'));
}

function LinksNotPreparedAlert({
  preparing,
  error,
  onPrepare,
}: {
  preparing: boolean;
  error: string;
  onPrepare: () => void;
}) {
  return (
    <Alert
      tone="warn"
      title="订阅链接尚未全部创建"
      actions={
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={preparing}
          loadingLabel="准备中…"
          data-testid="action-prepare-profile-links"
          className="max-md:w-full"
          onClick={onPrepare}
        >
          准备订阅链接
        </Button>
      }
    >
      <p>公开访问不会自动创建缺失的订阅链接；先点「准备订阅链接」或保存整包配置。</p>
      {error ? (
        <p role="alert" className="mt-1 text-meta text-danger">
          {error.replace(/[。.]$/, '')}；可重试或保存整包配置。
        </p>
      ) : null}
    </Alert>
  );
}

function usePrepareProfileLinks(aggregateId: number) {
  const queryClient = useQueryClient();
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  const prepare = async () => {
    setPreparing(true);
    setError('');
    try {
      const response = await api.prepareAggregateLinks(aggregateId);
      const created = Number(response.data.created || 0);
      toast.success('订阅链接准备完成', created > 0 ? `新建 ${created} 个订阅链接` : undefined);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.aggregateProfilePreview(aggregateId),
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPreparing(false);
    }
  };
  return { preparing, error, prepare: () => void prepare() };
}

function skippedList(items: unknown[]) {
  return (
    <Alert tone="info" title="跳过项">
      <ul className="list-disc pl-4">
        {items.map((item, index) => (
          <li key={index} className="break-words">
            {formatSkippedItem(item)}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function ProfilePreviewResult({
  data,
  warnings,
  links,
}: {
  data: NonNullable<ReturnType<typeof useProfilePreviewData>>;
  warnings: string[];
  links: ReturnType<typeof usePrepareProfileLinks>;
}) {
  return (
    <>
      <Stats stats={(data.stats as JsonObject) || {}} />
      {warnings.length ? warningList(warnings) : null}
      {Array.isArray(data.skipped) && data.skipped.length ? skippedList(data.skipped) : null}
      {!data.linksPrepared ? (
        <LinksNotPreparedAlert
          preparing={links.preparing}
          error={links.error}
          onPrepare={links.prepare}
        />
      ) : null}
      <LazyCodeEditor
        language="yaml"
        value={String(data.content || '')}
        readOnly
        height={480}
        ariaLabel="整包配置脱敏预览"
      />
    </>
  );
}

function useProfilePreviewData(aggregateId: number, active: boolean) {
  const preview = useQuery({
    queryKey: queryKeys.aggregateProfilePreview(aggregateId),
    queryFn: () => api.aggregateProfilePreview(aggregateId),
    enabled: active,
  });
  return preview.data?.data;
}

export function ProfilePreviewSection({
  aggregate,
  active,
  downloading = false,
  onDownload,
}: {
  aggregate: Aggregate;
  active: boolean;
  downloading?: boolean;
  onDownload: () => void;
}) {
  const preview = useQuery({
    queryKey: queryKeys.aggregateProfilePreview(aggregate.id),
    queryFn: () => api.aggregateProfilePreview(aggregate.id),
    enabled: active,
  });
  const links = usePrepareProfileLinks(aggregate.id);
  const data = useProfilePreviewData(aggregate.id, active);
  const warnings = data ? visibleWarnings(data.warnings) : [];
  return (
    <div className="flex flex-col gap-3">
      {previewToolbar({
        fetching: preview.isFetching,
        downloading,
        content: data?.content ? String(data.content) : undefined,
        onRefresh: () => void preview.refetch(),
        onDownload,
      })}
      {preview.isPending ? <LoadingState variant="form" rows={5} /> : null}
      {preview.isError ? (
        <ErrorState
          compact
          title={profileErrorTitle(preview.error)}
          message={aggregateErrorDescription(preview.error, 'preview')}
          onRetry={() => void preview.refetch()}
        />
      ) : null}
      {data ? <ProfilePreviewResult data={data} warnings={warnings} links={links} /> : null}
    </div>
  );
}
