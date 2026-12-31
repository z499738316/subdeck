/*
 * TVBox 站点批量删除纯计算（Phase 4 批 6，R-49…R-55）：
 * - 只删站点不删直播源；aliases 精确、apis 归一化、names 去首尾空白；任一命中即删；
 * - 三类合计（各类内去重后）1–100 项；零匹配 / 删空 / 超限 / 多仓拒绝；
 * - 只按名称（aliases 与 apis 均空）→ nameOnly 警告与 summary 固定句；
 * - removedSites[].api 为库内地址经既有脱敏后的文本；脱敏后仍有残留整单拒绝；
 * - 删除后完整内容经 normalizeInput（与 update_resource 同一函数与 deps）校验。
 */
import { normalizeApiIdentity } from '../../ai-tools/tools/shared.js';
import { normalizeInput } from '../../b3b/resources/normalize.js';
import { CREDENTIAL_PATTERN } from '../knowledge/builder.js';
import {
  displayRedactionText,
  hasSensitiveResidue,
  sanitizeValue,
} from '../../../shared/version-redaction.js';
import type { PlatformDatabase } from '../../../types/db.js';
import {
  TVBOX_AUDIT_ACTIONS,
  TVBOX_LIMITS,
  TVBOX_MESSAGES,
  charLength,
  cleanTargetName,
  existingResourceInput,
  hasCurrentVersionRow,
  hasFidelityViolation,
  hasInvisible,
  hasUnknownBodyKeys,
  isPlainBody,
  loadTvboxBase,
  sourceAutoUpdateWarningOf,
  validateSummary,
} from './messages.js';
import type { TvboxBatchComputed, TvboxComputeResult } from './merge.js';

const REMOVE_KEYS = ['aliases', 'apis', 'names', 'summary'] as const;

interface RemovedSiteView {
  alias: string;
  name: string;
  siteType: number;
  api: string;
}

interface DuplicateRow {
  name: string;
  count: number;
  alias: string;
}

interface RemoveSelection {
  aliasSet: Set<string>;
  apiSet: Set<string>;
  nameSet: Set<string>;
  nameOnly: boolean;
}

function normalizeInputList(
  value: unknown,
  maxLength: number,
  mode: 'exact' | 'api' | 'name',
): { ok: true; items: string[] } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, items: [] };
  if (!Array.isArray(value)) return { ok: false, error: '匹配清单必须是数组' };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') return { ok: false, error: '匹配清单项必须是字符串' };
    if (item.trim() === '') return { ok: false, error: TVBOX_MESSAGES.removeEmpty };
    if (hasInvisible(item)) return { ok: false, error: '匹配条件包含不支持的字符' };
    if (charLength(item) > maxLength) return { ok: false, error: '匹配条件超过长度上限' };
    const normalized =
      mode === 'api' ? normalizeApiIdentity(item) : mode === 'name' ? item.trim() : item;
    if (normalized === '') return { ok: false, error: TVBOX_MESSAGES.removeEmpty };
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return { ok: true, items: out };
}

function parseRemoveSelection(
  body: Record<string, unknown>,
): { ok: true; selection: RemoveSelection } | { ok: false; errors: string[] } {
  const aliases = normalizeInputList(body.aliases, TVBOX_LIMITS.maxAlias, 'exact');
  if (!aliases.ok) return { ok: false, errors: [aliases.error] };
  const apis = normalizeInputList(body.apis, 4000, 'api');
  if (!apis.ok) return { ok: false, errors: [apis.error] };
  const names = normalizeInputList(body.names, TVBOX_LIMITS.maxName, 'name');
  if (!names.ok) return { ok: false, errors: [names.error] };
  const total = aliases.items.length + apis.items.length + names.items.length;
  if (total === 0) return { ok: false, errors: [TVBOX_MESSAGES.removeEmpty] };
  if (total > TVBOX_LIMITS.maxRemove) return { ok: false, errors: [TVBOX_MESSAGES.removeLimit] };
  const aliasSet = new Set(aliases.items);
  const apiSet = new Set(apis.items);
  return {
    ok: true,
    selection: {
      aliasSet,
      apiSet,
      nameSet: new Set(names.items),
      nameOnly: aliasSet.size === 0 && apiSet.size === 0,
    },
  };
}

function matchesSite(site: Record<string, unknown>, selection: RemoveSelection): boolean {
  const key = String((site as { key?: unknown }).key ?? '');
  const apiNorm = normalizeApiIdentity((site as { api?: unknown }).api);
  const siteName = String((site as { name?: unknown }).name ?? '').trim();
  return (
    (key !== '' && selection.aliasSet.has(key)) ||
    (apiNorm !== '' && selection.apiSet.has(apiNorm)) ||
    (siteName !== '' && selection.nameSet.has(siteName))
  );
}

