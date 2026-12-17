import { useMemo, useRef, useState } from 'react';
import type { FormErrorItem } from '@/components/common/form-error-summary';
import type { PluginTestResult } from '@/lib/contracts/generated';
import {
  DRY_RUN_TOO_LARGE_ERROR,
  PLUGIN_DRY_RUN_MAX_BYTES,
  dryRunFieldErrorsOf,
  dryRunRequestError,
  errorStatus,
  mapDryRunFieldErrors,
  resolveContentType,
  utf8ByteLength,
  type DryRunContentType,
  type DryRunFormat,
} from './plugin-model';
import { usePluginTest } from './use-plugins';

export interface DryRunSnapshot {
  content: string;
  contentType: DryRunContentType;
  format: DryRunFormat;
}

export type DryRunOutcome =
  | {
      kind: 'success';
      runId: number;
      snapshot: DryRunSnapshot;
      output: string;
      inputBytes: number;
      outputBytes?: number;
      durationMs: number;
    }
  | { kind: 'failure'; errorCategory?: string; inputBytes: number; durationMs: number };

export interface DryRunFieldErrors {
  content?: string;
  contentType?: string;
  format?: string;
}

function useDryRunState() {
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<DryRunFormat>('proxy-list');
  const [contentType, setContentTypeState] = useState<DryRunContentType>('text/plain');
  const [fieldErrors, setFieldErrors] = useState<DryRunFieldErrors>({});
  const [errorItems, setErrorItems] = useState<FormErrorItem[]>([]);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<DryRunOutcome | null>(null);
  const clear = () => {
    setOutcome(null);
    setRequestError(null);
    setErrorItems([]);
    setFieldErrors({});
  };
  return {
    content,
    format,
    contentType,
    fieldErrors,
    setFieldErrors,
    errorItems,
    setErrorItems,
    requestError,
    setRequestError,
    outcome,
    setOutcome,
    clear,
    onContentChange: (value: string) => {
      setContent(value);
      clear();
    },
    onFormatChange: (value: DryRunFormat) => {
      setFormat(value);
      setContentTypeState(resolveContentType(value, contentType));
      clear();
    },
    onContentTypeChange: (value: DryRunContentType) => {
      setContentTypeState(value);
      clear();
    },
  };
}

type DryRunState = ReturnType<typeof useDryRunState>;

function applyDryRunSuccess(
  state: DryRunState,
  snapshot: DryRunSnapshot,
  result: PluginTestResult,
  runId: number,
) {
  if (!result.ok) {
    state.setOutcome({
      kind: 'failure',
      errorCategory: result.errorCategory,
      inputBytes: result.inputBytes,
      durationMs: result.durationMs,
    });
    return;
  }
  state.setOutcome({
    kind: 'success',
    runId,
    snapshot,
    output: result.output ?? '',
    inputBytes: result.inputBytes,
    outputBytes: result.outputBytes,
    durationMs: result.durationMs,
  });
}

function applyDryRunError(state: DryRunState, error: unknown, onNotFound?: () => void) {
  state.setOutcome(null);
  if (errorStatus(error) === 422) {
    state.setFieldErrors(dryRunFieldErrorsOf(error));
    state.setErrorItems(mapDryRunFieldErrors(error));
    state.setRequestError(null);
    return;
  }
  state.setFieldErrors({});
  state.setErrorItems([]);
  state.setRequestError(dryRunRequestError(error));
  if (errorStatus(error) === 404) onNotFound?.();
}

function useDryRunSubmit(pluginId: string, state: DryRunState, onNotFound?: () => void) {
  const mutation = usePluginTest();
  const runIdRef = useRef(0);
  const bytes = useMemo(() => utf8ByteLength(state.content), [state.content]);
  const sizeError = bytes > PLUGIN_DRY_RUN_MAX_BYTES ? DRY_RUN_TOO_LARGE_ERROR : null;

  const submit = () => {
    if (mutation.isPending || sizeError) return;
    const snapshot: DryRunSnapshot = {
      content: state.content,
      contentType: state.contentType,
      format: state.format,
    };
    state.setOutcome(null);
    state.setRequestError(null);
    state.setErrorItems([]);
    state.setFieldErrors({});
    mutation.mutate(
      {
        id: pluginId,
        input: {
          content: snapshot.content,
          contentType: snapshot.contentType,
          format: snapshot.format,
        },
      },
      {
        onSuccess: (response) => {
          if (response.data.ok) runIdRef.current += 1;
          applyDryRunSuccess(state, snapshot, response.data, runIdRef.current);
        },
        onError: (error) => applyDryRunError(state, error, onNotFound),
      },
    );
  };

  return { running: mutation.isPending, bytes, sizeError, submit };
}

export function usePluginDryRun(pluginId: string, onNotFound?: () => void) {
  const state = useDryRunState();
  const submit = useDryRunSubmit(pluginId, state, onNotFound);
  return { ...state, ...submit };
}
