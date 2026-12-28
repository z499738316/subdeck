/*
 * AI 暴露声明的共享常量（批次 3 从 rules.ts 拆出，供 rules 与 declaration-rules 引用）。
 */
/** 工具名命名规则（与内置 MCP 工具同一条正则；两套清单互不重名属批次 2 前置 K10）。 */
export const AI_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/** 能力 risk 枚举（与内置 MCP 的 read/network/write 是两套，互不映射）。 */
export const AI_CAPABILITY_RISKS: readonly string[] = Object.freeze(['read', 'write', 'delete']);

/**
 * 能力表 source 允许集合（Phase 2 批次 1，N1 裁决；T1-03）：
 * - 'route'：路由 config.ai 声明（Phase 1 起既有值）；
 * - 'tool'：非路由写提案工具声明（触发器四件；无独立写端点，只经提案执行链调用服务层）。
 * 显式常量、恰两个值：分发守卫、可见性查询、启动校验与数据库 CHECK 四处共用同一集合；
 * 判定一律用「属于允许集合」，不用「不等于某值」；声明对象里出现 source 键即拒绝
 * （source 由声明的结构位置推导，不由声明自填）。
 */
export const CAPABILITY_SOURCES: readonly string[] = Object.freeze(['route', 'tool']);
/** 非路由声明来源（触发器写工具，见 tools/trigger-write-schemas.ts）。 */
export const CAPABILITY_SOURCE_TOOL = 'tool' as const;
/** 路由声明来源（既有值）。 */
export const CAPABILITY_SOURCE_ROUTE = 'route' as const;
