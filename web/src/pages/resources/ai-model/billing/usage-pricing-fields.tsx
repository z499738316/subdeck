import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import type { AiModelEditor } from '../use-ai-model-editor';

const PRICE_FIELDS = [
  { name: 'pricingInput', label: '输入价格', hint: '元 / 百万 tokens' },
  { name: 'pricingOutput', label: '输出价格', hint: '元 / 百万 tokens' },
  { name: 'pricingCacheWrite', label: '缓存写入价格', hint: '元 / 百万 tokens' },
  { name: 'pricingCacheRead', label: '缓存读取价格', hint: '元 / 百万 tokens' },
] as const;

export function UsagePricingFields({ editor }: { editor: AiModelEditor }) {
  const { form } = editor;
  const errors = form.formState.errors;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {PRICE_FIELDS.map((field) => (
        <FormField
          key={field.name}
          label={field.label}
          hint={field.hint}
          error={errors[field.name]?.message}
        >
          <Input
            {...form.register(field.name)}
            data-testid={`field-${field.name}`}
            type="text"
            inputMode="decimal"
            placeholder="0"
            className="font-mono text-meta"
          />
        </FormField>
      ))}
      <FormField label="每次附加费" hint="元 / 次，可留空" error={errors.pricingRequest?.message}>
        <Input
          {...form.register('pricingRequest')}
          data-testid="field-pricingRequest"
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
