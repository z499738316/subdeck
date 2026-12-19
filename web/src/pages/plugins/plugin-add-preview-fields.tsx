import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import type { PluginHostPreview } from '@/lib/contracts/generated';
import { ApiError, errorMessage } from '@/lib/errors';
import { Checkbox } from '@/components/ui/checkbox';
import {
  HOST_API_LABELS,
  errorLabel,
  permissionViews,
  previewCompatibilityText,
  typeLabel,
} from './plugin-ui-model';

function PreviewPermissions({ preview }: { preview: PluginHostPreview }) {
  const views = permissionViews(preview.permissions);
  return (
    <div className="space-y-2">
      <div className="text-label font-medium text-text-soft">需要权限</div>
      {views.length ? (
        <div className="flex flex-wrap gap-1.5">
          {views.map((view) => (
            <span
              key={view.key}
              className={`inline-flex h-7 items-center gap-1 rounded-sm border px-2 text-hint ${
                view.warn
                  ? 'border-warn bg-warn-soft text-warn'
                  : 'border-border bg-surface-sunken text-text-soft'
              }`}
              title={view.detail}
            >
              <Check aria-hidden className="size-3" />
              {view.label}
            </span>
          ))}
        </div>
      ) : (
        <div className="text-meta text-dim">无需额外权限</div>
      )}
      {preview.risk.risks.length ? (
        <div
          role="note"
          className="rounded-sm border border-warn bg-warn-soft p-2 text-meta text-text-soft"
        >
          <AlertTriangle aria-hidden className="mr-1 inline size-3.5 text-warn" />
          {preview.risk.risks.join(' ')}
        </div>
      ) : null}
    </div>
  );
}

