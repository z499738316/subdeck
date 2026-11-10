import { useDirtyGuard, type DirtyGuard } from '@/hooks/use-dirty-guard';
import { useEnumParam } from '@/hooks/use-url-state';
import type { ResourceDetail } from '@/lib/api-types';
import { SECTION_KEYS, type SectionKey } from './constants';
import type { AiModelFormValues } from './schema';
import { useBudgetEditor, type BudgetEditor } from './use-budget-editor';
import { useUpstreamKeys, type UpstreamKeysEditor } from './use-upstream-keys';
import { useEditorForm, type EditorFormState } from './use-editor-form';
import { useFieldNavigation } from './use-field-navigation';
import { useEditorKeyState } from './use-editor-key-state';
import { useEditorTest } from './use-editor-test';
import { useSaveSuccess } from './use-save-success';
import { useEditorSave } from './use-editor-save';
import { useZeroConfirmation, type ZeroConfirmation } from './use-zero-confirmation';
import { useEditorActions } from './use-editor-actions';
import type { TestResultPayload } from './types';

export type { ZeroConfirmation };

export interface AiModelEditor {
  resource: ResourceDetail;
  form: ReturnType<typeof useEditorForm>['form'];
  values: AiModelFormValues;
  dirty: boolean;
  section: SectionKey;
  setSection: (value: SectionKey) => void;
  guard: DirtyGuard;
  submit: () => void;
  saving: boolean;
  saveError: string | null;
  summaryErrors: EditorFormState['summaryErrors'];
  submitAttempted: boolean;
  goToField: (path: string) => void;
  resetAll: () => void;
  test: () => Promise<void>;
  testing: boolean;
  testResult: TestResultPayload | null;
  testWarnings: string[];
  testError: string | null;
  clearTest: () => void;
  keyRotating: boolean;
  startKeyRotation: () => void;
  cancelKeyRotation: () => void;
  clearSavedKey: () => void;
  undoClearKey: () => void;
  hasKey: boolean;
  budget: BudgetEditor;
  keys: UpstreamKeysEditor;
  zero: ZeroConfirmation | null;
  requestZeroSave: () => void;
  confirmZeroSave: () => Promise<void>;
  cancelZero: () => void;
}

export function useAiModelEditor(
  resource: ResourceDetail,
  reload: () => Promise<unknown>,
): AiModelEditor {
  const budget = useBudgetEditor(resource);
  const keys = useUpstreamKeys(resource);
  const formState = useEditorForm(resource, budget.dirty);
  const dirty = formState.form.formState.isDirty || budget.dirty;
  const guard = useDirtyGuard(dirty);
  const [section, setSection] = useEnumParam<SectionKey>('section', SECTION_KEYS, 'model');
  const goToField = useFieldNavigation(formState.form, section, setSection);
  const keyState = useEditorKeyState(formState.form);
  const testState = useEditorTest(
    resource,
    formState.form,
    formState.hasKey,
    formState.applyIssues,
    goToField,
  );
  const onSuccess = useSaveSuccess(budget, formState, keyState, testState, reload);
  const saveState = useEditorSave(resource, formState.form, budget, setSection, onSuccess);
  const zeroState = useZeroConfirmation(saveState.performSave, formState.form, resource.ai, budget);
  const actions = useEditorActions({
    formState,
    budget,
    saveState,
    zeroState,
    keyState,
    testState,
    goToField,
    setSection,
  });

  return {
    resource,
    budget,
    keys,
    dirty,
    section,
    setSection,
    guard,
    goToField,
    ...formState,
    ...saveState,
    ...testState,
    ...keyState,
    ...zeroState,
    ...actions,
  };
}
