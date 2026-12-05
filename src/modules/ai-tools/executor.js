import { HttpError } from '../../errors.js';
import { getDefaultAiToolData } from './default-data.js';
import { createToolIo } from './io.js';
import { AI_TOOL_REGISTRY, HANDLERS } from './registry.js';

export { setDefaultAiToolData } from './default-data.js';

export function createAiToolContext({
  resource = null,
  content = undefined,
  io = {},
  data = null,
} = {}) {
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
    // 数据访问 seam：显式注入优先，其次旧门面绑定的模块级默认实现。
    data: data || getDefaultAiToolData() || null,
    actions: [],
    toolCalls: 0,
  };
}

export async function executeAiTool(name, args, ctx = createAiToolContext()) {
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

  ctx.toolCalls = (ctx.toolCalls || 0) + 1;
  try {
    const result = await handler(parsedArgs, ctx);
    // handler 可能返回 ok:false 的业务失败，这里保持原样。
    return result && typeof result === 'object' ? result : { ok: true, result };
  } catch (err) {
    const message = err instanceof HttpError ? err.message : err?.message || '工具执行失败';
    return { ok: false, error: String(message).slice(0, 500) };
  }
}

const REGISTRY_BY_NAME = new Map(AI_TOOL_REGISTRY.map((tool) => [tool.name, tool]));

/** 给前端时间线用的简短描述；不要包含完整工具参数或内容。 */
export function describeToolCall(name, args) {
  const record = REGISTRY_BY_NAME.get(name);
  if (!record) return '';
  const value = args && typeof args === 'object' ? args : {};
  try {
    return String(record.describe(value) ?? '');
  } catch {
    return '';
  }
}

export function toolLabel(name) {
  return REGISTRY_BY_NAME.get(name)?.title || name;
}

/** 工具结果的一句话摘要，供前端时间线展示。 */
export function summarizeToolResult(name, result) {
  if (!result || typeof result !== 'object') return '';
  if (result.ok === false) return result.error || '失败';
  const record = REGISTRY_BY_NAME.get(name);
  if (!record) return '';
  try {
    return String(record.summarize(result) ?? '');
  } catch {
    return '';
  }
}
