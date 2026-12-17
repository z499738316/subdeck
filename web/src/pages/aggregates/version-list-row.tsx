import { GitCompare, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatBytes, formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { actorLabel, versionSummaryText, type VersionMeta } from './version-model';

interface VersionSelectCheckboxProps {
  version: VersionMeta;
  selected: boolean;
  disabled: boolean;
  maxed: boolean;
  onToggle: (version: VersionMeta) => void;
}

function VersionSelectCheckbox({
  version,
  selected,
  disabled,
  maxed,
  onToggle,
}: VersionSelectCheckboxProps) {
  const title = !selected && maxed ? '最多对比 2 个版本' : undefined;
  return (
    <label
      className={cn(
        'inline-flex min-h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center max-lg:min-h-11 max-lg:min-w-11',
        disabled && 'cursor-not-allowed opacity-60',
      )}
      title={title}
    >
      <input
        type="checkbox"
        className="size-4 accent-[var(--color-accent-fill)]"
        checked={selected}
        aria-checked={selected}
        aria-label={`选择 v${version.versionNo} 用于对比`}
        title={title}
        disabled={disabled}
        onChange={() => onToggle(version)}
      />
    </label>
  );
}

function VersionRowHeader({
  version,
  selected,
  disabled,
  maxed,
  onToggle,
}: VersionSelectCheckboxProps) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <VersionSelectCheckbox
        version={version}
        selected={selected}
        disabled={disabled}
        maxed={maxed}
        onToggle={onToggle}
      />
      <span className="font-mono text-label font-semibold text-text">v{version.versionNo}</span>
      {version.isCurrent ? <Badge tone="success">当前</Badge> : null}
      <Badge tone="neutral">{version.sourceLabel}</Badge>
      {version.restoredFromVersionNo ? (
        <span className="text-meta text-dim">恢复自 v{version.restoredFromVersionNo}</span>
      ) : null}
    </div>
  );
}

function VersionRowMetaLine({ version }: { version: VersionMeta }) {
  const line = `${formatDateTime(version.createdAt)} · ${actorLabel(version.actor)} · ${formatBytes(version.contentBytes)}`;
  return (
    <p className="min-w-0 break-words text-meta text-muted" title={line}>
      {formatDateTime(version.createdAt)} · {actorLabel(version.actor)} ·{' '}
      {formatBytes(version.contentBytes)}
    </p>
  );
}

interface VersionRowActionsProps {
  version: VersionMeta;
  busy: boolean;
  hasCurrent: boolean;
  revisionReady: boolean;
  revisionLoading: boolean;
  onView: (version: VersionMeta) => void;
  onCompareCurrent: (version: VersionMeta) => void;
  onRestore: (version: VersionMeta) => void;
}

function restoreTitle(version: VersionMeta, revisionReady: boolean, revisionLoading: boolean) {
  if (version.isCurrent) return '当前版本，无需恢复';
  if (!revisionReady) return revisionLoading ? '正在读取当前修订' : '当前修订未知';
  return undefined;
}

function VersionRowActions({
  version,
  busy,
  hasCurrent,
  revisionReady,
  revisionLoading,
  onView,
  onCompareCurrent,
  onRestore,
}: VersionRowActionsProps) {
  const restoreDisabled = busy || version.isCurrent || !revisionReady;
  return (
    <div className="flex flex-wrap gap-1">
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        aria-label={`查看内容 v${version.versionNo}`}
        onClick={() => onView(version)}
      >
        查看内容
      </Button>
      {version.isCurrent ? null : (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || !hasCurrent}
          title={hasCurrent ? undefined : '当前版本未知'}
          aria-label={`对比当前 v${version.versionNo}`}
          onClick={() => onCompareCurrent(version)}
        >
          <GitCompare aria-hidden className="size-3.5" />
          对比当前
        </Button>
      )}
      <Button
        variant="danger-outline"
        size="sm"
        disabled={restoreDisabled}
        title={restoreTitle(version, revisionReady, revisionLoading)}
        aria-label={`恢复 v${version.versionNo}`}
        onClick={() => onRestore(version)}
      >
        <RotateCcw aria-hidden className="size-3.5" />
        恢复
      </Button>
    </div>
  );
}

export interface VersionListRowProps {
  version: VersionMeta;
  selected: boolean;
  maxed: boolean;
  busy: boolean;
  hasCurrent: boolean;
  revisionReady: boolean;
  revisionLoading: boolean;
  onToggle: (version: VersionMeta) => void;
  onView: (version: VersionMeta) => void;
  onCompareCurrent: (version: VersionMeta) => void;
  onRestore: (version: VersionMeta) => void;
}

export function VersionListRow({ version, selected, ...rest }: VersionListRowProps) {
  const summary = versionSummaryText(version.summary);
  const checkboxDisabled = rest.busy || (!selected && rest.maxed);
  return (
    <li
      className={cn(
        'min-w-0 rounded-sm border bg-surface p-2.5',
        selected ? 'border-accent bg-accent-soft' : 'border-border-soft',
      )}
      data-testid={`version-row-${version.id}`}
    >
      <VersionRowHeader
        version={version}
        selected={selected}
        disabled={checkboxDisabled}
        maxed={rest.maxed}
        onToggle={rest.onToggle}
      />
      <VersionRowMetaLine version={version} />
      <p className="line-clamp-2 break-words text-meta text-muted" title={summary}>
        {summary}
      </p>
      <div className="mt-1.5">
        <VersionRowActions
          version={version}
          busy={rest.busy}
          hasCurrent={rest.hasCurrent}
          revisionReady={rest.revisionReady}
          revisionLoading={rest.revisionLoading}
          onView={rest.onView}
          onCompareCurrent={rest.onCompareCurrent}
          onRestore={rest.onRestore}
        />
      </div>
    </li>
  );
}
