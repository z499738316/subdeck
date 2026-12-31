/*
 * AI 暴露声明常量与声明对象校验（批次 3 从 rules.ts 拆出，满足文件行数上限）：
 * A8 四段清单（敏感首段 / 子串 / 凭据写操作）、声明键白名单、
 * 能力声明对象字段检查（A3–A10 + MIN-1 嵌套描述卫生 + 地址样式批次 3 扩展）。
 * 门禁与启动校验仍经 rules.ts 的单一入口调用本模块。
 */
import { AI_TOOL_NAME_PATTERN, AI_CAPABILITY_RISKS } from './declaration-constants.js';
import { isCookieOnlyRoute, isReadonlyDeniedRoute } from '../auth/pat/policy.js';
import { isReadonlyListTool as isReadonlyListToolIdentity } from './tools/schemas.js';
import { validateAiReason, validateInputSchema } from './schema-rules.js';

/** 敏感首段（A8-b）：整面不宜暴露给模型的前缀。 */
export const SENSITIVE_FIRST_SEGMENTS: readonly string[] = Object.freeze([
  'auth',
  'settings',
  'extensions',
  'mcp',
  'notification-channels',
  'notification-deliveries',
  'ai-workbench',
]);

/**
 * 敏感子串（A8-c，「含」匹配）：对去掉 `/api/v1` 前缀后的路径做子串匹配，
 * 不要求前后斜杠——`keys` 同时覆盖 `/keys` 与 `/ai-upstream-keys`
 * （后者请求体含上游 API Key 明文）。
 */
export const SENSITIVE_PATH_SUBSTRINGS: readonly string[] = Object.freeze([
  'secrets',
  'reveal',
  'tokens',
  'keys',
  'actions/test',
  'actions/check',
  'install-',
  'rotate',
]);

/**
 * 工作台前缀内的能力声明例外（批次 3 助理裁决 2，逐条精确匹配，不设通配）：
 * 只有知识检索只读接口挂在工作台前缀下并声明为只读能力；其余工作台前缀路径仍属敏感面（A8-b）。
 */
export const AI_WORKBENCH_CAPABILITY_EXCEPTIONS: readonly Readonly<{
  method: string;
  path: string;
  tool: string;
}>[] = Object.freeze([
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/knowledge/search',
    tool: 'search_knowledge',
  }),
  // Phase 3 批次 2：7 条取证 / 诊断只读路由（逐条精确三元组，不设通配；全部 GET + read）。
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/diagnose',
    tool: 'diagnose_issue',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/access-errors',
    tool: 'get_access_errors',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/subscription-checks',
    tool: 'get_subscription_checks',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/ai-failures',
    tool: 'get_ai_failure_timeline',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/mcp-checks',
    tool: 'get_mcp_check_status',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/object-history',
    tool: 'get_object_history',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/status-event',
    tool: 'get_status_event',
  }),
  // Phase 4 批 1：配置时光机与影响分析 3 条只读路由（逐条精确三元组；GET + read）。
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/config-changes',
    tool: 'get_config_changes',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/config-diff',
    tool: 'diff_config_version',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/config-impact',
    tool: 'analyze_config_impact',
  }),
  // Phase 4 批 2：虚拟客户端模拟器 5 条只读路由（逐条精确三元组；GET + read）。
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-mihomo',
    tool: 'simulate_mihomo_client',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-tvbox',
    tool: 'simulate_tvbox_client',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-legado',
    tool: 'simulate_legado_client',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-ai-gateway',
    tool: 'simulate_ai_gateway_client',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-mcp',
    tool: 'simulate_mcp_client',
  }),
  // Phase 4 批 3：混沌自检 3 条只读路由（逐条精确三元组；GET + read）。
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/chaos-subscription',
    tool: 'drill_subscription_fallback',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/chaos-ai-failover',
    tool: 'drill_ai_failover',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/chaos-notification-retry',
    tool: 'drill_notification_retry',
  }),
  // Phase 4 批 4：AI 预算管家 3 条只读路由（逐条精确三元组；GET + read）。
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/ai-usage-analysis',
    tool: 'analyze_ai_usage',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/ai-spend-anomaly',
    tool: 'detect_ai_spend_anomaly',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/ai-budget-status',
    tool: 'get_ai_budget_status',
  }),
  // Phase 4 批 6：通知渠道只读窄投影（例外第 23 条；GET + read）。
  Object.freeze({
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/notification-channels',
    tool: 'list_notification_channels',
  }),
]);