function maskExistingApi(api: unknown): { ok: true; text: string } | { ok: false } {
  const raw = String(api ?? '');
  let cleaned: string;
  try {
    const sanitized = sanitizeValue(raw);
    cleaned = displayRedactionText(typeof sanitized === 'string' ? sanitized : String(sanitized));
  } catch {
    return { ok: false };
  }
  if (hasSensitiveResidue(cleaned) || CREDENTIAL_PATTERN.test(cleaned)) return { ok: false };
  return { ok: true, text: cleaned };
}

function removedSiteView(site: Record<string, unknown>): RemovedSiteView | null {
  const masked = maskExistingApi((site as { api?: unknown }).api);
  if (!masked.ok) return null;
  const type = Number((site as { type?: unknown }).type);
  return {
    alias: String((site as { key?: unknown }).key ?? ''),
    name: String((site as { name?: unknown }).name ?? ''),
    siteType: type === 0 || type === 1 || type === 3 ? type : 1,
    api: masked.text,
  };
}

function duplicateInfoOf(removedSites: RemovedSiteView[]): {
  rows: DuplicateRow[];
  names: Array<{ name: string; count: number }>;
} {
  const byName = new Map<string, RemovedSiteView[]>();
  for (const site of removedSites) {
    const list = byName.get(site.name) ?? [];
    list.push(site);
    byName.set(site.name, list);
  }
  const rows: DuplicateRow[] = [];
  const names: Array<{ name: string; count: number }> = [];
  for (const [siteName, list] of byName) {
    if (list.length <= 1) continue;
    names.push({ name: siteName, count: list.length });
    for (const site of list) rows.push({ name: siteName, count: list.length, alias: site.alias });
  }
  return { rows, names };
}

function removeSummaryOf(
  name: string,
  removedCount: number,
  beforeCount: number,
  afterCount: number,
  nameOnly: boolean,
  duplicateNames: Array<{ name: string; count: number }>,
  sourceWarning: string | null,
  noVersion: boolean,
): string {
  const parts = [
    `从「${name}」删除站点 ${removedCount} 个（原 ${beforeCount} 个，剩余 ${afterCount} 个）`,
  ];
  if (nameOnly) parts.push(TVBOX_MESSAGES.nameOnlyWarning);
  if (duplicateNames.length > 0) {
    const dupText = duplicateNames.map((item) => `${item.name}（${item.count} 个）`).join('、');
    parts.push(`存在重名站点：${dupText}，已全部列入删除清单`);
  }
  if (sourceWarning) parts.push(sourceWarning);
  if (noVersion) parts.push(TVBOX_MESSAGES.noVersionRemove);
  return parts.join('；');
}

function removeDiffOf(
  removedSites: RemovedSiteView[],
  duplicateRows: DuplicateRow[],
  beforeCount: number,
  afterCount: number,
  nameOnly: boolean,
): Record<string, unknown> {
  return {
    before: { sites: beforeCount },
    after: { sites: afterCount },
    removedSites,
    nameOnly,
    duplicateNames: duplicateRows,
  };
}

function removeToolFieldsOf(
  removedSites: RemovedSiteView[],
  duplicateRows: DuplicateRow[],
  afterCount: number,
  nameOnly: boolean,
  sourceWarning: string | null,
): Record<string, unknown> {
  const warnings: string[] = [];
  if (nameOnly) warnings.push(TVBOX_MESSAGES.nameOnlyWarning);
  if (sourceWarning) warnings.push(sourceWarning);
  return {
    removed: { sites: removedSites.length },
    remaining: { sites: afterCount },
    removedSites: removedSites.slice(0, 30).map((site) => ({
      alias: site.alias,
      name: site.name,
      siteType: site.siteType,
    })),
    nameOnly,
    duplicateNames: duplicateRows
      .slice(0, 30)
      .map((item) => ({ name: item.name, count: item.count })),
    warnings,
  };
}

function parseRemoveInput(
  body: unknown,
): { ok: true; selection: RemoveSelection } | { ok: false; errors: string[] } {
  if (!isPlainBody(body)) return { ok: false, errors: ['请求体必须是对象'] };
  if (hasUnknownBodyKeys(body, REMOVE_KEYS)) return { ok: false, errors: ['请求体包含未知字段'] };
  if (hasFidelityViolation(body)) return { ok: false, errors: [TVBOX_MESSAGES.fidelityRemove] };
  const selection = parseRemoveSelection(body);
  if (!selection.ok) return selection;
  const summaryError = validateSummary(body.summary);
  if (summaryError) return { ok: false, errors: [summaryError] };
  return selection;
}

