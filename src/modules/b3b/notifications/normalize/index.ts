/*
 * 渠道输入归一化域（S4-15 自 src/notifications.js 原样移出）。
 * 口径：只支持 Webhook 与邮件（SMTP）；旧类型不再归一化，由上层展示为「旧类型（已下线）」。
 * 归一化顺序：类型解析 → 名称 → 事件订阅 → 启停 → 各渠道字段 → 配置不可用尾检。
 */
import {
  readEmailAddress,
  readEmailList,
  readHttpUrl,
  readOptionalText,
  readSecretValue,
  readSmtpHost,
  readSmtpPort,
} from './readers.js';
import type { ReadResult } from './readers.js';
import { WEBHOOK_BODY_FORMATS, validateWebhookTemplate } from '../../../../shared/webhook-body.js';

export interface ChannelInput {
  [key: string]: unknown;
}

export interface ChannelConfig {
  type?: string;
  url?: string;
  headerName?: string;
  headerValue?: string;
  signingSecret?: string;
  bodyFormat?: string;
  bodyTemplate?: string;
  host?: string;
  port?: number;
  secure?: boolean;
  allowInsecureAuth?: boolean;
  username?: string;
  password?: string;
  from?: string;
  to?: string[];
}

export interface ExistingChannel {
  type?: string;
  name?: string;
  enabled?: boolean;
  events?: string[];
  config?: ChannelConfig | null;
}

export interface NormalizeDeps {
  NOTIFICATION_EVENTS: readonly string[];
  DEFAULT_CHANNEL_EVENTS: readonly string[];
  clampText: (value: unknown, max?: number) => string;
  isSupportedType: (type: unknown) => boolean;
  reservedWebhookHeaders: readonly string[];
}

export interface NormalizedChannelValue {
  name: string;
  type: string;
  enabled: boolean;
  events: string[];
  config: ChannelConfig;
}

export interface NormalizeResult {
  errors: string[];
  value: NormalizedChannelValue | null;
}

interface CommonChannelFields {
  name: string;
  events: string[];
  enabled: boolean;
}

export const SIGNING_SECRET_MIN = 16;
export const SIGNING_SECRET_MAX = 256;
export const NEW_CHANNEL_TYPES = new Set(['email']);

function readCommonChannelFields(
  input: ChannelInput,
  existing: ExistingChannel | null,
  type: string,
  converting: boolean,
  errors: string[],
  deps: NormalizeDeps,
): CommonChannelFields {
  const { NOTIFICATION_EVENTS, DEFAULT_CHANNEL_EVENTS, clampText } = deps;
  const name = clampText(input.name !== undefined ? input.name : existing?.name, 64);
  if (!name) errors.push('渠道名称不能为空');

  let events: string[];
  if (input.events === undefined) {
    // 新建渠道只默认勾选 4.5.0 之前的 10 类事件；新事件必须手动勾选。
    events = existing?.events || [...DEFAULT_CHANNEL_EVENTS];
  } else if (Array.isArray(input.events)) {
    // 事件去重且保持首次出现的顺序（F-05）：重复项不影响派发，但不必占用存储/审计。
    events = [
      ...new Set(input.events.map(String).filter((item) => NOTIFICATION_EVENTS.includes(item))),
    ];
  } else {
    errors.push('事件订阅必须是数组');
    events = [];
  }

  // 旧类型转换后默认停用，必须由用户显式启用。
  const enabled = converting
    ? false
    : input.enabled === undefined
      ? existing?.enabled !== false
      : Boolean(input.enabled);
  return { name, events, enabled };
}

function applyChannelConfig(
  input: ChannelInput,
  type: string,
  oldConfig: ChannelConfig | null,
  errors: string[],
  deps: NormalizeDeps,
): ChannelConfig {
  const config: ChannelConfig = { type };
  if (type === 'webhook') applyWebhookChannel(config, input, oldConfig, errors, deps);
  else if (type === 'email') applyEmailChannel(config, input, oldConfig, errors);
  return config;
}

