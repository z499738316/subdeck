import * as React from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { McpTestCallInput } from '@/lib/api-types';
import {
  buildArguments,
  formToJsonText,
  initialFormValues,
  jsonToFormValues,
  parseArgumentsJson,
  validateTimeout,
  type FormErrors,
  type FormValue,
  type FormValues,
  type ParamMode,
  type SchemaModel,
} from './test-call-model';
import { outcomeFromError, outcomeFromResponse, type TestCallOutcome } from './test-call-outcome';
import type { ToolEntry } from './tools-model';
import type { McpEndpointRef } from './types';

function focusFirstError() {
  requestAnimationFrame(() => {
    const dialog = document.querySelector('[data-testid="dialog-mcp-test-call"]');
    const target = dialog?.querySelector<HTMLElement>('[aria-invalid="true"]');
    target?.focus();
  });
}

function resolveArguments(
  mode: ParamMode,
  model: SchemaModel,
  formValues: FormValues,
  jsonText: string,
) {
  if (mode === 'json') {
    const parsed = parseArgumentsJson(jsonText);
    return { args: parsed.args, jsonError: parsed.error ?? null, fieldErrors: {} as FormErrors };
  }
  const built = buildArguments(model.fields, formValues);
  const failed = Object.keys(built.errors).length > 0;
  return { args: failed ? undefined : built.args, jsonError: null, fieldErrors: built.errors };
}

type ModeTransition = {
  mode?: ParamMode;
  formValues?: FormValues;
  fieldErrors?: FormErrors;
  jsonText?: string;
  jsonError?: string | null;
  modeError?: string | null;
};

function nextModeState(
  next: ParamMode,
  model: SchemaModel,
  jsonText: string,
  formValues: FormValues,
): ModeTransition {
  if (next === 'form') {
    const parsed = parseArgumentsJson(jsonText);
    if (parsed.error) {
      return { jsonError: parsed.error, modeError: 'JSON 解析失败，修正后才能切换到表单。' };
    }
    return {
      mode: 'form',
      formValues: jsonToFormValues(model.fields, parsed.args ?? {}),
      jsonError: null,
    };
  }
  return {
    mode: 'json',
    jsonText: formToJsonText(model.fields, formValues),
    fieldErrors: {},
    jsonError: null,
  };
}

export function useTestCallForm(model: SchemaModel, open: boolean) {
  const [mode, setMode] = React.useState<ParamMode>(model.mode);
  const [formValues, setFormValues] = React.useState<FormValues>(() =>
    initialFormValues(model.fields),
  );
  const [fieldErrors, setFieldErrors] = React.useState<FormErrors>({});
  const [jsonText, setJsonText] = React.useState(() => JSON.stringify(model.template, null, 2));
  const [jsonError, setJsonError] = React.useState<string | null>(null);
  const [modeError, setModeError] = React.useState<string | null>(null);
  const [timeoutSeconds, setTimeoutSeconds] = React.useState(60);
  const [timeoutError, setTimeoutError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setMode(model.mode);
    setFormValues(initialFormValues(model.fields));
    setFieldErrors({});
    setJsonText(JSON.stringify(model.template, null, 2));
    setJsonError(null);
    setModeError(null);
    setTimeoutSeconds(60);
    setTimeoutError(null);
  }, [open, model]);

  const changeMode = (next: ParamMode) => {
    const transition = nextModeState(next, model, jsonText, formValues);
    if (transition.formValues) setFormValues(transition.formValues);
    if (transition.fieldErrors) setFieldErrors(transition.fieldErrors);
    if (transition.jsonText !== undefined) setJsonText(transition.jsonText);
    if (transition.mode) setMode(transition.mode);
    setJsonError(transition.jsonError ?? null);
    setModeError(transition.modeError ?? null);
  };

  return {
    mode,
    formValues,
    fieldErrors,
    jsonText,
    jsonError,
    modeError,
    timeoutSeconds,
    timeoutError,
    setFieldErrors,
    setJsonError,
    setTimeoutError,
    changeMode,
    onFormValue: (key: string, value: FormValue) =>
      setFormValues((prev) => ({ ...prev, [key]: value })),
    onJsonChange: (text: string) => {
      setJsonText(text);
      setJsonError(null);
    },
    onTimeoutChange: (seconds: number) => {
      setTimeoutSeconds(seconds);
      setTimeoutError(null);
    },
  };
}

export function useTestCallRunner(
  endpoint: McpEndpointRef,
  tool: ToolEntry | null,
  readOnly: boolean,
  timeoutSeconds: number,
) {
  const [result, setResult] = React.useState<TestCallOutcome | null>(null);
  const mutation = useMutation({
    mutationFn: (input: McpTestCallInput) => api.testCallMcpServer(endpoint.id, input),
    onSuccess: (data) => setResult(outcomeFromResponse(data)),
    onError: (error) => setResult(outcomeFromError(error, timeoutSeconds)),
  });
  const run = (args: Record<string, unknown>) => {
    if (!tool) return;
    setResult(null);
    mutation.mutate({
      tool: tool.name,
      arguments: args,
      timeoutMs: timeoutSeconds * 1000,
      ...(readOnly ? {} : { confirm: true }),
    });
  };
  return { result, setResult, pending: mutation.isPending, run };
}

export type TestCallForm = ReturnType<typeof useTestCallForm>;

export function submitTestCall(options: {
  model: SchemaModel;
  form: TestCallForm;
  readOnly: boolean;
  runner: ReturnType<typeof useTestCallRunner>;
  requestConfirm: (args: Record<string, unknown>) => void;
}) {
  const { model, form, readOnly, runner, requestConfirm } = options;
  const timeoutError = validateTimeout(form.timeoutSeconds);
  form.setTimeoutError(timeoutError);
  if (timeoutError) return;
  const resolved = resolveArguments(form.mode, model, form.formValues, form.jsonText);
  form.setJsonError(resolved.jsonError);
  form.setFieldErrors(resolved.fieldErrors);
  if (!resolved.args) {
    if (form.mode === 'form') focusFirstError();
    return;
  }
  if (readOnly) runner.run(resolved.args);
  else requestConfirm(resolved.args);
}
