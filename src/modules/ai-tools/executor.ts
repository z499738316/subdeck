import { HttpError } from '../../infra/errors.js';
import { createToolIo } from './io.js';
import { AI_TOOL_REGISTRY, HANDLERS } from './registry.js';

/** 工具数据 seam 视图：createAiToolContext 原样保存，解析由 data.js 负责。 */
type ToolDataSeam = {
  resourceSlugTaken?: (slug: string) => unknown;
  assertSubmittedResourceSlug?: (slug: string) => unknown;
};

/** 当前资源视图：只保留既有 5 个字段，值原样透传。 */
type CurrentResource = {
  id?: unknown;
  name?: unknown;
  slug?: unknown;
  kind?: unknown;
  revision?: unknown;
};

/** 工具动作视图：提案动作由 handler 构造，finalizeAgentResult 按字段读取。 */
type ToolAction = {
  id?: unknown;
  type?: unknown;
  summary?: unknown;
  resourceId?: unknown;
  name?: unknown;
  slug?: unknown;
  kind?: unknown;
  ruleType?: unknown;
  behavior?: unknown;
  format?: unknown;
  content?: unknown;
  [key: string]: unknown;
};

/** 工具调用上下文（键序与 base 一致）。 */
type AiToolContext = {
  currentResource: CurrentResource | null;
  currentContent: string | null;
  io: ReturnType<typeof createToolIo>;
  data: ToolDataSeam | null;
  actions: ToolAction[];
  toolCalls: number;
};

/** 上下文入参视图：resource/content/data 按调用方原值接收，io 交给 createToolIo。 */
type ToolContextOptions = {
  resource?: CurrentResource | null;
  content?: unknown;
  io?: unknown;
  data?: ToolDataSeam | null;
};

/** 工具结果视图：ok/error/error_code 为既有失败语义字段，其余由 handler 决定。 */
type AiToolResult = {
  ok?: unknown;
  error?: string;
  error_code?: string;
  result?: unknown;
  [key: string]: unknown;
};

export function createAiToolContext(options: unknown = {}): AiToolContext {
  const { resource = null, content, io = {}, data = null } = options as ToolContextOptions;
  return {
    currentResource: resource
      ? {
          id: resource.id,
          name: resource.name,
          slug: resource.slug,
          kind: resource.kind,
          revision: resource.revision,
        }
      : null,
    currentContent: typeof content === 'string' ? content : null,
    // 外部 HTTP/URL 校验端口；生产默认不变，测试可注入精确 stub origin 校验器。
    io: createToolIo(io),
    // 数据访问 seam：只接受显式注入（data.js 未注入即 fail-closed）。
    data: data || null,
    actions: [],
    toolCalls: 0,
  };
}

export async function executeAiTool(
  name: string,
  args: unknown,
  ctx: unknown = createAiToolContext(),
): Promise<AiToolResult> {
  const handler = HANDLERS[name];
  if (!handler) return { ok: false, error: `未知工具：${name}` };

  let parsedArgs = args;
  if (typeof parsedArgs === 'string') {
    try {
      parsedArgs = parsedArgs.trim() ? JSON.parse(parsedArgs) : {};
    } catch {
      return { ok: false, error: `工具 ${name} 的参数不是合法 JSON` };
    }
  }
  if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
    parsedArgs = {};
  }

  // 边界：ctx 由调用方（chat / MCP 网关）经 createAiToolContext 构造；base 直接读写同一对象。
  const context = ctx as AiToolContext;
  context.toolCalls = (context.toolCalls || 0) + 1;
  try {
    const result = await handler(parsedArgs, context);
    // handler 可能返回 ok:false 的业务失败，这里保持原样。
    return result && typeof result === 'object' ? (result as AiToolResult) : { ok: true, result };
  } catch (err) {
    // 异常对象边界：只按既有分支读取 HttpError.message / 可选 message。
    const view = err as { message?: unknown } | null | undefined;
    const message = err instanceof HttpError ? err.message : view?.message || '工具执行失败';
    return { ok: false, error: String(message).slice(0, 500) };
  }
}

const REGISTRY_BY_NAME = new Map(
  AI_TOOL_REGISTRY.map((tool): [string, (typeof AI_TOOL_REGISTRY)[number]] => [tool.name, tool]),
);

/** 给前端时间线用的简短描述；不要包含完整工具参数或内容。 */
export function describeToolCall(name: string, args: unknown): string {
  const record = REGISTRY_BY_NAME.get(name);
  if (!record) return '';
  const value = args && typeof args === 'object' ? args : {};
  try {
    return String(record.describe(value) ?? '');
  } catch {
    return '';
  }
}

export function toolLabel(name: string): string {
  return REGISTRY_BY_NAME.get(name)?.title || name;
}

/** 工具结果的一句话摘要，供前端时间线展示。 */
export function summarizeToolResult(name: string, result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const view = result as { ok?: unknown; error?: unknown };
  if (view.ok === false) return (view.error || '失败') as string;
  const record = REGISTRY_BY_NAME.get(name);
  if (!record) return '';
  try {
    return String(record.summarize(result) ?? '');
  } catch {
    return '';
  }
}