function applyWebhookBody(
  config: ChannelConfig,
  input: ChannelInput,
  oldConfig: ChannelConfig | null,
  errors: string[],
): void {
  const formatRaw = input.bodyFormat === undefined ? oldConfig?.bodyFormat : input.bodyFormat;
  const bodyFormat = WEBHOOK_BODY_FORMATS.includes(String(formatRaw || ''))
    ? String(formatRaw)
    : 'standard';
  if (input.bodyFormat !== undefined && !WEBHOOK_BODY_FORMATS.includes(String(input.bodyFormat))) {
    errors.push('请求体格式不支持');
  }
  config.bodyFormat = bodyFormat;
  if (bodyFormat !== 'custom') return;
  const templateRaw = typeof input.bodyTemplate === 'string' ? input.bodyTemplate.trim() : '';
  if (templateRaw) {
    const result: ReadResult<string> = validateWebhookTemplate(templateRaw);
    if (result.error) errors.push(result.error);
    else config.bodyTemplate = result.value;
  } else if (input.clearBodyTemplate) {
    // 显式清除，不保存模板
  } else if (oldConfig?.bodyTemplate) {
    config.bodyTemplate = oldConfig.bodyTemplate;
  } else {
    errors.push('自定义模板不能为空');
  }
}

function resolveWebhookUrl(
  input: ChannelInput,
  oldConfig: ChannelConfig | null,
  errors: string[],
): string {
  const urlInput = input.url;
  const urlBlank = urlInput === undefined || String(urlInput).trim() === '';
  const clearUrl = Boolean(input.clearUrl);
  if (urlBlank && clearUrl) return '';
  if (urlBlank && oldConfig?.url) return oldConfig.url.replace(/\/+$/, '');
  const urlResult = readHttpUrl(urlBlank ? '' : urlInput, { required: true });
  if (urlResult.error) errors.push(urlResult.error);
  return urlResult.value ? urlResult.value.replace(/\/+$/, '') : '';
}

function webhookHeaderName(
  input: ChannelInput,
  oldConfig: ChannelConfig | null,
  errors: string[],
  deps: NormalizeDeps,
): string {
  const { clampText, reservedWebhookHeaders } = deps;
  const clear = Boolean(input.clearHeaderName);
  const source =
    input.headerName !== undefined ? input.headerName : clear ? '' : oldConfig?.headerName;
  const headerName = clampText(source, 100);
  if (headerName && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
    errors.push('鉴权头名称包含非法字符');
  }
  if (headerName && reservedWebhookHeaders.includes(headerName.toLowerCase())) {
    errors.push(
      '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp（不区分大小写）',
    );
  }
  return headerName;
}

// eslint-disable-next-line no-control-regex -- 拒绝鉴权头值中的 C0 控制字符和 CR/LF
const HEADER_VALUE_CONTROL = /[\u0000-\u001f\u007f]/;

function webhookHeaderValue(
  input: ChannelInput,
  oldConfig: ChannelConfig | null,
  clearHeaderName: boolean,
  headerName: string,
  errors: string[],
): string {
  const raw = typeof input.headerValue === 'string' ? input.headerValue.trim() : '';
  if (clearHeaderName) {
    if (!raw) return '';
    if (!headerName) {
      errors.push('填写鉴权头值前请先填写鉴权头名称');
      return '';
    }
    if (HEADER_VALUE_CONTROL.test(raw)) {
      errors.push('鉴权头值不能包含控制字符');
      return '';
    }
    return raw;
  }
  if (raw) {
    if (HEADER_VALUE_CONTROL.test(raw)) {
      errors.push('鉴权头值不能包含控制字符');
      return '';
    }
    return raw;
  }
  if (input.clearHeaderValue) return '';
  return oldConfig?.headerValue || '';
}

function applyWebhookChannel(
  config: ChannelConfig,
  input: ChannelInput,
  oldConfig: ChannelConfig | null,
  errors: string[],
  deps: NormalizeDeps,
): void {
  config.url = resolveWebhookUrl(input, oldConfig, errors);
  const clearHeaderName = Boolean(input.clearHeaderName);
  config.headerName = webhookHeaderName(input, oldConfig, errors, deps);
  config.headerValue = webhookHeaderValue(
    input,
    oldConfig,
    clearHeaderName,
    config.headerName || '',
    errors,
  );

  // 签名密钥：留空保持原值；clearSigningSecret 显式清除；只对 webhook 生效。
  const signingRaw = typeof input.signingSecret === 'string' ? input.signingSecret.trim() : '';
  let signingSecret = oldConfig?.signingSecret || '';
  if (signingRaw) {
    if (signingRaw.length < SIGNING_SECRET_MIN || signingRaw.length > SIGNING_SECRET_MAX) {
      errors.push(`签名密钥需为 ${SIGNING_SECRET_MIN}–${SIGNING_SECRET_MAX} 个字符`);
    } else {
      signingSecret = signingRaw;
    }
  } else if (input.clearSigningSecret) {
    signingSecret = '';
  }
  if (signingSecret) config.signingSecret = signingSecret;

  applyWebhookBody(config, input, oldConfig, errors);
}

