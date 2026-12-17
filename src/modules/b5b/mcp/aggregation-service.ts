/*
 * B5b MCP 聚合与成员 CRUD（注入 repo/crypto/clock/cache）：
 * 删除事务撤销 Token、清成员工具/缓存/行；到期聚合视为停用；成员 slug 仅聚合内唯一。
 * 服务工厂只组装 ctx，CRUD 流程在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import { isAggregateExpired, normalizeExpiryInput } from '../../../shared/aggregate-expiry.js';
import type { ToolCacheService } from './cache.js';
import { decodeMcpConfig } from './config.js';
import type { McpCryptoService } from './crypto.js';
import { MCP_NAME_MAX } from './constants.js';
import { normalizeAggregationInput, normalizeMcpServerInput } from './normalize.js';
import type { McpInputObject } from './normalize-validation.js';
import type { McpAggregationRow, McpAggregationServerRow, McpRepository } from './repository.js';
import { serializeAggregation, serializeMember } from './serialize.js';
import {
  buildMcpAggregationSnapshot,
  deleteMcpAggregationVersions,
  recordMcpAggregationVersion,
} from './aggregation-version-store.js';
import { mcpAggregationSnapshotHash } from './aggregation-version-snapshot.js';
import type { McpPublicInfo } from './serialize.js';
import { assertMcpSlug, generateMcpSlug, nextAggregationId, nextMemberId } from './slug.js';

/** 聚合服务上下文。 */
export interface AggregationContext {
  repo: McpRepository;
  crypto: McpCryptoService;
  cache: ToolCacheService;
  dataDir: string;
  clock: () => number;
}

/** 归一化后的聚合值（expiresAt 为已校验的 ISO 或 null）。 */
export interface NormalizedAggregation {
  name: string;
  description: string;
  enabled: boolean;
  expiresAt: string | null;
}

function notFound(message = '聚合不存在') {
  return new HttpError(404, message, { code: 'not_found' });
}

function slugConflict(message: string) {
  return new HttpError(409, message, { code: 'slug_conflict' });
}

function normalizeAggregation({
  input,
  existing,
  repo,
}: {
  input: McpInputObject;
  existing: McpAggregationRow | null;
  repo: McpRepository;
}): NormalizedAggregation & { slug: string } {
  const value = normalizeAggregationInput(input, existing);
  const expiry = normalizeExpiryInput(
    input.expiresAt === undefined ? (existing ? existing.expires_at : null) : input.expiresAt,
  );
  if (expiry.error) {
    throw new HttpError(400, expiry.error, {
      code: 'invalid_expiry',
      fieldErrors: [{ path: 'body.expiresAt', message: '有效期格式不正确' }],
    });
  }
  let slug = existing?.slug || '';
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (repo.aggregationSlugExists(slug, existing ? Number(existing.id) : null)) {
      throw slugConflict('该 slug 已被其他聚合使用');
    }
  }
  if (!value.name || value.name.length > MCP_NAME_MAX) {
    throw new HttpError(400, '名称不合法', {
      code: 'invalid_config',
      fieldErrors: [{ path: 'body.name', message: `名称长度 1–${MCP_NAME_MAX}` }],
    });
  }
  return { ...value, slug, expiresAt: expiry.value };
}

function assertAggregationExists(ctx: AggregationContext, id: unknown): McpAggregationRow {
  const row = ctx.repo.getAggregationRow(id);
  if (!row) throw notFound();
  return row;
}

