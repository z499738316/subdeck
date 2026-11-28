import { zodResolver } from '@hookform/resolvers/zod';
import { BookOpen } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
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
          <li key={rule}>{rule}</li>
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
        data-testid="action-save-notify-policy"
      >
        保存通知设置
      </Button>
    </div>
  );
}

export function NotifyPolicyPanel({ defaultDedupe }: { defaultDedupe: number }) {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<NotifyPolicyNote>(null);
  const form = useForm<NotifyPolicyValues>({
    resolver: zodResolver(notifyPolicySchema),
    defaultValues: { dedupe: String(defaultDedupe ?? 10) },
  });
  const submit = useNotifyPolicySubmit({ form, setSaving, setNote });

  return (
    <SectionPanel
      title="通知策略"
      meta="同一事件在同一渠道内去重"
      data-testid="panel-notify-policy"
    >
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <FormField
          label="去重窗口"
          htmlFor="notify-dedupe"
          hint="范围 1–60 分钟。订阅阈值另受每订阅 24 小时限制，来源同步失败另受每资源 24 小时限制，AI 聚合批量报错另受每聚合/模型 30 分钟限制。"
          error={form.formState.errors.dedupe?.message}
        >
          <div className="flex items-center gap-2">
            <Input
              id="notify-dedupe"
              data-testid="field-notify-dedupe"
              type="number"
              inputMode="numeric"
              min={1}
              max={60}
              step={1}
              className="max-w-[160px]"
              {...form.register('dedupe')}
            />
            <span className="text-meta text-muted">分钟</span>
          </div>
        </FormField>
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