export function isAiWorkbenchCapabilityException(
  method: string,
  path: string,
  tool: unknown,
): boolean {
  return AI_WORKBENCH_CAPABILITY_EXCEPTIONS.some(
    (item) => item.method === method && item.path === path && item.tool === tool,
  );
}

/**
 * A8-d：已知「请求体可写凭据」的写操作（路径形状无法表达，按方法 + 路径形状逐条登记）。
 * 登记即默认不暴露；新增须随评审同步，不设通配。
 */
export const CREDENTIAL_WRITING_OPERATIONS: readonly Readonly<Record<string, string>>[] =
  Object.freeze([
    Object.freeze({ method: 'POST', path: '/api/v1/aggregates' }),
    Object.freeze({ method: 'PUT', path: '/api/v1/aggregates/:id' }),
  ]);

/**
 * 地址样式（嵌套描述卫生，批次 3）：http(s) URL、IPv4、绝对路径——描述不得携带可寻址信息。
 * IPv4 用逐段数字判定避免误伤版本号；绝对路径按「/api、/data 等敏感前缀」识别。
 */
const DESCRIPTION_ADDRESS_PATTERN =
  /https?:\/\/|(?:^|[^\w.])\d{1,3}(?:\.\d{1,3}){3}(?:[^\w.]|$)|\/(?:api|data|root|home|opt|var|etc|usr|tmp)\//i;

export function descriptionAddressPattern(text: string): boolean {
  return DESCRIPTION_ADDRESS_PATTERN.test(text);
}

/** Fastify 路由 URL 的正则约束剥离（`:id(^[0-9]$)` → `:id`），与契约 registry 同形。 */
/** 与 auth/pat/policy.routeShape 的归一互补：只剥正则约束、保留参数名（能力行 path 列形状）。 */
export function stripRouteConstraints(url: string): string {
  return url.replace(/:([A-Za-z0-9_]+)(\([^)]*\))?/g, ':$1');
}

/** OpenAPI 路径（`{id}`）折叠为 PAT 策略形状（`:param`），供 A8-a 判定传入。 */
export function openApiPathShape(path: string): string {
  return path.replace(/\{[A-Za-z0-9_]+\}/g, ':param');
}

/** 首段提取：去掉 `/api/v1/` 前缀后的第一段。 */
export function firstSegment(path: string): string {
  return pathWithoutApiPrefix(path).split('/').filter(Boolean)[0] ?? '';
}

/** 去掉 `/api/v1` 前缀后的路径（A8-c 子串判定输入）。 */
export function pathWithoutApiPrefix(path: string): string {
  return path.startsWith('/api/v1/') ? path.slice('/api/v1'.length) : path;
}

/** A8-a：能力声明落在 PAT Cookie-only / 只读拒绝面（形状归一与 PAT 策略同法）。 */
export function isPatRestrictedShape(method: string, path: string): boolean {
  const shape = openApiPathShape(path);
  return isReadonlyDeniedRoute(shape, method) || isCookieOnlyRoute(shape, method);
}

/** A8-b：首段属敏感面时返回该首段。 */
export function sensitiveSegmentOf(path: string): string | undefined {
  const segment = firstSegment(path);
  return SENSITIVE_FIRST_SEGMENTS.includes(segment) ? segment : undefined;
}

/** A8-c：路径含敏感子串时返回命中片段。 */
export function sensitiveSubstringOf(path: string): string | undefined {
  const tail = pathWithoutApiPrefix(path);
  return SENSITIVE_PATH_SUBSTRINGS.find((needle: string) => tail.includes(needle));
}

export type AiCapabilityRisk = 'read' | 'write' | 'delete';

export interface AiCapabilityDeclaration {
  tool: string;
  description: string;
  risk: (typeof AI_CAPABILITY_RISKS)[number];
  elevated?: boolean;
  inputSchema?: Record<string, unknown>;
}

