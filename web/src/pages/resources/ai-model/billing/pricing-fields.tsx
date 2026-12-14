/*
 * 受控价格字段组：模型抽屉与聚合价格配置共用。
 * 不绑定 RHF 字段名，只接收 value/onChange；校验错误由调用方传入。
 */
import { Input, NativeSelect } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { FormField } from '@/components/common/form-field';
import type { BillingUnit } from '../constants';
import type { PricingFieldKey, PricingFieldValues } from './pricing-values';
import { BILLING_MODES, BILLING_UNIT_MAP, billingUnitsFor, defaultUnitSize } from '../constants';

export interface PricingFieldsProps {
  values: PricingFieldValues;
  modelType: string;
  errors?: Partial<Record<PricingFieldKey, string>>;
  onChange: (patch: Partial<PricingFieldValues>) => void;
  disabled?: boolean;
  /** `cluster-pricing` / `drawer-pricing`。 */
  testIdPrefix: string;
}

function fieldTestId(prefix: string, key: PricingFieldKey): string {
  return `${prefix}-field-${key}`;
}

function PriceInput({
  prefix,
  field,
  label,
  hint,
  value,
  error,
  disabled,
  onChange,
}: {
  prefix: string;
  field: PricingFieldKey;
  label: string;
  hint?: string;
  value: string;
  error?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <FormField label={label} hint={hint} error={error}>
      <Input
        value={value}
        inputMode="decimal"
        placeholder="0"
        disabled={disabled}
        data-testid={fieldTestId(prefix, field)}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono text-meta"
      />
    </FormField>
  );
}

function ModePicker({ props }: { props: PricingFieldsProps }) {
  const { values, modelType, onChange, disabled, testIdPrefix } = props;
  const chat = modelType === 'chat';
  return (
    <FormField label="计费方式" error={props.errors?.mode}>
      <RadioGroup
        value={values.mode}
        onValueChange={(mode) => {
          const next = mode as PricingFieldValues['mode'];
          const patch: Partial<PricingFieldValues> = { mode: next };
          if (next === 'per_unit') {
            const units = billingUnitsFor(modelType);
            if (!units.includes(values.unit)) {
              const unit = units[0] ?? 'tokens';
              patch.unit = unit;
              patch.unitSize = String(defaultUnitSize(unit));
            }
          }
          onChange(patch);
        }}
        disabled={disabled}
        className="grid grid-cols-2 gap-1.5 xl:grid-cols-4"
        aria-label="计费方式"
        data-testid={`${testIdPrefix}-mode`}
      >
        {BILLING_MODES.map((mode) => (
          <label
            key={mode.value}
            htmlFor={`${testIdPrefix}-mode-${mode.value}`}
            className={
              mode.value === 'per_unit' && chat
                ? 'flex cursor-not-allowed items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5 opacity-60'
                : 'flex cursor-pointer items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5'
            }
          >
            <RadioGroupItem
              id={`${testIdPrefix}-mode-${mode.value}`}
              value={mode.value}
              className="mt-0.5"
              disabled={chat && mode.value === 'per_unit'}
              data-testid={`${testIdPrefix}-mode-${mode.value}`}
            />
            <span>
              <span className="block text-label font-medium text-text-soft">{mode.label}</span>
              <span className="block text-meta text-muted">
                {mode.value === 'per_unit' && chat ? '对话模型不支持按单位计费' : mode.hint}
              </span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </FormField>
  );
}

function UsageTokenFields(props: PricingFieldsProps) {
  const { values, onChange, disabled, testIdPrefix } = props;
  const errors = props.errors ?? {};
  return (
    <>
      <PriceInput
        prefix={testIdPrefix}
        field="input"
        label="输入价格"
        hint="元 / 百万 tokens"
        value={values.input}
        error={errors.input}
        disabled={disabled}
        onChange={(input) => onChange({ input })}
      />
      <PriceInput
        prefix={testIdPrefix}
        field="output"
        label="输出价格"
        hint="元 / 百万 tokens"
        value={values.output}
        error={errors.output}
        disabled={disabled}
        onChange={(output) => onChange({ output })}
      />
      <PriceInput
        prefix={testIdPrefix}
        field="cacheWrite"
        label="缓存写入价格"
        hint="元 / 百万 tokens"
        value={values.cacheWrite}
        error={errors.cacheWrite}
        disabled={disabled}
        onChange={(cacheWrite) => onChange({ cacheWrite })}
      />
      <PriceInput
        prefix={testIdPrefix}
        field="cacheRead"
        label="缓存读取价格"
        hint="元 / 百万 tokens"
        value={values.cacheRead}
        error={errors.cacheRead}
        disabled={disabled}
        onChange={(cacheRead) => onChange({ cacheRead })}
      />
    </>
  );
}

function UsageExtraFields(props: PricingFieldsProps) {
  const { values, onChange, disabled, testIdPrefix } = props;
  const errors = props.errors ?? {};
  return (
    <>
      <PriceInput
        prefix={testIdPrefix}
        field="request"
        label="每次附加费"
        hint="元 / 次，可留空"
        value={values.request}
        error={errors.request}
        disabled={disabled}
        onChange={(request) => onChange({ request })}
      />
      <PriceInput
        prefix={testIdPrefix}
        field="multiplier"
        label="倍率"
        hint="0–100，默认 1"
        value={values.multiplier}
        error={errors.multiplier}
        disabled={disabled}
        onChange={(multiplier) => onChange({ multiplier })}
      />
    </>
  );
}

function UsageFields(props: PricingFieldsProps) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <UsageTokenFields {...props} />
      <UsageExtraFields {...props} />
    </div>
  );
}

function PerRequestFields(props: PricingFieldsProps) {
  const { values, onChange, disabled, testIdPrefix } = props;
  const errors = props.errors ?? {};
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <PriceInput
        prefix={testIdPrefix}
        field="request"
        label="每次价格"
        hint="元 / 次"
        value={values.request}
        error={errors.request}
        disabled={disabled}
        onChange={(request) => onChange({ request })}
      />
      <PriceInput
        prefix={testIdPrefix}
        field="multiplier"
        label="倍率"
        hint="0–100，默认 1"
        value={values.multiplier}
        error={errors.multiplier}
        disabled={disabled}
        onChange={(multiplier) => onChange({ multiplier })}
      />
    </div>
  );
}

