import type { Resource } from '@/lib/api-types';
import { AccessWizard } from '@/components/access/access-wizard';
import { AvailabilityDialog } from './availability-dialog';
import { NewResourceDialog } from './new-resource-dialog';
import type { CreateKind } from './new-resource-kind-picker';
import type { AvailabilityRange } from './constants';
import { ResourceActionDialogs } from './resource-action-dialogs';
import type { PendingResourceAction } from './use-resource-actions';

export function ResourcesPageDialogs({
  newOpen,
  onNewOpenChange,
  newKind,
  availability,
  onAvailabilityChange,
  range,
  onRangeChange,
  access,
  onAccessChange,
  pending,
  actionBusy,
  actionError,
  onActionOpenChange,
  onActionConfirm,
}: {
  newOpen: boolean;
  onNewOpenChange: (open: boolean) => void;
  newKind: CreateKind;
  availability: Resource | null;
  onAvailabilityChange: (open: boolean) => void;
  range: AvailabilityRange;
  onRangeChange: (range: AvailabilityRange) => void;
  access: Resource | null;
  onAccessChange: (open: boolean) => void;
  pending: PendingResourceAction | null;
  actionBusy: boolean;
  actionError: string | null;
  onActionOpenChange: (open: boolean) => void;
  onActionConfirm: () => void;
}) {
  return (
    <>
      <NewResourceDialog open={newOpen} onOpenChange={onNewOpenChange} initialKind={newKind} />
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
      <AccessWizard
        open={access !== null}
        onOpenChange={onAccessChange}
        targetType={access?.kind ?? 'raw'}
        targetId={access?.id ?? 0}
        targetName={access?.name ?? ''}
        publicPath={access?.publicPath}
      />
    </>
  );
}
