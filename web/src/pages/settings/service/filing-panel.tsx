import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { SettingsView } from '@/lib/contracts/generated';
import { filingSchema, type FilingValues } from './filing-model';
import { useFilingSubmit, type FilingNote } from './use-filing-save';

function FilingFields({ form }: { form: UseFormReturn<FilingValues> }) {
  return (
    <>
      <FormField
        label="ICP 备案号"
        htmlFor="icp-number"
        hint="请填写完整备案号，页面底部会自动链接到工信部备案系统。"
        error={form.formState.errors.icpNumber?.message}
      >
        <Input
          id="icp-number"
          data-testid="field-icp-number"
          placeholder="京ICP备12345678号-1"
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          {...form.register('icpNumber')}
        />
      </FormField>
      <FormField
        label="公安备案号"
        htmlFor="police-number"
        hint="展示时会带盾牌图标，并自动提取其中的编号链接到全国互联网安全管理服务平台。"
        error={form.formState.errors.policeNumber?.message}
      >
        <Input
          id="police-number"
          data-testid="field-police-number"
          placeholder="京公网安备11010502030123号"
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          {...form.register('policeNumber')}
        />
      </FormField>
    </>
  );
}

export function FilingPanel({ settings }: { settings: SettingsView }) {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<FilingNote>(null);
  const form = useForm<FilingValues>({
    resolver: zodResolver(filingSchema),
    defaultValues: {
      icpNumber: settings.icpNumber ?? '',
      policeNumber: settings.policeNumber ?? '',
    },
  });
  const submit = useFilingSubmit({ form, setSaving, setNote });

  return (
    <SectionPanel title="备案信息" meta="登录页与主界面页脚" data-testid="panel-filing">
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <FilingFields form={form} />
        {note ? (
          <p
            role={note.tone === 'error' ? 'alert' : 'status'}
            className={note.tone === 'error' ? 'text-meta text-danger' : 'text-meta text-success'}
          >
            {note.text}
          </p>
        ) : null}
        <div>
          <Button
            type="submit"
            variant="primary"
            size="lg"
            loading={saving}
            data-testid="action-save-filing"
          >
            保存
          </Button>
        </div>
      </form>
    </SectionPanel>
  );
}
