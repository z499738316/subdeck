import * as React from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import { FormField } from '@/components/common/form-field';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';
import {
  tokenEnabledError,
  validateEditorForm,
  type EditorFieldErrors,
  type EditorForm,
  type TokenAction,
} from './editor-schema';
import { publicAbsoluteUrl } from './editor-utils';
import { RuleShapeFields } from './rule-shape-fields';
import { SecretSettingsSection } from './secret-settings-section';
import { SwitchRow } from './settings-switch-row';

export interface ResourceSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resource: ResourceDetail;
  form: EditorForm;
  hasStoredToken: boolean;
  saving: boolean;
  submitError: string | null;
  fieldErrors: EditorFieldErrors;
  onSubmit: (patch: Partial<EditorForm>, tokenAction: TokenAction) => Promise<boolean>;
  onSynced: () => Promise<unknown>;
}

function useSettingsDialogState(props: ResourceSettingsDialogProps) {
  const [local, setLocal] = React.useState<EditorForm>(props.form);
  const [attempted, setAttempted] = React.useState(false);
  const [secretEnabled, setSecretEnabled] = React.useState(props.hasStoredToken);
  const [newToken, setNewToken] = React.useState('');
  const [rotating, setRotating] = React.useState(false);

  React.useEffect(() => {
    if (!props.open) return;
    setLocal(props.form);
    setSecretEnabled(props.hasStoredToken);
    setNewToken('');
    setRotating(false);
    setAttempted(false);
  }, [props.open, props.form, props.hasStoredToken]);

  const update = (patch: Partial<EditorForm>) => setLocal((current) => ({ ...current, ...patch }));
  const localErrors = attempted ? validateEditorForm(local) : {};
  const errors = { ...localErrors, ...props.fieldErrors };
  const computeTokenError = () =>
    tokenEnabledError({
      enabled: secretEnabled,
      hasStored: props.hasStoredToken,
      newToken,
      rotating,
    });
  const tokenError = attempted ? computeTokenError() : null;
  const tokenAction: TokenAction = !secretEnabled
    ? props.hasStoredToken
      ? { kind: 'clear' }
      : { kind: 'keep' }
    : newToken.trim() || rotating
      ? { kind: 'set', value: newToken.trim() }
      : { kind: 'keep' };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    // 用本次渲染的即时值校验，不能依赖 setAttempted 之前的旧 tokenError。
    if (Object.keys(validateEditorForm(local)).length || computeTokenError()) return;
    if (await props.onSubmit(local, tokenAction)) props.onOpenChange(false);
  };
  return {
    local,
    update,
    errors,
    tokenError,
    submit,
    secret: {
      enabled: secretEnabled,
      setEnabled: setSecretEnabled,
      newToken,
      setNewToken,
      rotating,
      setRotating,
    },
  };
}

