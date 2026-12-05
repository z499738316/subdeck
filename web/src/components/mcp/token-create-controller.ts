import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import type { McpProfile } from './types';
import { errorMessage } from '@/lib/errors';
import {
  createEndpointToken,
  isBuiltinEndpoint,
  listEndpointTools,
  mcpFieldErrors,
} from './endpoint';
import {
  dedupeToolNames,
  defaultTokenValues,
  tokenCreatePayload,
  validateTokenValues,
  type TokenCreateValues,
} from './token-model';
import { toolDisplayName, type ToolEntry } from './tools-model';
import type { McpEndpointRef } from './types';

function useTokenEndpointTools(endpoint: McpEndpointRef, builtin: boolean, open: boolean) {
  const toolsQuery = useQuery({
    queryKey: queryKeys.mcpResourceTools(endpoint.type, endpoint.id),
    queryFn: () => listEndpointTools(endpoint),
    enabled: open && !builtin,
  });
  const tools = React.useMemo(
    () => (toolsQuery.data as { tools?: ToolEntry[] } | undefined)?.tools ?? [],
    [toolsQuery.data],
  );
  const enabledTools = React.useMemo(
    () => tools.filter((tool) => tool.enabled && tool.mcpExposed !== false),
    [tools],
  );
  const enabledToolNames = React.useMemo(
    () => enabledTools.map((tool) => toolDisplayName(tool)),
    [enabledTools],
  );
  return { toolsQuery, tools, enabledTools, enabledToolNames };
}

type ToolsQuery = ReturnType<typeof useTokenEndpointTools>['toolsQuery'];

function useTokenScopeState(
  values: TokenCreateValues,
  builtin: boolean,
  toolsQuery: ToolsQuery,
  enabledToolNames: string[],
) {
  const selectedTools = dedupeToolNames(values.selectedTools ?? []);
  const staleCount =
    toolsQuery.isSuccess && !builtin
      ? selectedTools.filter((name) => !enabledToolNames.includes(name)).length
      : 0;
  const scopeError =
    !builtin && values.scopeMode === 'custom'
      ? selectedTools.length === 0
        ? '请至少选择 1 个工具'
        : staleCount > 0
          ? `所选工具中有 ${staleCount} 个已不再启用，请重新选择`
          : ''
      : '';
  return { selectedTools, staleCount, scopeError };
}

function useTokenCreateReset(
  open: boolean,
  initialProfile: string,
  setters: {
    setValues: (values: TokenCreateValues) => void;
    setErrors: (errors: Record<string, string>) => void;
    setFormError: (message: string | null) => void;
  },
) {
  const { setValues, setErrors, setFormError } = setters;
  React.useEffect(() => {
    if (!open) return;
    setValues(defaultTokenValues(initialProfile));
    setErrors({});
    setFormError(null);
  }, [open, initialProfile, setValues, setErrors, setFormError]);
}

function useScopeView(
  values: TokenCreateValues,
  builtin: boolean,
  toolsQuery: ToolsQuery,
  errors: Record<string, string>,
  scopeError: string,
) {
  const shownErrors =
    scopeError && !errors.toolScope ? { ...errors, toolScope: scopeError } : errors;
  const scopeBlocksSubmit =
    !builtin &&
    values.scopeMode === 'custom' &&
    (toolsQuery.isPending || toolsQuery.isError || scopeError !== '');
  return { shownErrors, scopeBlocksSubmit };
}

interface CreateMutationInput {
  endpoint: McpEndpointRef;
  values: TokenCreateValues;
  onCreated: (token: string, tokenName: string) => void;
  onOpenChange: (open: boolean) => void;
  setErrors: (errors: Record<string, string>) => void;
  setFormError: (message: string | null) => void;
}

function useTokenCreateMutation(input: CreateMutationInput) {
  const { endpoint, values, onCreated, onOpenChange, setErrors, setFormError } = input;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: ReturnType<typeof tokenCreatePayload>) =>
      createEndpointToken(endpoint, payload),
    onSuccess: (result) => {
      const plaintext = result.data.plaintext;
      if (!plaintext) {
        setFormError('Token 已创建但未返回明文，请重试或检查服务端日志');
        return;
      }
      onCreated(plaintext, result.data.item?.name ?? values.name.trim());
      void queryClient.invalidateQueries({
        queryKey: queryKeys.mcpResourceTokens(endpoint.type, endpoint.id),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
      onOpenChange(false);
    },
    onError: (error) => {
      setErrors(mcpFieldErrors(error));
      setFormError(errorMessage(error));
    },
  });
}

function submitTokenValues(
  event: React.FormEvent,
  options: {
    values: TokenCreateValues;
    builtin: boolean;
    toolsQuery: ToolsQuery;
    enabledToolNames: string[];
    setErrors: (errors: Record<string, string>) => void;
    setFormError: (message: string | null) => void;
    mutation: ReturnType<typeof useTokenCreateMutation>;
  },
) {
  const { values, builtin, toolsQuery, enabledToolNames, setErrors, setFormError, mutation } =
    options;
  event.preventDefault();
  if (!builtin && values.scopeMode === 'custom' && toolsQuery.isError) {
    setFormError('工具列表读取失败，无法校验所选范围；请重试。');
    return;
  }
  const nextErrors = validateTokenValues(values, {
    builtin,
    enabledToolNames: toolsQuery.isSuccess ? enabledToolNames : undefined,
  });
  setErrors(nextErrors);
  setFormError(null);
  if (Object.keys(nextErrors).length) return;
  mutation.mutate(tokenCreatePayload(values, { builtin }));
}

interface TokenCreateControllerProps {
  open: boolean;
  endpoint: McpEndpointRef;
  profiles: McpProfile[];
  onCreated: (token: string, tokenName: string) => void;
  onOpenChange: (open: boolean) => void;
}

export function useTokenCreateController({
  open,
  endpoint,
  profiles,
  onCreated,
  onOpenChange,
}: TokenCreateControllerProps) {
  const initialProfile = profiles[0]?.key ?? 'readonly';
  const initialValues = () => defaultTokenValues(initialProfile);
  const [values, setValues] = React.useState<TokenCreateValues>(initialValues);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const builtin = isBuiltinEndpoint(endpoint);
  const { toolsQuery, tools, enabledTools, enabledToolNames } = useTokenEndpointTools(
    endpoint,
    builtin,
    open,
  );
  const { scopeError } = useTokenScopeState(values, builtin, toolsQuery, enabledToolNames);
  const { shownErrors, scopeBlocksSubmit } = useScopeView(
    values,
    builtin,
    toolsQuery,
    errors,
    scopeError,
  );
  useTokenCreateReset(open, initialProfile, { setValues, setErrors, setFormError });
  const mutation = useTokenCreateMutation({
    endpoint,
    values,
    onCreated,
    onOpenChange,
    setErrors,
    setFormError,
  });
  const patch = (next: Partial<TokenCreateValues>) => setValues((prev) => ({ ...prev, ...next }));
  const submitOptions = {
    values,
    builtin,
    toolsQuery,
    enabledToolNames,
    setErrors,
    setFormError,
  };
  const handleSubmit = (event: React.FormEvent) =>
    submitTokenValues(event, { ...submitOptions, mutation });
  return {
    values,
    errors: shownErrors,
    formError,
    builtin,
    tools,
    enabledTools,
    toolsQuery,
    mutation,
    patch,
    handleSubmit,
    scopeBlocksSubmit,
  };
}
