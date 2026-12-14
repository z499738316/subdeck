/**
 * AI 工具注册表（1.31.0）。
 *
 * 一条记录同时驱动：
 * - OpenAI function calling 声明（AI_TOOL_SPECS）
 * - 执行入口（HANDLERS）
 * - 时间线展示（label / describe）
 * - 结果摘要（summarize）
 * - MCP 分类、风险、Scope、默认开关与是否对 MCP 暴露
 *
 * 本模块只放通用校验与转换，工具记录由 ai-tools.js 组装。
 */

export const TOOL_CATEGORIES = [
  'resource',
  'content',
  'check',
  'subscription',
  'ai',
  'system',
  'admin',
];

export const TOOL_CATEGORY_LABELS = {
  resource: '资源',
  content: '内容抓取与解析',
  check: '检测与校验',
  subscription: '订阅',
  ai: 'AI 与聚合',
  system: '系统与帮助',
  admin: '管理写操作',
};

export const TOOL_RISKS = ['read', 'network', 'write'];

export const TOOL_SCOPES = ['read', 'write'];

const NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;

/**
 * 工具记录：一条记录同时驱动声明、执行、时间线与 MCP 元数据。
 */
interface ToolRecord {
  /** 工具名（NAME_RE） */
  name: string;
  /** 展示标题 */
  title: string;
  /** 发给模型的说明 */
  description: string;
  /** 执行入口 */
  handler: (...args: unknown[]) => unknown;
  /** TOOL_CATEGORIES 之一 */
  category: string;
  /** TOOL_RISKS 之一 */
  risk: string;
  /** TOOL_SCOPES 子集 */
  scopes: readonly string[];
  /** OpenAI function 参数 schema */
  inputSchema: Record<string, unknown>;
  /** 时间线展示 */
  label: (...args: unknown[]) => string;
  /** 时间线详情 */
  describe: (...args: unknown[]) => string;
  /** 结果摘要 */
  summarize: (...args: unknown[]) => unknown;
  /** 默认开关，缺省视为开启 */
  defaultEnabled?: boolean;
  /** 是否对 MCP 暴露，缺省视为暴露 */
  mcpExposed?: boolean;
}

/**
 * 校验并冻结工具记录。任何字段缺失都在启动/测试阶段直接报错，
 * 避免出现“声明了但执行不到”或 MCP 展示与执行不一致。
 */
export function createToolRegistry(records: ToolRecord[]): readonly ToolRecord[] {
  const errors = validateToolRegistry(records);
  if (errors.length) {
    throw new Error(`工具注册表无效：${errors.join('；')}`);
  }
  return Object.freeze(
    records.map((record) =>
      Object.freeze({
        ...record,
        scopes: Object.freeze([...record.scopes]),
        defaultEnabled: record.defaultEnabled !== false,
        mcpExposed: record.mcpExposed !== false,
      }),
    ),
  );
}

/**
 * 校验工具记录集合；返回错误文案数组，空数组表示合法。
 */
export function validateToolRegistry(records: unknown): string[] {
  const errors: string[] = [];
  if (!Array.isArray(records) || !records.length) {
    return ['工具记录不能为空'];
  }
  const names = new Set();
  for (const [index, record] of records.entries()) {
    const at = `第 ${index + 1} 条`;
    if (!record || typeof record !== 'object') {
      errors.push(`${at}不是对象`);
      continue;
    }
    if (!NAME_RE.test(String(record.name || ''))) {
      errors.push(`${at} name 不合法`);
    }
    if (names.has(record.name)) errors.push(`工具名重复：${record.name}`);
    names.add(record.name);
    if (!String(record.title || '').trim()) errors.push(`${record.name} 缺少 title`);
    if (String(record.description || '').length < 20) {
      errors.push(`${record.name} description 过短`);
    }
    if (typeof record.handler !== 'function') errors.push(`${record.name} 缺少 handler`);
    if (!TOOL_CATEGORIES.includes(record.category)) {
      errors.push(`${record.name} category 不合法`);
    }
    if (!TOOL_RISKS.includes(record.risk)) errors.push(`${record.name} risk 不合法`);
    if (!Array.isArray(record.scopes) || !record.scopes.length) {
      errors.push(`${record.name} scopes 不能为空`);
    } else if (
      // 边界：已通过 Array.isArray + 非空校验，这里只恢复数组元素类型。
      (record.scopes as readonly string[]).some((scope) => !TOOL_SCOPES.includes(scope))
    ) {
      errors.push(`${record.name} scopes 含未知值`);
    }
    if (!record.inputSchema || typeof record.inputSchema !== 'object') {
      errors.push(`${record.name} 缺少 inputSchema`);
    } else if (record.inputSchema.type !== 'object') {
      errors.push(`${record.name} inputSchema 必须是 object`);
    }
    if (typeof record.label !== 'function') errors.push(`${record.name} 缺少 label`);
    if (typeof record.describe !== 'function') errors.push(`${record.name} 缺少 describe`);
    if (typeof record.summarize !== 'function') errors.push(`${record.name} 缺少 summarize`);
  }
  return errors;
}

/**
 * 生成 OpenAI Chat Completions 的 function 声明。
 */
export function toOpenAiSpec(record: ToolRecord): Record<string, unknown> {
  return {
    type: 'function',
    function: {
      name: record.name,
      description: record.description,
      parameters: {
        ...record.inputSchema,
        // 所有工具都不接受未声明字段，防止模型把 Token/密钥塞进参数。
        additionalProperties: false,
      },
    },
  };
}

/**
 * MCP tools/list 的声明（比 OpenAI 少 function 包装，多 annotations）。
 */
export function toMcpTool(record: ToolRecord): Record<string, unknown> {
  return {
    name: record.name,
    title: record.title,
    description: record.description,
    inputSchema: {
      ...record.inputSchema,
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: record.risk !== 'write',
      destructiveHint: false,
      openWorldHint: record.risk === 'network',
    },
  };
}
