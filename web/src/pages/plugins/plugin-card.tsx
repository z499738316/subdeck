import { AlertTriangle, Pencil } from 'lucide-react';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import { pluginMenuLabel, pluginTitle } from '@/lib/plugin-name';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import {
  CardActions,
  CardDesc,
  CardHead,
  CardIdentity,
  CardMeta,
  CardShell,
} from '@/components/common/card-frame';
import { CardFacts } from '@/components/common/card-facts';
import { IconPod } from '@/components/common/icon-pod';
import { StatusChip } from '@/components/common/status-chip';
import { TypeBadge } from '@/components/common/type-badge';
import { formatRelative } from '@/lib/format';
import { pluginIcon } from '@/lib/plugin-icons';
import {
  errorLabel,
  fullPermissionSummary,
  shortPermissionSummary,
  stageLabel,
  statusLabel,
  statusTone,
  typeLabel,
} from './plugin-ui-model';
import { CardActionButtons, CardIconButtons } from './plugin-card-actions';

export type PluginActionKind =
  | 'start'
  | 'stop'
  | 'restart'
  | 'enable'
  | 'disable'
  | 'check'
  | 'upgrade'
  | 'rollback'
  | 'logs'
  | 'detail'
  | 'uninstall'
  | 'config'
  | 'display-name'
  | 'upload-upgrade';

export interface PluginCardProps {
  item: PluginHostSummary;
  pendingAction?: string;
  onAction: (item: PluginHostSummary, action: PluginActionKind) => void;
  onToggle: (item: PluginHostSummary, next: boolean) => void;
}

const POD_TONE: Record<string, string> = {
  connector: 'var(--color-accent)',
  'ai-adapter': 'var(--color-chart-5)',
  utility: 'var(--color-success)',
};

function metaOf(item: PluginHostSummary): { text: string; tone: string; title: string } {
  const transition = item.operation || ['starting', 'stopping', 'updating'].includes(item.status);
  if (item.status === 'error' && item.lastError) {
    const text = `最近错误：${errorLabel(item.lastError.category)}`;
    return { text, tone: 'text-warn', title: text };
  }
  if (transition) {
    const text = `${stageLabel(item.operation)} · 请稍候`;
    return { text, tone: 'text-info', title: text };
  }
  if (item.needsConfig)
    return { text: '需配置 · 必填项未完成', tone: 'text-warn', title: '需配置 · 必填项未完成' };
  if (item.status === 'running') {
    const text = item.healthAt ? `健康检查 ${formatRelative(item.healthAt)}` : '运行中';
    return { text, tone: 'text-success', title: text };
  }
  if (item.enabled)
    return { text: '已停止 · 保留配置与数据', tone: '', title: '已停止 · 保留配置与数据' };
  return { text: '未启用 · 菜单与页面不可用', tone: '', title: '未启用 · 菜单与页面不可用' };
}

function CardHeadSlot({
  item,
  busy,
  onToggle,
}: {
  item: PluginHostSummary;
  busy: boolean;
  onToggle: PluginCardProps['onToggle'];
}) {
  const transition =
    Boolean(item.operation) || ['starting', 'stopping', 'updating'].includes(item.status);
  const title = pluginTitle(item);
  return (
    <CardHead
      left={
        <>
          <TypeBadge label={typeLabel(item.type)} />
          <StatusChip tone={statusTone(item.status)} testId={`plugin-status-${item.id}`}>
            {statusLabel(item.status)}
          </StatusChip>
        </>
      }
      right={
        <Switch
          hitArea="card"
          checked={item.enabled}
          aria-label={item.enabled ? `禁用 ${title}` : `启用 ${title}`}
          data-testid={`plugin-toggle-${item.id}`}
          disabled={busy || transition}
          aria-busy={busy || undefined}
          onCheckedChange={(next) => onToggle(item, next)}
        />
      }
    />
  );
}

function metaTitle(item: PluginHostSummary): string {
  const first = metaOf(item);
  const second = item.updateAvailable
    ? item.updateTargetVersion
      ? `可升级 v${item.updateTargetVersion}`
      : '可升级 · 有新版本'
    : '';
  return second ? `${first.text} · ${second}` : first.text;
}

function CardMetaSlot({ item }: { item: PluginHostSummary }) {
  const meta = metaOf(item);
  const updateText = item.updateAvailable
    ? item.updateTargetVersion
      ? `可升级 v${item.updateTargetVersion}`
      : '可升级 · 有新版本'
    : '';
  return (
    <CardMeta title={metaTitle(item)}>
      <span data-testid={`plugin-meta-${item.id}`}>
        <span className={meta.tone}>
          {item.status === 'error' ? (
            <AlertTriangle aria-hidden className="mr-1 inline size-3" />
          ) : null}
          {meta.text}
        </span>
        {updateText ? <span className="ml-2 text-warn">{updateText}</span> : null}
      </span>
    </CardMeta>
  );
}

/** 标题行右侧铅笔：编辑显示名入口（卡片名称处直接可见，02-ui §2.2）；与进程状态无关，始终可用。 */
function CardDisplayNameButton({
  item,
  onAction,
}: {
  item: PluginHostSummary;
  onAction: PluginCardProps['onAction'];
}) {
  const label = `编辑显示名 ${pluginTitle(item)}`;
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      data-testid={`plugin-display-name-${item.id}`}
      className="-mb-4 -ml-4 size-10 rounded-xs text-muted hover:bg-surface-hover hover:text-text"
      onClick={() => onAction(item, 'display-name')}
    >
      <Pencil aria-hidden className="size-4" />
    </Button>
  );
}

export function PluginCard({ item, pendingAction, onAction, onToggle }: PluginCardProps) {
  const busy = Boolean(pendingAction);
  const transition =
    Boolean(item.operation) || ['starting', 'stopping', 'updating'].includes(item.status);
  const Icon = pluginIcon(item.menu?.icon);
  const permissions = fullPermissionSummary(item.permissions);
  const title = pluginTitle(item);
  const menuText = item.menu ? pluginMenuLabel(item) : '无';
  return (
    <CardShell
      label={`${title} 插件`}
      testId={`plugin-card-${item.id}`}
      kind="plugin"
      className={busy || transition ? 'aria-busy:true' : undefined}
    >
      <CardHeadSlot item={item} busy={busy} onToggle={onToggle} />
      <CardIdentity
        icon={<IconPod kind="generic" size={40} icon={Icon} tone={POD_TONE[item.type]} />}
        title={title}
        path={`/plugins/${item.id}`}
        action={<CardDisplayNameButton item={item} onAction={onAction} />}
      />
      <CardDesc title={item.description || '暂无说明'}>{item.description || '暂无说明'}</CardDesc>
      <CardFacts
        items={[
          { label: '版本', value: `v${item.version}`, title: `v${item.version}` },
          { label: '菜单', value: menuText, title: menuText },
          {
            label: '权限',
            value: shortPermissionSummary(item.permissions),
            title: permissions,
          },
        ]}
      />
      <CardMetaSlot item={item} />
      <CardActions
        left={<CardActionButtons item={item} pendingAction={pendingAction} onAction={onAction} />}
        right={
          <CardIconButtons
            item={item}
            pendingAction={pendingAction}
            disabled={busy || transition}
            onAction={onAction}
          />
        }
      />
    </CardShell>
  );
}
