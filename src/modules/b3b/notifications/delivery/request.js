/*
 * 通知渠道请求构造域（S4-15 自 src/notifications.js 原样移出）。
 * 口径只保留通用 Webhook；邮件（SMTP）由 delivery/smtp.js 单独投递。
 * 保留 Webhook 的 URL、headers、原始 body/解析 body、鉴权/签名头清单与键序。
 */
import { createHmac } from 'node:crypto';

/* 固定签名头名称：不允许用户在自定义鉴权头中复用（大小写不敏感）。 */
export const SIGNATURE_HEADER = 'X-SubDeck-Signature';
export const TIMESTAMP_HEADER = 'X-SubDeck-Timestamp';
export const MAX_TITLE_LENGTH = 200;
export const MAX_MESSAGE_LENGTH = 1000;

function buildWebhookRequest(config, payload, title, message, headers, authHeaders) {
  const url = String(config.url || '');
  const body = {
    event: payload.eventType,
    object: payload.objectName,
    title,
    message,
    timestamp: new Date().toISOString(),
  };
  if (config.headerName && config.headerValue) {
    headers[config.headerName] = config.headerValue;
    authHeaders.push(config.headerName);
  }
  return { url, body };
}

function applyWebhookSignature(channel, config, headers, signatureHeaders, rawBody) {
  if (channel.type !== 'webhook' || !config.signingSecret) return;
  const timestamp = Math.floor(Date.now() / 1000);
  headers[TIMESTAMP_HEADER] = String(timestamp);
  const signature = createHmac('sha256', String(config.signingSecret))
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  headers[SIGNATURE_HEADER] = `sha256=${signature}`;
  signatureHeaders.push(TIMESTAMP_HEADER, SIGNATURE_HEADER);
}

/** 请求构造（S4-15 起实现移入本域）；公共入口由根门面保持。 */
export function buildChannelRequestWithDeps(deps, channel, payload) {
  const { clampText } = deps;
  const config = channel.config || {};
  const title = clampText(payload.title, MAX_TITLE_LENGTH);
  const message = clampText(payload.message, MAX_MESSAGE_LENGTH);
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'Sub-Deck-Notify/1.22.0',
  };
  const authHeaders = [];
  const signatureHeaders = [];
  let url = '';
  let body = {};

  if (channel.type === 'webhook') {
    ({ url, body } = buildWebhookRequest(config, payload, title, message, headers, authHeaders));
  }

  const rawBody = JSON.stringify(body);
  applyWebhookSignature(channel, config, headers, signatureHeaders, rawBody);

  return {
    url,
    headers,
    authHeaders,
    signatureHeaders,
    body: rawBody,
    parsedBody: body,
  };
}
