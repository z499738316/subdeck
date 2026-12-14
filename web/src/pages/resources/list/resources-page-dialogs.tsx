import { lazy, Suspense, type ReactNode } from 'react';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { CreateKind } from './new-resource-kind-picker';
import type { AvailabilityRange } from './constants';
import type { PendingResourceAction } from './use-resource-actions';

// 仅在对话框打开时加载表单/图表/操作组件，避免默认列表首屏带上 zod/RHF 等依赖。
const NewResourceDialog = lazy(async () => ({
  default: (await import('./new-resource-dialog')).NewResourceDialog,
}));
const NewAiClusterDialog = lazy(async () => ({
  default: (await import('@/pages/resources/ai-models/new-ai-cluster-dialog')).NewAiClusterDialog,
}));
const AvailabilityDialog = lazy(async () => ({
  default: (await import('./availability-dialog')).AvailabilityDialog,
}));
const ResourceActionDialogs = lazy(async () => ({
  default: (await import('./resource-action-dialogs')).ResourceActionDialogs,
}));

function LazyDialog({ open, children }: { open: boolean; children: ReactNode }) {
  if (!open) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}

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
      <LazyDialog open={newOpen}>
        <NewResourceDialog
          open
          onOpenChange={onNewOpenChange}
          kind={newKind}
          initialRuleType={initialRuleType}
        />
      </LazyDialog>
      <LazyDialog open={aiOpen}>
        <NewAiClusterDialog open onOpenChange={onAiOpenChange} />
      </LazyDialog>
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
      <LazyDialog open={availability !== null}>
        <AvailabilityDialog
          resource={availability}
          open
          onOpenChange={onAvailabilityChange}
          range={range}
          onRangeChange={onRangeChange}
        />
      </LazyDialog>
      <LazyDialog open={pending !== null}>
        <ResourceActionDialogs
          pending={pending}
          busy={actionBusy}
          error={actionError}
          onOpenChange={onActionOpenChange}
          onConfirm={onActionConfirm}
        />
      </LazyDialog>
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
