import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/api-types';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { extractMcpFieldErrors } from '@/components/mcp/endpoint';
import type { KeyValueRow } from '@/components/common/key-value-editor';
import { slugifyAggregationName, type AggregationMember } from './aggregation-model';
import {
  buildMemberPayload,
  initMemberForm,
  memberFormSignature,
  type MemberFormState,
} from './member-model';
import { clearPair, markPairReplacing, withPairRows, type PairField } from './member-pairs';

const FIELD_ALIASES: Record<string, string> = {
  env: 'env',
  headers: 'headers',
  args: 'args',
  command: 'command',
  url: 'url',
  cwd: 'cwd',
  slug: 'slug',
  name: 'name',
  timeout: 'timeout',
  transport: 'transport',
};

function mapFieldErrors(error: unknown): Record<string, string> {
  const raw = extractMcpFieldErrors(error);
  const out: Record<string, string> = {};
  for (const [field, message] of Object.entries(raw)) {
    const top = field.split(/[.[]/)[0];
    const key = FIELD_ALIASES[top] || top;
    if (!out[key]) out[key] = message;
  }
  return out;
}

function useMemberForm(open: boolean, member: AggregationMember | null) {
  const [form, setForm] = React.useState<MemberFormState>(() => initMemberForm(member));
  const [initialSig, setInitialSig] = React.useState(() =>
    memberFormSignature(initMemberForm(member)),
  );
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [slugTouched, setSlugTouched] = React.useState(Boolean(member));
  React.useEffect(() => {
    if (!open) return;
    const next = initMemberForm(member);
    setForm(next);
    setInitialSig(memberFormSignature(next));
    setErrors({});
    setSlugTouched(Boolean(member));
    // 只按成员 id 重置，避免详情刷新替换成员对象时冲掉草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, member?.id]);
  const dirty = memberFormSignature(form) !== initialSig;
  const patch = (value: Partial<MemberFormState>) =>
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
      slug: slugTouched ? prev.slug : slugifyAggregationName(name),
    }));
  return { form, setForm, errors, setErrors, slugTouched, setSlugTouched, dirty, patch, nameInput };
}

function useMemberPairs(setForm: React.Dispatch<React.SetStateAction<MemberFormState>>) {
  const [clearTarget, setClearTarget] = React.useState<{ field: PairField; key: string } | null>(
    null,
  );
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

function useMemberSave({
  aggregationId,
  member,
  onOpenChange,
  onFieldErrors,
  onActionError,
}: {
  aggregationId: number;
  member: AggregationMember | null;
  onOpenChange: (open: boolean) => void;
  onFieldErrors: (errors: Record<string, string>) => void;
  onActionError: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: JsonObject) =>
      member
        ? api.updateMcpAggregationServer(aggregationId, member.id, payload)
        : api.addMcpAggregationServer(aggregationId, payload),
    onSuccess: (data) => {
      const saved = (data as { server?: { name?: string } }).server;
      toast.success(member ? '成员已更新' : '成员已添加', saved?.name);
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.mcpAggregation(aggregationId),
      });
      onActionError(null);
      onOpenChange(false);
    },
    onError: (error) => {
      const fields = mapFieldErrors(error);
      if (Object.keys(fields).length) {
        onFieldErrors(fields);
        onActionError('部分字段校验未通过，请检查标记项');
        return;
      }
      onActionError(errorMessage(error));
    },
  });
}

export function useMemberEditor(
  open: boolean,
  aggregationId: number,
  member: AggregationMember | null,
  onOpenChange: (open: boolean) => void,
) {
  const formState = useMemberForm(open, member);
  const pairs = useMemberPairs(formState.setForm);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [slugConfirmOpen, setSlugConfirmOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const save = useMemberSave({
    aggregationId,
    member,
    onOpenChange,
    onFieldErrors: (fields) => formState.setErrors((prev) => ({ ...prev, ...fields })),
    onActionError: setActionError,
  });
  const submit = (force = false) => {
    const result = buildMemberPayload(formState.form, member);
    formState.setErrors(result.errors);
    setActionError(null);
    if (Object.keys(result.errors).length) return;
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
