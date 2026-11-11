import { KeyRound } from 'lucide-react';
import { SecretField } from '@/components/common/secret-field';
import { Switch } from '@/components/ui/switch';

export interface SecretSettingsSectionProps {
  enabled: boolean;
  hasStoredToken: boolean;
  newToken: string;
  rotating: boolean;
  tokenError?: string | null;
  onEnabledChange: (enabled: boolean) => void;
  onNewTokenChange: (value: string) => void;
  onRotate: () => void;
  onCancelRotate: () => void;
  onClear: () => void;
}

export function SecretSettingsSection(props: SecretSettingsSectionProps) {
  return (
    <div className="flex flex-col gap-3">
      <SecretToggle
        enabled={props.enabled}
        hasStoredToken={props.hasStoredToken}
        onEnabledChange={props.onEnabledChange}
        onNewTokenChange={props.onNewTokenChange}
      />
      {props.enabled ? (
        <SecretField
          id="field-access-token"
          mode={
            props.newToken || props.rotating ? 'new' : props.hasStoredToken ? 'stored' : 'unset'
          }
          value={props.newToken}
          onChange={props.onNewTokenChange}
          hasValue={props.hasStoredToken}
          minLength={6}
          label="访问密钥"
          hint={
            props.newToken || props.rotating
              ? '保存后仅显示一次，请立即复制。'
              : '受保护链接会在复制时拼接密钥；页面不会回显已存值。'
          }
          onRotate={props.onRotate}
          onClear={props.onClear}
        />
      ) : (
        <p className="rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn">
          {props.hasStoredToken
            ? '访问密钥当前已关闭；点击保存会清除服务端已存密钥。'
            : '访问密钥当前未设置。打开开关可设置新的密钥。'}
        </p>
      )}
      {props.tokenError ? (
        <p role="alert" className="text-meta text-danger">
          {props.tokenError}
        </p>
      ) : null}
      {props.enabled && props.rotating ? (
        <button
          type="button"
          className="self-start text-meta text-accent underline-offset-4 hover:underline"
          onClick={() => {
            props.onNewTokenChange('');
            props.onCancelRotate();
          }}
        >
          取消输入新密钥，保留已存密钥
        </button>
      ) : null}
    </div>
  );
}

function SecretToggle({
  enabled,
  hasStoredToken,
  onEnabledChange,
  onNewTokenChange,
}: {
  enabled: boolean;
  hasStoredToken: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onNewTokenChange: (value: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface p-3">
      <div>
        <div className="flex items-center gap-1.5 text-label font-medium text-text">
          <KeyRound aria-hidden className="size-3.5 text-muted" />
          启用访问密钥
        </div>
        <p className="mt-0.5 text-meta text-muted">
          {hasStoredToken ? '服务端已保存密钥，值不会回显。' : '公开链接当前不受密钥保护。'}
          关闭后保存会清除现有密钥；管理链接始终不含 token。
        </p>
      </div>
      <Switch
        id="field-access-key-enabled"
        checked={enabled}
        onCheckedChange={(next) => {
          onEnabledChange(next);
          if (!next) onNewTokenChange('');
        }}
        aria-label="启用访问密钥"
        data-testid="field-access-key-enabled"
      />
    </div>
  );
}
