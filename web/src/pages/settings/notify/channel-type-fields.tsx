import type { UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { ChannelSecretField } from './channel-secret-field';
import { errorOf, hasSecret, metaFlag, savedMask, type Shared } from './channel-type-shared';
import { BarkFields, GotifyFields, NtfyFields } from './channel-type-extra-fields';
import { EmailFields } from './channel-type-email-fields';
import type { ChannelFormValues, ClearFlags } from './notify-model';

export interface ChannelTypeFieldsProps {
  form: UseFormReturn<ChannelFormValues>;
  channel: NotificationChannelView | null;
  saved: boolean;
  clear: ClearFlags;
  onRequestClear: (field: keyof ClearFlags) => void;
  onCancelClear: (field: keyof ClearFlags) => void;
}

function FeishuFields({ form, channel, saved, clear, onRequestClear, onCancelClear }: Shared) {
  const savedUrl = saved && Boolean(savedMask(channel) || hasSecret(channel));
  return (
    <ChannelSecretField
      id="channel-url"
      testId="field-channel-url"
      label="Webhook 地址"
      secret={false}
      value={form.watch('url')}
      onChange={(value) => form.setValue('url', value)}
      saved={savedUrl}
      clear={clear.url}
      onRequestClear={() => onRequestClear('url')}
      onCancelClear={() => onCancelClear('url')}
      error={errorOf(form, 'url')}
      hint="在飞书群 → 设置 → 群机器人 → 添加自定义机器人，复制 Webhook 地址；只支持 open.feishu.cn 官方地址。"
      newPlaceholder="https://open.feishu.cn/open-apis/bot/v2/hook/…"
      savedPlaceholder={`已保存 ${savedMask(channel) || '****'}，留空保持不变`}
      maxLength={2048}
    />
  );
}

function PushplusFields({ form, channel, saved, clear, onRequestClear, onCancelClear }: Shared) {
  return (
    <ChannelSecretField
      id="channel-token"
      testId="field-channel-token"
      label="Token"
      value={form.watch('token')}
      onChange={(value) => form.setValue('token', value)}
      saved={saved && hasSecret(channel)}
      clear={clear.token}
      onRequestClear={() => onRequestClear('token')}
      onCancelClear={() => onCancelClear('token')}
      error={errorOf(form, 'token')}
      hint="在 PushPlus 微信扫码登录后获取 token；需完成实名认证；免费额度 200 条/天、5 次/分钟。"
      newPlaceholder="PushPlus 微信扫码登录后获取的 token"
      maxLength={256}
    />
  );
}

function WebhookAuthFields({ form, channel, saved, clear, onRequestClear, onCancelClear }: Shared) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="鉴权头名称"
        htmlFor="channel-header-name"
        error={errorOf(form, 'headerName')}
        hint="可选，例如 Authorization。"
      >
        <Input
          id="channel-header-name"
          data-testid="field-channel-header-name"
          maxLength={100}
          autoComplete="off"
          spellCheck={false}
          {...form.register('headerName')}
        />
      </FormField>
      <ChannelSecretField
        id="channel-header-value"
        testId="field-channel-header-value"
        label="鉴权头值"
        value={form.watch('headerValue')}
        onChange={(value) => form.setValue('headerValue', value)}
        saved={saved && metaFlag(channel, 'hasHeaderValue')}
        clear={clear.headerValue}
        onRequestClear={() => onRequestClear('headerValue')}
        onCancelClear={() => onCancelClear('headerValue')}
        error={errorOf(form, 'headerValue')}
        hint="可选，值会加密保存。"
        newPlaceholder="可选，加密保存"
        maxLength={2048}
      />
    </div>
  );
}

function WebhookFields({ form, channel, saved, clear, onRequestClear, onCancelClear }: Shared) {
  const savedUrl = saved && Boolean(savedMask(channel));
  return (
    <div className="flex flex-col gap-3">
      <ChannelSecretField
        id="channel-url"
        testId="field-channel-url"
        label="Webhook URL"
        secret={false}
        value={form.watch('url')}
        onChange={(value) => form.setValue('url', value)}
        saved={savedUrl}
        clear={clear.url}
        onRequestClear={() => onRequestClear('url')}
        onCancelClear={() => onCancelClear('url')}
        error={errorOf(form, 'url')}
        hint="只发 POST JSON；不会发送订阅地址、token 或完整 URL。"
        newPlaceholder="https://example.com/hooks/subdeck"
        savedPlaceholder={`已保存 ${savedMask(channel) || '****'}，留空保持不变`}
        maxLength={2048}
      />
      <WebhookAuthFields
        form={form}
        channel={channel}
        saved={saved}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
      />
      <ChannelSecretField
        id="channel-signing-secret"
        testId="field-channel-signing-secret"
        label="签名密钥"
        value={form.watch('signingSecret')}
        onChange={(value) => form.setValue('signingSecret', value)}
        saved={saved && metaFlag(channel, 'hasSigningSecret')}
        clear={clear.signingSecret}
        onRequestClear={() => onRequestClear('signingSecret')}
        onCancelClear={() => onCancelClear('signingSecret')}
        error={errorOf(form, 'signingSecret')}
        hint="16–256 个字符；加密保存，只显示掩码。留空且不清除时保持原值。"
        newPlaceholder="16–256 个字符，留空表示不签名"
      />
    </div>
  );
}

export function ChannelTypeFields(props: ChannelTypeFieldsProps) {
  const { form } = props;
  const type = form.watch('type');
  if (type === 'feishu') return <FeishuFields {...props} />;
  if (type === 'pushplus') return <PushplusFields {...props} />;
  if (type === 'webhook') return <WebhookFields {...props} />;
  if (type === 'ntfy') return <NtfyFields {...props} />;
  if (type === 'bark') return <BarkFields {...props} />;
  if (type === 'email') return <EmailFields {...props} />;
  return <GotifyFields {...props} />;
}
