import { FormField } from '@/components/common/form-field';
import { Input, NativeSelect } from '@/components/ui/input';
import { ChannelSecretField } from './channel-secret-field';
import { errorOf, hasSecret, savedMask, type Shared } from './channel-type-shared';

export function NtfyServerFields({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  const savedUrl = saved && Boolean(savedMask(channel));
  return (
    <ChannelSecretField
      id="channel-url"
      testId="field-channel-url"
      label="服务器地址"
      secret={false}
      value={form.watch('url')}
      onChange={(value) => form.setValue('url', value)}
      saved={savedUrl}
      clear={clear.url}
      onRequestClear={() => onRequestClear('url')}
      onCancelClear={() => onCancelClear('url')}
      error={errorOf(form, 'url')}
      hint="默认 https://ntfy.sh；自建服务器支持 http/https。"
      newPlaceholder="https://ntfy.sh"
      savedPlaceholder={`已保存 ${savedMask(channel) || '****'}，留空保持不变`}
      maxLength={2048}
    />
  );
}

function NtfyTopicTokenFields({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="topic"
        htmlFor="channel-topic"
        error={errorOf(form, 'topic')}
        hint="1–64 个字符，仅字母、数字、下划线、短横线。"
      >
        <Input
          id="channel-topic"
          data-testid="field-channel-topic"
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          placeholder={saved ? '已保存，留空保持不变' : '例如：subdeck-alerts'}
          {...form.register('topic')}
        />
      </FormField>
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
        hint="可选；填写后会以 Authorization: Bearer 发送。"
        newPlaceholder="可选，私有 topic 的访问令牌"
        maxLength={512}
      />
    </div>
  );
}

export function NtfyOptionsFields({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  return (
    <>
      <NtfyTopicTokenFields
        form={form}
        channel={channel}
        saved={saved}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField
          label="优先级"
          htmlFor="channel-priority"
          error={errorOf(form, 'priority')}
          hint="1–5，默认 3。"
        >
          <Input
            id="channel-priority"
            data-testid="field-channel-priority"
            type="number"
            min={1}
            max={5}
            step={1}
            {...form.register('priority')}
          />
        </FormField>
        <FormField
          label="tags"
          htmlFor="channel-tags"
          error={errorOf(form, 'tags')}
          hint="逗号分隔，最多 10 个，每个 1–32 字符。"
        >
          <Input
            id="channel-tags"
            data-testid="field-channel-tags"
            placeholder="备份,体检"
            maxLength={400}
            autoComplete="off"
            spellCheck={false}
            {...form.register('tags')}
          />
        </FormField>
      </div>
    </>
  );
}

export function NtfyFields(props: Shared) {
  return (
    <div className="flex flex-col gap-3">
      <NtfyServerFields {...props} />
      <NtfyOptionsFields {...props} />
    </div>
  );
}

function BarkAddressKeyFields({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  const savedUrl = saved && Boolean(savedMask(channel));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <ChannelSecretField
        id="channel-url"
        testId="field-channel-url"
        label="服务器地址"
        secret={false}
        value={form.watch('url')}
        onChange={(value) => form.setValue('url', value)}
        saved={savedUrl}
        clear={clear.url}
        onRequestClear={() => onRequestClear('url')}
        onCancelClear={() => onCancelClear('url')}
        error={errorOf(form, 'url')}
        hint="默认 https://api.day.app；支持自建 Bark 服务。"
        newPlaceholder="https://api.day.app"
        savedPlaceholder={`已保存 ${savedMask(channel) || '****'}，留空保持不变`}
        maxLength={2048}
      />
      <ChannelSecretField
        id="channel-key"
        testId="field-channel-key"
        label="device key"
        value={form.watch('key')}
        onChange={(value) => form.setValue('key', value)}
        saved={saved && hasSecret(channel)}
        clear={clear.key}
        onRequestClear={() => onRequestClear('key')}
        onCancelClear={() => onCancelClear('key')}
        error={errorOf(form, 'key')}
        hint="在 Bark App 首页复制设备 key。"
        newPlaceholder="Bark App 中的设备 key"
        maxLength={256}
      />
    </div>
  );
}

export function BarkFields({ form, channel, saved, clear, onRequestClear, onCancelClear }: Shared) {
  return (
    <div className="flex flex-col gap-3">
      <BarkAddressKeyFields
        form={form}
        channel={channel}
        saved={saved}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="group" htmlFor="channel-group" error={errorOf(form, 'group')}>
          <Input
            id="channel-group"
            data-testid="field-channel-group"
            maxLength={64}
            placeholder="可选，例如 订阅控制台"
            autoComplete="off"
            {...form.register('group')}
          />
        </FormField>
        <FormField label="sound" htmlFor="channel-sound" error={errorOf(form, 'sound')}>
          <Input
            id="channel-sound"
            data-testid="field-channel-sound"
            maxLength={64}
            placeholder="可选，例如 alarm"
            autoComplete="off"
            {...form.register('sound')}
          />
        </FormField>
      </div>
      <FormField label="level" htmlFor="channel-level" error={errorOf(form, 'level')}>
        <NativeSelect
          id="channel-level"
          data-testid="field-channel-level"
          {...form.register('level')}
        >
          <option value="active">active（默认）</option>
          <option value="timeSensitive">timeSensitive</option>
          <option value="passive">passive</option>
        </NativeSelect>
      </FormField>
    </div>
  );
}

function GotifyAddressTokenFields({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  const savedUrl = saved && Boolean(savedMask(channel));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <ChannelSecretField
        id="channel-url"
        testId="field-channel-url"
        label="服务器地址"
        secret={false}
        value={form.watch('url')}
        onChange={(value) => form.setValue('url', value)}
        saved={savedUrl}
        clear={clear.url}
        onRequestClear={() => onRequestClear('url')}
        onCancelClear={() => onCancelClear('url')}
        error={errorOf(form, 'url')}
        hint="Gotify 服务根地址，不要带 /message。"
        newPlaceholder="https://gotify.example"
        savedPlaceholder={`已保存 ${savedMask(channel) || '****'}，留空保持不变`}
        maxLength={2048}
      />
      <ChannelSecretField
        id="channel-token"
        testId="field-channel-token"
        label="app token"
        value={form.watch('token')}
        onChange={(value) => form.setValue('token', value)}
        saved={saved && hasSecret(channel)}
        clear={clear.token}
        onRequestClear={() => onRequestClear('token')}
        onCancelClear={() => onCancelClear('token')}
        error={errorOf(form, 'token')}
        hint="在 Gotify 的 Apps 中创建应用后复制 token。"
        newPlaceholder="Gotify 应用 token"
        maxLength={512}
      />
    </div>
  );
}

export function GotifyFields({
  form,
  channel,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
}: Shared) {
  return (
    <div className="flex flex-col gap-3">
      <GotifyAddressTokenFields
        form={form}
        channel={channel}
        saved={saved}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
      />
      <FormField
        label="优先级"
        htmlFor="channel-priority"
        error={errorOf(form, 'priority')}
        hint="0–10，默认 5。"
      >
        <Input
          id="channel-priority"
          data-testid="field-channel-priority"
          type="number"
          min={0}
          max={10}
          step={1}
          {...form.register('priority')}
        />
      </FormField>
    </div>
  );
}
