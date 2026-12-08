import * as React from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { SectionPanel } from '@/components/common/section-panel';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/lib/toast';
import {
  formDirty,
  formOf,
  toSamplingUpdate,
  validateSamplingField,
  type SamplingConfig,
  type SamplingField,
  type SamplingFormValues,
} from './ai-sampling-model';
import { useClearSampling } from './ai-sampling-queries';

const FIELDS: { key: SamplingField; label: string; unit: string; hint: string }[] = [
  { key: 'ratioPercent', label: '采样比例', unit: '%', hint: '1–100%；按请求随机采样。' },
  { key: 'maxPerHour', label: '每小时上限', unit: '条', hint: '1–1000 条；按自然小时。' },
  { key: 'retentionHours', label: '保留期', unit: '小时', hint: '1–72 小时；到期自动清理。' },
];

type Errors = Partial<Record<SamplingField, string | null>>;

function errorsOf(form: SamplingFormValues): Errors {
  return {
    ratioPercent: validateSamplingField('ratioPercent', form.ratioPercent),
    maxPerHour: validateSamplingField('maxPerHour', form.maxPerHour),
    retentionHours: validateSamplingField('retentionHours', form.retentionHours),
  };
}

function ToggleRow({
  saved,
  pending,
  error,
  onToggle,
}: {
  saved: SamplingConfig;
  pending: boolean;
  error: string;
  onToggle: (enabled: boolean) => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-label font-semibold text-text">记录请求摘要</div>
          <p className="text-meta text-muted">
            {saved.enabled
              ? '按比例记录脱敏摘要；不含正文、工具参数与密钥。'
              : '默认关闭，不会记录请求摘要。'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {pending ? (
            <span role="status" className="text-meta text-muted">
              保存中…
            </span>
          ) : null}
          <Switch
            checked={saved.enabled}
            disabled={pending}
            aria-label="记录请求摘要"
            onCheckedChange={onToggle}
          />
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}

function NumberFields({
  form,
  errors,
  disabled,
  onChange,
}: {
  form: SamplingFormValues;
  errors: Errors;
  disabled: boolean;
  onChange: (key: SamplingField, value: string) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {FIELDS.map((field) => (
        <FormField
          key={field.key}
          label={field.label}
          hint={`${field.hint}（单位：${field.unit}）`}
          error={errors[field.key] || undefined}
        >
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={field.key === 'ratioPercent' ? 100 : field.key === 'maxPerHour' ? 1000 : 72}
            step={1}
            value={form[field.key]}
            disabled={disabled}
            onChange={(event) => onChange(field.key, event.target.value)}
          />
        </FormField>
      ))}
    </div>
  );
}

function SaveRow({
  enabled,
  dirty,
  pending,
  error,
  onSave,
}: {
  enabled: boolean;
  dirty: boolean;
  pending: boolean;
  error: string;
  onSave: () => void;
}) {
  return (
    <>
      {error ? (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          size="md"
          loading={pending}
          disabled={!enabled || !dirty || pending}
          onClick={onSave}
        >
          保存
        </Button>
        {dirty && enabled ? (
          <span role="status" className="text-meta text-muted">
            有未保存的修改，保存后生效。
          </span>
        ) : null}
      </div>
    </>
  );
}

function DangerZone() {
  const [open, setOpen] = React.useState(false);
  const clear = useClearSampling();
  const confirm = async () => {
    try {
      const result = await clear.mutateAsync();
      toast.success('采样数据清空', `已删除 ${result.data.deleted} 条采样记录`);
      setOpen(false);
    } catch {
      /* 错误由对话框内 error 展示 */
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-soft pt-4">
        <Button
          variant="danger-outline"
          size="md"
          onClick={() => setOpen(true)}
          className="min-h-11"
        >
          清空采样数据
        </Button>
        <p className="text-hint text-dim">
          只删除采样记录，不影响访问日志、用量与预算。采样配置与样本仅对管理员会话开放；修改与清空写入审计，不含样本内容。
        </p>
      </div>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="清空采样数据？"
        description="只删除采样记录，不影响访问日志、用量与预算；清空后按当前设置继续采样。"
        confirmLabel="清空"
        tone="danger"
        loading={clear.isPending}
        error={clear.isError ? '清空失败，请重试' : undefined}
        onConfirm={() => void confirm()}
      />
    </>
  );
}

function useCardForm(config: SamplingConfig) {
  const [form, setForm] = React.useState<SamplingFormValues>(() => formOf(config));
  const [errors, setErrors] = React.useState<Errors>({});
  React.useEffect(() => {
    setForm(formOf(config));
    setErrors({});
  }, [config]);
  const change = (key: SamplingField, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: validateSamplingField(key, value) }));
  };
  return { form, errors, change, dirty: formDirty(config, form) };
}

function CardBody({
  config,
  togglePending,
  savePending,
  toggleError,
  saveError,
  onToggle,
  onSave,
}: {
  config: SamplingConfig;
  togglePending: boolean;
  savePending: boolean;
  toggleError: string;
  saveError: string;
  onToggle: (enabled: boolean) => void;
  onSave: (values: SamplingFormValues) => Promise<boolean>;
}) {
  const { form, errors, change, dirty } = useCardForm(config);
  const submit = async () => {
    const next = errorsOf(form);
    if (Object.values(next).some(Boolean)) return;
    if (!toSamplingUpdate(config.enabled, form)) return;
    await onSave(form);
  };
  return (
    <div className="flex flex-col gap-4">
      <ToggleRow saved={config} pending={togglePending} error={toggleError} onToggle={onToggle} />
      <NumberFields
        form={form}
        errors={errors}
        disabled={!config.enabled || savePending}
        onChange={change}
      />
      <p className="text-hint text-dim">样本总量上限 20,000 条，超出按最旧删除。</p>
      {!config.enabled ? (
        <p className="text-hint text-dim">采样关闭时保留数值，开启并保存后生效。</p>
      ) : null}
      <SaveRow
        enabled={config.enabled}
        dirty={dirty}
        pending={savePending}
        error={saveError}
        onSave={() => void submit()}
      />
      <DangerZone />
    </div>
  );
}

export function SamplingConfigCard(props: {
  config: SamplingConfig;
  togglePending: boolean;
  savePending: boolean;
  toggleError: string;
  saveError: string;
  onToggle: (enabled: boolean) => void;
  onSave: (values: SamplingFormValues) => Promise<boolean>;
}) {
  const { config } = props;
  return (
    <SectionPanel
      title="采样配置"
      meta={`${config.enabled ? '开启' : '关闭'} · ${config.ratioPercent}% · 每小时 ${config.maxPerHour} 条 · 保留 ${config.retentionHours} 小时`}
      actions={<span className="text-meta text-muted">{config.enabled ? '开启' : '关闭'}</span>}
      data-testid="sampling-config"
    >
      <CardBody {...props} />
    </SectionPanel>
  );
}
