import type { SubscriptionSummary as SubscriptionView } from '@/lib/contracts/generated';
import type { JsonObject } from '@/pages/aggregates/aggregate-types';
import {
  asRecord,
  asStringArray,
  generateAccessToken,
  generateSkAccessToken,
  toText,
} from './aggregate-model';

/** 3.0 订阅身份是不变 `id`（sub_…）；`name` 是 Sub-Store 名称，只展示不可改。 */
export type SubscriptionSummary = SubscriptionView;

export type SubscriptionSourceKind = 'remote' | 'local' | 'merge';
export type SubscriptionMergeSources = '' | 'localFirst' | 'remoteFirst';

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
  /** 显式来源三态；保存时再映射为后端 `source` + `mergeSources`。 */
  sourceKind: SubscriptionSourceKind;
  url: string;
  content: string;
  ua: string;
  subUserinfo: string;
  noCache: boolean;
  noFlow: boolean;
  mergeSources: SubscriptionMergeSources;
  tags: string;
  process: string;
  tokenEnabled: boolean;
  tokenKind: 'keep' | 'set' | 'clear';
  tokenValue: string;
}

export function isMergeSources(value: unknown): value is 'localFirst' | 'remoteFirst' {
  return value === 'localFirst' || value === 'remoteFirst';
}

export function subscriptionSourceKind(input: {
  source?: string;
  mergeSources?: string;
}): SubscriptionSourceKind {
  if (input.source === 'local') return 'local';
  if (isMergeSources(input.mergeSources)) return 'merge';
  return 'remote';
}

export function sourceKindLabel(kind: SubscriptionSourceKind): string {
  if (kind === 'local') return '本地';
  if (kind === 'merge') return '合并';
  return '远程';
}

export function sourceKindTitle(kind: SubscriptionSourceKind, mergeSources?: string): string {
  if (kind === 'local') return '本地内容';
  if (kind === 'merge') {
    return `合并来源（${mergeSources === 'remoteFirst' ? '远程优先' : '本地优先'}）`;
  }
  return '远程订阅';
}

/** 切换三态只改来源与默认优先级，不清空任何已填/已存字段。 */
export function switchSubscriptionSource(
  form: SubscriptionFormState,
  next: SubscriptionSourceKind,
): SubscriptionFormState {
  return {
    ...form,
    sourceKind: next,
    mergeSources:
      next === 'merge' && !isMergeSources(form.mergeSources) ? 'localFirst' : form.mergeSources,
  };
}

export type SubscriptionFieldKey =
  | 'name'
  | 'displayName'
  | 'remark'
  | 'source'
  | 'url'
  | 'content'
  | 'mergeSources'
  | 'ua'
  | 'process'
  | 'token';

export type SubscriptionFieldErrors = Partial<Record<SubscriptionFieldKey, string>>;

export interface SubscriptionValidationResult {
  errors: string[];
  fieldErrors: SubscriptionFieldErrors;
}

export function asSubscriptionSummary(value: unknown): SubscriptionSummary {
  const raw = asRecord(value);
  const link = asRecord(raw.link);
  return {
    id: toText(raw.id) || toText(raw.subscriptionId),
    name: toText(raw.name),
    displayName: toText(raw.displayName),
    remark: toText(raw.remark),
    source: raw.source === 'local' ? 'local' : 'remote',
    host: toText(raw.host),
    tag: asStringArray(raw.tag),
    noCache: raw.noCache === true,
    noFlow: raw.noFlow === true,
    mergeSources: toText(raw.mergeSources),
    processCount: Number(raw.processCount) || 0,
    enabled: raw.enabled !== false,
    hasAccessToken: Boolean(raw.hasAccessToken),
    link: Object.keys(link).length
      ? {
          id: Number(link.id) || 0,
          slug: toText(link.slug),
          name: toText(link.name),
          publicPath: toText(link.publicPath),
        }
      : null,
  };
}

export function summaryTitle(subscription: SubscriptionSummary): string {
  return subscription.displayName || subscription.name;
}

