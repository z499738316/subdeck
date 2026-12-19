import { Link } from 'react-router-dom';
import { Download, FileText, Play, RefreshCw, Settings, Square } from 'lucide-react';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import { Button } from '@/components/ui/button';
import { CardIconAction } from '@/components/common/card-frame';
import { stageLabel } from './plugin-ui-model';
import { MoreMenu } from './plugin-card-menu';
import type { PluginCardProps } from './plugin-card';

function actionLoadingLabel(pendingAction?: string): string {
  if (pendingAction === 'start') return '启动中';
  if (pendingAction === 'stop') return '停止中';
  if (pendingAction === 'restart') return '重启中';
  if (pendingAction === 'enable') return '启用中';
  if (pendingAction === 'disable') return '禁用中';
  return '处理中';
}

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

function CardUpdateButton({
  item,
  disabled,
  onAction,
}: {
  item: PluginHostSummary;
  disabled: boolean;
  onAction: PluginCardProps['onAction'];
}) {
  if (!(item.updateAvailable && item.sourceKind === 'git')) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      data-testid={`plugin-update-${item.id}`}
      title={item.updateTargetVersion ? `更新到 v${item.updateTargetVersion}` : '更新到新版本'}
      disabled={disabled}
      onClick={() => onAction(item, 'upgrade')}
    >
      <Download aria-hidden className="size-3.5" />
      更新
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
      <CardUpdateButton item={item} disabled={disabled} onAction={onAction} />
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
  return (
    <>
      {item.status === 'running' ? (
        <CardIconAction
          label={`停止 ${item.name}`}
          icon={Square}
          testId={`plugin-stop-${item.id}`}
          loading={pendingAction === 'stop'}
          disabled={disabled}
          onClick={() => onAction(item, 'stop')}
        />
      ) : null}
      {item.status === 'running' ? (
        <CardIconAction
          label={`重启 ${item.name}`}
          icon={RefreshCw}
          testId={`plugin-restart-${item.id}`}
          loading={pendingAction === 'restart'}
          disabled={disabled}
          onClick={() => onAction(item, 'restart')}
        />
      ) : null}
      {item.status !== 'running' ? (
        <CardIconAction
          label={`日志 ${item.name}`}
          icon={FileText}
          testId={`plugin-logs-${item.id}`}
          disabled={disabled}
          onClick={() => onAction(item, 'logs')}
        />
      ) : null}
      <MoreMenu item={item} disabled={disabled} onAction={onAction} />
    </>
  );
}

export { CardActionButtons, CardIconButtons };
