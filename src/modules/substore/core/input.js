// Sub-Store 订阅/组合订阅输入校验（S6-6b-1 自 src/substore.js 搬入）。
import { HttpError } from '../../../errors.js';

export function readName(value, label = '名称') {
  const name = String(value ?? '').trim();
  if (!name) throw new HttpError(400, `${label}不能为空`);
  if (name.includes('/')) throw new HttpError(400, `${label}不能包含 /`);
  if (name.length > 128) throw new HttpError(400, `${label}不能超过 128 个字符`);
  return name;
}

function readText(value, maxLength = 2000) {
  if (value === undefined) return undefined;
  const text = String(value ?? '');
  if (text.length > maxLength) {
    throw new HttpError(400, `字段内容过长（最多 ${maxLength} 个字符）`);
  }
  return text;
}

function readStringArray(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new HttpError(400, '标签必须是数组');
  return value
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
    .slice(0, 100);
}

function readProcess(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new HttpError(400, '处理流程必须是 JSON 数组');
  return value;
}

/**
 * 订阅地址可以是单行 URL，也可以是 Sub-Store 支持的多行 URL。
 * 这里只做语法与协议校验，不阻止局域网地址（自建订阅常见）。
 */
export function assertSubscriptionUrls(value) {
  const lines = String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const [index, line] of lines.entries()) {
    if (line.length > 2048) {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行不能超过 2048 个字符`);
    }
    let parsed;
    try {
      parsed = new URL(line);
    } catch {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行不是合法的 URL`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行只支持 http/https`);
    }
    if (parsed.username || parsed.password) {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行不能包含账号密码`);
    }
    if (!parsed.hostname) {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行缺少域名`);
    }
  }
  return lines;
}

function applySubscriptionNameFields(data, input, create) {
  if (create || input.name !== undefined) data.name = readName(input.name, '订阅名称');
  if (create || input.displayName !== undefined) {
    data.displayName = readText(input.displayName, 200)?.trim() || '';
  }
  if (create || input.remark !== undefined) {
    data.remark = readText(input.remark, 2000)?.trim() || '';
  }
}

function applySubscriptionSourceFields(data, input, create, source) {
  if (create || input.source !== undefined) {
    const rawSource = String(input.source ?? '').trim();
    if (rawSource && rawSource !== 'local' && rawSource !== 'remote') {
      throw new HttpError(400, '未知的订阅来源类型');
    }
    data.source = source;
  }
  if (create || input.url !== undefined) {
    data.url = readText(input.url, 64 * 1024)?.trim() || '';
    if (data.url) assertSubscriptionUrls(data.url);
  }
  if (create || input.content !== undefined) {
    data.content = readText(input.content, 4 * 1024 * 1024) ?? '';
  }
}

function applySubscriptionBehaviorFields(data, input, create) {
  if (create || input.ua !== undefined) data.ua = readText(input.ua, 2000)?.trim() || '';
  if (create || input.subUserinfo !== undefined) {
    data.subUserinfo = readText(input.subUserinfo, 4000)?.trim() || '';
  }
  if (create || input.noCache !== undefined) data.noCache = Boolean(input.noCache);
  if (create || input.noFlow !== undefined) data.noFlow = Boolean(input.noFlow);
}

function applySubscriptionExtraFields(data, input, create) {
  if (create || input.mergeSources !== undefined) {
    const merge = String(input.mergeSources || '').trim();
    if (merge && !['localFirst', 'remoteFirst'].includes(merge)) {
      throw new HttpError(400, '未知的合并来源方式');
    }
    data.mergeSources = merge;
  }
  if (create || input.tag !== undefined) data.tag = readStringArray(input.tag) || [];
  if (create || input.process !== undefined) data.process = readProcess(input.process) || [];
}

export function normalizeSubscriptionInput(input, { create = false } = {}) {
  const source = input.source === 'local' ? 'local' : 'remote';
  const data = {};

  applySubscriptionNameFields(data, input, create);
  applySubscriptionSourceFields(data, input, create, source);
  applySubscriptionBehaviorFields(data, input, create);
  applySubscriptionExtraFields(data, input, create);

  if (create && data.source === 'remote' && !data.url && !data.mergeSources) {
    throw new HttpError(400, '远程订阅必须填写订阅地址');
  }
  return data;
}

export function normalizeCollectionInput(input, { create = false } = {}) {
  const data = {};

  if (create || input.name !== undefined) data.name = readName(input.name, '组合订阅名称');
  if (create || input.displayName !== undefined) {
    data.displayName = readText(input.displayName, 200)?.trim() || '';
  }
  if (create || input.remark !== undefined) {
    data.remark = readText(input.remark, 2000)?.trim() || '';
  }
  if (create || input.subscriptions !== undefined) {
    const names = readStringArray(input.subscriptions);
    if (!names) throw new HttpError(400, '订阅列表必须是数组');
    data.subscriptions = names;
  }
  if (create || input.process !== undefined) data.process = readProcess(input.process) || [];
  if (create || input.firstSubFlow !== undefined) {
    data.firstSubFlow = Boolean(input.firstSubFlow);
  }
  if (create || input.noFlow !== undefined) data.noFlow = Boolean(input.noFlow);
  if (create || input.tag !== undefined) data.tag = readStringArray(input.tag) || [];

  return data;
}
