import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { FormField } from '@/components/common/form-field';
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
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  ACCESS_TOKEN_NAME_MAX,
  accessTokenFormDefaults,
  accessTokenFormSchema,
  createErrorMessage,
  serverFieldErrors,
  toCreateInput,
  type AccessTokenFormValues,
} from './access-token-model';
import { useCreateAccessToken, type AccessTokenSecretState } from './use-access-tokens';

const PERMISSION_OPTIONS = [
  {
    value: 'readonly',
    label: '只读',
    description: '仅查询；不能下载主机安装脚本与离线包。',
  },
  {
    value: 'readwrite',
    label: '读写',
    description: '可改所有配置；访问令牌与账号安全除外。',
  },
] as const;

function PermissionField({
  value,
  onChange,
  error,
}: {
  value: 'readonly' | 'readwrite';
  onChange: (value: 'readonly' | 'readwrite') => void;
  error?: string;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-label font-medium text-text-soft">权限</legend>
      <RadioGroup
        value={value}
        onValueChange={(next) => onChange(next === 'readwrite' ? 'readwrite' : 'readonly')}
        aria-label="权限"
      >
        {PERMISSION_OPTIONS.map((option) => (
          <label
            key={option.value}
            htmlFor={`access-token-permission-${option.value}`}
            className={cn(
              'flex min-h-11 cursor-pointer items-start gap-2 rounded-sm border px-3 py-2.5',
              value === option.value
                ? 'border-accent-border bg-accent-soft'
                : 'border-border-control bg-surface-sunken',
            )}
          >
            <RadioGroupItem
              id={`access-token-permission-${option.value}`}
              value={option.value}
              className="mt-0.5"
            />
            <span className="min-w-0">
              <span className="block text-body text-text">{option.label}</span>
              <span className="block text-meta text-muted">{option.description}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      {value === 'readwrite' ? (
        <p role="status" className="text-meta text-warn">
          可修改所有配置，请只在可信环境使用。
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function ExpiryFields({ form }: { form: ReturnType<typeof useForm<AccessTokenFormValues>> }) {
  const enabled = form.watch('expiresEnabled');
  const errors = form.formState.errors;
  return (
    <>
      <div className="flex items-start justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken px-3 py-3">
        <div className="min-w-0">
          <p className="text-body font-semibold text-text">过期时间</p>
          <p id="access-token-expiry-hint" className="text-meta text-muted">
            {enabled ? '到期后请求返回 401。' : '关闭时永不过期。'}
          </p>
        </div>
        <Controller
          control={form.control}
          name="expiresEnabled"
          render={({ field }) => (
            <Switch
              checked={field.value}
              onCheckedChange={field.onChange}
              aria-label="设置过期时间"
              aria-describedby="access-token-expiry-hint"
            />
          )}
        />
      </div>
      {enabled ? (
        <FormField
          label="有效天数"
          htmlFor="access-token-days"
          hint="1–365 天"
          error={errors.expiresInDays?.message}
        >
          <Input
            id="access-token-days"
            inputMode="numeric"
            maxLength={3}
            autoComplete="off"
            {...form.register('expiresInDays')}
          />
        </FormField>
      ) : null}
    </>
  );
}

function useCreateTokenForm({
  onCreated,
  onOpenChange,
}: {
  onCreated: (secret: AccessTokenSecretState) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const mutation = useCreateAccessToken();
  const [formError, setFormError] = useState('');
  const form = useForm<AccessTokenFormValues>({
    resolver: zodResolver(accessTokenFormSchema),
    defaultValues: accessTokenFormDefaults(),
  });
  const saving = mutation.isPending;
  const requestClose = (next: boolean) => {
    if (saving) return;
    if (!next) {
      form.reset(accessTokenFormDefaults());
      setFormError('');
      mutation.reset();
    }
    onOpenChange(next);
  };
  const submit = form.handleSubmit((values) => {
    setFormError('');
    mutation.mutate(toCreateInput(values), {
      onSuccess: (response) => {
        onCreated({ token: response.data.token, item: response.data.item });
        form.reset(accessTokenFormDefaults());
        mutation.reset();
        onOpenChange(false);
      },
      onError: (error) => {
        const mapped = serverFieldErrors(error);
        if (mapped.name) form.setError('name', { message: mapped.name });
        if (mapped.permission) form.setError('permission', { message: mapped.permission });
        if (mapped.expiresInDays) form.setError('expiresInDays', { message: mapped.expiresInDays });
        setFormError(createErrorMessage(error));
      },
    });
  });
  return { form, saving, formError, submit, requestClose };
}

function CreateTokenFields({
  form,
  formError,
  onSubmit,
}: {
  form: ReturnType<typeof useForm<AccessTokenFormValues>>;
  formError: string;
  onSubmit: () => void;
}) {
  const name = form.watch('name');
  return (
    <form
      id="access-token-create-form"
      className="flex flex-col gap-4"
      onSubmit={onSubmit}
      noValidate
    >
      <FormField
        label="名称"
        htmlFor="access-token-name"
        required
        hint="1–40 个字符"
        counter={`${[...name].length}/${ACCESS_TOKEN_NAME_MAX}`}
        error={form.formState.errors.name?.message}
      >
        <Input
          id="access-token-name"
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          placeholder="例如：CI 部署"
          {...form.register('name')}
        />
      </FormField>
      <Controller
        control={form.control}
        name="permission"
        render={({ field }) => (
          <PermissionField
            value={field.value}
            onChange={field.onChange}
            error={form.formState.errors.permission?.message}
          />
        )}
      />
      <ExpiryFields form={form} />
      {formError ? (
        <p role="alert" className="text-meta text-danger">
          {formError}
        </p>
      ) : null}
    </form>
  );
}

export function AccessTokenCreateDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (secret: AccessTokenSecretState) => void;
}) {
  const { form, saving, formError, submit, requestClose } = useCreateTokenForm({
    onCreated,
    onOpenChange,
  });
  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent size="md" hideClose={saving} data-testid="dialog-access-token-create">
        <DialogHeader>
          <DialogTitle>创建访问令牌</DialogTitle>
          <DialogDescription>完整令牌只显示一次，关闭后无法再次查看。</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <CreateTokenFields form={form} formError={formError} onSubmit={submit} />
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            onClick={() => requestClose(false)}
            disabled={saving}
          >
            取消
          </Button>
          <Button
            type="submit"
            form="access-token-create-form"
            variant="primary"
            size="lg"
            loading={saving}
          >
            {saving ? '创建中…' : '创建令牌'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
