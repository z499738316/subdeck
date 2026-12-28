/*
 * AI 声明内容卫生规则（安全 prep T1-06 / T4-03，批次 2 MIN-1 扩展）：
 * inputSchema 递归封闭与属性名黑名单（词根「含」匹配 + 显式白名单）、
 * aiReason 卫生检查。与暴露规则（rules.ts）同属唯一实现，门禁与启动校验共用；
 * 不 import Fastify/db/http/环境。
 */

/** aiReason 长度上限（T4-03）：限定为类别化短语，不是备注字段。 */
export const AI_REASON_MAX_LENGTH = 120;

/**
 * inputSchema 属性名黑名单词根（T1-06）：凭据 / 出站地址类字段不得进入模型上下文。
 * 「含」匹配——属性名归一化（去下划线、转小写）后包含任一词根即拒绝，
 * 覆盖 key / apiKey / upstreamKey / clientSecret / accessToken / webhookUrl 等变体。
 */
const FORBIDDEN_SCHEMA_PROPERTY_ROOTS: readonly string[] = Object.freeze([
  // 凭据类
  'key',
  'secret',
  'token',
  'password',
  'passwd',
  'credential',
  'cookie',
  'authorization',
  'authheader',
  'bearer',
  // 出站地址 / 出站开关类
  'url',
  'host',
  'endpoint',
  'proxy',
  'allowprivate',
]);

/**
 * 显式无害白名单：归一化后与完整属性名相等才放行（不做前缀 / 后缀匹配）。
 * 只登记「含黑名单词根但语义无害」的常见字段；新增须经评审并同步规范 §26.5。
 */
export const ALLOWED_SCHEMA_PROPERTIES: ReadonlySet<string> = new Set([
  'maxtokens', // 模型输出 token 上限（数量，非凭据）
  'dailytokens', // AI 聚合日 token 限额（数量，非凭据）
  'monthlytokens', // AI 聚合月 token 限额（数量，非凭据）
  'tokencount', // token 用量计数
  'sortkey', // 排序键
  'idempotencykey', // 幂等键
  'keyword', // 搜索关键词
  'keywords',
  'hostid', // 已登记主机的 id（引用，不是地址）
  'eventkey', // 触发器事件键（Phase 2 批 1；批 2 事件目录冻结后做存在性校验；评审登记 §26.5）
]);

const REASON_FORBIDDEN_PATTERNS: readonly RegExp[] = Object.freeze([
  /https?:\/\//i,
  /www\./i,
  /\b\d{1,3}(\.\d{1,3}){3}\b/,
  /\b[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}\b/,
  /sk-[A-Za-z0-9]{16,}/,
  /\bpat_[A-Za-z0-9]{16,}\b/,
  /\bhk_[A-Za-z0-9]{12,}\b/,
  /\bspt_[A-Za-z0-9]{12,}\b/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
  /\/(api|data|root|home|opt|var|etc|usr|tmp)\//i,
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A2 补充（T4-03）：aiReason 卫生检查——URL/IP/邮箱/密钥模式/绝对路径/超长。 */
export function validateAiReason(aiReason: unknown): string[] {
  const errors: string[] = [];
  if (typeof aiReason !== 'string') return errors;
  if (aiReason.length > AI_REASON_MAX_LENGTH) {
    errors.push(`config.aiReason 超过长度上限（${AI_REASON_MAX_LENGTH} 字）`);
  }
  if (REASON_FORBIDDEN_PATTERNS.some((pattern) => pattern.test(aiReason))) {
    errors.push('config.aiReason 含 URL/IP/邮箱/密钥模式或绝对路径');
  }
  return errors;
}

/**
 * inputSchema 属性名是否触碰凭据 / 出站地址黑名单（「含」匹配，大小写与下划线不敏感）。
 * 命中黑名单词根但完整属性名在显式白名单内时放行。
 */
export function forbiddenSchemaPropertyName(name: string): string | undefined {
  const normalized = name.replaceAll('_', '').toLowerCase();
  if (ALLOWED_SCHEMA_PROPERTIES.has(normalized)) return undefined;
  return FORBIDDEN_SCHEMA_PROPERTY_ROOTS.some((root) => normalized.includes(root))
    ? name
    : undefined;
}

/**
 * 属性名 / 通配模式文本的词根检查（MIN-1）：`properties` 键、`patternProperties`
 * 的正则模式、`dependentRequired` 键等都过同一份「含」匹配——
 * `.*key$`、`secret.*` 这类通配声明与显式属性名同等对待。
 */
export function forbiddenSchemaPropertyText(text: string): string | undefined {
  const normalized = text.replaceAll('_', '').toLowerCase();
  if (ALLOWED_SCHEMA_PROPERTIES.has(normalized)) return undefined;
  return FORBIDDEN_SCHEMA_PROPERTY_ROOTS.some((root) => normalized.includes(root))
    ? text
    : undefined;
}

/**
 * A9 + T1-06 + MIN-1：inputSchema 递归封闭——根与每一层含属性的对象都须
 * `type:'object'` 且 `additionalProperties:false`；不允许 `$ref`；递归覆盖全部
 * 携带子 schema 的关键字；属性名与通配模式过黑名单；`description` 经回调做 A10。
 */
export function validateInputSchema(
  schema: unknown,
  onDescription: (text: string) => string[] = () => [],
): string[] {
  const errors: string[] = [];
  const seen: unknown[] = [];
  const visit = (node: unknown, atRoot: boolean): void => {
    if (errors.length > 200) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, false);
      return;
    }
    if (!isPlainObject(node)) {
      if (atRoot) errors.push('config.ai.inputSchema 须为 object 且 additionalProperties=false');
      return;
    }
    visitNodeObject(node, atRoot, visit, errors, onDescription);
  };
  visit(schema, true);
  void seen;
  return errors;
}

