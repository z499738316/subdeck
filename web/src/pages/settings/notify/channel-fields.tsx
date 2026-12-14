import { Controller, type UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { ChannelTypeFields } from './channel-type-fields';
import { EventChoices } from './event-choices';
import {
  CHANNEL_TYPES,
  CHANNEL_TYPE_META,
  isChannelType,
  type ChannelFormValues,
  type ChannelType,
  type ClearFlags,
} from './notify-model';

export interface ChannelFieldsProps {
  form: UseFormReturn<ChannelFormValues>;
  channel: NotificationChannelView | null;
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
    <Controller
      control={form.control}
      name="events"
      render={({ field }) => (
        <EventChoices value={field.value} error={error ?? null} onChange={field.onChange} />
      )}
    />
  );
}

function EnabledField({ form }: { form: UseFormReturn<ChannelFormValues> }) {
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
      <EnabledField form={form} />
    </div>
  );
}
