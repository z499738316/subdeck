/*
 * 诊断判定规则（一·续）：规则错误（Phase 3 批次 2，R21 / AC-10）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { safeLabel } from '../outputs/safe-text.js';
import { rulesAuditForTool } from '../../b3b/resources/rules-audit.js';
import { validateResourcesForTool } from '../../b3b/resources/validation.js';
import { excluded, makeFinding, type Detection, type TimelineItem } from './diagnose-types.js';
import { isEdgeTime, isoOf, isoToMs, type ForensicsWindow, type ResolvedObject } from './shared.js';

interface ResourceVersionRow {
  id: unknown;
  resource_id: unknown;
  version_no: unknown;
  created_at: unknown;
}

function validationErrorsOf(db: PlatformDatabase, resourceId: number): number {
  try {
    const result = validateResourcesForTool(
      { db } as Parameters<typeof validateResourcesForTool>[0],
      { page: 1, pageSize: 200 },
    ) as { items?: Array<{ id?: unknown; errors?: unknown }> };
    const item = (result.items ?? []).find((row) => Number(row.id) === resourceId);
    return item ? Number(item.errors) || 0 : 0;
  } catch {
    return 0;
  }
}

function rulesMalformedOf(db: PlatformDatabase, resourceId: number): number {
  try {
    const result = rulesAuditForTool(db, resourceId) as {
      found?: boolean;
      stats?: { malformedCount?: unknown } | null;
    };
    return result.found && result.stats ? Number(result.stats.malformedCount) || 0 : 0;
  } catch {
    return 0;
  }
}

interface PickedRuleError {
  resourceId: number;
  name: string;
  versions: ResourceVersionRow[];
  errors: number;
  malformed: number;
}

function candidateResourceIds(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): number[] {
  if (object && object.id) return [object.id];
  const rows = db
    .prepare(
      `SELECT DISTINCT resource_id FROM resource_versions
        WHERE created_at >= ? AND created_at < ? ORDER BY resource_id ASC LIMIT 50`,
    )
    .all(isoOf(window.fromMs), isoOf(window.toMs)) as Array<{ resource_id: unknown }>;
  return rows.map((row) => Number(row.resource_id)).filter((id) => Number.isInteger(id) && id > 0);
}

function versionsInWindow(
  db: PlatformDatabase,
  window: ForensicsWindow,
  resourceId: number,
): ResourceVersionRow[] {
  return db
    .prepare(
      `SELECT id, resource_id, version_no, created_at FROM resource_versions
        WHERE resource_id = ? AND created_at >= ? AND created_at < ?
        ORDER BY created_at DESC, version_no DESC LIMIT 10`,
    )
    .all(resourceId, isoOf(window.fromMs), isoOf(window.toMs)) as unknown as ResourceVersionRow[];
}

function pickRuleError(
  db: PlatformDatabase,
  window: ForensicsWindow,
  candidateIds: number[],
): PickedRuleError | null {
  for (const resourceId of candidateIds) {
    const versions = versionsInWindow(db, window, resourceId);
    if (versions.length === 0) continue;
    const errors = validationErrorsOf(db, resourceId);
    const malformed = rulesMalformedOf(db, resourceId);
    if (errors <= 0 && malformed <= 0) continue;
    const row = db.prepare('SELECT name FROM resources WHERE id = ?').get(resourceId) as
      { name: string } | undefined;
    return {
      resourceId,
      name: row ? String(row.name ?? '') : '',
      versions,
      errors,
      malformed,
    };
  }
  return null;
}

function ruleErrorTimeline(picked: PickedRuleError): TimelineItem[] {
  const versionAt = isoToMs(picked.versions[0].created_at);
  return [
    {
      at: versionAt,
      source: '资源版本',
      description: `资源「${safeLabel(picked.name, 80)}」发布新版本 ${Number(picked.versions[0].version_no) || 1}`,
      mark: 'confirmed',
      evidence: `resource_versions:${Number(picked.versions[0].id)}`,
    },
    {
      at: versionAt,
      source: '按需校验',
      description:
        picked.errors > 0
          ? `按需校验报错 ${picked.errors} 项`
          : `规则审计发现格式问题 ${picked.malformed} 项`,
      mark: 'confirmed',
      evidence: `validate_resource:${picked.resourceId}`,
    },
  ];
}

/** ③ 规则错误：该规则资源窗口内有新版本，且按需校验或规则审计当前报错。 */
export function detectRuleError(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): Detection {
  const type = 'rule_error';
  if (object && object.type !== 'resource') {
    return excluded(type, '对象类型不适用于规则错误判定');
  }
  if (object && !object.exists) return excluded(type, '指定资源不存在');
  const candidateIds = candidateResourceIds(db, window, object);
  if (candidateIds.length === 0) {
    return excluded(type, '窗口内没有规则资源版本变更');
  }
  const picked = pickRuleError(db, window, candidateIds);
  if (!picked) {
    return excluded(type, '有新版本的资源当前未发现校验或规则审计报错');
  }
  const edge = isEdgeTime(isoToMs(picked.versions[0].created_at), window);
  return {
    finding: makeFinding(
      type,
      edge ? 'suspected' : 'confirmed',
      `resource_versions:${Number(picked.versions[0].id)};validate_resource:${picked.resourceId}`,
      edge
        ? '资源有新版本且当前校验报错，但证据位于窗口边缘，暂列疑似'
        : '规则资源在窗口内更新版本，且当前按需校验或规则审计报错',
    ),
    timeline: ruleErrorTimeline(picked),
  };
}
