import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { SettingsView } from '@/lib/contracts/generated';
import { RETENTION_DEFAULTS, retentionSchema, type RetentionValues } from './retention-model';
import { useRetentionSave, type RetentionFeedback, type RetentionNote } from './use-retention-save';

function RetentionFields({ form }: { form: UseFormReturn<RetentionValues> }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="每资源保留版本数"
        htmlFor="retention-count"
        hint="10–200 的整数，默认 50。"
        error={form.formState.errors.count?.message}
      >
        <Input
          id="retention-count"
          data-testid="field-retention-count"
          type="number"
          inputMode="numeric"
          min={10}
          max={200}
          step={1}
          {...form.register('count')}
        />
      </FormField>
      <FormField
        label="保留天数"
        htmlFor="retention-days"
        hint="30–365 的整数，默认 180。"
        error={form.formState.errors.days?.message}
      >
        <Input
          id="retention-days"
          data-testid="field-retention-days"
          type="number"
          inputMode="numeric"
          min={30}
          max={365}
          step={1}
          {...form.register('days')}
        />
      </FormField>
    </div>
  );
}

function RetentionActions({ saving, onReset }: { saving: boolean; onReset: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onReset}
        data-testid="action-reset-retention"
      >
        恢复默认
      </Button>
      <Button
        type="submit"
        variant="primary"
        size="lg"
        loading={saving}
        data-testid="action-save-retention"
      >
        保存
      </Button>
    </div>
  );
}

function CleanupFailedNotice({
  error,
  retrying,
  onRetry,
}: {
  error: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-text-soft"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
        <div className="min-w-0">
          <div className="text-body font-semibold text-text">保留策略保存成功，旧版本清理失败</div>
          <p className="mt-0.5">
            {error.replace(/[。.]$/, '')}。可点「重试清理」，或等下次定时清理。
          </p>
        </div>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={retrying}
        loadingLabel="清理中…"
        className="max-md:w-full"
        data-testid="action-retry-retention-cleanup"
        onClick={onRetry}
      >
        重试清理
      </Button>
    </div>
  );
}

function RetentionFeedbackView({
  feedback,
  retrying,
  onRetry,
}: {
  feedback: RetentionFeedback;
  retrying: boolean;
  onRetry: () => void;
}) {
  if (!feedback) return null;
  if (feedback.kind === 'cleanup_failed') {
    return <CleanupFailedNotice error={feedback.error} retrying={retrying} onRetry={onRetry} />;
  }
  const note: NonNullable<RetentionNote> = feedback;
  return (
    <p
      role={note.tone === 'error' ? 'alert' : 'status'}
      className={
        note.tone === 'error'
          ? 'text-meta text-danger'
          : note.tone === 'success'
            ? 'text-meta text-success'
            : 'text-meta text-muted'
      }
    >
      {note.text}
    </p>
  );
}

export function RetentionPanel({ settings }: { settings: SettingsView }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<RetentionFeedback>(null);
  const form = useForm<RetentionValues>({
    resolver: zodResolver(retentionSchema),
    defaultValues: {
      count: String(settings.versionRetentionCount ?? RETENTION_DEFAULTS.count),
      days: String(settings.versionRetentionDays ?? RETENTION_DEFAULTS.days),
    },
  });
  const { submit, persist, resetDefaults, retryCleanup } = useRetentionSave({
    form,
    settings,
    setConfirmOpen,
    setSaving,
    setFeedback,
  });

  return (
    <SectionPanel title="版本历史" meta="每资源与聚合版本保留策略" data-testid="panel-retention">
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <RetentionFields form={form} />
        <RetentionActions saving={saving} onReset={resetDefaults} />
        <RetentionFeedbackView feedback={feedback} retrying={saving} onRetry={retryCleanup} />
      </form>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="保存保留策略"
        description="保存后立即按新策略清理一次旧版本；超出保留数量或天数的版本会被删除且无法恢复（每个资源与聚合至少保留最新 1 个版本）。继续保存？"
        confirmLabel="保存并清理"
        tone="danger"
        loading={saving}
        onConfirm={() => {
          const values = form.getValues();
          void persist(Number(values.count), Number(values.days));
        }}
      />
    </SectionPanel>
  );
}