function createAggregation(
  ctx: AggregationContext,
  input: McpInputObject = {},
  publicInfo: McpPublicInfo = {},
) {
  const value = normalizeAggregation({ input, existing: null, repo: ctx.repo });
  let slug = value.slug;
  if (!slug) {
    slug = generateMcpSlug({
      name: value.name,
      prefix: 'mcp-agg',
      id: nextAggregationId(ctx.repo),
      exists: (candidate) => ctx.repo.aggregationSlugExists(candidate),
    });
  }
  const now = new Date(Number(ctx.clock())).toISOString();
  const enabled = isAggregateExpired(value.expiresAt, Number(ctx.clock())) ? false : value.enabled;
  let created: McpAggregationRow | null = null;
  ctx.repo.transaction(() => {
    const info = ctx.repo.db
      .prepare(
        `INSERT INTO mcp_aggregations
           (name, slug, description, enabled, expires_at, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(value.name, slug, value.description, enabled ? 1 : 0, value.expiresAt, now, now);
    created = ctx.repo.getAggregationRow(info.lastInsertRowid);
    if (!created) throw new TypeError('聚合写入后回读失败');
    recordMcpAggregationVersion({ repo: ctx.repo, clock: ctx.clock }, created.id);
  });
  if (!created) throw new TypeError('聚合写入后回读失败');
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  return serializeAggregation(context, created, publicInfo);
}

function updateAggregation(
  ctx: AggregationContext,
  id: unknown,
  input: McpInputObject = {},
  publicInfo: McpPublicInfo = {},
) {
  const row = assertAggregationExists(ctx, id);
  const value = normalizeAggregation({ input, existing: row, repo: ctx.repo });
  const expiredBefore = isAggregateExpired(row.expires_at, Number(ctx.clock()));
  if (value.enabled && expiredBefore && input.expiresAt === undefined) {
    throw new HttpError(400, '有效期已过，请先续期', { code: 'aggregation_expired' });
  }
  const enabled =
    value.enabled && !expiredBefore && !isAggregateExpired(value.expiresAt, Number(ctx.clock()));
  // 写前先校验所有成员配置可解密：缺 key/坏密文返回 503，聚合行保持不变。
  for (const member of ctx.repo.listMemberRows(id)) {
    decodeMcpConfig(ctx.crypto, member.config_cipher);
  }
  const descriptionChanged = value.description !== (row.description || '');
  const previousSnapshot = buildMcpAggregationSnapshot(ctx.repo, id);
  const now = new Date(Number(ctx.clock())).toISOString();
  ctx.repo.transaction(() => {
    ctx.repo.db
      .prepare(
        `UPDATE mcp_aggregations
            SET name = ?, slug = ?, description = ?, enabled = ?, expires_at = ?,
                revision = revision + ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        value.name,
        value.slug,
        value.description,
        enabled ? 1 : 0,
        value.expiresAt,
        descriptionChanged ? 1 : 0,
        now,
        Number(id),
      );
    if (descriptionChanged) {
      recordMcpAggregationVersion({ repo: ctx.repo, clock: ctx.clock }, id, { previousSnapshot });
    }
  });
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  // 上一句已 assertAggregationExists；缺行属数据库异常。
  const updated = ctx.repo.getAggregationRow(id);
  if (!updated) throw new TypeError('聚合不存在');
  return serializeAggregation(context, updated, publicInfo);
}

function removeAggregation(
  ctx: AggregationContext,
  id: unknown,
  { confirm }: { confirm?: unknown } = {},
) {
  if (confirm !== true) {
    throw new HttpError(400, '删除聚合需要确认', { code: 'confirmation_required' });
  }
  const row = assertAggregationExists(ctx, id);
  const members = ctx.repo.listMemberRows(id);
  let tokenIds: number[] = [];
  ctx.repo.transaction(() => {
    tokenIds = ctx.repo.db
      .prepare(
        `SELECT id FROM mcp_tokens
          WHERE endpoint_type = 'aggregation' AND endpoint_id = ? AND revoked_at IS NULL`,
      )
      .all(Number(id))
      .map((item) => Number(item.id));
    const timestamp = new Date(Number(ctx.clock())).toISOString();
    for (const tokenId of tokenIds) {
      ctx.repo.db
        .prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?')
        .run(timestamp, tokenId);
    }
    ctx.repo.db
      .prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ?')
      .run(Number(id));
    for (const member of members) ctx.cache.deleteToolCache('aggregation_server', member.id);
    ctx.repo.db
      .prepare('DELETE FROM mcp_aggregation_servers WHERE aggregation_id = ?')
      .run(Number(id));
    deleteMcpAggregationVersions(ctx.repo, id);
    ctx.repo.db.prepare('DELETE FROM mcp_aggregations WHERE id = ?').run(Number(id));
  });
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  return {
    aggregation: serializeAggregation(context, row),
    tokenIds,
    memberIds: members.map((item) => Number(item.id)),
  };
}

