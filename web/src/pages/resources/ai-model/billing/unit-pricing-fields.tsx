import { Controller } from 'react-hook-form';
import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { BILLING_UNIT_MAP, billingUnitsFor, defaultUnitSize, type BillingUnit } from '../constants';
import type { AiModelEditor } from '../use-ai-model-editor';

function pricingUnitField({
  form,
  units,
  error,
}: {
  form: AiModelEditor['form'];
  units: readonly BillingUnit[];
  error?: string;
}) {
  return (
    <FormField label="计费单位" error={error}>
      <Controller
        control={form.control}
        name="pricingUnit"
        render={({ field }) => (
          <NativeSelect
            {...field}
            data-testid="field-pricingUnit"
            onChange={(event) => {
              const unit = event.target.value as BillingUnit;
              field.onChange(unit);
              form.setValue('pricingUnitSize', String(defaultUnitSize(unit)), {
                shouldDirty: true,
                shouldValidate: true,
              });
            }}
          >
            {units.map((unit) => (
              <option key={unit} value={unit}>
                {BILLING_UNIT_MAP[unit]?.label ?? unit}
              </option>
            ))}
          </NativeSelect>
        )}
      />
    </FormField>
  );
}

export function UnitPricingFields({ editor }: { editor: AiModelEditor }) {
  const { form, values } = editor;
  const errors = form.formState.errors;
  const units = billingUnitsFor(values.modelType);
  const unitInfo = BILLING_UNIT_MAP[values.pricingUnit];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {pricingUnitField({ form, units, error: errors.pricingUnit?.message })}
      <FormField label="单位数量" hint={unitInfo?.hint} error={errors.pricingUnitSize?.message}>
        <Input
          {...form.register('pricingUnitSize')}
          data-testid="field-pricingUnitSize"
          inputMode="numeric"
          className="font-mono text-meta"
        />
      </FormField>
      <FormField label="单位价格" hint="元 / 单位数量" error={errors.pricingUnitPrice?.message}>
        <Input
          {...form.register('pricingUnitPrice')}
          data-testid="field-pricingUnitPrice"
          inputMode="decimal"
          placeholder="0"
          className="font-mono text-meta"
        />
      </FormField>
      <FormField label="倍率" hint="0–100，默认 1" error={errors.pricingMultiplier?.message}>
        <Input
          {...form.register('pricingMultiplier')}
          data-testid="field-pricingMultiplier"
          inputMode="decimal"
          placeholder="1"
          className="font-mono text-meta"
        />
      </FormField>
    </div>
  );
}
