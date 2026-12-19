import type { PluginHostPreview } from '@/lib/contracts/generated';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { errorLabel } from './plugin-ui-model';
import {
  AddSourceFields,
  ErrorPanel,
  PreviewInfo,
  PreviewPermissions,
  ProgressPanel,
  UpgradeFields,
} from './plugin-add-dialog-fields';
import type {
  AddDialogResult,
  AddDialogState,
  AddSourceTab,
  ResultState,
} from './plugin-add-dialog-model';

interface MutationView {
  isError: boolean;
  error: unknown;
}

export function AddDialogHeader({ isUpgrade }: { isUpgrade: boolean }) {
  return (
    <DialogHeader>
      <DialogTitle>{isUpgrade ? '升级插件' : '添加插件'}</DialogTitle>
      <DialogDescription>
        {isUpgrade
          ? '已安装同名插件，将按升级流程处理；失败自动回滚旧版本。'
          : '从 Git 仓库或本地插件包安装；插件不会创建新容器。'}
      </DialogDescription>
    </DialogHeader>
  );
}

export function AddResultPanel({
  result,
  onClose,
  onResult,
}: {
  result: ResultState;
  onClose: () => void;
  onResult: (result: AddDialogResult) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="text-body font-medium text-text">
        {result.kind === 'config' ? '安装完成，需要配置' : '安装完成，但启动失败'}
      </div>
      <p className="text-meta text-muted">
        {result.kind === 'config'
          ? '填写必填配置后即可启用并启动插件。'
          : result.message || '可在插件管理中查看日志。'}
      </p>
      <div className="flex gap-2">
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            onClose();
            onResult({ kind: result.kind, pluginId: result.id });
          }}
        >
          {result.kind === 'config' ? '配置插件' : '查看日志'}
        </Button>
      </div>
    </div>
  );
}

export function AddPreviewPanel({
  current,
  ack,
  setAck,
  backup,
  setBackup,
}: {
  current: PluginHostPreview;
  ack: boolean;
  setAck: (value: boolean) => void;
  backup: boolean;
  setBackup: (value: boolean) => void;
}) {
  return (
    <div className="space-y-4 rounded-md border border-border-soft bg-surface p-3">
      <PreviewInfo preview={current} />
      {current.action === 'error' ? (
        <div role="alert" className="text-meta text-danger">
          {current.error
            ? `${errorLabel(current.error.code)}：${current.error.message}`
            : '无法安装该插件'}
        </div>
      ) : (
        <PreviewPermissions preview={current} />
      )}
      {current.action === 'upgrade' ? (
        <UpgradeFields
          preview={current}
          ack={ack}
          onAck={setAck}
          backup={backup}
          onBackup={setBackup}
        />
      ) : current.action === 'install' ? (
        <label
          htmlFor="plugin-ack-risk"
          className="flex items-center gap-2 text-label text-text-soft"
        >
          <Checkbox
            id="plugin-ack-risk"
            checked={ack}
            data-testid="plugin-ack-risk"
            onCheckedChange={(value) => setAck(value === true)}
          />
          我已知晓风险，仅安装可信插件
        </label>
      ) : null}
    </div>
  );
}

export function AddDialogForm({
  state,
  current,
  isUpgrade,
  onTab,
  previewError,
  submitState,
}: {
  state: AddDialogState;
  current: PluginHostPreview | null;
  isUpgrade: boolean;
  onTab: (next: AddSourceTab) => void;
  previewError: MutationView;
  submitState: MutationView & { isPending: boolean };
}) {
  return (
    <>
      <AddSourceFields state={state} onTab={onTab} />
      {previewError.isError ? <ErrorPanel error={previewError.error} title="预览失败" /> : null}
      {current ? (
        <AddPreviewPanel
          current={current}
          ack={state.ack}
          setAck={state.setAck}
          backup={state.backup}
          setBackup={state.setBackup}
        />
      ) : null}
      {submitState.isPending ? (
        <ProgressPanel label={isUpgrade ? '正在升级插件' : '正在安装插件'} />
      ) : null}
      {submitState.isError ? (
        <ErrorPanel error={submitState.error} title={isUpgrade ? '升级失败' : '安装失败'} />
      ) : null}
    </>
  );
}

function AddPreviewButton({
  state,
  pending,
  onPreview,
}: {
  state: AddDialogState;
  pending: boolean;
  onPreview: () => void;
}) {
  return (
    <Button
      variant="primary"
      data-testid="plugin-preview"
      loading={pending}
      loadingLabel="正在解析"
      disabled={
        state.tab === 'git' ? !state.repoUrl.trim() : !state.file || Boolean(state.fileError)
      }
      onClick={onPreview}
    >
      预览插件
    </Button>
  );
}

function AddSubmitButton({
  isUpgrade,
  canSubmit,
  ack,
  pending,
  onSubmit,
}: {
  isUpgrade: boolean;
  canSubmit: boolean;
  ack: boolean;
  pending: boolean;
  onSubmit: () => void;
}) {
  return (
    <Button
      variant="primary"
      data-testid="plugin-install-submit"
      loading={pending}
      loadingLabel={isUpgrade ? '升级中' : '安装中'}
      disabled={!canSubmit}
      title={!ack ? '请先勾选风险确认' : undefined}
      onClick={onSubmit}
    >
      {isUpgrade ? '确认升级' : '安装并启动'}
    </Button>
  );
}

export function AddDialogFooter({
  state,
  current,
  isUpgrade,
  canSubmit,
  previewPending,
  submitPending,
  onClose,
  onPreview,
  onSubmit,
}: {
  state: AddDialogState;
  current: PluginHostPreview | null;
  isUpgrade: boolean;
  canSubmit: boolean;
  previewPending: boolean;
  submitPending: boolean;
  onClose: () => void;
  onPreview: () => void;
  onSubmit: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={onClose} disabled={submitPending}>
        取消
      </Button>
      {!current ? (
        <AddPreviewButton state={state} pending={previewPending} onPreview={onPreview} />
      ) : (
        <AddSubmitButton
          isUpgrade={isUpgrade}
          canSubmit={canSubmit}
          ack={state.ack}
          pending={submitPending}
          onSubmit={onSubmit}
        />
      )}
    </DialogFooter>
  );
}
