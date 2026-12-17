/*
 * 集群设置 Dialog：名称/描述/启用。本地草稿；完成写回表单（仍需保存集群），取消丢弃。
 * 关闭有修改时二次确认；字段带 data-cluster-settings-field 供错误定位。
 */
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { DESCRIPTION_MAX, NAME_MAX } from '../ai-model/constants';
import type { AiModelFormValues } from '../ai-model/schema';
import type { ClusterEditor } from './use-cluster-editor';

interface SettingsDraft {
  name: string;
  description: string;
  enabled: boolean;
}

interface SettingsErrors {
  name?: string;
  description?: string;
}

function readDraft(values: AiModelFormValues): SettingsDraft {
  return { name: values.name, description: values.description, enabled: values.enabled };
}

function sameDraft(left: SettingsDraft, right: SettingsDraft): boolean {
  return (
    left.name === right.name &&
    left.description === right.description &&
    left.enabled === right.enabled
  );
}

function validateDraft(draft: SettingsDraft): SettingsErrors {
  const errors: SettingsErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = '名称不能为空';
  else if (name.length > NAME_MAX) errors.name = `名称不能超过 ${NAME_MAX} 个字符`;
  if (draft.description.length > DESCRIPTION_MAX) {
    errors.description = `描述不能超过 ${DESCRIPTION_MAX} 个字符`;
  }
  return errors;
}

function NameField({
  draft,
  setDraft,
  error,
}: {
  draft: SettingsDraft;
  setDraft: (draft: SettingsDraft) => void;
  error?: string;
}) {
  return (
    <div data-cluster-settings-field="name" tabIndex={-1}>
      <FormField
        label="名称"
        htmlFor="cluster-settings-name"
        required
        error={error}
        hint={`最多 ${NAME_MAX} 个字符`}
      >
        <Input
          id="cluster-settings-name"
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </FormField>
    </div>
  );
}

function DescriptionField({
  draft,
  setDraft,
  error,
}: {
  draft: SettingsDraft;
  setDraft: (draft: SettingsDraft) => void;
  error?: string;
}) {
  return (
    <div data-cluster-settings-field="description" tabIndex={-1}>
      <FormField
        label="描述"
        htmlFor="cluster-settings-description"
        error={error}
        hint={`最多 ${DESCRIPTION_MAX} 个字符`}
        counter={`${draft.description.length}/${DESCRIPTION_MAX}`}
      >
        <Textarea
          id="cluster-settings-description"
          value={draft.description}
          rows={3}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        />
      </FormField>
    </div>
  );
}

function EnabledField({
  draft,
  setDraft,
}: {
  draft: SettingsDraft;
  setDraft: (draft: SettingsDraft) => void;
}) {
  return (
    <div
      data-cluster-settings-field="enabled"
      tabIndex={-1}
      className="flex items-start justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
    >
      <div className="min-w-0">
        <Label htmlFor="cluster-settings-enabled" className="text-label font-medium text-text-soft">
          启用
        </Label>
        <p className="mt-0.5 text-meta text-muted">保存后生效；关闭后不转发该模型。</p>
      </div>
      <Switch
        id="cluster-settings-enabled"
        aria-label="模型设置启用"
        checked={draft.enabled}
        onCheckedChange={(value) => setDraft({ ...draft, enabled: value })}
      />
    </div>
  );
}

function SlugField({ slug }: { slug: string }) {
  return (
    <FormField label="内部标识" htmlFor="cluster-settings-slug" hint="创建后固定，不可修改。">
      <Input
        id="cluster-settings-slug"
        value={slug}
        readOnly
        title={slug}
        aria-label="内部标识"
        className="font-mono"
        data-testid="cluster-settings-slug"
      />
    </FormField>
  );
}

function SettingsFields({
  draft,
  setDraft,
  errors,
  slug,
}: {
  draft: SettingsDraft;
  setDraft: (draft: SettingsDraft) => void;
  errors: SettingsErrors;
  slug: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <NameField draft={draft} setDraft={setDraft} error={errors.name} />
      <SlugField slug={slug} />
      <DescriptionField draft={draft} setDraft={setDraft} error={errors.description} />
      <EnabledField draft={draft} setDraft={setDraft} />
    </div>
  );
}

/** 校验通过时把草稿写回表单（只写变化的字段，避免无修改置 dirty）。 */
function applySettings(form: ClusterEditor['form'], draft: SettingsDraft): SettingsErrors {
  const errors = validateDraft(draft);
  if (Object.keys(errors).length) return errors;
  const current = form.getValues();
  if (current.name !== draft.name) {
    form.setValue('name', draft.name, { shouldDirty: true, shouldValidate: true });
  }
  if (current.description !== draft.description) {
    form.setValue('description', draft.description, { shouldDirty: true, shouldValidate: true });
  }
  if (current.enabled !== draft.enabled) {
    form.setValue('enabled', draft.enabled, { shouldDirty: true, shouldValidate: true });
  }
  return {};
}

function SettingsDialogShell({
  open,
  draft,
  setDraft,
  errors,
  slug,
  onRequestClose,
  onDone,
  onOpenChange,
}: {
  open: boolean;
  draft: SettingsDraft;
  setDraft: (draft: SettingsDraft) => void;
  errors: SettingsErrors;
  slug: string;
  onRequestClose: () => void;
  onDone: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" className="max-w-[640px]" data-testid="cluster-settings-dialog">
        <DialogHeader>
          <DialogTitle>模型设置</DialogTitle>
          <DialogDescription>修改名称、描述与启用状态；完成后仍需保存。</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <SettingsFields draft={draft} setDraft={setDraft} errors={errors} slug={slug} />
        </DialogBody>
        <DialogFooter className="max-lg:flex-col-reverse max-lg:items-stretch">
          <Button variant="secondary" className="max-lg:w-full" onClick={onRequestClose}>
            取消
          </Button>
          <Button
            variant="primary"
            className="max-lg:w-full"
            onClick={onDone}
            data-testid="cluster-settings-done"
          >
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ClusterSettingsDialog({ editor }: { editor: ClusterEditor }) {
  const { form, settingsOpen } = editor;
  const [draft, setDraft] = useState<SettingsDraft>(() => readDraft(form.getValues()));
  const [initial, setInitial] = useState<SettingsDraft>(() => readDraft(form.getValues()));
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!settingsOpen) return;
    const next = readDraft(form.getValues());
    setDraft(next);
    setInitial(next);
    setErrors({});
    setConfirmOpen(false);
  }, [form, settingsOpen]);

  const dirty = !sameDraft(draft, initial);
  const close = () => {
    setConfirmOpen(false);
    editor.closeSettings();
  };
  const requestClose = () => {
    if (dirty) setConfirmOpen(true);
    else close();
  };
  const done = () => {
    const nextErrors = applySettings(form, draft);
    setErrors(nextErrors);
    if (!Object.keys(nextErrors).length) close();
  };
  return (
    <>
      <SettingsDialogShell
        open={settingsOpen}
        draft={draft}
        setDraft={setDraft}
        errors={errors}
        slug={editor.resource.slug}
        onRequestClose={requestClose}
        onDone={done}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!open) setConfirmOpen(false);
        }}
        title="放弃模型设置修改？"
        description="关闭后本次名称/描述/启用修改会丢失。"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        onConfirm={close}
      />
    </>
  );
}
