/*
 * 诊断判定规则（一）：订阅源失败回退 / 成员停用（Phase 3 批次 2，R21 / AC-10）。
 * 每类只在窗口内存在与症状吻合的直接记录时判 confirmed；证据落在窗口边缘（距边界 5 分钟）
 * 降为 suspected；条件不满足判 excluded（不在根因候选中）。所有记录来自真实表，不编造。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { safeLabel } from '../outputs/safe-text.js';
import { excluded, makeFinding, type Detection, type TimelineItem } from './diagnose-types.js';
import {
  isEdgeTime,
  isoOf,
  isoToMs,
  parseConfigSubscriptions,
  type ForensicsWindow,
  type ResolvedObject,
} from './shared.js';

interface CheckFailureRow {
  id: unknown;
  subscription_name: unknown;
  display_name: unknown;
  error_kind: unknown;
  checked_at: unknown;
}

interface FallbackHitRow {
  id: unknown;
  target_id: unknown;
  target_name: unknown;
  created_at: unknown;
}

function aggregateSubscriptionsOf(
  db: PlatformDatabase,
  aggregateId: number,
): { name: string; subscriptions: string[] } {
  const row = db.prepare('SELECT name, config FROM aggregates WHERE id = ?').get(aggregateId) as
    { name: string; config: string | null } | undefined;
  return {
    name: row ? String(row.name ?? '') : '',
    subscriptions: row ? parseConfigSubscriptions(row.config) : [],
  };
}

interface FallbackMatch {
  failure: CheckFailureRow;
  hit: FallbackHitRow;
  aggregateId: number;
}

function collectFallbackMatches(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): FallbackMatch[] {
  if (object && object.type !== 'aggregate' && object.type !== 'subscription') return [];
  if (object && !object.exists) return [];
  if (object?.type === 'subscription' && !object.subscriptionName) return [];
  const failures = db
    .prepare(
      `SELECT id, subscription_name, display_name, error_kind, checked_at
         FROM subscription_checks
        WHERE status = 'failed' AND checked_at >= ? AND checked_at < ?
        ORDER BY checked_at ASC, id ASC LIMIT 50`,
    )
    .all(isoOf(window.fromMs), isoOf(window.toMs)) as unknown as CheckFailureRow[];
  const hits = db
    .prepare(
      `SELECT id, target_id, target_name, created_at
         FROM access_logs
        WHERE kind = 'subscription' AND target_type = 'aggregate'
          AND json_valid(detail) AND json_extract(detail, '$.cache') = 'stale'
          AND created_at >= ? AND created_at < ?
        ORDER BY created_at ASC, id ASC LIMIT 50`,
    )
    .all(isoOf(window.fromMs), isoOf(window.toMs)) as unknown as FallbackHitRow[];
  if (failures.length === 0 || hits.length === 0) return [];
  const matches: FallbackMatch[] = [];
  for (const hit of hits) {
    const aggregateId = Number(hit.target_id);
    if (!Number.isInteger(aggregateId) || aggregateId <= 0) continue;
    if (object?.type === 'aggregate' && aggregateId !== object.id) continue;
    const aggregate = aggregateSubscriptionsOf(db, aggregateId);
    const memberNames =
      aggregate.subscriptions.length > 0
        ? aggregate.subscriptions
        : object?.type === 'aggregate'
          ? object.aggregateSubscriptions
          : [];
    if (memberNames.length === 0) continue;
    const hitMs = isoToMs(hit.created_at);
    for (const failure of failures) {
      const failureName = String(failure.subscription_name ?? '');
      const failureMs = isoToMs(failure.checked_at);
      if (object?.type === 'subscription' && failureName !== object.subscriptionName) continue;
      if (!memberNames.includes(failureName)) continue;
      if (!Number.isFinite(failureMs) || !Number.isFinite(hitMs)) continue;
      if (failureMs >= window.toMs) continue;
      // 判定条件：拉取失败必须早于回退命中（症状时刻）；顺序不成立不构成匹配。
      if (!(failureMs < hitMs)) continue;
      matches.push({ failure, hit, aggregateId });
    }
  }
  return matches;
}

function fallbackTimeline(
  matches: FallbackMatch[],
  window: ForensicsWindow,
): {
  timeline: TimelineItem[];
  edge: boolean;
} {
  const timeline: TimelineItem[] = [];
  let edge = false;
  for (const match of matches.slice(0, 5)) {
    const at = isoToMs(match.failure.checked_at);
    if (isEdgeTime(at, window)) edge = true;
    timeline.push({
      at,
      source: '订阅体检',
      description: `订阅拉取失败：${safeLabel(match.failure.display_name || match.failure.subscription_name, 80)}（${safeLabel(match.failure.error_kind || '未知原因', 40)}）`,
      mark: 'confirmed',
      evidence: `subscription_checks:${Number(match.failure.id)}`,
    });
  }
  for (const match of matches.slice(0, 5)) {
    const at = isoToMs(match.hit.created_at);
    if (isEdgeTime(at, window)) edge = true;
    timeline.push({
      at,
      source: '公开访问',
      description: `公开订阅命中过期快照回退（聚合：${safeLabel(match.hit.target_name, 80)}）`,
      mark: 'confirmed',
      evidence: `access_logs:${Number(match.hit.id)}`,
    });
  }
  return { timeline, edge };
}

/** ① 订阅源失败回退：窗口内拉取失败 + 公开访问回退命中 + 失败早于症状时刻（窗口终点）。 */
export function detectSubscriptionFallback(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): Detection {
  const type = 'subscription_source_fallback';
  if (object && object.type !== 'aggregate' && object.type !== 'subscription') {
    return excluded(type, '对象类型不适用于订阅源失败回退判定');
  }
  if (object && !object.exists) return excluded(type, '指定对象不存在');
  if (object?.type === 'subscription' && !object.subscriptionName) {
    return excluded(type, '指定订阅标识无法解析');
  }
  const matches = collectFallbackMatches(db, window, object);
  if (matches.length === 0) {
    return excluded(type, '窗口内未同时发现订阅拉取失败与公开访问回退命中');
  }
  const { timeline, edge } = fallbackTimeline(matches, window);
  const evidence = `subscription_checks:${Number(matches[0].failure.id)};access_logs:${Number(matches[0].hit.id)}`;
  return {
    finding: makeFinding(
      type,
      edge ? 'suspected' : 'confirmed',
      evidence,
      edge
        ? '发现订阅拉取失败与回退命中，但证据位于窗口边缘，暂列疑似'
        : '订阅拉取失败后公开访问命中过期快照回退',
    ),
    timeline,
  };
}

