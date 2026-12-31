/*
 * 只读工具分发入口（Phase 1 批次 2）——唯一分发函数（T7-04 / §7 红线 1）。
 * 分发顺序（固定）：
 *   1. 能力行严格相等匹配（enabled=1 / stale=0 / risk 合法 / source ∈ 允许集合 / 只读链另限
 *      risk=read + method=GET + source='route'），再查角色工具策略交集；身份字段（method/path/
 *      operationId）只取能力行；
 *   2. 参数按能力行 input_schema 与标量强类型校验（未知键拒绝、不做类型强转）；
 *   3. 参数填充路径后做形状复核（shape_mismatch 即路径注入拒绝）；
 *   4. 进程内服务层只读调用（不注入 HTTP、不出站；signal 贯穿并在 await 后复查）；
 *   5. 白名单投影（键集合与模板逐键相等）→ 兜底复扫（键名词根 + 值样式，失败关闭）。
 * 脱敏 / 结构化复扫 / 截断 / 信封由运行时在拿到本结果之后完成。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { CAPABILITY_SOURCES } from '../declaration-constants.js';
import { TRIGGER_WRITE_TOOL_NAMES } from './trigger-write-schemas.js';
import { isTriggerRunOutputAllowed } from './output-write-schemas.js';

/**
 * T6-01（威胁 6 要素①）：来源判定唯一函数——特权上下文须正面证明
 * 「会话来源且会话非空」，其余一律按无人值守（触发器）处理。
 * 来源只取运行表行（按 context.runId 回查），不取 allowedTools / 上下文标志。
 */
function isPrivilegedRunSource(db: PlatformDatabase, context: { runId?: number }): boolean {
  const runId = context?.runId;
  if (!Number.isInteger(runId) || (runId as number) <= 0) return false;
  const row = db
    .prepare('SELECT source, conversation_id FROM ai_workbench_runs WHERE id = ?')
    .get(runId as number) as { source: string; conversation_id: number | null } | undefined;
  return row?.source === 'conversation' && row.conversation_id !== null;
}

/**
 * T6-01/02 三条判据（并存）：删除类（risk=delete）、非路由写工具（source≠route）、
 * 触发器管理四件与删除类常量（含 delete_resource 等，由名字判定覆盖注册表行）。
 * 失败类别沿用 not_in_policy（不扩事件契约枚举），照常计一次失败。
 */
