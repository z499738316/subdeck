/*
 * B3a settings 契约（纯常量）：SettingsView / SettingsUpdate / 动作请求响应。
 * 不 import Fastify/db/service/环境。
 */
import { PUBLIC_BASE_VIEW } from './common-contracts.js';

const THINKING_OVERRIDES = ['none', 'always', 'never'];
const THINKING_MODES = ['', 'off', 'passthrough'];

export const SETTINGS_VIEW = {
  type: 'object',
  required: [
    'aiBaseUrl',
    'aiModel',
    'aiApiKeySet',
    'aiApiKeyMask',
    'aiThinkingOverride',
    'aiThinkingMode',
    'aiThinkingMinMaxTokens',
    'aiBudgetEnforcement',
    'logRetentionDays',
    'publicBaseUrl',
    'icpNumber',
    'policeNumber',
    'autoEnabled',
    'intervalHours',
    'flowThreshold',
    'expireDays',
    'notificationDedupeMinutes',
    'aggregateExpiryReminderDays',
    'resourceChangeCooldownHours',
    'bookSourceCheckAutoEnabled',
    'bookSourceCheckIntervalHours',
    'versionRetentionCount',
    'versionRetentionDays',
    'speedtestTarget',
  ],
  additionalProperties: false,
  properties: {
    aiBaseUrl: { type: 'string' },
    aiModel: { type: 'string' },
    aiApiKeySet: { type: 'boolean' },
    aiApiKeyMask: { type: 'string' },
    aiThinkingOverride: { type: 'string', enum: THINKING_OVERRIDES },
    aiThinkingMode: { type: 'string', enum: THINKING_MODES },
    aiThinkingMinMaxTokens: { type: 'string' },
    aiBudgetEnforcement: { type: 'boolean' },
    logRetentionDays: { type: 'string' },
    publicBaseUrl: { type: 'string' },
    icpNumber: { type: 'string' },
    policeNumber: { type: 'string' },
    autoEnabled: { type: 'boolean' },
    intervalHours: { type: 'integer' },
    flowThreshold: { type: 'integer' },
    expireDays: { type: 'integer' },
    notificationDedupeMinutes: { type: 'integer' },
    aggregateExpiryReminderDays: { type: 'integer' },
    resourceChangeCooldownHours: { type: 'integer' },
    bookSourceCheckAutoEnabled: { type: 'boolean' },
    bookSourceCheckIntervalHours: { type: 'integer' },
    versionRetentionCount: { type: 'integer' },
    versionRetentionDays: { type: 'integer' },
    speedtestTarget: { type: 'string' },
  },
};

const RETENTION_CLEANUP = {
  type: 'object',
  required: ['status', 'deleted'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['done', 'failed'] },
    deleted: { type: 'integer', minimum: 0 },
    error: { type: 'string' },
  },
};

export const SETTINGS_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['settings', 'publicBase'],
      additionalProperties: false,
      properties: {
        settings: SETTINGS_VIEW,
        publicBase: PUBLIC_BASE_VIEW,
        retentionCleanup: RETENTION_CLEANUP,
      },
    },
  },
};

export const SETTINGS_UPDATE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    aiBaseUrl: { type: 'string', maxLength: 500 },
    aiModel: { type: 'string', maxLength: 200 },
    publicBaseUrl: { type: 'string', maxLength: 500 },
    icpNumber: { type: 'string', maxLength: 64 },
    policeNumber: { type: 'string', maxLength: 64 },
    aiThinkingOverride: { type: 'string', enum: THINKING_OVERRIDES },
    aiThinkingMode: { type: 'string', enum: THINKING_MODES },
    aiThinkingMinMaxTokens: { type: 'string', maxLength: 16, pattern: '^$|^\\d+$' },
    logRetentionDays: { type: 'string', maxLength: 3, pattern: '^$|^\\d+$' },
    autoEnabled: { type: 'boolean' },
    intervalHours: { type: 'integer', enum: [6, 12, 24] },
    flowThreshold: { type: 'integer', minimum: 50, maximum: 95 },
    expireDays: { type: 'integer', minimum: 1, maximum: 30 },
    notificationDedupeMinutes: { type: 'integer', minimum: 1, maximum: 60 },
    aggregateExpiryReminderDays: { type: 'integer', minimum: 1, maximum: 60 },
    resourceChangeCooldownHours: { type: 'integer', minimum: 1, maximum: 168 },
    bookSourceCheckAutoEnabled: { type: 'boolean' },
    aiBudgetEnforcement: { type: 'boolean' },
    bookSourceCheckIntervalHours: { type: 'integer', enum: [24, 72, 168] },
    aiApiKey: { type: 'string', maxLength: 4096 },
    versionRetentionCount: { type: 'integer', minimum: 10, maximum: 200 },
    versionRetentionDays: { type: 'integer', minimum: 30, maximum: 365 },
    speedtestTarget: { type: 'string', maxLength: 2000 },
  },
};

