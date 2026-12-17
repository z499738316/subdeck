import type { RefObject } from 'react';
import type { SubscriptionEngineEnvelope } from '@/lib/api/aggregates';
import type {
  Aggregate,
  AggregateKind,
  Resource,
  RuleFormat,
} from '@/pages/aggregates/aggregate-types';
import type { SubscriptionSummary } from './subscription-model';
import type { AggregateResourcesState } from './aggregate-model';
import { aggregateDeleteDescription } from './aggregate-model';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { AggregateEditorDialog } from './aggregate-editor-dialog';
import { AggregateLinkDialog } from './aggregate-link-dialog';
import { AggregateKeysDialog } from './keys/aggregate-keys-dialog';
import { AiAccessDialog } from './ai-access-dialog';
import { TvboxCheckDialog } from './tvbox-check-dialog';
import { SubscriptionsDialog } from './subscriptions-dialog';

export interface AggregateDialogsProps {
  editorOpen: boolean;
  onEditorOpenChange: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  editing: Aggregate | null;
  defaultKind?: AggregateKind;
  resources: Resource[];
  resourcesTotal?: number;
  resourcesState?: AggregateResourcesState;
  subscriptions: SubscriptionSummary[];
  subscriptionsTotal?: number;
  overview?: SubscriptionEngineEnvelope;
  onSaved: (aggregate?: Aggregate, warnings?: string[]) => void;
  onSwitchToMcp: () => void;
  onVersions?: (aggregate: Aggregate, draftDirty: boolean) => void;
  formatsTarget: Aggregate | null;
  onFormatsClose: () => void;
  checksTarget: Aggregate | null;
  onChecksClose: () => void;
  aiTarget: Aggregate | null;
  onAiClose: () => void;
  keysTarget: Aggregate | null;
  onKeysClose: () => void;
  subscriptionsOpen: boolean;
  onSubscriptionsClose: () => void;
  formats: RuleFormat[];
  deleteTarget: Aggregate | null;
  onDeleteClose: () => void;
  deleting: boolean;
  onDeleteConfirm: () => void;
}

function DeleteConfirmLayer({
  props,
}: {
  props: Pick<
    AggregateDialogsProps,
    'deleteTarget' | 'onDeleteClose' | 'deleting' | 'onDeleteConfirm'
  >;
}) {
  return (
    <ConfirmDialog
      open={Boolean(props.deleteTarget)}
      onOpenChange={(open) => (open ? undefined : props.onDeleteClose())}
      title={`删除聚合「${props.deleteTarget?.name || ''}」？`}
      description={aggregateDeleteDescription(props.deleteTarget?.kind)}
      tone="danger"
      confirmLabel="删除聚合"
      requireCheckbox="我了解该聚合的公开链接将立即失效且不可恢复"
      loading={props.deleting}
      onConfirm={props.onDeleteConfirm}
    />
  );
}

export function AggregateDialogs(props: AggregateDialogsProps) {
  return (
    <>
      <AggregateEditorDialog
        open={props.editorOpen}
        onOpenChange={props.onEditorOpenChange}
        returnFocusRef={props.returnFocusRef}
        existing={props.editing}
        defaultKind={props.defaultKind}
        resources={props.resources}
        resourcesTotal={props.resourcesTotal}
        resourcesState={props.resourcesState}
        subscriptions={props.subscriptions}
        subscriptionsTotal={props.subscriptionsTotal}
        overview={props.overview}
        onSaved={props.onSaved}
        onSwitchToMcp={props.onSwitchToMcp}
        onVersions={props.onVersions}
      />
      <AggregateLinkDialog
        open={Boolean(props.formatsTarget)}
        onOpenChange={(open) => (open ? undefined : props.onFormatsClose())}
        aggregate={props.formatsTarget}
        formats={props.formats}
      />
      <TvboxCheckDialog
        open={Boolean(props.checksTarget)}
        onOpenChange={(open) => (open ? undefined : props.onChecksClose())}
        aggregate={props.checksTarget}
      />
      <AiAccessDialog
        open={Boolean(props.aiTarget)}
        onOpenChange={(open) => (open ? undefined : props.onAiClose())}
        aggregate={props.aiTarget}
        resources={props.resources}
        resourcesState={props.resourcesState}
      />
      <AggregateKeysDialog
        open={Boolean(props.keysTarget)}
        onOpenChange={(open) => (open ? undefined : props.onKeysClose())}
        aggregate={props.keysTarget}
      />
      <SubscriptionsDialog
        open={props.subscriptionsOpen}
        onOpenChange={(open) => (open ? undefined : props.onSubscriptionsClose())}
        formats={props.formats}
      />
      <DeleteConfirmLayer props={props} />
    </>
  );
}
