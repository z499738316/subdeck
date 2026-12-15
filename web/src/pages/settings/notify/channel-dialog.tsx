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
import { EMPTY_CLEAR_FLAGS, missingWebhookUrl } from './notify-model';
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
  bodyTemplate: '请求体模板',
  headerName: '鉴权头名称',
  headerValue: '鉴权头值',
  signingSecret: '签名密钥',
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
  testDisabled,
  onClose,
  onTest,
}: {
  channel: NotificationChannelView | null;
  saving: boolean;
  testing: boolean;
  testDisabled: boolean;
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
        disabled={testDisabled}
        title={testDisabled ? '未配置地址，无法发送' : undefined}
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

function clearConfirmDescription(field: keyof ClearFlags, hasSavedHeaderValue: boolean): string {
  if (field === 'url') {
    return '保存后删除保存的地址；重新填写前该渠道无法发送通知。取消清除可撤回。';
  }
  if (field === 'headerName') {
    return hasSavedHeaderValue
      ? '保存后删除保存的鉴权头名称和鉴权头值，无法恢复。取消清除可撤回。'
      : '保存后删除保存的鉴权头名称，无法恢复。取消清除可撤回。';
  }
  return `保存后删除保存的${CLEAR_LABELS[field]}，无法恢复。取消清除可撤回。`;
}

function applyPendingClear(
  field: keyof ClearFlags,
  setClear: (updater: (previous: ClearFlags) => ClearFlags) => void,
  form: UseFormReturn<ChannelFormValues>,
) {
  setClear((previous) => ({
    ...previous,
    [field]: true,
    ...(field === 'headerName' ? { headerValue: false } : {}),
  }));
  form.setValue(field, '');
  form.clearErrors(field);
  if (field === 'headerName') {
    form.setValue('headerValue', '');
    form.clearErrors('headerValue');
  }
}

function ChannelClearConfirm({
  pendingClear,
  setPendingClear,
  setClear,
  form,
  channel,
}: {
  pendingClear: keyof ClearFlags | null;
  setPendingClear: (field: keyof ClearFlags | null) => void;
  setClear: (updater: (previous: ClearFlags) => ClearFlags) => void;
  form: UseFormReturn<ChannelFormValues>;
  channel: NotificationChannelView | null;
}) {
  const hasSavedHeaderValue = Boolean(channel?.meta?.hasHeaderValue);
  return (
    <ConfirmDialog
      open={pendingClear !== null}
      onOpenChange={(open) => {
        if (!open) setPendingClear(null);
      }}
      title="清除保存的内容？"
      description={pendingClear ? clearConfirmDescription(pendingClear, hasSavedHeaderValue) : ''}
      confirmLabel="确认清除"
      tone="danger"
      onConfirm={() => {
        if (pendingClear) applyPendingClear(pendingClear, setClear, form);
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

function isDraftTestDisabled(
  form: UseFormReturn<ChannelFormValues>,
  channel: NotificationChannelView | null,
  clear: ClearFlags,
): boolean {
  if (form.watch('type') !== 'webhook' || form.watch('url').trim()) return false;
  return clear.url || (channel !== null && missingWebhookUrl(channel));
}

function cancelChannelClear(
  form: UseFormReturn<ChannelFormValues>,
  channel: NotificationChannelView | null,
  setClear: (updater: (previous: ClearFlags) => ClearFlags) => void,
  field: keyof ClearFlags,
) {
  if (field === 'headerName' && channel) {
    form.setValue('headerName', String(channel.meta?.headerName ?? ''));
    form.clearErrors('headerName');
    form.clearErrors('headerValue');
  }
  setClear((previous) => ({ ...previous, [field]: false }));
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
  const draftTestDisabled = isDraftTestDisabled(form, channel, state.clear);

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
          onCancelClear={(field) => cancelChannelClear(form, channel, state.setClear, field)}
          onTypeChange={() => changeChannelType(state, resetTypeFields)}
        />
        <ChannelDialogFooter
          channel={channel}
          saving={state.saving}
          testing={state.testing}
          testDisabled={draftTestDisabled}
          onClose={onClose}
          onTest={() => void runDraftTest()}
        />
      </form>
      <ChannelClearConfirm
        pendingClear={state.pendingClear}
        setPendingClear={state.setPendingClear}
        setClear={state.setClear}
        form={form}
        channel={channel}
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
