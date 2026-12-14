/*
 * B5b MCP 资源 CRUD（注入 repo/crypto/clock/cache）：删除事务内撤销 Token、
 * 清理工具开关/缓存/资源行；配置变更重置检查状态并清空派生数据。
 * 服务工厂只组装 ctx，CRUD 流程在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import type { ToolCacheService } from './cache.js';
import { decodeMcpConfig } from './config.js';
import type { McpCryptoService } from './crypto.js';
import { normalizeMcpServerInput } from './normalize.js';
import type { McpInputObject } from './normalize-validation.js';
import type { McpRepository, McpServerRow } from './repository.js';
import { serializeServerView } from './serialize.js';
import type { McpPublicInfo, SerializeContext } from './serialize.js';
import { assertMcpSlug, generateMcpSlug, nextResourceId } from './slug.js';

/** 资源服务上下文。 */
export interface ResourceContext {
  repo: McpRepository;
  crypto: McpCryptoService;
  cache: ToolCacheService;
  dataDir: string;
  clock: () => number;
}

/** 资源删除结果（资源视图 + 被撤销的 Token id）。 */
export interface RemovedResource {
  resource: object;
  tokenIds: number[];
}

function notFound() {
  return new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
}

function slugConflict() {
  return new HttpError(409, '该 slug 已被其他 MCP 使用', { code: 'slug_conflict' });
}

function resolveSlug(
  ctx: ResourceContext,
  input: McpInputObject,
  existingRow: McpServerRow | null = null,
): string {
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    const slug = assertMcpSlug(input.slug);
    if (ctx.repo.resourceSlugExists(slug, existingRow ? Number(existingRow.id) : null)) {
      throw slugConflict();
    }
    return slug;
  }
  if (existingRow) return existingRow.slug;
  return generateMcpSlug({
    name: String(input?.name ?? '').trim(),
    prefix: 'mcp',
    id: nextResourceId(ctx.repo),
    exists: (candidate) => ctx.repo.resourceSlugExists(candidate),
  });
}

function createResource(
  ctx: ResourceContext,
  input: McpInputObject = {},
  publicInfo: McpPublicInfo = {},
) {
  const value = normalizeMcpServerInput({ dataDir: ctx.dataDir }, input, null, {});
  const slug = resolveSlug(ctx, input);
  const now = new Date(Number(ctx.clock())).toISOString();
  const info = ctx.repo.db
    .prepare(
      `INSERT INTO mcp_servers
        (name, slug, transport, config_cipher, host, enabled, direct_enabled,
         builtin, locked, last_check_status, last_check_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'unknown', NULL, '', ?, ?)`,
    )
    .run(
      value.name,
      slug,
      value.transport,
      ctx.crypto.encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      value.directEnabled ? 1 : 0,
      now,
      now,
    );
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  // 刚写入的行必存在；缺行属数据库异常（base 在 serializeServerView 读空行抛 TypeError，500）。
  const created = ctx.repo.getResourceRow(info.lastInsertRowid);
  if (!created) throw new TypeError('MCP 服务器写入后回读失败');
  return serializeServerView(context, created, publicInfo);
}

function updateResource(
  ctx: ResourceContext,
  id: unknown,
  input: McpInputObject = {},
  publicInfo: McpPublicInfo = {},
) {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw notFound();
  const existing = { row, config: decodeMcpConfig(ctx.crypto, row.config_cipher) };
  const value = normalizeMcpServerInput({ dataDir: ctx.dataDir }, input, existing, {});
  const slug = resolveSlug(ctx, input, row);
  const configChanged =
    value.transport !== row.transport ||
    JSON.stringify(value.config) !== JSON.stringify(existing.config);
  ctx.repo.db
    .prepare(
      `UPDATE mcp_servers
          SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?,
              enabled = ?, direct_enabled = ?, updated_at = ?
        WHERE id = ?`,
    )
    .run(
      value.name,
      slug,
      value.transport,
      ctx.crypto.encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      value.directEnabled ? 1 : 0,
      new Date(Number(ctx.clock())).toISOString(),
      Number(id),
    );
  if (configChanged) {
    ctx.repo.db
      .prepare(
        `UPDATE mcp_servers
            SET last_check_status = 'unknown', last_check_at = NULL, last_error = '',
                last_error_code = ''
          WHERE id = ?`,
      )
      .run(Number(id));
    ctx.cache.deleteToolCache('resource', Number(id));
    ctx.repo.deleteResourceToolPrefs(id);
  }
  const context = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  const updated = ctx.repo.getResourceRow(id);
  // 更新后回读；缺行属数据库异常（base 在 serializeServerView 读空行抛 TypeError，500）。
  if (!updated) throw new TypeError('MCP 服务器回读失败');
  return serializeServerView(context, updated, publicInfo);
}

function removeResource(ctx: ResourceContext, id: unknown): RemovedResource {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw notFound();
  const context: SerializeContext = { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock };
  // 删除前先做需要解密的序列化：缺 key/坏密文返回 503，数据保持不变。
  const resource = serializeServerView(context, row);
  let tokenIds: number[] = [];
  ctx.repo.transaction(() => {
    tokenIds = ctx.repo.db
      .prepare(
        `SELECT id FROM mcp_tokens
          WHERE endpoint_type = 'resource' AND endpoint_id = ? AND revoked_at IS NULL`,
      )
      .all(Number(id))
      .map((item) => Number(item.id));
    const timestamp = new Date(Number(ctx.clock())).toISOString();
    for (const tokenId of tokenIds) {
      ctx.repo.db
        .prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?')
        .run(timestamp, tokenId);
    }
    ctx.repo.deleteResourceToolPrefs(id);
    ctx.cache.deleteToolCache('resource', Number(id));
    ctx.repo.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(Number(id));
  });
  return { resource, tokenIds };
}

function assertResourceExists(ctx: ResourceContext, id: unknown): McpServerRow {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw notFound();
  return row;
}

export function createResourceService({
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
  if (!repo || !crypto || !cache) throw new Error('createResourceService 需要 repo 与 crypto');
  const ctx: ResourceContext = { repo, crypto, cache, dataDir, clock };
  return {
    create: (input: McpInputObject, publicInfo?: McpPublicInfo) =>
      createResource(ctx, input, publicInfo),
    update: (id: unknown, input: McpInputObject, publicInfo?: McpPublicInfo) =>
      updateResource(ctx, id, input, publicInfo),
    remove: (id: unknown) => removeResource(ctx, id),
    assertExists: (id: unknown) => assertResourceExists(ctx, id),
    serialize: (row: McpServerRow, info?: McpPublicInfo) =>
      serializeServerView({ repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock }, row, info),
  };
}

/** 资源服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type ResourceService = ReturnType<typeof createResourceService>;
