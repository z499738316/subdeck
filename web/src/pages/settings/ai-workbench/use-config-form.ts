/**
 * 模型配置表单状态 hook（批次 4 收尾拆分，02-ui §8.3）：配置读取、表单状态、
 * 保存（含测试连接）提交、撤销修改；改地址须重填密钥（前后端都强制，裁决 1）。
 * 拆分自 model-config-panel.tsx（只挪结构，不改行为与文案）。
 */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/errors';
import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import type { ConfigView } from './config-fields';
import type { TestResult } from './config-result-row';

interface SaveMutationDeps {
  saved: ConfigView | null;
  baseUrl: string;
  model: string;
  apiKey: string;
  clearArmed: boolean;
  queryClient: ReturnType<typeof useQueryClient>;
  setResult(result: TestResult): void;
  setFieldError(value: string | null): void;
  /** 成功后清密钥输入与清除武装。 */
  clearSecret(): void;
}

/** 保存（含测试连接）；改地址须重填密钥（前端表单强制，裁决 1）。 */
function useConfigSave(deps: SaveMutationDeps) {
  return useMutation({
    retry: false,
    mutationFn: async (thenTest: boolean) => {
      const { saved, baseUrl, model, apiKey, clearArmed } = deps;
      // 改地址须重填密钥（前端表单强制，裁决 1）。
      const addressChanged =
        saved !== null && baseUrl.trim() !== '' && baseUrl.trim() !== saved.aiBaseUrl;
      if (addressChanged && apiKey === '' && !clearArmed) {
        throw new ApiError({
          message: '更换接口地址后需要重新填写 API Key',
          status: 422,
          code: 'validation_failed',
        });
      }
      // 请求体键名与后端契约一致（M-1）：aiBaseUrl / aiModel / apiKey（附加字段封闭）。
      const body: Record<string, unknown> = { aiBaseUrl: baseUrl.trim(), aiModel: model.trim() };
      if (apiKey !== '') body.apiKey = apiKey;
      if (clearArmed) {
        body.clearKey = true;
        body.confirmClear = true;
      }
      await aiWorkbenchConfigApi.update(body as never);
      if (thenTest) {
        const tested = await aiWorkbenchConfigApi.test();
        return { tested: { model: tested.data.model, latencyMs: tested.data.latencyMs } as const };
      }
      return { tested: null };
    },
    onSuccess: ({ tested }) => {
      deps.clearSecret();
      deps.setFieldError(null);
      void deps.queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'config'] });
      if (tested !== null) {
        deps.setResult({
          state: 'ok',
          message: `连接成功 · ${tested.model} · ${tested.latencyMs} ms`,
        });
      } else {
        deps.setResult({ state: 'idle', message: '模型配置保存成功' });
      }
    },
    onError: (error: unknown) => {
      if (error instanceof ApiError) {
        const addressKeyError = error.message.includes('API Key');
        if (addressKeyError) deps.setFieldError('更换接口地址后需要重新填写 API Key');
        deps.setResult({ state: 'failed', message: error.message });
      } else {
        deps.setResult({ state: 'failed', message: '保存失败，稍后再试' });
      }
    },
  });
}

/** 是否有未保存改动（地址/模型/新钥/清除武装）。 */
function isDirty(
  saved: ConfigView | null,
  baseUrl: string,
  model: string,
  apiKey: string,
  clearArmed: boolean,
): boolean {
  return (
    saved !== null &&
    (baseUrl !== saved.aiBaseUrl || model !== saved.aiModel || apiKey !== '' || clearArmed)
  );
}

/** 读取服务端配置（不自动重试）。 */
function useConfigQuery(): { query: ReturnType<typeof useQuery>; saved: ConfigView | null } {
  const query = useQuery({
    queryKey: ['ai-workbench', 'config'],
    queryFn: () => aiWorkbenchConfigApi.get(),
    retry: false,
  });
  const saved = query.data?.data ?? null;
  return { query, saved };
}

/** 撤销修改：回读服务端值并清空密钥输入与错误。 */
function applyUndo(
  saved: ConfigView | null,
  actions: {
    setBaseUrl(value: string): void;
    setModel(value: string): void;
    setApiKey(value: string): void;
    setClearArmed(value: boolean): void;
    setFieldError(value: string | null): void;
  },
): void {
  if (saved !== null) {
    actions.setBaseUrl(saved.aiBaseUrl);
    actions.setModel(saved.aiModel);
  }
  actions.setApiKey('');
  actions.setClearArmed(false);
  actions.setFieldError(null);
}

export function useConfigForm() {
  const queryClient = useQueryClient();
  const { query, saved } = useConfigQuery();
  const [baseUrl, setBaseUrl] = React.useState('');
  const [model, setModel] = React.useState('');
  const [apiKey, setApiKey] = React.useState('');
  const [clearArmed, setClearArmed] = React.useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = React.useState(false);
  const [result, setResult] = React.useState<TestResult>({ state: 'idle', message: '' });
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (saved !== null) {
      setBaseUrl(saved.aiBaseUrl);
      setModel(saved.aiModel);
    }
  }, [saved]);
  const save = useConfigSave({
    saved,
    baseUrl,
    model,
    apiKey,
    clearArmed,
    queryClient,
    setResult,
    setFieldError,
    clearSecret: () => {
      setApiKey('');
      setClearArmed(false);
    },
  });
  const dirty = isDirty(saved, baseUrl, model, apiKey, clearArmed);
  const undo = (): void =>
    applyUndo(saved, { setBaseUrl, setModel, setApiKey, setClearArmed, setFieldError });
  return {
    query,
    saved,
    baseUrl,
    setBaseUrl,
    model,
    setModel,
    apiKey,
    setApiKey,
    clearArmed,
    setClearArmed,
    confirmClearOpen,
    setConfirmClearOpen,
    result,
    fieldError,
    dirty,
    savePending: save.isPending,
    onSave: (thenTest: boolean) => save.mutate(thenTest),
    undo,
  };
}
