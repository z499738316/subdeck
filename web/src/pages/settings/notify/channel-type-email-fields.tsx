import { Controller } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { ChannelSecretField } from './channel-secret-field';
import { errorOf, hasSecret, type Shared } from './channel-type-shared';

function EmailAddressFields({ form }: { form: Shared['form'] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="SMTP 服务器"
        htmlFor="channel-host"
        error={errorOf(form, 'host')}
        hint="只填主机名或 IP，不含 smtp:// 或路径。"
      >
        <Input
          id="channel-host"
          data-testid="field-channel-host"
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
          placeholder="smtp.example.com"
          {...form.register('host')}
        />
      </FormField>
      <FormField
        label="端口"
        htmlFor="channel-port"
        error={errorOf(form, 'port')}
        hint="465 通常为隐式 TLS；587 通常先 STARTTLS。"
      >
        <Input
          id="channel-port"
          data-testid="field-channel-port"
          type="number"
          min={1}
          max={65535}
          step={1}
          {...form.register('port')}
        />
      </FormField>
    </div>
  );
}

function EmailSecurityFields({ form }: { form: Shared['form'] }) {
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2.5">
      <Controller
        control={form.control}
        name="secure"
        render={({ field }) => (
          <label
            htmlFor="channel-secure"
            className="flex cursor-pointer items-center justify-between gap-3 text-body text-text"
          >
            隐式 TLS（465 端口）
            <Checkbox
              id="channel-secure"
              checked={field.value}
              onCheckedChange={field.onChange}
              data-testid="field-channel-secure"
            />
          </label>
        )}
      />
      <Controller
        control={form.control}
        name="allowInsecureAuth"
        render={({ field }) => (
          <label
            htmlFor="channel-allow-insecure-auth"
            className="flex cursor-pointer items-center justify-between gap-3 text-body text-text"
          >
            允许明文认证（不推荐）
            <Checkbox
              id="channel-allow-insecure-auth"
              checked={field.value}
              onCheckedChange={field.onChange}
              data-testid="field-channel-allow-insecure-auth"
            />
          </label>
        )}
      />
      <p className="text-meta text-muted">
        默认未启用隐式 TLS 时自动尝试
        STARTTLS；服务器不支持且已填密码时会拒绝发送，只有显式勾选才允许明文认证。
      </p>
    </div>
  );
}

function EmailCredentialFields({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="用户名"
        htmlFor="channel-username"
        error={errorOf(form, 'username')}
        hint="无认证服务器可留空；填密码时必须填写。"
      >
        <Input
          id="channel-username"
          data-testid="field-channel-username"
          maxLength={256}
          autoComplete="off"
          spellCheck={false}
          {...form.register('username')}
        />
      </FormField>
      <ChannelSecretField
        id="channel-password"
        testId="field-channel-password"
        label="密码"
        value={form.watch('password')}
        onChange={(value) => form.setValue('password', value)}
        saved={saved && hasSecret(channel)}
        clear={clear.password}
        onRequestClear={() => onRequestClear('password')}
        onCancelClear={() => onCancelClear('password')}
        error={errorOf(form, 'password')}
        hint="加密保存；留空保持不变。"
        newPlaceholder="SMTP 密码"
        maxLength={512}
      />
    </div>
  );
}

function EmailRecipientFields({ form }: { form: Shared['form'] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="发件人"
        htmlFor="channel-from"
        error={errorOf(form, 'from')}
        hint="必须是服务器允许的发信地址。"
      >
        <Input
          id="channel-from"
          data-testid="field-channel-from"
          maxLength={254}
          autoComplete="off"
          spellCheck={false}
          placeholder="subdeck@example.com"
          {...form.register('from')}
        />
      </FormField>
      <FormField
        label="收件人"
        htmlFor="channel-to"
        error={errorOf(form, 'to')}
        hint="多个邮箱用逗号分隔，最多 10 个。"
      >
        <Input
          id="channel-to"
          data-testid="field-channel-to"
          maxLength={2000}
          autoComplete="off"
          spellCheck={false}
          placeholder="ops@example.com, oncall@example.com"
          {...form.register('to')}
        />
      </FormField>
    </div>
  );
}

export function EmailFields(props: Shared) {
  return (
    <div className="flex flex-col gap-3">
      <EmailAddressFields form={props.form} />
      <EmailSecurityFields form={props.form} />
      <EmailCredentialFields {...props} />
      <EmailRecipientFields form={props.form} />
    </div>
  );
}
