import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import { ErrorState } from '@/components/common/error-state';
import { FormErrorSummary } from '@/components/common/form-error-summary';
import { LoadingState } from '@/components/common/loading-state';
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
import type { PluginDetail } from '@/lib/contracts/generated';
import { PluginPackageField } from './plugin-package-field';
import { PluginPackageSummary } from './plugin-package-summary';
import { PluginRiskAck } from './plugin-risk-ack';
import {
  usePackageSource,
  usePluginInstallSubmit,
  type PackageSourceState,
  type PluginInstallMode,
} from './plugin-install-form';
import { officialScopeText } from './plugin-model';
import { useOfficialPluginExample } from './use-plugins';

export type { PluginInstallMode } from './plugin-install-form';

const TITLES: Record<PluginInstallMode, string> = {
  install: '安装插件',
  official: '安装官方示例',
  update: '更新插件',
};

const DESCRIPTIONS: Record<PluginInstallMode, string> = {
  install: '选择或粘贴 JSON 包，确认风险后安装。安装后默认停用，需绑定规则聚合并启用。',
  official: '官方示例预填在下方，确认风险后安装；安装后绑定纯文本代理规则聚合并启用即可生效。',
  update: '修改包内容并提交；插件 ID 不可修改。更新后自动停用，保留现有绑定。',
};

export interface PluginInstallDialogProps {
  open: boolean;
  mode: PluginInstallMode;
  plugin?: PluginDetail;
  onOpenChange: (open: boolean) => void;
  onInstalled: (detail: PluginDetail) => void;
  onUpdated: (detail: PluginDetail) => void;
  onNotFound?: () => void;
}

type SubmitState = ReturnType<typeof usePluginInstallSubmit>;

function InstallUpdateWarning() {
  return (
    <div className="flex gap-2 rounded-sm border border-warn/50 bg-warn-soft p-3 text-meta text-warn">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 break-words">更新后插件自动停用，保留现有绑定；重新启用后生效。</p>
    </div>
  );
}

function InstallFormFields({
  mode,
  source,
  ack,
  onAckChange,
  submit,
  onSubmit,
}: {
  mode: PluginInstallMode;
  source: PackageSourceState;
  ack: boolean;
  onAckChange: (checked: boolean) => void;
  submit: SubmitState;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form id="plugin-install-form" className="flex flex-col gap-4" onSubmit={onSubmit} noValidate>
      <PluginPackageField
        text={source.text}
        onTextChange={source.setText}
        fileMeta={source.fileMeta}
        fileError={source.fileError}
        fileInputRef={source.fileInputRef}
        onChooseFile={source.chooseFile}
        onFileChange={source.onFileChange}
        preflight={source.preflight}
        disabled={submit.saving}
      />
      {source.preflight.state === 'ok' ? (
        <PluginPackageSummary summary={source.preflight.summary} />
      ) : null}
      {mode === 'update' ? <InstallUpdateWarning /> : null}
      <PluginRiskAck mode={mode} checked={ack} onCheckedChange={onAckChange} />
      {submit.serverErrors.length ? (
        <FormErrorSummary errors={submit.serverErrors} focusOnMount />
      ) : null}
      {submit.submitError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          {submit.submitError}
        </p>
      ) : null}
    </form>
  );
}

function InstallDialogBody({
  mode,
  source,
  ack,
  onAckChange,
  submit,
  onSubmit,
  showForm,
  official,
}: {
  mode: PluginInstallMode;
  source: PackageSourceState;
  ack: boolean;
  onAckChange: (checked: boolean) => void;
  submit: SubmitState;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  showForm: boolean;
  official: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
  };
}) {
  return (
    <DialogBody className="flex flex-col gap-4">
      {mode === 'official' ? (
        <p role="note" data-testid="plugin-install-official-note" className="text-meta text-muted">
          {officialScopeText()}
        </p>
      ) : null}
      {mode === 'official' && official.isPending ? (
        <LoadingState variant="form" rows={3} label="正在读取官方示例" />
      ) : null}
      {mode === 'official' && official.isError ? (
        <ErrorState
          compact
          title="官方示例读取失败"
          error={official.error}
          onRetry={() => void official.refetch()}
        />
      ) : null}
      {showForm ? (
        <InstallFormFields
          mode={mode}
          source={source}
          ack={ack}
          onAckChange={onAckChange}
          submit={submit}
          onSubmit={onSubmit}
        />
      ) : null}
    </DialogBody>
  );
}

function InstallDialogFooter({
  mode,
  showForm,
  canSubmit,
  ack,
  saving,
  onCancel,
}: {
  mode: PluginInstallMode;
  showForm: boolean;
  canSubmit: boolean;
  ack: boolean;
  saving: boolean;
  onCancel: () => void;
}) {
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" size="lg" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button
        type={showForm ? 'submit' : 'button'}
        form={showForm ? 'plugin-install-form' : undefined}
        variant="primary"
        size="lg"
        data-testid="action-submit-plugin"
        loading={saving}
        loadingLabel={mode === 'update' ? '更新中…' : '安装中…'}
        disabled={!canSubmit}
        title={!ack ? '请先勾选风险确认' : undefined}
      >
        {mode === 'update' ? '更新' : '安装'}
      </Button>
    </DialogFooter>
  );
}

function useInstallDialogController({
  open,
  mode,
  plugin,
  onOpenChange,
  onInstalled,
  onUpdated,
  onNotFound,
}: PluginInstallDialogProps) {
  const officialQuery = useOfficialPluginExample(open && mode === 'official');
  const officialData = mode === 'official' ? officialQuery.data?.data : undefined;
  const submit = usePluginInstallSubmit({
    open,
    mode,
    plugin,
    onOpenChange,
    onInstalled,
    onUpdated,
    onNotFound,
  });
  const source = usePackageSource({
    open,
    mode,
    plugin,
    official: officialData,
    onChange: submit.clearErrors,
  });
  const [ack, setAck] = useState(false);
  useEffect(() => {
    if (open) setAck(false);
  }, [open, mode, plugin?.id]);
  const showForm = mode !== 'official' || officialQuery.isSuccess;
  const canSubmit = showForm && ack && !source.fileError && source.preflight.state === 'ok';
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submit.submit(source.preflight, ack);
  };
  const official = {
    isPending: officialQuery.isPending,
    isError: officialQuery.isError,
    error: officialQuery.error,
    refetch: officialQuery.refetch,
  };
  return { submit, source, ack, setAck, showForm, canSubmit, onSubmit, official };
}

export function PluginInstallDialog(props: PluginInstallDialogProps) {
  const { open, mode } = props;
  const c = useInstallDialogController(props);
  return (
    <Dialog open={open} onOpenChange={c.submit.requestClose}>
      <DialogContent size="md" hideClose={c.submit.saving} data-testid="dialog-plugin-install">
        <DialogHeader>
          <DialogTitle>{TITLES[mode]}</DialogTitle>
          <DialogDescription>{DESCRIPTIONS[mode]}</DialogDescription>
        </DialogHeader>
        <InstallDialogBody
          mode={mode}
          source={c.source}
          ack={c.ack}
          onAckChange={c.setAck}
          submit={c.submit}
          onSubmit={c.onSubmit}
          showForm={c.showForm}
          official={c.official}
        />
        <InstallDialogFooter
          mode={mode}
          showForm={c.showForm}
          canSubmit={c.canSubmit}
          ack={c.ack}
          saving={c.submit.saving}
          onCancel={() => c.submit.requestClose(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
