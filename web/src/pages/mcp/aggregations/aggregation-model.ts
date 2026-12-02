import type {
  JsonObject,
  McpAggregation,
  McpAggregationCheckResponse,
  McpAggregationMember,
  McpCheckResponse,
} from '@/lib/api-types';
import type { LampStatus } from '@/components/common/status-lamp';
import { normalizeCheckOutcome, type CheckOutcome } from '@/components/mcp/check-model';
import { formatRelative } from '@/lib/format';
import {
  expiryFormError,
  expiryFormFromSaved,
  expiryPayload,
  type ExpiryFormValue,
} from '@/pages/aggregates/aggregate-expiry-model';

export const AGG_NAME_MAX = 60;
export const AGG_SLUG_MAX = 56;
export const AGG_DESCRIPTION_MAX = 500;

/**
 * 共享类型把聚合成员声明得很窄（只有 serverId/name/slug/enabled/prefix），
 * 后端实际返回完整成员行；这里做页面内收敛，不改共享类型。
 */
export interface AggregationMember {
  id: number;
  aggregationId: number;
  name: string;
  slug: string;
  transport: string;
  host?: string;
  enabled: boolean;
  allowPrivate?: boolean;
  envKeys?: string[];
  headerKeys?: string[];
  envCount?: number;
  headerCount?: number;
  timeout?: number;
  lastCheckStatus?: string;
  lastCheckAt?: string;
  lastError?: string;
  lastErrorCode?: string;
  health?: {
    status?: string;
    lastCheckAt?: string;
    lastError?: string;
    lastErrorCode?: string;
    toolCount?: number;
  };
  toolCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export function asMember(member: McpAggregationMember): AggregationMember {
  return member as unknown as AggregationMember;
}

export function membersOf(aggregation: McpAggregation): AggregationMember[] {
  return (aggregation.members ?? []).map(asMember);
}

function previousStatus(member: AggregationMember | undefined): string {
  return String(member?.health?.status || member?.lastCheckStatus || '');
}

/** 单个成员检查响应 → UI 反馈；key 与 02-ui 契约一致。 */
export function normalizeMemberCheckOutcome(
  payload: McpCheckResponse | undefined,
  member: AggregationMember,
): CheckOutcome {
  return normalizeCheckOutcome(payload, {
    key: `aggregation:${member.aggregationId}:${member.id}`,
    name: member.name,
    previousStatus: previousStatus(member),
  });
}

/** 批量检查响应 → 每个成员一条反馈；previous 用于判断“恢复”。 */
export function normalizeAggregationCheckOutcomes(
  payload: McpAggregationCheckResponse | undefined,
  previous: AggregationMember[] = [],
): CheckOutcome[] {
  const previousById = new Map(previous.map((member) => [member.id, member]));
  return (payload?.results ?? []).map((item, index) => {
    const member = item.member ? asMember(item.member) : undefined;
    const id = Number(member?.id ?? item.member?.serverId ?? index);
    return normalizeCheckOutcome(item, {
      key: `aggregation:${member?.aggregationId ?? 'x'}:${id}`,
      name: member?.name || `成员 ${index + 1}`,
      previousStatus: previousStatus(previousById.get(id)),
    });
  });
}

export function filterAggregations(
  aggregations: McpAggregation[],
  query: string,
): McpAggregation[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return aggregations;
  return aggregations.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      item.slug.toLowerCase().includes(needle) ||
      (item.description ?? '').toLowerCase().includes(needle),
  );
}

/** 公开地址永远只有 baseUrl + /mcp/g/<slug>，不含 Token 或查询参数。 */
export function publicEndpoint(aggregation: McpAggregation): string {
  return aggregation.url || aggregation.path || '';
}

export interface AggregationLink {
  /** 展示值：优先绝对地址；对外地址未配置时回退后端给的相对路径。 */
  display: string;
  /** 只有绝对地址且后端声明公开地址可用时才允许复制。 */
  copyable: boolean;
  /** 不可复制时的原因（用于 title / sr-only 提示）。 */
  reason: string;
}

