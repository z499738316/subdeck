/*
 * 模型抽屉的 React 状态骨架：打开/关闭/补丁/校验派生。
 * 草稿包含上游名、对外名（不展示/不管理）、端点数组与逐行 JSON 文本、价格、预算。
 */
import { useCallback, useMemo, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import { commitDraft, draftPayload, effectiveTypeOf, validateDraft } from './model-drawer-draft';
import { seedFor } from './model-drawer-seed';
import type { DrawerErrorState, DrawerTarget } from './types';

export interface DrawerInput {
  form: ReturnType<typeof useForm<AiModelFormValues>>;
  values: AiModelFormValues;
  resourceType: string;
}

export interface DrawerCore {
  target: DrawerTarget | null;
  draft: AiModelRowValues | null;
  endpointTexts: string[];
  endpointErrors: Record<number, string>;
  attempted: boolean;
  confirmCloseOpen: boolean;
  pendingOpen: DrawerTarget | null;
  pendingType: string | null;
  dirty: boolean;
  setDraft: (next: AiModelRowValues) => void;
  setEndpointTexts: (texts: string[]) => void;
  setEndpointErrors: (errors: Record<number, string>) => void;
  setAttempted: (value: boolean) => void;
  setPendingType: (value: string | null) => void;
  setConfirmCloseOpen: (value: boolean) => void;
  open: (target: DrawerTarget) => void;
  closeNow: () => void;
  requestClose: () => void;
  confirmClose: () => void;
  stayOpen: () => void;
}

interface DrawerFields {
  target: DrawerTarget | null;
  draft: AiModelRowValues | null;
  endpointTexts: string[];
  endpointErrors: Record<number, string>;
  initialSnapshot: string;
  initialTexts: string;
  attempted: boolean;
  confirmCloseOpen: boolean;
  pendingOpen: DrawerTarget | null;
  pendingType: string | null;
}

const EMPTY_FIELDS: DrawerFields = {
  target: null,
  draft: null,
  endpointTexts: [],
  endpointErrors: {},
  initialSnapshot: '',
  initialTexts: '',
  attempted: false,
  confirmCloseOpen: false,
  pendingOpen: null,
  pendingType: null,
};

function draftSnapshot(draft: AiModelRowValues | null): string {
  return draft ? JSON.stringify(draft) : '';
}

function textsSnapshot(texts: string[]): string {
  return JSON.stringify(texts);
}

function useDrawerFields() {
  const [fields, setFields] = useState<DrawerFields>(EMPTY_FIELDS);
  const patch = useCallback(
    (next: Partial<DrawerFields>) => setFields((current) => ({ ...current, ...next })),
    [],
  );
  const clearState = useCallback(() => setFields(EMPTY_FIELDS), []);
  return { fields, setFields, patch, clearState };
}

function isDirty(fields: DrawerFields): boolean {
  return (
    Boolean(fields.target && fields.draft) &&
    (draftSnapshot(fields.draft) !== fields.initialSnapshot ||
      textsSnapshot(fields.endpointTexts) !== fields.initialTexts)
  );
}

function useDrawerOpener(
  fields: DrawerFields,
  setFields: (next: DrawerFields) => void,
  values: AiModelFormValues,
) {
  const dirty = isDirty(fields);
  const applyOpen = useCallback(
    (target: DrawerTarget) => {
      const seed = seedFor(target, values);
      setFields({
        target,
        draft: seed.draft,
        endpointTexts: seed.endpointTexts,
        endpointErrors: {},
        initialSnapshot: draftSnapshot(seed.draft),
        initialTexts: textsSnapshot(seed.endpointTexts),
        attempted: false,
        confirmCloseOpen: false,
        pendingOpen: null,
        pendingType: null,
      });
    },
    [setFields, values],
  );
  const open = useCallback(
    (target: DrawerTarget) => {
      if (dirty) {
        setFields({ ...fields, pendingOpen: target, confirmCloseOpen: true });
        return;
      }
      applyOpen(target);
    },
    [applyOpen, dirty, fields, setFields],
  );
  return { dirty, applyOpen, open };
}

function useDrawerSetters(patch: (next: Partial<DrawerFields>) => void) {
  return {
    setDraft: useCallback((draft: AiModelRowValues) => patch({ draft }), [patch]),
    setEndpointTexts: useCallback((endpointTexts: string[]) => patch({ endpointTexts }), [patch]),
    setEndpointErrors: useCallback(
      (endpointErrors: Record<number, string>) => patch({ endpointErrors }),
      [patch],
    ),
    setAttempted: useCallback((attempted: boolean) => patch({ attempted }), [patch]),
    setPendingType: useCallback((pendingType: string | null) => patch({ pendingType }), [patch]),
    setConfirmCloseOpen: useCallback(
      (confirmCloseOpen: boolean) => patch({ confirmCloseOpen }),
      [patch],
    ),
  };
}

function useDrawerCloseActions(
  fields: DrawerFields,
  patch: (next: Partial<DrawerFields>) => void,
  clearState: () => void,
  applyOpen: (target: DrawerTarget) => void,
  dirty: boolean,
) {
  const closeNow = useCallback(() => clearState(), [clearState]);
  const requestClose = useCallback(() => {
    if (!fields.target) return;
    if (dirty) patch({ confirmCloseOpen: true });
    else closeNow();
  }, [closeNow, dirty, fields.target, patch]);
  const confirmClose = useCallback(() => {
    const pending = fields.pendingOpen;
    closeNow();
    if (pending) applyOpen(pending);
  }, [applyOpen, closeNow, fields.pendingOpen]);
  const stayOpen = useCallback(
    () => patch({ confirmCloseOpen: false, pendingOpen: null }),
    [patch],
  );
  return { closeNow, requestClose, confirmClose, stayOpen };
}

function composeCore(
  fields: DrawerFields,
  dirty: boolean,
  open: (target: DrawerTarget) => void,
  setters: ReturnType<typeof useDrawerSetters>,
  close: ReturnType<typeof useDrawerCloseActions>,
): DrawerCore {
  return {
    target: fields.target,
    draft: fields.draft,
    endpointTexts: fields.endpointTexts,
    endpointErrors: fields.endpointErrors,
    attempted: fields.attempted,
    confirmCloseOpen: fields.confirmCloseOpen,
    pendingOpen: fields.pendingOpen,
    pendingType: fields.pendingType,
    dirty,
    open,
    setDraft: setters.setDraft,
    setEndpointTexts: setters.setEndpointTexts,
    setEndpointErrors: setters.setEndpointErrors,
    setAttempted: setters.setAttempted,
    setPendingType: setters.setPendingType,
    setConfirmCloseOpen: setters.setConfirmCloseOpen,
    closeNow: close.closeNow,
    requestClose: close.requestClose,
    confirmClose: close.confirmClose,
    stayOpen: close.stayOpen,
  };
}

export function useDrawerCore(values: AiModelFormValues): DrawerCore {
  const { fields, setFields, patch, clearState } = useDrawerFields();
  const { dirty, applyOpen, open } = useDrawerOpener(fields, setFields, values);
  const setters = useDrawerSetters(patch);
  const close = useDrawerCloseActions(fields, patch, clearState, applyOpen, dirty);
  return composeCore(fields, dirty, open, setters, close);
}

const EMPTY_DRAWER_ERRORS: DrawerErrorState = {
  count: 0,
  basic: [],
  endpoints: [],
  pricing: [],
  budget: [],
  basicFields: {},
  endpointFields: {},
  pricingFields: {},
  budgetFields: {},
  first: undefined,
};

export function useDrawerDerived(
  core: DrawerCore,
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  resourceType: string,
) {
  const errors = useMemo(
    () =>
      core.draft && core.target
        ? validateDraft(core.draft, resourceType, core.endpointErrors)
        : EMPTY_DRAWER_ERRORS,
    [core.draft, core.endpointErrors, core.target, resourceType],
  );
  const effectiveType = core.draft ? effectiveTypeOf(core.draft, resourceType) : resourceType;

  const commit = useCallback((): number | null => {
    if (!core.draft || !core.target) return null;
    return commitDraft({ form, target: core.target, payload: draftPayload(core.draft) });
  }, [core.draft, core.target, form]);

  const done = useCallback((): boolean => {
    if (!core.draft || !core.target) return false;
    core.setAttempted(true);
    if (errors.count > 0) return false;
    commit();
    core.closeNow();
    return true;
  }, [commit, core, errors.count]);

  return { errors, effectiveType, done };
}
