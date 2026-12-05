import * as React from 'react';
import type { McpServer } from '@/components/mcp/types';
import type { KeyValueRow } from '@/components/common/key-value-editor';
import {
  buildServerPayload,
  formSignature,
  initServerForm,
  slugifyMcpName,
  type ServerFormState,
} from './server-model';
import { clearPair, markPairReplacing, withPairRows, type PairField } from './server-pairs';
import { useServerSave } from './use-server-save';

interface ClearTarget {
  field: PairField;
  key: string;
}

function useServerForm(open: boolean, server: McpServer | null) {
  const [form, setForm] = React.useState<ServerFormState>(() => initServerForm(server));
  const [initialSig, setInitialSig] = React.useState(() => formSignature(initServerForm(server)));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [slugTouched, setSlugTouched] = React.useState(Boolean(server));
  React.useEffect(() => {
    if (!open) return;
    const next = initServerForm(server);
    setForm(next);
    setInitialSig(formSignature(next));
    setErrors({});
    setSlugTouched(Boolean(server));
    // 只按端点 id 重置，避免列表刷新替换 server 对象时冲掉正在编辑的草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, server?.id]);
  const dirty = formSignature(form) !== initialSig;
  const patch = (value: Partial<ServerFormState>) =>
    setForm((prev) => ({
      ...prev,
      ...value,
      transportTouched:
        prev.transportTouched ||
        (value.transport !== undefined && value.transport !== prev.transport),
    }));
  const nameInput = (name: string) =>
    setForm((prev) => ({
      ...prev,
      name,
      slug: slugTouched ? prev.slug : slugifyMcpName(name),
    }));
  return { form, setForm, errors, setErrors, slugTouched, setSlugTouched, dirty, patch, nameInput };
}

function useServerPairs(setForm: React.Dispatch<React.SetStateAction<ServerFormState>>) {
  const [clearTarget, setClearTarget] = React.useState<ClearTarget | null>(null);
  const pairRows = (field: PairField, rows: KeyValueRow[]) =>
    setForm((prev) => withPairRows(prev, field, rows));
  const replacePair = (field: PairField, key: string) =>
    setForm((prev) => markPairReplacing(prev, field, key));
  const confirmClear = () => {
    if (clearTarget) setForm((prev) => clearPair(prev, clearTarget.field, clearTarget.key));
    setClearTarget(null);
  };
  return { clearTarget, setClearTarget, pairRows, replacePair, confirmClear };
}

export function useServerEditor(
  open: boolean,
  server: McpServer | null,
  onOpenChange: (open: boolean) => void,
) {
  const formState = useServerForm(open, server);
  const pairs = useServerPairs(formState.setForm);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [slugConfirmOpen, setSlugConfirmOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const save = useServerSave({
    server,
    onOpenChange,
    onFieldErrors: (fields) => formState.setErrors((prev) => ({ ...prev, ...fields })),
    onActionError: setActionError,
  });
  const validate = () => {
    const result = buildServerPayload(formState.form, server);
    formState.setErrors(result.errors);
    setActionError(null);
    return Object.keys(result.errors).length ? null : result;
  };
  const submit = (force = false) => {
    const result = validate();
    if (!result) return;
    if (result.slugChanged && !force) {
      setSlugConfirmOpen(true);
      return;
    }
    setSlugConfirmOpen(false);
    save.mutate(result.payload);
  };
  const requestClose = () => {
    if (formState.dirty) setDiscardOpen(true);
    else onOpenChange(false);
  };
  return {
    ...formState,
    ...pairs,
    actionError,
    slugConfirmOpen,
    setSlugConfirmOpen,
    discardOpen,
    setDiscardOpen,
    save,
    onSlugInput: () => formState.setSlugTouched(true),
    submit,
    requestClose,
    discard: () => {
      setDiscardOpen(false);
      onOpenChange(false);
    },
  };
}
