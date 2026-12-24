import type {
  NotificationChannelView,
  SettingsResponse,
  SettingsView,
} from '@/lib/contracts/generated';

export function makeSettings(overrides: Partial<SettingsView> = {}): SettingsView {
  return {
    aiBaseUrl: 'https://api.example.com/v1',
    aiModel: 'gpt-test',
    aiApiKeySet: true,
    aiApiKeyMask: 'sk-****',
    aiThinkingOverride: 'none',
    aiThinkingMode: 'off',
    aiThinkingMinMaxTokens: '1024',
    aiBudgetEnforcement: true,
    logRetentionDays: '90',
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
