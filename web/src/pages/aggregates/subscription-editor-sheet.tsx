import * as React from 'react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ResourceEditorHeader } from '@/pages/resources/shell/resource-editor-header';
import { ResourceEditorShell } from '@/pages/resources/shell/resource-editor-shell';
import { ResourceSaveBar } from '@/pages/resources/shell/resource-save-bar';
import {
  sourceKindLabel,
  summaryTitle,
  type SubscriptionSummary,
} from '@/pages/aggregates/subscription-model';
import {
  useSubscriptionEditor,
  type SubscriptionEditorState,
} from '@/components/subscription-editor/use-subscription-editor';
import { SubscriptionEditorDialogs } from '@/components/subscription-editor/subscription-editor-dialogs';
import {
  SubscriptionEditorBadges,
  SubscriptionEditorStatus,
} from '@/components/subscription-editor/subscription-editor-view';
import {
  processCount,
  subscriptionMessages,
  subscriptionSaveState,
  subscriptionSections,
  useSubscriptionErrorFocus,
} from '@/components/subscription-editor/subscription-editor-model';

function SubscriptionSheetHeader({
  editor,
  subscription,
}: {
  editor: SubscriptionEditorState;
  subscription: SubscriptionSummary | null;
}) {
  const { form } = editor.state;
  const summary = editor.detail ?? subscription;
  const title = summary
    ? summary.displayName || summary.name
    : form.displayName.trim() || '新建订阅';
  const enabled = summary ? summary.enabled : true;
  return (
    <ResourceEditorHeader
      variant="sheet"
      title={title}
      badges={<SubscriptionEditorBadges kind={form.sourceKind} mergeSources={form.mergeSources} />}
      status={<SubscriptionEditorStatus enabled={enabled} />}
      summary={`${title} · ${processCount(form.process)} 个流程`}
    />
  );
}

export interface SubscriptionEditorSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subscription: SubscriptionSummary | null;
  onSaved: (subscription: SubscriptionSummary) => void;
}

/** 聚合页订阅管理器使用的 Sheet；编辑/新建页复用同一套编辑器状态与分区。 */
export function SubscriptionEditorSheet(props: SubscriptionEditorSheetProps) {
  const { open, onOpenChange, subscription, onSaved } = props;
  const editor = useSubscriptionEditor(open, onOpenChange, subscription, onSaved);
  const [activeSection, setActiveSection] = React.useState('basic');
  useSubscriptionErrorFocus(editor, activeSection, setActiveSection);
  const { form } = editor.state;
  const saveState = subscriptionSaveState(editor.saving, editor.state.dirty, subscription === null);
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : editor.requestClose())}>
        <DialogContent
          size="lg"
          data-testid="sheet-subscription"
          aria-describedby={undefined}
          className="lg:left-auto lg:right-0 lg:top-0 lg:h-dvh lg:max-h-dvh lg:w-[720px] lg:max-w-[720px] lg:translate-x-0 lg:translate-y-0 lg:rounded-none"
        >
          <DialogHeader>
            <DialogTitle>{subscription ? '编辑代理订阅' : '新建代理订阅'}</DialogTitle>
            <DialogDescription>
              {subscription
                ? summaryTitle(subscription)
                : '只需填写名称；内部标识自动生成并隐藏，链接和聚合引用保持稳定。'}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col">
            <ResourceEditorShell
              variant="sheet"
              testId="subscription-editor-shell"
              className="min-h-0 flex-1"
              header={<SubscriptionSheetHeader editor={editor} subscription={subscription} />}
              messages={subscriptionMessages(editor)}
              navLabel="订阅分区"
              sections={subscriptionSections(editor, 'sheet')}
              activeSection={activeSection}
              onSectionChange={setActiveSection}
              footer={
                <ResourceSaveBar
                  testId="sheet-save-bar"
                  className="mt-auto -mx-6 -mb-6"
                  stats={`${sourceKindLabel(form.sourceKind)} · ${processCount(form.process)} 个流程`}
                  state={saveState}
                  save={{
                    onClick: editor.save,
                    loading: editor.saving,
                    label: subscription ? '保存订阅' : '创建订阅',
                  }}
                  cancel={{ onClick: editor.requestClose, label: '取消', disabled: editor.saving }}
                />
              }
            />
          </DialogBody>
        </DialogContent>
      </Dialog>
      <SubscriptionEditorDialogs editor={editor} onOpenChange={onOpenChange} />
    </>
  );
}
