import { useCallback, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { AiModelFormValues } from './schema';

export interface EditorKeyState {
  keyRotating: boolean;
  startKeyRotation: () => void;
  cancelKeyRotation: () => void;
  clearSavedKey: () => void;
  undoClearKey: () => void;
  resetKeyState: () => void;
}

export function useEditorKeyState(
  form: ReturnType<typeof useForm<AiModelFormValues>>,
): EditorKeyState {
  const [keyRotating, setKeyRotating] = useState(false);

  const startKeyRotation = useCallback(() => {
    setKeyRotating(true);
    form.setValue('clearKey', false, { shouldDirty: true });
    form.setValue('apiKey', '', { shouldDirty: false });
  }, [form]);

  const cancelKeyRotation = useCallback(() => {
    setKeyRotating(false);
    form.setValue('apiKey', '', { shouldDirty: true });
  }, [form]);

  const clearSavedKey = useCallback(() => {
    setKeyRotating(false);
    form.setValue('apiKey', '', { shouldDirty: false });
    form.setValue('clearKey', true, { shouldDirty: true });
  }, [form]);

  const undoClearKey = useCallback(() => {
    form.setValue('clearKey', false, { shouldDirty: true });
  }, [form]);

  const resetKeyState = useCallback(() => setKeyRotating(false), []);

  return {
    keyRotating,
    startKeyRotation,
    cancelKeyRotation,
    clearSavedKey,
    undoClearKey,
    resetKeyState,
  };
}