function visitNodeObject(
  node: Record<string, unknown>,
  atRoot: boolean,
  visit: (node: unknown, atRoot: boolean) => void,
  errors: string[],
  onDescription: (text: string) => string[],
): void {
  if (Object.hasOwn(node, '$ref')) {
    errors.push('config.ai.inputSchema 不允许 $ref（属性集合须可静态判定）');
    return;
  }
  if (typeof node.description === 'string') {
    for (const message of onDescription(node.description)) errors.push(message);
  }
  const isObjectNode =
    node.type === 'object' || isPlainObject(node.properties) || Object.hasOwn(node, 'properties');
  if (isObjectNode && (node.type !== 'object' || node.additionalProperties !== false)) {
    errors.push(
      atRoot
        ? 'config.ai.inputSchema 须为 object 且 additionalProperties=false'
        : 'config.ai.inputSchema 嵌套对象未封闭（须 type:object 且 additionalProperties=false）',
    );
    return;
  }
  visitNames(node, errors);
  visitChildSchemas(node, visit);
}

/** 属性名通道：显式属性、通配模式、依赖键、属性名约束。 */
function visitNames(node: Record<string, unknown>, errors: string[]): void {
  if (isPlainObject(node.properties)) {
    for (const [name, child] of Object.entries(node.properties)) {
      const forbidden = forbiddenSchemaPropertyName(name);
      if (forbidden) {
        errors.push(`config.ai.inputSchema 属性名「${forbidden}」属敏感字段，不得声明`);
      }
      if (isPlainObject(child) && typeof child.description === 'string') {
        checkNestedDescription(child.description, errors);
      }
    }
  }
  if (isPlainObject(node.patternProperties)) {
    for (const [pattern, child] of Object.entries(node.patternProperties)) {
      const forbidden = forbiddenSchemaPropertyText(pattern);
      if (forbidden) {
        errors.push(
          `config.ai.inputSchema 通配属性模式「${forbidden}」触碰凭据/出站地址词根，不得声明（MIN-1）`,
        );
      }
      if (isPlainObject(child) && typeof child.description === 'string') {
        checkNestedDescription(child.description, errors);
      }
    }
  }
  if (Object.hasOwn(node, 'propertyNames')) {
    const namesSchema = node.propertyNames;
    if (isPlainObject(namesSchema) && typeof namesSchema.pattern === 'string') {
      const forbidden = forbiddenSchemaPropertyText(namesSchema.pattern);
      if (forbidden) {
        errors.push(
          `config.ai.inputSchema propertyNames 模式「${forbidden}」触碰凭据/出站地址词根，不得声明（MIN-1）`,
        );
      }
    }
  }
  if (isPlainObject(node.dependentRequired)) {
    for (const [name] of Object.entries(node.dependentRequired)) {
      const forbidden = forbiddenSchemaPropertyText(name);
      if (forbidden) {
        errors.push(
          `config.ai.inputSchema dependentRequired 键「${forbidden}」属敏感字段，不得声明`,
        );
      }
    }
  }
}

/** 子 schema 通道：全部携带 schema 的关键字递归（MIN-1）。 */
function visitChildSchemas(
  node: Record<string, unknown>,
  visit: (node: unknown, atRoot: boolean) => void,
): void {
  if (isPlainObject(node.properties)) {
    for (const child of Object.values(node.properties)) visit(child, false);
  }
  if (isPlainObject(node.patternProperties)) {
    for (const child of Object.values(node.patternProperties)) visit(child, false);
  }
  if (Object.hasOwn(node, 'additionalProperties') && isPlainObject(node.additionalProperties)) {
    visit(node.additionalProperties, false);
  }
  if (Object.hasOwn(node, 'propertyNames')) visit(node.propertyNames, false);
  if (Object.hasOwn(node, 'items')) visit(node.items, false);
  if (Array.isArray(node.prefixItems)) visit(node.prefixItems, false);
  if (Object.hasOwn(node, 'contains')) visit(node.contains, false);
  if (Object.hasOwn(node, 'not')) visit(node.not, false);
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(node[key])) visit(node[key], false);
  }
  for (const key of ['if', 'then', 'else'] as const) {
    if (Object.hasOwn(node, key)) visit(node[key], false);
  }
  if (isPlainObject(node.dependentSchemas)) {
    for (const child of Object.values(node.dependentSchemas)) visit(child, false);
  }
  if (Object.hasOwn(node, 'unevaluatedProperties')) visit(node.unevaluatedProperties, false);
  for (const key of ['$defs', 'definitions'] as const) {
    if (isPlainObject(node[key])) {
      for (const child of Object.values(node[key])) visit(child, false);
    }
  }
}

/** 嵌套 description 的 A10 检查（MIN-1）。 */
function checkNestedDescription(text: string, errors: string[]): void {
  if (/\/api\/v1|cookie|secret|token/i.test(text)) {
    errors.push('config.ai.inputSchema.description 含内部路径或敏感词');
  }
}
