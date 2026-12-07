/*
 * 渠道输入读取 helper（S4-15 自 src/notifications.js 原样移出）。
 * 判定顺序、边界值与错误文案逐字保持；BARK_LEVELS 是全仓唯一定义，
 * 根门面（publicChannel）与投递域（buildChannelRequest）经本导出共享，不复制第二份。
 */
export const BARK_LEVELS = ['active', 'timeSensitive', 'passive'];

export function readHttpUrl(raw, { required = true, defaultValue = '', forbidQuery = false } = {}) {
  let text = String(raw ?? '').trim();
  if (!text) text = defaultValue;
  if (!text) {
    if (required) return { error: '服务器地址不能为空' };
    return { value: '' };
  }
  if (text.length > 2048) return { error: '服务器地址不能超过 2048 个字符' };
  let parsed;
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
  input,
  key,
  existingValue,
  { clear = false, label, min = 1, max = 512 } = {},
) {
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

export function readChannelPriority(input, existingValue, { min, max, defaultValue, label }) {
  const raw = input.priority;
  const blank = raw === undefined || raw === null || String(raw).trim() === '';
  if (blank) {
    const existing = Number(existingValue);
    if (
      existingValue !== undefined &&
      existingValue !== null &&
      existingValue !== '' &&
      Number.isInteger(existing) &&
      existing >= min &&
      existing <= max
    ) {
      return { value: existing };
    }
    return { value: defaultValue };
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    return { error: `${label}需为 ${min}–${max} 的整数` };
  }
  return { value };
}

export function readNtfyTopic(input, existingValue) {
  const raw = input.topic;
  if (typeof raw === 'string' && raw.trim()) {
    const topic = raw.trim();
    if (topic.length < 1 || topic.length > 64) {
      return { error: 'ntfy topic 长度需为 1–64 个字符' };
    }
    if (!/^[A-Za-z0-9_-]+$/.test(topic)) {
      return { error: 'ntfy topic 只能包含字母、数字、下划线和短横线' };
    }
    return { value: topic };
  }
  if (typeof existingValue === 'string' && existingValue) {
    return { value: existingValue };
  }
  return { error: 'ntfy topic 不能为空' };
}

export function readNtfyTags(input, existingValue) {
  let rawList;
  if (input.tags === undefined) {
    rawList = Array.isArray(existingValue) ? existingValue : [];
  } else if (Array.isArray(input.tags)) {
    rawList = input.tags;
  } else if (typeof input.tags === 'string') {
    rawList = input.tags.split(/[,，]/);
  } else {
    return { error: 'ntfy tags 必须是数组' };
  }
  const tags = [];
  for (const raw of rawList) {
    if (raw === undefined || raw === null) continue;
    const tag = String(raw).trim();
    if (!tag) continue;
    if (tag.length < 1 || tag.length > 32) {
      return { error: 'ntfy 单个 tag 长度需为 1–32 个字符' };
    }
    // eslint-disable-next-line no-control-regex -- 有意拒绝 tag 中的 C0 控制字符和 DEL
    if (/[\u0000-\u001f\u007f]/.test(tag)) {
      return { error: 'ntfy tags 不能包含控制字符' };
    }
    tags.push(tag);
  }
  if (tags.length > 10) return { error: 'ntfy tags 最多 10 个' };
  return { value: tags };
}

export function readBarkLevel(input, existingValue) {
  const raw = input.level === undefined ? existingValue : input.level;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { value: 'active' };
  }
  const level = String(raw).trim();
  if (!BARK_LEVELS.includes(level)) {
    return { error: 'Bark level 只能是 active、timeSensitive 或 passive' };
  }
  return { value: level };
}

export function readOptionalText(input, key, existingValue, max, label) {
  const raw = input[key] === undefined ? existingValue : input[key];
  if (raw === undefined || raw === null) return { value: '' };
  const text = String(raw).trim();
  if (text.length > max) return { error: `${label}不能超过 ${max} 个字符` };
  return { value: text };
}