/**
 * 复制入口判据（AC-M9）：`publicUrlAvailable === false` 或没有绝对 `url` 时禁用，
 * 不得把 `/mcp/g/<slug>` 这类相对路径当公开地址复制。
 */
export function aggregationLink(aggregation: McpAggregation): AggregationLink {
  const url = String(aggregation.url || '').trim();
  const display = url || String(aggregation.path || '').trim();
  const absolute = /^https?:\/\//i.test(url);
  const copyable = Boolean(url) && absolute && aggregation.publicUrlAvailable !== false;
  return { display, copyable, reason: copyable ? '' : '对外地址未配置' };
}

export function healthLamp(status: string | null | undefined): LampStatus {
  if (status === 'on' || status === 'ok') return 'ok';
  if (status === 'warn') return 'warn';
  if (status === 'bad' || status === 'error') return 'error';
  return 'idle';
}

export interface StatusView {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'idle';
}

export function aggregationStatus(aggregation: McpAggregation): StatusView {
  if (!aggregation.enabled) return { label: '停用', tone: 'idle' };
  const status = aggregation.health?.status;
  if (status === 'on') return { label: '可用', tone: 'ok' };
  if (status === 'warn') return { label: '部分异常', tone: 'warn' };
  if (status === 'bad') return { label: '异常', tone: 'error' };
  return { label: '待检查', tone: 'idle' };
}

export function memberStatus(member: AggregationMember): StatusView {
  if (!member.enabled) return { label: '停用', tone: 'idle' };
  const status = member.health?.status || member.lastCheckStatus;
  if (status === 'on') return { label: '可用', tone: 'ok' };
  if (status === 'warn') return { label: '有警告', tone: 'warn' };
  if (status === 'bad') return { label: '异常', tone: 'error' };
  return { label: '待检查', tone: 'idle' };
}

export function checkTimeLabel(value: string | null | undefined): string {
  return value ? formatRelative(value) : '未检查';
}

export function errorText(value: string | null | undefined, limit = 200): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * 卡片/详情错误只取健康检查结果；页面级公开地址 warning（对象形态）不进入卡片，
 * 由列表顶部的 `mcp-warning` 一行提示展示（02-ui §5）。
 */
export function aggregationError(aggregation: McpAggregation): string {
  return errorText(aggregation.health?.lastError);
}

export function memberError(member: AggregationMember): string {
  return String(member.health?.lastError || member.lastError || '').trim();
}

export function memberPrefix(member: AggregationMember): string {
  return `${member.slug}__`;
}

const SLUG_SHAPE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const RESERVED_SLUGS = new Set([
  'subdeck',
  'api',
  'deck',
  'mcp',
  'sub',
  'rules',
  'tvbox',
  'booksource',
  'profile',
  'cc',
  'raw',
  'opml',
  'assets',
  'favicon.ico',
]);

export function slugifyAggregationName(name: string): string {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, AGG_SLUG_MAX)
    .replace(/-+$/g, '');
}

export function validateAggregationSlug(value: string): string | null {
  const slug = value.trim();
  if (!slug) return null;
  if (slug.length > AGG_SLUG_MAX) return `slug 不能超过 ${AGG_SLUG_MAX} 个字符`;
  if (!SLUG_SHAPE.test(slug)) {
    return 'slug 需为小写字母/数字，可含连字符，首尾不能为连字符';
  }
  if (RESERVED_SLUGS.has(slug)) return '该 slug 是系统保留字，请换一个';
  return null;
}

export interface AggregationFormState {
  name: string;
  slug: string;
  description: string;
  enabled: boolean;
  /** 有效期：默认永久；已保存值回填为自定义日期（01 AC-07）。 */
  expiry: ExpiryFormValue;
}

