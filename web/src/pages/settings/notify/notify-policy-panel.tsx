import { zodResolver } from '@hookform/resolvers/zod';
import { BookOpen } from 'lucide-react';
import { useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  FIXED_NOTIFICATION_RULES,
  notifyPolicySchema,
  type NotifyPolicyValues,
} from './notify-policy-model';
import { useNotifyPolicySubmit, type NotifyPolicyNote } from './use-notify-policy-save';

function FixedRules() {
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
      <p className="text-label font-semibold text-text">固定限制</p>
      <ul className="mt-1 flex list-disc flex-col gap-1 pl-4 text-meta text-muted">
        {FIXED_NOTIFICATION_RULES.map((rule) => (
          <li key={rule} className="break-words">
            {rule}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NotifyPolicyActions({ saving }: { saving: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button asChild variant="ghost" size="sm">
        <Link to="/booksources" data-testid="action-open-book-checks">
          <BookOpen aria-hidden className="size-3.5" />
          书源体检设置
        </Link>
      </Button>
      <Button
        type="submit"
        variant="primary"
        size="lg"
        loading={saving}
        loadingLabel="保存中…"
        data-testid="action-save-notify-policy"
      >
        保存通知设置
      </Button>
    </div>
  );
}

function PolicyNumberField({
  form,
  field,
  id,
  label,
  hint,
  min,
  max,
  unit,
}: {
  form: UseFormReturn<NotifyPolicyValues>;
  field: 'dedupe' | 'aggregateDays' | 'resourceCooldown';
  id: string;
  label: string;
  hint: string;
  min: number;
  max: number;
  unit: string;
}) {
  return (
    <FormField label={label} htmlFor={id} hint={hint} error={form.formState.errors[field]?.message}>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          data-testid={`field-notify-${field === 'dedupe' ? 'dedupe' : field === 'aggregateDays' ? 'aggregate-days' : 'resource-cooldown'}`}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          className="max-w-[160px]"
          {...form.register(field)}
        />
        <span className="text-meta text-muted">{unit}</span>
      </div>
    </FormField>
  );
}

const POLICY_FIELDS = [
  {
    field: 'dedupe',
    id: 'notify-dedupe',
    label: '去重窗口',
    hint: '范围 1–60 分钟，默认 10 分钟。',
    min: 1,
    max: 60,
    unit: '分钟',
  },
  {
    field: 'aggregateDays',
    id: 'notify-aggregate-days',
    label: '聚合到期提醒',
    hint: '提前提醒天数，范围 1–60 天，默认 7 天。',
    min: 1,
    max: 60,
    unit: '天',
  },
  {
    field: 'resourceCooldown',
    id: 'notify-resource-cooldown',
    label: '资源变更冷却',
    hint: '1–168 小时；默认 6 小时。',
    min: 1,
    max: 168,
    unit: '小时',
  },
] as const;

function PolicyFields({ form }: { form: UseFormReturn<NotifyPolicyValues> }) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {POLICY_FIELDS.map((item) => (
        <PolicyNumberField key={item.field} form={form} {...item} />
      ))}
    </div>
  );
}

export function NotifyPolicyPanel({
  defaultDedupe,
  defaultAggregateDays,
  defaultResourceCooldown,
}: {
  defaultDedupe: number;
  defaultAggregateDays: number;
  defaultResourceCooldown: number;
}) {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<NotifyPolicyNote>(null);
  const form = useForm<NotifyPolicyValues>({
    resolver: zodResolver(notifyPolicySchema),
    defaultValues: {
      dedupe: String(defaultDedupe ?? 10),
      aggregateDays: String(defaultAggregateDays ?? 7),
      resourceCooldown: String(defaultResourceCooldown ?? 6),
    },
  });
  const submit = useNotifyPolicySubmit({ form, setSaving, setNote });

  return (
    <SectionPanel title="通知策略" meta="去重与到期提醒" data-testid="panel-notify-policy">
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <PolicyFields form={form} />
        <FixedRules />
        {note ? (
          <p
            role={note.tone === 'error' ? 'alert' : 'status'}
            className={note.tone === 'error' ? 'text-meta text-danger' : 'text-meta text-success'}
          >
            {note.text}
          </p>
        ) : null}
        <NotifyPolicyActions saving={saving} />
      </form>
    </SectionPanel>
  );
}
