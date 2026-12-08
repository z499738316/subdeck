import { Link2, Radio, Server } from 'lucide-react';
import type { MonitorType } from '../monitor-types';
import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  MONITOR_GROUP_MAX,
  MONITOR_NAME_MAX,
  MONITOR_TYPE_OPTIONS,
  type MonitorFormErrors,
  type MonitorFormValues,
} from './service-form-model';
import type { AssertionFormErrors, AssertionFormValues } from './service-assertion-model';
import { ServiceAssertionFields } from './service-assertion-fields';

const TYPE_ICON: Record<MonitorType, typeof Link2> = {
  http: Link2,
  tcp: Server,
  ping: Radio,
};

type UpdateField = <K extends keyof MonitorFormValues>(key: K, value: MonitorFormValues[K]) => void;

interface MonitorFieldsProps {
  values: MonitorFormValues;
  errors: MonitorFormErrors;
  copy: { label: string; placeholder: string; hint: string };
  update: UpdateField;
  onTypeChange: (type: MonitorType) => void;
  updateAssertions: (values: AssertionFormValues) => void;
  assertionErrors: AssertionFormErrors;
}

function TypeSelector({
  values,
  onTypeChange,
}: {
  values: MonitorFormValues;
  onTypeChange: (type: MonitorType) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-label font-medium text-text-soft">类型</span>
      <div
        role="radiogroup"
        aria-label="监控类型"
        className="grid grid-cols-1 gap-2 min-[720px]:grid-cols-3"
      >
        {MONITOR_TYPE_OPTIONS.map((option) => {
          const Icon = TYPE_ICON[option.value];
          const checked = values.type === option.value;
          return (
            <label
              key={option.value}
              className={cn(
                'flex cursor-pointer flex-col gap-0.5 rounded-sm border px-3 py-2 transition-colors',
                checked
                  ? 'border-accent bg-accent-soft'
                  : 'border-border-control bg-surface-sunken hover:bg-surface-hover',
              )}
            >
              <input
                type="radio"
                name="monitor-type"
                value={option.value}
                checked={checked}
                onChange={() => onTypeChange(option.value)}
                className="sr-only"
              />
              <span className="flex items-center gap-1.5 text-label font-semibold text-text">
                <Icon aria-hidden className="size-4" />
                {option.name}
              </span>
              <span className="text-hint text-dim">{option.desc}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function HttpTargetFields({
  values,
  errors,
  update,
}: {
  values: MonitorFormValues;
  errors: MonitorFormErrors;
  update: UpdateField;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
      <FormField label="方法" htmlFor="monitor-method">
        <NativeSelect
          id="monitor-method"
          value={values.method}
          onChange={(event) => update('method', event.target.value as 'GET' | 'HEAD')}
          data-testid="field-monitor-method"
        >
          <option value="GET">GET</option>
          <option value="HEAD">HEAD</option>
        </NativeSelect>
      </FormField>
      <FormField
        label="期望状态码"
        htmlFor="monitor-expected"
        hint="按跟随重定向后的最终状态码判断。"
        error={errors.expectedStatus}
      >
        <Input
          id="monitor-expected"
          inputMode="numeric"
          value={values.expectedStatus}
          onChange={(event) => update('expectedStatus', event.target.value)}
          data-testid="field-monitor-expected"
        />
      </FormField>
    </div>
  );
}

function IntervalFields({
  values,
  errors,
  update,
}: {
  values: MonitorFormValues;
  errors: MonitorFormErrors;
  update: UpdateField;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-3">
      <FormField label="间隔" htmlFor="monitor-interval">
        <NativeSelect
          id="monitor-interval"
          value={values.intervalSeconds}
          onChange={(event) => update('intervalSeconds', event.target.value)}
          data-testid="field-monitor-interval"
        >
          <option value="60">60 秒</option>
          <option value="120">120 秒</option>
          <option value="300">300 秒</option>
        </NativeSelect>
      </FormField>
      <FormField
        label="超时"
        htmlFor="monitor-timeout"
        hint="单次尝试上限。"
        error={errors.timeoutSeconds}
      >
        <Input
          id="monitor-timeout"
          inputMode="numeric"
          value={values.timeoutSeconds}
          onChange={(event) => update('timeoutSeconds', event.target.value)}
          data-testid="field-monitor-timeout"
        />
      </FormField>
      <FormField
        label="重试"
        htmlFor="monitor-retries"
        hint="每个周期最多重试次数。"
        error={errors.retries}
      >
        <Input
          id="monitor-retries"
          inputMode="numeric"
          value={values.retries}
          onChange={(event) => update('retries', event.target.value)}
          data-testid="field-monitor-retries"
        />
      </FormField>
    </div>
  );
}

function ToggleRow({
  id,
  label,
  hint,
  checked,
  testId,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  testId: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="text-label font-medium text-text-soft">{label}</div>
        <p className="text-hint text-dim">{hint}</p>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        aria-label={label}
        data-testid={testId}
      />
    </div>
  );
}

function NameField({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="名称"
      htmlFor="monitor-name"
      required
      counter={`${value.length} / ${MONITOR_NAME_MAX}`}
      hint="1–32 字符，实例内唯一。"
      error={error}
    >
      <Input
        id="monitor-name"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="例如：NAS 面板"
        data-testid="field-monitor-name"
      />
    </FormField>
  );
}

function IdentityFields({
  values,
  errors,
  copy,
  update,
}: {
  values: MonitorFormValues;
  errors: MonitorFormErrors;
  copy: MonitorFieldsProps['copy'];
  update: UpdateField;
}) {
  return (
    <>
      <NameField
        value={values.name}
        error={errors.name}
        onChange={(value) => update('name', value)}
      />

      <FormField
        label={copy.label}
        htmlFor="monitor-target"
        required
        hint={copy.hint}
        error={errors.target}
      >
        <Input
          id="monitor-target"
          value={values.target}
          onChange={(event) => update('target', event.target.value)}
          placeholder={copy.placeholder}
          className="font-mono"
          data-testid="field-monitor-target"
        />
      </FormField>

      <FormField
        label="分组"
        htmlFor="monitor-group"
        counter={`${values.group.length} / ${MONITOR_GROUP_MAX}`}
        hint="留空归入未分组。"
        error={errors.group}
      >
        <Input
          id="monitor-group"
          value={values.group}
          onChange={(event) => update('group', event.target.value)}
          placeholder="留空归入未分组"
          data-testid="field-monitor-group"
        />
      </FormField>
    </>
  );
}

/** 表单主体：类型三选一 + 按类型字段 + 间隔/超时/重试 + 开关（02-ui §6.13）。 */
export function ServiceMonitorFields({
  values,
  errors,
  copy,
  update,
  onTypeChange,
  updateAssertions,
  assertionErrors,
}: MonitorFieldsProps) {
  return (
    <>
      <TypeSelector values={values} onTypeChange={onTypeChange} />

      <IdentityFields values={values} errors={errors} copy={copy} update={update} />

      {values.type === 'http' ? (
        <>
          <HttpTargetFields values={values} errors={errors} update={update} />
          <ServiceAssertionFields
            values={values.assertions}
            errors={assertionErrors}
            method={values.method}
            update={updateAssertions}
          />
        </>
      ) : null}

      <IntervalFields values={values} errors={errors} update={update} />

      <ToggleRow
        id="monitor-notify"
        label="通知"
        hint="关闭后不发送该监控的离线/恢复通知。"
        checked={values.notifyEnabled}
        testId="field-monitor-notify"
        onChange={(checked) => update('notifyEnabled', checked)}
      />
      <ToggleRow
        id="monitor-enabled"
        label="启用"
        hint="关闭即暂停，保留历史。"
        checked={values.enabled}
        testId="field-monitor-enabled"
        onChange={(checked) => update('enabled', checked)}
      />
    </>
  );
}
