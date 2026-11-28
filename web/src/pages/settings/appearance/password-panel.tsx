import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, useForm, type UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { passwordSchema, type PasswordValues } from './password-model';
import { usePasswordSubmit, type PasswordNote } from './use-password-submit';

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
        hint="至少 6 个字符；修改密码后所有会话立即失效。"
      >
        <Input
          id="pw-new"
          data-testid="field-pw-new"
          type="password"
          autoComplete="new-password"
          {...form.register('newPassword')}
        />
      </FormField>
      <FormField label="确认新密码" htmlFor="pw-confirm" error={errors.confirmPassword?.message}>
        <Input
          id="pw-confirm"
          data-testid="field-pw-confirm"
          type="password"
          autoComplete="new-password"
          {...form.register('confirmPassword')}
        />
      </FormField>
    </div>
  );
}

function CredentialFields({ form }: { form: UseFormReturn<PasswordValues> }) {
  return (
    <>
      <CredentialInputs form={form} />
      <Controller
        control={form.control}
        name="revokeAck"
        render={({ field }) => (
          <label className="mt-3 flex items-start gap-2 rounded-sm border border-warning/40 bg-warning-soft p-2.5 text-meta text-text-soft">
            <Checkbox
              checked={field.value}
              onCheckedChange={(value) => field.onChange(value === true)}
              data-testid="field-pw-revoke-ack"
            />
            <span>
              我了解：保存新密码后所有登录会话（含当前会话）将立即失效，需要重新登录。
              {form.formState.errors.revokeAck?.message ? (
                <span className="block text-danger">{form.formState.errors.revokeAck.message}</span>
              ) : null}
            </span>
          </label>
        )}
      />
    </>
  );
}

export function PasswordPanel({ currentUsername }: { currentUsername: string }) {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<PasswordNote>(null);
  const form = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: {
      username: currentUsername,
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
      revokeAck: false,
    },
  });
  const submit = usePasswordSubmit({ form, currentUsername, setSaving, setNote });

  return (
    <SectionPanel title="管理员账号与密码" meta="改密后所有会话失效" data-testid="panel-password">
      <form className="flex flex-col" onSubmit={submit} noValidate>
        <CredentialFields form={form} />
        {note ? (
          <p
            role={note.tone === 'error' ? 'alert' : 'status'}
            className={
              note.tone === 'error' ? 'mt-2 text-meta text-danger' : 'mt-2 text-meta text-success'
            }
          >
            {note.text}
          </p>
        ) : null}
        <div className="mt-3">
          <Button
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
    </SectionPanel>
  );
}
