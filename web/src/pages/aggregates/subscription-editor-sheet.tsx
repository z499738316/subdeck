import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { SecretField } from '@/components/common/secret-field';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import {
  asSubscriptionSummary,
  newSubscriptionForm,
  subscriptionForm,
  type SubscriptionDetail,
  type SubscriptionFormState,
  type SubscriptionSummary,
} from './subscription-model';
import { SubscriptionEditorBody } from './subscription-editor-form';
import { previewSubscription, saveSubscription } from './subscription-editor-state';
import { Alert } from './ui-bits';

function ErrorList({ errors }: { errors: string[] }) {
  if (!errors.length) return null;
  return (
    <Alert tone="danger" title="请修正以下问题">
      <ul className="list-disc pl-4">
        {errors.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </Alert>
  );
}

function OneTimeLinkPanel({ link, onDismiss }: { link: string; onDismiss: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      <SecretField
        mode="oneTime"
        label="一次性订阅链接"
        oneTimeValue={link}
        hint="包含访问密钥，关闭后不再显示；请立即复制。"
        onDismiss={onDismiss}
      />
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void copyText(link).then((result) => {
              if (result.ok) toast.success('已复制');
              else toast.error(result.reason);
            });
          }}
        >
          <Copy aria-hidden className="size-3.5" />
          复制链接
        </Button>
      </div>
    </div>
  );
}

function useSubscriptionDetail(open: boolean, subscription: SubscriptionSummary | null) {
  const detailQuery = useQuery({
    queryKey: queryKeys.subscription(subscription?.name || ''),
    queryFn: () => api.subscription(subscription!.name),
    enabled: open && Boolean(subscription),
  });
  const detail = React.useMemo(() => {
    const raw = detailQuery.data?.subscription as JsonObject | undefined;
    return raw ? ({ ...asSubscriptionSummary(raw), ...raw } as SubscriptionDetail) : null;
  }, [detailQuery.data]);
  return { detail, loading: Boolean(subscription) && detailQuery.isPending };
}

function useSubscriptionFormState(
  open: boolean,
  subscription: SubscriptionSummary | null,
  detail: SubscriptionDetail | null,
) {
  const [form, setForm] = React.useState<SubscriptionFormState>(() => newSubscriptionForm());
  const [errors, setErrors] = React.useState<string[]>([]);
  const [dirty, setDirty] = React.useState(false);
  const [preview, setPreview] = React.useState('');
  const [previewing, setPreviewing] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    if (subscription && !detail) return;
    setForm(subscription ? subscriptionForm(detail) : newSubscriptionForm());
    setErrors([]);
    setDirty(false);
    setPreview('');
  }, [open, subscription, detail]);
  const patch = (next: Partial<SubscriptionFormState>) => {
    setForm((current) => ({ ...current, ...next }));
    setDirty(true);
  };
  return {
    form,
    patch,
    errors,
    setErrors,
    dirty,
    setDirty,
    preview,
    setPreview,
    previewing,
    setPreviewing,
  };
}

function useSubscriptionEditor(
  open: boolean,
  onOpenChange: (open: boolean) => void,
  subscription: SubscriptionSummary | null,
  onSaved: (detail: JsonObject, oneTimeLink: string) => void,
) {
  const queryClient = useQueryClient();
  const { detail, loading } = useSubscriptionDetail(open, subscription);
  const state = useSubscriptionFormState(open, subscription, detail);
  const hasStored = Boolean(detail?.hasAccessToken || subscription?.hasAccessToken);
  const [saving, setSaving] = React.useState(false);
  const [closeOpen, setCloseOpen] = React.useState(false);
  const [oneTimeLink, setOneTimeLink] = React.useState('');
  const doPreview = () => {
    void previewSubscription({
      form: state.form,
      setErrors: state.setErrors,
      setPreviewing: state.setPreviewing,
      setPreview: state.setPreview,
    });
  };
  const save = () => {
    void saveSubscription({
      queryClient,
      subscription,
      form: state.form,
      hasStored,
      setSaving,
      setErrors: state.setErrors,
      setDirty: state.setDirty,
      setOneTimeLink,
      onSaved,
      onOpenChange,
    });
  };
  const requestClose = () => {
    if (oneTimeLink) {
      setOneTimeLink('');
      onOpenChange(false);
      return;
    }
    if (state.dirty) return setCloseOpen(true);
    onOpenChange(false);
  };
  return {
    detail,
    loading,
    hasStored,
    state,
    saving,
    closeOpen,
    setCloseOpen,
    oneTimeLink,
    setOneTimeLink,
    doPreview,
    save,
    requestClose,
  };
}

export interface SubscriptionEditorSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subscription: SubscriptionSummary | null;
  onSaved: (detail: JsonObject, oneTimeLink: string) => void;
}

export function SubscriptionEditorSheet({
  open,
  onOpenChange,
  subscription,
  onSaved,
}: SubscriptionEditorSheetProps) {
  const editor = useSubscriptionEditor(open, onOpenChange, subscription, onSaved);
  const hasStored = editor.hasStored;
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
              {subscription ? subscription.name : '订阅名称必须唯一；保存后可创建独立公开链接。'}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            <ErrorList errors={editor.state.errors} />
            {editor.oneTimeLink ? (
              <OneTimeLinkPanel
                link={editor.oneTimeLink}
                onDismiss={() => {
                  editor.setOneTimeLink('');
                  onOpenChange(false);
                }}
              />
            ) : null}
            <SubscriptionEditorBody
              loading={editor.loading}
              form={editor.state.form}
              patch={editor.state.patch}
              hasStored={hasStored}
              preview={editor.state.preview}
              previewing={editor.state.previewing}
              onPreview={editor.doPreview}
            />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={editor.requestClose} disabled={editor.saving}>
              取消
            </Button>
            <Button variant="primary" loading={editor.saving} onClick={editor.save}>
              {subscription ? '保存订阅' : '创建订阅'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={editor.closeOpen}
        onOpenChange={editor.setCloseOpen}
        title="放弃未保存的修改？"
        description="关闭后当前订阅修改会丢失。"
        tone="danger"
        confirmLabel="放弃修改"
        onConfirm={() => {
          editor.setCloseOpen(false);
          editor.state.setDirty(false);
          onOpenChange(false);
        }}
      />
    </>
  );
}
