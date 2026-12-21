import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PluginHostDetail, PluginHostSummary } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { typeLabel } from './plugin-ui-model';
import { DataAndBehavior, OverviewSection, SourceAndPermissions } from './plugin-detail-sections';

function useDetailData(open: boolean, pluginId: string) {
  const query = useQuery({
    queryKey: ['extensions', 'plugin', pluginId],
    queryFn: ({ signal }) => api.extensionPlugin(pluginId, signal),
    enabled: open,
  });
  return { query, detail: query.data?.data };
}

/** 详情弹窗页脚的版本维护动作（低频操作：检查更新 / 上传新包升级 / 回滚 / 日志）。 */
export type PluginDetailVersionAction = 'check' | 'upload-upgrade' | 'rollback' | 'logs';

export interface PluginDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pluginId: string;
  pluginName: string;
  /** 卡片摘要（提供时可显示页脚版本维护动作）。 */
  plugin?: PluginHostSummary | null;
  /** 版本维护动作回调（由插件页统一分发：日志/回滚/升级会切换到对应弹窗）。 */
  onVersionAction?: (action: PluginDetailVersionAction) => void;
  /** 「显示名」行「编辑」→ 关详情并打开编辑显示名对话框（替换式，不嵌套）。 */
  onEditDisplayName?: () => void;
}

/** 详情页脚左侧版本维护动作：日志 + 检查更新/上传新包升级 + 回滚（低频操作）。 */
function DetailVersionActions({
  plugin,
  onVersionAction,
}: {
  plugin: PluginHostSummary;
  onVersionAction: (action: PluginDetailVersionAction) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="sm"
        data-testid="plugin-detail-logs"
        onClick={() => onVersionAction('logs')}
      >
        日志
      </Button>
      {plugin.sourceKind === 'git' ? (
        <Button
          variant="outline"
          size="sm"
          data-testid="plugin-detail-check"
          onClick={() => onVersionAction('check')}
        >
          检查更新
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          data-testid="plugin-detail-upload-upgrade"
          onClick={() => onVersionAction('upload-upgrade')}
        >
          上传新包升级
        </Button>
      )}
      {plugin.previousVersion ? (
        <Button
          variant="outline"
          size="sm"
          data-testid="plugin-detail-rollback"
          onClick={() => onVersionAction('rollback')}
        >
          {`回滚到 v${plugin.previousVersion}`}
        </Button>
      ) : null}
    </div>
  );
}

/** 详情正文：加载/错误态与三个信息分区。 */
function DetailBody({
  query,
  detail,
  onSetting,
  onEditDisplayName,
}: {
  query: ReturnType<typeof useDetailData>['query'];
  detail: PluginHostDetail | undefined;
  onSetting: (key: 'autoUpdate' | 'autoRestart', value: boolean) => void;
  onEditDisplayName?: () => void;
}) {
  return (
    <DialogBody className="space-y-6">
      {query.isPending ? <LoadingState variant="form" rows={6} label="正在读取插件详情" /> : null}
      {query.isError ? (
        <ErrorState compact error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {detail ? (
        <>
          <OverviewSection detail={detail} onEditDisplayName={onEditDisplayName} />
          <SourceAndPermissions detail={detail} />
          <DataAndBehavior detail={detail} onSetting={onSetting} />
        </>
      ) : null}
    </DialogBody>
  );
}

export function PluginDetailDialog({
  open,
  onOpenChange,
  pluginId,
  pluginName,
  plugin,
  onVersionAction,
  onEditDisplayName,
}: PluginDetailDialogProps) {
  const queryClient = useQueryClient();
  const { query, detail } = useDetailData(open, pluginId);
  const settings = useMutation({
    mutationFn: ({ key, value }: { key: 'autoUpdate' | 'autoRestart'; value: boolean }) =>
      api.updatePluginHostSettings(pluginId, { [key]: value }),
    retry: false,
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.success(variables.key === 'autoUpdate' ? '自动更新已更新' : '自动重启已更新');
    },
    onError: (error) => toast.error('设置保存失败', errorMessage(error)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="dialog-plugin-detail">
        <DialogHeader>
          <DialogTitle>{pluginName}</DialogTitle>
          <DialogDescription>
            {detail
              ? `v${detail.version} · ${typeLabel(detail.type)} · 插件 ID ${detail.id}`
              : '插件详情'}
          </DialogDescription>
        </DialogHeader>
        <DetailBody
          query={query}
          detail={detail}
          onSetting={(key, value) => settings.mutate({ key, value })}
          onEditDisplayName={onEditDisplayName}
        />
        <DialogFooter>
          {plugin && onVersionAction ? (
            <DetailVersionActions plugin={plugin} onVersionAction={onVersionAction} />
          ) : null}
          <Button
            variant="secondary"
            disabled={settings.isPending}
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