function isExcludedForTriggerRun(
  toolName: string,
  capability: DispatchableRow,
  args: Record<string, unknown>,
): boolean {
  if (capability.risk === 'delete') return true;
  if (capability.source !== 'route') {
    // Phase 3 批 2（R15）：唯一放行口——create_output 且 body.type 严格为 postmortem
    // （单一判定函数与提案创建纵深共用；其余非路由写工具一律拒绝）。
    return !isTriggerRunOutputAllowed({
      toolName,
      path: capability.path,
      risk: capability.risk,
      args,
    });
  }
  if ((TRIGGER_WRITE_TOOL_NAMES as readonly string[]).includes(toolName)) return true;
  const lower = toolName.toLowerCase();
  return lower.startsWith('delete') || lower.includes('_delete');
}
import { isReadonlyListTool, isToolName, type ToolName } from './schemas.js';
import { ToolDispatchError, type ToolDispatchInput, type ToolDispatcher } from './types.js';
import {
  allowsLfAt,
  assertPathShape,
  checkEnum,
  checkInteger,
  checkProperty,
  hasControlChars,
  hasControlCharsExceptLf,
  isPlainArgs,
  parseInputSchema,
  validateArgs,
} from './validate.js';
import { projectWhitelist, scanSensitive } from './projection.js';
import { WRITE_RESULT_TEMPLATES } from './write-result-templates.js';
import type { TemplateFields } from './templates.js';
import {
  GET_AGGREGATE,
  GET_RESOURCE,
  GET_SUBSCRIPTION,
  LIST_AGGREGATES,
  LIST_HOSTS,
  LIST_MONITORS,
  LIST_SUBSCRIPTIONS,
  LIST_RESOURCES,
  VALIDATE_RESOURCE,
  RULES_AUDIT,
  LIST_TRIGGERS,
  LIST_OUTPUTS,
} from './views-config.js';
import {
  GET_ACCESS_ATTRIBUTION,
  GET_ACCESS_SUMMARY,
  GET_AI_USAGE,
  GET_TRAFFIC_STATS,
  LIST_CHECK_RUNS,
  LIST_MAINTENANCE_WINDOWS,
  LIST_STATUS_EVENTS,
  QUERY_AUDIT_LOGS,
  SEARCH_KNOWLEDGE,
} from './views-ops.js';
import { createDataExecutors, type ExecutorMap, type ToolExecutor } from './executors-data.js';
import { createOpsExecutors } from './executors-ops.js';
import { FORENSICS_TEMPLATES } from '../forensics/templates.js';
import { CONFIG_TEMPLATES } from '../forensics/config-templates.js';
import { CLIENT_TEMPLATES } from '../forensics/client-templates.js';
import { CHAOS_TEMPLATES } from '../forensics/chaos-templates.js';
import { createForensicsExecutors } from '../forensics/executors.js';
import { BUDGET_TEMPLATES } from '../budget/templates.js';
import { createBudgetExecutors } from '../budget/tools.js';
import { isAbortError, throwIfAborted } from './support.js';
import { isExternalPrefixed } from '../../../shared/external-mcp/naming.js';
import type { ToolDispatcherDeps } from './ports.js';

/** 工具 → 出参白名单模板（与 TOOL_NAMES 逐项对应，编译期校验齐全）；测试与运行时共用。 */
export const TOOL_TEMPLATES: Readonly<Record<ToolName, TemplateFields>> = Object.freeze({
  list_resources: LIST_RESOURCES,
  get_resource: GET_RESOURCE,
  validate_resource: VALIDATE_RESOURCE,
  analyze_mihomo_rules: RULES_AUDIT,
  list_aggregates: LIST_AGGREGATES,
  get_aggregate: GET_AGGREGATE,
  list_subscriptions: LIST_SUBSCRIPTIONS,
  get_subscription: GET_SUBSCRIPTION,
  list_hosts: LIST_HOSTS,
  list_monitors: LIST_MONITORS,
  get_access_summary: GET_ACCESS_SUMMARY,
  get_access_attribution: GET_ACCESS_ATTRIBUTION,
  query_audit_logs: QUERY_AUDIT_LOGS,
  get_ai_usage: GET_AI_USAGE,
  get_traffic_stats: GET_TRAFFIC_STATS,
  list_check_runs: LIST_CHECK_RUNS,
  list_status_events: LIST_STATUS_EVENTS,
  list_maintenance_windows: LIST_MAINTENANCE_WINDOWS,
  search_knowledge: SEARCH_KNOWLEDGE,
  list_triggers: LIST_TRIGGERS,
  list_outputs: LIST_OUTPUTS,
  list_notification_channels: FORENSICS_TEMPLATES.list_notification_channels,
  ...FORENSICS_TEMPLATES,
  ...CONFIG_TEMPLATES,
  ...CLIENT_TEMPLATES,
  ...CHAOS_TEMPLATES,
  ...BUDGET_TEMPLATES,
} as Readonly<Record<ToolName, TemplateFields>>);

interface CapabilityRow {
  tool_name: unknown;
  operation_id: unknown;
  method: unknown;
  path: unknown;
  description: unknown;
  input_schema: unknown;
  risk: unknown;
  elevated: unknown;
  enabled: unknown;
  stale: unknown;
  source: unknown;
  schema_hash: unknown;
}

