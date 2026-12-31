/*
 * TVBox 站点合并纯计算（Phase 4 批 6，R-40…R-48）：
 * - 基于库内当前内容；去重回退链复用旧纯函数（见 merge-plan.ts / merge-validate.ts）；
 * - 输入字段 alias → 配置 key、link → 配置 url；顶层 sites / lives / summary；
 * - 逐字段控制 / 不可见字符、协议、上限与保真检查全部在域内完成；
 * - 合并后完整内容经 normalizeInput（与 update_resource 同一函数与 deps）校验；
 * - 不调用 write.update、不写版本、不出站、不抓取、不做 DNS。
 */
import { normalizeInput } from '../../b3b/resources/normalize.js';
import { displayRedactionText, sanitizeString } from '../../../shared/version-redaction.js';
import type { ResourceRow } from '../../b3b/resources/repository.js';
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
  hasUnknownBodyKeys,
  isPlainBody,
  loadTvboxBase,
  sourceAutoUpdateWarningOf,
  validateSummary,
} from './messages.js';
import { planMerge, type MergePlan } from './merge-plan.js';

export interface TvboxBatchComputed {
  ok: true;
  content: string;
  targetName: string;
  revision: number | null;
  targetFingerprint: string;
  summary: string;
  diff: Record<string, unknown>;
  toolFields: Record<string, unknown>;
  title: string;
  auditAction: string;
  auditNoVersion: boolean;
}
export type TvboxComputeResult = TvboxBatchComputed | { ok: false; errors: string[] };

const MERGE_BODY_KEYS = ['sites', 'lives', 'summary'] as const;

function extPreviewOf(ext: string): string {
  if (ext === '') return '';
  return Array.from(displayRedactionText(sanitizeString(ext)))
    .slice(0, TVBOX_LIMITS.previewCodePoints)
    .join('');
}

function parseMergeInput(args: Record<string, unknown>):
  | {
      ok: true;
      rawSites: unknown[];
      rawLives: unknown[];
    }
  | { ok: false; errors: string[] } {
  const body = args.body;
  if (!isPlainBody(body)) return { ok: false, errors: ['请求体必须是对象'] };
  if (hasUnknownBodyKeys(body, MERGE_BODY_KEYS)) {
    return { ok: false, errors: ['请求体包含未知字段'] };
  }
  if (hasFidelityViolation(body)) {
    return { ok: false, errors: [TVBOX_MESSAGES.fidelityMerge] };
  }
  const rawSites = body.sites === undefined ? [] : body.sites;
  const rawLives = body.lives === undefined ? [] : body.lives;
  if (!Array.isArray(rawSites) || !Array.isArray(rawLives)) {
    return { ok: false, errors: ['sites 与 lives 必须是数组'] };
  }
  if (rawSites.length === 0 && rawLives.length === 0) {
    return { ok: false, errors: [TVBOX_MESSAGES.mergeEmpty] };
  }
  if (rawSites.length > TVBOX_LIMITS.maxSites) {
    return { ok: false, errors: [TVBOX_MESSAGES.mergeSitesLimit] };
  }
  if (rawLives.length > TVBOX_LIMITS.maxLives) {
    return { ok: false, errors: [TVBOX_MESSAGES.mergeLivesLimit] };
  }
  const summaryError = validateSummary(body.summary);
  if (summaryError) return { ok: false, errors: [summaryError] };
  return { ok: true, rawSites, rawLives };
}

function mergeSummaryOf(
  name: string,
  plan: MergePlan,
  before: { sites: number; lives: number },
  after: { sites: number; lives: number },
  sourceWarning: string | null,
  noVersion: boolean,
): string {
  const base = `合并到「${name}」：新增站点 ${plan.addedSites.length} 个、直播源 ${plan.addedLives.length} 个；跳过重复站点 ${plan.skippedSites} 个、直播源 ${plan.skippedLives} 个；合并后站点 ${after.sites} 个、直播源 ${after.lives} 个`;
  const parts = [base];
  if (sourceWarning) parts.push(sourceWarning);
  if (noVersion) parts.push(TVBOX_MESSAGES.noVersionMerge);
  return parts.join('；');
}

