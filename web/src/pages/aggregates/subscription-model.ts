import type { JsonObject } from '@/lib/api-types';
import {
  asRecord,
  asStringArray,
  generateAccessToken,
  generateSkAccessToken,
  toText,
} from './aggregate-model';

export interface SubscriptionSummary {
  name: string;
  displayName: string;
  remark: string;
  source: 'remote' | 'local';
  host: string;
  tag: string[];
  noCache: boolean;
  noFlow: boolean;
  mergeSources: string;
  processCount: number;
  enabled: boolean;
  hasAccessToken: boolean;
  accessTokenMask?: string;
  link?: JsonObject | null;
}

export interface SubscriptionDetail extends SubscriptionSummary {
  url?: string;
  content?: string;
  ua?: string;
  subUserinfo?: string;
  process?: unknown[];
}

export interface SubscriptionFormState {
  name: string;
  displayName: string;
  remark: string;
  source: 'remote' | 'local';
  url: string;
  content: string;
  ua: string;
  subUserinfo: string;
  noCache: boolean;
  noFlow: boolean;
  mergeSources: '' | 'localFirst' | 'remoteFirst';
  tags: string;
  process: string;
  tokenEnabled: boolean;
  tokenKind: 'keep' | 'set' | 'clear';
  tokenValue: string;
}

export function asSubscriptionSummary(value: JsonObject): SubscriptionSummary {
  const link = value.link && typeof value.link === 'object' ? (value.link as JsonObject) : null;
  return {
    name: toText(value.name),
    displayName: toText(value.displayName),
    remark: toText(value.remark),
    source: value.source === 'local' ? 'local' : 'remote',
    host: toText(value.host),
    tag: asStringArray(value.tag),
    noCache: value.noCache === true,
    noFlow: value.noFlow === true,
    mergeSources: toText(value.mergeSources),
    processCount: Number(value.processCount) || 0,
    enabled: value.enabled !== false,
    hasAccessToken: Boolean(value.hasAccessToken),
    accessTokenMask: toText(value.accessTokenMask),
    link,
  };
}

export function summaryTitle(subscription: SubscriptionSummary): string {
  return subscription.displayName || subscription.name;
}

export function subscriptionForm(data?: SubscriptionDetail | null): SubscriptionFormState {
  return {
    name: data?.name ?? '',
    // 现有订阅没有 displayName 时，用内部标识初始化可见名称；表单不再暴露内部字段。
    displayName: data ? data.displayName || data.name : '',
    remark: data?.remark ?? '',
    source: data?.source === 'local' ? 'local' : 'remote',
    url: data?.url ?? '',
    content: data?.content ?? '',
    ua: data?.ua ?? '',
    subUserinfo: data?.subUserinfo ?? '',
    noCache: data?.noCache === true,
    noFlow: data?.noFlow === true,
    mergeSources:
      data?.mergeSources === 'localFirst' || data?.mergeSources === 'remoteFirst'
        ? data.mergeSources
        : '',
    tags: (data?.tag || []).join(', '),
    process: JSON.stringify(Array.isArray(data?.process) ? data.process : [], null, 2),
    tokenEnabled: Boolean(data?.hasAccessToken),
    tokenKind: 'keep',
    tokenValue: '',
  };
}

export function newSubscriptionForm(): SubscriptionFormState {
  return {
    ...subscriptionForm(null),
    name: generateSubscriptionInternalName(),
    tokenEnabled: true,
    tokenKind: 'set',
    tokenValue: generateSubscriptionAccessToken(),
  };
}

/** 新建订阅的内部标识：随机、URL 安全、不含 `/`，用户界面不展示。 */
export function generateSubscriptionInternalName(): string {
  return `sub-${generateAccessToken().slice(0, 16)}`;
}

/** 订阅访问密钥与聚合统一为 sk- 格式（51 位）。 */
export function generateSubscriptionAccessToken(): string {
  return generateSkAccessToken();
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 内部标识由系统生成/沿用，只有生成结果不完整时才提示刷新。 */
function subscriptionNameErrors(form: SubscriptionFormState): string[] {
  const name = form.name.trim();
  if (!name || name.length > 128 || name.includes('/')) {
    return ['订阅标识生成失败，请刷新重试'];
  }
  return [];
}

function subscriptionDisplayNameErrors(form: SubscriptionFormState): string[] {
  const errors: string[] = [];
  const displayName = form.displayName.trim();
  if (!displayName) errors.push('名称不能为空');
  if (displayName.length > 200) errors.push('名称不能超过 200 个字符');
  if (hasControlChars(form.displayName)) errors.push('名称不能包含控制字符');
  return errors;
}

function subscriptionRemarkErrors(form: SubscriptionFormState): string[] {
  return form.remark.length > 2000 ? ['备注不能超过 2000 个字符'] : [];
}

function subscriptionUrlLineErrors(url: string): string[] {
  const errors: string[] = [];
  const lines = url
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const [index, line] of lines.entries()) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(line);
    } catch {
      errors.push(`订阅地址第 ${index + 1} 行不是合法的 URL`);
    }
    if (parsed && !['http:', 'https:'].includes(parsed.protocol)) {
      errors.push(`订阅地址第 ${index + 1} 行只支持 http/https`);
    }
  }
  return errors;
}

