/**
 * 新建 / 编辑角色弹窗（Phase 4 批 5，02-ui §3.1.2 / §4.2 / §5.2）：状态与请求逻辑拆在
 * role-dialog-hooks / role-dialog-save，字段在 role-dialog-fields；本文件负责弹窗壳、
 * 页脚与嵌套守卫 / 停用确认。
 */
import * as React from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RoleDialogAlerts, RoleDialogFormBody } from './role-dialog-fields';
import {
  useRoleConflictReload,
  useRoleFormState,
  useRoleGate,
  useRoleGuards,
  useRoleSaving,
} from './role-dialog-hooks';
import type { RoleDialogProps } from './role-dialog-types';

export type { RoleDialogMode, RoleDialogProps } from './role-dialog-types';

function RoleDialogHeaderBlock({
  isCreate,
  roleName,
}: {
  isCreate: boolean;
  roleName: string;
}): React.ReactElement {
  return (
    <DialogHeader>
      <DialogTitle>{isCreate ? '新建角色' : `编辑角色「${roleName}」`}</DialogTitle>
      <DialogDescription>
        {isCreate
          ? '自定义角色不参与关键词自动匹配；在对话里说「用 角色名 视角」即可点名'
          : '修改后下一运行生效'}
      </DialogDescription>
    </DialogHeader>
  );
}

function RoleDialogFooterBlock({
  saving,
  conflict,
  saveRef,
  onCancel,
  onSubmit,
}: {
  saving: boolean;
  conflict: boolean;
  saveRef: React.Ref<HTMLButtonElement>;
  onCancel(): void;
  onSubmit(): void;
}): React.ReactElement {
  return (
    <DialogFooter>
      <Button variant="ghost" disabled={saving} onClick={onCancel}>
        取消
      </Button>
      <Button
        ref={saveRef}
        type="submit"
        form="role-form"
        loading={saving}
        loadingLabel="保存中"
        disabled={saving || conflict}
        data-testid="role-form-save"
        onClick={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        保存
      </Button>
    </DialogFooter>
  );
}

function RoleDialogOverlays({
  guards,
  gate,
}: {
  guards: ReturnType<typeof useRoleGuards>;
  gate: ReturnType<typeof useRoleGate>;
}): React.ReactElement {
  return (
    <>
      <DirtyGuardDialog
        open={guards.guardOpen}
        onStay={() => guards.setGuardOpen(false)}
        onDiscard={guards.discard}
      />
      {gate.disableContent ? (
        <ConfirmDialog
          open={gate.confirmOpen}
          onOpenChange={(next) => {
            if (!next) gate.setConfirmOpen(false);
          }}
          title={gate.disableContent.title}
          description={gate.disableContent.description}
          confirmLabel="停用"
          onConfirm={gate.confirmDisable}
        />
      ) : null}
    </>
  );
}

export function RoleDialog({ mode, onClose, onDone }: RoleDialogProps): React.ReactElement {
  const role = mode.kind === 'edit' ? mode.role : null;
  const form = useRoleFormState(role);
  const conflict = useRoleConflictReload(role, onDone);
  const saver = useRoleSaving(mode, form, conflict, onDone);
  const guards = useRoleGuards(form, onClose, saver.saving);
  const gate = useRoleGate(mode, form, saver, conflict);
  const saveRef = React.useRef<HTMLButtonElement>(null);
  const isCreate = mode.kind === 'create';
  React.useEffect(() => {
    if (conflict.reloaded) saveRef.current?.focus();
  }, [conflict.reloaded]);
  const warnText = gate.needsDisableConfirm ? (gate.disableContent?.description ?? null) : null;
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : guards.requestClose())}>
      <DialogContent size="lg" data-testid="role-dialog">
        <RoleDialogHeaderBlock isCreate={isCreate} roleName={role?.name ?? ''} />
        <RoleDialogFormBody
          alerts={
            <RoleDialogAlerts
              conflict={conflict.conflict}
              conflictError={conflict.conflictError}
              reloading={conflict.reloading}
              reloaded={conflict.reloaded}
              topError={saver.topError}
              onReload={conflict.reload}
            />
          }
          builtin={role?.builtin === true}
          values={form.values}
          errors={form.errors}
          warnText={warnText}
          onUpdate={form.update}
          onBudget={form.setBudget}
          onSubmit={gate.handleSubmit}
        />
        <RoleDialogFooterBlock
          saving={saver.saving}
          conflict={conflict.conflict !== null}
          saveRef={saveRef}
          onCancel={guards.requestClose}
          onSubmit={gate.handleSubmit}
        />
      </DialogContent>
      <RoleDialogOverlays guards={guards} gate={gate} />
    </Dialog>
  );
}