const CAPABILITY_SQL = `SELECT tool_name, operation_id, method, path, description, input_schema, risk, elevated,
          enabled, stale, source, schema_hash
     FROM ai_workbench_capabilities WHERE tool_name = ?`;

/** 分发行视图：只读能力 + 写能力共用的身份与状态字段（批次 3 起含 elevated / schema_hash）。 */
export interface DispatchableRow {
  tool_name: string;
  operation_id: string;
  method: string;
  path: string;
  description: string;
  input_schema: string;
  risk: 'read' | 'write' | 'delete';
  elevated: number;
  source: string;
  schema_hash: string;
}

function loadCapabilityRow(db: PlatformDatabase, toolName: string): CapabilityRow {
  const row = db.prepare(CAPABILITY_SQL).get(toolName) as CapabilityRow | undefined;
  if (!row || row.tool_name !== toolName) {
    throw new ToolDispatchError('unknown_tool', '工具未注册');
  }
  // source 维度（N1）：按允许集合判定（Phase 2 批 1 起 'tool' 为第二允许值）；
  // enabled / stale / risk 校验照旧（T1-03：只放宽 source 一项）。
  if (
    Number(row.enabled) !== 1 ||
    Number(row.stale) !== 0 ||
    !CAPABILITY_SOURCES.includes(String(row.source)) ||
    !(row.risk === 'read' || row.risk === 'write' || row.risk === 'delete')
  ) {
    throw new ToolDispatchError('not_dispatchable', '工具停用或声明逾期');
  }
  return row;
}

/** 只读能力守卫：risk=read 且 method=GET 且 source=route（非路由只读行不可进只读链，T1-03-3）。 */
function assertReadable(row: CapabilityRow): void {
  // 批次 3（T-L-02）：只读链接受 route 与 tool 两来源（list_triggers 为非路由只读
  // 特例；PUT 伪方法身份同样放行）——其余来源 / 方法组合照旧拒绝。特例判定单一
  // 事实来源在 schemas.ts:isReadonlyListTool（M-6：与 conversations.ts 两处共用）。
  if (
    !isReadonlyListTool(row.tool_name, row.risk, row.source) &&
    (String(row.risk) !== 'read' || String(row.method) !== 'GET' || String(row.source) !== 'route')
  ) {
    throw new ToolDispatchError('not_dispatchable', '工具停用或声明逾期');
  }
}

function asDispatchable(row: CapabilityRow): DispatchableRow {
  return {
    tool_name: String(row.tool_name),
    operation_id: String(row.operation_id),
    method: String(row.method),
    path: String(row.path),
    description: String(row.description),
    input_schema: String(row.input_schema),
    risk: row.risk as DispatchableRow['risk'],
    elevated: Number(row.elevated) === 1 ? 1 : 0,
    source: String(row.source),
    schema_hash: String(row.schema_hash ?? ''),
  };
}

function assertInPolicy(toolName: string, allowedTools: readonly string[]): void {
  if (!allowedTools.includes(toolName)) {
    throw new ToolDispatchError('not_in_policy', '工具不在当前角色可用范围内');
  }
}

function runExecutor(
  executor: ToolExecutor,
  input: ToolDispatchInput,
  args: Record<string, unknown>,
): Promise<unknown> {
  return (async () => {
    throwIfAborted(input.signal);
    const raw = await Promise.resolve(executor(args, input.signal, input.context));
    throwIfAborted(input.signal);
    return raw;
  })();
}

export interface WriteToolPort {
  /** 写 / 删除能力只走提案路径：创建提案草稿（预演通过即落库），绝无执行入口（T11-01）。 */
  createProposal(input: {
    toolName: string;
    capability: {
      risk: 'write' | 'delete';
      elevated: number;
      schema_hash: string;
      method: string;
      path: string;
      operation_id: string;
    };
    args: Record<string, unknown>;
    /** 运行上下文：runId/actor 进提案溯源；conversationId 落库会话归属（复验轮 ①）。 */
    runContext: { runId: number; actor: string; conversationId?: number };
    origin?: { seq: number; objectTypes?: string[] };
    /** 该角色实际可用工具（计划步骤门禁三重复核；非计划工具忽略）。 */
    allowedTools: readonly string[];
  }): Promise<unknown>;
}

