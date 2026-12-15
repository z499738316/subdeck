/*
 * 通知渠道请求构造域（S4-15 自 src/notifications.js 原样移出）。
 * 口径只保留通用 Webhook；邮件（SMTP）由 delivery/smtp.js 单独投递。
 * 保留 Webhook 的 URL、headers、原始 body/解析 body、鉴权/签名头清单与键序。
 */
import { createHmac } from 'node:crypto';
import { buildWebhookBody } from '../../../shared/webhook-body.js';

export interface NotificationPayload {
  eventType?: unknown;
  objectName?: unknown;
  title?: unknown;
  message?: unknown;
}

export interface ChannelConfig {
  url?: unknown;
  headerName?: unknown;
  headerValue?: unknown;
  signingSecret?: unknown;
  bodyFormat?: unknown;
  bodyTemplate?: unknown;
  host?: unknown;
  port?: unknown;
  secure?: unknown;
  allowInsecureAuth?: unknown;
  username?: unknown;
  password?: unknown;
  from?: unknown;
  to?: unknown;
}

export interface NotificationChannel {
  id?: number | null;
  name?: string;
  type?: string;
  config?: ChannelConfig | null;
}

export interface ChannelRequest {
  url: string;
  headers: Record<string, string>;
  authHeaders: string[];
  signatureHeaders: string[];
  body: string;
  parsedBody: Record<string, unknown>;
}

interface RequestDeps {
  clampText: (value: unknown, max?: number) => string;
  now?: () => number;
}

interface ChannelConfigView {
  url?: string;
  headerName?: string;
  headerValue?: string;
  signingSecret?: string;
  bodyFormat?: string;
  bodyTemplate?: string;
}

interface WebhookPayloadView {
  eventType?: string;
  objectName?: string;
}

/* 固定签名头名称：不允许用户在自定义鉴权头中复用（大小写不敏感）。 */
export const SIGNATURE_HEADER = 'X-SubDeck-Signature';
export const TIMESTAMP_HEADER = 'X-SubDeck-Timestamp';
export const MAX_TITLE_LENGTH = 200;
export const MAX_MESSAGE_LENGTH = 1000;

function buildWebhookRequest(
  config: ChannelConfigView,
  payload: NotificationPayload,
  title: string,
  message: string,
  headers: Record<string, string>,
  authHeaders: string[],
  nowMs: number,
): { url: string; body: Record<string, unknown> } {
  const url = String(config.url || '');
  const body = buildWebhookBody(config, payload as WebhookPayloadView, title, message, nowMs);
  if (config.headerName && config.headerValue) {
    headers[config.headerName] = config.headerValue;
    authHeaders.push(config.headerName);
  }
  return { url, body };
}

function applyWebhookSignature(
  channel: NotificationChannel,
  config: ChannelConfigView,
  headers: Record<string, string>,
  signatureHeaders: string[],
  rawBody: string,
  nowMs: number,
): void {
  if (channel.type !== 'webhook' || !config.signingSecret) return;
  const timestamp = Math.floor(nowMs / 1000);
  headers[TIMESTAMP_HEADER] = String(timestamp);
  const signature = createHmac('sha256', String(config.signingSecret))
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  headers[SIGNATURE_HEADER] = `sha256=${signature}`;
  signatureHeaders.push(TIMESTAMP_HEADER, SIGNATURE_HEADER);
}

/** 请求构造（S4-15 起实现移入本域）；公共入口由根门面保持。 */
export function buildChannelRequestWithDeps(
  deps: RequestDeps,
  channel: NotificationChannel,
  payload: NotificationPayload,
): ChannelRequest {
  const { clampText } = deps;
  const config = (channel.config || {}) as ChannelConfigView;
  const title = clampText(payload.title, MAX_TITLE_LENGTH);
  const message = clampText(payload.message, MAX_MESSAGE_LENGTH);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'Sub-Deck-Notify/1.22.0',
  };
  const authHeaders: string[] = [];
  const signatureHeaders: string[] = [];
  let url = '';
  let body: Record<string, unknown> = {};
  const nowMs = typeof deps.now === 'function' ? Number(deps.now()) : Date.now();
  const timeMs = Number.isFinite(nowMs) ? nowMs : Date.now();

  if (channel.type === 'webhook') {
    ({ url, body } = buildWebhookRequest(
      config,
      payload,
      title,
      message,
      headers,
      authHeaders,
      timeMs,
    ));
  }

  const rawBody = JSON.stringify(body);
  applyWebhookSignature(channel, config, headers, signatureHeaders, rawBody, timeMs);

  return {
    url,
    headers,
    authHeaders,
    signatureHeaders,
    body: rawBody,
    parsedBody: body,
  };
}
