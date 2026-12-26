/*
 * AI 工作台能力注册表（Phase 1 批次 1）：启动扫描把路由 AI 声明落库
 * `ai_workbench_capabilities`（迁移 016）。
 *
 * 语义（安全 prep T3-04 / 01 AC-03）：
 * - 先全量校验（composition 层调用 rules.validateRouteManifestAiExposure），
 *   全部通过后才在单一事务内写入；启动失败时能力表与启动前逐字节一致。
 * - upsert 只更新声明派生列，绝不触碰管理员覆盖列
 *   （enabled / description_override / role_visibility）。
 * - 声明变更与移除只置 stale = 1，不物理删除（stale 清除路径属端点 22 批次，K4）。
 * - 身份键为 operation_id（契约操作，稳定）；schema_hash 变化 = 声明变更。
 * - 本批不提供「按 tool_name 取可调用能力」的查询函数（批次 2 运行时按
 *   stale=0 AND enabled=1 过滤自行实现，避免绕过 M5）。
 *
 * 本模块不 import http/Fastify；db 以 PlatformDatabase seam 注入。
 */
import crypto from 'node:crypto';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';
import type { AiCapabilityDeclaration, AiCapabilityRisk } from './rules.js';

/** 能力表名（迁移 016）。 */
export const CAPABILITY_TABLE = 'ai_workbench_capabilities';

/** 待落库的一条声明派生记录（由 composition 从路由声明 + 契约反查构造）。 */
export interface DeclaredCapability {
  toolName: string;
  operationId: string;
  method: string;
  path: string;
  description: string;
  /** JSON 序列化后的入参 schema（声明对象原样序列化，无环境派生值）。 */
  inputSchemaJson: string;
  risk: AiCapabilityRisk;
  elevated: boolean;
  schemaHash: string;
}

/** 扫描写入结果（只输出计数摘要，不回显声明内容）。 */
export interface CapabilitySyncResult {
  inserted: number;
  updated: number;
  unchanged: number;
  staled: number;
}

/** schema_hash 口径：声明派生字段（tool/description/risk/elevated/inputSchema）的
 * 规范化 JSON（键排序）SHA-256；不含 method/path/operationId 等身份字段。
 * inputSchema 缺省时按空封闭对象参与哈希，与落库 JSON 同一默认。 */
export const EMPTY_CLOSED_OBJECT_SCHEMA: Record<string, unknown> = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {},
});

export function canonicalInputSchema(schema: unknown): Record<string, unknown> {
  return schema && typeof schema === 'object' && !Array.isArray(schema)
    ? (schema as Record<string, unknown>)
    : { ...EMPTY_CLOSED_OBJECT_SCHEMA };
}

