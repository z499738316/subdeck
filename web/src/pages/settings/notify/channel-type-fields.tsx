import type { UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { ChannelSecretField } from './channel-secret-field';
import { errorOf, metaFlag, savedMask, type Shared } from './channel-type-shared';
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
  const type = props.form.watch('type');
  if (type === 'email') return <EmailFields {...props} />;
  return <WebhookFields {...props} />;
}
