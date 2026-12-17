import type { AggregateDiffResponse } from '@/lib/contracts/generated';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { TruncationNote } from '@/components/common/truncation-note';
import {
  contentLanguage,
  diffSummaryText,
  truncationNotice,
  VERSION_EDITOR_HEIGHT_CLASS,
  type VersionScope,
  type VersionSelection,
  type VersionTarget,
} from './version-model';

export interface VersionDiffQueryLike {
  data?: AggregateDiffResponse;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

function DiffSummaryRow({
  summary,
  identical,
  redaction,
}: {
  summary: unknown;
  identical: boolean;
  redaction: boolean;
}) {
  const changed = diffSummaryText(summary);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
        {changed ? <span className="break-words">{changed}</span> : null}
        <span>{identical ? '内容一致' : '内容有差异'}</span>
        {redaction ? <span>敏感字段不显示原值</span> : null}
      </div>
    </div>
  );
}

function DiffNotice({ truncated, note }: { truncated: boolean; note: string }) {
  const truncation = truncationNotice(truncated, note);
  const plainNote = truncation ? (note.trim() === truncation ? '' : note.trim()) : note.trim();
  return (
    <>
      {truncation ? (
        <TruncationNote testId="version-diff-truncated">{truncation}</TruncationNote>
      ) : null}
      {plainNote ? <p className="break-words text-meta text-muted">{plainNote}</p> : null}
    </>
  );
}

function DiffEditor({
  payload,
  scope,
  target,
}: {
  payload: AggregateDiffResponse['data'];
  scope: VersionScope;
  target: VersionTarget | null;
}) {
  const fromText = typeof payload.fromText === 'string' ? payload.fromText : '';
  const toText = typeof payload.toText === 'string' ? payload.toText : '';
  if (payload.identical === true) {
    return <EmptyState compact title="两个版本内容相同" description="配置正文没有差异。" />;
  }
  if (!fromText && !toText) {
    return <EmptyState compact title="没有可显示的文本差异" />;
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-meta text-muted">删除行带 −，新增行带 +</p>
      <div className={VERSION_EDITOR_HEIGHT_CLASS}>
        <LazyCodeEditor
          language={contentLanguage(null, scope, target?.kind)}
          diff={fromText}
          value={toText}
          readOnly
          height="100%"
          ariaLabel="版本差异（只读）"
        />
      </div>
    </div>
  );
}

function DiffBody(props: {
  scope: VersionScope;
  target: VersionTarget | null;
  query: VersionDiffQueryLike;
}) {
  const { query, scope, target } = props;
  if (query.isPending) {
    return <LoadingState variant="form" rows={4} label="正在计算差异" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        compact
        title="版本差异读取失败"
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const payload = query.data?.data;
  if (!payload) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DiffSummaryRow
        summary={payload.summary}
        identical={payload.identical === true}
        redaction={payload.redaction === true}
      />
      <DiffNotice truncated={payload.truncated === true} note={payload.note || ''} />
      <DiffEditor payload={payload} scope={scope} target={target} />
    </div>
  );
}

export function VersionDiffPanel(props: {
  from: VersionSelection;
  to: VersionSelection;
  scope: VersionScope;
  target: VersionTarget | null;
  query: VersionDiffQueryLike;
}) {
  const payload = props.query.data?.data;
  const fromNo = payload?.from?.versionNo ?? props.from.versionNo;
  const toNo = payload?.to?.versionNo ?? props.to.versionNo;
  return (
    <section aria-label={`v${fromNo} 到 v${toNo} 版本差异`} className="flex min-w-0 flex-col gap-2">
      <h3 className="break-words font-mono text-title-sm font-semibold text-text">
        v{fromNo} → v{toNo}
      </h3>
      <DiffBody scope={props.scope} target={props.target} query={props.query} />
    </section>
  );
}
