import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import type { AiModelEditor } from '../use-ai-model-editor';

export function PerRequestPricingFields({ editor }: { editor: AiModelEditor }) {
  const errors = editor.form.formState.errors;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <FormField label="每次价格" hint="元 / 次，0 表示免费" error={errors.pricingRequest?.message}>
        <Input
          {...editor.form.register('pricingRequest')}
          data-testid="field-pricingRequest"
          inputMode="decimal"
          placeholder="0"
          className="font-mono text-meta"
        />
      </FormField>
      <FormField label="倍率" hint="0–100，默认 1" error={errors.pricingMultiplier?.message}>
        <Input
          {...editor.form.register('pricingMultiplier')}
          data-testid="field-pricingMultiplier"
          inputMode="decimal"
          placeholder="1"
          className="font-mono text-meta"
        />
      </FormField>
    </div>
  );
}
