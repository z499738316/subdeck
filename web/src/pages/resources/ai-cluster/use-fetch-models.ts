import { useCallback, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { useForm } from 'react-hook-form';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import { emptyModelRow } from '../ai-model/schema';

export interface FetchModelsState {
  open: boolean;
  setOpen: (open: boolean) => void;
  loading: boolean;
  error: string | null;
  blocked: string | null;
  models: string[];
  search: string;
  setSearch: (value: string) => void;
  selected: Set<string>;
  toggle: (id: string) => void;
  selectAllAvailable: () => void;
  availableCount: number;
  canConfirm: boolean;
  confirm: () => number;
  retry: () => void;
  close: () => void;
}

interface FetchInput {
  resource: ResourceView;
  form: ReturnType<typeof useForm<AiModelFormValues>>;
  hasEnabledKey: boolean;
  disabled?: boolean;
}

type AiModelForm = ReturnType<typeof useForm<AiModelFormValues>>;
type ModelStatus = 'available' | 'exists' | 'mapping';

function blockedReason(values: AiModelFormValues, hasEnabledKey: boolean): string | null {
  if (!String(values.baseUrl ?? '').trim()) return '先填写接口地址。';
  if (values.auth !== 'none' && !hasEnabledKey) return '没有启用的密钥，无法获取模型。';
  return null;
}

function existingNames(values: AiModelFormValues): {
  upstream: Set<string>;
  mappings: Set<string>;
} {
  const upstream = new Set<string>();
  const mappings = new Set<string>();
  for (const row of values.models ?? []) {
    const model = String(row.model ?? '').trim();
    if (model) upstream.add(model);
    for (const mapping of row.mappings ?? []) {
      const name = String(mapping ?? '').trim();
      if (name) mappings.add(name);
    }
  }
  return { upstream, mappings };
}

function useFetchModelsStore() {
  const [open, setOpenState] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);
  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setSearch('');
    setSelected(new Set());
    setModels([]);
    setError(null);
    setBlocked(null);
  }, []);
  const start = useCallback(() => {
    setOpenState(true);
    setSelected(new Set());
    setSearch('');
  }, []);
  const close = useCallback(() => {
    setOpenState(false);
    reset();
  }, [reset]);
  return {
    open,
    loading,
    setLoading,
    error,
    setError,
    blocked,
    setBlocked,
    models,
    setModels,
    search,
    setSearch,
    selected,
    setSelected,
    abortRef,
    start,
    close,
  };
}

function useModelStatus(form: AiModelForm) {
  const values = form.getValues();
  const names = useMemo(() => existingNames(values), [values]);
  return useCallback(
    (id: string): ModelStatus => {
      if (names.upstream.has(id)) return 'exists';
      if (names.mappings.has(id)) return 'mapping';
      return 'available';
    },
    [names],
  );
}

