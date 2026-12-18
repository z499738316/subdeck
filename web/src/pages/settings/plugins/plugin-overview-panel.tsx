import { AlertTriangle } from 'lucide-react';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import type { PluginDetail } from '@/lib/contracts/generated';
import { formatBytes, formatDateTime } from '@/lib/format';
import {
  errorCategoryLabel,
  isOfficialExamplePlugin,
  officialScopeText,
  pluginStatusOf,
} from './plugin-model';

function OverviewManifest({ plugin }: { plugin: PluginDetail }) {
  const fields: Array<[string, string, boolean?]> = [
    ['插件 ID', plugin.id, true],
    ['版本', `v${plugin.version}`, true],
    ['扩展点', '规则输出转换（rules.output.transform）', true],
    ['接口版本', String(plugin.apiVersion)],
    ['入口', 'index.mjs', true],
    ['源码大小', formatBytes(plugin.sourceBytes)],
    ['创建时间', formatDateTime(plugin.createdAt)],
    ['更新时间', formatDateTime(plugin.updatedAt)],
  ];
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-meta min-[720px]:grid-cols-2">
        {fields.map(([label, value, mono]) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-hint text-dim">{label}</dt>
            <dd
              className={mono ? 'break-all font-mono text-text-soft' : 'break-words text-text-soft'}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="break-words text-body text-text-soft">{plugin.description}</p>
      {isOfficialExamplePlugin(plugin.id) ? (
        <p data-testid="plugin-official-example-note" className="text-meta text-muted">
          {officialScopeText()}
        </p>
      ) : null}
    </div>
  );
}

function AutoDisabledBanner({ plugin }: { plugin: PluginDetail }) {
  const last = plugin.lastError;
  const recent = last
    ? `最近错误：${errorCategoryLabel(last.category)}（${formatDateTime(last.at)}）`
    : '最近错误：—';
  return (
    <div
      data-testid="plugin-auto-disabled-banner"
      className="flex gap-2 rounded-sm border border-warn/50 bg-warn-soft p-3 text-meta text-warn"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-semibold">自动停用</p>
        <p className="break-words">
          连续失败后自动停用，公开输出保持原文。{recent}
          {last ? '。' : ''}
        </p>
        <p>检查源码并试运行后重新启用。</p>
      </div>
    </div>
  );
}

function OverviewStatus({ plugin }: { plugin: PluginDetail }) {
  const showBanner = !plugin.enabled && plugin.autoDisabled;
  const last = plugin.lastError;
  const showLastError = Boolean(last) && !showBanner;
  const noBindings = plugin.boundCount === 0;
  return (
    <div className="mt-4 flex flex-col gap-2">
      {showBanner ? <AutoDisabledBanner plugin={plugin} /> : null}
      {showLastError && last ? (
        <p data-testid="plugin-last-error" className="text-meta text-warn">
          最近错误：{errorCategoryLabel(last.category)} · {formatDateTime(last.at)}
        </p>
      ) : null}
      {plugin.enabled && noBindings ? (
        <p role="status" className="text-meta text-warn">
          启用但没有绑定，公开输出保持原文。
        </p>
      ) : null}
      {!plugin.enabled && noBindings ? (
        <p className="text-meta text-muted">
          先绑定至少一个规则聚合，再启用；未启用时公开输出保持原文。
        </p>
      ) : null}
    </div>
  );
}

function OverviewActions({
  plugin,
  onEnable,
  onDisable,
  onUpdate,
}: {
  plugin: PluginDetail;
  onEnable: () => void;
  onDisable: () => void;
  onUpdate: () => void;
}) {
  const noBindings = plugin.boundCount === 0;
  return (
    <>
      {plugin.enabled ? (
        <Button
          type="button"
          variant="secondary"
          size="md"
          onClick={onDisable}
          data-testid="action-disable-plugin"
        >
          停用
        </Button>
      ) : (
        <Button
          type="button"
          variant="primary"
          size="md"
          disabled={noBindings}
          title={noBindings ? '先绑定至少一个规则聚合再启用' : undefined}
          onClick={onEnable}
          data-testid="action-enable-plugin"
        >
          {plugin.autoDisabled ? '重新启用' : '启用'}
        </Button>
      )}
      <Button
        type="button"
        variant="secondary"
        size="md"
        onClick={onUpdate}
        data-testid="action-update-plugin"
      >
        更新
      </Button>
    </>
  );
}

export function PluginOverviewPanel({
  plugin,
  onEnable,
  onDisable,
  onUpdate,
}: {
  plugin: PluginDetail;
  onEnable: () => void;
  onDisable: () => void;
  onUpdate: () => void;
}) {
  const status = pluginStatusOf(plugin);
  return (
    <SectionPanel
      title={<span className="break-words">{plugin.name}</span>}
      meta={
        <StatusChip tone={status.tone} title={status.title} testId={`plugin-status-${plugin.id}`}>
          {status.label}
        </StatusChip>
      }
      actions={
        <OverviewActions
          plugin={plugin}
          onEnable={onEnable}
          onDisable={onDisable}
          onUpdate={onUpdate}
        />
      }
      data-testid="panel-plugin-detail"
    >
      <OverviewManifest plugin={plugin} />
      <OverviewStatus plugin={plugin} />
    </SectionPanel>
  );
}
