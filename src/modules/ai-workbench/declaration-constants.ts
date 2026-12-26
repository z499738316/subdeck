/*
 * AI 暴露声明的共享常量（批次 3 从 rules.ts 拆出，供 rules 与 declaration-rules 引用）。
 */
/** 工具名命名规则（与内置 MCP 工具同一条正则；两套清单互不重名属批次 2 前置 K10）。 */
export const AI_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/** 能力 risk 枚举（与内置 MCP 的 read/network/write 是两套，互不映射）。 */
export const AI_CAPABILITY_RISKS: readonly string[] = Object.freeze(['read', 'write', 'delete']);
