import type { UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { NativeSelect, Textarea } from '@/components/ui/input';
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

function WebhookTemplateActions({
  clear,
  savedTemplate,
  onRequestClear,
  onCancelClear,
}: {
  clear: ClearFlags;
  savedTemplate: boolean;
  onRequestClear: (field: keyof ClearFlags) => void;
  onCancelClear: (field: keyof ClearFlags) => void;
}) {
  if (!savedTemplate) return null;
  return (
    <div>
      {clear.bodyTemplate ? (
        <Button
          type="button"
          variant="ghost"
          aria-label="取消清除请求体模板"
          onClick={() => onCancelClear('bodyTemplate')}
        >
          取消清除
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          aria-label="清除保存的请求体模板"
          onClick={() => onRequestClear('bodyTemplate')}
        >
          清除模板…
        </Button>
      )}
    </div>
  );
}

function WebhookBodyFields({ form, channel, saved, clear, onRequestClear, onCancelClear }: Shared) {
  const format = form.watch('bodyFormat');
  const savedTemplate = saved && metaFlag(channel, 'hasBodyTemplate');
  return (
    <div className="flex flex-col gap-3">
      <FormField
        label="请求体格式"
        htmlFor="channel-body-format"
        error={errorOf(form, 'bodyFormat')}
        hint="标准 JSON 适合自定义接收端；飞书文本/飞书卡片可直接对接飞书群机器人；自定义模板支持占位符。"
      >
        <NativeSelect
          id="channel-body-format"
          data-testid="field-channel-body-format"
          {...form.register('bodyFormat')}
        >
          <option value="standard">标准 JSON</option>
          <option value="feishu">飞书文本</option>
          <option value="feishu-card">飞书卡片</option>
          <option value="custom">自定义 JSON 模板</option>
        </NativeSelect>
      </FormField>
      {format === 'custom' ? (
        <FormField
          label="自定义模板"
          htmlFor="channel-body-template"
          error={errorOf(form, 'bodyTemplate')}
          hint="支持 {{title}}、{{message}}、{{event}}、{{object}}、{{timestamp}}；占位符必须放在字符串内。"
        >
          <Textarea
            id="channel-body-template"
            data-testid="field-channel-body-template"
            rows={6}
            maxLength={8192}
            value={form.watch('bodyTemplate')}
            onChange={(event) => form.setValue('bodyTemplate', event.target.value)}
            placeholder={
              clear.bodyTemplate
                ? '保存后清除模板，可重新填写'
                : savedTemplate
                  ? '当前模板，留空保持不变'
                  : '{"text":"{{title}}\n{{message}}"}'
            }
          />
        </FormField>
      ) : null}
      {format === 'custom' ? (
        <WebhookTemplateActions
          clear={clear}
          savedTemplate={savedTemplate}
          onRequestClear={onRequestClear}
          onCancelClear={onCancelClear}
        />
      ) : null}
    </div>
  );
}

function WebhookHeaderNameField({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  const savedHeaderName = saved ? String(channel?.meta?.headerName ?? '') : '';
  return (
    <ChannelSecretField
      id="channel-header-name"
      testId="field-channel-header-name"
      label="鉴权头名称"
      secret={false}
      value={form.watch('headerName')}
      onChange={(value) => form.setValue('headerName', value)}
      saved={Boolean(savedHeaderName)}
      clear={clear.headerName}
      onRequestClear={() => onRequestClear('headerName')}
      onCancelClear={() => onCancelClear('headerName')}
      error={errorOf(form, 'headerName')}
      hint={savedHeaderName ? '留空保持原值；清除点右侧按钮。' : '可选，例如 Authorization。'}
      newPlaceholder=""
      savedPlaceholder={`当前 ${savedHeaderName || '****'}，留空保持不变`}
      clearPlaceholder="保存后清除鉴权头，可重新填写"
      maxLength={100}
    />
  );
}

function WebhookHeaderValueField({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  const cleared = clear.headerName;
  const savedHeaderValue = saved && metaFlag(channel, 'hasHeaderValue');
  return (
    <ChannelSecretField
      id="channel-header-value"
      testId="field-channel-header-value"
      label="鉴权头值"
      value={form.watch('headerValue')}
      onChange={(value) => form.setValue('headerValue', value)}
      saved={savedHeaderValue && !cleared}
      clear={clear.headerValue && !cleared}
      disabled={cleared}
      onRequestClear={() => onRequestClear('headerValue')}
      onCancelClear={() => onCancelClear('headerValue')}
      error={cleared ? undefined : errorOf(form, 'headerValue')}
      hint={cleared ? '随鉴权头名称清除' : '可选，值会加密保存。'}
      newPlaceholder={cleared ? '随鉴权头名称清除' : '可选，加密保存'}
      maxLength={2048}
    />
  );
}

function WebhookAuthFields(props: Shared) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <WebhookHeaderNameField {...props} />
      <WebhookHeaderValueField {...props} />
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
        savedPlaceholder={`当前 ${savedMask(channel) || '****'}，留空保持不变`}
        clearPlaceholder="保存后清除地址；重新填写前无法发送"
        maxLength={2048}
      />
      <WebhookBodyFields
        form={form}
        channel={channel}
        saved={saved}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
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