function resolveMemberSlug(
  ctx: AggregationContext,
  aggregationId: unknown,
  input: McpInputObject,
  existingRow: McpAggregationServerRow | null = null,
): string {
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    const slug = assertMcpSlug(input.slug);
    if (
      ctx.repo.memberSlugExists(aggregationId, slug, existingRow ? Number(existingRow.id) : null)
    ) {
      throw slugConflict('该 slug 已在本聚合内使用');
    }
    return slug;
  }
  if (existingRow) return existingRow.slug;
  return generateMcpSlug({
    name: String(input?.name ?? '').trim(),
    prefix: 'mcp',
    id: nextMemberId(ctx.repo, aggregationId),
    exists: (candidate) => ctx.repo.memberSlugExists(aggregationId, candidate),
  });
}

function bumpAggregationRevision(ctx: AggregationContext, aggregationId: unknown): void {
  const now = new Date(Number(ctx.clock())).toISOString();
  ctx.repo.db
    .prepare('UPDATE mcp_aggregations SET revision = revision + 1, updated_at = ? WHERE id = ?')
    .run(now, Number(aggregationId));
}

function snapshotHash(snapshot: ReturnType<typeof buildMcpAggregationSnapshot>): string {
  return snapshot ? mcpAggregationSnapshotHash(snapshot) : '';
}

function recordWhenChanged(
  ctx: AggregationContext,
  aggregationId: unknown,
  before: ReturnType<typeof buildMcpAggregationSnapshot>,
): void {
  const after = buildMcpAggregationSnapshot(ctx.repo, aggregationId);
  if (snapshotHash(after) === snapshotHash(before)) return;
  recordMcpAggregationVersion({ repo: ctx.repo, clock: ctx.clock }, aggregationId, {
    previousSnapshot: before,
  });
}

function createMember(ctx: AggregationContext, aggregationId: unknown, input: McpInputObject = {}) {
  const aggregation = assertAggregationExists(ctx, aggregationId);
  const value = normalizeMcpServerInput({ dataDir: ctx.dataDir }, input, null, { kind: 'member' });
  const slug = resolveMemberSlug(ctx, aggregation.id, input);
  const now = new Date(Number(ctx.clock())).toISOString();
  const previousSnapshot = buildMcpAggregationSnapshot(ctx.repo, aggregation.id);
  let createdId: number | bigint = 0;
  ctx.repo.transaction(() => {
    const info = ctx.repo.db
      .prepare(
        `INSERT INTO mcp_aggregation_servers
          (aggregation_id, name, slug, transport, config_cipher, host, enabled,
           last_check_status, last_check_at, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', NULL, '', ?, ?)`,
      )
      .run(
        Number(aggregation.id),
        value.name,
        slug,
        value.transport,
        ctx.crypto.encryptSecret(JSON.stringify(value.config)),
        value.host,
        value.enabled ? 1 : 0,
        now,
        now,
      );
    createdId = info.lastInsertRowid;
    bumpAggregationRevision(ctx, aggregation.id);
    recordWhenChanged(ctx, aggregation.id, previousSnapshot);
  });
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  const created = ctx.repo.getMemberRow(aggregation.id, createdId);
  if (!created) throw new TypeError('聚合内 MCP 不存在');
  return serializeMember(context, created);
}

function updateMemberRow(
  ctx: AggregationContext,
  aggregationId: unknown,
  serverId: unknown,
  value: { name: string; transport: string; host: string; enabled: boolean; config: unknown },
  slug: string,
): void {
  ctx.repo.db
    .prepare(
      `UPDATE mcp_aggregation_servers
          SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?, enabled = ?,
              updated_at = ?
        WHERE aggregation_id = ? AND id = ?`,
    )
    .run(
      value.name,
      slug,
      value.transport,
      ctx.crypto.encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      new Date(Number(ctx.clock())).toISOString(),
      Number(aggregationId),
      Number(serverId),
    );
}

function resetMemberCheckState(
  ctx: AggregationContext,
  aggregationId: unknown,
  serverId: unknown,
  transportChanged: boolean,
): void {
  ctx.repo.db
    .prepare(
      `UPDATE mcp_aggregation_servers
          SET last_check_status = 'unknown', last_check_at = NULL, last_error = '',
              last_error_code = ''
        WHERE aggregation_id = ? AND id = ?`,
    )
    .run(Number(aggregationId), Number(serverId));
  ctx.cache.deleteToolCache('aggregation_server', Number(serverId));
  if (transportChanged) ctx.repo.deleteMemberToolPrefs(aggregationId, serverId);
}

