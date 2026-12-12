/*
 * 渠道输入读取 helper（S4-15 自 src/notifications.js 原样移出）。
 * 只保留 Webhook 与邮件（SMTP）所需字段；判定顺序、边界值与错误文案保持不变。
 */
import type { ChannelInput } from './index.js';

export interface ReadResult<T> {
  error?: string;
  value?: T;
}

export interface ReadHttpUrlOptions {
  required?: boolean;
  defaultValue?: string;
  forbidQuery?: boolean;
}

export interface ReadSecretOptions {
  clear?: boolean;
  label?: string;
  min?: number;
  max?: number;
}

export interface ReadOptionalSecretOptions {
  clear?: boolean;
}

export function readHttpUrl(
  raw: unknown,
  { required = true, defaultValue = '', forbidQuery = false }: ReadHttpUrlOptions = {},
): ReadResult<string> {
  let text = String(raw ?? '').trim();
  if (!text) text = defaultValue;
  if (!text) {
    if (required) return { error: '服务器地址不能为空' };
    return { value: '' };
  }
  if (text.length > 2048) return { error: '服务器地址不能超过 2048 个字符' };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { error: '服务器地址不是合法的 URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: '服务器地址只支持 http/https' };
  }
  if (parsed.username || parsed.password) {
    return { error: '服务器地址不能包含账号密码' };
  }
  if (!parsed.hostname) return { error: '服务器地址缺少域名' };
  if (forbidQuery && (parsed.search || parsed.hash)) {
    return { error: '服务器地址不能包含查询参数或片段' };
  }
  return { value: text.replace(/\/+$/, '') };
}

export function readSecretValue(
  input: ChannelInput,
  key: string,
  existingValue: string | undefined,
  { clear = false, label, min = 1, max = 512 }: ReadSecretOptions = {},
): ReadResult<string> {
  const raw = input[key];
  if (typeof raw === 'string' && raw.trim()) {
    const value = raw.trim();
    if (value.length < min || value.length > max) {
      return { error: `${label}长度需为 ${min}–${max} 个字符` };
    }
    // eslint-disable-next-line no-control-regex -- 有意拒绝 C0 控制字符和 DEL
    if (/\s/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) {
      return { error: `${label}不能包含空白或控制字符` };
    }
    return { value };
  }
  if (clear) return { value: '' };
  return { value: existingValue || '' };
}

export function readOptionalText(
  input: ChannelInput,
  key: string,
  existingValue: string | undefined,
  max: number,
  label: string,
): ReadResult<string> {
  const raw = input[key] === undefined ? existingValue : input[key];
  if (raw === undefined || raw === null) return { value: '' };
  const text = String(raw).trim();
  if (text.length > max) return { error: `${label}不能超过 ${max} 个字符` };
  return { value: text };
}

export function readOptionalSecret(
  input: ChannelInput,
  key: string,
  existingValue: string | undefined,
  { clear = false }: ReadOptionalSecretOptions = {},
): string {
  const raw = input[key];
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (clear) return '';
  return existingValue || '';
}

const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function readSmtpHost(raw: unknown): ReadResult<string> {
  const host = String(raw ?? '').trim();
  if (!host) return { error: 'SMTP 服务器地址不能为空' };
  if (host.length > 255) return { error: 'SMTP 服务器地址不能超过 255 个字符' };
  // eslint-disable-next-line no-control-regex -- 拒绝空白/控制字符与 URL 语法，避免命令注入
  if (/\s/.test(host) || /[\u0000-\u001f\u007f/\\@]/.test(host)) {
    return { error: 'SMTP 服务器地址不能包含空白、协议或路径' };
  }
  return { value: host };
}

export function readSmtpPort(raw: unknown, existingValue: unknown): ReadResult<number> {
  const value = raw === undefined ? existingValue : raw;
  if (value === undefined || value === null || String(value).trim() === '') return { value: 25 };
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: 'SMTP 端口需为 1–65535 的整数' };
  }
  return { value: port };
}

export function readEmailAddress(raw: unknown, label: string): ReadResult<string> {
  const text = String(raw ?? '').trim();
  if (!text) return { error: `${label}不能为空` };
  if (text.length > 254) return { error: `${label}不能超过 254 个字符` };
  if (!EMAIL_PATTERN.test(text)) return { error: `${label}不是合法的邮箱地址` };
  return { value: text };
}

export function readEmailList(raw: unknown): ReadResult<string[]> {
  let list: unknown[];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') list = raw.split(/[,，;；\s]+/);
  else list = [];
  const addresses: string[] = [];
  for (const item of list) {
    if (item === undefined || item === null) continue;
    const text = String(item).trim();
    if (!text) continue;
    const result = readEmailAddress(text, '收件人');
    if (result.error) return { error: result.error };
    const address = result.value;
    if (address === undefined) continue;
    if (!addresses.includes(address)) addresses.push(address);
  }
  if (!addresses.length) return { error: '至少填写一个收件邮箱' };
  if (addresses.length > 10) return { error: '收件邮箱最多 10 个' };
  return { value: addresses };
}
