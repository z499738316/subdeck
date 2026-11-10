import type {
  AiChatRequest,
  AiChatResult,
  JsonObject,
  NotificationChannel,
  NotificationDelivery,
  SettingsResponse,
} from '../api-types';
import { request, withQuery } from './client';

export const settingsApi = {
  notificationChannels: () =>
    request<{ items: NotificationChannel[] }>('/api/notification-channels'),
  createNotificationChannel: (input: JsonObject) =>
    request<{ channel: NotificationChannel }>('/api/notification-channels', {
      method: 'POST',
      body: input,
    }),
  updateNotificationChannel: (id: number | string, input: JsonObject) =>
    request<{ channel: NotificationChannel }>(`/api/notification-channels/${id}`, {
      method: 'PUT',
      body: input,
    }),
  deleteNotificationChannel: (id: number | string) =>
    request<{ ok: boolean }>(`/api/notification-channels/${id}`, { method: 'DELETE' }),
  setNotificationChannelEnabled: (id: number | string, enabled: boolean) =>
    request<{ channel: NotificationChannel }>(`/api/notification-channels/${id}/enabled`, {
      method: 'PATCH',
      body: { enabled },
    }),
  testNotificationChannel: (id: number | string) =>
    request<JsonObject>(`/api/notification-channels/${id}/test`, { method: 'POST' }),
  testNotificationDraft: (input: JsonObject) =>
    request<JsonObject>('/api/notification-channels/test', { method: 'POST', body: input }),
  notificationDeliveries: () =>
    request<{ items: NotificationDelivery[] }>('/api/notification-deliveries'),

  settings: (signal?: AbortSignal) => request<SettingsResponse>('/api/settings', { signal }),
  saveSettings: (input: JsonObject) =>
    request<SettingsResponse>('/api/settings', { method: 'PUT', body: input }),
  testAiSettings: () => request<JsonObject>('/api/settings/ai/test', { method: 'POST' }),
  changePassword: (input: { currentPassword: string; newPassword: string; username?: string }) =>
    request<{ ok: boolean; message?: string }>('/api/settings/password', {
      method: 'PUT',
      body: input,
    }),
  previewAiPricing: (input: JsonObject) =>
    request<JsonObject>('/api/ai/pricing/preview', { method: 'POST', body: input }),
  aiHolidays: () => request<JsonObject>('/api/settings/ai-holidays'),
  saveAiHolidays: (input: JsonObject) =>
    request<JsonObject>('/api/settings/ai-holidays', { method: 'PUT', body: input }),
  resetAiHolidays: () => request<JsonObject>('/api/settings/ai-holidays/reset', { method: 'POST' }),
  refreshAiHolidays: (input: JsonObject = {}) =>
    request<JsonObject>('/api/settings/ai-holidays/refresh', { method: 'POST', body: input }),
  saveAiHolidaySource: (input: JsonObject) =>
    request<JsonObject>('/api/settings/ai-holidays/source', { method: 'PUT', body: input }),
  clearAiHolidayCache: () =>
    request<JsonObject>('/api/settings/ai-holidays/cache', { method: 'DELETE' }),

  aiChat: (input: AiChatRequest, signal?: AbortSignal) =>
    request<AiChatResult>('/api/ai/chat', { method: 'POST', body: input, signal }),
  ruleFormatPreview: (params: JsonObject = {}) =>
    request<JsonObject>(withQuery('/api/rule-formats/preview', params)),
};