function PerUnitFields(props: PricingFieldsProps) {
  const { values, modelType, onChange, disabled, testIdPrefix } = props;
  const errors = props.errors ?? {};
  const units = billingUnitsFor(modelType);
  const unitInfo = BILLING_UNIT_MAP[values.unit];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <FormField label="计费单位" error={errors.unit}>
        <NativeSelect
          value={values.unit}
          disabled={disabled}
          data-testid={fieldTestId(testIdPrefix, 'unit')}
          onChange={(event) => {
            const unit = event.target.value as BillingUnit;
            onChange({ unit, unitSize: String(defaultUnitSize(unit)) });
          }}
        >
          {units.map((unit) => (
            <option key={unit} value={unit}>
              {BILLING_UNIT_MAP[unit]?.label ?? unit}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="单位数量" hint={unitInfo?.hint} error={errors.unitSize}>
        <Input
          value={values.unitSize}
          inputMode="numeric"
          disabled={disabled}
          data-testid={fieldTestId(testIdPrefix, 'unitSize')}
          onChange={(event) => onChange({ unitSize: event.target.value })}
          className="font-mono text-meta"
        />
      </FormField>
      <PriceInput
        prefix={testIdPrefix}
        field="unitPrice"
        label="单位价格"
        hint="元 / 单位数量"
        value={values.unitPrice}
        error={errors.unitPrice}
        disabled={disabled}
        onChange={(unitPrice) => onChange({ unitPrice })}
      />
      <PriceInput
        prefix={testIdPrefix}
        field="multiplier"
        label="倍率"
        hint="0–100，默认 1"
        value={values.multiplier}
        error={errors.multiplier}
        disabled={disabled}
        onChange={(multiplier) => onChange({ multiplier })}
      />
    </div>
  );
}

function ExpressionFields(props: PricingFieldsProps) {
  const { values, onChange, disabled, testIdPrefix } = props;
  return (
    <FormField
      label="计费表达式"
      hint="变量/函数见下方试算区；保存时由服务端校验语法与安全"
      error={props.errors?.expression}
    >
      <textarea
        value={values.expression}
        rows={3}
        spellCheck={false}
        disabled={disabled}
        data-testid={fieldTestId(testIdPrefix, 'expression')}
        onChange={(event) => onChange({ expression: event.target.value })}
        className="w-full rounded-sm border border-border-control bg-surface px-2.5 py-2 font-mono text-meta text-text"
      />
    </FormField>
  );
}

export function PricingFields(props: PricingFieldsProps) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ModePicker props={props} />
      {props.values.mode === 'usage' ? <UsageFields {...props} /> : null}
      {props.values.mode === 'per_request' ? <PerRequestFields {...props} /> : null}
      {props.values.mode === 'per_unit' ? <PerUnitFields {...props} /> : null}
      {props.values.mode === 'expression' ? <ExpressionFields {...props} /> : null}
    </div>
  );
}