/** 路由 AI 暴露声明：能力对象或严格布尔 false。 */
export type AiExposureDeclaration = AiCapabilityDeclaration | false;

/** 门禁视角的操作上下文（来自 openapi 操作）。 */
export interface AiExposureOperation {
  method: string;
  path: string;
  ai?: unknown;
  aiReason?: unknown;
}

/** 启动校验视角的路由清单条目（来自 routeManifest 的结构化投影）。 */
export interface AiManifestEntry {
  url: string;
  methods: readonly unknown[];
  config?: unknown;
}

/** operationId 反查结果：`undefined` 表示该路由不在契约 registry 内。 */
export type OperationIdResolver = (method: string, path: string) => string | undefined;

const DECLARATION_KEYS: ReadonlySet<string> = new Set([
  'tool',
  'description',
  'risk',
  'elevated',
  'inputSchema',
]);

export function isCredentialWritingOperation(method: string, path: string): boolean {
  const shape = stripRouteConstraints(path).replace(/:[A-Za-z0-9_]+/g, ':param');
  return CREDENTIAL_WRITING_OPERATIONS.some(
    (item) => item.method === method && item.path.replace(/:[A-Za-z0-9_]+/g, ':param') === shape,
  );
}

export function unknownDeclarationKeys(ai: Record<string, unknown>): string[] {
  return Object.keys(ai).filter((key) => !DECLARATION_KEYS.has(key));
}

/**
 * 非路由能力声明条目（Phase 2 批次 1，N1）：无路由承载、只经提案执行链调用服务层的
 * 写提案工具声明。operationId 用 aiWorkbenchTrigger* 固定前缀；path 用固定非 URL 语法
 * （不以 `/` 开头，不可能是 HTTP 路由）。
 */
export interface NonRouteCapabilityInput {
  operationId: string;
  method: string;
  path: string;
  ai: unknown;
  aiReason?: unknown;
}

/**
 * 单条非路由声明校验（T1-01 / T1-03）：与路由声明共用同一 validateCapabilityDeclaration
 * （不得为非路由另写一套规则），叠加非路由专属规则——
 * 只接受 write / delete（只读链保持只认路由声明）；伪方法不得为 GET / HEAD；
 * path 不得以 `/` 开头；声明对象出现 source 键由 unknownDeclarationKeys 拒绝
 * （source 由结构位置推导，不由声明自填）。
 */
export function validateNonRouteCapabilityEntry(entry: NonRouteCapabilityInput): string[] {
  const errors: string[] = [];
  const push = (message: string): void => {
    errors.push(violationOf(entry.method, entry.path, message));
  };
  if (!isPlainObjectOf(entry.ai)) {
    push('非路由能力声明必须是对象');
    return errors;
  }
  validateCapabilityDeclaration(
    entry.ai as Record<string, unknown>,
    entry.method,
    entry.path,
    push,
    'tool',
  );
  const risk = (entry.ai as Record<string, unknown>).risk;
  // 批次 3（N2 / T-L-01）+ Phase 3 批 1：只读工具 list_triggers / list_outputs 为非路由
  // 声明特例集合（进程内只读投影，无人值守排除 + 默认停用 + 指定角色）——其余只读仍拒。
  // 特例判定单一事实来源在 schemas.ts:isReadonlyListTool（声明的来源恒 'tool'）。
  const isReadonlyListTool = isReadonlyListToolIdentity(
    (entry.ai as Record<string, unknown>).tool,
    risk,
    'tool',
  );
  if (risk === 'read' && !isReadonlyListTool) {
    push('非路由声明只接受 write 或 delete（只读链保持只认路由声明；只读列表特例集合除外）');
  }
  if (entry.method === 'GET' || entry.method === 'HEAD') {
    if (!isReadonlyListTool) {
      push(
        '非路由声明的伪方法不得为 GET 或 HEAD（取值与动作对应：创建 POST、修改与启停 PUT、删除 DELETE）',
      );
    }
  }
  if (typeof entry.path === 'string' && entry.path.startsWith('/')) {
    push('非路由声明的 path 不得以 / 开头（非路由条目不是 HTTP 路由）');
  }
  for (const message of validateAiReason(entry.aiReason))
    push(`config.aiReason ${message.replace('config.aiReason ', '')}`);
  return errors;
}

