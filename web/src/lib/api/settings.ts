import type {
  AiChatRequest,
  AiChatResponse,
  AiTestResponse,
  BackupAutoConfigResponse,
  BackupAutoStatusResponse,
  HolidayCalendarResponse,
  HolidayRefreshResponse,
  HolidaySourceResponse,
  NotificationChannelListResponse,
  NotificationChannelMutationResponse,
  NotificationDeliveryListResponse,
  NotificationTestResponse,
  PasswordUpdateResponse,
  PricingPreviewResponse,
  RuleFormatPreviewResponse,
  SettingsResponse,
  TwoFactorDisableResponse,
  TwoFactorEnableResponse,
  TwoFactorSetupResponse,
  TwoFactorStatusResponse,
} from '../contracts/generated';
import { request, requestFile } from './client';

type Body = Record<string, unknown>;

/** 设置/通知/节假日/AI 计费与助手：错误字段统一 fieldErrors，密钥只 reveal。 */
export const settingsApi = {
  backupAutoConfig: (signal?: AbortSignal) =>
    request<BackupAutoConfigResponse>('settingsBackupAutoGet', { signal }),
  saveBackupAuto: (input: Body) =>
    request<BackupAutoConfigResponse>('settingsBackupAutoUpdate', { method: 'PUT', body: input }),
  backupAutoStatus: (signal?: AbortSignal) =>
    request<BackupAutoStatusResponse>('settingsBackupAutoStatus', { signal }),
  runBackupAuto: () =>
    request<BackupAutoStatusResponse>('settingsBackupAutoRun', { method: 'POST', body: {} }),
  backupExport: () =>
    requestFile(
      'settingsBackupExport',
      { method: 'POST', body: { confirm: true } },
      'subdeck-backup.tar.gz',
    ),
  twoFactorStatus: (signal?: AbortSignal) =>
    request<TwoFactorStatusResponse>('settingsTwoFactorStatus', { signal }),
  setupTwoFactor: () =>
    request<TwoFactorSetupResponse>('settingsTwoFactorSetup', { method: 'POST', body: {} }),
  enableTwoFactor: (code: string) =>
    request<TwoFactorEnableResponse>('settingsTwoFactorEnable', { method: 'POST', body: { code } }),
  disableTwoFactor: (password: string, code: string) =>
    request<TwoFactorDisableResponse>('settingsTwoFactorDisable', {
      method: 'POST',
      body: { password, code },
    }),
  notificationChannels: (signal?: AbortSignal) =>
    request<NotificationChannelListResponse>('notificationChannelsList', { signal }),
  createNotificationChannel: (input: Body) =>
    request<NotificationChannelMutationResponse>('notificationChannelsCreate', {
      method: 'POST',
      body: input,
    }),
  updateNotificationChannel: (id: number | string, input: Body) =>
    request<NotificationChannelMutationResponse>('notificationChannelUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  deleteNotificationChannel: (id: number | string) =>
    request<void>('notificationChannelDelete', { method: 'DELETE', params: { id } }),
  setNotificationChannelEnabled: (id: number | string, enabled: boolean) =>
    request<NotificationChannelMutationResponse>('notificationChannelSetEnabled', {
      method: 'PUT',
      params: { id },
      body: { enabled },
    }),
  testNotificationChannel: (id: number | string) =>
    request<NotificationTestResponse>('notificationChannelTest', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  testNotificationDraft: (input: Body) =>
    request<NotificationTestResponse>('notificationChannelsTestDraft', {
      method: 'POST',
      body: input,
    }),
  notificationDeliveries: (params: Record<string, unknown> = {}) =>
    request<NotificationDeliveryListResponse>('notificationDeliveriesList', {
      query: {
        page: params.page as number | undefined,
        pageSize: params.pageSize as number | undefined,
      },
    }),

  settings: (signal?: AbortSignal) => request<SettingsResponse>('settingsGet', { signal }),
  saveSettings: (input: Body) =>
    request<SettingsResponse>('settingsUpdate', { method: 'PUT', body: input }),
  testAiSettings: () => request<AiTestResponse>('settingsTestAi', { method: 'POST', body: {} }),
  changePassword: (input: { currentPassword: string; newPassword?: string; username?: string }) =>
    request<PasswordUpdateResponse>('settingsUpdatePassword', { method: 'PUT', body: input }),
  previewAiPricing: (input: Body) =>
    request<PricingPreviewResponse>('aiPricingPreview', { method: 'POST', body: input }),
  aiHolidays: (signal?: AbortSignal) => request<HolidayCalendarResponse>('holidaysGet', { signal }),
  saveAiHolidays: (input: Body) =>
    request<HolidayCalendarResponse>('holidaysSave', { method: 'PUT', body: input }),
  resetAiHolidays: () =>
    request<HolidayCalendarResponse>('holidaysReset', { method: 'POST', body: {} }),
  refreshAiHolidays: (input: Body = {}) =>
    request<HolidayRefreshResponse>('holidaysRefresh', { method: 'POST', body: input }),
  saveAiHolidaySource: (input: Body) =>
    request<HolidaySourceResponse>('holidaysSource', { method: 'PUT', body: input }),
  clearAiHolidayCache: () => request<void>('holidaysClearCache', { method: 'DELETE' }),

  aiChat: (input: AiChatRequest, signal?: AbortSignal) =>
    request<AiChatResponse>('aiChat', { method: 'POST', body: input, signal, timeoutMs: 120_000 }),
  ruleFormatPreview: (params: Record<string, unknown>) =>
    request<RuleFormatPreviewResponse>('resourcesRuleFormatPreview', {
      query: {
        format: params.format as 'mihomo-text' | 'mihomo-yaml' | 'sing-box' | 'adguard',
        resourceId: params.resourceId as number | undefined,
        aggregateId: params.aggregateId as number | undefined,
        strategy: params.strategy as string | undefined,
      },
    }),
};
