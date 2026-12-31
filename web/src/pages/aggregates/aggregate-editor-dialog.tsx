import { type RefObject } from 'react';
import type { Aggregate, AggregateKind, Resource } from '@/pages/aggregates/aggregate-types';
import type { SubscriptionEngineEnvelope } from '@/lib/api/aggregates';
import type { SubscriptionSummary } from './subscription-model';
import type { AggregateResourcesState } from './aggregate-model';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useAggregateEditorActions, useAggregateEditorState } from './aggregate-editor-hooks';
import { EditorBody, EditorConfirms, EditorFooter, EditorHeader } from './aggregate-editor-parts';

export interface AggregateEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  existing?: Aggregate | null;
  /** 新建时的默认类型，跟随当前筛选；编辑态以 existing.kind 为准。 */
  defaultKind?: AggregateKind;
  resources: Resource[];
  resourcesTotal?: number;
  resourcesState?: AggregateResourcesState;
  subscriptions: SubscriptionSummary[];
  subscriptionsTotal?: number;
  overview?: SubscriptionEngineEnvelope;
  onSaved?: (aggregate: Aggregate, warnings: string[]) => void;
  /** 选中「MCP 聚合」后就地打开 MCP 编辑器（不跳路由）。 */
  onSwitchToMcp?: () => void;
  onVersions?: (aggregate: Aggregate, draftDirty: boolean) => void;
}

function versionsHandler(
  onVersions: ((aggregate: Aggregate, draftDirty: boolean) => void) | undefined,
  dirty: boolean,
) {
  if (!onVersions) return undefined;
  return (aggregate: Aggregate) => onVersions(aggregate, dirty);
}

function editorDialogMaxWidth(kind: AggregateKind) {
  if (kind === 'ai') return 'lg:max-w-[1240px]';
  if (kind === 'profile') return 'lg:max-w-[560px]';
  return 'lg:max-w-[840px]';
}

function EditorConfirmLayer({
  existing,
  state,
  actions,
  onOpenChange,
}: {
  existing?: Aggregate | null;
  state: ReturnType<typeof useAggregateEditorState>;
  actions: ReturnType<typeof useAggregateEditorActions>;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <EditorConfirms
      existing={existing}
      closeOpen={state.closeOpen}
      onCloseOpenChange={state.setCloseOpen}
      conflictOpen={state.conflictOpen}
      onConflictOpenChange={state.setConflictOpen}
      deleteOpen={state.deleteOpen}
      onDeleteOpenChange={state.setDeleteOpen}
      saving={state.saving}
      deleting={state.deleting}
      onDiscard={() => {
        state.setCloseOpen(false);
        state.setDirty(false);
        onOpenChange(false);
      }}
      onForceSave={() => {
        state.setConflictOpen(false);
        actions.retryConflict();
      }}
      onDelete={actions.remove}
    />
  );
}

type EditorSectionOptions = {
  state: ReturnType<typeof useAggregateEditorState>;
  actions: ReturnType<typeof useAggregateEditorActions>;
  existing?: Aggregate | null;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  subscriptions: SubscriptionSummary[];
  overview?: SubscriptionEngineEnvelope;
  truncationNotes: string[];
  onOpenChange: (open: boolean) => void;
  onVersions?: (aggregate: Aggregate) => void;
};

/** 弹窗内容：标题、主体与底部操作条。 */
function editorDialogSections(options: EditorSectionOptions) {
  return (
    <>
      <EditorHeader
        editing={Boolean(options.existing)}
        kind={options.state.form.kind}
        form={options.state.form}
        existing={options.existing}
        resources={options.resources}
        resourcesState={options.resourcesState}
      />
      {editorBodySection(options)}
      <EditorFooter
        editing={Boolean(options.existing)}
        publish={options.state.form.enabled}
        saving={options.state.saving}
        onDelete={() => options.state.setDeleteOpen(true)}
        onCancel={options.actions.requestClose}
        onSave={() => options.actions.save()}
      />
    </>
  );
}

