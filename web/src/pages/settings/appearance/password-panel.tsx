import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { passwordSchema, type PasswordValues } from './password-model';
import { usePasswordSubmit, type PasswordNote } from './use-password-submit';

const PASSWORD_PLACEHOLDER = '至少 6 个字符';

function CredentialInputs({ form }: { form: UseFormReturn<PasswordValues> }) {
  const errors = form.formState.errors;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField label="管理员账号" htmlFor="pw-username" error={errors.username?.message}>
        <Input
          id="pw-username"
          data-testid="field-pw-username"
          autoComplete="username"
          spellCheck={false}
          maxLength={32}
          {...form.register('username')}
        />
      </FormField>
      <FormField label="当前密码" htmlFor="pw-current" error={errors.currentPassword?.message}>
        <Input
          id="pw-current"
          data-testid="field-pw-current"
          type="password"
          autoComplete="current-password"
          {...form.register('currentPassword')}
        />
      </FormField>
      <FormField
        label="新密码（留空则不修改）"
        htmlFor="pw-new"
        error={errors.newPassword?.message}
      >
        <Input
          id="pw-new"
          data-testid="field-pw-new"
          type="password"
          autoComplete="new-password"
          placeholder={PASSWORD_PLACEHOLDER}
          {...form.register('newPassword')}
        />
      </FormField>
      <FormField label="确认新密码" htmlFor="pw-confirm" error={errors.confirmPassword?.message}>
        <Input
          id="pw-confirm"
          data-testid="field-pw-confirm"
          type="password"
          autoComplete="new-password"
          placeholder={PASSWORD_PLACEHOLDER}
          {...form.register('confirmPassword')}
        />
      </FormField>
    </div>
  );
}

function PasswordNoteLine({ note }: { note: PasswordNote }) {
  if (!note) return null;
  return (
    <p
      role={note.tone === 'error' ? 'alert' : 'status'}
      className={
        note.tone === 'error' ? 'mt-2 text-meta text-danger' : 'mt-2 text-meta text-success'
      }
    >
      {note.text}
    </p>
  );
}

/** 确认框关闭后把焦点交回保存按钮；取消与确认两条路径都覆盖。 */
function useFocusSaveAfterClose(open: boolean, saveRef: RefObject<HTMLButtonElement | null>): void {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) saveRef.current?.focus();
    wasOpen.current = open;
  }, [open, saveRef]);
}

/** 改密确认框：确认后才把留存的表单值交给提交函数。 */
function PasswordConfirmDialog({
  pendingValues,
  onCancel,
  onConfirm,
}: {
  pendingValues: PasswordValues | null;
  onCancel: () => void;
  onConfirm: (values: PasswordValues) => void;
}) {
  return (
    <ConfirmDialog
      open={pendingValues !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title="修改密码？"
      description="修改密码后所有登录会话（含当前会话）将立即失效，需要重新登录。"
      cancelLabel="取消"
      confirmLabel="确认修改"
      tone="danger"
      onConfirm={() => {
        if (pendingValues) onConfirm(pendingValues);
      }}
    />
  );
}

export function PasswordPanel({ currentUsername }: { currentUsername: string }) {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<PasswordNote>(null);
  const [pendingValues, setPendingValues] = useState<PasswordValues | null>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const form = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: {
      username: currentUsername,
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
  });
  const submitValues = usePasswordSubmit({ form, currentUsername, setSaving, setNote });
  const confirmOpen = pendingValues !== null;
  useFocusSaveAfterClose(confirmOpen, saveRef);

  // 改密确认必须 gate 在表单提交内：点击、Enter、requestSubmit 都先经过这里。
  const onSubmit = form.handleSubmit((values) => {
    if (values.newPassword) {
      setPendingValues(values);
      return;
    }
    void submitValues(values);
  });

  return (
    <SectionPanel title="管理员账号与密码" data-testid="panel-password">
      <form className="flex flex-col" onSubmit={onSubmit} noValidate>
        <CredentialInputs form={form} />
        <PasswordNoteLine note={note} />
        <div className="mt-3">
          <Button
            ref={saveRef}
            type="submit"
            variant="primary"
            size="lg"
            loading={saving}
            data-testid="action-save-password"
          >
            保存账号与密码
          </Button>
        </div>
      </form>
      <PasswordConfirmDialog
        pendingValues={pendingValues}
        onCancel={() => setPendingValues(null)}
        onConfirm={(values) => {
          setPendingValues(null);
          void submitValues(values);
        }}
      />
    </SectionPanel>
  );
}