export function methodRiskMismatch(method: string, risk: string): boolean {
  if (method === 'GET' || method === 'HEAD') return risk !== 'read';
  if (method === 'DELETE') return risk !== 'delete';
  return risk === 'read';
}

/** 违规消息组装（rules.ts 的 violation 的实现主体，拆分时一并落位）。 */
export function violationOf(method: string, path: string, message: string): string {
  return `${method} ${path}：${message}`;
}

/** 去空白后的长度（rules.ts 的 trimLength）。 */
export function trimLengthOf(value: unknown): number {
  return typeof value === 'string' ? value.trim().length : 0;
}

/** 普通对象判定（rules.ts 的 isPlainObject）。 */
export function isPlainObjectOf(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** inputSchema 描述文本约束（MIN-1：内部路径与敏感词；批次 3 补地址样式 URL/IP/绝对路径）。 */
function inputSchemaViolations(schema: unknown): string[] {
  const checkDescription = (text: string): string[] => {
    const normalized = typeof text === 'string' ? text : '';
    const violations: string[] = [];
    if (/\/api\/v1|cookie|secret|token/i.test(normalized)) {
      violations.push('config.ai.inputSchema.description 含内部路径或敏感词');
    }
    if (descriptionAddressPattern(normalized)) {
      violations.push('config.ai.inputSchema.description 含地址样式（URL/IP/绝对路径）');
    }
    return violations;
  };
  return validateInputSchema(schema, checkDescription);
}

/** 能力声明对象字段检查（T1-01/T1-02/A3–A10，供单操作规则调用）。
 * `source` 为声明的结构位置来源（路由声明默认 'route'；非路由声明传入 'tool'）——
 * 只读列表特例集合经 schemas.ts:isReadonlyListTool 单一判定（不得复制字面量）。 */
export function validateCapabilityDeclaration(
  declaration: Record<string, unknown>,
  method: string,
  path: string,
  push: (message: string) => void,
  source: 'route' | 'tool' = 'route',
): void {
  for (const key of unknownDeclarationKeys(declaration)) {
    push(`config.ai 含未知键「${key}」（方法/路径/operationId 取自路由与契约，不得声明）`);
  }
  const tool = declaration.tool;
  const toolValid = typeof tool === 'string' && AI_TOOL_NAME_PATTERN.test(tool);
  if (!toolValid) {
    push('config.ai.tool 缺失或不符合命名规则');
  }
  if (trimLengthOf(declaration.description) < 20) {
    push('config.ai.description 少于 20 字');
  }
  const risk = declaration.risk;
  const riskValid = typeof risk === 'string' && AI_CAPABILITY_RISKS.includes(risk);
  // 批次 3 特例（T-L-01）+ Phase 3 批 1：只读列表特例集合（list_triggers / list_outputs）
  // 为非路由只读工具，伪方法 PUT + read 放行（单一判定在 schemas.ts:isReadonlyListTool）。
  const isReadonlyListTool = isReadonlyListToolIdentity(declaration.tool, risk, source);
  if (!riskValid) {
    push('config.ai.risk 非法，只能取 read/write/delete');
  } else if (!isReadonlyListTool && methodRiskMismatch(method, risk)) {
    push(
      `risk「${risk}」与 ${method} 方法不一致（GET/HEAD 只能 read，DELETE 只能 delete，其余方法不得 read）`,
    );
  }
  if (Object.hasOwn(declaration, 'elevated')) {
    const value = declaration.elevated;
    if (value !== true && value !== false) {
      push('elevated 只接受布尔 true 或 false');
    } else if (value === true && risk !== 'write') {
      push('elevated 只适用于 write');
    }
  }
  if (Object.hasOwn(declaration, 'inputSchema')) {
    for (const message of inputSchemaViolations(declaration.inputSchema)) push(message);
  }
  const description = typeof declaration.description === 'string' ? declaration.description : '';
  if (
    [toolValid ? (tool as string) : '', description].some((text) =>
      /\/api\/v1|cookie|secret|token/i.test(text),
    )
  ) {
    push('config.ai 描述含内部路径或敏感词');
  }
}
