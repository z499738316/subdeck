import type { UseFormReturn } from 'react-hook-form';
import type { NotificationChannel } from '@/lib/api-types';
import type { ChannelFormValues, ClearFlags } from './notify-model';

export interface Shared {
  form: UseFormReturn<ChannelFormValues>;
  channel: NotificationChannel | null;
  saved: boolean;
  clear: ClearFlags;
  onRequestClear: (field: keyof ClearFlags) => void;
  onCancelClear: (field: keyof ClearFlags) => void;
}

export function savedMask(channel: NotificationChannel | null): string {
  return channel && typeof channel.maskedTarget === 'string' ? channel.maskedTarget : '';
}

export function hasSecret(channel: NotificationChannel | null): boolean {
  return channel?.hasSecret === true;
}

export function metaFlag(channel: NotificationChannel | null, key: string): boolean {
  const meta = channel?.meta;
  return Boolean(meta && typeof meta === 'object' && (meta as Record<string, unknown>)[key]);
}

export function errorOf(form: UseFormReturn<ChannelFormValues>, field: keyof ChannelFormValues) {
  return form.formState.errors[field]?.message;
}
