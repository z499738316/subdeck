import { formatBytes, formatDateTime } from '@/lib/format';
import type { ResourceDetail } from '@/lib/api-types';
import type { ContentStats } from './editor-stats';
import { contentLanguageLabel } from './editor-stats';

export function EditorStatusBar({
  resource,
  stats,
  dirty,
  validationMessage,
}: {
  resource: ResourceDetail;
  stats: ContentStats;
  dirty: boolean;
  validationMessage?: string | null;
}) {
  return (
    <div
      data-testid="editor-status-bar"
      className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-sm border border-border-soft bg-surface px-3 py-1.5 font-mono text-meta text-muted"
    >
      <span>{contentLanguageLabel(resource)}</span>
      <span>{stats.lines} 行</span>
      <span>{formatBytes(stats.bytes)}</span>
      <span>{stats.entries} 条</span>
      <span className={dirty ? 'text-warn' : 'text-success'}>{dirty ? '未保存' : '已保存'}</span>
      <span className="ml-auto truncate text-dim">
        {validationMessage || `最近更新 ${formatDateTime(resource.updatedAt)}`}
      </span>
    </div>
  );
}
