/*
 * 只读工具层公共类型（Phase 1 批次 2）：分发器端口与失败类别。
 * 运行时只依赖本文件的类型；具体投影与执行在 tools/ 各文件内实现。
 */

/**
 * 分发失败类别（运行时据此记失败事件与归类，不回显参数原文）：
 * - unknown_tool：能力表无此工具名；
 * - not_dispatchable：enabled=0 / stale=1 / risk≠read / method≠GET；
 * - not_in_policy：不在该角色可见能力与工具策略交集内；
 * - invalid_args：未通过能力 inputSchema 或标量强类型校验；
 * - shape_mismatch：参数填充后的路径形状与能力行不一致（路径注入）；
 * - execution_failed：服务层调用抛错；
 * - timeout：单次工具调用超时；
 * - closed：结果脱敏后复扫仍有敏感残留，失败关闭；
 * - rate_limited：外部 MCP 工具调用超过限流（Phase 4 批 7）；
 * - external_unavailable：外部 MCP 工具当前不可用（服务器/开关/缓存/定义/指纹变化）；
 * - external_not_readonly：外部 MCP 工具未声明为只读（严格双条件不满足）。
 */
export type ToolFailureCode =
  | 'unknown_tool'
  | 'not_dispatchable'
  | 'not_in_policy'
  | 'invalid_args'
  | 'shape_mismatch'
  | 'execution_failed'
  | 'timeout'
  | 'closed'
  | 'rate_limited'
  | 'external_unavailable'
  | 'external_not_readonly';

export class ToolDispatchError extends Error {
  readonly code: ToolFailureCode;
  constructor(code: ToolFailureCode, message: string) {
    super(message);
    this.name = 'ToolDispatchError';
    this.code = code;
  }
}

/** 分发请求的运行上下文（显式对象，不暴露 db / 设置读取 / 解密函数，T7-06-3）。 */
export interface ToolRunContext {
  runId: number;
  /** 发起运行的管理员用户名快照（审计行为者取运行行，不取请求）。 */
  actor: string;
  /**
   * 运行所属会话 id（批次 4 复验轮补链）：写工具经提案端口落库 `conversation_id`，
   * 待审批抽屉按会话定位；无会话/未知为 undefined（落库 null）。
   */
  conversationId?: number;
}

export interface ToolDispatchInput {
  toolName: string;
  /** 运行内工具调用序号与对象类型（提案溯源 origin，只记序号与类型，T16-05）。 */
  origin?: { seq: number; objectTypes?: string[] };
  args: Record<string, unknown>;
  /** 该角色实际可用工具（可见能力 ∩ 工具策略）；空数组即无工具（S-6）。 */
  allowedTools: readonly string[];
  signal: AbortSignal;
  context: ToolRunContext;
  /** 外部 MCP 调用预算（min(15s, 运行剩余时长) 毫秒）；内置工具忽略。 */
  timeoutMs?: number;
  /** 模型原始参数文本（外部审计 argumentBytes 用）；内置工具忽略。 */
  rawArgsText?: string;
}

/**
 * 分发入口（唯一函数）：能力行严格匹配 → 参数强校验 + 形状复核 → 进程内只读调用 →
 * 白名单投影。返回已投影的结果对象（未脱敏；脱敏 / 复扫 / 截断 / 包裹由运行时信封完成）。
 * 失败一律抛 ToolDispatchError；closed 由运行时在复扫阶段转为同一错误类别。
 */
export type ToolDispatcher = (input: ToolDispatchInput) => Promise<unknown>;
