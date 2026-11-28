import { useCallback, useEffect, useRef, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { buildTestPayload } from './form-mapping';
import { validateConnectionFields } from './schema';
import { formModelRows } from './form-models';
import { describeTestError } from './editor-api-errors';
import type { AiModelFormValues } from './schema';
import type { TestResponse, TestResultPayload } from './types';

const CONNECTION_FIELDS_ERROR = '请先修正上游连接字段与当前模型，再测试连接。';

export interface ModelTestState {
  testing: boolean;
  targetIndex: number | null;
  result: TestResultPayload | null;
  warnings: string[];
  error: string | null;
  testedAt: string | null;
  run: (index: number) => Promise<void>;
  retry: () => Promise<void>;
  close: () => void;
}

function signatureOf(values: AiModelFormValues, index: number): string {
  const row = values.models?.[index];
  return JSON.stringify({
    baseUrl: values.baseUrl,
    auth: values.auth,
    modelIndex: index,
    row: row
      ? {
          model: row.model,
          type: row.type,
          endpoints: row.endpoints,
          enabled: row.enabled,
        }
      : null,
    resourceType: values.modelType,
  });
}

function nowLabel(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

interface RunInput {
  resource: ResourceDetail;
  form: ReturnType<typeof useForm<AiModelFormValues>>;
  applyIssues: (issues: { path: string; message: string }[]) => void;
  goToField: (path: string) => void;
}

function useTestState() {
  const [testing, setTesting] = useState(false);
  const [targetIndex, setTargetIndex] = useState<number | null>(null);
  const [result, setResult] = useState<TestResultPayload | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [testedAt, setTestedAt] = useState<string | null>(null);
  const clear = useCallback(() => {
    setResult(null);
    setWarnings([]);
    setError(null);
    setTestedAt(null);
  }, []);
  return {
    testing,
    setTesting,
    targetIndex,
    setTargetIndex,
    result,
    setResult,
    warnings,
    setWarnings,
    error,
    setError,
    testedAt,
    setTestedAt,
    clear,
  };
}

type TestState = ReturnType<typeof useTestState>;

async function requestTest(input: RunInput, index: number, signal: AbortSignal) {
  const values = input.form.getValues();
  const rows = formModelRows(values);
  if (!rows.length) return { kind: 'error' as const, message: '先添加模型再测试连接' };
  if (rows[index]?.effectiveType === 'video') {
    return {
      kind: 'error' as const,
      message: '视频不支持测试，用 /v1/videos 创建任务验证。',
    };
  }
  const issues = validateConnectionFields(values, index);
  if (issues.length) {
    input.applyIssues(issues);
    input.goToField(issues[0].path);
    return { kind: 'error' as const, message: CONNECTION_FIELDS_ERROR };
  }
  const response = (await api.testAiResource(
    buildTestPayload(input.resource, values, index),
    signal,
  )) as unknown as TestResponse;
  return {
    kind: 'done' as const,
    result: response.result ?? null,
    warnings: response.warnings ?? [],
  };
}

function applySuccess(state: TestState, outcome: Awaited<ReturnType<typeof requestTest>>): void {
  if (outcome.kind === 'error') {
    state.setError(outcome.message);
    return;
  }
  state.setResult(outcome.result);
  state.setWarnings(outcome.warnings);
  state.setTestedAt(nowLabel());
}

export function useModelTest(
  input: RunInput,
  { disabled = false }: { disabled?: boolean } = {},
): ModelTestState {
  const state = useTestState();
  const abortRef = useRef<AbortController | null>(null);
  const controllerRef = (): AbortController => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    return controller;
  };
  const runAt = useCallback(
    async (index: number) => {
      if (disabled) return;
      const controller = controllerRef();
      state.setTesting(true);
      state.setTargetIndex(index);
      state.clear();
      const signature = signatureOf(input.form.getValues(), index);
      try {
        const outcome = await requestTest(input, index, controller.signal);
        if (controller.signal.aborted) return;
        if (signatureOf(input.form.getValues(), index) !== signature) return;
        applySuccess(state, outcome);
      } catch (error) {
        if (controller.signal.aborted) return;
        state.setError(describeTestError(error));
        state.setTestedAt(nowLabel());
      } finally {
        if (!controller.signal.aborted) state.setTesting(false);
      }
    },
    [disabled, input, state],
  );
  const close = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    state.setTesting(false);
    state.setTargetIndex(null);
    state.clear();
  }, [state]);
  const retry = useCallback(async () => {
    if (state.targetIndex === null) return;
    await runAt(state.targetIndex);
  }, [runAt, state.targetIndex]);
  useEffect(() => () => abortRef.current?.abort(), []);
  return {
    testing: state.testing,
    targetIndex: state.targetIndex,
    result: state.result,
    warnings: state.warnings,
    error: state.error,
    testedAt: state.testedAt,
    run: runAt,
    retry,
    close,
  };
}