export function ResourceSettingsDialog(props: ResourceSettingsDialogProps) {
  const state = useSettingsDialogState(props);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="lg" data-testid="dialog-resource-settings">
        <form
          onSubmit={(event) => void state.submit(event)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogHeader>
            <DialogTitle>资源设置</DialogTitle>
            <DialogDescription>
              保存设置会同时保存编辑区内容；访问密钥保存后不可回显。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-5">
            <SettingsBasics
              resource={props.resource}
              local={state.local}
              errors={state.errors}
              update={state.update}
            />
            <SettingsSource
              resource={props.resource}
              local={state.local}
              errors={state.errors}
              update={state.update}
              onSynced={props.onSynced}
            />
            <section className="flex flex-col gap-2">
              <h3 className="text-title-sm font-semibold text-text">访问密钥</h3>
              <SecretSettingsSection
                enabled={state.secret.enabled}
                hasStoredToken={props.hasStoredToken}
                newToken={state.secret.newToken}
                rotating={state.secret.rotating}
                publicPath={props.resource.publicPath}
                tokenError={state.tokenError}
                getToken={() => secretVault.get(resourceSecretKey(props.resource.id))}
                onEnabledChange={state.secret.setEnabled}
                onNewTokenChange={state.secret.setNewToken}
                onRotate={() => state.secret.setRotating(true)}
                onCancelRotate={() => state.secret.setRotating(false)}
                onClear={() => {
                  state.secret.setEnabled(false);
                  state.secret.setNewToken('');
                  state.secret.setRotating(false);
                }}
              />
            </section>
            {props.submitError ? (
              <p
                role="alert"
                className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-body text-danger"
              >
                {props.submitError}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => props.onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" loading={props.saving}>
              保存设置
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SettingsBasics({
  resource,
  local,
  errors,
  update,
}: {
  resource: ResourceDetail;
  local: EditorForm;
  errors: EditorFieldErrors;
  update: (patch: Partial<EditorForm>) => void;
}) {
  return (
    <section className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <FormField label="名称" required error={errors.name} counter={`${local.name.length}/80`}>
        <Input
          value={local.name}
          maxLength={80}
          onChange={(event) => update({ name: event.target.value })}
          data-testid="field-name"
        />
      </FormField>
      <FormField label="Slug（只读）" hint="创建后不可修改，公开链接随 slug 固定。">
        <Input value={resource.slug} readOnly disabled data-testid="field-slug" />
      </FormField>
      <FormField
        label="描述"
        error={errors.description}
        counter={`${local.description.length}/500`}
        className="lg:col-span-2"
      >
        <Input
          value={local.description}
          maxLength={500}
          onChange={(event) => update({ description: event.target.value })}
          data-testid="field-description"
        />
      </FormField>
      <SwitchRow
        id="field-enabled"
        title="启用资源"
        description="停用后公开链接返回 404，编辑不受影响。"
        checked={local.enabled}
        onCheckedChange={(checked) => update({ enabled: checked })}
      />
      <div className="lg:col-span-2">
        <FormField label="公开路径" hint="管理链接不含访问密钥。">
          <div className="flex flex-wrap items-center gap-1.5">
            <code className="min-w-0 flex-1 break-all rounded-sm border border-border bg-surface-sunken px-2.5 py-2 text-meta text-text-soft">
              {publicAbsoluteUrl(resource.publicPath)}
            </code>
            <CopyButton
              value={publicAbsoluteUrl(resource.publicPath)}
              label="复制"
              objectLabel="公开路径"
              variant="secondary"
            />
          </div>
        </FormField>
      </div>
    </section>
  );
}

function SettingsSource({
  resource,
  local,
  errors,
  update,
  onSynced,
}: {
  resource: ResourceDetail;
  local: EditorForm;
  errors: EditorFieldErrors;
  update: (patch: Partial<EditorForm>) => void;
  onSynced: () => Promise<unknown>;
}) {
  const sync = useSourceSync(resource, onSynced);
  const isProxyRules = resource.kind === 'rules' && resource.ruleType === 'proxy';
  return (
    <section className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <SourceFields resource={resource} local={local} errors={errors} update={update} sync={sync} />
      {isProxyRules ? <RuleShapeFields local={local} update={update} /> : null}
      {sync.error ? (
        <p role="alert" className="text-meta text-danger lg:col-span-2">
          同步失败：{sync.error}
        </p>
      ) : null}
      <ConfirmDialog
        open={sync.confirmOpen}
        onOpenChange={sync.setConfirmOpen}
        title="立即从来源同步？"
        description="会用来源内容覆盖当前编辑内容并生成新版本；未保存修改会丢失。"
        tone="danger"
        confirmLabel="开始同步"
        onConfirm={sync.run}
      />
    </section>
  );
}

function useSourceSync(resource: ResourceDetail, onSynced: () => Promise<unknown>) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const run = async () => {
    setConfirmOpen(false);
    setSyncing(true);
    setError(null);
    try {
      const result = (await api.syncResource(resource.id, { revision: resource.revision })) as {
        changed?: boolean;
      };
      toast.success(result.changed ? '来源已同步并生成新版本' : '来源已检查，内容无变化');
      await onSynced();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSyncing(false);
    }
  };
  return { confirmOpen, setConfirmOpen, syncing, error, run };
}

function SourceFields({
  resource,
  local,
  errors,
  update,
  sync,
}: {
  resource: ResourceDetail;
  local: EditorForm;
  errors: EditorFieldErrors;
  update: (patch: Partial<EditorForm>) => void;
  sync: ReturnType<typeof useSourceSync>;
}) {
  return (
    <>
      <FormField
        label="来源地址"
        error={errors.sourceUrl}
        hint="http(s)，不能包含凭据。"
        className="lg:col-span-2"
      >
        <Input
          value={local.sourceUrl}
          maxLength={2048}
          spellCheck={false}
          onChange={(event) => update({ sourceUrl: event.target.value })}
          data-testid="field-source-url"
        />
      </FormField>
      <FormField
        label="拉取间隔（秒）"
        error={errors.interval}
        hint="公开订阅缓存刷新间隔，最小 60 秒。"
      >
        <Input
          type="number"
          min={60}
          max={2592000}
          value={local.interval}
          onChange={(event) => update({ interval: Number(event.target.value) })}
          data-testid="field-interval"
        />
      </FormField>
      <FormField
        label="自动更新间隔（分钟）"
        error={errors.sourceIntervalMinutes}
        hint="5–43200 分钟。"
      >
        <Input
          type="number"
          min={5}
          max={43200}
          value={local.sourceIntervalMinutes}
          onChange={(event) => update({ sourceIntervalMinutes: Number(event.target.value) })}
          data-testid="field-source-interval"
        />
      </FormField>
      <SwitchRow
        id="field-source-auto-update"
        title="自动更新来源"
        description="按间隔抓取来源并生成新版本。"
        checked={local.sourceAutoUpdate}
        onCheckedChange={(checked) => update({ sourceAutoUpdate: checked })}
      />
      <div className="flex flex-wrap items-end gap-2">
        <Button
          variant="secondary"
          disabled={!resource.sourceUrl}
          loading={sync.syncing}
          onClick={() => sync.setConfirmOpen(true)}
          data-testid="action-sync-source"
        >
          <RefreshCw aria-hidden className="size-3.5" />
          立即同步
        </Button>
        {!resource.sourceUrl ? <span className="text-meta text-muted">先保存来源地址</span> : null}
      </div>
    </>
  );
}