/** 编辑器主体：类型选择、名称、来源字段与发布开关。 */
function editorBodySection(options: EditorSectionOptions) {
  const { state, existing, resources, resourcesState, subscriptions, overview } = options;
  return (
    <EditorBody
      form={state.form}
      patch={state.patch}
      existing={existing}
      resources={resources}
      resourcesState={resourcesState}
      subscriptions={subscriptions}
      overview={overview}
      errors={state.errors}
      saving={state.saving}
      rowErrors={state.fullConfigRowErrors}
      truncationNotes={options.truncationNotes}
      onVersions={options.onVersions}
    />
  );
}

function selectorTruncationNotes(args: {
  resources: Resource[];
  resourcesTotal?: number;
  subscriptions: SubscriptionSummary[];
  subscriptionsTotal?: number;
}): string[] {
  const notes: string[] = [];
  if (args.resourcesTotal !== undefined && args.resourcesTotal > args.resources.length) {
    notes.push(
      `资源列表仅显示前 ${args.resources.length} 个（共 ${args.resourcesTotal} 个），可搜索缩小范围`,
    );
  }
  if (
    args.subscriptionsTotal !== undefined &&
    args.subscriptionsTotal > args.subscriptions.length
  ) {
    notes.push(
      `订阅列表仅显示前 ${args.subscriptions.length} 个（共 ${args.subscriptionsTotal} 个），可搜索缩小范围`,
    );
  }
  return notes;
}

/** 受控弹窗没有 DialogTrigger；关闭时把焦点还给打开它的按钮（K-05）。 */
function restoreFocus(returnFocusRef?: RefObject<HTMLElement | null>) {
  return (event: Event) => {
    const target = returnFocusRef?.current;
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
}

function knownResourcesOf(
  resources: Resource[],
  resourcesState?: AggregateResourcesState,
): Resource[] | null {
  if (!resourcesState) return resources;
  return resourcesState.loading || resourcesState.error ? null : resources;
}

function dialogSectionBundle(args: {
  state: ReturnType<typeof useAggregateEditorState>;
  actions: ReturnType<typeof useAggregateEditorActions>;
  existing?: Aggregate | null;
  resources: Resource[];
  resourcesTotal?: number;
  resourcesState?: AggregateResourcesState;
  subscriptions: SubscriptionSummary[];
  subscriptionsTotal?: number;
  overview?: SubscriptionEngineEnvelope;
  onOpenChange: (open: boolean) => void;
  onVersions?: (aggregate: Aggregate) => void;
}) {
  const { state, actions, existing, onOpenChange } = args;
  return {
    sections: {
      state,
      actions,
      existing,
      resources: args.resources,
      resourcesState: args.resourcesState,
      subscriptions: args.subscriptions,
      overview: args.overview,
      truncationNotes: selectorTruncationNotes(args),
      onOpenChange,
      onVersions: args.onVersions,
    },
    confirmOptions: { existing, state, actions, onOpenChange },
  };
}

export function AggregateEditorDialog({
  open,
  onOpenChange,
  returnFocusRef,
  existing,
  defaultKind,
  resources,
  resourcesTotal,
  resourcesState,
  subscriptions,
  subscriptionsTotal,
  overview,
  onSaved,
  onSwitchToMcp,
  onVersions,
}: AggregateEditorDialogProps) {
  const state = useAggregateEditorState(open, existing, defaultKind);
  const actions = useAggregateEditorActions({
    state,
    existing,
    onOpenChange,
    onSaved,
    onSwitchToMcp,
    resources: knownResourcesOf(resources, resourcesState),
  });
  const { sections, confirmOptions } = dialogSectionBundle({
    state,
    actions,
    existing,
    resources,
    resourcesTotal,
    resourcesState,
    subscriptions,
    subscriptionsTotal,
    overview,
    onOpenChange,
    onVersions: versionsHandler(onVersions, state.dirty),
  });
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : actions.requestClose())}>
        <DialogContent
          size="full"
          className={editorDialogMaxWidth(state.form.kind)}
          data-testid="dialog-aggregate"
          {...(state.form.kind === 'ai' ? {} : { 'aria-describedby': undefined })}
          onCloseAutoFocus={restoreFocus(returnFocusRef)}
        >
          {editorDialogSections(sections)}
        </DialogContent>
      </Dialog>
      <EditorConfirmLayer {...confirmOptions} />
    </>
  );
}
