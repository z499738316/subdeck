import { useEffect, useRef, useState, type RefObject } from 'react';
import { ErrorState } from '@/components/common/error-state';
import { FormErrorSummary } from '@/components/common/form-error-summary';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import type { BackupAutoConfigResponse } from '@/lib/contracts/generated';
import { BackupActions } from './backup-actions';
import { BackupConfirmDialog } from './backup-confirm-dialog';
import { BackupEncryptionFields } from './backup-encryption-fields';
import { BackupOverview } from './backup-overview';
import { BackupRecentRuns } from './backup-recent-runs';
import { BackupRemoteFields } from './backup-remote-fields';
import { BackupRestoreDialog } from './backup-restore-dialog';
import { BackupRunResult } from './backup-run-result';
import { BackupScheduleFields } from './backup-schedule-fields';
import {
  FIELD_LABELS,
  isFormDirty,
  type BackupConfig,
  type BackupField,
  type BackupStatus,
  type PassphraseStatus,
  type RunFeedback,
  type ServerTimezone,
} from './backup-model';
import {
  useBackupConfigQuery,
  useBackupFormState,
  useBackupSaveFlow,
  useSaveBackupConfig,
  type BackupFormState,
} from './use-backup-config';
import {
  useBackupStatusQuery,
  useManualBackup,
  isRunningState,
  type ManualBackupControl,
} from './use-backup-status';

interface ErrorSummaryItem {
  field: string;
  label: string;
  message: string;
}

interface BackupPanelVm {
  saved: BackupConfig;
  passphrase: PassphraseStatus;
  timezone: ServerTimezone;
  status?: BackupStatus;
  statusQuery: ReturnType<typeof useBackupStatusQuery>;
  form: BackupFormState;
  saveFlow: ReturnType<typeof useBackupSaveFlow>;
  manual: ManualBackupControl;
  feedback: RunFeedback | null;
  dirty: boolean;
  restoreOpen: boolean;
  setRestoreOpen: (open: boolean) => void;
  runRef: RefObject<HTMLButtonElement | null>;
  saveRef: RefObject<HTMLButtonElement | null>;
  retryRef: RefObject<HTMLButtonElement | null>;
  restoreRef: RefObject<HTMLButtonElement | null>;
  summaryErrors: ErrorSummaryItem[];
}

function useBackupFocus(feedback: RunFeedback | null) {
  const runRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (feedback?.kind !== 'run') return;
    const active = document.activeElement;
    const idle =
      !active ||
      active === document.body ||
      active === runRef.current ||
      active === retryRef.current;
    if (!idle) return;
    if (feedback.run.outcome === 'succeeded') runRef.current?.focus();
    else retryRef.current?.focus();
  }, [feedback]);
  return { runRef, retryRef };
}

function SummarySection({ vm }: { vm: BackupPanelVm }) {
  return (
    <>
      <p className="text-meta text-muted">手动下载仍用上方「数据备份」。</p>
      <BackupOverview
        config={vm.saved}
        passphrase={vm.passphrase}
        timezone={vm.timezone}
        status={vm.status}
        statusPending={vm.statusQuery.isPending}
        statusError={vm.statusQuery.isError}
        onRetryStatus={vm.statusQuery.refetch}
      />
      <div className="flex flex-col gap-1 text-meta text-dim">
        <p>包内只有数据库、密钥与校验清单。</p>
        <p>不含订阅引擎与监控数据；完整冷备仍按部署流程执行。</p>
      </div>
    </>
  );
}

function FormSection({ vm }: { vm: BackupPanelVm }) {
  return (
    <form
      id="backup-auto-form"
      className="flex flex-col gap-4"
      onSubmit={vm.saveFlow.submit}
      noValidate
    >
      <BackupScheduleFields
        values={vm.form.values}
        errors={vm.form.errors}
        disabled={vm.saveFlow.saving}
        timezone={vm.timezone}
        onAutoEnabledChange={(value) => vm.form.setField('autoEnabled', value)}
        onTextChange={vm.form.setField}
      />
      <BackupEncryptionFields
        values={vm.form.values}
        passphrase={vm.passphrase}
        errors={vm.form.errors}
        disabled={vm.saveFlow.saving}
        onEncryptionChange={(value) => vm.form.setField('encryptionEnabled', value)}
      />
      <BackupRemoteFields
        values={vm.form.values}
        config={vm.saved}
        errors={vm.form.errors}
        disabled={vm.saveFlow.saving}
        onRemoteEnabledChange={(value) => vm.form.setField('remoteEnabled', value)}
        onTextChange={vm.form.setField}
        onToggleClear={() =>
          vm.form.setField('clearRemoteCredentials', !vm.form.values.clearRemoteCredentials)
        }
      />
    </form>
  );
}

