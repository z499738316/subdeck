/*
 * TVBox 批量提案共享逻辑（Phase 4 批 6）：
 * - 固定文案常量（工具层拒绝 / 警告 / 恢复提示，测试冻结）；
 * - 目标资源与库内内容解析（单仓校验，多仓拒绝；零出站）；
 * - 域内显式保真（复用既有 sanitizeValue / hasSensitiveResidue / CREDENTIAL_PATTERN）；
 * - 版本行一致性查询（复用 b3b 版本 payload 哈希；只读）。
 */
import { CREDENTIAL_PATTERN } from '../knowledge/builder.js';
import {
  hasSensitiveResidue,
  isInvisibleCodePoint,
  sanitizeValue,
  stripControlChars,
} from '../../../shared/version-redaction.js';
import { stableStringify } from '../proposals/audit.js';
import {
  VERSION_PAYLOAD_VERSION,
  buildVersionPayload,
  versionPayloadHash,
} from '../../b3b/resources/versions-service.js';
import type { ResourceRow } from '../../b3b/resources/repository.js';
import type { PlatformDatabase } from '../../../types/db.js';
import { isTvboxMultiRepo, parseTvboxJson } from '../../tvbox/core/index.js';

export const TVBOX_LIMITS = Object.freeze({
  maxSites: 100,
  maxLives: 50,
  maxRemove: 100,
  maxExt: 4000,
  maxName: 80,
  maxAlias: 40,
  maxSummary: 200,
  previewCodePoints: 120,
});

export const TVBOX_MESSAGES = Object.freeze({
  notTvboxMerge: '资源不是 TVBox 源，无法合并站点',
  notTvboxRemove: '资源不是 TVBox 源，无法删除站点',
  multiRepoMerge: '目标是多仓索引，不能直接合并站点；请选择单仓 TVBox 源',
  multiRepoRemove: '这是多仓索引，不能按站点删除；请对具体的子源 TVBox 配置操作',
  parseMerge: '资源内容不是合法的 TVBox 配置，无法合并站点',
  parseRemove: '资源内容不是合法的 TVBox 配置，无法删除站点',
  fidelityMerge: '入参含疑似凭据或敏感参数，无法合并站点',
  fidelityRemove: '入参含疑似凭据或敏感参数，无法删除站点',
  extInvalid: '扩展参数包含不支持的字符或超过 4000 字',
  allDuplicate: '所有站点和直播源都已存在，没有可新增的内容',
  mergeSitesLimit: '一次最多合并 100 个站点，请分批处理',
  mergeLivesLimit: '一次最多合并 50 个直播源，请分批处理',
  mergeEmpty: '请提供要合并的站点或直播源',
  removeEmpty: '请提供站点标识、接口地址或名称',
  removeNoMatch: '没有匹配到任何站点；请先用 get_resource 查看站点标识或接口地址',
  removeLimit: '一次最多删除 100 个站点，请分批处理',
  removeAll: '不能删除全部站点；如果用户想放弃整个源，请改为删除资源',
  nameOnlyWarning: '本次只按站点名称匹配；若存在重名站点，会同时删除，请核对清单',
  sourceAutoUpdateWarning:
    '该资源开启了第三方来源自动更新，保存后可能在下次同步时被覆盖；建议先关闭自动更新，或复制为自定义源后再修改',
  versionNotRecordedWarning: '本次保存未生成资源版本，无法经版本历史回滚',
  noVersionMerge: '当前内容没有版本记录，修改后无法回到当前内容',
  noVersionRemove: '当前内容没有版本记录，删除后无法经版本历史恢复',
  removedApiResidue: '站点地址脱敏后仍有敏感残留，无法生成删除提案',
  summaryLength: '摘要长度需为 1 到 200 字',
  summaryInvalid: '摘要包含不支持的字符',
});

/** TVBox 两个域审计动作（冻结导出常量；前端日志标签派生锁与测试共用，R-93 / M-01）。 */
export const TVBOX_AUDIT_ACTIONS = Object.freeze({
  merge: 'resource.tvbox_merge',
  remove: 'resource.tvbox_sites_remove',
});

