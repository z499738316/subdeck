import type { JsonObject } from './common';

export interface Settings {
  aiBaseUrl: string;
  aiModel: string;
  aiApiKeySet: boolean;
  aiApiKeyMask: string;
  aiThinkingOverride: string;
  aiThinkingMode: string;
  aiThinkingMinMaxTokens: string;
  aiBudgetEnforcement: boolean;
  logRetentionDays: string;
  publicBaseUrl: string;
  icpNumber: string;
  policeNumber: string;
  autoEnabled: boolean;
  intervalHours: number;
  flowThreshold: number;
  expireDays: number;
  bookSourceCheckAutoEnabled: boolean;
  bookSourceCheckIntervalHours: number;
  notificationDedupeMinutes: number;
  versionRetentionCount: number;
  versionRetentionDays: number;
}

export interface SettingsResponse {
  settings: Settings;
  baseUrl: string;
  urlSource: string;
  publicUrlAvailable: boolean;
  warning: JsonObject | null;
  configuredInvalid: boolean;
}

export interface NotificationChannel {
  id: number;
  name: string;
  type: 'feishu' | 'pushplus' | 'webhook' | 'ntfy' | 'bark' | 'gotify' | string;
  enabled: boolean;
  events: string[];
  hasConfig?: boolean;
  maskedConfig?: string;
  configKeys?: string[];
  [key: string]: unknown;
}

export interface NotificationDelivery {
  id: number;
  channelId?: number;
  channelName?: string;
  event?: string;
  status?: string;
  error?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface AiChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface AiChatRequest {
  messages: AiChatMessage[];
  resourceId?: number | string;
  currentContent?: string;
  desiredKind?: string;
  task?: string;
  [key: string]: unknown;
}

export interface AiChatAction {
  type: string;
  summary?: string;
  content?: string;
  resourceId?: number;
  name?: string;
  slug?: string;
  kind?: string;
  ruleType?: string;
  behavior?: string;
  format?: string;
  [key: string]: unknown;
}

export interface AiChatResult {
  reply: string;
  proposal: { summary?: string; content?: string } | null;
  newResource: {
    name?: string;
    slug?: string;
    kind?: string;
    ruleType?: string;
    behavior?: string;
    format?: string;
    content?: string;
  } | null;
  actions: AiChatAction[];
  steps: JsonObject[];
  model: string;
  usage: JsonObject;
  budget?: JsonObject;
}
