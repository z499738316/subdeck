import { useController, type Control } from 'react-hook-form';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import {
  CAPABILITIES,
  CAPABILITY_GROUPS,
  isCapabilityAllowed,
  isCapabilityDisabledReason,
} from './constants';
import type { AiModelFormValues } from './schema';

export function CapabilityPicker({
  control,
  modelType,
}: {
  control: Control<AiModelFormValues>;
  modelType: string;
}) {
  const { field, fieldState } = useController({ name: 'capabilities', control });
  const selected = new Set(field.value ?? []);

  const toggle = (capability: string, checked: boolean) => {
    const next = checked
      ? [...selected, capability]
      : [...selected].filter((item) => item !== capability);
    field.onChange([...new Set(next)]);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-label font-medium text-text-soft">模型能力</span>
        <span className="font-mono text-meta text-muted">
          已选 {selected.size} / {CAPABILITIES.length}
        </span>
      </div>
      {CAPABILITY_GROUPS.map((group) => (
        <div key={group.key} className="flex flex-col gap-1.5">
          <span className="eyebrow">{group.label}</span>
          <div className="flex flex-wrap gap-1.5">
            {CAPABILITIES.filter((capability) => capability.group === group.key).map(
              (capability) => {
                const allowed = isCapabilityAllowed(modelType, capability.value);
                const checked = selected.has(capability.value);
                const id = `capability-${capability.value}`;
                const reason = isCapabilityDisabledReason(modelType, capability.value);
                return (
                  <div
                    key={capability.value}
                    title={allowed ? capability.description : reason}
                    className={cn(
                      'flex min-h-10 items-center gap-2 rounded-sm border px-2.5 py-1.5',
                      checked && allowed
                        ? 'border-accent-border bg-accent-soft'
                        : 'border-border bg-surface-sunken',
                      !allowed && 'opacity-60',
                    )}
                  >
                    <Checkbox
                      id={id}
                      checked={checked}
                      disabled={!allowed}
                      onCheckedChange={(value) => toggle(capability.value, value === true)}
                      aria-describedby={allowed ? undefined : `${id}-reason`}
                    />
                    <Label htmlFor={id} className="cursor-pointer text-label text-text-soft">
                      {capability.label}
                    </Label>
                    {!allowed ? (
                      <span id={`${id}-reason`} className="sr-only">
                        {reason}
                      </span>
                    ) : null}
                    {!allowed ? <span className="text-meta text-dim">不支持</span> : null}
                  </div>
                );
              },
            )}
          </div>
        </div>
      ))}
      {fieldState.error ? (
        <p role="alert" className="text-meta text-danger">
          {fieldState.error.message}
        </p>
      ) : null}
    </div>
  );
}
