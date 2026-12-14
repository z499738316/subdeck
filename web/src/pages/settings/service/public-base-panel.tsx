import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SectionPanel } from '@/components/common/section-panel';
import type { SettingsResponse } from '@/lib/contracts/generated';
import { publicBaseSchema, type PublicBaseValues } from './public-base-model';
import { PublicBaseActions } from './public-base-actions';
import { PublicBaseFields } from './public-base-fields';
import { usePublicBaseSave, type PublicBaseNote } from './use-public-base-save';

export function PublicBasePanel({ data }: { data: SettingsResponse }) {
  const [confirmValue, setConfirmValue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<PublicBaseNote>(null);
  const form = useForm<PublicBaseValues>({
    resolver: zodResolver(publicBaseSchema),
    defaultValues: { publicBaseUrl: data.data.settings.publicBaseUrl ?? '' },
  });
  const typed = form.watch('publicBaseUrl') ?? '';
  const { submit, save } = usePublicBaseSave({
    form,
    data,
    setConfirmValue,
    setSaving,
    setNote,
  });

  return (
    <SectionPanel title="对外地址" meta="公开链接与 MCP 接入地址" data-testid="panel-public-base">
      <form
        className="flex flex-col gap-3"
        onSubmit={submit}
        noValidate
        data-testid="form-public-base"
      >
        <PublicBaseFields form={form} typed={typed} data={data} />
        <PublicBaseActions note={note} saving={saving} />
      </form>
      <ConfirmDialog
        open={confirmValue !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmValue(null);
        }}
        title="修改对外地址？"
        description="之后生成的链接将使用新地址；已分发旧地址是否可用取决于原域名。"
        confirmLabel="确认修改"
        loading={saving}
        onConfirm={() => {
          if (confirmValue !== null) void save(confirmValue);
        }}
      />
    </SectionPanel>
  );
}
