import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { WizardCopyConfirm } from './access-wizard-parts';
import { useGuideCopy } from './access-wizard-copy';
import { WizardSurface } from './access-wizard-surface';
import {
  guideRequestType,
  normalizeClientGuide,
  wizardTab,
  type ClientGuideData,
  type WizardTabId,
} from './access-wizard-model';
import type { AccessWizardProps } from './types';

function switchToGuideTab(guide: ClientGuideData | null, setActiveTab: (tab: WizardTabId) => void) {
  if (!guide) return;
  const tab = wizardTab(guide.clientType);
  if (tab) setActiveTab(tab.id);
}

export function AccessWizard({
  open,
  onOpenChange,
  targetType,
  targetId,
  targetName,
  publicPath,
}: AccessWizardProps) {
  const apiType = guideRequestType(targetType);
  const idText = String(targetId);
  const query = useQuery({
    queryKey: queryKeys.clientGuide(apiType, idText),
    queryFn: () => api.clientGuide(apiType, idText),
    enabled: open && Boolean(targetId),
  });
  const guide = React.useMemo(
    () => (query.data ? normalizeClientGuide(query.data) : null),
    [query.data],
  );
  const [activeTab, setActiveTab] = React.useState<WizardTabId>('mihomo');
  const { confirmKind, setConfirmKind, copyingKind, runCopy } = useGuideCopy(apiType, idText);

  React.useEffect(() => {
    if (!open || !guide) return;
    const tab = wizardTab(guide.clientType);
    if (tab) setActiveTab(tab.id);
  }, [open, guide]);

  const switchPrimary = () => switchToGuideTab(guide, setActiveTab);

  return (
    <>
      <WizardSurface
        open={open}
        onOpenChange={onOpenChange}
        targetName={targetName}
        publicPath={publicPath}
        guide={guide}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        loading={query.isPending}
        error={query.isError ? query.error : null}
        copyingKind={copyingKind}
        onRetry={() => void query.refetch()}
        onSwitchPrimary={switchPrimary}
        onRequestCopy={setConfirmKind}
      />
      <WizardCopyConfirm
        kind={confirmKind}
        onCancel={() => setConfirmKind(null)}
        onConfirm={(kind) => {
          setConfirmKind(null);
          void runCopy(kind);
        }}
      />
    </>
  );
}