export function subscriptionForm(data?: SubscriptionDetail | null): SubscriptionFormState {
  const mergeSources = isMergeSources(data?.mergeSources) ? data.mergeSources : '';
  const sourceKind: SubscriptionSourceKind =
    data?.source === 'local' ? 'local' : mergeSources ? 'merge' : 'remote';
  return {
    name: data?.name ?? '',
    // 现有订阅没有 displayName 时，用内部标识初始化可见名称；表单不再暴露内部字段。
    displayName: data ? data.displayName || data.name : '',
    remark: data?.remark ?? '',
    sourceKind,
    url: data?.url ?? '',
    content: data?.content ?? '',
    ua: data?.ua ?? '',
    subUserinfo: data?.subUserinfo ?? '',
    noCache: data?.noCache === true,
    noFlow: data?.noFlow === true,
    mergeSources,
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

type FieldErrorEntry = { field: SubscriptionFieldKey; message: string };

function sourceFieldErrorEntries(form: SubscriptionFormState): FieldErrorEntry[] {
  const entries: FieldErrorEntry[] = [];
  if (form.sourceKind === 'remote' && !form.url.trim()) {
    entries.push({ field: 'url', message: '远程订阅必须填写订阅地址' });
  }
  if (form.sourceKind === 'merge' && !form.url.trim()) {
    entries.push({ field: 'url', message: '合并来源必须填写订阅地址' });
  }
  if (form.url.length > 64 * 1024) entries.push({ field: 'url', message: '订阅地址过长' });
  for (const message of subscriptionUrlLineErrors(form.url)) {
    entries.push({ field: 'url', message });
  }
  if (form.sourceKind === 'merge') {
    if (!form.content.trim()) {
      entries.push({ field: 'content', message: '合并来源必须填写本地内容' });
    }
    if (!isMergeSources(form.mergeSources)) {
      entries.push({ field: 'mergeSources', message: '合并来源需选择本地优先或远程优先' });
    }
  }
  return entries;
}

function entriesFor(field: SubscriptionFieldKey, messages: string[]): FieldErrorEntry[] {
  return messages.map((message) => ({ field, message }));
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
    if (length < 16 || length > 128) errors.push('访问密钥需为 16–128 个字符');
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

export function validateSubscriptionFormFields(
  form: SubscriptionFormState,
  editing: boolean,
  hasStored = false,
): SubscriptionValidationResult {
  const entries: FieldErrorEntry[] = [
    ...entriesFor('name', subscriptionNameErrors(form)),
    ...entriesFor('displayName', subscriptionDisplayNameErrors(form)),
    ...entriesFor('remark', subscriptionRemarkErrors(form)),
    ...sourceFieldErrorEntries(form),
    ...entriesFor('process', subscriptionProcessErrors(form)),
    ...entriesFor('token', subscriptionTokenErrors(form, hasStored)),
    ...entriesFor('token', subscriptionClearTokenError(form, editing)),
  ];
  const fieldErrors: SubscriptionFieldErrors = {};
  for (const entry of entries) {
    if (!fieldErrors[entry.field]) fieldErrors[entry.field] = entry.message;
  }
  return { errors: entries.map((entry) => entry.message), fieldErrors };
}

export function validateSubscriptionForm(
  form: SubscriptionFormState,
  editing: boolean,
  hasStored = false,
): string[] {
  return validateSubscriptionFormFields(form, editing, hasStored).errors;
}

export function buildSubscriptionPayload(
  form: SubscriptionFormState,
  options: { includeName?: boolean } = {},
): JsonObject {
  const tags = form.tags
    .split(/[,，\n]/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 100);
  const process = form.process.trim() ? (JSON.parse(form.process) as unknown[]) : [];
  const mergeSources =
    form.sourceKind === 'merge' && isMergeSources(form.mergeSources) ? form.mergeSources : '';
  const payload: JsonObject = {
    displayName: form.displayName.trim(),
    remark: form.remark.trim(),
    source: form.sourceKind === 'local' ? 'local' : 'remote',
    url: form.url.trim(),
    content: form.content,
    ua: form.ua.trim(),
    subUserinfo: form.subUserinfo.trim(),
    noCache: form.noCache,
    noFlow: form.noFlow,
    mergeSources,
    tag: tags,
    process,
  };
  if (form.tokenKind === 'set' && form.tokenEnabled && form.tokenValue.trim()) {
    payload.accessToken = form.tokenValue.trim();
  }
  if (form.tokenKind === 'clear' || !form.tokenEnabled) payload.clearAccessToken = true;
  if (options.includeName !== false) payload.name = form.name.trim();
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
  overview?: { data: { configured: boolean; reachable: boolean; error: string } } | null,
): string {
  if (!overview) return '';
  if (!overview.data.configured) return '订阅引擎尚未配置，请先在设置中检查服务。';
  if (!overview.data.reachable) {
    return overview.data.error || '订阅引擎不可达，订阅管理暂不可用。';
  }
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
