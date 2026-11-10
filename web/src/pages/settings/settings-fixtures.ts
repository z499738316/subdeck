import type { NotificationChannel, Settings, SettingsResponse } from '@/lib/api-types';

export function makeSettings(overrides: Partial<Settings> = {}): Settings {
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
    versionRetentionCount: 50,
    versionRetentionDays: 180,
    ...overrides,
  };
}

export function makeSettingsResponse(
  overrides: Partial<Settings> = {},
  response: Partial<SettingsResponse> = {},
): SettingsResponse {
  return {
    settings: makeSettings(overrides),
    baseUrl: 'https://subdeck.example.com',
    urlSource: 'request',
    publicUrlAvailable: true,
    warning: null,
    configuredInvalid: false,
    ...response,
  };
}

export function makeChannel(overrides: Partial<NotificationChannel> = {}): NotificationChannel {
  return {
    id: 1,
    name: '运维飞书群',
    type: 'feishu',
    enabled: true,
    events: ['source_sync_failed'],
    hasSecret: true,
    maskedTarget: 'https://open.feishu.cn/****',
    configAvailable: true,
    sendable: true,
    allowPrivate: false,
    legacy: false,
    meta: {},
    lastTestAt: '',
    ...overrides,
  };
}
