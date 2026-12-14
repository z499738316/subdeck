import type { UseFormReturn } from 'react-hook-form';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import type { ChannelFormValues, ClearFlags } from './notify-model';

export interface Shared {
  form: UseFormReturn<ChannelFormValues>;
  channel: NotificationChannelView | null;
  saved: boolean;
  clear: ClearFlags;
  onRequestClear: (field: keyof ClearFlags) => void;
  onCancelClear: (field: keyof ClearFlags) => void;
}

export function savedMask(channel: NotificationChannelView | null): string {
  return channel && typeof channel.maskedTarget === 'string' ? channel.maskedTarget : '';
}

export function hasSecret(channel: NotificationChannelView | null): boolean {
  return channel?.hasSecret === true;
}

export function metaFlag(channel: NotificationChannelView | null, key: string): boolean {
  const meta = channel?.meta;
  return Boolean(meta && typeof meta === 'object' && (meta as Record<string, unknown>)[key]);
}

export function errorOf(form: UseFormReturn<ChannelFormValues>, field: keyof ChannelFormValues) {
  return form.formState.errors[field]?.message;
}
