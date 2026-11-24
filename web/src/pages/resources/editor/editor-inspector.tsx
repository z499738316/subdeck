import { CopyButton } from '@/components/common/copy-button';
import { SectionPanel } from '@/components/common/section-panel';
import { StatReadout } from '@/components/common/stat-readout';
import { StatusLamp, statusFromString } from '@/components/common/status-lamp';
import { Button } from '@/components/ui/button';
import { formatDuration, formatRelative } from '@/lib/format';
import type { ResourceDetail } from '@/lib/api-types';
import type { ContentStats } from './editor-stats';
import { publicAbsoluteUrl } from './editor-utils';

export interface EditorInspectorProps {
  resource: ResourceDetail;
  stats: ContentStats;
  hasStoredToken: boolean;
  onOpenSettings: () => void;
  onOpenVersions: () => void;
}

function publishPanel({
  resource,
  hasStoredToken,
  onOpenSettings,
}: {
  resource: ResourceDetail;
  hasStoredToken: boolean;
  onOpenSettings: () => void;
}) {
  return (
    <SectionPanel title="发布" dense>
      <div className="flex flex-col gap-2 text-meta">
        <div className="flex items-center gap-2">
          <StatusLamp
            status={statusFromString(resource.enabled ? 'enabled' : 'disabled')}
            label={resource.enabled ? '公开可访问' : '停用，公开地址返回 404'}
          />
        </div>
        <code className="break-all rounded-xs bg-surface-sunken px-2 py-1 text-text-soft">
          {resource.publicPath}
        </code>
        <div className="flex flex-wrap gap-1.5">
          <CopyButton
            value={publicAbsoluteUrl(resource.publicPath)}
            label="复制链接"
            size="sm"
            variant="secondary"
          />
          <Button variant="ghost" size="sm" onClick={onOpenSettings}>
            访问设置
          </Button>
        </div>
        <div className="flex items-center gap-1.5 text-muted">
          <StatusLamp
            status={hasStoredToken ? 'ok' : 'idle'}
            label={hasStoredToken ? '访问密钥已设置' : '无访问密钥'}
          />
        </div>
      </div>
    </SectionPanel>
  );
}

function sourcePanel({ resource }: { resource: ResourceDetail }) {
  return (
    <SectionPanel title="来源与更新" dense>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-meta">
        <dt className="text-muted">来源</dt>
        <dd className="min-w-0 break-all text-text-soft">{resource.sourceUrl || '未配置'}</dd>
        <dt className="text-muted">自动更新</dt>
        <dd className="text-text-soft">
          {resource.sourceAutoUpdate ? `每 ${formatDuration(resource.sourceInterval)}` : '关闭'}
        </dd>
        <dt className="text-muted">最近同步</dt>
        <dd className="text-text-soft">{formatRelative(resource.sourceSyncedAt)}</dd>
        <dt className="text-muted">最近校验</dt>
        <dd className="text-text-soft">{formatRelative(resource.sourceCheckedAt)}</dd>
      </dl>
      {resource.sourceError ? (
        <p className="mt-2 rounded-sm border border-danger/40 bg-danger-soft px-2 py-1.5 text-meta text-danger">
          {resource.sourceError}
        </p>
      ) : null}
    </SectionPanel>
  );
}

export function EditorInspector({
  resource,
  stats,
  hasStoredToken,
  onOpenSettings,
  onOpenVersions,
}: EditorInspectorProps) {
  return (
    <aside className="flex min-w-0 flex-col gap-3" aria-label="资源检查器">
      <SectionPanel title="内容统计" dense>
        <div className="grid grid-cols-2 gap-3">
          <StatReadout label="行数" value={stats.lines} />
          <StatReadout label="字节" value={stats.bytes} />
          <StatReadout label="条目" value={stats.entries} />
          <StatReadout label="版本" value={resource.revision} hint="当前修订号" />
        </div>
      </SectionPanel>
      {publishPanel({ resource, hasStoredToken, onOpenSettings })}
      {sourcePanel({ resource })}
      <SectionPanel title="历史" dense>
        <p className="text-meta text-muted">版本保留策略由服务端统一管理，不提供删除版本。</p>
        <Button variant="secondary" size="sm" className="mt-2" onClick={onOpenVersions}>
          查看历史版本
        </Button>
      </SectionPanel>
    </aside>
  );
}