function useModelLoader(options: {
  form: AiModelForm;
  hasEnabledKey: boolean;
  resourceId: ResourceView['id'];
  abortRef: { current: AbortController | null };
  setBlocked: (value: string | null) => void;
  setLoading: (value: boolean) => void;
  setError: (value: string | null) => void;
  setModels: (value: string[]) => void;
}) {
  const { form, hasEnabledKey, resourceId, abortRef } = options;
  const { setBlocked, setLoading, setError, setModels } = options;
  return useCallback(async () => {
    const current = form.getValues();
    const reason = blockedReason(current, hasEnabledKey);
    if (reason) {
      setBlocked(reason);
      setLoading(false);
      return;
    }
    setBlocked(null);
    setLoading(true);
    setError(null);
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    try {
      const result = await api.fetchAiModels(
        { resourceId, baseUrl: current.baseUrl, auth: current.auth },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setModels(result.data.models.map((item) => item.id));
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(errorMessage(err));
      setModels([]);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [abortRef, form, hasEnabledKey, resourceId, setBlocked, setError, setLoading, setModels]);
}

function useModelSelection(options: {
  models: string[];
  search: string;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  statusOf: (id: string) => ModelStatus;
}) {
  const { models, search, setSelected, statusOf } = options;
  const visible = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return models.filter((id) => !keyword || id.toLowerCase().includes(keyword));
  }, [models, search]);
  const available = useMemo(
    () => visible.filter((id) => statusOf(id) === 'available'),
    [statusOf, visible],
  );
  const toggle = useCallback(
    (id: string) => {
      if (statusOf(id) !== 'available') return;
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [setSelected, statusOf],
  );
  const selectAllAvailable = useCallback(() => {
    setSelected((current) => {
      const allSelected = available.length > 0 && available.every((id) => current.has(id));
      const next = new Set(current);
      for (const id of available) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, [available, setSelected]);
  return { visible, available, toggle, selectAllAvailable };
}

function buildAddedRows(
  selected: Set<string>,
  existingRows: AiModelFormValues['models'],
): AiModelRowValues[] {
  const existing = new Set(existingRows.map((row) => String(row.model ?? '').trim()));
  const added: AiModelRowValues[] = [];
  for (const id of selected) {
    if (existing.has(id)) continue;
    existing.add(id);
    added.push({
      ...emptyModelRow({ modelType: 'chat' }),
      model: id,
      mappings: [id],
      type: 'chat',
      endpoints: [],
    });
  }
  return added;
}

function useOpenHandler(options: {
  start: () => void;
  closeStore: () => void;
  load: () => Promise<void>;
  disabled?: boolean;
  setBlocked: (value: string) => void;
}) {
  const { start, closeStore, load, disabled, setBlocked } = options;
  return useCallback(
    (next: boolean) => {
      if (!next) {
        closeStore();
        return;
      }
      start();
      if (disabled) {
        setBlocked('正在保存或密钥操作进行中，请稍候。');
        return;
      }
      void load();
    },
    [closeStore, disabled, load, setBlocked, start],
  );
}

function useConfirmModels(options: {
  form: AiModelForm;
  selected: Set<string>;
  setOpen: (open: boolean) => void;
}) {
  const { form, selected, setOpen } = options;
  return useCallback((): number => {
    const rows = form.getValues('models') ?? [];
    const added = buildAddedRows(selected, rows);
    if (added.length) {
      form.setValue('models', [...rows, ...added] as never, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
    setOpen(false);
    return added.length;
  }, [form, selected, setOpen]);
}

export function useFetchModels(input: FetchInput): FetchModelsState {
  const { resource, form, hasEnabledKey } = input;
  const store = useFetchModelsStore();
  const statusOf = useModelStatus(form);
  const load = useModelLoader({
    form,
    hasEnabledKey,
    resourceId: resource.id,
    abortRef: store.abortRef,
    setBlocked: store.setBlocked,
    setLoading: store.setLoading,
    setError: store.setError,
    setModels: store.setModels,
  });
  const selection = useModelSelection({
    models: store.models,
    search: store.search,
    setSelected: store.setSelected,
    statusOf,
  });
  const setOpen = useOpenHandler({
    start: store.start,
    closeStore: store.close,
    load,
    disabled: input.disabled,
    setBlocked: store.setBlocked,
  });
  const close = useCallback(() => setOpen(false), [setOpen]);
  const confirm = useConfirmModels({ form, selected: store.selected, setOpen });
  return {
    open: store.open,
    setOpen,
    loading: store.loading,
    error: store.error,
    blocked: store.blocked,
    models: selection.visible,
    search: store.search,
    setSearch: store.setSearch,
    selected: store.selected,
    toggle: selection.toggle,
    selectAllAvailable: selection.selectAllAvailable,
    availableCount: selection.available.length,
    canConfirm: store.selected.size > 0 && !store.loading && !store.blocked,
    confirm,
    retry: () => void load(),
    close,
  };
}
