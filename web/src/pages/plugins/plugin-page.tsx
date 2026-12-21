import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { pluginTitle } from '@/lib/plugin-name';
import { useTheme } from '@/lib/theme';
import { PluginFrame } from './plugin-frame';
import {
  PluginPageDetailError,
  PluginPageDisabled,
  PluginPageError,
  PluginPageLoading,
  PluginPageMissing,
  PluginPageNoUi,
  PluginPageStopped,
  PluginPageTransition,
} from './plugin-page-states';

function isTransition(detail: { status: string; operation: string | null }): boolean {
  return Boolean(detail.operation) || ['starting', 'stopping', 'updating'].includes(detail.status);
}

function renderState(
  detail: NonNullable<ReturnType<typeof usePluginDetail>['detail']>,
  theme: 'dark' | 'light',
  onNotReady: () => void,
  onRetry: () => void,
) {
  if (!detail.enabled) return <PluginPageDisabled />;
  if (isTransition(detail))
    return <PluginPageTransition status={detail.status} operation={detail.operation} />;
  if (detail.status === 'error')
    return <PluginPageError error={detail.lastError} onRetry={onRetry} />;
  if (detail.status === 'stopped') return <PluginPageStopped />;
  if (!detail.uiEntry) return <PluginPageNoUi />;
  return (
    <PluginFrame
      pluginId={detail.id}
      pluginName={pluginTitle(detail)}
      uiEntry={detail.uiEntry}
      theme={theme}
      onNotReady={onNotReady}
    />
  );
}

function usePluginDetail(pluginId: string) {
  const query = useQuery({
    queryKey: ['extensions', 'plugin', pluginId],
    queryFn: ({ signal }) => api.extensionPlugin(pluginId, signal),
    refetchInterval: (current) =>
      current.state.data?.data && isTransition(current.state.data.data) ? 1500 : false,
    refetchIntervalInBackground: false,
    retry: false,
  });
  return { query, detail: query.data?.data };
}

function missingError(error: unknown): boolean {
  const status = (error as { status?: number })?.status;
  return status === 404;
}

export default function PluginPage() {
  const params = useParams();
  const pluginId = String(params.pluginId || '');
  const { resolved } = useTheme();
  const { query, detail } = usePluginDetail(pluginId);
  const [notReadyAt, setNotReadyAt] = useState(0);
  const onNotReady = useCallback(() => {
    void query.refetch();
    setNotReadyAt(Date.now());
  }, [query]);
  useEffect(() => {
    void notReadyAt;
  }, [notReadyAt]);
  let content: ReactNode;
  if (query.isPending) content = <PluginPageLoading />;
  else if (query.isError && missingError(query.error)) content = <PluginPageMissing />;
  else if (query.isError) {
    content = (
      <PluginPageDetailError
        message={errorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (detail)
    content = renderState(detail, resolved, onNotReady, () => void query.refetch());
  else content = <PluginPageMissing />;
  return (
    <div data-testid="page-plugin" className="flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">{detail ? pluginTitle(detail) : '插件页面'}</h1>
      {content}
    </div>
  );
}
