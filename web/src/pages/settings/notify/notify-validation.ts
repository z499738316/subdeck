import type { ZodType } from 'zod';
import {
  channelFormSchema,
  splitEmailList,
  type ChannelFormValues,
  type ClearFlags,
} from './notify-model';

const ALLOWED_HEADERS = new Set(['x-subdeck-signature', 'x-subdeck-timestamp']);
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export interface ChannelSchemaOptions {
  savedSameType: boolean;
  hasSavedUrl: boolean;
  existingNames: string[];
  clear: ClearFlags;
}

type Issue = (field: keyof ChannelFormValues, message: string) => void;

function parseHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.host) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function validateNameAndEvents(
  values: ChannelFormValues,
  existingNames: string[],
  issue: Issue,
): void {
  const name = values.name.trim();
  if (!name) issue('name', '渠道名称不能为空');
  else if (name.length > 64) issue('name', '渠道名称不能超过 64 个字符');
  else if (existingNames.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
    issue('name', '渠道名称已存在');
  }
  if (!values.events.length) issue('events', '至少选择一个事件');
}

function validateWebhookHeader(
  values: ChannelFormValues,
  saved: boolean,
  clear: ClearFlags,
  issue: Issue,
): void {
  const rawHeader = values.headerName.trim();
  if (rawHeader && !HEADER_NAME_RE.test(rawHeader)) {
    issue('headerName', '鉴权头名称包含非法字符');
  } else if (rawHeader && ALLOWED_HEADERS.has(rawHeader.toLowerCase())) {
    issue('headerName', '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp');
  }
  if (rawHeader && !values.headerValue.trim() && !saved && !clear.headerName) {
    issue('headerValue', '请填写鉴权头值，或清空鉴权头名称');
  }
}

function validateWebhook(
  values: ChannelFormValues,
  saved: boolean,
  hasSavedUrl: boolean,
  clear: ClearFlags,
  issue: Issue,
) {
  const url = values.url.trim();
  if (!url && !hasSavedUrl && !clear.url) issue('url', 'Webhook URL 不能为空');
  else if (url && !parseHttpUrl(url)) {
    issue('url', 'Webhook URL 必须是 http/https 地址，且不能包含账号密码');
  }
  validateWebhookHeader(values, saved, clear, issue);
  if (values.bodyFormat === 'custom') {
    const template = values.bodyTemplate.trim();
    if (!template && !saved && !clear.bodyTemplate) issue('bodyTemplate', '自定义模板不能为空');
    else if (template.length > 8192) issue('bodyTemplate', '自定义模板不能超过 8192 个字符');
    else if (template) {
      try {
        JSON.parse(template);
      } catch {
        issue('bodyTemplate', '自定义模板必须是合法 JSON');
      }
      for (const match of template.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
        const name = String(match[1] || '').trim();
        if (!['event', 'object', 'title', 'message', 'timestamp'].includes(name)) {
          issue('bodyTemplate', `不支持占位符 {{${name}}}`);
        }
      }
    }
    if (clear.bodyTemplate && template) {
      issue('bodyTemplate', '已标记清除时不能再填写模板');
    }
  }
  const signing = values.signingSecret.trim();
  if (signing && (signing.length < 16 || signing.length > 256)) {
    issue('signingSecret', '签名密钥需为 16–256 个字符');
  }
  if (clear.headerValue && values.headerValue.trim()) {
    issue('headerValue', '已标记清除时不能再填写鉴权头值');
  }
}

function validateEmail(values: ChannelFormValues, saved: boolean, clear: ClearFlags, issue: Issue) {
  const host = values.host.trim();
  if (!host) issue('host', 'SMTP 服务器不能为空');
  else if (!/^[A-Za-z0-9.:[\]-]+$/.test(host)) {
    issue('host', 'SMTP 服务器只填主机名或 IP，不含协议和路径');
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    issue('port', 'SMTP 端口需为 1–65535 的整数');
  }
  const username = values.username.trim();
  const password = values.password.trim();
  if (password && !username && !saved) issue('username', '填写 SMTP 密码时必须填写用户名');
  if (clear.password && password) issue('password', '已标记清除时不能再填写密码');
  const from = values.from.trim();
  if (!from) issue('from', '发件人不能为空');
  else if (!EMAIL_RE.test(from)) issue('from', '发件人不是合法的邮箱地址');
  const to = splitEmailList(values.to);
  if (!to.length) issue('to', '至少填写一个收件邮箱');
  else if (to.length > 10) issue('to', '收件邮箱最多 10 个');
  else if (to.some((item) => !EMAIL_RE.test(item))) issue('to', '收件人包含非法邮箱地址');
}

function validateSecrets(
  values: ChannelFormValues,
  saved: boolean,
  hasSavedUrl: boolean,
  clear: ClearFlags,
  issue: Issue,
): void {
  if (values.type === 'webhook') validateWebhook(values, saved, hasSavedUrl, clear, issue);
  else validateEmail(values, saved, clear, issue);
}

export function buildChannelSchema(
  options: ChannelSchemaOptions,
): ZodType<ChannelFormValues, ChannelFormValues> {
  return channelFormSchema.superRefine((values, ctx) => {
    const issue: Issue = (field, message) =>
      ctx.addIssue({ code: 'custom', path: [field], message });
    validateNameAndEvents(values, options.existingNames, issue);
    validateSecrets(values, options.savedSameType, options.hasSavedUrl, options.clear, issue);
  });
}

const SERVER_FIELD_RULES: [RegExp, keyof ChannelFormValues][] = [
  [/名称/, 'name'],
  [/类型/, 'type'],
  [/SMTP 服务器|主机/, 'host'],
  [/端口/, 'port'],
  [/发件人/, 'from'],
  [/收件人|收件邮箱/, 'to'],
  [/用户名/, 'username'],
  [/SMTP 密码/, 'password'],
  [/请求体格式/, 'bodyFormat'],
  [/模板|占位符/, 'bodyTemplate'],
  [/签名/, 'signingSecret'],
  [/鉴权头/, 'headerName'],
  [/Webhook|地址|URL|服务器/, 'url'],
];

export function channelServerField(message: string): keyof ChannelFormValues | null {
  for (const [pattern, field] of SERVER_FIELD_RULES) {
    if (pattern.test(message)) return field;
  }
  return null;
}
