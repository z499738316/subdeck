import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import type { ResourceDetail } from '@/lib/api-types';
import type { DirtyGuard } from '@/hooks/use-dirty-guard';
import type { EditorFieldErrors, EditorForm, TokenAction } from './editor-schema';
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
  resource: ResourceDetail;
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
  hasStoredToken,
  saving,
  submitError,
  fieldErrors,
  onSubmit,
  onSynced,
  settingsOpen,
  onSettingsOpenChange,
  versionsOpen,
  onVersionsOpenChange,
  ruleFormatOpen,
  onRuleFormatOpenChange,
}: {
  resource: ResourceDetail;
  form: EditorForm;
  hasStoredToken: boolean;
  saving: boolean;
  submitError: string | null;
  fieldErrors: EditorFieldErrors;
  onSubmit: (patch: Partial<EditorForm>, tokenAction: TokenAction) => Promise<boolean>;
  onSynced: () => Promise<unknown>;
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
        hasStoredToken={hasStoredToken}
        saving={saving}
        submitError={submitError}
        fieldErrors={fieldErrors}
        onSubmit={onSubmit}
        onSynced={onSynced}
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
  guard,
}: {
  resource: ResourceDetail;
  conflict: SaveConflict | null;
  saving: boolean;
  onDismissConflict: () => void;
  onReloadConflict: () => void;
  onOverwrite: () => void;
  guard: DirtyGuard;
}) {
  return (
    <>
      <SaveConflictDialog
        open={Boolean(conflict)}
        onOpenChange={(open) => (!open ? onDismissConflict() : undefined)}
        serverResource={conflict?.serverResource ?? null}
        localRevision={resource.revision}
        saving={saving}
        onReload={onReloadConflict}
        onOverwrite={onOverwrite}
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
  resource: ResourceDetail;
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
        description="公开链接会立即失效，版本历史一并删除，此操作不可恢复。"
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
