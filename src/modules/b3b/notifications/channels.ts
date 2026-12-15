/*
 * B3b notifications 渠道视图与输入归一化。
 * 口径：只支持通用 Webhook 与邮件（SMTP）；已下线的旧类型展示为「旧类型（已下线）」，
 * 不再发送，可删除或编辑转换为 Webhook/邮件。
 */
import type { SqlRow } from '../../../types/db.js';
import {
  NEW_CHANNEL_TYPES,
  SIGNING_SECRET_MAX,
  SIGNING_SECRET_MIN,
  normalizeChannelFields,
} from './normalize/index.js';
import type {
  ChannelConfig,
  ChannelInput,
  ExistingChannel,
  NormalizeDeps,
  NormalizeResult,
} from './normalize/index.js';

export type Clock = () => number;

export interface ChannelCrypto {
  encryptSecret(plain: string): string;
  decryptSecret(payload: string): string | null;
}

export interface ChannelRow extends SqlRow {
  id: number;
  name: string;
  type: string;
  enabled: number;
  events: string;
  config_encrypted: string;
  last_test_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelView {
  id: number;
  name: string;
  type: string;
  typeLabel: string;
  legacy: boolean;
  sendable: boolean;
  enabled: boolean;
  events: string[];
  configAvailable: boolean;
  maskedTarget: string;
  hasSecret: boolean;
  meta: Record<string, unknown>;
  lastTestAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelAuditState {
  id: number;
  name: string;
  type: string;
  enabled: boolean;
  events: string[];
  configAvailable: boolean;
  targetMask: string;
  hasSecret: boolean;
}

export const NOTIFICATION_TYPES: readonly string[] = Object.freeze(['webhook', 'email']);
export const NOTIFICATION_EVENTS: readonly string[] = Object.freeze([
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
]);
/**
 * 新建渠道的默认订阅集合：只包含 4.5.0 之前已有的 10 类事件。
 * 主机/证书/聚合 6 类新事件必须手动勾选，避免升级后产生非预期外发。
 */
export const DEFAULT_CHANNEL_EVENTS: readonly string[] = Object.freeze([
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
]);
export const NOTIFICATION_MAX_CHANNELS = 10;
export const DELIVERY_RETENTION_DAYS = 30;
export const LEGACY_TYPE_LABEL = '旧类型（已下线）';
export const TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  webhook: 'Webhook',
  email: '邮件（SMTP）',
});
export const EVENT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 网关批量报错',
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
  test: '测试',
});
export const RESERVED_WEBHOOK_HEADERS: readonly string[] = Object.freeze([
  'x-subdeck-signature',
  'x-subdeck-timestamp',
]);

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 审计/展示剥离控制字符

export function clampText(value: unknown, max = 200): string {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max) : text;
}

/** 展示/审计统一去控制字符并限长。 */
export function safeText(value: unknown, max = 200): string {
  return clampText(String(value ?? '').replace(CONTROL_PATTERN, ' '), max);
}

export function nowIso(clock: Clock = Date.now): string {
  return new Date(clock()).toISOString();
}

function urlOrigin(value: unknown): string {
  try {
    const parsed = new URL(String(value || ''));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

/** 只显示协议 + host；邮件只显示服务器与端口，路径/query 与密钥一律 ****。 */
export function maskChannelTarget(config: ChannelConfig | null | undefined): string {
  if (config?.host) {
    const port = Number(config.port);
    return `${String(config.host)}${Number.isInteger(port) ? `:${port}` : ''}`;
  }
  const origin = urlOrigin(config?.url);
  return origin ? `${origin}/****` : '';
}

export function hasSecret(type: string, config: ChannelConfig | null | undefined): boolean {
  if (!config) return false;
  if (type === 'webhook') return Boolean(config.headerValue);
  if (type === 'email') return Boolean(config.password);
  return false;
}

export function isSupportedType(type: unknown): boolean {
  return typeof type === 'string' && NOTIFICATION_TYPES.includes(type);
}

export function parseEvents(value: string): string[] {
  try {
    const list = JSON.parse(value || '[]');
    if (!Array.isArray(list)) return [];
    return list.filter((item) => NOTIFICATION_EVENTS.includes(item));
  } catch {
    return [];
  }
}

export function parseConfig(
  crypto: ChannelCrypto,
  row: ChannelRow | null | undefined,
): ChannelConfig | null {
  if (!row?.config_encrypted) return null;
  const plain = crypto.decryptSecret(row.config_encrypted);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function channelMeta(
  type: string,
  config: ChannelConfig | null | undefined,
): Record<string, unknown> {
  if (!config) return {};
  if (type === 'webhook') {
    return {
      headerName: safeText(config.headerName, 100),
      hasSigningSecret: Boolean(config.signingSecret),
      hasHeaderValue: Boolean(config.headerValue),
      bodyFormat: safeText(config.bodyFormat, 16) || 'standard',
      hasBodyTemplate: Boolean(config.bodyTemplate),
    };
  }
  if (type === 'email') {
    const port = Number(config.port);
    return {
      host: safeText(config.host, 255),
      port: Number.isInteger(port) ? port : 25,
      secure: config.secure === true,
      allowInsecureAuth: config.allowInsecureAuth === true,
      username: safeText(config.username, 256),
      from: safeText(config.from, 254),
      to: Array.isArray(config.to) ? config.to.slice(0, 10).map((item) => safeText(item, 254)) : [],
    };
  }
  return {};
}

/** 渠道公开投影白名单；绝不返回 config/密文/secret。 */
export function publicChannel(
  crypto: ChannelCrypto,
  row: ChannelRow | null | undefined,
): ChannelView | null {
  if (!row) return null;
  const config = parseConfig(crypto, row);
  const legacy = !isSupportedType(row.type);
  return {
    id: Number(row.id),
    name: row.name,
    type: row.type,
    typeLabel: legacy ? LEGACY_TYPE_LABEL : TYPE_LABELS[row.type] || row.type,
    legacy,
    sendable: !legacy && config !== null && (row.type !== 'webhook' || Boolean(config.url)),
    enabled: legacy ? false : Boolean(row.enabled),
    events: parseEvents(row.events),
    configAvailable: Boolean(config),
    maskedTarget: config ? maskChannelTarget(config) : '',
    hasSecret: !legacy && hasSecret(row.type, config),
    meta: channelMeta(row.type, config),
    lastTestAt: row.last_test_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const NORMALIZE_DEPS: NormalizeDeps = Object.freeze({
  NOTIFICATION_EVENTS,
  DEFAULT_CHANNEL_EVENTS,
  clampText,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});

/** 归一化输入：existing 为 { type,name,enabled,events,config }。 */
export function normalizeChannelInput(
  input: ChannelInput,
  existing: ExistingChannel | null = null,
): NormalizeResult {
  return normalizeChannelFields(input, existing, NORMALIZE_DEPS);
}

/** 审计专用状态：只含布尔/掩码，无任何 secret 原文。 */
export function channelAuditState(
  crypto: ChannelCrypto,
  row: ChannelRow | null | undefined,
): ChannelAuditState | null {
  if (!row) return null;
  const config = parseConfig(crypto, row);
  return {
    id: Number(row.id),
    name: safeText(row.name, 100),
    type: safeText(row.type, 32),
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    configAvailable: Boolean(config),
    targetMask: config ? maskChannelTarget(config) : '',
    hasSecret: isSupportedType(row.type) && hasSecret(row.type, config),
  };
}

export { NEW_CHANNEL_TYPES, SIGNING_SECRET_MAX, SIGNING_SECRET_MIN };
