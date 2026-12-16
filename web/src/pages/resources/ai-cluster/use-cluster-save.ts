/*
 * 集群保存：整包 PUT 现有资源接口；字段错误映射到模型抽屉/连接。
 * 1a 起保存 payload 不再包含资源级预算/密钥；Thinking 策略随 ai 字段提交。
 * 模型预算随模型行提交。
 */
import { useCallback, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { FieldPath } from 'react-hook-form';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { buildUpdatePayload } from '../ai-model/form-write';
import { localizeAiTerm, fieldIssuesOf } from '../ai-model/editor-api-errors';
import { mapServerFieldPath } from '../ai-model/error-map';
import type { AiModelFormValues } from '../ai-model/schema';
import type { SaveResponse } from '../ai-model/use-editor-save';
import type { ClusterTab } from './types';

const CONFLICT_MESSAGE = '配置已在其他页面更新，请重新加载后再保存。';

export interface ClusterSaveState {
  saving: boolean;
  saveError: string | null;
  conflict: boolean;
  performSave: () => Promise<void>;
  clearSaveError: () => void;
}

interface SaveOptions {
  onSaved: (response: SaveResponse) => Promise<void>;
  goToField: (path: string) => void;
  setTab: (tab: ClusterTab) => void;
}

interface SaveFailureInput {
  error: unknown;
  form: ReturnType<typeof useForm<AiModelFormValues>>;
  options: SaveOptions;
  setSaveError: (message: string | null) => void;
  setConflict: (value: boolean) => void;
}

interface AppliedFieldIssues {
  targetPath: string | null;
  unmapped: string[];
}

function applyFieldIssues(input: SaveFailureInput): AppliedFieldIssues {
  const { error, form, options } = input;
  let targetPath: string | null = null;
  const unmapped: string[] = [];
  for (const issue of fieldIssuesOf(error)) {
    const mapped = mapServerFieldPath(issue.field);
    if (!mapped) {
      unmapped.push(issue.message);
      continue;
    }
    form.setError(mapped as FieldPath<AiModelFormValues>, {
      type: 'server',
      message: issue.message,
    });
    if (
      !targetPath &&
      (/^models\.\d+(\.|$)/.test(mapped) ||
        /^tts(\.|$)/.test(mapped) ||
        mapped === 'thinkingPolicy')
    ) {
      targetPath = mapped;
    }
  }
  if (targetPath) options.goToField(targetPath);
  return { targetPath, unmapped };
}

function saveErrorMessage(error: unknown, unmapped: string[]): string {
  const base = localizeAiTerm(errorMessage(error));
  if (!unmapped.length) return base;
  const slugMessages = fieldIssuesOf(error)
    .filter((issue) => issue.field === 'slug')
    .map((issue) => issue.message);
  const suffix = slugMessages.length
    ? [...new Set(slugMessages)].join('；')
    : [...new Set(unmapped.filter(Boolean))].join('；');
  if (!suffix) return base;
  if (slugMessages.length) return suffix;
  return base ? `${base}：${suffix}` : suffix;
}

function handleSaveFailure(input: SaveFailureInput): void {
  if (
    input.error instanceof ApiError &&
    (input.error.status === 409 || input.error.status === 412)
  ) {
    input.setSaveError(CONFLICT_MESSAGE);
    input.setConflict(true);
    toast.error('保存失败', '配置已被其他页面更新');
    return;
  }
  const applied = applyFieldIssues(input);
  const message = saveErrorMessage(input.error, applied.unmapped);
  input.setSaveError(message);
  toast.error('保存失败', message);
}

export function useClusterSave(
  resource: ResourceView,
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  options: SaveOptions,
): ClusterSaveState {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const performSave = useCallback(async () => {
    setSaving(true);
    setSaveError(null);
    setConflict(false);
    try {
      // 请求体不含 revision；修订号只走第三参（If-Match）。
      const response = await api.updateResource(
        resource.id,
        buildUpdatePayload(form.getValues()),
        resource.revision,
      );
      await options.onSaved(response);
    } catch (error) {
      handleSaveFailure({ error, form, options, setSaveError, setConflict });
    } finally {
      setSaving(false);
    }
  }, [form, options, resource]);

  return {
    saving,
    saveError,
    conflict,
    performSave,
    clearSaveError: () => {
      setSaveError(null);
      setConflict(false);
    },
  };
}
