/**
 * 外部 MCP 保存/加载更多子 hook（Phase 4 批 7）：预取未加载页、全量替换保存、
 * 本地翻转 granted 与仅失效外部工具查询；加载更多追加与错误。保持保存成功不重置已加载页。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import {
  EXTERNAL_MCP_TEXT,
  PREFETCH_PAGE_LIMIT,
  MAX_SAVE_PREFETCH_PAGES,
  GRANTS_MAX,
  buildLoadedGrants,
  collectUnseenGranted,
  grantKey,
  itemKey,
  mergeGrants,
  prefetchFailureMessage,
  saveFailureOf,
  type ExternalGrant,
  type ExternalToolItem,
  type ExternalToolsData,
} from './external-mcp-model';
import type { SaveFailure } from './external-mcp-model';

export class PrefetchLimitError extends Error {}

export interface ExternalMessageState {
  saveStatus: 'idle' | 'success';
  setSaveStatus: React.Dispatch<React.SetStateAction<'idle' | 'success'>>;
  saveError: SaveFailure | null;
  setSaveError: React.Dispatch<React.SetStateAction<SaveFailure | null>>;
  loadMoreLoading: boolean;
  setLoadMoreLoading: React.Dispatch<React.SetStateAction<boolean>>;
  loadMoreError: unknown;
  setLoadMoreError: React.Dispatch<React.SetStateAction<unknown>>;
}

async function fetchUnseenGrants(
  agentId: number,
  startCursor: string | null,
  loadedItems: ExternalToolItem[],
): Promise<ExternalGrant[]> {
  const loadedKeys = new Set(loadedItems.map((item) => itemKey(item.serverId, item.toolName)));
  const unseen: ExternalGrant[] = [];
  let cursor = startCursor;
  let fetched = 0;
  while (cursor !== null) {
    if (fetched >= MAX_SAVE_PREFETCH_PAGES) throw new PrefetchLimitError();
    const response = await aiWorkbenchConfigApi.externalToolsList({
      agentId,
      limit: PREFETCH_PAGE_LIMIT,
      cursor,
    });
    fetched += 1;
    unseen.push(...collectUnseenGranted(loadedKeys, response.data.items));
    cursor = response.data.nextCursor;
  }
  return unseen;
}

function applySubmittedGrants(
  pages: ExternalToolsData[],
  submittedKeys: ReadonlySet<string>,
): ExternalToolsData[] {
  return pages.map((page) => ({
    ...page,
    items: page.items.map((item) => ({
      ...item,
      granted: submittedKeys.has(itemKey(item.serverId, item.toolName)),
    })),
  }));
}

interface SaveInput {
  selectedAgentId: number | undefined;
  items: ExternalToolItem[];
  overrides: Map<string, boolean>;
  nextCursor: string | null;
  selectedCount: number;
  dirty: boolean;
  agentRef: React.RefObject<number | undefined>;
  setPages: React.Dispatch<React.SetStateAction<ExternalToolsData[]>>;
  setOverrides: React.Dispatch<React.SetStateAction<Map<string, boolean>>>;
  messages: ExternalMessageState;
  setPendingFocus: React.Dispatch<React.SetStateAction<'status' | 'role' | null>>;
}

function saveFailureMessageOf(error: unknown, phase: 'prefetch' | 'put'): SaveFailure {
  if (phase === 'prefetch') {
    const message =
      error instanceof PrefetchLimitError
        ? EXTERNAL_MCP_TEXT.saveFailed
        : prefetchFailureMessage(error);
    return { message, canRefresh: false };
  }
  return saveFailureOf(error);
}

type SaveOutcome =
  | { ok: true; merged: ExternalGrant[] }
  | { ok: false; kind: 'limit' }
  | { ok: false; kind: 'error'; error: unknown; phase: 'prefetch' | 'put' };

async function requestExternalSave(
  agentId: number,
  nextCursor: string | null,
  loadedItems: ExternalToolItem[],
  draft: Map<string, boolean>,
): Promise<SaveOutcome> {
  let phase: 'prefetch' | 'put' = 'prefetch';
  try {
    const unseen = await fetchUnseenGrants(agentId, nextCursor, loadedItems);
    const merged = mergeGrants(buildLoadedGrants(loadedItems, draft), unseen);
    if (merged.length > GRANTS_MAX) return { ok: false, kind: 'limit' };
    phase = 'put';
    await aiWorkbenchConfigApi.externalToolsGrantsUpdate({ agentId, grants: merged });
    return { ok: true, merged };
  } catch (error) {
    return { ok: false, kind: 'error', error, phase };
  }
}

function useExternalSave(input: SaveInput) {
  const {
    selectedAgentId,
    items,
    overrides,
    nextCursor,
    selectedCount,
    dirty,
    agentRef,
    setPages,
    setOverrides,
    messages,
    setPendingFocus,
  } = input;
  const queryClient = useQueryClient();
  const [saving, setSaving] = React.useState(false);
  const save = React.useCallback(async () => {
    if (selectedAgentId === undefined || saving || !dirty || selectedCount > GRANTS_MAX) return;
    const agentId = selectedAgentId;
    setSaving(true);
    messages.setSaveError(null);
    messages.setSaveStatus('idle');
    const result = await requestExternalSave(agentId, nextCursor, items, overrides);
    if (!result.ok) {
      messages.setSaveError(
        result.kind === 'limit'
          ? { message: EXTERNAL_MCP_TEXT.grantsLimit, canRefresh: false }
          : saveFailureMessageOf(result.error, result.phase),
      );
    } else if (agentRef.current === agentId) {
      const submittedKeys = new Set(result.merged.map(grantKey));
      setOverrides(new Map());
      messages.setLoadMoreError(null);
      setPages((previous) => applySubmittedGrants(previous, submittedKeys));
      void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'external-tools'] });
      messages.setSaveStatus('success');
      setPendingFocus('status');
    }
    setSaving(false);
  }, [
    agentRef,
    dirty,
    items,
    messages,
    nextCursor,
    overrides,
    queryClient,
    selectedAgentId,
    selectedCount,
    setOverrides,
    setPages,
    setPendingFocus,
    saving,
  ]);
  return { saving, save };
}

interface LoadMoreInput {
  selectedAgentId: number | undefined;
  nextCursor: string | null;
  saving: boolean;
  agentRef: React.RefObject<number | undefined>;
  setPages: React.Dispatch<React.SetStateAction<ExternalToolsData[]>>;
  messages: ExternalMessageState;
}

function useExternalLoadMore(input: LoadMoreInput) {
  const { selectedAgentId, nextCursor, saving, agentRef, setPages, messages } = input;
  const loadMore = React.useCallback(async () => {
    if (
      selectedAgentId === undefined ||
      nextCursor === null ||
      messages.loadMoreLoading ||
      saving
    ) {
      return;
    }
    const agentId = selectedAgentId;
    const cursor = nextCursor;
    messages.setLoadMoreError(null);
    messages.setLoadMoreLoading(true);
    try {
      const response = await aiWorkbenchConfigApi.externalToolsList({
        agentId,
        limit: PREFETCH_PAGE_LIMIT,
        cursor,
      });
      if (agentRef.current !== agentId) return;
      setPages((previous) => [...previous, response.data]);
    } catch (error) {
      if (agentRef.current === agentId) messages.setLoadMoreError(error);
    } finally {
      messages.setLoadMoreLoading(false);
    }
  }, [agentRef, messages, nextCursor, saving, selectedAgentId, setPages]);
  return { loadMore };
}

export { useExternalSave, useExternalLoadMore };