export function readOptionalSecret(input, key, existingValue, { clear = false } = {}) {
  const raw = input[key];
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (clear) return '';
  return existingValue || '';
}

export function readFeishuUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { error: '飞书 Webhook 地址不能为空' };
  if (text.length > 2048) return { error: '飞书 Webhook 地址不能超过 2048 个字符' };
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { error: '请输入合法的飞书群机器人 Webhook 地址' };
  }
  if (parsed.protocol !== 'https:') return { error: '飞书 Webhook 地址必须使用 https' };
  if (parsed.username || parsed.password) {
    return { error: '飞书 Webhook 地址不能包含账号密码' };
  }
  if (parsed.search || parsed.hash) {
    return { error: '飞书 Webhook 地址不能包含查询参数或片段' };
  }
  if (parsed.port) return { error: '飞书 Webhook 地址不能包含端口' };
  if (parsed.hostname !== 'open.feishu.cn') {
    return { error: '飞书 Webhook 地址必须为 open.feishu.cn 官方域名' };
  }
  if (!parsed.pathname.startsWith('/open-apis/bot/v2/hook/')) {
    return { error: '飞书 Webhook 地址路径必须为 /open-apis/bot/v2/hook/<token>' };
  }
  const token = parsed.pathname.slice('/open-apis/bot/v2/hook/'.length);
  if (!token || token.includes('/') || /\s/.test(token)) {
    return { error: '飞书 Webhook 地址缺少有效的 token' };
  }
  return { value: text };
}

export function readPushplusToken(input, existingValue, { clear = false } = {}) {
  const raw = input.token;
  if (typeof raw === 'string' && raw.trim()) {
    const token = raw.trim();
    if (token.length < 8 || token.length > 256) {
      return { error: 'PushPlus Token 长度需为 8–256 个字符' };
    }
    // eslint-disable-next-line no-control-regex -- 有意拒绝 C0 控制字符和 DEL
    if (/\s/.test(token) || /[\u0000-\u001f\u007f]/.test(token)) {
      return { error: 'PushPlus Token 不能包含空白或控制字符' };
    }
    return { value: token };
  }
  if (clear) return { value: '' };
  return { value: existingValue || '' };
}

const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function readSmtpHost(raw) {
  const host = String(raw ?? '').trim();
  if (!host) return { error: 'SMTP 服务器地址不能为空' };
  if (host.length > 255) return { error: 'SMTP 服务器地址不能超过 255 个字符' };
  // eslint-disable-next-line no-control-regex -- 拒绝空白/控制字符与 URL 语法，避免命令注入
  if (/\s/.test(host) || /[\u0000-\u001f\u007f/\\@]/.test(host)) {
    return { error: 'SMTP 服务器地址不能包含空白、协议或路径' };
  }
  return { value: host };
}

export function readSmtpPort(raw, existingValue) {
  const value = raw === undefined ? existingValue : raw;
  if (value === undefined || value === null || String(value).trim() === '') return { value: 25 };
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: 'SMTP 端口需为 1–65535 的整数' };
  }
  return { value: port };
}

export function readEmailAddress(raw, label) {
  const text = String(raw ?? '').trim();
  if (!text) return { error: `${label}不能为空` };
  if (text.length > 254) return { error: `${label}不能超过 254 个字符` };
  if (!EMAIL_PATTERN.test(text)) return { error: `${label}不是合法的邮箱地址` };
  return { value: text };
}

export function readEmailList(raw) {
  let list;
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') list = raw.split(/[,，;；\s]+/);
  else list = [];
  const addresses = [];
  for (const item of list) {
    if (item === undefined || item === null) continue;
    const text = String(item).trim();
    if (!text) continue;
    const result = readEmailAddress(text, '收件人');
    if (result.error) return { error: result.error };
    if (!addresses.includes(result.value)) addresses.push(result.value);
  }
  if (!addresses.length) return { error: '至少填写一个收件邮箱' };
  if (addresses.length > 10) return { error: '收件邮箱最多 10 个' };
  return { value: addresses };
}