function updateMember(
  ctx: AggregationContext,
  aggregationId: unknown,
  serverId: unknown,
  input: McpInputObject = {},
) {
  assertAggregationExists(ctx, aggregationId);
  const row = ctx.repo.getMemberRow(aggregationId, serverId);
  if (!row) throw notFound('聚合内 MCP 不存在');
  const existing = { row, config: decodeMcpConfig(ctx.crypto, row.config_cipher) };
  const value = normalizeMcpServerInput({ dataDir: ctx.dataDir }, input, existing, {
    kind: 'member',
  });
  const slug = resolveMemberSlug(ctx, aggregationId, input, row);
  const transportChanged = value.transport !== row.transport;
  const configChanged =
    transportChanged || JSON.stringify(value.config) !== JSON.stringify(existing.config);
  const previousSnapshot = buildMcpAggregationSnapshot(ctx.repo, aggregationId);
  ctx.repo.transaction(() => {
    updateMemberRow(ctx, aggregationId, serverId, value, slug);
    if (configChanged) resetMemberCheckState(ctx, aggregationId, serverId, transportChanged);
    bumpAggregationRevision(ctx, aggregationId);
    recordWhenChanged(ctx, aggregationId, previousSnapshot);
  });
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  const updated = ctx.repo.getMemberRow(aggregationId, serverId);
  if (!updated) throw new TypeError('聚合内 MCP 不存在');
  return serializeMember(context, updated);
}

function removeMember(ctx: AggregationContext, aggregationId: unknown, serverId: unknown) {
  assertAggregationExists(ctx, aggregationId);
  const row = ctx.repo.getMemberRow(aggregationId, serverId);
  if (!row) throw notFound('聚合内 MCP 不存在');
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  // 删除前先做需要解密的序列化：缺 key/坏密文返回 503，成员保持不变。
  const server = serializeMember(context, row);
  const previousSnapshot = buildMcpAggregationSnapshot(ctx.repo, aggregationId);
  ctx.repo.transaction(() => {
    ctx.repo.deleteMemberToolPrefs(aggregationId, serverId);
    ctx.cache.deleteToolCache('aggregation_server', Number(serverId));
    ctx.repo.db
      .prepare('DELETE FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?')
      .run(Number(aggregationId), Number(serverId));
    bumpAggregationRevision(ctx, aggregationId);
    recordWhenChanged(ctx, aggregationId, previousSnapshot);
  });
  return { server };
}

export function createAggregationService({
  repo,
  crypto,
  cache,
  dataDir = '',
  clock = Date.now,
}: {
  repo?: McpRepository;
  crypto?: McpCryptoService;
  cache?: ToolCacheService;
  dataDir?: string;
  clock?: () => number;
} = {}) {
  if (!repo || !crypto || !cache) throw new Error('createAggregationService 需要 repo 与 crypto');
  const ctx: AggregationContext = { repo, crypto, cache, dataDir, clock };
  return {
    assertExists: (id: unknown) => assertAggregationExists(ctx, id),
    create: (input: McpInputObject, publicInfo?: McpPublicInfo) =>
      createAggregation(ctx, input, publicInfo),
    update: (id: unknown, input: McpInputObject, publicInfo?: McpPublicInfo) =>
      updateAggregation(ctx, id, input, publicInfo),
    remove: (id: unknown, options?: { confirm?: unknown }) => removeAggregation(ctx, id, options),
    createMember: (aggregationId: unknown, input: McpInputObject) =>
      createMember(ctx, aggregationId, input),
    updateMember: (aggregationId: unknown, serverId: unknown, input: McpInputObject) =>
      updateMember(ctx, aggregationId, serverId, input),
    removeMember: (aggregationId: unknown, serverId: unknown) =>
      removeMember(ctx, aggregationId, serverId),
    serialize: (row: McpAggregationRow, info?: McpPublicInfo) =>
      serializeAggregation({ repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock }, row, info),
    serializeMember: (row: McpAggregationServerRow) =>
      serializeMember({ repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock }, row),
  };
}

/** 聚合服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type AggregationService = ReturnType<typeof createAggregationService>;
