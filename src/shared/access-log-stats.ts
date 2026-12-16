/*
 * 访问日志统计口径的跨模块共享常量（AI-2-1）。
 *
 * shared 层不得 IO；这里只放 SQL 片段。供日志域（AI 消耗、流量统计）与
 * 客户端域（「客户端接入」页）的汇总查询共用，避免同一口径出现两份实现。
 */

/*
 * 探活与 AI 信息接口噪声排除（流量统计、AI 消耗统计、get_recent_issues 共用）：
 * - Claude Code 每个进程启动对 /ai/<slug>/api/hello 的 HEAD/GET 探测：按路径排除、
 *   不看状态与方法，历史 401 探测行一并消失；
 * - AI 网关信息 GET/HEAD /ai/<slug>（variant='info'）与 GET/HEAD /v1/models
 *   列表/单模型（variant='/v1/models' 或 '/v1/models/*'）：仅排除 GET/HEAD，
 *   POST 等方法（如 405）保留。正常推理 POST、视频查询/下载、count_tokens 不排除。
 */
export const AI_PROBE_EXCLUDED_CONDITION = `NOT (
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
