import { useEffect, useState, type RefObject } from 'react';
import type { Aggregate, JsonObject, Resource, SubStoreOverview } from '@/lib/api-types';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useAggregateEditorActions, useAggregateEditorState } from './aggregate-editor-hooks';
import { EditorBody, EditorConfirms, EditorFooter, EditorHeader } from './aggregate-editor-parts';

export interface AggregateEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  existing?: Aggregate | null;
  resources: Resource[];
  subscriptions: JsonObject[];
  overview?: SubStoreOverview;
  onSaved?: (aggregate: Aggregate, warnings: string[]) => void;
  /** 选中「MCP 聚合」后就地打开 MCP 编辑器（不跳路由）。 */
  onSwitchToMcp?: () => void;
}

/** 关闭确认、冲突、删除与「切换 MCP」确认。 */
function EditorConfirmLayer({
  existing,
  state,
  actions,
  pendingMcp,
  setPendingMcp,
  onOpenChange,
}: {
  existing?: Aggregate | null;
  state: ReturnType<typeof useAggregateEditorState>;
  actions: ReturnType<typeof useAggregateEditorActions>;
  pendingMcp: boolean;
  setPendingMcp: (value: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <EditorConfirms
      existing={existing}
      closeOpen={state.closeOpen}
      onCloseOpenChange={(next) => {
        state.setCloseOpen(next);
        if (!next) setPendingMcp(false);
      }}
      conflictOpen={state.conflictOpen}
      onConflictOpenChange={state.setConflictOpen}
      deleteOpen={state.deleteOpen}
      onDeleteOpenChange={state.setDeleteOpen}
      saving={state.saving}
      deleting={state.deleting}
      onDiscard={() => {
        const switchToMcp = pendingMcp;
        setPendingMcp(false);
        state.setCloseOpen(false);
        state.setDirty(false);
        onOpenChange(false);
        if (switchToMcp) actions.switchToMcp();
      }}
      onForceSave={() => {
        state.setConflictOpen(false);
        actions.save(true);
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
  subscriptions: JsonObject[];
  overview?: SubStoreOverview;
  onOpenChange: (open: boolean) => void;
  setPendingMcp: (value: boolean) => void;
};

/** 弹窗内容：标题、主体与底部操作条。 */
function editorDialogSections(options: EditorSectionOptions) {
  return (
    <>
      <EditorHeader editing={Boolean(options.existing)} />
      {editorBodySection(options)}
      <EditorFooter
        editing={Boolean(options.existing)}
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
  const {
    state,
    actions,
    existing,
    resources,
    subscriptions,
    overview,
    onOpenChange,
    setPendingMcp,
  } = options;
  return (
    <EditorBody
      form={state.form}
      patch={state.patch}
      existing={existing}
      resources={resources}
      subscriptions={subscriptions}
      overview={overview}
      errors={state.errors}
      onKindChange={state.setKind}
      onMcp={() => {
        if (state.dirty) {
          setPendingMcp(true);
          state.setCloseOpen(true);
          return;
        }
        onOpenChange(false);
        actions.switchToMcp();
      }}
    />
  );
}

export function AggregateEditorDialog({
  open,
  onOpenChange,
  returnFocusRef,
  existing,
  resources,
  subscriptions,
  overview,
  onSaved,
  onSwitchToMcp,
}: AggregateEditorDialogProps) {
  const state = useAggregateEditorState(open, existing);
  const actions = useAggregateEditorActions({
    state,
    existing,
    onOpenChange,
    onSaved,
    onSwitchToMcp,
  });
  const [pendingMcp, setPendingMcp] = useState(false);
  useEffect(() => {
    if (!open) setPendingMcp(false);
  }, [open]);
  const sections = {
    state,
    actions,
    existing,
    resources,
    subscriptions,
    overview,
    onOpenChange,
    setPendingMcp,
  };
  const confirmOptions = { existing, state, actions, pendingMcp, setPendingMcp, onOpenChange };
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : actions.requestClose())}>
        <DialogContent
          size="full"
          className="lg:max-w-[1040px]"
          data-testid="dialog-aggregate"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            // 受控弹窗没有 DialogTrigger；显式把焦点还给打开它的按钮（K-05）。
            const target = returnFocusRef?.current;
            if (target) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
          }}
        >
          {editorDialogSections(sections)}
        </DialogContent>
      </Dialog>
      <EditorConfirmLayer {...confirmOptions} />
    </>
  );
}
