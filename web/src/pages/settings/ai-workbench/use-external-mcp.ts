/**
 * 外部 MCP 工具授权面板 hook（Phase 4 批 7，02-ui §3/§4）：角色（共享只读 roles 查询）→
 * 分页列表（首屏 useQuery + 加载更多追加，保持已加载页）→ overrides 草稿 → 全量替换保存
 * （保存前按 cursor 预取未加载页，每页 50、最多 50 页；预取失败/429 上限中止零变更）→
 * 成功本地翻转 granted、仅失效外部工具相关查询、焦点移到保存区状态节点。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import { useDirtyGuard } from '@/hooks/use-dirty-guard';
import {
  PREFETCH_PAGE_LIMIT,
  isDraftDirty,
  itemKey,
  loadFailureMessage,
  selectedCountOf,
  selectedOf,
  toggleDraft,
  type ExternalToolItem,
  type ExternalToolsData,
} from './external-mcp-model';
import type { SaveFailure } from './external-mcp-model';
import type { AiWorkbenchRoleItem } from '@/lib/contracts/generated';
import { useExternalLoadMore, useExternalSave } from './external-mcp-actions';

export function externalToolsQueryKey(agentId: number | undefined): readonly unknown[] {
  return ['ai-workbench', 'external-tools', { agentId, cursor: null }];
}

function useExternalRoles() {
  const rolesQuery = useQuery({
    queryKey: ['ai-workbench', 'roles'],
    queryFn: () => aiWorkbenchConfigApi.roles(),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const roles = rolesQuery.data?.data.roles ?? [];
  const enabledRoles = React.useMemo(
    () => roles.filter((role) => role.enabled === true),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rolesQuery.data],
  );
  const hasDisabledRoles = roles.some((role) => role.enabled !== true);
  const [selectedAgentId, setSelectedAgentId] = React.useState<number | undefined>(undefined);
  React.useEffect(() => {
    if (!rolesQuery.isSuccess) return;
    if (enabledRoles.length === 0) {
      if (selectedAgentId !== undefined) setSelectedAgentId(undefined);
      return;
    }
    if (
      selectedAgentId === undefined ||
      !enabledRoles.some((role) => role.id === selectedAgentId)
    ) {
      setSelectedAgentId(enabledRoles[0].id);
    }
  }, [rolesQuery.isSuccess, enabledRoles, selectedAgentId]);
  return {
    rolesQuery,
    roles: roles as AiWorkbenchRoleItem[],
    enabledRoles,
    hasDisabledRoles,
    selectedAgentId,
    setSelectedAgentId,
  };
}

function mergeFirstPage(
  previous: ExternalToolsData[],
  data: ExternalToolsData,
): ExternalToolsData[] {
  if (previous.length > 0 && JSON.stringify(previous[0]) === JSON.stringify(data)) return previous;
  if (previous.length === 0) return [data];
  return [data, ...previous.slice(1)];
}

function deriveExternalData(
  pages: ExternalToolsData[],
  queryData: ExternalToolsData | undefined,
  selectedAgentId: number | undefined,
  enabledRoles: AiWorkbenchRoleItem[],
) {
  const firstData = pages[0] ?? queryData ?? null;
  const servers = firstData?.servers ?? [];
  const items: ExternalToolItem[] = [];
  const seen = new Set<string>();
  for (const page of pages.length > 0 ? pages : firstData ? [firstData] : []) {
    for (const item of page.items) {
      const key = itemKey(item.serverId, item.toolName);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  }
  const agent =
    firstData?.agent ??
    (selectedAgentId === undefined
      ? null
      : (() => {
          const found = enabledRoles.find((role) => role.id === selectedAgentId);
          return found ? { id: found.id, name: found.name, enabled: found.enabled } : null;
        })());
  return {
    firstData,
    servers,
    items,
    nextCursor:
      pages.length > 0 ? pages[pages.length - 1].nextCursor : (firstData?.nextCursor ?? null),
    truncatedServers: firstData?.truncatedServers ?? false,
    agent,
    agentDisabled: agent !== null && agent.enabled !== true,
  };
}

function useExternalPages(
  selectedAgentId: number | undefined,
  enabledRoles: AiWorkbenchRoleItem[],
  enabled: boolean,
  agentRef: React.RefObject<number | undefined>,
) {
  const firstQuery = useQuery({
    queryKey: externalToolsQueryKey(selectedAgentId),
    queryFn: () =>
      aiWorkbenchConfigApi
        .externalToolsList({ agentId: selectedAgentId as number, limit: PREFETCH_PAGE_LIMIT })
        .then((response) => response.data),
    enabled: selectedAgentId !== undefined && enabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const [pages, setPages] = React.useState<ExternalToolsData[]>([]);
  React.useEffect(() => {
    const data = firstQuery.data;
    if (!data || selectedAgentId === undefined) return;
    agentRef.current = selectedAgentId;
    setPages((previous) => mergeFirstPage(previous, data));
  }, [firstQuery.data, selectedAgentId, agentRef]);
  const derived = deriveExternalData(pages, firstQuery.data, selectedAgentId, enabledRoles);
  return { firstQuery, pages, setPages, ...derived, skippedFirstPage: derived.firstData };
}

interface MessageState {
  saveStatus: 'idle' | 'success';
  setSaveStatus: React.Dispatch<React.SetStateAction<'idle' | 'success'>>;
  saveError: SaveFailure | null;
  setSaveError: React.Dispatch<React.SetStateAction<SaveFailure | null>>;
  loadMoreLoading: boolean;
  setLoadMoreLoading: React.Dispatch<React.SetStateAction<boolean>>;
  loadMoreError: unknown;
  setLoadMoreError: React.Dispatch<React.SetStateAction<unknown>>;
  clearMessages: () => void;
}

function useExternalMessages(): MessageState {
  const [saveStatus, setSaveStatus] = React.useState<'idle' | 'success'>('idle');
  const [saveError, setSaveError] = React.useState<SaveFailure | null>(null);
  const [loadMoreLoading, setLoadMoreLoading] = React.useState(false);
  const [loadMoreError, setLoadMoreError] = React.useState<unknown>(null);
  const clearMessages = React.useCallback(() => {
    setSaveStatus('idle');
    setSaveError(null);
    setLoadMoreError(null);
  }, []);
  return {
    saveStatus,
    setSaveStatus,
    saveError,
    setSaveError,
    loadMoreLoading,
    setLoadMoreLoading,
    loadMoreError,
    setLoadMoreError,
    clearMessages,
  };
}

function useExternalDraft(items: ExternalToolItem[], clearMessages: () => void) {
  const [overrides, setOverrides] = React.useState<Map<string, boolean>>(new Map());
  const selectedCount = selectedCountOf(items, overrides);
  const dirty = isDraftDirty(items, overrides);
  const guard = useDirtyGuard(dirty);
  const selectTool = React.useCallback(
    (item: ExternalToolItem, next: boolean) => {
      clearMessages();
      setOverrides((previous) => toggleDraft(items, previous, item, next));
    },
    [clearMessages, items],
  );
  return { overrides, setOverrides, selectedCount, dirty, guard, selectTool };
}

interface ResetInput {
  agentRef: React.RefObject<number | undefined>;
  setSelectedAgentId: React.Dispatch<React.SetStateAction<number | undefined>>;
  setPages: React.Dispatch<React.SetStateAction<ExternalToolsData[]>>;
  setOverrides: React.Dispatch<React.SetStateAction<Map<string, boolean>>>;
  messages: MessageState;
  rolesQuery: ReturnType<typeof useExternalRoles>['rolesQuery'];
  firstQuery: ReturnType<typeof useExternalPages>['firstQuery'];
  setPendingFocus: React.Dispatch<React.SetStateAction<'status' | 'role' | null>>;
}

function useExternalReset(input: ResetInput) {
  const {
    agentRef,
    setSelectedAgentId,
    setPages,
    setOverrides,
    messages,
    rolesQuery,
    firstQuery,
    setPendingFocus,
  } = input;
  const resetForAgent = React.useCallback(
    (agentId: number | undefined) => {
      agentRef.current = agentId;
      setSelectedAgentId(agentId);
      setPages([]);
      setOverrides(new Map());
      messages.setSaveStatus('idle');
      messages.setSaveError(null);
      messages.setLoadMoreError(null);
      messages.setLoadMoreLoading(false);
    },
    [agentRef, messages, setOverrides, setPages, setSelectedAgentId],
  );
  const refresh = React.useCallback(() => {
    const agentId = agentRef.current;
    setOverrides(new Map());
    messages.setSaveStatus('idle');
    messages.setSaveError(null);
    messages.setLoadMoreError(null);
    messages.setLoadMoreLoading(false);
    setPages([]);
    void rolesQuery.refetch();
    if (agentId !== undefined) void firstQuery.refetch();
    setPendingFocus('role');
  }, [agentRef, firstQuery, messages, rolesQuery, setOverrides, setPages, setPendingFocus]);
  return { resetForAgent, refresh };
}

interface SwitchInput {
  dirty: boolean;
  guard: ReturnType<typeof useDirtyGuard>;
  selectedAgentId: number | undefined;
  resetForAgent(agentId: number | undefined): void;
  setPendingFocus: React.Dispatch<React.SetStateAction<'status' | 'role' | null>>;
}

function useRoleSwitchGuard(input: SwitchInput) {
  const { dirty, guard, selectedAgentId, resetForAgent, setPendingFocus } = input;
  const [pendingAgentId, setPendingAgentId] = React.useState<number | null>(null);
  const requestSwitchRole = React.useCallback(
    (nextId: number) => {
      if (nextId === selectedAgentId) return;
      if (dirty) {
        setPendingAgentId(nextId);
        return;
      }
      resetForAgent(nextId);
    },
    [dirty, resetForAgent, selectedAgentId],
  );
  const stayGuard = React.useCallback(() => {
    if (guard.open) guard.stay();
    if (pendingAgentId !== null) setPendingAgentId(null);
    setPendingFocus('role');
  }, [guard, pendingAgentId, setPendingFocus]);
  const discardGuard = React.useCallback(() => {
    const target = pendingAgentId;
    if (target !== null) {
      setPendingAgentId(null);
      resetForAgent(target);
    }
    if (guard.open) guard.discard();
    setPendingFocus('role');
  }, [guard, pendingAgentId, resetForAgent, setPendingFocus]);
  return {
    pendingAgentId,
    guardOpen: guard.open || pendingAgentId !== null,
    requestSwitchRole,
    stayGuard,
    discardGuard,
  };
}

interface ControllersInput {
  rolesState: ReturnType<typeof useExternalRoles>;
  pagesState: ReturnType<typeof useExternalPages>;
  draftState: ReturnType<typeof useExternalDraft>;
  messages: MessageState;
  agentRef: React.RefObject<number | undefined>;
  setPendingFocus: React.Dispatch<React.SetStateAction<'status' | 'role' | null>>;
}

function useExternalControllers(input: ControllersInput) {
  const { rolesState, pagesState, draftState, messages, agentRef, setPendingFocus } = input;
  const saveState = useExternalSave({
    selectedAgentId: rolesState.selectedAgentId,
    items: pagesState.items,
    overrides: draftState.overrides,
    nextCursor: pagesState.nextCursor,
    selectedCount: draftState.selectedCount,
    dirty: draftState.dirty,
    agentRef,
    setPages: pagesState.setPages,
    setOverrides: draftState.setOverrides,
    messages,
    setPendingFocus,
  });
  const loadMoreState = useExternalLoadMore({
    selectedAgentId: rolesState.selectedAgentId,
    nextCursor: pagesState.nextCursor,
    saving: saveState.saving,
    agentRef,
    setPages: pagesState.setPages,
    messages,
  });
  const resetState = useExternalReset({
    agentRef,
    setSelectedAgentId: rolesState.setSelectedAgentId,
    setPages: pagesState.setPages,
    setOverrides: draftState.setOverrides,
    messages,
    rolesQuery: rolesState.rolesQuery,
    firstQuery: pagesState.firstQuery,
    setPendingFocus,
  });
  const guardState = useRoleSwitchGuard({
    dirty: draftState.dirty,
    guard: draftState.guard,
    selectedAgentId: rolesState.selectedAgentId,
    resetForAgent: resetState.resetForAgent,
    setPendingFocus,
  });
  return { saveState, loadMoreState, resetState, guardState };
}

export function useExternalMcp() {
  const agentRef = React.useRef<number | undefined>(undefined);
  const [pendingFocus, setPendingFocus] = React.useState<'status' | 'role' | null>(null);
  const statusRef = React.useRef<HTMLParagraphElement>(null);
  const selectRef = React.useRef<HTMLSelectElement>(null);
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  const rolesState = useExternalRoles();
  const listEnabled = rolesState.rolesQuery.isSuccess && rolesState.enabledRoles.length > 0;
  const pagesState = useExternalPages(
    rolesState.selectedAgentId,
    rolesState.enabledRoles,
    listEnabled,
    agentRef,
  );
  const messages = useExternalMessages();
  const draftState = useExternalDraft(pagesState.items, messages.clearMessages);
  const { saveState, loadMoreState, resetState, guardState } = useExternalControllers({
    rolesState,
    pagesState,
    draftState,
    messages,
    agentRef,
    setPendingFocus,
  });
  const finishFocus = React.useCallback(() => setPendingFocus(null), []);
  return {
    ...rolesState,
    ...pagesState,
    ...messages,
    ...draftState,
    ...saveState,
    ...loadMoreState,
    ...resetState,
    ...guardState,
    pendingFocus,
    statusRef,
    selectRef,
    titleRef,
    finishFocus,
    selectedOf: (item: ExternalToolItem) => selectedOf(item, draftState.overrides),
    loadFailureMessage,
  };
}

export { loadFailureMessage };
