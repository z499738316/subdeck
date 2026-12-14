import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/types';
import type { McpAggregation } from '@/components/mcp/types';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { mcpFieldErrors } from '@/components/mcp/endpoint';
import {
  aggregationFormSignature,
  buildAggregationPayload,
  initAggregationForm,
  slugifyAggregationName,
  type AggregationFormState,
} from './aggregation-model';

const FIELD_ALIASES: Record<string, string> = {
  name: 'name',
  slug: 'slug',
  description: 'description',
  enabled: 'enabled',
  expiresAt: 'expiry',
  expiry: 'expiry',
};

function mapFieldErrors(error: unknown): Record<string, string> {
  const raw = mcpFieldErrors(error);
  const out: Record<string, string> = {};
  for (const [field, message] of Object.entries(raw)) {
    const top = field.split(/[.[]/)[0];
    const key = FIELD_ALIASES[top] || top;
    if (!out[key]) out[key] = message;
  }
  return out;
}

function useAggregationForm(open: boolean, aggregation: McpAggregation | null) {
  const [form, setForm] = React.useState<AggregationFormState>(() =>
    initAggregationForm(aggregation),
  );
  const [initialSig, setInitialSig] = React.useState(() =>
    aggregationFormSignature(initAggregationForm(aggregation)),
  );
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [slugTouched, setSlugTouched] = React.useState(Boolean(aggregation));
  React.useEffect(() => {
    if (!open) return;
    const next = initAggregationForm(aggregation);
    setForm(next);
    setInitialSig(aggregationFormSignature(next));
    setErrors({});
    setSlugTouched(Boolean(aggregation));
    // 只按聚合 id 重置，避免列表刷新替换对象时冲掉正在编辑的草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, aggregation?.id]);
  const dirty = aggregationFormSignature(form) !== initialSig;
  const patch = (value: Partial<AggregationFormState>) =>
    setForm((prev) => ({ ...prev, ...value }));
  const nameInput = (name: string) =>
    setForm((prev) => ({
      ...prev,
      name,
      slug: slugTouched ? prev.slug : slugifyAggregationName(name),
    }));
  return { form, setForm, errors, setErrors, slugTouched, setSlugTouched, dirty, patch, nameInput };
}

function useAggregationSave({
  aggregation,
  onOpenChange,
  onFieldErrors,
  onActionError,
  onSaved,
}: {
  aggregation: McpAggregation | null;
  onOpenChange: (open: boolean) => void;
  onFieldErrors: (errors: Record<string, string>) => void;
  onActionError: (message: string | null) => void;
  onSaved?: (aggregation: McpAggregation | null, created: boolean) => void;
}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: JsonObject) =>
      aggregation
        ? api.updateMcpAggregation(aggregation.id, payload)
        : api.createMcpAggregation(payload),
    onSuccess: (data) => {
      toast.success(aggregation ? '聚合已更新' : '聚合已创建', data.data.aggregation?.name);
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
      if (data.data.aggregation?.id) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.mcpAggregation(data.data.aggregation.id),
        });
      }
      onActionError(null);
      onOpenChange(false);
      onSaved?.(data.data.aggregation ?? null, !aggregation);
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

export function useAggregationEditor(
  open: boolean,
  aggregation: McpAggregation | null,
  onOpenChange: (open: boolean) => void,
  onSaved?: (aggregation: McpAggregation | null, created: boolean) => void,
) {
  const formState = useAggregationForm(open, aggregation);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [slugConfirmOpen, setSlugConfirmOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const save = useAggregationSave({
    aggregation,
    onOpenChange,
    onFieldErrors: (fields) => formState.setErrors((prev) => ({ ...prev, ...fields })),
    onActionError: setActionError,
    onSaved,
  });
  const submit = (force = false) => {
    const result = buildAggregationPayload(formState.form, aggregation);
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
