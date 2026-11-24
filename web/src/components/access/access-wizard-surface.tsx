import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { AccessGuidePanel } from './access-wizard-parts';
import {
  WIZARD_TABS,
  type ClientGuideData,
  type GuideCopyKind,
  type WizardTabId,
} from './access-wizard-model';

function renderWizardHeader({
  targetName,
  publicPath,
  guide,
}: {
  targetName: string;
  publicPath?: string;
  guide: ClientGuideData | null;
}) {
  return (
    <DialogHeader>
      <DialogTitle>客户端接入</DialogTitle>
      <DialogDescription>
        {targetName || guide?.name || ''}
        {publicPath ? ` · ${publicPath}` : ''}
      </DialogDescription>
    </DialogHeader>
  );
}

function renderWizardDialogBody({
  activeTab,
  onTabChange,
  guide,
  loading,
  error,
  copyingKind,
  onRetry,
  onSwitchPrimary,
  onRequestCopy,
}: {
  activeTab: WizardTabId;
  onTabChange: (tab: WizardTabId) => void;
  guide: ClientGuideData | null;
  loading: boolean;
  error: unknown;
  copyingKind: GuideCopyKind | null;
  onRetry: () => void;
  onSwitchPrimary: () => void;
  onRequestCopy: (kind: GuideCopyKind) => void;
}) {
  return (
    <DialogBody>
      <Tabs value={activeTab} onValueChange={(value) => onTabChange(value as WizardTabId)}>
        <TabsList aria-label="客户端类型">
          {WIZARD_TABS.map((tab) => (
            <TabsTrigger key={tab.id} value={tab.id}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className="mt-3">
        <WizardBody
          guide={guide}
          activeTab={activeTab}
          loading={loading}
          error={error}
          copyingKind={copyingKind}
          onRetry={onRetry}
          onSwitchPrimary={onSwitchPrimary}
          onRequestCopy={onRequestCopy}
        />
      </div>
    </DialogBody>
  );
}

export function WizardSurface({
  open,
  onOpenChange,
  targetName,
  publicPath,
  guide,
  activeTab,
  onTabChange,
  loading,
  error,
  copyingKind,
  onRetry,
  onSwitchPrimary,
  onRequestCopy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetName: string;
  publicPath?: string;
  guide: ClientGuideData | null;
  activeTab: WizardTabId;
  onTabChange: (tab: WizardTabId) => void;
  loading: boolean;
  error: unknown;
  copyingKind: GuideCopyKind | null;
  onRetry: () => void;
  onSwitchPrimary: () => void;
  onRequestCopy: (kind: GuideCopyKind) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        className="max-w-[820px]"
        data-testid="dialog-access-wizard"
        aria-describedby={undefined}
      >
        {renderWizardHeader({ targetName, publicPath, guide })}
        {renderWizardDialogBody({
          activeTab,
          onTabChange,
          guide,
          loading,
          error,
          copyingKind,
          onRetry,
          onSwitchPrimary,
          onRequestCopy,
        })}
      </DialogContent>
    </Dialog>
  );
}

function WizardBody({
  guide,
  activeTab,
  loading,
  error,
  copyingKind,
  onRetry,
  onSwitchPrimary,
  onRequestCopy,
}: {
  guide: ClientGuideData | null;
  activeTab: WizardTabId;
  loading: boolean;
  error: unknown;
  copyingKind: GuideCopyKind | null;
  onRetry: () => void;
  onSwitchPrimary: () => void;
  onRequestCopy: (kind: GuideCopyKind) => void;
}) {
  if (loading) {
    return (
      <div data-testid="state-loading">
        <LoadingState variant="form" rows={4} />
      </div>
    );
  }
  if (error) {
    return (
      <div data-testid="state-error">
        <ErrorState compact error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!guide) return null;
  return (
    <AccessGuidePanel
      guide={guide}
      activeTab={activeTab}
      copyingKind={copyingKind}
      onSwitchPrimary={onSwitchPrimary}
      onRequestCopy={onRequestCopy}
    />
  );
}
