import type { UseFormReturn } from 'react-hook-form';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import type { ChannelFormValues, ClearFlags } from './notify-model';
import { EMPTY_CLEAR_FLAGS } from './notify-model';
import { ChannelFields } from './channel-fields';
import {
  useChannelDialogState,
  useChannelForm,
  useDraftTestChannel,
  useSaveChannel,
  type ChannelDialogNote,
} from './use-channel-dialog';

const CLEAR_LABELS: Record<keyof ClearFlags, string> = {
  url: '地址',
  token: 'Token',
  headerValue: '鉴权头值',
  signingSecret: '签名密钥',
  key: 'device key',
  password: 'SMTP 密码',
};

interface BodyProps {
  form: UseFormReturn<ChannelFormValues>;
  channel: NotificationChannelView | null;
  clear: ClearFlags;
  note: ChannelDialogNote;
  onRequestClear: (field: keyof ClearFlags) => void;
  onCancelClear: (field: keyof ClearFlags) => void;
  onTypeChange: () => void;
}

function ChannelDialogBody({ form, channel, clear, note, ...handlers }: BodyProps) {
  return (
    <DialogBody>
      <ChannelFields
        form={form}
        channel={channel}
        saved={Boolean(channel)}
        clear={clear}
        onRequestClear={handlers.onRequestClear}
        onCancelClear={handlers.onCancelClear}
        onTypeChange={handlers.onTypeChange}
      />
      {note ? (
        <p
          role={note.tone === 'error' ? 'alert' : 'status'}
          className={
            note.tone === 'error'
              ? 'mt-3 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger'
              : 'mt-3 rounded-sm border border-success/40 bg-success-soft px-3 py-2 text-meta text-success'
          }
        >
          {note.text}
        </p>
      ) : null}
    </DialogBody>
  );
}

function ChannelDialogFooter({
  channel,
  saving,
  testing,
  onClose,
  onTest,
}: {
  channel: NotificationChannelView | null;
  saving: boolean;
  testing: boolean;
  onClose: () => void;
  onTest: () => void;
}) {
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" size="lg" onClick={onClose} disabled={saving}>
        取消
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="lg"
        onClick={onTest}
        loading={testing}
        data-testid="action-test-draft-channel"
      >
        发送测试
      </Button>
      <Button
        type="submit"
        variant="primary"
        size="lg"
        loading={saving}
        disabled={testing}
        data-testid="action-save-channel"
      >
        {channel ? '保存渠道' : '创建渠道'}
      </Button>
    </DialogFooter>
  );
}

function ChannelClearConfirm({
  pendingClear,
  setPendingClear,
  setClear,
  form,
}: {
  pendingClear: keyof ClearFlags | null;
  setPendingClear: (field: keyof ClearFlags | null) => void;
  setClear: (updater: (previous: ClearFlags) => ClearFlags) => void;
  form: UseFormReturn<ChannelFormValues>;
}) {
  return (
    <ConfirmDialog
      open={pendingClear !== null}
      onOpenChange={(open) => {
        if (!open) setPendingClear(null);
      }}
      title="清除已保存的凭据？"
      description={
        pendingClear
          ? `保存后将删除已保存的${CLEAR_LABELS[pendingClear]}，且无法恢复。确认前可点「取消清除」撤回。`
          : ''
      }
      confirmLabel="标记为清除"
      tone="danger"
      onConfirm={() => {
        if (pendingClear) {
          setClear((previous) => ({ ...previous, [pendingClear]: true }));
          form.setValue(pendingClear, '');
        }
        setPendingClear(null);
      }}
    />
  );
}

function ChannelDialogHeading({ channel }: { channel: NotificationChannelView | null }) {
  return (
    <DialogHeader>
      <DialogTitle>{channel ? '编辑通知渠道' : '添加通知渠道'}</DialogTitle>
      <DialogDescription>
        凭据只加密保存在服务端，页面仅显示掩码；测试最长 10 秒，关闭弹窗后已输入内容不再保留。
      </DialogDescription>
    </DialogHeader>
  );
}

function changeChannelType(
  state: ReturnType<typeof useChannelDialogState>,
  resetTypeFields: () => void,
) {
  resetTypeFields();
  state.setClear({ ...EMPTY_CLEAR_FLAGS });
  state.setPendingClear(null);
  state.setNote(null);
}

function ChannelDialogForm({
  channel,
  existingNames,
  onClose,
  onSaved,
}: {
  channel: NotificationChannelView | null;
  existingNames: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const state = useChannelDialogState();
  const { form, resetTypeFields } = useChannelForm(channel, existingNames, state.clear);
  const submit = useSaveChannel({
    form,
    channel,
    clear: state.clear,
    onSaved,
    setSaving: state.setSaving,
    setNote: state.setNote,
  });
  const runDraftTest = useDraftTestChannel(form, channel, state.setTesting, state.setNote);

  return (
    <>
      <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
        <ChannelDialogHeading channel={channel} />
        <ChannelDialogBody
          form={form}
          channel={channel}
          clear={state.clear}
          note={state.note}
          onRequestClear={state.setPendingClear}
          onCancelClear={(field) => state.setClear((previous) => ({ ...previous, [field]: false }))}
          onTypeChange={() => changeChannelType(state, resetTypeFields)}
        />
        <ChannelDialogFooter
          channel={channel}
          saving={state.saving}
          testing={state.testing}
          onClose={onClose}
          onTest={() => void runDraftTest()}
        />
      </form>
      <ChannelClearConfirm
        pendingClear={state.pendingClear}
        setPendingClear={state.setPendingClear}
        setClear={state.setClear}
        form={form}
      />
    </>
  );
}

export interface ChannelDialogProps {
  open: boolean;
  channel: NotificationChannelView | null;
  existingNames: string[];
  onClose: () => void;
  onSaved: () => void;
}

export function ChannelDialog({
  open,
  channel,
  existingNames,
  onClose,
  onSaved,
}: ChannelDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {open ? (
        <DialogContent size="lg" data-testid="dialog-channel">
          <ChannelDialogForm
            key={channel ? `edit-${channel.id}` : 'create'}
            channel={channel}
            existingNames={existingNames}
            onClose={onClose}
            onSaved={onSaved}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
