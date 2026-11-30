/*
 * 访问日志统计口径的跨模块共享常量（AI-2-1）。
 *
 * shared 层不得 IO；这里只放 SQL 片段。供日志域（AI 消耗、流量统计）与
 * 客户端域（「客户端接入」页）的汇总查询共用，避免同一口径出现两份实现。
 */

/*
 * 连接预热探测：Claude Code 每个进程启动时对 /cc/<slug>/api/hello 发一次
 * HEAD/GET。探测行只留在访问日志，不进任何统计数字。按路径排除、不看状态
 * 与方法，所以历史上的 401 探测行一并从统计里消失。
 */
export const AI_PROBE_EXCLUDED_CONDITION = `NOT (kind = 'ai' AND variant = '/api/hello')`;
