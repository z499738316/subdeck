/*
 * 混沌自检只读目标评估（Phase 4 批 3，01 §4.9-c / R-18 / R-20 / R-42）：
 * - 只读安全列：聚合 id/name/kind/enabled/expires_at/collection/config、
 *   资源 id/kind/enabled/ai 配置结构（不含上游地址）、每资源启用凭据计数、
 *   快照存在性与最近失败时间、渠道 id/name/type/enabled；
 * - 不读公开路径 / 访问密钥 / 密钥密文与前缀 / 渠道配置密文 / 快照正文与签名 / 上游地址；
 *   不用整行通配查询；所有 SQL 显式列清单 + 参数化编号；
 * - 返回封闭计数/布尔，判定在评估内完成；不写任何表、不解密、不出站。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { resolveAggregateTargets, resolveTargetRow } from '../../../shared/ai/aggregate-targets.js';
import { allMemberNames, SUBSCRIPTION_CONTENT_CACHE_COOLDOWN_MS } from '../../b6a/public/cache.js';
import { isAiResourceReady, selectUpstreamEndpoint } from '../../ai-gateway/routing/candidates.js';
import type { AiModelResource } from '../../../types/ai.js';
import { isChaosChannelType, type ChaosChannelType } from './chaos-tool-names.js';

export interface ChaosSubEvaluation {
  id: number;
  name: string;
  memberCount: number;
  enabledMemberCount: number;
  snapshotPresent: boolean;
  recentFailure: boolean;
  improvements: string[];
}

export type ChaosSubResolution =
  | { status: 'ok'; evaluation: ChaosSubEvaluation }
  | { status: 'not_found'; id: number }
  | { status: 'kind_mismatch'; id: number; name: string }
  | { status: 'disabled'; id: number; name: string }
  | { status: 'expired'; id: number; name: string };

export interface ChaosAiEvaluation {
  id: number;
  name: string;
  candidateCount: number;
  usableCandidateCount: number;
  backupCandidate: boolean;
  backupSlot: boolean;
  improvements: string[];
}

export type ChaosAiResolution =
  | { status: 'ok'; evaluation: ChaosAiEvaluation }
  | { status: 'not_found'; id: number }
  | { status: 'kind_mismatch'; id: number; name: string }
  | { status: 'disabled'; id: number; name: string }
  | { status: 'expired'; id: number; name: string };

export interface ChaosChannelEvaluation {
  id: number;
  name: string;
  type: ChaosChannelType;
  enabled: boolean;
  improvements: string[];
}

export type ChaosChannelResolution =
  | { status: 'ok'; evaluation: ChaosChannelEvaluation }
  | { status: 'not_found'; id: number }
  | { status: 'kind_mismatch'; id: number; name: string };

interface AggregateSafeRow {
  id: number;
  name: string;
  kind: string;
  enabled: number;
  expires_at: string | null;
  collection: string;
  config: string;
}

interface ResourceSafeRow {
  id: number;
  kind: string;
  enabled: number;
  ai_protocol: string | null;
  ai_model: string | null;
  ai_auth: string | null;
  ai_models: string | null;
  ai_endpoints: string | null;
}

function readAggregateRow(db: PlatformDatabase, id: number): AggregateSafeRow | null {
  const row = db
    .prepare(
      'SELECT id, name, kind, enabled, expires_at, collection, config FROM aggregates WHERE id = ?',
    )
    .get(id) as AggregateSafeRow | undefined;
  return row ?? null;
}

export function parseAggregateConfig(text: unknown): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(text ?? '{}'));
  } catch {
    throw new Error('聚合配置不可解析');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('聚合配置形状非法');
  }
  return parsed as Record<string, unknown>;
}

function subscriptionEnabled(db: PlatformDatabase, name: string): boolean {
  const row = db.prepare('SELECT enabled FROM subscription_states WHERE name = ?').get(name) as
    { enabled?: number } | undefined;
  return row ? Boolean(row.enabled) : true;
}

function snapshotState(
  db: PlatformDatabase,
  aggregateId: number,
  now: number,
): { present: boolean; recentFailure: boolean } {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n, MAX(last_failed_at) AS last_failed FROM subscription_content_cache WHERE aggregate_id = ?',
    )
    .get(aggregateId) as { n?: number; last_failed?: string | null } | undefined;
  const present = Number(row?.n) > 0;
  const failedAt = Date.parse(String(row?.last_failed ?? ''));
  const elapsed = now - failedAt;
  const recentFailure =
    Number.isFinite(failedAt) && elapsed >= 0 && elapsed < SUBSCRIPTION_CONTENT_CACHE_COOLDOWN_MS;
  return { present, recentFailure };
}

function evaluateSubscription(
  db: PlatformDatabase,
  row: AggregateSafeRow,
  now: number,
): ChaosSubEvaluation {
  const config = parseAggregateConfig(row.config);
  const names = allMemberNames(config);
  let enabledCount = 0;
  for (const name of names) {
    if (subscriptionEnabled(db, name)) enabledCount += 1;
  }
  const snapshot = snapshotState(db, Number(row.id), now);
  const hasCollection = Boolean(String(row.collection ?? '').trim());
  const improvements: string[] = [];
  if (!snapshot.present) improvements.push('no_snapshot');
  if (snapshot.recentFailure) improvements.push('snapshot_failed_recently');
  if (names.length === 0 && !hasCollection) improvements.push('no_members');
  if (names.length > 0 && enabledCount === 0) improvements.push('all_members_disabled');
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    memberCount: names.length,
    enabledMemberCount: enabledCount,
    snapshotPresent: snapshot.present,
    recentFailure: snapshot.recentFailure,
    improvements,
  };
}

export function resolveSubscriptionTarget(
  db: PlatformDatabase,
  aggregateId: number,
  now: number,
): ChaosSubResolution {
  const row = readAggregateRow(db, aggregateId);
  if (!row) return { status: 'not_found', id: aggregateId };
  const name = String(row.name ?? '');
  const id = Number(row.id);
  if (String(row.kind ?? '') !== 'substore') return { status: 'kind_mismatch', id, name };
  if (Number(row.enabled) !== 1) return { status: 'disabled', id, name };
  if (isAggregateExpired(row.expires_at, now)) return { status: 'expired', id, name };
  return { status: 'ok', evaluation: evaluateSubscription(db, row, now) };
}

/* ------------------------------ AI 评估 ------------------------------ */

