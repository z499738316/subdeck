import type { QueryClient } from '@tanstack/react-query';
import type { NavigateFunction } from 'react-router-dom';
import type { AggregateListResponse } from '@/lib/contracts/generated';
import type { Aggregate, JsonObject, Resource } from './aggregate-types';
import { toAggregate } from './aggregate-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { mapAggregateWarnings } from '@/lib/aggregate-error-copy';
import { invalidateByResource, queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  buildAggregatePayload,
  validateAggregateForm,
  type AggregateFormState,
} from './aggregate-model';

interface SaveOptions {
  form: AggregateFormState;
  existing?: Aggregate | null;
  /** 冲突弹窗确认后的重试：读取列表缓存里的最新 revision，不发送 force。 */
  conflictRetry?: boolean;
  queryClient: QueryClient;
  navigate: NavigateFunction;
  onOpenChange: (open: boolean) => void;
  onSaved?: (aggregate: Aggregate, warnings: string[]) => void;
  setSaving: (value: boolean) => void;
  setErrors: (errors: string[]) => void;
  setDirty: (dirty: boolean) => void;
  setConflictOpen: (open: boolean) => void;
  /** 后端 422 的完整配置模板行错误（client → message）；其它字段仍走通用错误列表。 */
  setFullConfigRowErrors?: (errors: Record<string, string>) => void;
  /** 已加载资源；文件聚合用于删除/不匹配校验，null/缺失表示未加载。 */
  resources?: Resource[] | null;
}

/** 412/409 后的显式重试使用列表缓存中的最新 revision；缺失时回退当前快照。 */
function latestRevision(queryClient: QueryClient, id: number, fallback: number): number {
  const queries = queryClient.getQueriesData<AggregateListResponse>({
    queryKey: queryKeys.aggregates,
  });
  let latest: number | undefined;
  for (const [, cached] of queries) {
    const item = cached?.data?.find((entry) => entry.id === id);
    if (typeof item?.revision === 'number') {
      latest = latest === undefined ? item.revision : Math.max(latest, item.revision);
    }
  }
  return latest ?? fallback;
}

/** 契约 fieldErrors → 行内错误列表；没有字段错误时回退通用错误文案。 */
function errorList(err: unknown): string[] {
  if (err instanceof ApiError) {
    const found = err.fieldErrors
      .map((item) => item.message)
      .filter((message): message is string => Boolean(message));
    if (found.length) return found;
  }
  return [errorMessage(err)];
}

const FULL_CONFIG_PATH_RE =
  /^(?:body\.)?config\.fullConfig\.templates\.(mihomo|loon|surge|singbox|shadowrocket|quantumultx)(?:\..+)?$/;

/** 从 422 fieldErrors 收集完整配置模板行错误（按 client id），不改变通用错误列表。 */
function collectFullConfigRowErrors(err: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!(err instanceof ApiError)) return result;
  for (const item of err.fieldErrors) {
    const match = item.path ? FULL_CONFIG_PATH_RE.exec(item.path) : null;
    if (match && item.message) result[match[1]] = item.message;
  }
  return result;
}

export async function saveAggregateEditor(options: SaveOptions) {
  const { form, existing, conflictRetry, queryClient, navigate, onOpenChange, onSaved } = options;
  options.setFullConfigRowErrors?.({});
  const found = validateAggregateForm(form, existing, options.resources);
  if (found.length) {
    options.setErrors(found);
    // 错误列表在弹窗顶部，长表单滚动后可能看不到；用 toast 保证保存动作有可见反馈。
    toast.error(found[0]);
    return;
  }
  options.setSaving(true);
  options.setErrors([]);
  const payload: JsonObject = { ...buildAggregatePayload(form, existing) };
  try {
    const response = existing
      ? await api.updateAggregate(
          existing.id,
          payload,
          conflictRetry
            ? latestRevision(queryClient, existing.id, existing.revision)
            : existing.revision,
        )
      : await api.createAggregate(payload);
    const aggregate = toAggregate(response.data.aggregate);
    await invalidateByResource(queryClient, 'aggregates');
    const rawWarnings = response.data.warnings || [];
    const mappedWarnings = mapAggregateWarnings(rawWarnings);
    if (rawWarnings.includes('substore_sync_failed')) {
      toast.warn('配置保存成功，集合同步失败', '再次保存可重试；公开链接待同步后更新');
    } else if (mappedWarnings.length) {
      toast.warn('配置保存成功，有提醒', mappedWarnings.join('；'));
    } else {
      toast.success(existing ? '聚合配置保存成功' : '聚合配置创建成功');
    }
    options.setDirty(false);
    onSaved?.(aggregate, mappedWarnings);
    onOpenChange(false);
    if (aggregate.kind === 'profile') navigate(`/profile/${aggregate.id}`);
  } catch (err) {
    // 412/409：If-Match 失效或版本冲突，先刷新服务端最新 revision，再让用户重试。
    if (err instanceof ApiError && (err.status === 409 || err.status === 412)) {
      await invalidateByResource(queryClient, 'aggregates');
      options.setConflictOpen(true);
    } else {
      const messages = errorList(err);
      options.setErrors(messages);
      if (err instanceof ApiError && err.status === 422) {
        options.setFullConfigRowErrors?.(collectFullConfigRowErrors(err));
      }
      if (messages[0]) toast.error('保存失败', messages[0]);
    }
  } finally {
    options.setSaving(false);
  }
}

export async function deleteAggregateEditor(options: {
  existing?: Aggregate | null;
  queryClient: QueryClient;
  onOpenChange: (open: boolean) => void;
  setDeleting: (value: boolean) => void;
  setDeleteOpen: (open: boolean) => void;
  setDirty: (dirty: boolean) => void;
}) {
  if (!options.existing) return;
  options.setDeleting(true);
  try {
    await api.deleteAggregate(options.existing.id, options.existing.revision);
    await invalidateByResource(options.queryClient, 'aggregates');
    toast.success('聚合配置已删除');
    options.setDeleteOpen(false);
    options.setDirty(false);
    options.onOpenChange(false);
  } catch (err) {
    toast.error('删除失败', errorMessage(err));
  } finally {
    options.setDeleting(false);
  }
}
