import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { api } from '@/lib/api';
import type { SettingsView } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { useSettingsQuery } from './logs-queries';

const MIN_DAYS = 7;
const MAX_DAYS = 365;

function validateRetention(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (!/^\d+$/.test(value)) return '请输入 7–365 的整数，或留空使用默认 90 天。';
  const days = Number(value);
  if (days < MIN_DAYS || days > MAX_DAYS) return '保留天数必须在 7–365 天之间。';
  return null;
}

function RetentionFields({
  value,
  error,
  disabled,
  onChange,
}: {
  value: string;
  error: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <FormField
        label="访问日志保留天数"
        htmlFor="log-retention-days"
        hint="有效范围 7–365；留空 = 默认 90 天。保存后按新周期清理访问日志。"
        error={error}
      >
        <Input
          id="log-retention-days"
          data-testid="field-logRetentionDays"
          inputMode="numeric"
          value={value}
          placeholder="90"
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      </FormField>
      <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
        <span className="text-label text-text-soft">操作日志保留</span>
        <span className="font-mono text-meta text-muted">固定 365 天</span>
      </div>
      <p className="text-meta text-muted">
        清理由服务端执行；保存成功后本页会立即刷新，展示当前保留期下的访问日志。
      </p>
    </div>
  );
}

function LogSettingsFooter({
  error,
  pending,
  submit,
  onCancel,
}: {
  error: string | null;
  pending: boolean;
  submit: () => void;
  onCancel: () => void;
}) {
  return (
    <DialogFooter>
      {error ? (
        <Button
          variant="secondary"
          onClick={submit}
          disabled={pending}
          data-testid="log-settings-retry"
        >
          重试保存
        </Button>
      ) : null}
      <Button variant="secondary" onClick={onCancel}>
        取消
      </Button>
      <Button
        onClick={submit}
        loading={pending}
        loadingLabel="保存中"
        data-testid="log-settings-save"
      >
        保存
      </Button>
    </DialogFooter>
  );
}

function retentionDialogBody({
  query,
  settings,
  value,
  error,
  pending,
  setValue,
  setValidationError,
}: {
  query: ReturnType<typeof useSettingsQuery>;
  settings: SettingsView | undefined;
  value: string;
  error: string | null;
  pending: boolean;
  setValue: (value: string) => void;
  setValidationError: (value: string | null) => void;
}) {
  return (
    <DialogBody>
      {query.isLoading ? <LoadingState variant="form" rows={2} /> : null}
      {query.isError ? (
        <ErrorState
          compact
          title="无法读取日志设置"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {settings ? (
        <RetentionFields
          value={value}
          error={error}
          disabled={pending}
          onChange={(next) => {
            setValue(next);
            setValidationError(null);
          }}
        />
      ) : null}
    </DialogBody>
  );
}

function RetentionSettingsForm({
  onCancel,
  onSaved,
}: {
  onCancel: () => void;
  onSaved?: () => void;
}) {
  const queryClient = useQueryClient();
  const settingsQuery = useSettingsQuery();
  const [value, setValue] = React.useState('');
  const [validationError, setValidationError] = React.useState<string | null>(null);
  const settings = settingsQuery.data?.data.settings;

  React.useEffect(() => {
    if (settings) setValue(settings.logRetentionDays ?? '');
  }, [settings]);

  const mutation = useMutation({
    mutationFn: (logRetentionDays: string) => api.saveSettings({ logRetentionDays }),
    onSuccess: async () => {
      toast.success('日志保留期已保存');
      await queryClient.invalidateQueries({ queryKey: queryKeys.settings });
      onSaved?.();
      onCancel();
    },
  });

  const submit = () => {
    const error = validateRetention(value);
    setValidationError(error);
    if (error) return;
    mutation.mutate(value.trim());
  };
  const mutationError = mutation.error ? errorMessage(mutation.error) : null;
  const error = validationError || mutationError;

  return (
    <>
      {retentionDialogBody({
        query: settingsQuery,
        settings,
        value,
        error,
        pending: mutation.isPending,
        setValue,
        setValidationError,
      })}
      <LogSettingsFooter
        error={mutationError}
        pending={mutation.isPending}
        submit={submit}
        onCancel={onCancel}
      />
    </>
  );
}

export function LogSettingsDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        className="sm:max-w-[460px]"
        data-testid="dialog-log-settings"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>日志设置</DialogTitle>
          <p className="text-meta text-muted">
            访问日志保留 {MIN_DAYS}–{MAX_DAYS} 天，留空等于默认 90 天。
          </p>
        </DialogHeader>
        {open ? (
          <RetentionSettingsForm onCancel={() => onOpenChange(false)} onSaved={onSaved} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
