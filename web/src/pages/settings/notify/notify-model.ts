import { z } from 'zod';
import type { JsonObject, NotificationChannel } from '@/lib/api-types';

export const CHANNEL_TYPES = ['feishu', 'pushplus', 'webhook', 'ntfy', 'bark', 'gotify'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const CHANNEL_TYPE_META: Record<ChannelType, { label: string; description: string }> = {
  feishu: { label: '飞书群机器人', description: '群自定义机器人 Webhook' },
  pushplus: { label: 'PushPlus', description: '微信推送 · 需实名' },
  webhook: { label: 'Webhook', description: '通用 HTTP POST' },
  ntfy: { label: 'ntfy', description: '官方或自建 ntfy' },
  bark: { label: 'Bark', description: 'iOS Bark 推送' },
  gotify: { label: 'Gotify', description: '自托管 Gotify' },
};

export const NOTIFICATION_EVENTS = [
  'source_sync_failed',
  'subscription_threshold',
  'book_source_check_failed',
  'ai_gateway_error_burst',
  'tvbox_check_failed',
  'mcp_check_failed',
  'mcp_tools_changed',
  'ai_budget_alert',
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const NOTIFICATION_EVENT_LABELS: Record<string, string> = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅流量/到期',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 网关批量报错',
  tvbox_check_failed: 'TVBox 体检失败',
  mcp_check_failed: 'MCP 巡检失败',
  mcp_tools_changed: 'MCP 工具变更',
  ai_budget_alert: 'AI 预算告警',
};

export const ALLOW_PRIVATE_TYPES = new Set<ChannelType>(['webhook', 'ntfy', 'bark', 'gotify']);

export function isChannelType(value: string): value is ChannelType {
  return (CHANNEL_TYPES as readonly string[]).includes(value);
}

export function channelTypeLabel(type: string): string {
  return isChannelType(type) ? CHANNEL_TYPE_META[type].label : '旧类型（已下线）';
}

export interface ClearFlags {
  url: boolean;
  token: boolean;
  headerValue: boolean;
  signingSecret: boolean;
  key: boolean;
}

export const EMPTY_CLEAR_FLAGS: ClearFlags = {
  url: false,
  token: false,
  headerValue: false,
  signingSecret: false,
  key: false,
};

export interface ChannelMeta {
  headerName?: string;
  hasSigningSecret?: boolean;
  hasHeaderValue?: boolean;
  priority?: number;
  tags?: string[];
  group?: string;
  sound?: string;
  level?: string;
}

export interface ChannelView {
  raw: NotificationChannel;
  id: number;
  name: string;
  type: string;
  typeLabel: string;
  legacy: boolean;
  enabled: boolean;
  sendable: boolean;
  configAvailable: boolean;
  maskedTarget: string;
  hasSecret: boolean;
  events: string[];
  allowPrivate: boolean;
  meta: ChannelMeta;
  lastTestAt: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function pickString(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value : '';
}

function readMeta(channel: NotificationChannel): ChannelMeta {
  const meta = asRecord(channel.meta);
  return {
    headerName: pickString(meta, 'headerName') || undefined,
    hasSigningSecret: meta.hasSigningSecret === true,
    hasHeaderValue: meta.hasHeaderValue === true,
    priority: typeof meta.priority === 'number' ? meta.priority : undefined,
    tags: Array.isArray(meta.tags)
      ? meta.tags.filter((item): item is string => typeof item === 'string')
      : undefined,
    group: pickString(meta, 'group') || undefined,
    sound: pickString(meta, 'sound') || undefined,
    level: pickString(meta, 'level') || undefined,
  };
}

export function toChannelView(channel: NotificationChannel): ChannelView {
  const configAvailable = channel.configAvailable !== false;
  const legacy = channel.legacy === true;
  return {
    raw: channel,
    id: Number(channel.id),
    name: String(channel.name ?? ''),
    type: String(channel.type ?? ''),
    typeLabel: channelTypeLabel(String(channel.type ?? '')),
    legacy,
    enabled: channel.enabled === true,
    sendable: !legacy && configAvailable && channel.sendable !== false,
    configAvailable,
    maskedTarget: typeof channel.maskedTarget === 'string' ? channel.maskedTarget : '',
    hasSecret: channel.hasSecret === true,
    events: Array.isArray(channel.events)
      ? channel.events.filter((item): item is string => typeof item === 'string')
      : [],
    allowPrivate: channel.allowPrivate === true,
    meta: readMeta(channel),
    lastTestAt: typeof channel.lastTestAt === 'string' ? channel.lastTestAt : '',
  };
}

export function channelFormValue(channel: NotificationChannel): string {
  return String(channel.type ?? '');
}

export const channelFormSchema = z.object({
  type: z.enum(CHANNEL_TYPES),
  name: z.string(),
  enabled: z.boolean(),
  events: z.array(z.string()),
  allowPrivate: z.boolean(),
  url: z.string(),
  token: z.string(),
  headerName: z.string(),
  headerValue: z.string(),
  signingSecret: z.string(),
  topic: z.string(),
  priority: z.string(),
  tags: z.string(),
  key: z.string(),
  group: z.string(),
  sound: z.string(),
  level: z.string(),
});

export type ChannelFormValues = z.infer<typeof channelFormSchema>;

export function splitTags(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function channelFormDefaults(channel: NotificationChannel | null): ChannelFormValues {
  const view = channel ? toChannelView(channel) : null;
  const type =
    view && isChannelType(view.type) && !view.legacy ? (view.type as ChannelType) : 'feishu';
  const meta = view?.meta ?? {};
  return {
    type,
    name: view?.name ?? '',
    enabled: view?.enabled ?? true,
    events: view
      ? view.events.filter((item) => (NOTIFICATION_EVENTS as readonly string[]).includes(item))
      : [...NOTIFICATION_EVENTS],
    allowPrivate: view?.allowPrivate ?? false,
    url: '',
    token: '',
    headerName: meta.headerName ?? '',
    headerValue: '',
    signingSecret: '',
    topic: '',
    priority:
      type === 'gotify'
        ? String(meta.priority ?? 5)
        : type === 'ntfy'
          ? String(meta.priority ?? 3)
          : '',
    tags: meta.tags?.length ? meta.tags.join(', ') : '',
    key: '',
    group: meta.group ?? '',
    sound: meta.sound ?? '',
    level: meta.level ?? 'active',
  };
}

export function buildChannelPayload(
  values: ChannelFormValues,
  editingId: number | string | undefined,
  clear: ClearFlags,
): JsonObject {
  const payload: JsonObject = {
    type: values.type,
    name: values.name.trim(),
    events: values.events,
    enabled: values.enabled,
    allowPrivate: values.allowPrivate,
  };
  if (editingId !== undefined) payload.id = editingId;
  const url = values.url.trim();
  if (url) payload.url = url;
  if (clear.url) payload.clearUrl = true;
  if (values.type === 'pushplus') {
    const token = values.token.trim();
    if (token) payload.token = token;
    if (clear.token) payload.clearToken = true;
  } else if (values.type === 'webhook') {
    const headerName = values.headerName.trim();
    const headerValue = values.headerValue.trim();
    if (headerName) payload.headerName = headerName;
    if (headerValue) payload.headerValue = headerValue;
    if (clear.headerValue) payload.clearHeaderValue = true;
    const signingSecret = values.signingSecret.trim();
    if (signingSecret) payload.signingSecret = signingSecret;
    if (clear.signingSecret) payload.clearSigningSecret = true;
  } else if (values.type === 'ntfy') {
    const topic = values.topic.trim();
    const token = values.token.trim();
    if (topic) payload.topic = topic;
    if (token) payload.token = token;
    if (clear.token) payload.clearToken = true;
    if (values.priority.trim()) payload.priority = Number(values.priority);
    payload.tags = splitTags(values.tags);
  } else if (values.type === 'bark') {
    const key = values.key.trim();
    if (key) payload.key = key;
    if (clear.key) payload.clearKey = true;
    payload.group = values.group.trim();
    payload.sound = values.sound.trim();
    payload.level = values.level;
  } else if (values.type === 'gotify') {
    const token = values.token.trim();
    if (token) payload.token = token;
    if (clear.token) payload.clearToken = true;
    if (values.priority.trim()) payload.priority = Number(values.priority);
  }
  return payload;
}

export function generateSigningSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export interface TestResultView {
  ok: boolean;
  message: string;
  hint: string;
}

export function readTestResult(payload: unknown): TestResultView {
  const envelope = asRecord(payload);
  const result = asRecord(envelope.result ?? payload);
  const ok = result.ok === true;
  const message =
    typeof result.message === 'string' && result.message
      ? result.message
      : ok
        ? '测试通知已发送'
        : '测试通知发送失败';
  const errorKind = typeof result.errorKind === 'string' ? result.errorKind : '';
  const hint =
    !ok && (errorKind === 'blocked_private' || /内网|本机/.test(message))
      ? '目标地址在内网/本机，请开启「允许内网」后重试；官方 ntfy.sh / api.day.app 仍会阻断。'
      : '';
  return { ok, message, hint };
}
