import type { RefObject } from 'react';
import type {
  Aggregate,
  AggregateKind,
  JsonObject,
  Resource,
  RuleFormat,
  SubStoreOverview,
} from '@/lib/api-types';
import type { AggregateResourcesState } from './aggregate-model';
import { aggregateDeleteDescription } from './aggregate-model';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { AccessWizard } from '@/components/access/access-wizard';
import { AggregateEditorDialog } from './aggregate-editor-dialog';
import { AggregateLinkDialog } from './aggregate-link-dialog';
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
  resourcesState?: AggregateResourcesState;
  subscriptions: JsonObject[];
  overview?: SubStoreOverview;
  onSaved: () => void;
  onSwitchToMcp: () => void;
  wizardTarget: Aggregate | null;
  onWizardClose: () => void;
  formatsTarget: Aggregate | null;
  onFormatsClose: () => void;
  checksTarget: Aggregate | null;
  onChecksClose: () => void;
  aiTarget: Aggregate | null;
  onAiClose: () => void;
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
        resourcesState={props.resourcesState}
        subscriptions={props.subscriptions}
        overview={props.overview}
        onSaved={props.onSaved}
        onSwitchToMcp={props.onSwitchToMcp}
      />
      <AccessWizard
        open={Boolean(props.wizardTarget)}
        onOpenChange={(open) => (open ? undefined : props.onWizardClose())}
        targetType="aggregate"
        targetId={props.wizardTarget?.id || 0}
        targetName={props.wizardTarget?.name || ''}
        publicPath={props.wizardTarget?.publicPath}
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
      <SubscriptionsDialog
        open={props.subscriptionsOpen}
        onOpenChange={(open) => (open ? undefined : props.onSubscriptionsClose())}
        formats={props.formats}
      />
      <DeleteConfirmLayer props={props} />
    </>
  );
}
