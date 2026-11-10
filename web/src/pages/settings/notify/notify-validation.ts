import type { ZodType } from 'zod';
import {
  channelFormSchema,
  splitTags,
  type ChannelFormValues,
  type ClearFlags,
} from './notify-model';

const ALLOWED_HEADERS = new Set(['x-subdeck-signature', 'x-subdeck-timestamp']);
const FEISHU_URL_RE = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[^\s/]+$/;
const BARK_LEVELS = ['active', 'timeSensitive', 'passive'] as const;

export interface ChannelSchemaOptions {
  savedSameType: boolean;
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

function validateFeishu(
  values: ChannelFormValues,
  saved: boolean,
  clear: ClearFlags,
  issue: Issue,
) {
  const url = values.url.trim();
  if (!url && !saved && !clear.url) issue('url', '飞书 Webhook 地址不能为空');
  else if (url && !FEISHU_URL_RE.test(url)) {
    issue('url', '请输入 https://open.feishu.cn/open-apis/bot/v2/hook/<token> 格式的地址');
  }
}

function validatePushplus(
  values: ChannelFormValues,
  saved: boolean,
  clear: ClearFlags,
  issue: Issue,
) {
  const token = values.token.trim();
  if (!token && !saved && !clear.token) issue('token', 'PushPlus Token 不能为空');
  else if (token && (token.length < 8 || token.length > 256)) {
    issue('token', 'PushPlus Token 长度需为 8–256 个字符');
  }
}

function validateWebhook(
  values: ChannelFormValues,
  saved: boolean,
  clear: ClearFlags,
  issue: Issue,
) {
  const url = values.url.trim();
  if (!url && !saved && !clear.url) issue('url', 'Webhook URL 不能为空');
  else if (url && !parseHttpUrl(url)) {
    issue('url', 'Webhook URL 必须是 http/https 地址，且不能包含账号密码');
  }
  const header = values.headerName.trim().toLowerCase();
  if (header && ALLOWED_HEADERS.has(header)) {
    issue('headerName', '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp');
  }
  if (values.headerName.trim() && !values.headerValue.trim() && !saved) {
    issue('headerValue', '请填写鉴权头值，或清空鉴权头名称');
  }
  const signing = values.signingSecret.trim();
  if (signing && (signing.length < 16 || signing.length > 256)) {
    issue('signingSecret', '签名密钥需为 16–256 个字符');
  }
  if (clear.headerValue && values.headerValue.trim()) {
    issue('headerValue', '已标记清除时不能再填写鉴权头值');
  }
}

function validateNtfy(values: ChannelFormValues, saved: boolean, issue: Issue) {
  const url = values.url.trim();
  if (url && !parseHttpUrl(url))
    issue('url', '服务器地址必须是 http/https URL，且不能包含账号密码');
  if (!values.topic.trim() && !saved) issue('topic', 'ntfy topic 不能为空');
  else if (values.topic.trim() && !/^[A-Za-z0-9_-]{1,64}$/.test(values.topic.trim())) {
    issue('topic', 'ntfy topic 只能包含字母、数字、下划线、短横线，长度 1–64');
  }
  const token = values.token.trim();
  if (token && (token.length > 512 || /\s/.test(token))) {
    issue('token', 'ntfy Token 需为 1–512 个字符，且不能包含空白');
  }
  checkPriority(values.priority, 1, 5, 'ntfy 优先级需为 1–5 的整数', issue);
  const tags = splitTags(values.tags);
  if (tags.length > 10) issue('tags', 'tags 最多 10 个');
  else if (tags.some((tag) => tag.length < 1 || tag.length > 32)) {
    issue('tags', '每个 tag 需为 1–32 个字符');
  }
}

function validateBark(values: ChannelFormValues, saved: boolean, clear: ClearFlags, issue: Issue) {
  const url = values.url.trim();
  if (url && !parseHttpUrl(url))
    issue('url', '服务器地址必须是 http/https URL，且不能包含账号密码');
  const key = values.key.trim();
  if (!key && !saved && !clear.key) issue('key', 'Bark device key 不能为空');
  else if (key && (key.length > 256 || /\s/.test(key))) {
    issue('key', 'Bark device key 需为 1–256 个字符，且不能包含空白');
  }
  if (values.group.trim().length > 64) issue('group', 'Bark group 不能超过 64 个字符');
  if (values.sound.trim().length > 64) issue('sound', 'Bark sound 不能超过 64 个字符');
  if (!(BARK_LEVELS as readonly string[]).includes(values.level)) {
    issue('level', 'Bark level 只能是 active、timeSensitive 或 passive');
  }
}

function validateGotify(
  values: ChannelFormValues,
  saved: boolean,
  clear: ClearFlags,
  issue: Issue,
) {
  const url = values.url.trim();
  if (!url && !saved && !clear.url) issue('url', 'Gotify 服务器地址不能为空');
  else if (url && !parseHttpUrl(url)) {
    issue('url', '服务器地址必须是 http/https URL，且不能包含账号密码');
  }
  const token = values.token.trim();
  if (!token && !saved && !clear.token) issue('token', 'Gotify app token 不能为空');
  else if (token && (token.length > 512 || /\s/.test(token))) {
    issue('token', 'Gotify app token 需为 1–512 个字符，且不能包含空白');
  }
  checkPriority(values.priority, 0, 10, 'Gotify 优先级需为 0–10 的整数', issue);
}

function validateSecrets(
  values: ChannelFormValues,
  saved: boolean,
  clear: ClearFlags,
  issue: Issue,
): void {
  if (values.type === 'feishu') validateFeishu(values, saved, clear, issue);
  else if (values.type === 'pushplus') validatePushplus(values, saved, clear, issue);
  else if (values.type === 'webhook') validateWebhook(values, saved, clear, issue);
  else if (values.type === 'ntfy') validateNtfy(values, saved, issue);
  else if (values.type === 'bark') validateBark(values, saved, clear, issue);
  else validateGotify(values, saved, clear, issue);
}

export function buildChannelSchema(
  options: ChannelSchemaOptions,
): ZodType<ChannelFormValues, ChannelFormValues> {
  return channelFormSchema.superRefine((values, ctx) => {
    const issue: Issue = (field, message) =>
      ctx.addIssue({ code: 'custom', path: [field], message });
    validateNameAndEvents(values, options.existingNames, issue);
    validateSecrets(values, options.savedSameType, options.clear, issue);
  });
}

function checkPriority(
  value: string,
  min: number,
  max: number,
  message: string,
  issue: (field: keyof ChannelFormValues, message: string) => void,
): void {
  if (!value.trim()) return;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) issue('priority', message);
}

const SERVER_FIELD_RULES: [RegExp, keyof ChannelFormValues][] = [
  [/名称/, 'name'],
  [/类型/, 'type'],
  [/优先级/, 'priority'],
  [/device key|Bark/, 'key'],
  [/app token|Gotify/, 'token'],
  [/topic/i, 'topic'],
  [/tags?|tag /, 'tags'],
  [/level/, 'level'],
  [/group/, 'group'],
  [/sound/, 'sound'],
  [/签名/, 'signingSecret'],
  [/鉴权头/, 'headerName'],
  [/token/i, 'token'],
  [/Webhook|地址|URL|服务器/, 'url'],
];

export function channelServerField(message: string): keyof ChannelFormValues | null {
  for (const [pattern, field] of SERVER_FIELD_RULES) {
    if (pattern.test(message)) return field;
  }
  return null;
}
