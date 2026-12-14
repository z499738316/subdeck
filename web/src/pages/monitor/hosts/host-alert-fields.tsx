import { useId } from 'react';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  HOST_ALERT_RANGE,
  formatAlertLoad,
  type HostAlertErrors,
  type HostAlertValues,
} from './host-alert-model';

/*
 * 主机编辑「资源告警」分区（4.5.0）：开关 + 4 个阈值 + 连续满足时长。
 * 开关默认关闭；关闭时输入禁用但保留上次值；单位写在 label 里，
 * 390px 单列、≥720 两列；不套卡片、不加图标。
 */
function alertInputProps(disabled: boolean, testId: string) {
  return { 'data-testid': testId, disabled, type: 'number' as const, className: 'max-w-[160px]' };
}

function PctField({
  label,
  testId,
  value,
  error,
  disabled,
  onChange,
}: {
  label: string;
  testId: string;
  value: string;
  error: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <FormField label={label} error={error}>
      <Input
        {...alertInputProps(disabled, testId)}
        inputMode="numeric"
        min={HOST_ALERT_RANGE.pctMin}
        max={HOST_ALERT_RANGE.pctMax}
        step={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function LoadField({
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
    <FormField label="每核负载（1 分钟）" error={error} hint="缺少 CPU 核心数时不判定。">
      <Input
        {...alertInputProps(disabled, 'field-host-alert-load')}
        inputMode="decimal"
        min={HOST_ALERT_RANGE.loadMin}
        max={HOST_ALERT_RANGE.loadMax}
        step={0.1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={(event) => onChange(formatAlertLoad(event.target.value))}
      />
    </FormField>
  );
}

function DurationField({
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
    <FormField label="连续满足时长（分钟）" error={error}>
      <Input
        {...alertInputProps(disabled, 'field-host-alert-duration')}
        inputMode="numeric"
        min={HOST_ALERT_RANGE.durationMin}
        max={HOST_ALERT_RANGE.durationMax}
        step={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function AlertHeader({
  name,
  enabled,
  saving,
  titleId,
  descriptionId,
  offHintId,
  onToggle,
}: {
  name: string;
  enabled: boolean;
  saving: boolean;
  titleId: string;
  descriptionId: string;
  offHintId: string;
  onToggle: (checked: boolean) => void;
}) {
  const label = name.trim() || '该主机';
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <h3 id={titleId} className="text-label font-semibold text-text-soft">
          资源告警
        </h3>
        <p id={descriptionId} className="mt-1 text-hint text-dim">
          连续超阈值才提醒；开启后重新计时。
        </p>
      </div>
      <Switch
        data-testid="field-host-alert-enabled"
        checked={enabled}
        disabled={saving}
        aria-label={`资源告警：${label}`}
        aria-describedby={enabled ? descriptionId : `${descriptionId} ${offHintId}`}
        onCheckedChange={onToggle}
      />
    </div>
  );
}

function AlertFields({
  values,
  errors,
  disabled,
  onChange,
}: {
  values: HostAlertValues;
  errors: HostAlertErrors;
  disabled: boolean;
  onChange: (patch: Partial<HostAlertValues>) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <PctField
        label="CPU 使用率（%）"
        testId="field-host-alert-cpu"
        value={values.alertCpuPct}
        error={errors.alertCpuPct}
        disabled={disabled}
        onChange={(alertCpuPct) => onChange({ alertCpuPct })}
      />
      <PctField
        label="内存使用率（%）"
        testId="field-host-alert-memory"
        value={values.alertMemoryPct}
        error={errors.alertMemoryPct}
        disabled={disabled}
        onChange={(alertMemoryPct) => onChange({ alertMemoryPct })}
      />
      <PctField
        label="磁盘使用率（%）"
        testId="field-host-alert-disk"
        value={values.alertDiskPct}
        error={errors.alertDiskPct}
        disabled={disabled}
        onChange={(alertDiskPct) => onChange({ alertDiskPct })}
      />
      <LoadField
        value={values.alertLoadPerCore}
        error={errors.alertLoadPerCore}
        disabled={disabled}
        onChange={(alertLoadPerCore) => onChange({ alertLoadPerCore })}
      />
      <DurationField
        value={values.alertDurationMinutes}
        error={errors.alertDurationMinutes}
        disabled={disabled}
        onChange={(alertDurationMinutes) => onChange({ alertDurationMinutes })}
      />
    </div>
  );
}

export function HostAlertSection({
  name,
  values,
  errors,
  saving,
  onChange,
}: {
  name: string;
  values: HostAlertValues;
  errors: HostAlertErrors;
  saving: boolean;
  onChange: (patch: Partial<HostAlertValues>) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const offHintId = useId();
  return (
    <section
      role="group"
      aria-labelledby={titleId}
      data-testid="host-form-alert"
      data-state={values.alertEnabled ? 'on' : 'off'}
      className="flex flex-col gap-3 border-t border-border-soft pt-3"
    >
      <AlertHeader
        name={name}
        enabled={values.alertEnabled}
        saving={saving}
        titleId={titleId}
        descriptionId={descriptionId}
        offHintId={offHintId}
        onToggle={(alertEnabled) => onChange({ alertEnabled })}
      />
      {values.alertEnabled ? null : (
        <p id={offHintId} className="text-hint text-dim">
          开启后可编辑；关闭时保留上次值。
        </p>
      )}
      <AlertFields
        values={values}
        errors={errors}
        disabled={!values.alertEnabled || saving}
        onChange={onChange}
      />
    </section>
  );
}
