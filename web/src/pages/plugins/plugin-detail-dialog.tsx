import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

export interface PluginDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pluginId: string;
  pluginName: string;
}

export function PluginDetailDialog({
  open,
  onOpenChange,
  pluginId,
  pluginName,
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
        <DialogBody className="space-y-6">
          {query.isPending ? (
            <LoadingState variant="form" rows={6} label="正在读取插件详情" />
          ) : null}
          {query.isError ? (
            <ErrorState compact error={query.error} onRetry={() => void query.refetch()} />
          ) : null}
          {detail ? (
            <>
              <OverviewSection detail={detail} />
              <SourceAndPermissions detail={detail} />
              <DataAndBehavior
                detail={detail}
                onSetting={(key, value) => settings.mutate({ key, value })}
              />
            </>
          ) : null}
        </DialogBody>
        <DialogFooter>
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
