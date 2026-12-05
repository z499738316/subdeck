import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { LampStatus } from '@/components/common/status-lamp';
import { useSettings } from '@/hooks/use-data';
import type { ResourceSummary, SettingsResponse, SettingsView } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';
import { suggestionsFor, type AiTask } from './ai-model';
import { useAiActions } from './use-ai-actions';
import { useAiChat } from './use-ai-chat';
import { useAiComposer } from './use-ai-composer';

export function useAiAssistant() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const settingsQuery = useSettings();
  const settings = settingsQuery.data?.data.settings ?? null;
  const configured = Boolean(settings?.aiApiKeySet);
  const [task, setTask] = useState<AiTask>('chat');
  const [desiredKind, setDesiredKind] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);

  const chat = useAiChat(configured);
  const actions = useAiActions({
    updateMessage: chat.updateMessage,
    onCreated: (resource: ResourceSummary) => navigate(`/r/${resource.id}`),
  });
  const composer = useAiComposer({ task, desiredKind, chat, setTask });
  const suggestions = suggestionsFor(task, configured, chat.busy, chat.messages.length > 0);
  const status = resolveStatus(
    settingsQuery.isPending,
    settingsQuery.isError,
    configured,
    settings,
  );

  function handleSaved(saved: SettingsView) {
    queryClient.setQueryData<SettingsResponse>(queryKeys.settings, (current) =>
      current ? { ...current, data: { ...current.data, settings: saved } } : current,
    );
  }

  return {
    settingsQuery,
    settings,
    configured,
    status,
    task,
    desiredKind,
    settingsOpen,
    clearOpen,
    chat,
    actions,
    composer,
    suggestions,
    setTask,
    setDesiredKind,
    setSettingsOpen,
    setClearOpen,
    handleSaved,
  };
}

function resolveStatus(
  pending: boolean,
  failed: boolean,
  configured: boolean,
  settings: SettingsView | null,
): { status: LampStatus; label: string; detail?: string } {
  if (pending) return { status: 'busy', label: '读取配置中' };
  if (failed) return { status: 'error', label: '配置读取失败' };
  if (configured) return { status: 'ok', label: '已配置', detail: settings?.aiModel || undefined };
  return { status: 'idle', label: '未配置' };
}

export type AiAssistantController = ReturnType<typeof useAiAssistant>;
