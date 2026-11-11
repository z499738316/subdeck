import { Controller } from 'react-hook-form';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { BILLING_MODES, billingUnitsFor, defaultUnitSize } from '../constants';
import { pricingZeroTransitions } from '../form-mapping';
import { usePricingPreview } from '../use-pricing-preview';
import type { AiModelEditor } from '../use-ai-model-editor';
import { ExpressionPricingFields } from '../billing/expression-pricing-fields';
import { PerRequestPricingFields } from '../billing/per-request-pricing-fields';
import { PricingPreviewPanel } from '../billing/pricing-preview-panel';
import { UnitPricingFields } from '../billing/unit-pricing-fields';
import { UsagePricingFields } from '../billing/usage-pricing-fields';

function BillingModePicker({ editor, disabled }: { editor: AiModelEditor; disabled: boolean }) {
  const { form, values } = editor;
  return (
    <FormField label="计费方式" error={form.formState.errors.pricingMode?.message}>
      <Controller
        control={form.control}
        name="pricingMode"
        render={({ field }) => (
          <RadioGroup
            value={field.value}
            onValueChange={(mode) => {
              const next = mode as AiModelEditor['values']['pricingMode'];
              field.onChange(next);
              if (
                next === 'per_unit' &&
                !billingUnitsFor(values.modelType).includes(values.pricingUnit)
              ) {
                const unit = billingUnitsFor(values.modelType)[0] ?? 'tokens';
                form.setValue('pricingUnit', unit, { shouldDirty: true });
                form.setValue('pricingUnitSize', String(defaultUnitSize(unit)), {
                  shouldDirty: true,
                });
              }
            }}
            disabled={disabled}
            className="grid grid-cols-2 gap-1.5 xl:grid-cols-4"
            aria-label="计费方式"
            data-testid="field-pricingMode"
          >
            {BILLING_MODES.map((mode) => (
              <label
                key={mode.value}
                htmlFor={`pricing-mode-${mode.value}`}
                className="flex cursor-pointer items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
              >
                <RadioGroupItem
                  id={`pricing-mode-${mode.value}`}
                  value={mode.value}
                  className="mt-0.5"
                />
                <span>
                  <span className="block text-label font-medium text-text-soft">{mode.label}</span>
                  <span className="block text-meta text-muted">{mode.hint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        )}
      />
    </FormField>
  );
}

function BillingFields({ editor, disabled }: { editor: AiModelEditor; disabled: boolean }) {
  const mode = editor.values.pricingMode;
  return (
    <fieldset disabled={disabled} className={disabled ? 'min-w-0 opacity-60' : 'min-w-0'}>
      <div className="flex flex-col gap-3">
        <BillingModePicker editor={editor} disabled={disabled} />
        {mode === 'usage' ? <UsagePricingFields editor={editor} /> : null}
        {mode === 'per_request' ? <PerRequestPricingFields editor={editor} /> : null}
        {mode === 'per_unit' ? <UnitPricingFields editor={editor} /> : null}
        {mode === 'expression' ? <ExpressionPricingFields editor={editor} /> : null}
      </div>
    </fieldset>
  );
}

export function BillingSection({ editor }: { editor: AiModelEditor }) {
  const preview = usePricingPreview(editor.values);
  const zeroFields = pricingZeroTransitions(editor.values, editor.resource.ai);
  return (
    <SectionPanel
      title="计费"
      meta="4 种模式 · 关闭后字段禁用但保留值"
      data-testid="section-billing"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
          <div>
            <Label
              htmlFor="field-pricingConfigured"
              className="text-label font-medium text-text-soft"
            >
              启用计费
            </Label>
            <p className="mt-0.5 text-meta text-muted">
              关闭后网关按未配置计费处理，已填价格仍保留在配置中。
            </p>
          </div>
          <Controller
            control={editor.form.control}
            name="pricingConfigured"
            render={({ field }) => (
              <Switch
                id="field-pricingConfigured"
                checked={field.value}
                onCheckedChange={field.onChange}
                data-testid="field-pricingConfigured"
              />
            )}
          />
        </div>
        <BillingFields editor={editor} disabled={!editor.values.pricingConfigured} />
        <PricingPreviewPanel editor={editor} preview={preview} />
        {zeroFields.length ? (
          <p
            role="alert"
            className="rounded-sm border border-warn/40 bg-warn-soft px-2.5 py-2 text-meta text-warn"
          >
            保存后以下价格将从非 0 变为 0，请确认：{zeroFields.join('、')}
          </p>
        ) : null}
      </div>
    </SectionPanel>
  );
}
