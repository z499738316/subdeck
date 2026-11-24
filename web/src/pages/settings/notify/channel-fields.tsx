import { Controller, type UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { NotificationChannel } from '@/lib/api-types';
import { cn } from '@/lib/utils';
import { ChannelTypeFields } from './channel-type-fields';
import {
  ALLOW_PRIVATE_TYPES,
  CHANNEL_TYPES,
  CHANNEL_TYPE_META,
  NOTIFICATION_EVENTS,
  NOTIFICATION_EVENT_LABELS,
  isChannelType,
  type ChannelFormValues,
  type ChannelType,
  type ClearFlags,
} from './notify-model';

export interface ChannelFieldsProps {
  form: UseFormReturn<ChannelFormValues>;
  channel: NotificationChannel | null;
  saved: boolean;
  clear: ClearFlags;
  onRequestClear: (field: keyof ClearFlags) => void;
  onCancelClear: (field: keyof ClearFlags) => void;
  onTypeChange: (type: ChannelType) => void;
}

function TypeField({
  form,
  onTypeChange,
}: {
  form: UseFormReturn<ChannelFormValues>;
  onTypeChange: (type: ChannelType) => void;
}) {
  return (
    <FormField
      label="渠道类型"
      htmlFor="channel-type"
      error={form.formState.errors.type?.message}
      hint="切换类型会清空该类型已填写的凭据与清除标记；名称和事件保留。"
    >
      <Controller
        control={form.control}
        name="type"
        render={({ field }) => (
          <NativeSelect
            id="channel-type"
            data-testid="field-channel-type"
            value={field.value}
            onChange={(event) => {
              const next = event.target.value;
              if (!isChannelType(next)) return;
              field.onChange(next);
              onTypeChange(next);
            }}
          >
            {CHANNEL_TYPES.map((type) => (
              <option key={type} value={type}>
                {CHANNEL_TYPE_META[type].label} · {CHANNEL_TYPE_META[type].description}
              </option>
            ))}
          </NativeSelect>
        )}
      />
    </FormField>
  );
}

function EventsField({ form }: { form: UseFormReturn<ChannelFormValues> }) {
  const error = form.formState.errors.events?.message;
  return (
    <FormField
      label="触发事件"
      error={error}
      hint="至少选择一个；同一事件在同一渠道内按去重窗口合并。已有渠道不会自动勾选新增的 MCP 事件。"
    >
      <Controller
        control={form.control}
        name="events"
        render={({ field }) => (
          <div className="flex flex-col gap-2" data-testid="field-channel-events">
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {NOTIFICATION_EVENTS.map((event) => {
                const checked = field.value.includes(event);
                return (
                  <label
                    key={event}
                    className={cn(
                      'flex min-h-10 cursor-pointer items-center gap-2 rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2.5 text-meta text-text',
                      checked && 'border-accent bg-accent-soft',
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(next) => {
                        field.onChange(
                          next === true
                            ? [...field.value, event]
                            : field.value.filter((item) => item !== event),
                        );
                      }}
                    />
                    {NOTIFICATION_EVENT_LABELS[event]}
                  </label>
                );
              })}
            </div>
            <p className="text-meta text-muted" data-testid="notify-mcp-events-hint">
              新增的「MCP 巡检失败」「MCP 工具变更」需手动勾选；新渠道默认全选。
            </p>
          </div>
        )}
      />
    </FormField>
  );
}

function EnabledAndPrivateField({ form }: { form: UseFormReturn<ChannelFormValues> }) {
  const type = form.watch('type');
  const allowPrivate = form.watch('allowPrivate');
  const privateSupported = ALLOW_PRIVATE_TYPES.has(type);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2.5">
      <Controller
        control={form.control}
        name="enabled"
        render={({ field }) => (
          <label
            htmlFor="channel-enabled"
            className="flex cursor-pointer items-center justify-between gap-3 text-body text-text"
          >
            启用该渠道
            <Switch
              id="channel-enabled"
              checked={field.value}
              onCheckedChange={field.onChange}
              data-testid="field-channel-enabled"
            />
          </label>
        )}
      />
      <Controller
        control={form.control}
        name="allowPrivate"
        render={({ field }) => (
          <label
            htmlFor="channel-allow-private"
            className={cn(
              // <900 开关命中区 40 高（上下各出血约 10px）：两行开关间距补到 20px，命中区不重叠（S2-d）。
              'flex items-center justify-between gap-3 text-body text-text max-lg:mt-3',
              privateSupported ? 'cursor-pointer' : 'cursor-not-allowed text-dim',
            )}
          >
            允许内网 / 本机地址
            <Switch
              id="channel-allow-private"
              checked={field.value && privateSupported}
              disabled={!privateSupported}
              onCheckedChange={field.onChange}
              data-testid="field-channel-allow-private"
            />
          </label>
        )}
      />
      {privateSupported ? (
        <p className={allowPrivate ? 'text-meta text-danger' : 'text-meta text-muted'}>
          {allowPrivate
            ? '高风险：允许后可能访问内网或本机服务，请只填写可信地址；官方 ntfy.sh 与 api.day.app 仍会被阻断。'
            : '默认阻断内网与本机地址；只有可信自建服务才需要开启。'}
        </p>
      ) : (
        <p className="text-meta text-muted">飞书与 PushPlus 使用官方服务，不提供内网开关。</p>
      )}
    </div>
  );
}

export function ChannelFields(props: ChannelFieldsProps) {
  const { form, channel, saved, clear, onRequestClear, onCancelClear, onTypeChange } = props;
  const typeChanged = saved && channel ? form.watch('type') !== String(channel.type ?? '') : false;
  return (
    <div className="flex flex-col gap-4">
      <TypeField form={form} onTypeChange={onTypeChange} />
      {typeChanged ? (
        <p className="rounded-sm border border-warning bg-warning-soft px-3 py-2 text-meta text-warning">
          已切换渠道类型：保存后会按新类型重建凭据，原类型已保存的凭据不再保留。
        </p>
      ) : null}
      <FormField
        label="渠道名称"
        htmlFor="channel-name"
        error={form.formState.errors.name?.message}
        hint="必填，最长 64 个字符；同一类型下名称不能重复。"
      >
        <Input
          id="channel-name"
          data-testid="field-channel-name"
          maxLength={64}
          autoComplete="off"
          placeholder="例如：运维飞书群"
          {...form.register('name')}
        />
      </FormField>
      <ChannelTypeFields
        form={form}
        channel={channel}
        saved={saved && !typeChanged}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
      />
      <EventsField form={form} />
      <EnabledAndPrivateField form={form} />
    </div>
  );
}