function mergeDiffOf(
  plan: MergePlan,
  before: { sites: number; lives: number },
  after: { sites: number; lives: number },
): Record<string, unknown> {
  return {
    before,
    after,
    addedSites: plan.addedSites.map((site) => ({
      alias: site.key,
      name: site.name,
      siteType: site.type,
      api: site.api,
      extChars: charLength(site.ext),
      extPreview: extPreviewOf(site.ext),
    })),
    addedLives: plan.addedLives.map((live) => ({ name: live.name, link: live.url })),
    skippedSites: plan.skippedSites,
    skippedLives: plan.skippedLives,
    skippedItems: plan.skippedItems.slice(0, 30),
  };
}

function mergeToolFieldsOf(plan: MergePlan, sourceWarning: string | null): Record<string, unknown> {
  return {
    added: { sites: plan.addedSites.length, lives: plan.addedLives.length },
    skipped: { sites: plan.skippedSites, lives: plan.skippedLives },
    addedSites: plan.addedSites.slice(0, 30).map((site) => ({
      alias: site.key,
      name: site.name,
      siteType: site.type,
    })),
    addedLives: plan.addedLives.slice(0, 30).map((live) => ({ name: live.name })),
    skippedItems: plan.skippedItems.slice(0, 30),
    warnings: sourceWarning ? [sourceWarning] : [],
  };
}

function buildMergeResult(
  db: PlatformDatabase,
  row: ResourceRow,
  content: string,
  plan: MergePlan,
  base: { sites: number; lives: number },
  contentFingerprint: (value: unknown) => string,
): TvboxBatchComputed {
  const name = cleanTargetName(row.name);
  const after = {
    sites: base.sites + plan.addedSites.length,
    lives: base.lives + plan.addedLives.length,
  };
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
    summary: mergeSummaryOf(name, plan, base, after, sourceWarning, noVersion),
    diff: mergeDiffOf(plan, base, after),
    toolFields: mergeToolFieldsOf(plan, sourceWarning),
    title: `合并站点到「${name}」`,
    auditAction: TVBOX_AUDIT_ACTIONS.merge,
    auditNoVersion: noVersion,
  };
}

export function computeTvboxMerge(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  normalizeDeps: unknown,
  contentFingerprint: (value: unknown) => string,
): TvboxComputeResult {
  const base = loadTvboxBase(db, args, 'merge');
  if (!base.ok) return base;
  const input = parseMergeInput(args);
  if (!input.ok) return input;
  const planned = planMerge(base.parsed, base.sites, base.lives, input.rawSites, input.rawLives);
  if (!planned.ok) return planned;
  const nextContent = `${JSON.stringify(planned.plan.nextConfig, null, 2)}\n`;
  const normalized = normalizeInput(
    { content: nextContent },
    existingResourceInput(base.row),
    normalizeDeps as never,
  );
  if (normalized.errors.length) {
    return { ok: false, errors: normalized.errors.map((item) => String(item).slice(0, 200)) };
  }
  const content = String(normalized.value.content ?? nextContent);
  return buildMergeResult(
    db,
    base.row,
    content,
    planned.plan,
    { sites: base.sites.length, lives: base.lives.length },
    contentFingerprint,
  );
}

export function tvboxMergeAuditCounts(computed: TvboxBatchComputed): Record<string, unknown> {
  const added = computed.toolFields.added as { sites: number; lives: number };
  const skipped = computed.toolFields.skipped as { sites: number; lives: number };
  return {
    addedSites: added.sites,
    addedLives: added.lives,
    skippedSites: skipped.sites,
    skippedLives: skipped.lives,
  };
}

export type { ResourceRow };