function attachKnowledgeSearch(
  executors: ExecutorMap,
  search: ((query: string) => unknown) | undefined,
): void {
  if (search) executors.search_knowledge = (args) => search(String(args.q ?? ''));
}

function buildToolExecutors(deps: ToolDispatcherDeps, clock: () => number): ExecutorMap {
  const executors: ExecutorMap = {
    ...createDataExecutors(deps.db, {
      aggregates: deps.aggregates,
      hosts: deps.hosts,
      monitors: deps.monitors,
    }),
    ...createOpsExecutors(deps.db, clock, {
      logs: deps.logs,
      traffic: deps.traffic,
      checkRuns: deps.checkRuns,
    }),
    ...createForensicsExecutors(deps.db, clock, deps),
    ...createBudgetExecutors(deps.db, clock),
  };
  attachKnowledgeSearch(executors, deps.knowledgeSearch);
  return executors;
}

function externalDispatchOf(
  deps: ToolDispatcherDeps,
  input: ToolDispatchInput,
): Promise<unknown> | null {
  if (!isExternalPrefixed(input.toolName)) return null;
  if (!deps.externalMcp) {
    throw new ToolDispatchError('not_in_policy', '工具不在当前角色可用范围内');
  }
  return deps.externalMcp.dispatch(input);
}

export function createToolDispatcher(deps: ToolDispatcherDeps): ToolDispatcher {
  const clock = deps.clock ?? Date.now;
  const executors = buildToolExecutors(deps, clock);
  const writePort: WriteToolPort | null = deps.writeTools ?? null;
  return async (input: ToolDispatchInput) => {
    const external = externalDispatchOf(deps, input);
    if (external !== null) return external;
    const row = loadCapabilityRow(deps.db, input.toolName);
    // T6-01：强制点先于 assertInPolicy 与读 / 写分发——触发器（无人值守）来源按三条判据拒绝。
    if (!isPrivilegedRunSource(deps.db, input.context)) {
      const candidate = asDispatchable(row);
      if (isExcludedForTriggerRun(input.toolName, candidate, input.args)) {
        throw new ToolDispatchError('not_in_policy', '无人值守运行不可调用该工具');
      }
    }
    assertInPolicy(input.toolName, input.allowedTools);
    const capability = asDispatchable(row);
    // 写 / 删除能力只走提案路径（T11-01-2）：执行器拿不到任何执行入口；未接提案端口即失败关闭。
    if (capability.risk !== 'read') {
      if (!writePort) throw new ToolDispatchError('not_dispatchable', '写能力未启用');
      const args = validateWriteArgs(
        String(row.input_schema ?? '{}'),
        input.args,
        String(row.path ?? ''),
        input.toolName,
      );
      assertPathShape(String(row.path ?? ''), args);
      const raw = await writePort.createProposal({
        toolName: input.toolName,
        capability: {
          risk: capability.risk === 'delete' ? 'delete' : 'write',
          elevated: capability.elevated,
          schema_hash: capability.schema_hash,
          method: capability.method,
          path: capability.path,
          operation_id: capability.operation_id,
        },
        args,
        runContext: input.context,
        origin: input.origin,
        allowedTools: input.allowedTools,
      });
      return finishWriteResult(input.toolName, raw);
    }
    assertReadable(row);
    return dispatchTool(deps.db, executors, input, capability);
  };
}

/**
 * 写 / 删除入参校验（T12-02，返工 B-1）：按能力 inputSchema 的 properties 全量封闭校验——
 * required 必带、未知键拒绝、不做类型强转；路径参数用标量强类型（禁字符集，T7-03 回归），
 * `body` 走递归对象校验，其余顶层字段（enabled / expectedRevision 等）按各自声明类型校验
 * 并原样进入归一化参数（执行时参数必须等于落库 payload）。
 */
