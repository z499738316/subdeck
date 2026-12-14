import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { type BackupConfig, type BackupFieldErrors, type BackupFormValues } from './backup-model';

const CLEAR_PLACEHOLDER = '保存后将清除已保存值，请重新填写';
const SAVED_SECRET_PLACEHOLDER = '保存过 ••••••••，留空保持不变。';

type TextField = 'remoteUrl' | 'remoteUsername' | 'remotePassword' | 'remoteRetention';

function secretPlaceholder(saved: boolean, clear: boolean): string | undefined {
  if (clear) return CLEAR_PLACEHOLDER;
  return saved ? SAVED_SECRET_PLACEHOLDER : undefined;
}

function RemoteSwitchRow({
  values,
  disabled,
  onChange,
}: {
  values: BackupFormValues;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
      <div className="min-w-0">
        <label
          id="backup-remote-label"
          htmlFor="backup-remote-enabled"
          className="text-body font-medium text-text"
        >
          开启异地副本
        </label>
        <p id="backup-remote-hint" className="text-hint text-dim">
          上传到 WebDAV，仅 HTTPS。
        </p>
      </div>
      <Switch
        id="backup-remote-enabled"
        data-testid="field-backup-remote-enabled"
        checked={values.remoteEnabled}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-labelledby="backup-remote-label"
        aria-describedby="backup-remote-hint"
      />
    </div>
  );
}

function ClearCredentialsButton({
  values,
  onToggle,
}: {
  values: BackupFormValues;
  onToggle: () => void;
}) {
  const clear = values.clearRemoteCredentials;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={clear}
      aria-label={clear ? '取消清除远程凭据' : '清除远程凭据'}
      onClick={onToggle}
      data-testid="action-backup-clear-credentials"
    >
      {clear ? '取消清除' : '清除凭据…'}
    </Button>
  );
}

function RemoteUrlField({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="WebDAV 地址"
      htmlFor="backup-remote-url"
      hint="仅 HTTPS；目录需已存在。"
      error={error}
      className="md:col-span-2"
    >
      <Input
        id="backup-remote-url"
        data-testid="field-backup-remote-url"
        type="url"
        inputMode="url"
        placeholder="https://example.com/dav/backups/"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function RemoteUsernameField({
  value,
  config,
  clear,
  error,
  onChange,
}: {
  value: string;
  config: BackupConfig;
  clear: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField label="用户名" htmlFor="backup-remote-username" error={error}>
      <Input
        id="backup-remote-username"
        data-testid="field-backup-remote-username"
        type="text"
        autoComplete="off"
        spellCheck={false}
        maxLength={128}
        placeholder={secretPlaceholder(config.hasRemoteUsername, clear)}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function RemotePasswordField({
  value,
  config,
  clear,
  error,
  onChange,
}: {
  value: string;
  config: BackupConfig;
  clear: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="密码"
      htmlFor="backup-remote-password"
      hint="留空保持不变；不会回显。"
      error={error}
    >
      <Input
        id="backup-remote-password"
        data-testid="field-backup-remote-password"
        type="password"
        autoComplete="new-password"
        maxLength={256}
        placeholder={secretPlaceholder(config.hasRemotePassword, clear)}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function RemoteRetentionField({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="远程保留份数"
      htmlFor="backup-remote-retention"
      hint="1–30；关闭远程时不生效。"
      error={error}
    >
      <Input
        id="backup-remote-retention"
        data-testid="field-backup-remote-retention"
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function ClearCredentialsRow({
  values,
  onToggle,
}: {
  values: BackupFormValues;
  onToggle: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 md:col-span-2">
      <ClearCredentialsButton values={values} onToggle={onToggle} />
      {values.clearRemoteCredentials ? (
        <p className="text-hint text-warn">保存后清除远程凭据，上传会失败，直到重新填写用户名。</p>
      ) : null}
    </div>
  );
}

function RemoteCredentialFields({
  values,
  config,
  errors,
  onTextChange,
  onToggleClear,
}: {
  values: BackupFormValues;
  config: BackupConfig;
  errors: BackupFieldErrors;
  onTextChange: (field: TextField, value: string) => void;
  onToggleClear: () => void;
}) {
  const clear = values.clearRemoteCredentials;
  const hasSaved = config.hasRemoteUsername || config.hasRemotePassword;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <RemoteUrlField
        value={values.remoteUrl}
        error={errors.remoteUrl}
        onChange={(value) => onTextChange('remoteUrl', value)}
      />
      <RemoteUsernameField
        value={values.remoteUsername}
        config={config}
        clear={clear}
        error={errors.remoteUsername}
        onChange={(value) => onTextChange('remoteUsername', value)}
      />
      <RemotePasswordField
        value={values.remotePassword}
        config={config}
        clear={clear}
        error={errors.remotePassword}
        onChange={(value) => onTextChange('remotePassword', value)}
      />
      <RemoteRetentionField
        value={values.remoteRetention}
        error={errors.remoteRetention}
        onChange={(value) => onTextChange('remoteRetention', value)}
      />
      {hasSaved || clear ? <ClearCredentialsRow values={values} onToggle={onToggleClear} /> : null}
    </div>
  );
}

function ClosedRemote({ config }: { config: BackupConfig }) {
  if (!config.hasRemoteUsername && !config.hasRemotePassword) {
    return <p className="text-meta text-muted">开启后填写 WebDAV 地址与凭据。</p>;
  }
  return <p className="text-meta text-muted">用户名与密码保存过。</p>;
}

function ClosedRemoteRow({
  config,
  values,
  onToggleClear,
}: {
  config: BackupConfig;
  values: BackupFormValues;
  onToggleClear: () => void;
}) {
  const hasSaved = config.hasRemoteUsername || config.hasRemotePassword;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <ClosedRemote config={config} />
        {hasSaved || values.clearRemoteCredentials ? (
          <ClearCredentialsButton values={values} onToggle={onToggleClear} />
        ) : null}
      </div>
      {values.clearRemoteCredentials ? (
        <p className="text-hint text-warn">保存后清除远程凭据，上传会失败，直到重新填写用户名。</p>
      ) : null}
    </div>
  );
}

function RemoteNotes() {
  return (
    <div className="flex flex-col gap-1 text-hint text-dim">
      <p>内网、环回与元数据地址会被拒绝。</p>
      <p>关闭或修改地址不会删除旧目录中的备份。</p>
      <p>保存后用「立即备份」验证连接。</p>
    </div>
  );
}

export function BackupRemoteFields({
  values,
  config,
  errors,
  disabled,
  onRemoteEnabledChange,
  onTextChange,
  onToggleClear,
}: {
  values: BackupFormValues;
  config: BackupConfig;
  errors: BackupFieldErrors;
  disabled: boolean;
  onRemoteEnabledChange: (value: boolean) => void;
  onTextChange: (field: TextField, value: string) => void;
  onToggleClear: () => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3" disabled={disabled}>
      <legend className="text-label font-medium text-text">异地副本（WebDAV）</legend>
      <RemoteSwitchRow values={values} disabled={disabled} onChange={onRemoteEnabledChange} />
      {values.remoteEnabled ? (
        <RemoteCredentialFields
          values={values}
          config={config}
          errors={errors}
          onTextChange={onTextChange}
          onToggleClear={onToggleClear}
        />
      ) : (
        <ClosedRemoteRow config={config} values={values} onToggleClear={onToggleClear} />
      )}
      <RemoteNotes />
    </fieldset>
  );
}
