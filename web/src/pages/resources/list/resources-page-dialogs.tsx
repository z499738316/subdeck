import type { ResourceSummary } from '@/lib/contracts/generated';
import { LazyNamedDialog } from '@/components/common/lazy-boundary';
import type { CreateKind } from './new-resource-kind-picker';
import type { AvailabilityRange } from './constants';
import type { PendingResourceAction } from './use-resource-actions';

// 仅在对话框打开时加载表单/图表/操作组件，避免默认列表首屏带上 zod/RHF 等依赖。
const loadNewResourceDialog = () =>
  import('./new-resource-dialog').then((module) => ({ default: module.NewResourceDialog }));
const loadNewAiClusterDialog = () =>
  import('@/pages/resources/ai-models/new-ai-cluster-dialog').then((module) => ({
    default: module.NewAiClusterDialog,
  }));
const loadAvailabilityDialog = () =>
  import('./availability-dialog').then((module) => ({ default: module.AvailabilityDialog }));
const loadResourceActionDialogs = () =>
  import('./resource-action-dialogs').then((module) => ({
    default: module.ResourceActionDialogs,
  }));

function CreateDialogs({
  newOpen,
  onNewOpenChange,
  newKind,
  initialRuleType,
  aiOpen,
  onAiOpenChange,
}: {
  newOpen: boolean;
  onNewOpenChange: (open: boolean) => void;
  newKind: CreateKind;
  initialRuleType?: 'proxy' | 'replace' | 'toc';
  aiOpen: boolean;
  onAiOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <LazyNamedDialog
        open={newOpen}
        loader={loadNewResourceDialog}
        size="lg"
        className="max-w-[640px]"
        onClose={() => onNewOpenChange(false)}
        render={(Dialog) => (
          <Dialog
            open
            onOpenChange={onNewOpenChange}
            kind={newKind}
            initialRuleType={initialRuleType}
          />
        )}
      />
      <LazyNamedDialog
        open={aiOpen}
        loader={loadNewAiClusterDialog}
        size="lg"
        className="max-w-[640px]"
        onClose={() => onAiOpenChange(false)}
        render={(Dialog) => <Dialog open onOpenChange={onAiOpenChange} />}
      />
    </>
  );
}

function DetailDialogs({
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
      <LazyNamedDialog
        open={availability !== null}
        loader={loadAvailabilityDialog}
        size="lg"
        className="max-w-[840px]"
        onClose={() => onAvailabilityChange(false)}
        render={(Dialog) =>
          availability ? (
            <Dialog
              resource={availability}
              open
              onOpenChange={onAvailabilityChange}
              range={range}
              onRangeChange={onRangeChange}
            />
          ) : null
        }
      />
      <LazyNamedDialog
        open={pending !== null}
        loader={loadResourceActionDialogs}
        size="md"
        className="max-w-[520px]"
        onClose={() => onActionOpenChange(false)}
        render={(Dialog) => (
          <Dialog
            pending={pending}
            busy={actionBusy}
            error={actionError}
            onOpenChange={onActionOpenChange}
            onConfirm={onActionConfirm}
          />
        )}
      />
    </>
  );
}

export function ResourcesPageDialogs(props: {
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
      <CreateDialogs
        newOpen={props.newOpen}
        onNewOpenChange={props.onNewOpenChange}
        newKind={props.newKind}
        initialRuleType={props.initialRuleType}
        aiOpen={props.aiOpen}
        onAiOpenChange={props.onAiOpenChange}
      />
      <DetailDialogs
        availability={props.availability}
        onAvailabilityChange={props.onAvailabilityChange}
        range={props.range}
        onRangeChange={props.onRangeChange}
        pending={props.pending}
        actionBusy={props.actionBusy}
        actionError={props.actionError}
        onActionOpenChange={props.onActionOpenChange}
        onActionConfirm={props.onActionConfirm}
      />
    </>
  );
}