export function validateWriteArgs(
  inputSchemaJson: string,
  args: Record<string, unknown>,
  path: string,
  toolName: string,
): Record<string, unknown> {
  const schema = parseInputSchema(inputSchemaJson);
  const properties = isPlainArgs(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const pathKeys = new Set(Object.keys(properties).filter((key) => path.includes(`:${key}`)));
  for (const key of required) {
    if (!(key in args)) throw new ToolDispatchError('invalid_args', `缺少必填参数 ${key}`);
  }
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(args)) {
    const propertySchema = properties[key];
    if (!isPlainArgs(propertySchema))
      throw new ToolDispatchError('invalid_args', `未知参数 ${key}`);
    if (key === 'body') {
      normalized.body = validateBodyObject(propertySchema, args.body, toolName, 'body');
      continue;
    }
    if (pathKeys.has(key)) {
      // 路径参数：标量强类型 + 禁字符集（T7-03 回归，不放宽）。
      normalized[key] = checkProperty(propertySchema, args[key], key);
      continue;
    }
    // 其余顶层字段（enabled / expectedRevision 等）：按声明类型校验后保留（B-1）。
    normalized[key] = checkWriteTopLevel(propertySchema, args[key], key);
  }
  return normalized;
}

/** 顶层非路径字段校验：布尔 / 整数 / 枚举严格类型；字符串只拒控制字符（非路径，不适用禁字符集）。 */
function checkWriteTopLevel(schema: Record<string, unknown>, value: unknown, key: string): unknown {
  if (Array.isArray(schema.enum)) return checkEnum(schema, value, key);
  const type = schema.type;
  if (type === 'boolean') {
    if (typeof value !== 'boolean')
      throw new ToolDispatchError('invalid_args', `参数 ${key} 必须是布尔`);
    return value;
  }
  if (type === 'integer') return checkInteger(schema, value, key);
  if (type === 'string') {
    if (typeof value !== 'string')
      throw new ToolDispatchError('invalid_args', `参数 ${key} 必须是字符串`);
    if (hasControlChars(value))
      throw new ToolDispatchError('invalid_args', `参数 ${key} 含控制字符`);
    const maxLength = Number(schema.maxLength);
    if (Number.isFinite(maxLength) && maxLength > 0 && value.length > maxLength) {
      throw new ToolDispatchError('invalid_args', `参数 ${key} 超过长度上限`);
    }
    return value;
  }
  throw new ToolDispatchError('invalid_args', `参数 ${key} 的声明类型不受支持`);
}

/** 请求体对象校验：逐层封闭、required、逐属性类型（boolean/object/array/integer/string 长文本）。 */
function validateBodyObject(
  schema: Record<string, unknown>,
  value: unknown,
  toolName: string,
  fieldPath: string,
): Record<string, unknown> {
  if (!isPlainArgs(value)) throw new ToolDispatchError('invalid_args', '请求体必须是对象');
  const properties = isPlainArgs(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (!(key in value)) throw new ToolDispatchError('invalid_args', `缺少必填字段 ${key}`);
  }
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const propertySchema = properties[key];
    if (!isPlainArgs(propertySchema))
      throw new ToolDispatchError('invalid_args', `未知字段 ${key}`);
    normalized[key] = checkBodyProperty(
      propertySchema,
      value[key],
      key,
      toolName,
      `${fieldPath}.${key}`,
    );
  }
  return normalized;
}