export function initAggregationForm(aggregation: McpAggregation | null): AggregationFormState {
  return {
    name: aggregation?.name ?? '',
    slug: aggregation?.slug ?? '',
    description: aggregation?.description ?? '',
    enabled: aggregation ? Boolean(aggregation.enabled) : true,
    expiry: expiryFormFromSaved(aggregation?.expiresAt),
  };
}

export function aggregationFormSignature(form: AggregationFormState): string {
  return JSON.stringify(form);
}

export interface AggregationPayloadResult {
  payload: JsonObject;
  errors: Record<string, string>;
  slugChanged: boolean;
}

export function buildAggregationPayload(
  form: AggregationFormState,
  initial: McpAggregation | null,
): AggregationPayloadResult {
  const errors: Record<string, string> = {};
  const payload: JsonObject = {};
  const name = form.name.trim();
  if (!name) errors.name = '名称不能为空';
  else if (name.length > AGG_NAME_MAX) errors.name = `名称不能超过 ${AGG_NAME_MAX} 个字符`;
  payload.name = name;
  payload.enabled = form.enabled;
  // 永久 null；快捷按保存时刻 + N 天；自定义按所选日期当天结束（浏览器本地时区）。
  const expiryError = expiryFormError(form.expiry);
  if (expiryError) errors.expiry = expiryError;
  payload.expiresAt = expiryPayload(form.expiry);
  const description = form.description.trim();
  if (description.length > AGG_DESCRIPTION_MAX) {
    errors.description = `说明不能超过 ${AGG_DESCRIPTION_MAX} 个字符`;
  }
  payload.description = description;
  const slug = form.slug.trim();
  const slugError = validateAggregationSlug(slug);
  if (slugError) errors.slug = slugError;
  else if (slug) payload.slug = slug;
  return {
    payload,
    errors,
    slugChanged: Boolean(initial && slug && slug !== initial.slug),
  };
}

export interface CheckResult {
  status?: string;
  httpStatus?: number;
  toolCount?: number;
  error?: string;
  errorCode?: string;
  durationMs?: number;
  checkedAt?: string;
}

export interface CheckToast {
  kind: 'success' | 'warn' | 'error';
  title: string;
  description: string;
}

export function checkResultToast(result: CheckResult | undefined): CheckToast {
  const status = result?.status ?? '';
  const tools = `${result?.toolCount ?? 0} 个工具`;
  if (status === 'on') {
    return {
      kind: 'success',
      title: '检查通过',
      description: `${tools} · HTTP ${result?.httpStatus ?? 200}`,
    };
  }
  if (status === 'warn') {
    return {
      kind: 'warn',
      title: '检查完成，有警告',
      description: result?.error || '工具列表不完整或存在名称冲突',
    };
  }
  return {
    kind: 'error',
    title: '检查失败',
    description: result?.error || '上游不可达或返回异常',
  };
}

export function aggregationCheckToast(payload: {
  results?: { result?: CheckResult }[];
}): CheckToast {
  const results = (payload.results ?? [])
    .map((item) => item?.result)
    .filter((item): item is CheckResult => Boolean(item));
  if (!results.length) {
    return { kind: 'warn', title: '没有可检查的成员', description: '先添加并启用 MCP 成员' };
  }
  const failed = results.filter((item) => item.status !== 'on' && item.status !== 'warn').length;
  const warned = results.filter((item) => item.status === 'warn').length;
  const passed = results.length - failed - warned;
  if (failed) {
    return {
      kind: 'error',
      title: '聚合检查完成，有成员失败',
      description: `通过 ${passed} · 警告 ${warned} · 失败 ${failed}`,
    };
  }
  if (warned) {
    return {
      kind: 'warn',
      title: '聚合检查完成，有警告',
      description: `通过 ${passed} · 警告 ${warned}`,
    };
  }
  return {
    kind: 'success',
    title: '聚合检查通过',
    description: `${passed} 个成员全部可用`,
  };
}
