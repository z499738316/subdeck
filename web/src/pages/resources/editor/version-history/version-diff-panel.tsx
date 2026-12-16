import type { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import type { ResourceVersionMeta } from '@/lib/contracts/generated';
import type { api } from '@/lib/api';
import {
  diffLineTexts,
  formatFieldValue,
  hasVisibleDiff,
  type VersionDiffPayload,
} from '../version-diff';

export function DiffPanel({
  diff,
  from,
  to,
}: {
  diff: ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.resourceVersionDiff>>>>;
  from?: ResourceVersionMeta;
  to?: ResourceVersionMeta;
}) {
  if (!from || !to) {
    return (
      <div className="flex min-h-[320px] items-center justify-center rounded-sm border border-dashed border-border-strong bg-surface/60 px-4 text-center text-body text-muted">
        从左侧选择两个不同版本查看差异
      </div>
    );
  }
  if (diff.isPending) return <LoadingState variant="table" rows={10} />;
  if (diff.isError) {
    return <ErrorState error={diff.error} compact onRetry={() => void diff.refetch()} />;
  }
  const payload = diff.data.data;
  const texts = diffLineTexts(payload.lines);
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <DiffMeta payload={payload} from={from} to={to} />
      {hasVisibleDiff(payload) ? (
        <div className="min-h-[280px] flex-1">
          <LazyCodeEditor
            value={texts.newText}
            diff={texts.oldText}
            readOnly
            height="min(58dvh, 560px)"
            ariaLabel="版本差异"
          />
        </div>
      ) : (
        <EmptyState
          compact
          title="两个版本内容相同"
          description="元信息可能不同，但正文没有差异。"
        />
      )}
      <DiffFieldsTable fields={payload.fields} />
    </div>
  );
}

function DiffMeta({
  payload,
  from,
  to,
}: {
  payload: VersionDiffPayload;
  from: ResourceVersionMeta;
  to: ResourceVersionMeta;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
        <span className="font-mono">
          v{from.versionNo} → v{to.versionNo}
        </span>
        <span>+{payload.counts?.addedLines ?? 0} 行</span>
        <span>-{payload.counts?.removedLines ?? 0} 行</span>
        <span>{payload.counts?.changedFields ?? 0} 个字段</span>
      </div>
      {payload.truncated ? (
        <p className="flex items-center gap-1.5 rounded-sm border border-warn/50 bg-warn-soft px-2 py-1.5 text-meta text-warn">
          <AlertTriangle aria-hidden className="size-3.5" />
          差异过大，仅显示前 600 行。
        </p>
      ) : null}
      {payload.redaction?.applied ? (
        <p className="rounded-sm border border-warn/50 bg-warn-soft px-2 py-1.5 text-meta text-warn">
          敏感字段已脱敏：{payload.redaction.sensitiveKeys?.join('、') || '密钥/token'}
        </p>
      ) : null}
    </>
  );
}

function DiffFieldsTable({ fields }: { fields?: VersionDiffPayload['fields'] }) {
  if (!fields?.length) return null;
  return (
    <div className="max-h-40 overflow-y-auto rounded-sm border border-border-soft">
      <table className="w-full text-meta">
        <thead className="bg-surface-sunken text-left text-muted">
          <tr>
            <th className="px-2 py-1 font-medium">字段</th>
            <th className="px-2 py-1 font-medium">旧值</th>
            <th className="px-2 py-1 font-medium">新值</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field.key} className="border-t border-border-soft">
              <td className="px-2 py-1 text-text-soft">{field.label}</td>
              <td className="max-w-[240px] truncate px-2 py-1 text-muted">
                {formatFieldValue(field.oldValue)}
              </td>
              <td className="max-w-[240px] truncate px-2 py-1 text-text-soft">
                {formatFieldValue(field.newValue)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