export const AI_KEY_REVEAL_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['apiKey'],
      additionalProperties: false,
      properties: { apiKey: { type: 'string' } },
    },
  },
};

export const PASSWORD_UPDATE_REQUEST = {
  type: 'object',
  required: ['currentPassword'],
  additionalProperties: false,
  properties: {
    currentPassword: { type: 'string', minLength: 1, maxLength: 128 },
    newPassword: { type: 'string', minLength: 6, maxLength: 128 },
    username: { type: 'string', minLength: 3, maxLength: 32, pattern: '^\\S+$' },
  },
};

export const PASSWORD_UPDATE_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['username', 'passwordChanged'],
      additionalProperties: false,
      properties: {
        username: { type: 'string' },
        passwordChanged: { type: 'boolean' },
      },
    },
  },
};

export const AI_TEST_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['ok', 'model', 'latencyMs'],
      additionalProperties: false,
      properties: {
        ok: { const: true },
        model: { type: 'string', maxLength: 120 },
        latencyMs: { type: 'number', minimum: 0 },
      },
    },
  },
};

const PRICING_USAGE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    input: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 },
    output: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 },
    cacheRead: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 },
    cacheWrite: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 },
    characters: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 },
    images: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 },
    requests: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 },
    audioSeconds: { type: 'number', minimum: 0, maximum: 1_000_000_000_000 },
    videoSeconds: { type: 'number', minimum: 0, maximum: 1_000_000_000_000 },
    units: { type: 'number', minimum: 0, maximum: 1_000_000_000_000 },
    protocol: { type: 'string', enum: ['anthropic', 'openai'] },
  },
};

export const PRICING_PREVIEW_REQUEST = {
  type: 'object',
  required: ['expression'],
  additionalProperties: false,
  properties: {
    expression: { type: 'string', maxLength: 2000 },
    usage: PRICING_USAGE,
    time: { type: 'string', maxLength: 64 },
  },
};

export const PRICING_PREVIEW_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: [
        'cost',
        'tier',
        'holiday',
        'workday',
        'time',
        'weekday',
        'variables',
        'warnings',
        'usage',
      ],
      additionalProperties: false,
      properties: {
        cost: { type: 'number' },
        tier: { type: 'string' },
        holiday: { type: 'boolean' },
        workday: { type: 'boolean' },
        time: { type: 'string' },
        weekday: { type: 'number' },
        variables: { type: 'object', additionalProperties: true },
        warnings: { type: 'array', items: { type: 'string' } },
        usage: {
          type: 'object',
          required: [
            'input',
            'output',
            'cacheRead',
            'cacheWrite',
            'characters',
            'audioSeconds',
            'images',
            'videoSeconds',
            'units',
            'requests',
            'protocol',
            'billableInput',
          ],
          additionalProperties: false,
          properties: {
            input: { type: 'integer' },
            output: { type: 'integer' },
            cacheRead: { type: 'integer' },
            cacheWrite: { type: 'integer' },
            characters: { type: 'integer' },
            audioSeconds: { type: 'number' },
            images: { type: 'integer' },
            videoSeconds: { type: 'number' },
            units: { type: 'number' },
            requests: { type: 'integer' },
            protocol: { type: 'string', enum: ['anthropic', 'openai'] },
            billableInput: { type: 'integer' },
          },
        },
      },
    },
  },
};

export const BACKUP_EXPORT_REQUEST = {
  type: 'object',
  additionalProperties: false,
  required: ['confirm'],
  properties: {
    confirm: { type: 'boolean' },
  },
};