export type TvboxTargetResult =
  | {
      ok: true;
      row: ResourceRow;
      parsed: Record<string, unknown>;
      sites: Record<string, unknown>[];
      lives: Record<string, unknown>[];
    }
  | { ok: false; errors: string[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 域内显式保真：凭据样式 / userinfo / 敏感 query / JSON 敏感键 / 残留任一命中即整单拒绝。 */
export function hasFidelityViolation(value: unknown): boolean {
  const serialized = stableStringify(value);
  if (CREDENTIAL_PATTERN.test(serialized)) return true;
  const clean = sanitizeValue(value);
  if (stableStringify(clean) !== serialized) return true;
  return hasSensitiveResidue(serialized);
}

export function cleanTargetName(name: unknown): string {
  return stripControlChars(String(name ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** 解析目标单仓 TVBox 资源与库内当前内容（不修改任何数据、不做 I/O）。 */
export function loadTvboxBase(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  mode: 'merge' | 'remove',
): TvboxTargetResult {
  const findRow = db.prepare(
    `SELECT id, slug, name, kind, description, enabled, interval, rule_type, content, revision,
            source_url, source_auto_update, source_interval
       FROM resources WHERE id = ?`,
  );
  const numericId = Number(args.id);
  const row =
    Number.isInteger(numericId) && numericId > 0
      ? (findRow.get(numericId) as ResourceRow | undefined)
      : undefined;
  const notTvbox = mode === 'merge' ? TVBOX_MESSAGES.notTvboxMerge : TVBOX_MESSAGES.notTvboxRemove;
  if (!row || row.kind !== 'tvbox_json') return { ok: false, errors: [notTvbox] };
  const parseMsg = mode === 'merge' ? TVBOX_MESSAGES.parseMerge : TVBOX_MESSAGES.parseRemove;
  let parsed: unknown;
  try {
    parsed = parseTvboxJson(row.content ?? '', 'TVBox 配置');
  } catch {
    return { ok: false, errors: [parseMsg] };
  }
  if (!isPlainObject(parsed)) return { ok: false, errors: [parseMsg] };
  if (isTvboxMultiRepo(parsed)) {
    return {
      ok: false,
      errors: [mode === 'merge' ? TVBOX_MESSAGES.multiRepoMerge : TVBOX_MESSAGES.multiRepoRemove],
    };
  }
  if (parsed.urls !== undefined && !Array.isArray(parsed.urls)) {
    return { ok: false, errors: [parseMsg] };
  }
  if (parsed.sites !== undefined && !Array.isArray(parsed.sites)) {
    return { ok: false, errors: [parseMsg] };
  }
  if (parsed.lives !== undefined && !Array.isArray(parsed.lives)) {
    return { ok: false, errors: [parseMsg] };
  }
  const sites = Array.isArray(parsed.sites) ? (parsed.sites as Record<string, unknown>[]) : [];
  const lives = Array.isArray(parsed.lives) ? (parsed.lives as Record<string, unknown>[]) : [];
  return { ok: true, row, parsed, sites, lives };
}

/** 目标指纹：合并 / 删除前库内内容与 revision（内容或版本任一变化即冲突）。 */
export function tvboxFingerprint(
  row: Pick<ResourceRow, 'content' | 'revision'>,
  contentFingerprint: (value: unknown) => string,
): string {
  return contentFingerprint({ content: String(row.content ?? ''), revision: row.revision ?? null });
}

/** 供 normalizeInput 复用的既有资源投影（与 update_resource 同一字段口径）。 */
export function existingResourceInput(row: ResourceRow): Record<string, unknown> {
  return {
    slug: row.slug,
    name: row.name,
    kind: 'tvbox_json',
    ruleType: '',
    behavior: row.behavior ?? 'classical',
    format: row.format ?? 'text',
    interval: Number(row.interval) || 86400,
    description: row.description ?? '',
    content: row.content ?? '',
    sourceUrl: row.source_url ?? '',
    sourceAutoUpdate: Number(row.source_auto_update) === 0 ? false : true,
    sourceInterval: Number(row.source_interval) || 21600,
    enabled: Boolean(row.enabled),
  };
}

/** 库内是否存在与当前内容一致的版本行（只读查询；版本 payload 哈希与 b3b 同源）。 */
export function hasCurrentVersionRow(db: PlatformDatabase, row: ResourceRow): boolean {
  try {
    const payload = buildVersionPayload({
      id: row.id,
      kind: 'tvbox_json',
      content: row.content ?? '',
    });
    const hash = versionPayloadHash(payload);
    const found = db
      .prepare(
        'SELECT id FROM resource_versions WHERE resource_id = ? AND content_hash = ? AND payload_version = ? LIMIT 1',
      )
      .get(row.id, hash, VERSION_PAYLOAD_VERSION) as { id: unknown } | undefined;
    return Boolean(found);
  } catch {
    return false;
  }
}

export function sourceAutoUpdateWarningOf(row: ResourceRow): string | null {
  if (row.source_url && Number(row.source_auto_update) !== 0) {
    return TVBOX_MESSAGES.sourceAutoUpdateWarning;
  }
  return null;
}

export function charLength(value: string): number {
  return Array.from(value).length;
}

export function isPlainBody(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

export function hasInvisible(value: string): boolean {
  for (const ch of value) {
    if (isInvisibleCodePoint(ch.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

export function hasUnknownBodyKeys(
  body: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(body).some((key) => !allowed.includes(key));
}

export function validateSummary(summary: unknown): string | null {
  if (summary === undefined) return null;
  if (typeof summary !== 'string') return TVBOX_MESSAGES.summaryInvalid;
  if (hasInvisible(summary)) return TVBOX_MESSAGES.summaryInvalid;
  const trimmed = summary.trim();
  if (trimmed.length < 1 || charLength(trimmed) > TVBOX_LIMITS.maxSummary) {
    return TVBOX_MESSAGES.summaryLength;
  }
  return null;
}
