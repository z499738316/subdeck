import type { AggregateVersionDetailResponse } from '@/lib/contracts/generated';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { TruncationNote } from '@/components/common/truncation-note';
import { formatBytes, formatDateTime } from '@/lib/format';
import {
  actorLabel,
  contentLanguage,
  isNotFoundError,
  sourceLabelOf,
  truncationNotice,
  VERSION_EDITOR_HEIGHT_CLASS,
  type VersionScope,
  type VersionSelection,
  type VersionTarget,
} from './version-model';

export interface VersionDetailQueryLike {
  data?: AggregateVersionDetailResponse;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

function VersionDetailMeta({ detail }: { detail: AggregateVersionDetailResponse['data'] }) {
  const source = sourceLabelOf(detail.source || '', detail.sourceLabel || '');
  const line = `${source} · ${formatDateTime(detail.createdAt)} · ${actorLabel(detail.actor || '')} · ${formatBytes(detail.contentBytes)}`;
  return (
    <div className="flex flex-col gap-1">
      <p className="min-w-0 break-words text-meta text-muted" title={line}>
        {source} · {formatDateTime(detail.createdAt)} · {actorLabel(detail.actor || '')} ·{' '}
        {formatBytes(detail.contentBytes)}
      </p>
      <p className="text-meta text-muted">敏感字段不显示原值</p>
    </div>
  );
}

function VersionDetailContent({
  detail,
  versionNo,
  scope,
  target,
}: {
  detail: AggregateVersionDetailResponse['data'];
  versionNo: number;
  scope: VersionScope;
  target: VersionTarget | null;
}) {
  const content = typeof detail.content === 'string' ? detail.content : '';
  const truncation = truncationNotice(detail.truncated === true, detail.note || '');
  if (!content.trim()) {
    return (
      <>
        {truncation ? (
          <TruncationNote testId="version-detail-truncated">{truncation}</TruncationNote>
        ) : null}
        <EmptyState compact title="该版本没有可显示的配置内容" />
      </>
    );
  }
  const language = contentLanguage(detail.contentFormat, scope, target?.kind);
  return (
    <>
      {truncation ? (
        <TruncationNote testId="version-detail-truncated">{truncation}</TruncationNote>
      ) : null}
      <div className={VERSION_EDITOR_HEIGHT_CLASS}>
        <LazyCodeEditor
          language={language}
          value={content}
          readOnly
          height="100%"
          ariaLabel={`版本 v${versionNo} 只读配置`}
        />
      </div>
    </>
  );
}

function VersionDetailBody(props: {
  version: VersionSelection;
  scope: VersionScope;
  target: VersionTarget | null;
  query: VersionDetailQueryLike;
  onRefreshList: () => void;
}) {
  const { query, version, scope, target, onRefreshList } = props;
  if (query.isPending) {
    return <LoadingState variant="form" rows={4} label="正在读取版本内容" />;
  }
  if (query.isError) {
    if (isNotFoundError(query.error)) {
      return (
        <ErrorState
          compact
          title="版本内容读取失败"
          message="版本不存在或超过保留期，请刷新列表"
          retryLabel="刷新列表"
          onRetry={onRefreshList}
        />
      );
    }
    return (
      <ErrorState
        compact
        title="版本内容读取失败"
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const detail = query.data?.data;
  if (!detail) return null;
  const versionNo = detail.versionNo || version.versionNo;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <VersionDetailMeta detail={detail} />
      <VersionDetailContent detail={detail} versionNo={versionNo} scope={scope} target={target} />
    </div>
  );
}

export function VersionDetailPanel(props: {
  version: VersionSelection;
  scope: VersionScope;
  target: VersionTarget | null;
  query: VersionDetailQueryLike;
  onRefreshList: () => void;
}) {
  const versionNo = props.query.data?.data?.versionNo || props.version.versionNo;
  return (
    <section aria-label={`v${versionNo} 版本内容`} className="flex min-w-0 flex-col gap-2">
      <h3 className="break-words text-title-sm font-semibold text-text">v{versionNo} 版本内容</h3>
      <VersionDetailBody {...props} />
    </section>
  );
}
