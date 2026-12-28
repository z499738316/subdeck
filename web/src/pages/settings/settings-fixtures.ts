import type {
  NotificationChannelView,
  SettingsResponse,
  SettingsView,
} from '@/lib/contracts/generated';

export function makeSettings(overrides: Partial<SettingsView> = {}): SettingsView {
  return {
    // 批次 5：三键四字段移出通用设置视图（工作台配置端点承载）。
    aiThinkingOverride: 'none',
    aiThinkingMode: 'off',
    aiThinkingMinMaxTokens: '1024',
    aiBudgetEnforcement: true,
    logRetentionDays: '90',
    aiWorkbenchRetentionDays: 90,
    publicBaseUrl: '',
    icpNumber: '',
    policeNumber: '',
    autoEnabled: true,
    intervalHours: 6,
    flowThreshold: 80,
    expireDays: 7,
    bookSourceCheckAutoEnabled: false,
    bookSourceCheckIntervalHours: 24,
    notificationDedupeMinutes: 10,
    aggregateExpiryReminderDays: 7,
    resourceChangeCooldownHours: 6,
    versionRetentionCount: 50,
    versionRetentionDays: 180,
    speedtestTarget: '',
    // 批次 3（N1）：自动运行默认关、日上限默认 10。
    aiTriggerSchedulerEnabled: false,
    aiTriggerDailyRunLimit: 10,
    ...overrides,
  };
}

export function makeSettingsResponse(
  overrides: Partial<SettingsView> = {},
  response: Partial<SettingsResponse['data']['publicBase']> = {},
): SettingsResponse {
  return {
    data: {
      settings: makeSettings(overrides),
      publicBase: {
        baseUrl: 'https://subdeck.example.com',
        urlSource: 'request',
        publicUrlAvailable: true,
        warning: null,
        configuredInvalid: false,
        ...response,
      },
    },
  };
}

export function makeChannel(
  overrides: Partial<NotificationChannelView> = {},
): NotificationChannelView {
  return {
    id: 1,
    name: '运维 Webhook',
    type: 'webhook',
    typeLabel: 'Webhook',
    enabled: true,
    sendable: true,
    events: ['source_sync_failed'],
    hasSecret: true,
    maskedTarget: 'https://hooks.example.com/****',
    configAvailable: true,
    meta: {},
    lastTestAt: '',
    createdAt: '2026-11-11T08:30:00.000Z',
    updatedAt: '2026-11-11T08:30:00.000Z',
    ...overrides,
  };
}
