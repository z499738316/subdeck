import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { MonitorItem, MonitorMutationInput, MonitorType } from '../monitor-types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { errorMessage } from '@/lib/errors';
import {
  EMPTY_MONITOR_FORM,
  buildMonitorInput,
  hasFormErrors,
  monitorFormFromItem,
  needsTargetConfirm,
  targetFieldCopy,
  validateMonitorForm,
  type MonitorFormErrors,
  type MonitorFormValues,
} from './service-form-model';
import { ServiceMonitorFields } from './service-monitor-fields';
import { ServiceTargetConfirmDialog } from './service-target-confirm-dialog';

export interface ServiceMonitorFormDialogProps {
  open: boolean;
  monitor: MonitorItem | null;
  initialTarget: string | null;
  targetLoading: boolean;
  targetError: string | null;
  existingNames: string[];
  limitReached: boolean;
  onRetryTarget: () => void;
  onClose: () => void;
  onSave: (input: MonitorMutationInput) => Promise<void>;
}

function useMonitorFormState(
  open: boolean,
  monitor: MonitorItem | null,
  initialTarget: string | null,
) {
  const [values, setValues] = useState<MonitorFormValues>(EMPTY_MONITOR_FORM);
  const [errors, setErrors] = useState<MonitorFormErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const formKey = `${open ? 'open' : 'closed'}:${monitor?.id ?? 'new'}:${initialTarget ?? ''}`;
  const lastKey = useRef('');

  useEffect(() => {
    if (!open || lastKey.current === formKey) return;
    lastKey.current = formKey;
    setValues(monitor ? monitorFormFromItem(monitor, initialTarget ?? '') : EMPTY_MONITOR_FORM);
    setErrors({});
    setServerError(null);
    setSubmitting(false);
    setConfirmOpen(false);
  }, [open, formKey, monitor, initialTarget]);

  return {
    values,
    setValues,
    errors,
    setErrors,
    serverError,
    setServerError,
    submitting,
    setSubmitting,
    confirmOpen,
    setConfirmOpen,
  };
}

function useMonitorFormActions(options: {
  state: ReturnType<typeof useMonitorFormState>;
  existingNames: string[];
  original: { type: MonitorType; target: string } | null;
  disabled: boolean;
  onSave: (input: MonitorMutationInput) => Promise<void>;
}) {
  const { state, existingNames, original, disabled, onSave } = options;
  const { values, setValues, setErrors, setServerError, setSubmitting, setConfirmOpen } = state;

  const update = <K extends keyof MonitorFormValues>(key: K, value: MonitorFormValues[K]) => {
    setValues((previous) => ({ ...previous, [key]: value }));
    setErrors((previous) => ({ ...previous, [key]: undefined }));
    setServerError(null);
  };

  const changeType = (type: MonitorType) => {
    setValues((previous) =>
      previous.type === type ? previous : { ...previous, type, target: '' },
    );
    setErrors((previous) => ({ ...previous, target: undefined }));
    setServerError(null);
  };

  const submit = async (confirmTargetChange: boolean) => {
    setSubmitting(true);
    setServerError(null);
    try {
      const input = buildMonitorInput(values);
      if (confirmTargetChange) input.confirmTargetChange = true;
      await onSave(input);
    } catch (error) {
      setServerError(errorMessage(error));
      setSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    const nextErrors = validateMonitorForm(values, existingNames);
    setErrors(nextErrors);
    if (hasFormErrors(nextErrors)) return;
    if (needsTargetConfirm(original, values)) {
      setConfirmOpen(true);
      return;
    }
    void submit(false);
  };

  return { update, changeType, submit, handleSubmit };
}

function MonitorFormHeader({ editing }: { editing: boolean }) {
  return (
    <DialogHeader>
      <DialogTitle>{editing ? '编辑监控' : '新增监控'}</DialogTitle>
      <DialogDescription>
        按间隔探测目标；HTTP 记录状态码与证书，TCP 记录连接，Ping 记录可达性。
      </DialogDescription>
    </DialogHeader>
  );
}

function MonitorFormAlerts({
  limitReached,
  serverError,
  targetLoading,
  editing,
  targetError,
  onRetryTarget,
}: {
  limitReached: boolean;
  serverError: string | null;
  targetLoading: boolean;
  editing: boolean;
  targetError: string | null;
  onRetryTarget: () => void;
}) {
  return (
    <>
      {limitReached ? (
        <p
          role="alert"
          data-testid="monitor-form-limit"
          className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          最多 50 个监控项，请先删除不再使用的监控。
        </p>
      ) : null}
      {serverError ? (
        <p
          role="alert"
          data-testid="monitor-form-server-error"
          className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          {serverError}
        </p>
      ) : null}
      {targetLoading ? (
        <p role="status" className="text-meta text-muted">
          正在读取完整目标…
        </p>
      ) : null}
      {editing ? <p className="text-hint text-dim">编辑会读取完整目标，服务端会写审计。</p> : null}
      {targetError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-meta text-danger">
          无法读取完整目标：{targetError}
          <Button variant="secondary" size="sm" onClick={onRetryTarget}>
            重试
          </Button>
        </div>
      ) : null}
    </>
  );
}

