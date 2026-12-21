import { Link } from 'react-router-dom';
import { Download, Info, Play, RefreshCw, Settings, Trash2 } from 'lucide-react';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import { pluginTitle } from '@/lib/plugin-name';
import { Button } from '@/components/ui/button';
import { CardIconAction } from '@/components/common/card-frame';
import { stageLabel } from './plugin-ui-model';
import type { PluginCardProps } from './plugin-card';

function actionLoadingLabel(pendingAction?: string): string {
  if (pendingAction === 'start') return '启动中';
  if (pendingAction === 'stop') return '停止中';
  if (pendingAction === 'restart') return '重启中';
  if (pendingAction === 'enable') return '启用中';
  if (pendingAction === 'disable') return '禁用中';
  return '处理中';
}

/**
 * 「打开」进插件界面（/plugins/:id）。侧栏插件菜单只在 ≥lg 显示，
 * 平板/手机宽度没有侧栏，卡片按钮是窄屏唯一入口，运行中且有 ui 时必须保留。
 */
function CardOpenButton({ item }: { item: PluginHostSummary }) {
  if (!(item.status === 'running' && item.hasUi)) return null;
  return (
    <Button asChild size="sm" variant="primary" data-testid={`plugin-open-${item.id}`}>
      <Link to={`/plugins/${encodeURIComponent(item.id)}`}>打开</Link>
    </Button>
  );
}

function CardStartButton({
  item,
  pendingAction,
  disabled,
  onAction,
}: {
  item: PluginHostSummary;
  pendingAction?: string;
  disabled: boolean;
  onAction: PluginCardProps['onAction'];
}) {
  const canStart = item.enabled && (item.status === 'stopped' || item.status === 'error');
  if (!canStart) return null;
  return (
    <Button
      size="sm"
      variant="primary"
      data-testid={`plugin-start-${item.id}`}
      loading={pendingAction === 'start'}
      loadingLabel={actionLoadingLabel(pendingAction)}
      disabled={disabled}
      onClick={() => onAction(item, 'start')}
    >
      {pendingAction === 'start' ? null : <Play aria-hidden className="size-3.5" />}
      启动
    </Button>
  );
}

function CardConfigButton({
  item,
  disabled,
  onAction,
}: {
  item: PluginHostSummary;
  disabled: boolean;
  onAction: PluginCardProps['onAction'];
}) {
  return (
    <Button
      size="sm"
      variant="secondary"
      data-testid={`plugin-config-${item.id}`}
      disabled={disabled}
      onClick={() => onAction(item, 'config')}
    >
      <Settings aria-hidden className="size-3.5" />
      配置
    </Button>
  );
}

/**
 * 卡片底部操作（启停只保留右上角开关与停止态的「启动」，不设「停止」入口）：
 * 左侧为打开（运行且有 ui）/启动/配置文字按钮；右侧固定图标位为重启/详情/更新/卸载。
 * 日志、检查更新、上传新包升级与回滚收进「详情」弹窗页脚。
 */
function CardActionButtons({
  item,
  pendingAction,
  onAction,
}: Pick<PluginCardProps, 'item' | 'pendingAction' | 'onAction'>) {
  const busy = Boolean(pendingAction);
  const transition =
    Boolean(item.operation) || ['starting', 'stopping', 'updating'].includes(item.status);
  const disabled = busy || transition;
  if (transition) {
    return (
      <Button
        size="sm"
        variant="secondary"
        loading
        loadingLabel={stageLabel(item.operation)}
        disabled
      />
    );
  }
  return (
    <>
      <CardOpenButton item={item} />
      <CardStartButton
        item={item}
        pendingAction={pendingAction}
        disabled={disabled}
        onAction={onAction}
      />
      <CardConfigButton item={item} disabled={disabled} onAction={onAction} />
    </>
  );
}

function CardIconButtons({
  item,
  pendingAction,
  disabled,
  onAction,
}: {
  item: PluginHostSummary;
  pendingAction?: string;
  disabled: boolean;
  onAction: PluginCardProps['onAction'];
}) {
  const title = pluginTitle(item);
  return (
    <>
      {item.status === 'running' ? (
        <CardIconAction
          label={`重启 ${title}`}
          icon={RefreshCw}
          testId={`plugin-restart-${item.id}`}
          loading={pendingAction === 'restart'}
          disabled={disabled}
          onClick={() => onAction(item, 'restart')}
        />
      ) : null}
      <CardIconAction
        label={`详情 ${title}`}
        icon={Info}
        testId={`plugin-detail-${item.id}`}
        disabled={disabled}
        onClick={() => onAction(item, 'detail')}
      />
      {item.updateAvailable && item.sourceKind === 'git' ? (
        <CardIconAction
          label={item.updateTargetVersion ? `更新到 v${item.updateTargetVersion}` : '更新到新版本'}
          icon={Download}
          testId={`plugin-update-${item.id}`}
          disabled={disabled}
          onClick={() => onAction(item, 'upgrade')}
        />
      ) : null}
      <CardIconAction
        label={`卸载插件 ${title}`}
        icon={Trash2}
        danger
        testId={`plugin-uninstall-${item.id}`}
        disabled={disabled}
        onClick={() => onAction(item, 'uninstall')}
      />
    </>
  );
}

export { CardActionButtons, CardIconButtons };
