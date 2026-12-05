import type { ResourceSummary } from '@/lib/contracts/generated';
import { AvailabilityDialog } from './availability-dialog';
import { NewResourceDialog } from './new-resource-dialog';
import { NewAiClusterDialog } from '@/pages/resources/ai-models/new-ai-cluster-dialog';
import type { CreateKind } from './new-resource-kind-picker';
import type { AvailabilityRange } from './constants';
import { ResourceActionDialogs } from './resource-action-dialogs';
import type { PendingResourceAction } from './use-resource-actions';

export function ResourcesPageDialogs({
  newOpen,
  onNewOpenChange,
  newKind,
  initialRuleType,
  aiOpen,
  onAiOpenChange,
  availability,
  onAvailabilityChange,
  range,
  onRangeChange,
  pending,
  actionBusy,
  actionError,
  onActionOpenChange,
  onActionConfirm,
}: {
  newOpen: boolean;
  onNewOpenChange: (open: boolean) => void;
  newKind: CreateKind;
  initialRuleType?: 'proxy' | 'replace' | 'toc';
  aiOpen: boolean;
  onAiOpenChange: (open: boolean) => void;
  availability: ResourceSummary | null;
  onAvailabilityChange: (open: boolean) => void;
  range: AvailabilityRange;
  onRangeChange: (range: AvailabilityRange) => void;
  pending: PendingResourceAction | null;
  actionBusy: boolean;
  actionError: string | null;
  onActionOpenChange: (open: boolean) => void;
  onActionConfirm: () => void;
}) {
  return (
    <>
      <NewResourceDialog
        open={newOpen}
        onOpenChange={onNewOpenChange}
        kind={newKind}
        initialRuleType={initialRuleType}
      />
      <NewAiClusterDialog open={aiOpen} onOpenChange={onAiOpenChange} />
      <AvailabilityDialog
        resource={availability}
        open={availability !== null}
        onOpenChange={onAvailabilityChange}
        range={range}
        onRangeChange={onRangeChange}
      />
      <ResourceActionDialogs
        pending={pending}
        busy={actionBusy}
        error={actionError}
        onOpenChange={onActionOpenChange}
        onConfirm={onActionConfirm}
      />
    </>
  );
}
