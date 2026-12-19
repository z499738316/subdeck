import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { PluginHostDetail } from '@/lib/contracts/generated';
import { formatBytes, formatDateTime, formatDuration, formatRelative } from '@/lib/format';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/components/common/status-chip';
import {
  detailSourceText,
  errorLabel,
  permissionViews,
  statusLabel,
  statusTone,
  typeLabel,
} from './plugin-ui-model';

type SettingKey = 'autoUpdate' | 'autoRestart';

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-title-sm font-semibold text-text">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-hint text-dim">{label}</div>
      <div className="break-words text-[13px] text-text">{children}</div>
    </div>
  );
}

function OverviewSection({ detail }: { detail: PluginHostDetail }) {
  return (
    <DetailSection title="概况">
      <div className="grid gap-3 md:grid-cols-2">
        <Fact label="状态">
          <StatusChip tone={statusTone(detail.status)}>{statusLabel(detail.status)}</StatusChip>
        </Fact>
        <Fact label="类型">{typeLabel(detail.type)}</Fact>
        <Fact label="插件 ID">
          <span className="font-mono">{detail.id}</span>
        </Fact>
        <Fact label="当前版本">
          <span className="font-mono">v{detail.currentVersion}</span>
        </Fact>
        <Fact label="上一版本">{detail.previousVersion ? `v${detail.previousVersion}` : '—'}</Fact>
        <Fact label="运行时长">
          {detail.uptimeSeconds !== null ? formatDuration(detail.uptimeSeconds) : '—'}
        </Fact>
        <Fact label="安装时间">{formatDateTime(detail.installedAt)}</Fact>
        <Fact label="更新时间">{formatDateTime(detail.updatedAt)}</Fact>
        <Fact label="菜单">
          {detail.menu ? `${detail.menu.label} · /plugins/${detail.id}` : '无'}
        </Fact>
        <Fact label="配置生效方式">{detail.configReload === 'live' ? '立即生效' : '需要重启'}</Fact>
        <Fact label="配置完成度">
          {detail.configComplete ? '完整' : <StatusChip tone="warn">需配置</StatusChip>}
        </Fact>
      </div>
    </DetailSection>
  );
}

function SourceAndPermissions({ detail }: { detail: PluginHostDetail }) {
  const views = permissionViews(detail.permissionsFull);
  return (
    <>
      <DetailSection title="来源">
        <div className="break-all font-mono text-meta text-text">{detailSourceText(detail)}</div>
        {detail.source.lockfileSha256 ? (
          <div className="break-all font-mono text-meta text-muted">
            lockfile SHA-256 {detail.source.lockfileSha256}
          </div>
        ) : null}
      </DetailSection>
      <DetailSection title="权限">
        {views.length ? (
          <div className="flex flex-wrap gap-1.5">
            {views.map((view) => (
              <span
                key={view.key}
                className={`inline-flex h-7 items-center rounded-sm border px-2 text-hint ${view.warn ? 'border-warn bg-warn-soft text-warn' : 'border-border bg-surface-sunken text-text-soft'}`}
              >
                {view.label}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-meta text-dim">未声明任何权限</div>
        )}
      </DetailSection>
    </>
  );
}

function DataUsageSection({ detail }: { detail: PluginHostDetail }) {
  return (
    <DetailSection title="数据占用">
      <div className="grid gap-3 md:grid-cols-2">
        <Fact label="数据目录">
          {detail.dataBytes === null ? '—' : formatBytes(detail.dataBytes)}
        </Fact>
        <Fact label="日志">{detail.logBytes === null ? '—' : formatBytes(detail.logBytes)}</Fact>
      </div>
    </DetailSection>
  );
}

function ErrorHealthSection({ detail }: { detail: PluginHostDetail }) {
  return (
    <DetailSection title="最近错误与健康">
      {detail.lastError ? (
        <div className="rounded-sm border border-danger/40 bg-danger-soft p-2 text-meta text-danger">
          <AlertTriangle aria-hidden className="mr-1 inline size-3.5" />
          {errorLabel(detail.lastError.category)} · {formatRelative(detail.lastError.at)} ·{' '}
          {detail.lastError.message}
        </div>
      ) : (
        <div className="text-meta text-muted">无错误</div>
      )}
      <div className="text-meta text-muted">
        最近健康：{detail.healthAt ? formatRelative(detail.healthAt) : '—'}
      </div>
    </DetailSection>
  );
}

function AutoUpdateRow({
  detail,
  onSetting,
}: {
  detail: PluginHostDetail;
  onSetting: (key: SettingKey, value: boolean) => void;
}) {
  return (
    <label htmlFor="detail-auto-update-switch" className="flex items-center justify-between gap-3">
      <span className="space-y-0.5">
        <span id="detail-auto-update" className="block text-label text-text">
          自动更新
        </span>
        <span className="block text-hint text-dim">
          {detail.sourceKind === 'git'
            ? '每天检查一次；仅版本更高、兼容且无新增权限时自动升级，失败自动回滚旧版本。'
            : '上传来源不支持自动更新，请上传新包升级。'}
        </span>
      </span>
      <Switch
        id="detail-auto-update-switch"
        aria-labelledby="detail-auto-update"
        data-testid="plugin-detail-auto-update"
        checked={detail.sourceKind === 'git' && detail.autoUpdate}
        disabled={detail.sourceKind !== 'git'}
        onCheckedChange={(next) => onSetting('autoUpdate', next)}
      />
    </label>
  );
}

function AutoRestartRow({
  detail,
  onSetting,
}: {
  detail: PluginHostDetail;
  onSetting: (key: SettingKey, value: boolean) => void;
}) {
  return (
    <label htmlFor="detail-auto-restart-switch" className="flex items-center justify-between gap-3">
      <span className="space-y-0.5">
        <span id="detail-auto-restart" className="block text-label text-text">
          自动重启
        </span>
        <span className="block text-hint text-dim">
          异常退出后 10 分钟内最多自动重启 1 次；手动启动会重置计数。
        </span>
      </span>
      <Switch
        id="detail-auto-restart-switch"
        aria-labelledby="detail-auto-restart"
        data-testid="plugin-detail-auto-restart"
        checked={detail.autoRestart}
        onCheckedChange={(next) => onSetting('autoRestart', next)}
      />
    </label>
  );
}

function AutoBehaviorSection({
  detail,
  onSetting,
}: {
  detail: PluginHostDetail;
  onSetting: (key: SettingKey, value: boolean) => void;
}) {
  return (
    <DetailSection title="自动行为">
      <div className="space-y-2 rounded-md border border-border-soft bg-surface-sunken p-3">
        <AutoUpdateRow detail={detail} onSetting={onSetting} />
        <AutoRestartRow detail={detail} onSetting={onSetting} />
      </div>
    </DetailSection>
  );
}

function DataAndBehavior({
  detail,
  onSetting,
}: {
  detail: PluginHostDetail;
  onSetting: (key: SettingKey, value: boolean) => void;
}) {
  return (
    <>
      <DataUsageSection detail={detail} />
      <ErrorHealthSection detail={detail} />
      <AutoBehaviorSection detail={detail} onSetting={onSetting} />
    </>
  );
}

export { OverviewSection, SourceAndPermissions, DataAndBehavior };