export function capabilitySchemaHash(declaration: AiCapabilityDeclaration): string {
  const canonical = {
    description: declaration.description,
    elevated: declaration.elevated === true,
    inputSchema: canonicalInputSchema(declaration.inputSchema),
    risk: declaration.risk,
    tool: declaration.tool,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function rowChanges(result: { changes?: number | bigint }): number {
  return typeof result.changes === 'bigint' ? Number(result.changes) : Number(result.changes ?? 0);
}

/** upsert 单条声明：派生列按 schema_hash 变化更新，覆盖列绝不触碰。 */
/** 已存在行：声明哈希变化才更新派生列并置 stale（覆盖列不动）。 */
function updateExistingCapability(
  db: PlatformDatabase,
  item: DeclaredCapability,
  existing: { id: number; schema_hash: string },
  now: number,
  counters: { inserted: number; updated: number; unchanged: number },
): void {
  if (existing.schema_hash === item.schemaHash) {
    counters.unchanged += 1;
    return;
  }
  db.prepare(
    `UPDATE ${CAPABILITY_TABLE}
     SET tool_name = ?, method = ?, path = ?, description = ?, input_schema = ?,
         risk = ?, elevated = ?, schema_hash = ?, stale = 1, updated_at = ?
     WHERE id = ?`,
  ).run(
    item.toolName,
    item.method,
    item.path,
    item.description,
    item.inputSchemaJson,
    item.risk,
    item.elevated ? 1 : 0,
    item.schemaHash,
    now,
    existing.id,
  );
  counters.updated += 1;
}

function upsertDeclared(
  db: PlatformDatabase,
  item: DeclaredCapability,
  now: number,
  counters: { inserted: number; updated: number; unchanged: number },
): void {
  const selectByOperation = db.prepare(
    `SELECT id, schema_hash FROM ${CAPABILITY_TABLE} WHERE operation_id = ?`,
  );
  const existing = selectByOperation.get(item.operationId) as
    { id: number; schema_hash: string } | undefined;
  if (existing) {
    updateExistingCapability(db, item, existing, now, counters);
    return;
  }
  // 写 / 删除能力首次落库默认停用（fail-closed）：仅由能力覆盖入口显式开启，
  // 开启时指定可达角色（role_visibility，默认空 = 无角色可达）；只读能力维持启用。
  const initialEnabled = item.risk === 'read' ? 1 : 0;
  db.prepare(
    `INSERT INTO ${CAPABILITY_TABLE}
      (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
       enabled, description_override, role_visibility, source, schema_hash, stale,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', 'route', ?, 0, ?, ?)`,
  ).run(
    item.toolName,
    item.operationId,
    item.method,
    item.path,
    item.description,
    item.inputSchemaJson,
    item.risk,
    item.elevated ? 1 : 0,
    initialEnabled,
    item.schemaHash,
    now,
    now,
  );
  counters.inserted += 1;
}

/** 声明移除：行保留、置 stale，不物理删除（覆盖列不动）。 */
function markRemovedStale(
  db: PlatformDatabase,
  declared: readonly DeclaredCapability[],
  now: number,
): number {
  if (declared.length === 0) {
    const staleAll = db.prepare(
      `UPDATE ${CAPABILITY_TABLE} SET stale = 1, updated_at = ?
       WHERE source = 'route' AND stale = 0`,
    );
    return rowChanges(staleAll.run(now) as { changes?: number | bigint });
  }
  const placeholders = declared.map(() => '?').join(', ');
  const staleMissing = db.prepare(
    `UPDATE ${CAPABILITY_TABLE} SET stale = 1, updated_at = ?
     WHERE source = 'route' AND stale = 0 AND operation_id NOT IN (${placeholders})`,
  );
  return rowChanges(
    staleMissing.run(now, ...declared.map((item) => item.operationId)) as {
      changes?: number | bigint;
    },
  );
}

/**
 * 同步能力注册表。必须在路由全部注册完成且全量校验通过后调用；
 * 调用方负责事务前的校验，本函数保证写入的原子性。
 */
export function syncCapabilityRegistry(
  db: PlatformDatabase,
  declared: readonly DeclaredCapability[],
  now: number,
): CapabilitySyncResult {
  const counters = { inserted: 0, updated: 0, unchanged: 0 };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of declared) upsertDeclared(db, item, now, counters);
    const staled = markRemovedStale(db, declared, now);
    db.exec('COMMIT');
    return { ...counters, staled };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务可能已随错误自动回滚 */
    }
    throw err;
  }
}

/**
 * 管理只读投影（批次 4 起 含管理员覆盖列 descriptionOverride/roleVisibility；
 * 仍不含 schema_hash）。覆盖列默认口径：
 * - descriptionOverride：null = 未覆盖，模型描述取声明 description；
 * - roleVisibility：数组 = 可达角色名（写/删除能力空数组 = 无角色可达，默认 fail-closed）。
 */
export interface CapabilityRowView {
  toolName: string;
  operationId: string;
  method: string;
  path: string;
  description: string;
  descriptionOverride: string | null;
  risk: string;
  elevated: boolean;
  enabled: boolean;
  stale: boolean;
  source: string;
  roleVisibility: string[];
  updatedAt: number;
}

/** role_visibility 落库 JSON 解析（批次 3 覆盖写入同一格式）：非字符串数组按 [] 处理。 */
function parseRoleVisibility(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
  } catch {
    return [];
  }
}

/** 管理只读查询：显式投影，按工具名排序；不做任何过滤参数（本批无查询参数）。 */
export function listCapabilityRows(db: PlatformDatabase): CapabilityRowView[] {
  const rows = db
    .prepare(
      `SELECT tool_name, operation_id, method, path, description, description_override,
              risk, elevated, enabled, stale, source, role_visibility, updated_at
       FROM ${CAPABILITY_TABLE}
       ORDER BY tool_name`,
    )
    .all() as SqlRow[];
  return rows.map((row) => ({
    toolName: String(row.tool_name),
    operationId: String(row.operation_id),
    method: String(row.method),
    path: String(row.path),
    description: String(row.description),
    descriptionOverride:
      row.description_override === null || row.description_override === undefined
        ? null
        : String(row.description_override),
    risk: String(row.risk),
    elevated: Number(row.elevated) === 1,
    enabled: Number(row.enabled) === 1,
    stale: Number(row.stale) === 1,
    source: String(row.source),
    roleVisibility: parseRoleVisibility(row.role_visibility),
    updatedAt: Number(row.updated_at),
  }));
}