function parseJsonColumn(text: unknown): unknown {
  if (typeof text !== 'string' || !text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

interface ProjectedAiResource {
  id: number;
  kind: 'ai_model';
  enabled: boolean;
  ai: AiModelResource;
}

function readResourceRow(db: PlatformDatabase, resourceId: number): ResourceSafeRow | null {
  const row = db
    .prepare(
      'SELECT id, kind, enabled, ai_protocol, ai_model, ai_auth, ai_models, ai_endpoints FROM resources WHERE id = ?',
    )
    .get(resourceId) as ResourceSafeRow | undefined;
  return row ?? null;
}

function countEnabledCredentials(db: PlatformDatabase, resourceId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
    .get(resourceId) as { n?: number } | undefined;
  return Number(row?.n) || 0;
}

function projectAiResource(
  db: PlatformDatabase,
  resourceId: number,
  cache: Map<number, { resource: ProjectedAiResource | null; creds: number }>,
): { resource: ProjectedAiResource | null; creds: number } {
  const cached = cache.get(resourceId);
  if (cached) return cached;
  const row = readResourceRow(db, resourceId);
  const creds = row ? countEnabledCredentials(db, resourceId) : 0;
  let resource: ProjectedAiResource | null = null;
  if (row && String(row.kind ?? '') === 'ai_model') {
    resource = {
      id: Number(row.id),
      kind: 'ai_model',
      enabled: Number(row.enabled) === 1,
      ai: {
        protocol: String(row.ai_protocol ?? '') || 'anthropic',
        model: String(row.ai_model ?? ''),
        auth: String(row.ai_auth ?? 'auto'),
        hasKey: creds > 0,
        models: parseJsonColumn(row.ai_models),
        endpoints: parseJsonColumn(row.ai_endpoints),
      },
    };
  }
  const entry = { resource, creds };
  cache.set(resourceId, entry);
  return entry;
}

function targetUsable(
  target: ReturnType<typeof resolveAggregateTargets>['targets'][number],
  resource: ProjectedAiResource,
  creds: number,
): boolean {
  if (!resource.enabled) return false;
  const hit = resolveTargetRow(target, resource);
  if (!hit.ok || !hit.row || !hit.row.enabled) return false;
  if (!isAiResourceReady(resource)) return false;
  if (creds <= 0) return false;
  return Boolean(selectUpstreamEndpoint(resource.ai, 'anthropic', hit.row));
}

function evaluateAi(db: PlatformDatabase, row: AggregateSafeRow): ChaosAiEvaluation {
  const config = parseAggregateConfig(row.config);
  const cache = new Map<number, { resource: ProjectedAiResource | null; creds: number }>();
  const lookup = (resourceId: number) => projectAiResource(db, resourceId, cache).resource;
  const resolved = resolveAggregateTargets(config, lookup);
  const credCounts: number[] = [];
  let usableCount = 0;
  for (const target of resolved.targets) {
    const entry = projectAiResource(db, Number(target.resourceId), cache);
    credCounts.push(entry.creds);
    if (entry.resource && targetUsable(target, entry.resource, entry.creds)) usableCount += 1;
  }
  const firstCreds = credCounts[0] ?? 0;
  const improvements: string[] = [];
  if (usableCount === 0) improvements.push('no_usable_candidate');
  if (usableCount === 1) improvements.push('single_candidate');
  if (credCounts.length > 0 && firstCreds === 1) improvements.push('single_credential');
  if (credCounts.some((count) => count === 0)) improvements.push('credential_missing');
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    candidateCount: resolved.targets.length,
    usableCandidateCount: usableCount,
    backupCandidate: usableCount > 1,
    backupSlot: firstCreds > 1,
    improvements,
  };
}

export function resolveAiTarget(
  db: PlatformDatabase,
  aggregateId: number,
  now: number,
): ChaosAiResolution {
  const row = readAggregateRow(db, aggregateId);
  if (!row) return { status: 'not_found', id: aggregateId };
  const name = String(row.name ?? '');
  const id = Number(row.id);
  if (String(row.kind ?? '') !== 'ai') return { status: 'kind_mismatch', id, name };
  if (Number(row.enabled) !== 1) return { status: 'disabled', id, name };
  if (isAggregateExpired(row.expires_at, now)) return { status: 'expired', id, name };
  return { status: 'ok', evaluation: evaluateAi(db, row) };
}

/* ------------------------------ 通知渠道评估 ------------------------------ */

interface ChannelSafeRow {
  id: number;
  name: string;
  type: string;
  enabled: number;
}

export function resolveChannelTarget(
  db: PlatformDatabase,
  channelId: number,
): ChaosChannelResolution {
  const row = db
    .prepare('SELECT id, name, type, enabled FROM notification_channels WHERE id = ?')
    .get(channelId) as ChannelSafeRow | undefined;
  if (!row) {
    const aggregate = db.prepare('SELECT id, name FROM aggregates WHERE id = ?').get(channelId) as
      { id?: number; name?: string } | undefined;
    if (aggregate) {
      return {
        status: 'kind_mismatch',
        id: Number(aggregate.id ?? channelId),
        name: String(aggregate.name ?? ''),
      };
    }
    return { status: 'not_found', id: channelId };
  }
  const id = Number(row.id);
  const name = String(row.name ?? '');
  const type = String(row.type ?? '');
  if (!isChaosChannelType(type)) return { status: 'kind_mismatch', id, name };
  const enabled = Number(row.enabled) === 1;
  return {
    status: 'ok',
    evaluation: {
      id,
      name,
      type,
      enabled,
      improvements: enabled ? [] : ['channel_disabled'],
    },
  };
}
