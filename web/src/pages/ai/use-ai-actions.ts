import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Resource } from '@/lib/api-types';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  createPayload,
  type AiAction,
  type AiNewResource,
  type ChatMessage,
  type CreateSource,
} from './ai-model';

export type AiPendingKind = 'save' | 'create';

export interface AiActionsState {
  pending: Record<string, AiPendingKind | undefined>;
  errors: Record<string, string | undefined>;
  saveUpdate: (messageId: string, action: AiAction) => Promise<void>;
  createAction: (messageId: string, action: AiAction) => Promise<void>;
  createNewResource: (messageId: string, resource: AiNewResource) => Promise<void>;
}

export function actionKey(messageId: string, id: string): string {
  return `${messageId}:${id}`;
}

interface UseAiActionsOptions {
  updateMessage: (id: string, updater: (message: ChatMessage) => ChatMessage) => void;
  onCreated?: (resource: Resource) => void;
}

type AiQueryClient = ReturnType<typeof useQueryClient>;

interface ActionRuntime {
  queryClient: AiQueryClient;
  updateMessage: UseAiActionsOptions['updateMessage'];
  onCreated?: UseAiActionsOptions['onCreated'];
  pending: AiActionsState['pending'];
  markPending: (key: string, kind: AiPendingKind | undefined) => void;
  markError: (key: string, message: string | undefined) => void;
}

async function refreshResources(runtime: ActionRuntime, resourceId?: number) {
  await runtime.queryClient.invalidateQueries({ queryKey: queryKeys.resources });
  if (resourceId)
    await runtime.queryClient.invalidateQueries({ queryKey: queryKeys.resource(resourceId) });
}

async function runSaveUpdate(runtime: ActionRuntime, messageId: string, action: AiAction) {
  const key = actionKey(messageId, action.id);
  if (runtime.pending[key]) return;
  runtime.markError(key, undefined);
  if (!action.resourceId || typeof action.content !== 'string') {
    runtime.markError(key, '提案缺少资源信息，无法保存');
    return;
  }
  runtime.markPending(key, 'save');
  try {
    await api.updateResource(action.resourceId, {
      content: action.content,
      revision: action.revision,
      origin: 'ai',
    });
    runtime.updateMessage(messageId, (message) => ({
      ...message,
      savedActionIds: [...(message.savedActionIds ?? []), action.id],
    }));
    toast.success('修改已保存');
    await refreshResources(runtime, action.resourceId);
  } catch (error) {
    const message =
      (error as { status?: number }).status === 409
        ? '该资源已在其他地方被修改，请刷新后重新生成提案'
        : errorMessage(error);
    runtime.markError(key, message);
  } finally {
    runtime.markPending(key, undefined);
  }
}

async function runCreate(
  runtime: ActionRuntime,
  messageId: string,
  itemId: string,
  source: CreateSource,
  isNewResource: boolean,
) {
  const key = actionKey(messageId, itemId);
  if (runtime.pending[key]) return;
  runtime.markError(key, undefined);
  if (!source.content) {
    runtime.markError(key, '提案内容为空，无法创建资源');
    return;
  }
  runtime.markPending(key, 'create');
  try {
    const response = await api.createResource(createPayload(source));
    runtime.updateMessage(messageId, (message) =>
      isNewResource
        ? { ...message, created: true }
        : { ...message, createdActionIds: [...(message.createdActionIds ?? []), itemId] },
    );
    toast.success('资源已创建');
    await refreshResources(runtime);
    runtime.onCreated?.(response.resource);
  } catch (error) {
    runtime.markError(key, errorMessage(error));
  } finally {
    runtime.markPending(key, undefined);
  }
}

/** 提案落库必须先由用户点击卡片按钮，AI 回复本身不会写资源。 */
export function useAiActions({ updateMessage, onCreated }: UseAiActionsOptions): AiActionsState {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Record<string, AiPendingKind | undefined>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  function markPending(key: string, kind: AiPendingKind | undefined) {
    setPending((current) => ({ ...current, [key]: kind }));
  }

  function markError(key: string, message: string | undefined) {
    setErrors((current) => ({ ...current, [key]: message }));
  }

  const runtime: ActionRuntime = {
    queryClient,
    updateMessage,
    onCreated,
    pending,
    markPending,
    markError,
  };
  return {
    pending,
    errors,
    saveUpdate: (messageId, action) => runSaveUpdate(runtime, messageId, action),
    createAction: (messageId, action) => runCreate(runtime, messageId, action.id, action, false),
    createNewResource: (messageId, resource) =>
      runCreate(runtime, messageId, 'new-resource', resource, true),
  };
}
