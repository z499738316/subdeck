import { z } from 'zod';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';

export const CHANNEL_TYPES = ['webhook', 'email'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const WEBHOOK_BODY_FORMATS = ['standard', 'feishu', 'custom'] as const;
export type WebhookBodyFormat = (typeof WEBHOOK_BODY_FORMATS)[number];

export const CHANNEL_TYPE_META: Record<ChannelType, { label: string; description: string }> = {
  webhook: { label: 'Webhook', description: '通用 HTTP POST' },
  email: { label: '邮件（SMTP）', description: '自建或企业 SMTP 发信' },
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
  'service_down',
  'service_recovered',
  'host_offline',
  'host_recovered',
  'host_threshold_alert',
  'service_cert_expiring',
  'aggregate_expiring',
  'aggregate_expired',
  'backup_succeeded',
  'backup_failed',
  'subscription_nodes_dropped',
  'resource_changed',
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** 新建渠道默认只勾选 4.5.0 之前的 10 类事件；主机/证书/聚合 6 类必须手动勾选。 */
export const DEFAULT_CHANNEL_EVENTS = NOTIFICATION_EVENTS.slice(0, 10);

export const NOTIFICATION_EVENT_LABELS: Record<string, string> = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅流量/到期',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 聚合批量报错',
  tvbox_check_failed: 'TVBox 体检失败',
  mcp_check_failed: 'MCP 巡检失败',
  mcp_tools_changed: 'MCP 工具变更',
  ai_budget_alert: 'AI 预算告警',
  service_down: '服务离线',
  service_recovered: '服务恢复',
  host_offline: '主机离线',
  host_recovered: '主机恢复',
  host_threshold_alert: '主机资源告警',
  service_cert_expiring: '服务证书即将到期',
  aggregate_expiring: '聚合即将到期',
  aggregate_expired: '聚合到期',
  backup_succeeded: '备份成功',
  backup_failed: '备份失败',
  subscription_nodes_dropped: '订阅节点骤降',
  resource_changed: '资源内容变更',
};

/**
 * 事件选择的四组展示（顺序即最终顺序，不重排既有 10 项）：
 * 分组展开必须覆盖全部 20 项且无重复/遗漏（由单测锁定）。
 */
export const NOTIFICATION_EVENT_GROUPS: ReadonlyArray<{
  title: string;
  events: ReadonlyArray<NotificationEvent>;
}> = [
  {
    title: '来源与订阅',
    events: [
      'source_sync_failed',
      'subscription_threshold',
      'subscription_nodes_dropped',
      'book_source_check_failed',
      'resource_changed',
    ],
  },
  {
    title: 'AI、MCP 与 TVBox',
    events: [
      'ai_gateway_error_burst',
      'tvbox_check_failed',
      'mcp_check_failed',
      'mcp_tools_changed',
      'ai_budget_alert',
    ],
  },
  {
    title: '服务、主机与到期',
    events: [
      'service_down',
      'service_recovered',
      'host_offline',
      'host_recovered',
      'host_threshold_alert',
      'service_cert_expiring',
      'aggregate_expiring',
      'aggregate_expired',
    ],
  },
  {
    title: '备份',
    events: ['backup_succeeded', 'backup_failed'],
  },
];

export function isChannelType(value: string): value is ChannelType {
  return (CHANNEL_TYPES as readonly string[]).includes(value);
}

function channelTypeLabel(type: string): string {
  return isChannelType(type) ? CHANNEL_TYPE_META[type].label : '旧类型（已下线）';
}

export interface ClearFlags {
  url: boolean;
  bodyTemplate: boolean;
  headerName: boolean;
  headerValue: boolean;
  signingSecret: boolean;
  password: boolean;
}

export const EMPTY_CLEAR_FLAGS: ClearFlags = {
  url: false,
  bodyTemplate: false,
  headerName: false,
  headerValue: false,
  signingSecret: false,
  password: false,
};

export interface WebhookUrlState {
  type?: string;
  configAvailable?: boolean;
  maskedTarget?: string;
}

/** Webhook 渠道配置可用但没有保存地址（地址被显式清空或从未保存）：不可发送。 */
export function missingWebhookUrl(view: WebhookUrlState): boolean {
  return view.type === 'webhook' && view.configAvailable === true && !view.maskedTarget;
}

export function isWebhookBodyFormat(value: string): value is WebhookBodyFormat {
  return (WEBHOOK_BODY_FORMATS as readonly string[]).includes(value);
}

export interface ChannelMeta {
  headerName?: string;
  hasSigningSecret?: boolean;
  hasHeaderValue?: boolean;
  bodyFormat?: string;
  hasBodyTemplate?: boolean;
  host?: string;
  port?: number;
  secure?: boolean;
  allowInsecureAuth?: boolean;
  username?: string;
  from?: string;
  to?: string[];
}

export interface ChannelView {
  raw: NotificationChannelView;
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

function readMeta(channel: NotificationChannelView): ChannelMeta {
  const meta = asRecord(channel.meta);
  return {
    headerName: pickString(meta, 'headerName') || undefined,
    hasSigningSecret: meta.hasSigningSecret === true,
    hasHeaderValue: meta.hasHeaderValue === true,
    bodyFormat: pickString(meta, 'bodyFormat') || undefined,
    hasBodyTemplate: meta.hasBodyTemplate === true,
    host: pickString(meta, 'host') || undefined,
    port: typeof meta.port === 'number' ? meta.port : undefined,
    secure: meta.secure === true,
    allowInsecureAuth: meta.allowInsecureAuth === true,
    username: pickString(meta, 'username') || undefined,
    from: pickString(meta, 'from') || undefined,
    to: Array.isArray(meta.to)
      ? meta.to.filter((item): item is string => typeof item === 'string')
      : undefined,
  };
}

export function toChannelView(channel: NotificationChannelView): ChannelView {
  const configAvailable = channel.configAvailable === true;
  const legacy = channel.legacy === true;
  return {
    raw: channel,
    id: Number(channel.id),
    name: String(channel.name ?? ''),
    type: String(channel.type ?? ''),
    typeLabel: channel.typeLabel || channelTypeLabel(String(channel.type ?? '')),
    legacy,
    enabled: channel.enabled === true,
    sendable: channel.sendable === true,
    configAvailable,
    maskedTarget: typeof channel.maskedTarget === 'string' ? channel.maskedTarget : '',
    hasSecret: channel.hasSecret === true,
    events: [...channel.events],
    meta: readMeta(channel),
    lastTestAt: typeof channel.lastTestAt === 'string' ? channel.lastTestAt : '',
  };
}

export const channelFormSchema = z.object({
  type: z.enum(CHANNEL_TYPES),
  name: z.string(),
  enabled: z.boolean(),
  events: z.array(z.string()),
  url: z.string(),
  bodyFormat: z.enum(WEBHOOK_BODY_FORMATS),
  bodyTemplate: z.string(),
  headerName: z.string(),
  headerValue: z.string(),
  signingSecret: z.string(),
  host: z.string(),
  port: z.string(),
  secure: z.boolean(),
  allowInsecureAuth: z.boolean(),
  username: z.string(),
  password: z.string(),
  from: z.string(),
  to: z.string(),
});

export type ChannelFormValues = z.infer<typeof channelFormSchema>;

export function splitEmailList(value: string): string[] {
  return value
    .split(/[,，;；\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function channelFormDefaults(channel: NotificationChannelView | null): ChannelFormValues {
  const view = channel ? toChannelView(channel) : null;
  const type =
    view && isChannelType(view.type) && !view.legacy ? (view.type as ChannelType) : 'webhook';
  const meta = view?.meta ?? {};
  return {
    type,
    name: view?.name ?? '',
    enabled: view?.enabled ?? true,
    events: view
      ? view.events.filter((item) => (NOTIFICATION_EVENTS as readonly string[]).includes(item))
      : [...DEFAULT_CHANNEL_EVENTS],
    url: '',
    bodyFormat:
      meta.bodyFormat && isWebhookBodyFormat(meta.bodyFormat) ? meta.bodyFormat : 'standard',
    bodyTemplate: '',
    headerName: meta.headerName ?? '',
    headerValue: '',
    signingSecret: '',
    host: meta.host ?? '',
    port: String(meta.port ?? 587),
    secure: meta.secure === true,
    allowInsecureAuth: meta.allowInsecureAuth === true,
    username: meta.username ?? '',
    password: '',
    from: meta.from ?? '',
    to: meta.to?.join(', ') ?? '',
  };
}

/**
 * 创建/更新渠道的请求体：3.0 update strict schema 不接受 `id`（id 只在路径），
 * 编辑草稿测试需要的 `id` 由调用方在测试 payload 上单独补，不复用为写路径字段。
 */
export function buildChannelPayload(values: ChannelFormValues, clear: ClearFlags): JsonObject {
  const payload: JsonObject = {
    type: values.type,
    name: values.name.trim(),
    events: values.events,
    enabled: values.enabled,
  };
  if (values.type === 'webhook') {
    const url = values.url.trim();
    if (url) payload.url = url;
    if (clear.url) payload.clearUrl = true;
    payload.bodyFormat = values.bodyFormat;
    if (values.bodyFormat === 'custom') {
      const bodyTemplate = values.bodyTemplate.trim();
      if (bodyTemplate) payload.bodyTemplate = bodyTemplate;
      if (clear.bodyTemplate) payload.clearBodyTemplate = true;
    }
    const headerName = values.headerName.trim();
    const headerValue = values.headerValue.trim();
    if (clear.headerName) {
      payload.clearHeaderName = true;
      if (headerName) payload.headerName = headerName;
      if (headerName && headerValue) payload.headerValue = headerValue;
    } else {
      if (headerName) payload.headerName = headerName;
      if (headerValue) payload.headerValue = headerValue;
      if (clear.headerValue) payload.clearHeaderValue = true;
    }
    const signingSecret = values.signingSecret.trim();
    if (signingSecret) payload.signingSecret = signingSecret;
    if (clear.signingSecret) payload.clearSigningSecret = true;
  } else {
    payload.host = values.host.trim();
    payload.port = Number(values.port) || 25;
    payload.secure = values.secure;
    payload.allowInsecureAuth = values.allowInsecureAuth;
    const username = values.username.trim();
    const password = values.password.trim();
    if (username) payload.username = username;
    if (password) payload.password = password;
    if (clear.password) payload.clearPassword = true;
    payload.from = values.from.trim();
    payload.to = splitEmailList(values.to);
  }
  return payload;
}

export interface TestResultView {
  ok: boolean;
  message: string;
  hint: string;
}

export function readTestResult(payload: unknown): TestResultView {
  const envelope = asRecord(payload);
  const result = asRecord(envelope.data);
  const ok = result.ok === true;
  const message =
    typeof result.message === 'string' && result.message
      ? result.message
      : ok
        ? '测试通知已发送'
        : '测试通知发送失败';
  // 服务端已默认放行内网/本机，失败只展示服务端可读消息；不再引导「开启允许内网」。
  return { ok, message, hint: '' };
}
