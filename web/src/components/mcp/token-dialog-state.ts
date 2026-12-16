import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import type { McpEndpointRef, McpToken } from './types';
import { listEndpointTokens } from './endpoint';
import { useTokenActions } from './use-token-actions';

export interface OneTimeToken {
  name: string;
  value: string;
}

export interface TokenDialogFields {
  createOpen: boolean;
  setCreateOpen: (open: boolean) => void;
  oneTime: OneTimeToken | null;
  setOneTime: (value: OneTimeToken | null) => void;
  previewToken: McpToken | null;
  setPreviewToken: (value: McpToken | null) => void;
  rotateTarget: McpToken | null;
  setRotateTarget: (value: McpToken | null) => void;
  revokeTarget: McpToken | null;
  setRevokeTarget: (value: McpToken | null) => void;
  actionError: string | null;
  setActionError: (value: string | null) => void;
  page: number;
  setPage: (page: number) => void;
  query: string;
  setQuery: (query: string) => void;
}

function useTokenDialogFields(): TokenDialogFields {
  const [createOpen, setCreateOpen] = React.useState(false);
  const [oneTime, setOneTime] = React.useState<OneTimeToken | null>(null);
  const [previewToken, setPreviewToken] = React.useState<McpToken | null>(null);
  const [rotateTarget, setRotateTarget] = React.useState<McpToken | null>(null);
  const [revokeTarget, setRevokeTarget] = React.useState<McpToken | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [page, setPage] = React.useState(1);
  const [query, setQuery] = React.useState('');
  return {
    createOpen,
    setCreateOpen,
    oneTime,
    setOneTime,
    previewToken,
    setPreviewToken,
    rotateTarget,
    setRotateTarget,
    revokeTarget,
    setRevokeTarget,
    actionError,
    setActionError,
    page,
    setPage,
    query,
    setQuery,
  };
}

function useResetTokenDialog(
  open: boolean,
  endpoint: McpEndpointRef,
  setPage: (page: number) => void,
  setQuery: (query: string) => void,
): void {
  React.useEffect(() => {
    setPage(1);
    setQuery('');
  }, [open, endpoint.type, endpoint.id]);
}

function useTokensQuery(open: boolean, endpoint: McpEndpointRef, page: number, query: string) {
  const trimmedQuery = query.trim();
  const params = React.useMemo(
    () => ({
      page,
      pageSize: 50,
      ...(trimmedQuery ? { q: trimmedQuery } : {}),
    }),
    [page, trimmedQuery],
  );
  const tokensQuery = useQuery({
    queryKey: queryKeys.mcpResourceTokensList(endpoint.type, endpoint.id, params),
    queryFn: () => listEndpointTokens(endpoint, params),
    enabled: open,
  });
  const pagination = tokensQuery.data?.pagination;
  const outOfRange = Boolean(pagination && pagination.total > 0 && page > pagination.totalPages);
  return { tokensQuery, pagination, outOfRange };
}

function useSyncTokenPage(
  open: boolean,
  isSuccess: boolean,
  pagination: { total: number; totalPages: number } | undefined,
  page: number,
  setPage: (page: number) => void,
): void {
  React.useEffect(() => {
    if (!open || !isSuccess || !pagination) return;
    if (pagination.total === 0) {
      if (page !== 1) setPage(1);
      return;
    }
    if (page > pagination.totalPages) setPage(pagination.totalPages);
  }, [open, isSuccess, pagination, page, setPage]);
}

function useTokenDialogQueryState(
  open: boolean,
  endpoint: McpEndpointRef,
  page: number,
  setPage: (page: number) => void,
  query: string,
  setQuery: (query: string) => void,
) {
  const { tokensQuery, pagination, outOfRange } = useTokensQuery(open, endpoint, page, query);
  useSyncTokenPage(open, tokensQuery.isSuccess, pagination, page, setPage);
  const onQueryChange = (value: string) => {
    setQuery(value);
    setPage(1);
  };
  const onClearSearch = () => {
    setQuery('');
    setPage(1);
  };
  return { tokensQuery, outOfRange, onQueryChange, onClearSearch };
}

function useTokenDialogMutations(
  endpoint: McpEndpointRef,
  fields: Pick<TokenDialogFields, 'setRotateTarget' | 'setActionError' | 'setOneTime'>,
) {
  return useTokenActions({
    endpoint,
    onNewToken: (name, value) => {
      fields.setRotateTarget(null);
      fields.setActionError(null);
      fields.setOneTime({ name, value });
    },
    onError: fields.setActionError,
  });
}

export function useTokenDialogState(
  open: boolean,
  onOpenChange: (open: boolean) => void,
  endpoint: McpEndpointRef,
) {
  const fields = useTokenDialogFields();
  useResetTokenDialog(open, endpoint, fields.setPage, fields.setQuery);
  const queryState = useTokenDialogQueryState(
    open,
    endpoint,
    fields.page,
    fields.setPage,
    fields.query,
    fields.setQuery,
  );
  const mutations = useTokenDialogMutations(endpoint, fields);
  const close = () => {
    fields.setOneTime(null);
    fields.setPage(1);
    fields.setQuery('');
    onOpenChange(false);
  };
  const builtin = endpoint.type === 'server' && Number(endpoint.id) === 0;
  return {
    open,
    onOpenChange,
    endpoint,
    close,
    builtin,
    onPageChange: fields.setPage,
    ...fields,
    ...queryState,
    ...mutations,
  };
}

export type TokenDialogState = ReturnType<typeof useTokenDialogState>;
