import type { QueryClient } from '@tanstack/react-query';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  fetchTargetRevision,
  invalidateVersionScope,
  restoredRevision,
  restoreVersion,
  versionListPrefix,
} from './version-api';
import {
  isNoChangeError,
  isPreconditionError,
  type VersionMeta,
  type VersionScope,
  type VersionSelection,
} from './version-model';

export interface RestoreFlowContext {
  scope: VersionScope;
  targetId: number;
  queryClient: QueryClient;
  version: VersionMeta | null;
  revision: number | null;
  revisionLoading: boolean;
  onRestored?: () => void;
  setResolvedRevision: (revision: number) => void;
  setRestoreTarget: (version: VersionMeta | null) => void;
  setRestoreError: (message: string | null) => void;
  setConflictOpen: (open: boolean) => void;
  setPage: (page: number) => void;
  setSelection: (selection: VersionSelection[]) => void;
}

export interface ConflictFlowContext {
  scope: VersionScope;
  targetId: number;
  queryClient: QueryClient;
  setResolvedRevision: (revision: number) => void;
  setRestoreTarget: (version: VersionMeta | null) => void;
  setRestoreError: (message: string | null) => void;
  setConflictOpen: (open: boolean) => void;
}

async function handleRestoreSuccess(
  ctx: RestoreFlowContext,
  version: VersionMeta,
  response: Awaited<ReturnType<typeof restoreVersion>>,
): Promise<void> {
  const next = restoredRevision(ctx.scope, response);
  if (next !== null) ctx.setResolvedRevision(next);
  ctx.setRestoreTarget(null);
  ctx.setRestoreError(null);
  ctx.setPage(1);
  ctx.setSelection([]);
  await invalidateVersionScope(ctx.queryClient, ctx.scope, ctx.targetId).catch(() => undefined);
  toast.success('恢复成功', `当前配置更新为 v${version.versionNo}，并记录为新的恢复版本。`);
  ctx.onRestored?.();
}

async function handleRestoreFailure(ctx: RestoreFlowContext, error: unknown): Promise<void> {
  if (isPreconditionError(error)) {
    ctx.setRestoreTarget(null);
    ctx.setRestoreError(null);
    ctx.setConflictOpen(true);
    return;
  }
  if (isNoChangeError(error)) {
    ctx.setRestoreTarget(null);
    ctx.setRestoreError(null);
    await ctx.queryClient
      .invalidateQueries({ queryKey: versionListPrefix(ctx.scope, ctx.targetId) })
      .catch(() => undefined);
    toast.info('内容相同，无需恢复', '该版本与当前配置一致，不新增版本。');
    return;
  }
  ctx.setRestoreError(errorMessage(error));
}

export async function performRestoreFlow(ctx: RestoreFlowContext): Promise<void> {
  const version = ctx.version;
  if (!version) return;
  if (ctx.revision === null) {
    ctx.setRestoreError(
      ctx.revisionLoading ? '正在读取当前修订，请稍候。' : '无法读取当前修订，请刷新后重试。',
    );
    return;
  }
  try {
    const response = await restoreVersion(ctx.scope, ctx.targetId, version.id, ctx.revision);
    await handleRestoreSuccess(ctx, version, response);
  } catch (error) {
    await handleRestoreFailure(ctx, error);
  }
}

export async function performConflictRefresh(ctx: ConflictFlowContext): Promise<void> {
  try {
    const revision = await fetchTargetRevision(ctx.scope, ctx.targetId).catch(() => null);
    if (revision !== null) ctx.setResolvedRevision(revision);
    await invalidateVersionScope(ctx.queryClient, ctx.scope, ctx.targetId).catch(() => undefined);
  } finally {
    ctx.setRestoreTarget(null);
    ctx.setRestoreError(null);
    ctx.setConflictOpen(false);
  }
}
