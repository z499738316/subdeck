import { useCallback, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import type { AiModelFormValues } from './schema';
import { buildTestPayload } from './form-mapping';
import { validateConnectionFields } from './schema';
import { describeTestError } from './editor-api-errors';
import type { TestResponse, TestResultPayload } from './types';

export interface EditorTestState {
  testing: boolean;
  testResult: TestResultPayload | null;
  testWarnings: string[];
  testError: string | null;
  test: () => Promise<void>;
  clearTest: () => void;
}

export function useEditorTest(
  resource: ResourceDetail,
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  hasKey: boolean,
  applyIssues: (issues: { path: string; message: string }[]) => void,
  goToField: (path: string) => void,
): EditorTestState {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResultPayload | null>(null);
  const [testWarnings, setTestWarnings] = useState<string[]>([]);
  const [testError, setTestError] = useState<string | null>(null);

  const clearTest = useCallback(() => {
    setTestResult(null);
    setTestWarnings([]);
    setTestError(null);
  }, []);

  const test = useCallback(async () => {
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    setTestWarnings([]);
    try {
      const current = form.getValues();
      if (current.modelType === 'video') {
        setTestError('视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证。');
        return;
      }
      const issues = validateConnectionFields(current, hasKey);
      if (issues.length) {
        applyIssues(issues);
        goToField(issues[0].path);
        setTestError('请先修正上游连接字段，再测试连接。');
        return;
      }
      const response = (await api.testAiResource(
        buildTestPayload(resource, current),
      )) as unknown as TestResponse;
      setTestResult(response.result ?? null);
      setTestWarnings(response.warnings ?? []);
    } catch (error) {
      setTestError(describeTestError(error));
    } finally {
      setTesting(false);
    }
  }, [applyIssues, form, goToField, hasKey, resource]);

  return { testing, testResult, testWarnings, testError, test, clearTest };
}