function checkBodyProperty(
  schema: Record<string, unknown>,
  value: unknown,
  key: string,
  toolName: string,
  fieldPath: string,
): unknown {
  if (Array.isArray(schema.enum)) return checkEnum(schema, value, key);
  const type = schema.type;
  if (type === 'boolean') {
    if (typeof value !== 'boolean')
      throw new ToolDispatchError('invalid_args', `字段 ${key} 必须是布尔`);
    return value;
  }
  if (type === 'integer') return checkInteger(schema, value, key);
  if (type === 'string') {
    if (typeof value !== 'string')
      throw new ToolDispatchError('invalid_args', `字段 ${key} 必须是字符串`);
    // 长文本只拒控制字符并限长（路径参数规则不放宽——请求体允许 / 与空格，T12-02-1）。
    // N1（Phase 3 批 1）：以「工具名 + 点分字段路径」显式允许清单表达换行放行（仅
    // create_output / update_output 的 body.definition.markdown）；hasControlChars 本体不变。
    const allowLf = allowsLfAt(toolName, fieldPath);
    if (allowLf ? hasControlCharsExceptLf(value) : hasControlChars(value))
      throw new ToolDispatchError('invalid_args', `字段 ${key} 含控制字符`);
    const max = Number(schema.maxLength);
    if (Number.isFinite(max) && max > 0 && value.length > max) {
      throw new ToolDispatchError('invalid_args', `字段 ${key} 超过长度上限`);
    }
    return value;
  }
  if (type === 'object') {
    if (schema.additionalProperties === false || isPlainArgs(schema.properties)) {
      return validateBodyObject(schema, value, toolName, fieldPath);
    }
    if (isPlainArgs(value)) return value;
    throw new ToolDispatchError('invalid_args', `字段 ${key} 必须是对象`);
  }
  if (type === 'array') {
    if (!Array.isArray(value))
      throw new ToolDispatchError('invalid_args', `字段 ${key} 必须是数组`);
    const items = isPlainArgs(schema.items) ? schema.items : null;
    return value.map((item, index) =>
      items
        ? checkBodyProperty(items, item, `${key}[${index}]`, toolName, `${fieldPath}[${index}]`)
        : item,
    );
  }
  throw new ToolDispatchError('invalid_args', `字段 ${key} 的声明类型不受支持`);
}

async function dispatchTool(
  db: PlatformDatabase,
  executors: ExecutorMap,
  input: ToolDispatchInput,
  capability: DispatchableRow,
): Promise<unknown> {
  void db;
  void capability;
  if (!isToolName(input.toolName)) {
    throw new ToolDispatchError('unknown_tool', '工具未注册');
  }
  const toolName: ToolName = input.toolName;
  const executor = executors[toolName];
  if (!executor) throw new ToolDispatchError('not_dispatchable', '工具没有只读执行器');
  const schema = parseInputSchema(capability.input_schema);
  const args = validateArgs(schema, input.args);
  assertPathShape(capability.path, args);
  const raw = await runExecutor(executor, input, args).catch((error: unknown) => {
    if (isAbortError(error) || error instanceof ToolDispatchError) throw error;
    throw new ToolDispatchError('execution_failed', '工具执行出错');
  });
  return finishToolResult(toolName, raw);
}

function finishToolResult(toolName: ToolName, raw: unknown): unknown {
  const projected = projectWhitelist(TOOL_TEMPLATES[toolName], raw);
  const skipContent = toolName === 'get_resource';
  const hits = scanSensitive(projected, {
    skipValuePaths: skipContent ? (path) => path === 'content' : undefined,
  });
  if (hits.length > 0) {
    throw new ToolDispatchError('closed', '结果未通过安全复扫');
  }
  return projected;
}

/** 写路径结果投影段（Phase 4 批 6）：新写工具经白名单投影 + 敏感复扫后交付模型；既有工具原样返回。 */
function finishWriteResult(toolName: string, raw: unknown): unknown {
  const template = WRITE_RESULT_TEMPLATES[toolName];
  if (!template) return raw;
  const projected = projectWhitelist(template, raw);
  if (scanSensitive(projected).length > 0) {
    throw new ToolDispatchError('closed', '结果未通过安全复扫');
  }
  return projected;
}