function buildRemoveComputed(
  db: PlatformDatabase,
  base: Extract<ReturnType<typeof loadTvboxBase>, { ok: true }>,
  content: string,
  removedSites: RemovedSiteView[],
  remainingCount: number,
  nameOnly: boolean,
  duplicateInfo: ReturnType<typeof duplicateInfoOf>,
  contentFingerprint: (value: unknown) => string,
): TvboxBatchComputed {
  const row = base.row;
  const name = cleanTargetName(row.name);
  const beforeCount = base.sites.length;
  const afterCount = remainingCount;
  const sourceWarning = sourceAutoUpdateWarningOf(row);
  const noVersion = !hasCurrentVersionRow(db, row);
  return {
    ok: true,
    content,
    targetName: String(row.name ?? ''),
    revision: row.revision ?? null,
    targetFingerprint: contentFingerprint({
      content: String(row.content ?? ''),
      revision: row.revision ?? null,
    }),
    summary: removeSummaryOf(
      name,
      removedSites.length,
      beforeCount,
      afterCount,
      nameOnly,
      duplicateInfo.names,
      sourceWarning,
      noVersion,
    ),
    diff: removeDiffOf(removedSites, duplicateInfo.rows, beforeCount, afterCount, nameOnly),
    toolFields: removeToolFieldsOf(
      removedSites,
      duplicateInfo.rows,
      afterCount,
      nameOnly,
      sourceWarning,
    ),
    title: `删除「${name}」的 ${removedSites.length} 个站点`,
    auditAction: TVBOX_AUDIT_ACTIONS.remove,
    auditNoVersion: noVersion,
  };
}

function partitionSites(
  sites: Record<string, unknown>[],
  selection: RemoveSelection,
): { removedRaw: Record<string, unknown>[]; remaining: Record<string, unknown>[] } {
  const removedRaw: Record<string, unknown>[] = [];
  const remaining: Record<string, unknown>[] = [];
  for (const site of sites) {
    if (matchesSite(site, selection)) removedRaw.push(site);
    else remaining.push(site);
  }
  return { removedRaw, remaining };
}

function mapRemovedSites(
  removedRaw: Record<string, unknown>[],
): { ok: true; sites: RemovedSiteView[] } | { ok: false; errors: string[] } {
  const removedSites: RemovedSiteView[] = [];
  for (const site of removedRaw) {
    const view = removedSiteView(site);
    if (!view) return { ok: false, errors: [TVBOX_MESSAGES.removedApiResidue] };
    removedSites.push(view);
  }
  return { ok: true, sites: removedSites };
}

export function computeTvboxRemove(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  normalizeDeps: unknown,
  contentFingerprint: (value: unknown) => string,
): TvboxComputeResult {
  const base = loadTvboxBase(db, args, 'remove');
  if (!base.ok) return base;
  const input = parseRemoveInput(args.body);
  if (!input.ok) return input;
  const split = partitionSites(base.sites, input.selection);
  if (split.removedRaw.length === 0) return { ok: false, errors: [TVBOX_MESSAGES.removeNoMatch] };
  if (split.remaining.length === 0) return { ok: false, errors: [TVBOX_MESSAGES.removeAll] };
  const mapped = mapRemovedSites(split.removedRaw);
  if (!mapped.ok) return mapped;
  const duplicateInfo = duplicateInfoOf(mapped.sites);
  const nextContent = `${JSON.stringify({ ...base.parsed, sites: split.remaining }, null, 2)}\n`;
  const normalized = normalizeInput(
    { content: nextContent },
    existingResourceInput(base.row),
    normalizeDeps as never,
  );
  if (normalized.errors.length) {
    return { ok: false, errors: normalized.errors.map((item) => String(item).slice(0, 200)) };
  }
  return buildRemoveComputed(
    db,
    base,
    String(normalized.value.content ?? nextContent),
    mapped.sites,
    split.remaining.length,
    input.selection.nameOnly,
    duplicateInfo,
    contentFingerprint,
  );
}

export function tvboxRemoveAuditCounts(computed: TvboxBatchComputed): Record<string, unknown> {
  const removed = computed.toolFields.removed as { sites: number };
  const remaining = computed.toolFields.remaining as { sites: number };
  return {
    removedSites: removed.sites,
    remainingSites: remaining.sites,
    nameOnly: computed.toolFields.nameOnly === true,
  };
}
