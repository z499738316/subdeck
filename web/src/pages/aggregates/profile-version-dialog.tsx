import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { VersionBody, VersionConfirmDialogs } from './profile-version-parts';
import { toVersion, type VersionMeta } from './profile-version-model';

async function refreshVersions(
  queryClient: ReturnType<typeof useQueryClient>,
  aggregateId: number,
  onRestored: () => void,
) {
  await queryClient.invalidateQueries({ queryKey: queryKeys.aggregateVersions(aggregateId, 1) });
  await queryClient.invalidateQueries({ queryKey: queryKeys.aggregate(aggregateId) });
  await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
  onRestored();
}

async function performRestore(options: {
  aggregateId: number;
  revision: number;
  target: VersionMeta;
  force: boolean;
  queryClient: ReturnType<typeof useQueryClient>;
  onRestored: () => void;
  setBusy: (busy: boolean) => void;
  setRestoreTarget: (target: VersionMeta | null) => void;
  setConflict: (open: boolean) => void;
  setDiffIds: (ids: null) => void;
}) {
  options.setBusy(true);
  try {
    await api.restoreAggregateVersion(options.aggregateId, options.target.id, {
      revision: options.revision,
      ...(options.force ? { force: true } : {}),
    });
    await refreshVersions(options.queryClient, options.aggregateId, options.onRestored);
    toast.success(`已恢复 v${options.target.versionNo}`, '当前配置已覆盖并记录为新版本');
    options.setRestoreTarget(null);
    options.setConflict(false);
    options.setDiffIds(null);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) options.setConflict(true);
    else toast.error('恢复失败', errorMessage(err));
  } finally {
    options.setBusy(false);
  }
}

function useProfileVersions(
  open: boolean,
  aggregateId: number,
  revision: number,
  onRestored: () => void,
) {
  const queryClient = useQueryClient();
  const [diffIds, setDiffIds] = React.useState<{ from: number; to: number } | null>(null);
  const [restoreTarget, setRestoreTarget] = React.useState<VersionMeta | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const versions = useQuery({
    queryKey: queryKeys.aggregateVersions(aggregateId, 1),
    queryFn: () => api.aggregateVersions(aggregateId, { page: 1, pageSize: 20 }),
    enabled: open,
  });
  const items = ((versions.data?.items as JsonObject[]) || []).map(toVersion);
  const diff = useQuery({
    queryKey: ['aggregate', String(aggregateId), 'version-diff', diffIds?.from, diffIds?.to],
    queryFn: () => api.aggregateVersionDiff(aggregateId, diffIds!.from, diffIds!.to),
    enabled: open && Boolean(diffIds),
  });
  const restore = (force = false) => {
    if (!restoreTarget) return;
    void performRestore({
      aggregateId,
      revision,
      target: restoreTarget,
      force,
      queryClient,
      onRestored,
      setBusy,
      setRestoreTarget,
      setConflict,
      setDiffIds,
    });
  };
  const compare = (version: VersionMeta) => {
    const current = versions.data?.currentVersionId as number | null;
    const to = current || items[0]?.id;
    if (!to || to === version.id) {
      toast.info('该版本就是当前版本', '请选择其他版本进行对比。');
      return;
    }
    setDiffIds({ from: version.id, to });
  };
  return {
    versions,
    items,
    diff,
    diffIds,
    restoreTarget,
    setRestoreTarget,
    conflict,
    setConflict,
    busy,
    restore,
    compare,
  };
}

export function ProfileVersionDialog({
  open,
  onOpenChange,
  aggregateId,
  revision,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregateId: number;
  revision: number;
  onRestored: () => void;
}) {
  const state = useProfileVersions(open, aggregateId, revision, onRestored);
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          size="xl"
          className="max-w-[1080px]"
          data-testid="dialog-version-history"
          aria-describedby={undefined}
        >
          <DialogHeader>
            <DialogTitle>整包配置版本历史</DialogTitle>
            <DialogDescription>
              仅保留最近 {String((state.versions.data?.retention as JsonObject)?.count || 50)}{' '}
              个版本； 恢复会覆盖当前配置并生成新记录。
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <VersionBody
              versions={state.versions}
              items={state.items}
              diff={state.diff}
              diffOpen={Boolean(state.diffIds)}
              onCompare={state.compare}
              onRestore={state.setRestoreTarget}
            />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <VersionConfirmDialogs
        restoreTarget={state.restoreTarget}
        onRestoreOpenChange={(next) => (next ? undefined : state.setRestoreTarget(null))}
        conflict={state.conflict}
        onConflictChange={state.setConflict}
        busy={state.busy}
        onRestore={() => state.restore()}
        onForceRestore={() => state.restore(true)}
      />
    </>
  );
}
