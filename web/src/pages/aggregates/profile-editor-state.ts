import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  asProfileConfig,
  profileUpdatePayload,
  validateProfileConfig,
  type ProfileConfig,
} from './profile-model';

export interface ProfileDraft {
  name: string;
  enabled: boolean;
  config: ProfileConfig;
}

export function useProfileDraft(aggregate?: Aggregate) {
  const [draft, setDraft] = React.useState<ProfileDraft | null>(null);
  const [dirty, setDirty] = React.useState(false);
  React.useEffect(() => {
    if (!aggregate || dirty) return;
    setDraft({
      name: aggregate.name,
      enabled: aggregate.enabled,
      config: asProfileConfig(aggregate.config),
    });
  }, [aggregate, dirty]);
  const patch = (next: Partial<ProfileDraft>) => {
    setDraft((current) => (current ? { ...current, ...next } : current));
    setDirty(true);
  };
  return { draft, dirty, setDirty, setDraft, patch };
}

export function useProfileSaveState(
  aggregate: Aggregate,
  draft: ProfileDraft | null,
  setDirty: (dirty: boolean) => void,
) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = React.useState(false);
  const [errors, setErrors] = React.useState<string[]>([]);
  const [conflictOpen, setConflictOpen] = React.useState(false);
  // 请求体不含 revision/force；412 后先刷新详情，用户再保存时使用最新 revision。
  const save = async () => {
    if (!draft) return;
    const found = validateProfileConfig(draft.config);
    if (!draft.name.trim()) found.unshift('名称不能为空');
    if (Array.from(draft.name).length > 80) found.unshift('名称不能超过 80 个字符');
    if (found.length) return setErrors(found);
    setSaving(true);
    setErrors([]);
    try {
      const response = await api.updateAggregate(
        aggregate.id,
        { ...profileUpdatePayload(aggregate, draft.name, draft.enabled, draft.config) },
        aggregate.revision,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aggregate(aggregate.id) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.aggregateVersions(aggregate.id, 1),
      });
      setDirty(false);
      toast.success('整包配置已保存', response.data.warnings?.[0]);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.status === 412)) {
        // 修订号冲突：刷新详情与列表，让用户基于最新 revision 重新保存或放弃修改。
        await queryClient.invalidateQueries({ queryKey: queryKeys.aggregate(aggregate.id) });
        await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
        setConflictOpen(true);
      } else if (err instanceof ApiError && err.fieldErrors.length) {
        setErrors(err.fieldErrors.map((item) => item.message).filter(Boolean));
      } else {
        setErrors([errorMessage(err)]);
      }
    } finally {
      setSaving(false);
    }
  };
  return { saving, errors, conflictOpen, setConflictOpen, save };
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 下载完整 YAML：先补建隐藏订阅链接，再由服务端生成文件（含明文密钥）。 */
export async function downloadProfile(aggregate: Aggregate): Promise<void> {
  try {
    await api.prepareAggregateLinks(aggregate.id);
    const file = await api.downloadAggregateProfile(aggregate.id, `${aggregate.slug}.yaml`);
    saveBlob(file.blob, file.filename);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      toast.error('订阅链接尚未准备完成', '请重试；若仍失败，先保存整包配置。');
      return;
    }
    toast.error('下载失败', errorMessage(err));
  }
}
