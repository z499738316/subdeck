/*
 * 访问日志统计口径的跨模块共享常量（AI-2-1）。
 *
 * shared 层不得 IO；这里只放 SQL 片段。供日志域（AI 消耗、流量统计）与
 * 客户端域（「客户端接入」页）的汇总查询共用，避免同一口径出现两份实现。
 */

/*
 * 探活排除（流量统计、AI 消耗统计共用）：
 * - Claude Code 每个进程启动对 /ai/<slug>/api/hello 的 HEAD/GET 探测：按路径排除、
 *   不看状态与方法，历史 401 探测行一并消失；
 * - AI 网关信息 GET/HEAD /ai/<slug>（variant='info'）与 GET/HEAD /v1/models
 *   列表/单模型仍计入流量与 AI 消耗统计（06-decision-01）；它们只在
 *   get_recent_issues 中作为噪声排除，见 AI_RECENT_ISSUES_EXCLUDED_CONDITION。
 */
export const AI_PROBE_EXCLUDED_CONDITION = `NOT (kind = 'ai' AND variant = '/api/hello')`;

/*
 * 最近问题工具（get_recent_issues）专用排除条件：
 * 在 /api/hello 探活基础上额外排除 AI 信息接口 GET/HEAD 噪声：
 * - 网关信息 GET/HEAD（variant='info'）；
 * - /v1/models 列表与单模型 GET/HEAD（variant='/v1/models' 或 '/v1/models/*'）；
 * 仅排除 GET/HEAD，POST 等方法（如 405）保留。正常推理 POST、视频查询/下载、
 * count_tokens 不排除。该条件仅用于 get_recent_issues；流量统计与 AI 消耗统计
 * 仍使用 AI_PROBE_EXCLUDED_CONDITION（/v1/models 仍计为请求）。
 */
export const AI_RECENT_ISSUES_EXCLUDED_CONDITION = `NOT (
  kind = 'ai' AND (
    variant = '/api/hello'
    OR (
      method IN ('GET', 'HEAD')
      AND (
        variant = 'info'
        OR variant = '/v1/models'
        OR variant LIKE '/v1/models/%'
      )
    )
  )
)`;
