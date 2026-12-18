import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PluginDetailView } from './plugin-detail';
import { PluginInstallDialog } from './plugin-install-dialog';
import { PluginList, type PluginListFocus } from './plugin-list';
import { queryKeys } from '@/lib/query-keys';
import {
  useInstallDialogFlow,
  usePluginNotFoundRefresh,
  usePluginRoute,
  type DetailFocus,
} from './use-plugins-section';

export function PluginsSection() {
  const route = usePluginRoute();
  const queryClient = useQueryClient();
  const [detailFocus, setDetailFocus] = useState<DetailFocus>(null);
  const [listFocus, setListFocus] = useState<PluginListFocus>(null);
  const uninstalledRef = useRef<string | null>(null);
  const flow = useInstallDialogFlow(route.pushDetail, setDetailFocus);
  const refreshAfterNotFound = usePluginNotFoundRefresh(route.selectedId);

  const backToList = (focus: PluginListFocus) => {
    setListFocus(focus);
    route.removePlugin(true);
  };

  useEffect(() => {
    if (route.selectedId !== null) return;
    const id = uninstalledRef.current;
    if (!id) return;
    uninstalledRef.current = null;
    queryClient.removeQueries({ queryKey: queryKeys.plugin(id) });
  }, [route.selectedId, queryClient]);

  return (
    <>
      {route.selectedId ? (
        <PluginDetailView
          key={route.selectedId}
          id={route.selectedId}
          focusRequest={detailFocus?.id === route.selectedId ? detailFocus.kind : null}
          onFocusHandled={() => setDetailFocus(null)}
          onBack={() => backToList({ kind: 'link', id: route.selectedId as string })}
          onUpdate={(detail) => flow.setInstallDialog({ mode: 'update', plugin: detail })}
          onUninstalled={() => {
            uninstalledRef.current = route.selectedId;
            backToList({ kind: 'title' });
          }}
        />
      ) : (
        <PluginList
          onInstall={() => flow.setInstallDialog({ mode: 'install' })}
          onInstallOfficial={() => flow.setInstallDialog({ mode: 'official' })}
          onDetailClick={(id) => setDetailFocus({ kind: 'title', id })}
          pendingFocus={listFocus}
          onFocusHandled={() => setListFocus(null)}
        />
      )}
      <PluginInstallDialog
        open={flow.installDialog !== null}
        mode={flow.dialogMode}
        plugin={flow.dialogPlugin}
        onOpenChange={flow.closeInstall}
        onInstalled={flow.installed}
        onUpdated={flow.updated}
        onNotFound={refreshAfterNotFound}
      />
    </>
  );
}
