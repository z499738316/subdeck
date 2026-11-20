/*
 * 通知渠道请求构造域（S4-15 自 src/notifications.js 原样移出）。
 * 六类渠道的 URL、headers、原始 body/解析 body、鉴权/签名头清单与键序逐字保持；
 * 为满足新函数 ≤60 行，按 base 分支顺序拆为各渠道 segment + applyWebhookSignature，
 * webhook/ntfy 的鉴权头写入仍按原分支内的相对顺序执行。
 * deps（clampText / BARK_LEVELS / NEW_CHANNEL_TYPES）由根门面冻结注入，
 * 本文件不反向 import src/notifications.js，也不引用 normalize/。
 */
import { createHmac } from 'node:crypto';

/* 固定签名头名称：不允许用户在自定义鉴权头中复用（大小写不敏感）。 */
export const SIGNATURE_HEADER = 'X-SubDeck-Signature';
export const TIMESTAMP_HEADER = 'X-SubDeck-Timestamp';
export const PUSHPLUS_ENDPOINT = 'https://www.pushplus.plus/send';
export const MAX_TITLE_LENGTH = 200;
export const MAX_MESSAGE_LENGTH = 1000;

function buildFeishuRequest(config, title, message) {
  const url = String(config.url || '');
  const lines = ['订阅控制台（Sub-Deck）'];
  if (title) lines.push(title);
  if (message) lines.push(message);
  return { url, body: { msg_type: 'text', content: { text: lines.join('\n') } } };
}

function buildPushplusRequest(deps, config, payload, title, message) {
  const { clampText } = deps;
  const url = PUSHPLUS_ENDPOINT;
  const pushTitle = clampText(title, 100);
  const lines = [];
  if (message) lines.push(message);
  if (payload.objectName) lines.push(`对象：${payload.objectName}`);
  const content = clampText(lines.join('\n'), MAX_MESSAGE_LENGTH) || pushTitle;
  return {
    url,
    body: {
      token: String(config.token || ''),
      title: pushTitle,
      content,
      template: 'txt',
    },
  };
}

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

function buildNtfyRequest(config, title, message, headers, authHeaders) {
  const server = String(config.url || '').replace(/\/+$/, '');
  const topic = String(config.topic || '');
  if (!server || !topic) return { url: '', body: {} };
  const url = `${server}/${encodeURIComponent(topic)}`;
  const priority = Number(config.priority);
  const body = {
    title,
    message,
    priority: Number.isInteger(priority) && priority >= 1 && priority <= 5 ? priority : 3,
    tags: Array.isArray(config.tags) ? config.tags.map((tag) => String(tag)) : [],
  };
  if (config.token) {
    headers.Authorization = `Bearer ${String(config.token)}`;
    authHeaders.push('Authorization');
  }
  return { url, body };
}

function buildBarkRequest(deps, config, title, message) {
  const { BARK_LEVELS } = deps;
  const server = String(config.url || '').replace(/\/+$/, '');
  const key = String(config.key || '');
  if (!server || !key) return { url: '', body: {} };
  const url = `${server}/${encodeURIComponent(key)}`;
  return {
    url,
    body: {
      title,
      body: message,
      group: String(config.group || ''),
      sound: String(config.sound || ''),
      level: BARK_LEVELS.includes(config.level) ? config.level : 'active',
    },
  };
}

function buildGotifyRequest(config, title, message) {
  const server = String(config.url || '').replace(/\/+$/, '');
  const token = String(config.token || '');
  if (!server || !token) return { url: '', body: {} };
  const url = `${server}/message?token=${encodeURIComponent(token)}`;
  const priority = Number(config.priority);
  return {
    url,
    body: {
      title,
      message,
      priority: Number.isInteger(priority) && priority >= 0 && priority <= 10 ? priority : 5,
    },
  };
}

function applyWebhookSignature(channel, config, headers, signatureHeaders, rawBody) {
  // 签名只对通用 Webhook 生效；签名串为「秒级时间戳 + '.' + 实际发送的原始 body」。
  // 每次调用（含重试）重新生成时间戳，保证重试请求的签名同样有效。
  if (channel.type === 'webhook' && config.signingSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', String(config.signingSecret))
      .update(`${timestamp}.${rawBody}`, 'utf8')
      .digest('hex');
    headers[TIMESTAMP_HEADER] = timestamp;
    headers[SIGNATURE_HEADER] = `sha256=${signature}`;
    signatureHeaders.push(TIMESTAMP_HEADER, SIGNATURE_HEADER);
  }
}

/** 三类渠道的请求构造（S4-15 起实现移入本域）；公共入口由根门面保持。 */
export function buildChannelRequestWithDeps(deps, channel, payload) {
  const { NEW_CHANNEL_TYPES, clampText } = deps;
  const config = channel.config || {};
  const newType = NEW_CHANNEL_TYPES.has(channel.type);
  const title = clampText(payload.title, newType ? 100 : MAX_TITLE_LENGTH);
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

  if (channel.type === 'feishu') {
    ({ url, body } = buildFeishuRequest(config, title, message));
  } else if (channel.type === 'pushplus') {
    ({ url, body } = buildPushplusRequest(deps, config, payload, title, message));
  } else if (channel.type === 'webhook') {
    ({ url, body } = buildWebhookRequest(config, payload, title, message, headers, authHeaders));
  } else if (channel.type === 'ntfy') {
    ({ url, body } = buildNtfyRequest(config, title, message, headers, authHeaders));
  } else if (channel.type === 'bark') {
    ({ url, body } = buildBarkRequest(deps, config, title, message));
  } else if (channel.type === 'gotify') {
    ({ url, body } = buildGotifyRequest(config, title, message));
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
