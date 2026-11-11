import { GitCompare, RotateCcw } from 'lucide-react';
import type { JsonObject } from '@/lib/api-types';
import { formatDateTime } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { CodeEditor } from '@/components/common/code-editor';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { InlineNote } from './ui-bits';

export interface VersionMeta {
  id: number;
  versionNo: number;
  createdAt: string;
  sourceLabel: string;
  actor: string;
  contentBytes: number;
  isCurrent: boolean;
  restoredFromVersionNo: number | null;
}

export function toVersion(value: JsonObject): VersionMeta {
  return {
    id: Number(value.id) || 0,
    versionNo: Number(value.versionNo) || 0,
    createdAt: String(value.createdAt || ''),
    sourceLabel: String(value.sourceLabel || '保存'),
    actor: String(value.actor || ''),
    contentBytes: Number(value.contentBytes) || 0,
    isCurrent: value.isCurrent === true,
    restoredFromVersionNo:
      value.restoredFromVersionNo === null || value.restoredFromVersionNo === undefined
        ? null
        : Number(value.restoredFromVersionNo),
  };
}

function VersionRows({
  items,
  onCompare,
  onRestore,
}: {
  items: VersionMeta[];
  onCompare: (version: VersionMeta) => void;
  onRestore: (version: VersionMeta) => void;
}) {
  return (
    <div className="flex flex-col divide-y divide-border-soft rounded-sm border border-border-soft">
      {items.map((version) => (
        <div key={version.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
          <span className="font-mono text-label font-semibold text-text">v{version.versionNo}</span>
          <span className="text-meta text-muted">{formatDateTime(version.createdAt)}</span>
          <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-meta text-text-soft">
            {version.sourceLabel}
          </span>
          {version.isCurrent ? (
            <span className="rounded-xs border border-success/40 bg-success-soft px-1.5 py-0.5 text-meta text-success">
              当前
            </span>
          ) : null}
          {version.restoredFromVersionNo ? (
            <span className="text-meta text-dim">恢复自 v{version.restoredFromVersionNo}</span>
          ) : null}
          <span className="text-meta text-dim">{version.actor || '未知操作者'}</span>
          <span className="ml-auto flex gap-1">
            <Button variant="ghost" size="sm" onClick={() => onCompare(version)}>
              <GitCompare aria-hidden className="size-3.5" />
              对比当前
            </Button>
            <Button
              variant="danger-outline"
              size="sm"
              disabled={version.isCurrent}
              onClick={() => onRestore(version)}
            >
              <RotateCcw aria-hidden className="size-3.5" />
              恢复
            </Button>
          </span>
        </div>
      ))}
    </div>
  );
}

function DiffView({ diff }: { diff: JsonObject }) {
  const summary = (diff.summary as JsonObject) || {};
  const changed = Array.isArray(summary.changed) ? summary.changed : [];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-meta text-muted">
        <span>
          对比 v{Number((diff.from as JsonObject)?.versionNo) || '—'} → v
          {Number((diff.to as JsonObject)?.versionNo) || '—'}
        </span>
        {changed.length ? (
          <span>变更：{changed.map((item) => String(item)).join('、')}</span>
        ) : (
          <span>内容一致</span>
        )}
        <span className="text-dim">密钥字段已脱敏</span>
      </div>
      <CodeEditor
        language="yaml"
        value={String(diff.toText || '')}
        diff={String(diff.fromText || '')}
        readOnly
        height={420}
        ariaLabel="整包配置版本差异"
      />
    </div>
  );
}

export function VersionBody({
  versions,
  items,
  diff,
  diffOpen,
  onCompare,
  onRestore,
}: {
  versions: {
    data?: JsonObject;
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => void;
  };
  items: VersionMeta[];
  diff: {
    data?: JsonObject;
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => void;
  };
  diffOpen: boolean;
  onCompare: (version: VersionMeta) => void;
  onRestore: (version: VersionMeta) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {versions.isPending ? <LoadingState variant="table" rows={5} /> : null}
      {versions.isError ? (
        <ErrorState compact error={versions.error} onRetry={versions.refetch} />
      ) : null}
      {versions.data ? (
        items.length ? (
          <VersionRows items={items} onCompare={onCompare} onRestore={onRestore} />
        ) : (
          <InlineNote>还没有历史版本；首次保存或恢复后会记录。</InlineNote>
        )
      ) : null}
      {diffOpen ? (
        <>
          {diff.isPending ? <LoadingState variant="form" rows={4} /> : null}
          {diff.isError ? <ErrorState compact error={diff.error} onRetry={diff.refetch} /> : null}
          {diff.data ? <DiffView diff={diff.data} /> : null}
        </>
      ) : null}
    </div>
  );
}

export function VersionConfirmDialogs({
  restoreTarget,
  onRestoreOpenChange,
  conflict,
  onConflictChange,
  busy,
  onRestore,
  onForceRestore,
}: {
  restoreTarget: VersionMeta | null;
  onRestoreOpenChange: (open: boolean) => void;
  conflict: boolean;
  onConflictChange: (open: boolean) => void;
  busy: boolean;
  onRestore: () => void;
  onForceRestore: () => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={Boolean(restoreTarget)}
        onOpenChange={onRestoreOpenChange}
        title={`恢复 v${restoreTarget?.versionNo || ''}？`}
        description="当前整包配置会被该版本覆盖；订阅、规则集、策略组和设置都会回退。密钥保持不变。"
        tone="danger"
        confirmLabel="恢复此版本"
        requireCheckbox="我了解当前配置会被覆盖并记录为新版本"
        loading={busy}
        onConfirm={onRestore}
      />
      <ConfirmDialog
        open={conflict}
        onOpenChange={onConflictChange}
        title="配置已在其他地方被修改"
        description="继续恢复会覆盖其他人的修改。确认强制恢复？"
        tone="danger"
        confirmLabel="强制恢复"
        loading={busy}
        onConfirm={onForceRestore}
      />
    </>
  );
}