function OperationsSection({ vm }: { vm: BackupPanelVm }) {
  return (
    <>
      <BackupActions
        dirty={vm.dirty}
        saving={vm.saveFlow.saving}
        running={isRunningState(vm.status?.state)}
        runPending={vm.manual.runPending}
        cooldownActive={vm.manual.cooldownActive}
        runLabel={vm.manual.runLabel}
        note={vm.form.note}
        onRun={vm.manual.trigger}
        onRestore={() => vm.setRestoreOpen(true)}
        restoreRef={vm.restoreRef}
        runRef={vm.runRef}
        saveRef={vm.saveRef}
        formId="backup-auto-form"
      />
      <FormErrorSummary errors={vm.summaryErrors} focusOnMount />
      {vm.form.formError ? (
        <p role="alert" className="text-meta text-danger">
          {vm.form.formError}
        </p>
      ) : null}
    </>
  );
}

function FollowupSection({ vm }: { vm: BackupPanelVm }) {
  return (
    <>
      <BackupRunResult
        feedback={vm.feedback}
        onRetry={vm.manual.trigger}
        retryRef={vm.retryRef}
        retryDisabled={
          vm.dirty ||
          isRunningState(vm.status?.state) ||
          vm.manual.cooldownActive ||
          vm.manual.runPending
        }
      />
      <BackupRecentRuns
        runs={vm.status?.recentRuns}
        pending={vm.statusQuery.isPending}
        error={vm.statusQuery.isError}
      />
      <p className="text-meta text-muted">备份通知默认不发送；在「通知」分区订阅。</p>
      <BackupConfirmDialog
        open={vm.saveFlow.confirmOpen}
        changes={vm.saveFlow.changes}
        requireAck={vm.saveFlow.requireAck}
        loading={vm.saveFlow.saving}
        onOpenChange={vm.saveFlow.handleOpenChange}
        onConfirm={() => void vm.saveFlow.persist()}
      />
      <BackupRestoreDialog open={vm.restoreOpen} onOpenChange={vm.setRestoreOpen} />
    </>
  );
}

function useRestoreDialog() {
  const [open, setOpen] = useState(false);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const onChange = (next: boolean) => {
    setOpen(next);
    if (!next) window.setTimeout(() => restoreRef.current?.focus(), 0);
  };
  return { open, onChange, restoreRef };
}

function BackupAutoBody({ response }: { response: BackupAutoConfigResponse }) {
  const saved = response.data.config;
  const passphrase = response.data.passphrase;
  const timezone = response.data.serverTimezone;
  const statusQuery = useBackupStatusQuery();
  const status = statusQuery.data?.data;
  const saveMutation = useSaveBackupConfig();
  const form = useBackupFormState(saved);
  const saveRef = useRef<HTMLButtonElement>(null);
  const saveFlow = useBackupSaveFlow({
    form,
    saved,
    passphrase,
    saveMutation,
    refetchStatus: statusQuery.refetch,
    saveRef,
  });
  const manual = useManualBackup({ status, refetchStatus: statusQuery.refetch });
  const { runRef, retryRef } = useBackupFocus(manual.feedback);
  const restore = useRestoreDialog();
  const latestRun = status?.recentRuns[0];
  const interrupted =
    !isRunningState(status?.state) && latestRun?.outcome === 'interrupted'
      ? { kind: 'run' as const, run: latestRun }
      : null;
  const feedback = manual.feedback ?? interrupted;
  const dirty = isFormDirty(form.values, saved);
  const summaryErrors = Object.entries(form.errors).map(([field, message]) => ({
    field,
    label: FIELD_LABELS[field as BackupField],
    message: message ?? '',
  }));
  const vm: BackupPanelVm = {
    saved,
    passphrase,
    timezone,
    status,
    statusQuery,
    form,
    saveFlow,
    manual,
    feedback,
    dirty,
    restoreOpen: restore.open,
    setRestoreOpen: restore.onChange,
    restoreRef: restore.restoreRef,
    runRef,
    saveRef,
    retryRef,
    summaryErrors,
  };
  return (
    <div className="flex flex-col gap-3">
      <SummarySection vm={vm} />
      <FormSection vm={vm} />
      <OperationsSection vm={vm} />
      <FollowupSection vm={vm} />
    </div>
  );
}

export function BackupAutoPanel() {
  const query = useBackupConfigQuery();
  return (
    <SectionPanel
      title="自动备份与异地副本"
      meta="本地滚动备份 + WebDAV 副本"
      data-testid="panel-backup-auto"
    >
      {query.data ? <BackupAutoBody response={query.data} /> : null}
      {!query.data && query.isError ? (
        <ErrorState
          title="备份配置读取失败"
          error={query.error}
          onRetry={() => void query.refetch()}
          retryTestId="action-retry-backup-config"
        />
      ) : null}
      {!query.data && !query.isError ? (
        <LoadingState variant="form" rows={5} label="正在读取备份配置" />
      ) : null}
    </SectionPanel>
  );
}
