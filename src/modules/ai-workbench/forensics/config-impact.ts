/*
 * 配置影响分析 `analyze_config_impact`（Phase 4 批 1，R-10 / R-23 / R-24 / AC-06）：
 * - 纯读本地库、零外呼（不调用订阅解析 / 链接准备 / Sub-Store / 引擎）；
 * - 反向扫描有界：先取聚合总数，超过 AGGREGATE_SCAN_LIMIT 直接返回截断标记与固定说明；
 *   聚合行只取显式列（id/name/kind/hidden/config/rule_ids），绝不读 slug / access_token；
 * - mcp_tokens 只 COUNT(*)；缓存表只计数；ai_model 资源只出引用它的 ai 聚合；
 * - 引用清单 ≤ 50（回滚 dryRun 再截 20）；书名源聚合如实标注「引用全部书源」；
 * - 文本只剥 Cc+Cf 不可见字符并限长；URL / IPv4 归零与凭据复扫由模板与 finish 兜底。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  AGGREGATE_SCAN_LIMIT,
  IMPACT_REFERENCE_LIMIT,
  aggregateCount,
  aggregateReferencesAggregate,
  aggregateReferencesResource,
  configuredSubscriptionCount,
  listAggregateReferenceRows,
  type AggregateReferenceRow,
} from '../../b3b/resource-references.js';
import { stripControlChars } from '../../../shared/version-redaction.js';

export const MCP_NO_REFERENCE_NOTE = 'MCP 服务器与 MCP 聚合不引用该对象';
export const SCAN_LIMIT_NOTE = '聚合数量超过扫描上限，未执行全量引用扫描';
export const AI_MODEL_IMPACT_NOTE = 'AI 模型资源仅展示引用关系，不含地址与密钥';

export interface ConfigImpactInput {
  objectType: 'resource' | 'aggregate';
  objectId: number;
}

export interface ImpactAggregateItem {
  id: number;
  name: string;
  kind: string;
  hidden: boolean;
  note: string;
}

function cleanLabel(value: unknown, max = 80): string {
  const points = Array.from(
    stripControlChars(String(value ?? ''))
      .replace(/\s+/g, ' ')
      .trim(),
  );
  return points.length > max ? points.slice(0, max).join('') : points.join('');
}

function emptyImpact(
  input: ConfigImpactInput,
  objectKind = '',
  targetName = '',
): Record<string, unknown> {
  return {
    found: false,
    error: 'not_found',
    message: '对象或版本不存在',
    objectType: input.objectType,
    objectId: input.objectId,
    objectKind,
    targetName,
    publicLinkExists: false,
    aggregates: 0,
    publicLinks: 0,
    hiddenLinks: 0,
    cacheEntries: 0,
    boundTokens: 0,
    aiMappings: 0,
    subscriptions: 0,
    impactAggregates: [],
    truncated: false,
    notes: [MCP_NO_REFERENCE_NOTE],
  };
}

function countTokens(db: PlatformDatabase, endpointType: string, endpointId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?')
    .get(endpointType, endpointId) as { n?: unknown };
  return Number(row?.n) || 0;
}

function countCacheRows(db: PlatformDatabase, ids: number[]): number {
  if (ids.length === 0) return 0;
  const marks = ids.map(() => '?').join(', ');
  const content = db
    .prepare(
      `SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id IN (${marks})`,
    )
    .get(...ids) as { n?: unknown };
  const tvbox = db
    .prepare(`SELECT COUNT(*) AS n FROM aggregate_tvbox_cache WHERE aggregate_id IN (${marks})`)
    .get(...ids) as { n?: unknown };
  return (Number(content?.n) || 0) + (Number(tvbox?.n) || 0);
}

function mapReferences(rows: Array<AggregateReferenceRow & { note: string }>): {
  items: ImpactAggregateItem[];
  truncated: boolean;
} {
  const total = rows.length;
  const items = rows
    .slice(0, IMPACT_REFERENCE_LIMIT)
    .map((row) => ({
      id: row.id,
      name: cleanLabel(row.name, 80),
      kind: cleanLabel(row.kind, 30),
      hidden: row.hidden,
      note: cleanLabel(row.note, 80),
    }))
    // 排序：编号升序（稳定）。
    .sort((a, b) => a.id - b.id);
  return { items, truncated: total > IMPACT_REFERENCE_LIMIT };
}

function notesOf(scanTruncated: boolean, aiModel: boolean): string[] {
  const notes = [MCP_NO_REFERENCE_NOTE];
  if (scanTruncated) notes.push(SCAN_LIMIT_NOTE);
  if (aiModel) notes.push(AI_MODEL_IMPACT_NOTE);
  return notes;
}

function resourceImpact(
  db: PlatformDatabase,
  input: ConfigImpactInput,
  now: number,
): Record<string, unknown> {
  void now;
  const resource = db
    .prepare('SELECT id, name, kind FROM resources WHERE id = ?')
    .get(input.objectId) as { id: number; name: string; kind: string } | undefined;
  if (!resource) return emptyImpact(input);
  const kind = cleanLabel(resource.kind, 30);
  const targetName = cleanLabel(resource.name, 80);
  if (aggregateCount(db) > AGGREGATE_SCAN_LIMIT) {
    return {
      ...emptyImpact(input, kind, targetName),
      found: true,
      error: '',
      message: '',
      boundTokens: countTokens(db, 'resource', input.objectId),
      truncated: true,
      notes: notesOf(true, resource.kind === 'ai_model'),
    };
  }
  const rows = listAggregateReferenceRows(db, AGGREGATE_SCAN_LIMIT);
  const matched: Array<AggregateReferenceRow & { note: string }> = [];
  let aiMappings = 0;
  for (const row of rows) {
    const match = aggregateReferencesResource(row, input.objectId, String(resource.kind));
    if (!match.matches) continue;
    if (match.isAiAggregate) aiMappings += 1;
    matched.push({ ...row, note: match.note });
  }
  const references = mapReferences(matched);
  const ids = matched.map((row) => row.id);
  return {
    found: true,
    error: '',
    message: '',
    objectType: 'resource',
    objectId: input.objectId,
    objectKind: kind,
    targetName,
    publicLinkExists: false,
    aggregates: matched.length,
    publicLinks: matched.filter((row) => !row.hidden).length,
    hiddenLinks: matched.filter((row) => row.hidden).length,
    cacheEntries: countCacheRows(db, ids),
    boundTokens: countTokens(db, 'resource', input.objectId),
    aiMappings,
    subscriptions: 0,
    impactAggregates: references.items,
    truncated: references.truncated,
    notes: notesOf(false, resource.kind === 'ai_model'),
  };
}

function aggregateImpact(db: PlatformDatabase, input: ConfigImpactInput): Record<string, unknown> {
  const target = db
    .prepare('SELECT id, name, kind, hidden, config FROM aggregates WHERE id = ?')
    .get(input.objectId) as
    { id: number; name: string; kind: string; hidden: number; config: string } | undefined;
  if (!target) return emptyImpact(input);
  const kind = cleanLabel(target.kind, 30);
  const targetName = cleanLabel(target.name, 80);
  const hidden = Number(target.hidden) === 1;
  let config: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(target.config ?? '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed;
  } catch {
    config = {};
  }
  if (aggregateCount(db) > AGGREGATE_SCAN_LIMIT) {
    return {
      ...emptyImpact(input, kind, targetName),
      found: true,
      publicLinkExists: !hidden,
      boundTokens: countTokens(db, 'aggregate', input.objectId),
      subscriptions: configuredSubscriptionCount(config),
      cacheEntries: countCacheRows(db, [input.objectId]),
      truncated: true,
      notes: notesOf(true, false),
    };
  }
  const rows = listAggregateReferenceRows(db, AGGREGATE_SCAN_LIMIT);
  const matched: Array<AggregateReferenceRow & { note: string }> = rows
    .filter((row) => row.id !== input.objectId && aggregateReferencesAggregate(row, input.objectId))
    .map((row) => ({ ...row, note: '' }));
  const references = mapReferences(matched);
  const publicRefs = matched.filter((row) => !row.hidden).length;
  const hiddenRefs = matched.filter((row) => row.hidden).length;
  return {
    found: true,
    error: '',
    message: '',
    objectType: 'aggregate',
    objectId: input.objectId,
    objectKind: kind,
    targetName,
    publicLinkExists: !hidden,
    aggregates: matched.length,
    publicLinks: publicRefs + (hidden ? 0 : 1),
    hiddenLinks: hiddenRefs + (hidden ? 1 : 0),
    cacheEntries: countCacheRows(db, [input.objectId]),
    boundTokens: countTokens(db, 'aggregate', input.objectId),
    aiMappings: 0,
    subscriptions: configuredSubscriptionCount(config),
    impactAggregates: references.items,
    truncated: references.truncated,
    notes: notesOf(false, false),
  };
}

/** 影响分析原始结果（未投影；供工具、HTTP 与回滚 dryRun 共用）。 */
export function computeConfigImpactRaw(
  db: PlatformDatabase,
  input: ConfigImpactInput,
  now = Date.now(),
): Record<string, unknown> {
  if (input.objectType === 'resource') return resourceImpact(db, input, now);
  if (input.objectType === 'aggregate') return aggregateImpact(db, input);
  return emptyImpact(input);
}

/** 影响分析只读入口（入参已由 validateArgs 校验）。 */
export function analyzeConfigImpact(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): Record<string, unknown> {
  return computeConfigImpactRaw(
    db,
    {
      objectType: String(args.objectType) as ConfigImpactInput['objectType'],
      objectId: Number(args.id),
    },
    now,
  );
}