function subscriptionUrlErrors(form: SubscriptionFormState): string[] {
  const errors: string[] = [];
  if (form.source === 'remote' && !form.url.trim() && !form.mergeSources) {
    errors.push('远程订阅必须填写订阅地址');
  }
  if (form.url.length > 64 * 1024) errors.push('订阅地址过长');
  errors.push(...subscriptionUrlLineErrors(form.url));
  return errors;
}

function subscriptionProcessErrors(form: SubscriptionFormState): string[] {
  const process = form.process.trim();
  if (!process) return [];
  try {
    const parsed = JSON.parse(process) as unknown;
    return Array.isArray(parsed) ? [] : ['处理流程必须是 JSON 数组'];
  } catch {
    return ['处理流程不是合法 JSON'];
  }
}

function subscriptionTokenErrors(form: SubscriptionFormState, hasStored: boolean): string[] {
  const errors: string[] = [];
  if (form.tokenEnabled && form.tokenKind === 'set') {
    const length = form.tokenValue.trim().length;
    if (length < 6 || length > 128) errors.push('访问密钥需为 6–128 个字符');
  }
  if (form.tokenEnabled && !hasStored && !(form.tokenKind === 'set' && form.tokenValue.trim())) {
    errors.push('访问密钥已开启，请填写密钥或关闭开关');
  }
  return errors;
}

function subscriptionClearTokenError(form: SubscriptionFormState, editing: boolean): string[] {
  if (editing && form.tokenKind === 'clear' && form.tokenEnabled) {
    return ['清除密钥时请同时关闭访问密钥开关'];
  }
  return [];
}

export function validateSubscriptionForm(
  form: SubscriptionFormState,
  editing: boolean,
  hasStored = false,
): string[] {
  return [
    ...subscriptionNameErrors(form),
    ...subscriptionDisplayNameErrors(form),
    ...subscriptionRemarkErrors(form),
    ...subscriptionUrlErrors(form),
    ...subscriptionProcessErrors(form),
    ...subscriptionTokenErrors(form, hasStored),
    ...subscriptionClearTokenError(form, editing),
  ];
}

export function buildSubscriptionPayload(form: SubscriptionFormState): JsonObject {
  const tags = form.tags
    .split(/[,，\n]/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 100);
  const process = form.process.trim() ? (JSON.parse(form.process) as unknown[]) : [];
  const payload: JsonObject = {
    name: form.name.trim(),
    displayName: form.displayName.trim(),
    remark: form.remark.trim(),
    source: form.source,
    url: form.source === 'remote' ? form.url.trim() : '',
    content: form.source === 'local' ? form.content : '',
    ua: form.ua.trim(),
    subUserinfo: form.subUserinfo.trim(),
    noCache: form.noCache,
    noFlow: form.noFlow,
    mergeSources: form.mergeSources,
    tag: tags,
    process,
  };
  if (form.tokenKind === 'set' && form.tokenEnabled && form.tokenValue.trim()) {
    payload.accessToken = form.tokenValue.trim();
  }
  if (form.tokenKind === 'clear' || !form.tokenEnabled) payload.clearAccessToken = true;
  return payload;
}

export function subscriptionLinkName(value: SubscriptionSummary): string {
  const linkName = value.link && typeof value.link === 'object' ? toText(value.link.name) : '';
  return linkName || '尚未创建公开链接';
}

export function checkTone(status: string): 'ok' | 'error' | 'warn' | 'idle' {
  if (status === 'ok') return 'ok';
  if (status === 'failed') return 'error';
  if (status === 'unknown') return 'warn';
  return 'idle';
}

export function subscriptionEngineError(
  overview?: {
    configured: boolean;
    reachable: boolean;
    error: string;
  } | null,
): string {
  if (!overview) return '';
  if (!overview.configured) return '订阅引擎尚未配置，请先在设置中检查服务。';
  if (!overview.reachable) return overview.error || '订阅引擎不可达，订阅管理暂不可用。';
  return '';
}

export function asCheckItem(value: JsonObject | undefined) {
  const item = asRecord(value);
  const latest = asRecord(item.latest);
  return {
    status: toText(item.status, 'unknown') || 'unknown',
    label: toText(item.statusLabel, '未知') || '未知',
    running: item.running === true,
    checkState: toText(item.checkState, 'never') || 'never',
    latest,
    attention: asRecord(item.attention),
    traffic: asRecord(item.traffic),
    expire: asRecord(item.expire),
    ttfb: asRecord(item.ttfb),
    rateLimit: asRecord(item.rateLimit),
  };
}
