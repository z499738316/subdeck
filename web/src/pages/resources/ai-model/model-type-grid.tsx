import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';
import type { AiModelTypeValue } from './constants';
import { MODEL_TYPES } from './constants';

export function ModelTypeGrid({
  value,
  onChange,
}: {
  value: AiModelTypeValue;
  onChange: (value: AiModelTypeValue) => void;
}) {
  return (
    <RadioGroup
      value={value}
      onValueChange={(next) => onChange(next as AiModelTypeValue)}
      className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4"
      aria-label="模型类型"
      data-testid="field-model-type"
    >
      {MODEL_TYPES.map((info) => {
        const id = `model-type-${info.value}`;
        const active = value === info.value;
        return (
          <label
            key={info.value}
            htmlFor={id}
            data-testid={`model-type-${info.value}`}
            className={cn(
              'flex cursor-pointer flex-col gap-1 rounded-sm border bg-surface-sunken p-3 transition-colors',
              active
                ? 'border-accent-border bg-accent-soft text-text'
                : 'border-border text-text-soft hover:border-border-control-hover hover:bg-surface-hover',
            )}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="text-label font-semibold">{info.label}</span>
              <RadioGroupItem id={id} value={info.value} aria-label={info.label} />
            </span>
            <span className="text-meta text-muted">{info.description}</span>
            <span className="font-mono text-meta text-dim">
              {info.capabilities.length} 项能力 · {info.defaultUnit}
            </span>
          </label>
        );
      })}
    </RadioGroup>
  );
}