function PreviewInfo({ preview }: { preview: PluginHostPreview }) {
  const sourceText =
    preview.sourceKind === 'upload'
      ? `包 SHA-256 ${preview.archiveSha256 || '—'}`
      : `路径 ${preview.source.path || '/'} @ ${preview.source.ref || '默认分支'} · commit ${preview.resolvedCommit || '—'}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-title-sm font-semibold text-text">{preview.name}</span>
        <span className="font-mono text-meta text-muted">v{preview.manifest.version}</span>
        <span className="text-meta text-muted">{typeLabel(preview.type)}</span>
        <span className="text-meta text-muted">{previewCompatibilityText(preview)}</span>
      </div>
      <div className="grid gap-2 text-meta md:grid-cols-2">
        <div>
          <span className="text-dim">插件 ID：</span>
          <span className="font-mono text-text">{preview.manifest.id}</span>
        </div>
        <div>
          <span className="text-dim">数据版本：</span>
          <span className="text-text">{preview.dataVersion}</span>
        </div>
        <div className="break-all md:col-span-2">
          <span className="text-dim">来源：</span>
          <span className="font-mono text-text">{sourceText}</span>
        </div>
      </div>
      {preview.description ? <p className="text-meta text-muted">{preview.description}</p> : null}
      {preview.configFields.length ? (
        <div className="text-meta text-muted">
          配置项（{preview.configFields.length}）：
          {preview.configFields.map((f) => f.label).join('、')}
        </div>
      ) : (
        <div className="text-meta text-dim">无配置项</div>
      )}
    </div>
  );
}

function upgradeAddedLabels(added: PluginHostPreview['permissionAdded']): string[] {
  return [
    ...(added.publicHttpAdded ? ['公共 HTTP 路由'] : []),
    ...(added.allowPrivateNetworkAdded ? ['访问内网面板'] : []),
    ...added.networkAdded.map((item) => `出站网络 ${item}`),
    ...added.hostApiAdded.map((item) => HOST_API_LABELS[item] || item),
  ];
}

function UpgradeAck({
  ack,
  onAck,
  added,
  forced,
}: {
  ack: boolean;
  onAck: (value: boolean) => void;
  added: PluginHostPreview['permissionAdded'];
  forced: boolean;
}) {
  return (
    <>
      <div className="text-meta text-dim">
        升级失败会自动回滚到当前版本并恢复原运行状态；新版本目录清理，不影响现有数据。
      </div>
      <label
        htmlFor="plugin-ack-permissions"
        className="flex items-center gap-2 text-label text-text-soft"
      >
        <Checkbox
          id="plugin-ack-permissions"
          checked={ack}
          data-testid="plugin-ack-permissions"
          onCheckedChange={(value) => onAck(value === true)}
        />
        {added.hasAdded ? '我已知晓新增权限，确认升级' : '我已知晓风险，确认升级'}
      </label>
      <div className="sr-only">{forced ? '强制快照' : ''}</div>
    </>
  );
}

function UpgradeFields({
  preview,
  ack,
  onAck,
  backup,
  onBackup,
}: {
  preview: PluginHostPreview;
  ack: boolean;
  onAck: (value: boolean) => void;
  backup: boolean;
  onBackup: (value: boolean) => void;
}) {
  const added = preview.permissionAdded;
  const forced = preview.needsMigrate;
  const addedLabels = upgradeAddedLabels(added);
  return (
    <div className="space-y-3">
      <div className="text-label text-text">
        当前版本 v{preview.existing?.version} → 新版本 v{preview.manifest.version}
      </div>
      {added.hasAdded ? (
        <div className="rounded-sm border border-warn bg-warn-soft p-2 text-meta text-text-soft">
          <div className="font-medium text-warn">新版本新增以下权限，需重新确认</div>
          <div className="mt-1">{addedLabels.join('、')}</div>
        </div>
      ) : (
        <div className="text-meta text-muted">权限无变化</div>
      )}
      {preview.needsMigrate && preview.dataVersionChange ? (
        <div className="rounded-sm border border-warn bg-warn-soft p-2 text-meta text-text-soft">
          将执行数据迁移（v{preview.dataVersionChange.from} → v{preview.dataVersionChange.to}
          ）；升级前强制创建数据快照（不可取消）
        </div>
      ) : (
        <label
          htmlFor="plugin-preupgrade-backup"
          className="flex items-center gap-2 text-label text-text-soft"
        >
          <Checkbox
            id="plugin-preupgrade-backup"
            checked={backup}
            data-testid="plugin-preupgrade-backup"
            onCheckedChange={(value) => onBackup(value === true)}
          />
          升级前备份插件数据
        </label>
      )}
      <UpgradeAck ack={ack} onAck={onAck} added={added} forced={forced} />
    </div>
  );
}

function ProgressPanel({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="space-y-2 rounded-sm border border-border-soft bg-surface-sunken p-3"
    >
      <div className="flex items-center gap-2 text-body text-text">
        <Loader2 aria-hidden className="size-4 animate-spin text-accent" />
        {label}
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
        <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
      </div>
    </div>
  );
}

function ErrorPanel({ error, title }: { error: unknown; title: string }) {
  const apiError = error instanceof ApiError ? error : null;
  const rolled =
    apiError?.details && typeof apiError.details === 'object'
      ? (apiError.details as { rolledBack?: unknown; previousVersion?: unknown })
      : null;
  const code = apiError?.code || '';
  return (
    <div
      role="alert"
      data-testid="plugin-preview-error"
      className="space-y-1 rounded-sm border border-danger/40 bg-danger-soft p-3 text-meta"
    >
      <div className="font-medium text-danger">{code ? errorLabel(code) : title}</div>
      <div className="text-text-soft">{errorMessage(error)}</div>
      {rolled?.rolledBack === true && typeof rolled.previousVersion === 'string' ? (
        <div className="text-text-soft">
          已自动回滚到 v{rolled.previousVersion}，原版本继续可用。
        </div>
      ) : null}
    </div>
  );
}

export { PreviewPermissions, PreviewInfo, UpgradeFields, ProgressPanel, ErrorPanel };