function MonitorFormFooter({
  editing,
  submitting,
  saveDisabled,
  onClose,
}: {
  editing: boolean;
  submitting: boolean;
  saveDisabled: boolean;
  onClose: () => void;
}) {
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" size="lg" onClick={onClose} disabled={submitting}>
        取消
      </Button>
      <Button
        type="submit"
        variant="primary"
        size="lg"
        loading={submitting}
        disabled={saveDisabled}
        data-testid="action-save-monitor"
      >
        {editing ? '保存修改' : '创建监控'}
      </Button>
    </DialogFooter>
  );
}

function MonitorFormBody({
  state,
  actions,
  editing,
  copy,
  targetLoading,
  targetError,
  limitReached,
  saveDisabled,
  onRetryTarget,
  onClose,
}: {
  state: ReturnType<typeof useMonitorFormState>;
  actions: ReturnType<typeof useMonitorFormActions>;
  editing: boolean;
  copy: ReturnType<typeof targetFieldCopy>;
  targetLoading: boolean;
  targetError: string | null;
  limitReached: boolean;
  saveDisabled: boolean;
  onRetryTarget: () => void;
  onClose: () => void;
}) {
  return (
    <form onSubmit={actions.handleSubmit} className="flex min-h-0 flex-1 flex-col">
      <DialogBody className="flex flex-col gap-4">
        <MonitorFormAlerts
          limitReached={limitReached}
          serverError={state.serverError}
          targetLoading={targetLoading}
          editing={editing}
          targetError={targetError}
          onRetryTarget={onRetryTarget}
        />
        <ServiceMonitorFields
          values={state.values}
          errors={state.errors}
          copy={copy}
          update={actions.update}
          onTypeChange={actions.changeType}
        />
      </DialogBody>
      <MonitorFormFooter
        editing={editing}
        submitting={state.submitting}
        saveDisabled={saveDisabled}
        onClose={onClose}
      />
    </form>
  );
}

function MonitorFormDialogShell({
  open,
  state,
  actions,
  editing,
  copy,
  targetLoading,
  targetError,
  limitReached,
  saveDisabled,
  onRetryTarget,
  onClose,
}: {
  open: boolean;
  state: ReturnType<typeof useMonitorFormState>;
  actions: ReturnType<typeof useMonitorFormActions>;
  editing: boolean;
  copy: ReturnType<typeof targetFieldCopy>;
  targetLoading: boolean;
  targetError: string | null;
  limitReached: boolean;
  saveDisabled: boolean;
  onRetryTarget: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !state.submitting) onClose();
      }}
    >
      <DialogContent data-testid="dialog-monitor-form" size="md" hideClose={state.submitting}>
        <MonitorFormHeader editing={editing} />
        <MonitorFormBody
          state={state}
          actions={actions}
          editing={editing}
          copy={copy}
          targetLoading={targetLoading}
          targetError={targetError}
          limitReached={limitReached}
          saveDisabled={saveDisabled}
          onRetryTarget={onRetryTarget}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

/** 新增/编辑监控（02-ui §6.13）：类型三选一、按类型字段、校验、目标变更确认。 */
export function ServiceMonitorFormDialog({
  open,
  monitor,
  initialTarget,
  targetLoading,
  targetError,
  existingNames,
  limitReached,
  onRetryTarget,
  onClose,
  onSave,
}: ServiceMonitorFormDialogProps) {
  const state = useMonitorFormState(open, monitor, initialTarget);
  const editing = Boolean(monitor);
  const copy = targetFieldCopy(state.values.type);
  const original =
    monitor && initialTarget !== null ? { type: monitor.type, target: initialTarget } : null;
  const saveDisabled = state.submitting || targetLoading || limitReached;
  const actions = useMonitorFormActions({
    state,
    existingNames,
    original,
    disabled: saveDisabled,
    onSave,
  });

  return (
    <>
      <MonitorFormDialogShell
        open={open}
        state={state}
        actions={actions}
        editing={editing}
        copy={copy}
        targetLoading={targetLoading}
        targetError={targetError}
        limitReached={limitReached}
        saveDisabled={saveDisabled}
        onRetryTarget={onRetryTarget}
        onClose={onClose}
      />
      <ServiceTargetConfirmDialog
        open={state.confirmOpen}
        monitorName={monitor?.name ?? ''}
        onOpenChange={state.setConfirmOpen}
        onConfirm={() => {
          state.setConfirmOpen(false);
          void actions.submit(true);
        }}
      />
    </>
  );
}
