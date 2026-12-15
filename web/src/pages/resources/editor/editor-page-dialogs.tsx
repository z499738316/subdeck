import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import type { ResourceView } from '@/lib/contracts/generated';
import type { DirtyGuard } from '@/hooks/use-dirty-guard';
import type { EditorFieldErrors, EditorForm } from './editor-schema';
import type { SourceSync } from './hooks/use-source-sync';
import type { SaveConflict } from './hooks/use-resource-editor';
import { ResourceSettingsDialog } from './resource-settings-dialog';
import { RuleFormatDialog } from '../rule-format-dialog';
import { ResourceVersionsDialog } from '../resource-versions-dialog';
import { SaveConflictDialog } from './save-conflict-dialog';

function settingsSecondaryDialogs({
  versionsOpen,
  onVersionsOpenChange,
  resource,
  onSynced,
  ruleFormatOpen,
  onRuleFormatOpenChange,
}: {
  versionsOpen: boolean;
  onVersionsOpenChange: (open: boolean) => void;
  resource: ResourceView;
  onSynced: () => Promise<unknown>;
  ruleFormatOpen: boolean;
  onRuleFormatOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <ResourceVersionsDialog
        open={versionsOpen}
        onOpenChange={onVersionsOpenChange}
        resourceId={resource.id}
        onRestored={() => void onSynced()}
      />
      {resource.kind === 'rules' && resource.ruleType === 'proxy' ? (
        <RuleFormatDialog
          open={ruleFormatOpen}
          onOpenChange={onRuleFormatOpenChange}
          resource={resource}
        />
      ) : null}
    </>
  );
}

export function EditorSettingsDialogs({
  resource,
  form,
  saving,
  submitError,
  fieldErrors,
  onSubmit,
  onSynced,
  sync,
  settingsOpen,
  onSettingsOpenChange,
  versionsOpen,
  onVersionsOpenChange,
  ruleFormatOpen,
  onRuleFormatOpenChange,
}: {
  resource: ResourceView;
  form: EditorForm;
  saving: boolean;
  submitError: string | null;
  fieldErrors: EditorFieldErrors;
  onSubmit: (patch: Partial<EditorForm>) => Promise<boolean>;
  onSynced: () => Promise<unknown>;
  sync: SourceSync;
  settingsOpen: boolean;
  onSettingsOpenChange: (open: boolean) => void;
  versionsOpen: boolean;
  onVersionsOpenChange: (open: boolean) => void;
  ruleFormatOpen: boolean;
  onRuleFormatOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <ResourceSettingsDialog
        open={settingsOpen}
        onOpenChange={onSettingsOpenChange}
        resource={resource}
        form={form}
        saving={saving}
        submitError={submitError}
        fieldErrors={fieldErrors}
        onSubmit={onSubmit}
        sync={sync}
      />
      {settingsSecondaryDialogs({
        versionsOpen,
        onVersionsOpenChange,
        resource,
        onSynced,
        ruleFormatOpen,
        onRuleFormatOpenChange,
      })}
    </>
  );
}

export function EditorSaveDialogs({
  resource,
  conflict,
  saving,
  onDismissConflict,
  onReloadConflict,
  onOverwrite,
  onRetryConflict,
  guard,
}: {
  resource: ResourceView;
  conflict: SaveConflict | null;
  saving: boolean;
  onDismissConflict: () => void;
  onReloadConflict: () => void;
  onOverwrite: () => void;
  onRetryConflict: () => void;
  guard: DirtyGuard;
}) {
  return (
    <>
      <SaveConflictDialog
        open={Boolean(conflict)}
        onOpenChange={(open) => (!open ? onDismissConflict() : undefined)}
        localRevision={conflict?.localRevision ?? resource.revision}
        serverResource={conflict?.serverResource ?? null}
        serverLoading={conflict?.serverLoading ?? false}
        serverError={conflict?.serverError ?? null}
        serverDeleted={conflict?.serverDeleted ?? false}
        reconflictedFrom={conflict?.reconflictedFrom ?? null}
        reloading={conflict?.reloading ?? false}
        saveError={conflict?.saveError ?? null}
        saving={saving}
        onReload={onReloadConflict}
        onOverwrite={onOverwrite}
        onRetryServer={onRetryConflict}
      />
      <DirtyGuardDialog open={guard.open} onStay={guard.stay} onDiscard={guard.discard} />
    </>
  );
}

export function EditorDangerDialogs({
  resource,
  duplicateOpen,
  onDuplicateOpenChange,
  onConfirmDuplicate,
  deleteOpen,
  onDeleteOpenChange,
  deleteError,
  deleting,
  onConfirmDelete,
}: {
  resource: ResourceView;
  duplicateOpen: boolean;
  onDuplicateOpenChange: (open: boolean) => void;
  onConfirmDuplicate: () => void;
  deleteOpen: boolean;
  onDeleteOpenChange: (open: boolean) => void;
  deleteError: string | null;
  deleting: boolean;
  onConfirmDelete: () => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={duplicateOpen}
        onOpenChange={onDuplicateOpenChange}
        title="存在未保存的修改"
        description="副本会基于已保存的版本创建，当前未保存的修改不会包含在内。"
        confirmLabel="继续创建"
        onConfirm={onConfirmDuplicate}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={onDeleteOpenChange}
        title={`删除资源「${resource.name}」？`}
        description="该资源会从引用它的聚合中移除，版本历史一并删除，此操作不可恢复。"
        tone="danger"
        confirmLabel="删除资源"
        requireCheckbox="我已确认删除，且知道无法恢复"
        loading={deleting}
        error={deleteError}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}
