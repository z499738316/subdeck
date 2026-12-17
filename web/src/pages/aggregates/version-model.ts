import type { AggregateVersionListResponse } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';

export type VersionScope = 'aggregate' | 'mcp';

export interface VersionTarget {
  id: number;
  name: string;
  revision?: number | null;
  kind?: string;
}

export interface VersionMeta {
  id: number;
  versionNo: number;
  createdAt: string;
  actor: string;
  source: string;
  sourceLabel: string;
  contentBytes: number;
  summary: unknown;
  restoredFromVersionNo: number | null;
  isCurrent: boolean;
}

export interface VersionSelection {
  id: number;
  versionNo: number;
}

export interface VersionListData {
  items: VersionMeta[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
  currentVersionId: number | null;
  currentVersionNo: number | null;
  retentionCount: number | null;
  retentionDays: number | null;
}

export const FIELD_LABELS: Record<string, string> = {
  config: '配置',
  ruleIds: '规则成员',
  options: '选项',
  rulePolicies: '规则策略',
  description: '描述',
  members: '成员',
  tools: '工具开关',
  subscriptions: '订阅',
  rules: '规则集',
  groups: '策略组',
  settings: '设置',
  targets: '目标池',
};

export const VERSION_EDITOR_HEIGHT_CLASS = 'h-[min(56dvh,520px)] max-md:h-[min(46dvh,360px)]';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function optionalPositiveInt(value: unknown): number | null {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed > 0 ? Math.trunc(parsed) : null;
}

export function fallbackSourceLabel(source: string): string {
  const labels: Record<string, string> = { manual: '保存', restore: '恢复', create: '创建' };
  return labels[source] || '保存';
}

export function sourceLabelOf(source: string, sourceLabel: string): string {
  const label = sourceLabel.trim();
  return label || fallbackSourceLabel(source.trim());
}

export function toVersion(input: unknown): VersionMeta {
  const value = asRecord(input);
  const source = typeof value.source === 'string' ? value.source : '';
  const sourceLabel = typeof value.sourceLabel === 'string' ? value.sourceLabel : '';
  return {
    id: finiteNumber(value.id) || 0,
    versionNo: finiteNumber(value.versionNo) || 0,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    actor: typeof value.actor === 'string' ? value.actor : '',
    source,
    sourceLabel: sourceLabelOf(source, sourceLabel),
    contentBytes: finiteNumber(value.contentBytes) || 0,
    summary: value.summary ?? null,
    restoredFromVersionNo: optionalPositiveInt(value.restoredFromVersionNo),
    isCurrent: value.isCurrent === true,
  };
}

export function toVersionList(
  input: AggregateVersionListResponse | undefined,
): VersionListData | null {
  if (!input) return null;
  const page = asRecord(input.pagination);
  const meta = asRecord(input.meta);
  const retention = asRecord(meta.retention);
  const retentionCount = finiteNumber(retention.count);
  const retentionDays = finiteNumber(retention.days);
  const rawItems = Array.isArray(input.data) ? input.data : [];
  return {
    items: rawItems.map((item) => toVersion(item)),
    page: finiteNumber(page.page) || 1,
    pageSize: finiteNumber(page.pageSize) || 20,
    total: Math.max(0, finiteNumber(page.total) || rawItems.length),
    totalPages: Math.max(0, finiteNumber(page.totalPages) || 0),
    hasMore: page.hasMore === true,
    currentVersionId: optionalPositiveInt(meta.currentVersionId),
    currentVersionNo: optionalPositiveInt(meta.currentVersionNo),
    retentionCount: retentionCount === null ? null : Math.max(0, Math.trunc(retentionCount)),
    retentionDays: retentionDays === null ? null : Math.max(0, Math.trunc(retentionDays)),
  };
}

function mapFieldName(key: string): string {
  const trimmed = key.trim();
  return FIELD_LABELS[trimmed] || trimmed;
}

function changedFieldLabel(item: unknown): string {
  if (typeof item === 'string') {
    const key = item.trim();
    return key ? mapFieldName(key) : '';
  }
  const record = asRecord(item);
  const label = typeof record.label === 'string' ? record.label.trim() : '';
  if (label) return label;
  const field =
    typeof record.field === 'string'
      ? record.field
      : typeof record.key === 'string'
        ? record.key
        : typeof record.name === 'string'
          ? record.name
          : '';
  return field.trim() ? mapFieldName(field) : '';
}

export function changedFields(summary: unknown): string[] {
  if (Array.isArray(summary)) {
    return uniqueLabels(summary.map(changedFieldLabel).filter(Boolean));
  }
  const record = asRecord(summary);
  const changed = Array.isArray(record.changed) ? record.changed : [];
  return uniqueLabels(changed.map(changedFieldLabel).filter(Boolean));
}

function uniqueLabels(labels: string[]): string[] {
  return [...new Set(labels)];
}

function truncatedFieldList(labels: string[], prefix: string): string {
  if (!labels.length) return '';
  const visible = labels.slice(0, 4).join('、');
  const suffix = labels.length > 4 ? ` 等 ${labels.length} 项` : '';
  return `${prefix}${visible}${suffix}`;
}

export function versionSummaryText(summary: unknown): string {
  const labels = changedFields(summary);
  return labels.length ? truncatedFieldList(labels, '变更：') : '配置快照';
}

export function diffSummaryText(summary: unknown): string {
  return truncatedFieldList(changedFields(summary), '字段变更：');
}

export function actorLabel(actor: string): string {
  return actor.trim() || '未知操作者';
}

export function contentLanguage(
  format: string | null | undefined,
  scope: VersionScope,
  kind?: string,
): 'yaml' | 'json' {
  if (format === 'yaml' || format === 'json') return format;
  const scoped = String(scope);
  if (kind === 'profile' || scoped === 'profile') return 'yaml';
  return 'json';
}

export function sortSelections(list: VersionSelection[]): VersionSelection[] {
  return [...list].sort((left, right) => left.versionNo - right.versionNo || left.id - right.id);
}

export function selectionOf(version: VersionMeta): VersionSelection {
  return { id: version.id, versionNo: version.versionNo };
}

export function currentSelectionOf(list: VersionListData | null): VersionSelection | null {
  if (!list || list.currentVersionId === null || list.currentVersionNo === null) return null;
  return { id: list.currentVersionId, versionNo: list.currentVersionNo };
}

export function isSelected(list: VersionSelection[], version: VersionMeta): boolean {
  return list.some((item) => item.id === version.id);
}

export function truncationNotice(truncated: boolean, note: string): string | null {
  const text = note.trim();
  const noteIndicatesTruncation = /截断|仅显示|truncat|1 MB|上限|未保存|无法恢复|省略/i.test(text);
  if (noteIndicatesTruncation) return text;
  if (truncated) return '版本内容过大，仅显示部分内容';
  return null;
}

export function errorStatus(error: unknown): number | null {
  if (error instanceof ApiError) return error.status;
  const status = asRecord(error).status;
  return typeof status === 'number' ? status : null;
}

export function isNotFoundError(error: unknown): boolean {
  return errorStatus(error) === 404;
}

export function isPreconditionError(error: unknown): boolean {
  return errorStatus(error) === 412;
}

export function isNoChangeError(error: unknown): boolean {
  if (errorStatus(error) !== 409) return false;
  const code =
    error instanceof ApiError
      ? error.code
      : typeof asRecord(error).code === 'string'
        ? String(asRecord(error).code)
        : '';
  const message = error instanceof Error ? error.message : '';
  return code === 'no_change' || message.includes('无需恢复') || message.includes('内容一致');
}
