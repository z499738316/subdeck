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

/**
 * AI 助手前端超时（毫秒），与后端 `src/modules/ai-assistant/budgets.ts`
 * 的 `AI_TASK_BUDGETS` 对齐：chat 170s / diagnose 240s / generate_source 300s。
 * generate_source 在代理超时未确认时后端会按 180s 上限提前返回预算提示，
 * 前端仍保留声明的 300s 等待预算；不再使用固定 120s 提前中止。
 */
export const AI_CHAT_TIMEOUT_MS: Readonly<Record<'chat' | 'diagnose' | 'generate_source', number>> =
  Object.freeze({
    chat: 170_000,
    diagnose: 240_000,
    generate_source: 300_000,
  });
export const AI_CHAT_MAX_TIMEOUT_MS = 300_000;

/** 未提供/未知任务按 chat 处理（与后端 normalizeAiTask 空值默认一致）。 */
export function aiChatTimeoutForTask(task?: unknown): number {
  if (typeof task === 'string') {
    const key = task.trim();
    if (Object.hasOwn(AI_CHAT_TIMEOUT_MS, key)) {
      return AI_CHAT_TIMEOUT_MS[key as keyof typeof AI_CHAT_TIMEOUT_MS];
    }
  }
  return AI_CHAT_TIMEOUT_MS.chat;
}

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
    request<AiChatResponse>('aiChat', {
      method: 'POST',
      body: input,
      signal,
      timeoutMs: aiChatTimeoutForTask(input?.task),
    }),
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