function applyEmailChannel(
  config: ChannelConfig,
  input: ChannelInput,
  oldConfig: ChannelConfig | null,
  errors: string[],
): void {
  const hostResult = readSmtpHost(input.host !== undefined ? input.host : oldConfig?.host);
  if (hostResult.error) errors.push(hostResult.error);
  else config.host = hostResult.value;

  const portResult = readSmtpPort(input.port, oldConfig?.port);
  if (portResult.error) errors.push(portResult.error);
  else config.port = portResult.value;

  config.secure = input.secure === undefined ? oldConfig?.secure === true : Boolean(input.secure);
  config.allowInsecureAuth =
    input.allowInsecureAuth === undefined
      ? oldConfig?.allowInsecureAuth === true
      : Boolean(input.allowInsecureAuth);

  const usernameResult = readOptionalText(
    input,
    'username',
    oldConfig?.username,
    256,
    'SMTP 用户名',
  );
  if (usernameResult.error) errors.push(usernameResult.error);
  else if (usernameResult.value) {
    // eslint-disable-next-line no-control-regex -- 拒绝 SMTP 用户名中的控制字符
    if (/[\u0000-\u001f\u007f]/.test(usernameResult.value)) {
      errors.push('SMTP 用户名不能包含控制字符');
    } else {
      config.username = usernameResult.value;
    }
  }

  const passwordResult = readSecretValue(input, 'password', oldConfig?.password, {
    clear: Boolean(input.clearPassword),
    label: 'SMTP 密码',
    max: 512,
  });
  if (passwordResult.error) errors.push(passwordResult.error);
  else if (passwordResult.value) config.password = passwordResult.value;

  const fromResult = readEmailAddress(
    input.from !== undefined ? input.from : oldConfig?.from,
    '发件人',
  );
  if (fromResult.error) errors.push(fromResult.error);
  else config.from = fromResult.value;

  const toResult = readEmailList(input.to !== undefined ? input.to : oldConfig?.to);
  if (toResult.error) errors.push(toResult.error);
  else config.to = toResult.value;

  if (config.password && !config.username) errors.push('填写 SMTP 密码时必须填写用户名');
}

/**
 * 校验并归一化渠道输入。existing 为解密后的旧配置；类型切换时不继承旧字段。
 * 返回 { errors, value }，value 是可直接加密保存的配置对象。
 */
export function normalizeChannelFields(
  input: ChannelInput,
  existing: ExistingChannel | null,
  deps: NormalizeDeps,
): NormalizeResult {
  const { isSupportedType } = deps;
  const errors: string[] = [];
  const existingType = existing?.type || '';
  // 旧类型没有可沿用的类型：未显式传 type 时不能把旧 key 当作新类型，
  // 必须让用户明确选择，转换流程才不会误报「类型已下线」。
  const fallbackType = existing && isSupportedType(existingType) ? existingType : '';
  const type = String(input.type === undefined ? fallbackType : (input.type ?? '')).trim();
  if (!type) {
    errors.push(
      existing && !isSupportedType(existing.type) ? '请选择新的渠道类型' : '请选择通知渠道类型',
    );
    return { errors, value: null };
  }
  if (!isSupportedType(type)) {
    errors.push('该通知渠道类型已下线');
    return { errors, value: null };
  }
  const sameType = type === existingType;
  const oldConfig = sameType ? existing?.config || null : null;
  const unavailable = sameType && existing && !existing.config;
  const converting = Boolean(existing && !isSupportedType(existing.type));

  const commonFields = readCommonChannelFields(input, existing, type, converting, errors, deps);
  const { name, events, enabled } = commonFields;

  const config = applyChannelConfig(input, type, oldConfig, errors, deps);

  if (unavailable && !config.url && !config.headerValue && !config.host) {
    errors.push('已保存的配置不可用，请重新填写');
  }
  return { errors, value: { name, type, enabled, events, config } };
}