interface DisableAuditRow {
  id: unknown;
  action: unknown;
  target_type: unknown;
  target_id: unknown;
  target_name: unknown;
  created_at: unknown;
}

function queryDisableAudits(db: PlatformDatabase, window: ForensicsWindow): DisableAuditRow[] {
  return db
    .prepare(
      `SELECT id, action, target_type, target_id, target_name, created_at
         FROM audit_logs
        WHERE action IN ('subscription.disable', 'aggregate.disable')
          AND created_at >= ? AND created_at < ?
        ORDER BY created_at ASC, id ASC LIMIT 50`,
    )
    .all(isoOf(window.fromMs), isoOf(window.toMs)) as unknown as DisableAuditRow[];
}

function dependsOnDisabledMember(row: DisableAuditRow, object: ResolvedObject | null): boolean {
  if (!object) return true;
  const targetName = String(row.target_name ?? '');
  if (object.type === 'subscription') {
    const candidates = new Set(
      [object.subscriptionName, object.subscriptionDisplayName, object.name].filter(
        (item): item is string => Boolean(item),
      ),
    );
    return row.target_type === 'subscription' && candidates.has(targetName);
  }
  if (row.target_type === 'aggregate') {
    return Number(row.target_id) === object.id || targetName === object.name;
  }
  if (row.target_type === 'subscription') {
    return object.aggregateSubscriptions.includes(targetName);
  }
  return false;
}

function disableTimeline(
  matched: DisableAuditRow[],
  window: ForensicsWindow,
): { timeline: TimelineItem[]; edge: boolean } {
  const timeline: TimelineItem[] = [];
  let edge = false;
  for (const row of matched.slice(0, 5)) {
    const at = isoToMs(row.created_at);
    if (isEdgeTime(at, window)) edge = true;
    const label = row.target_type === 'subscription' ? '订阅' : '聚合';
    timeline.push({
      at,
      source: '审计日志',
      description: `${label}被停用：${safeLabel(row.target_name, 80)}`,
      mark: 'confirmed',
      evidence: `audit_logs:${Number(row.id)}`,
    });
  }
  return { timeline, edge };
}

/** ② 成员停用：窗口内审计有该成员停用记录，且症状对象依赖该成员。 */
export function detectMemberDisabled(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): Detection {
  const type = 'member_disabled';
  if (object && object.type !== 'aggregate' && object.type !== 'subscription') {
    return excluded(type, '对象类型不适用于成员停用判定');
  }
  if (object && !object.exists) return excluded(type, '指定对象不存在');
  const matched = queryDisableAudits(db, window).filter((row) =>
    dependsOnDisabledMember(row, object),
  );
  if (matched.length === 0) {
    return excluded(type, object ? '窗口内未发现依赖该成员的停用记录' : '窗口内未发现成员停用记录');
  }
  const { timeline, edge } = disableTimeline(matched, window);
  return {
    finding: makeFinding(
      type,
      edge ? 'suspected' : 'confirmed',
      `audit_logs:${Number(matched[0].id)}`,
      edge ? '发现成员停用审计记录，但证据位于窗口边缘，暂列疑似' : '窗口内存在依赖成员的停用记录',
    ),
    timeline,
  };
}
