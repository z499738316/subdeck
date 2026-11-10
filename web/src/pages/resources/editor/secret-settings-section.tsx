import * as React from 'react';
import { KeyRound } from 'lucide-react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SecretField } from '@/components/common/secret-field';
import { Switch } from '@/components/ui/switch';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { protectedAbsoluteUrl } from './editor-utils';

export interface SecretSettingsSectionProps {
  enabled: boolean;
  hasStoredToken: boolean;
  newToken: string;
  rotating: boolean;
  publicPath: string;
  tokenError?: string | null;
  getToken: () => string | null;
  onEnabledChange: (enabled: boolean) => void;
  onNewTokenChange: (value: string) => void;
  onRotate: () => void;
  onCancelRotate: () => void;
  onClear: () => void;
}

function useProtectedCopy(publicPath: string, getToken: () => string | null) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const copy = async () => {
    const token = getToken();
    if (!token) {
      toast.warn('当前会话没有可用的访问密钥', '请先轮换密钥并保存后再复制受保护链接');
      return;
    }
    const result = await copyText(protectedAbsoluteUrl(publicPath, token));
    if (result.ok) toast.success('受保护链接已复制', '链接包含访问密钥，请勿公开分享');
    else toast.error(result.reason);
  };
  return { confirmOpen, setConfirmOpen, copy };
}

export function SecretSettingsSection(props: SecretSettingsSectionProps) {
  const { confirmOpen, setConfirmOpen, copy } = useProtectedCopy(props.publicPath, props.getToken);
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
          onCopyLink={() => setConfirmOpen(true)}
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
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="复制受保护的链接？"
        description="链接包含访问密钥，请勿公开分享。密钥只写入剪贴板，不会显示在页面或地址栏。"
        confirmLabel="复制链接"
        onConfirm={() => {
          setConfirmOpen(false);
          void copy();
        }}
      />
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
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border bg-surface p-3">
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
