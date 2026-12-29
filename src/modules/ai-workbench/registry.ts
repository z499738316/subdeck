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
import { CAPABILITY_SOURCES } from './declaration-constants.js';
import { isReadonlyListTool } from './tools/schemas.js';

/** 能力表名（迁移 016）。 */
export const CAPABILITY_TABLE = 'ai_workbench_capabilities';

/** 待落库的一条声明派生记录（由 composition 从路由声明 + 契约反查 / 非路由常量构造）。 */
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
  /** 声明来源（结构位置推导）：'route' 路由承载 / 'tool' 非路由写提案工具（Phase 2 批 1）。 */
  source: string;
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
    `SELECT id, schema_hash, source FROM ${CAPABILITY_TABLE} WHERE operation_id = ?`,
  );
  const existing = selectByOperation.get(item.operationId) as
    { id: number; schema_hash: string; source: string } | undefined;
  if (existing) {
    // 身份与来源绑定（T1-02 防护 2）：operation_id 命中已有行但来源不同 → 拒绝，
    // 不得跨源改写（防止覆盖路由能力行并继承其管理员启用态）。
    if (String(existing.source) !== item.source) {
      throw new Error(
        `能力声明跨源冲突：operationId「${item.operationId}」已有来源「${String(existing.source)}」的行，拒绝以来源「${item.source}」改写`,
      );
    }
    updateExistingCapability(db, item, existing, now, counters);
    return;
  }
  // 写 / 删除能力首次落库默认停用（fail-closed）：仅由能力覆盖入口显式开启，
  // 开启时指定可达角色（role_visibility，默认空 = 无角色可达）；只读能力维持启用。
  // 批次 3 特例（T-L-01）+ Phase 3 批 1 泛化：非路由只读列表特例集合（list_triggers /
  // list_outputs，经 schemas.ts:isReadonlyListTool 单一判定）亦默认停用——暴露面不得在
  // 管理员未授权下自动扩大（01 §7.1「默认停用」、§9.5「启用…并指定可用角色」）。
  const initialEnabled =
    item.risk === 'read' && !isReadonlyListTool(item.toolName, item.risk, item.source) ? 1 : 0;
  db.prepare(
    `INSERT INTO ${CAPABILITY_TABLE}
      (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
       enabled, description_override, role_visibility, source, schema_hash, stale,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', ?, ?, 0, ?, ?)`,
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
    item.source,
    item.schemaHash,
    now,
    now,
  );
  counters.inserted += 1;
}

/**
 * 声明移除：行保留、置 stale，不物理删除（覆盖列不动）。
 * 逾期按来源分别计算（T1-04 防护 1）：每个来源取该来源的声明集合，
 * 该来源中不在集合内的行置 stale=1；来源清单为空时整源置 stale（分支都覆盖）。
 */
function markRemovedStale(
  db: PlatformDatabase,
  declared: readonly DeclaredCapability[],
  now: number,
): number {
  // 每个允许来源都参与逾期计算（来源清单为空的分支同样覆盖，T1-04）。
  const sources = [...CAPABILITY_SOURCES].sort();
  let staled = 0;
  for (const source of sources) {
    const scoped = declared.filter((item) => item.source === source);
    if (scoped.length === 0) {
      const staleAll = db.prepare(
        `UPDATE ${CAPABILITY_TABLE} SET stale = 1, updated_at = ?
         WHERE source = ? AND stale = 0`,
      );
      staled += rowChanges(staleAll.run(now, source) as { changes?: number | bigint });
      continue;
    }
    const placeholders = scoped.map(() => '?').join(', ');
    const staleMissing = db.prepare(
      `UPDATE ${CAPABILITY_TABLE} SET stale = 1, updated_at = ?
       WHERE source = ? AND stale = 0 AND operation_id NOT IN (${placeholders})`,
    );
    staled += rowChanges(
      staleMissing.run(now, source, ...scoped.map((item) => item.operationId)) as {
        changes?: number | bigint;
      },
    );
  }
  return staled;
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
