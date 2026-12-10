/*
 * AI 流量统计的 SQL 口径片段（S4-1 自 src/logs.js 原样移出，字符串逐字节不变）。
 *
 * 只由流量统计（index.js / ai-queries.js）与表达式计费（cost.js）引用；
 * 模块常量，不含任何用户输入。可用性口径 AI_OK_EXPR / AI_FAIL_EXPR 仍在 src/logs.js。
 */

/*
 * 非对话推理入口（1.33.0 P1）。只用于日志口径：POST + 2xx 的视频只算创建，
 * 查询/下载是 GET，自然被排除。
 */
export const AI_NONCHAT_INFERENCE_PATHS = `(
     path LIKE '%/v1/embeddings'
  OR path LIKE '%/v1/rerank'
  OR path LIKE '%/v1/audio/speech'
  OR path LIKE '%/v1/audio/transcriptions'
  OR path LIKE '%/v1/images/generations'
  OR path LIKE '%/v1/videos'
  OR path LIKE '%/v1/moderations'
)`;

/*
 * 按请求计费的「计费请求数」口径（1.27.0，1.33.0 扩展非对话）：
 * 只计成功完成的推理 POST 请求。
 * - 必须是 POST，2xx，路径为对话或非对话推理端点之一；
 * - 排除 count_tokens（免费计数接口）；
 * - 排除 detail.stream_error=1 的流式中途错误（状态码仍是 2xx）；
 * - 4xx/5xx、499、status=0、GET 信息/模型接口、OPTIONS/HEAD 自然被排除；
 * - access_logs 不新增列，aiTotals 与 aiChannels 复用这一条表达式，避免口径漂移。
 * detail 为 TEXT NOT NULL DEFAULT '{}'，json_valid 守卫历史脏值。
 */
export const AI_BILLABLE_REQUEST_CONDITION = `(
  method = 'POST'
  AND status >= 200 AND status < 300
  AND (
       path LIKE '%/v1/messages'
    OR path LIKE '%/v1/chat/completions'
    OR path LIKE '%/v1/responses'
    OR path LIKE '%/v1/responses/compact'
    OR ${AI_NONCHAT_INFERENCE_PATHS}
  )
  AND path NOT LIKE '%/count\\_tokens' ESCAPE '\\'
  AND COALESCE(CASE WHEN json_valid(detail)
                    THEN json_extract(detail, '$.stream_error') END, 0) = 0
)`;

/* 单位用量只统计非对话推理 POST；与计费请求同一 2xx/stream_error 口径。 */
const AI_UNIT_ROW_CONDITION = `(
  method = 'POST'
  AND status >= 200 AND status < 300
  AND ${AI_NONCHAT_INFERENCE_PATHS}
  AND COALESCE(CASE WHEN json_valid(detail)
                    THEN json_extract(detail, '$.stream_error') END, 0) = 0
)`;

export const AI_BILLABLE_REQUESTS_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_BILLABLE_REQUEST_CONDITION} THEN 1 ELSE 0 END), 0)`;

const AI_ROW_UNIT_EXPR = (key: string) => `CASE
  WHEN json_valid(detail)
    THEN COALESCE(CAST(json_extract(detail, '$.units.${key}') AS REAL), 0)
  ELSE 0
END`;
export const AI_UNIT_SUM_EXPR = (key: string) => `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} THEN ${AI_ROW_UNIT_EXPR(key)} ELSE 0 END), 0)`;
export const AI_UNIT_REQUESTS_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} THEN 1 ELSE 0 END), 0)`;
/*
 * json_extract 只放在 `CASE WHEN json_valid(detail)` 的 THEN 分支里，不放进
 * AND 链依赖求值顺序（R-07）：SQLite 不承诺 AND 子表达式的求值顺序，半截 JSON
 * 若先被 json_extract 读到会让统计接口抛错。数值口径不变。
 */
export const AI_UNIT_ESTIMATED_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} AND json_valid(detail)
   THEN CASE WHEN COALESCE(json_extract(detail, '$.usage_estimated'), 0) = 1
             THEN 1 ELSE 0 END
  ELSE 0 END), 0)`;
export const AI_UNIT_COST_UNKNOWN_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} AND json_valid(detail)
   THEN CASE WHEN COALESCE(json_extract(detail, '$.cost_unknown'), 0) = 1
             THEN 1 ELSE 0 END
  ELSE 0 END), 0)`;

/*
 * 费用定格分类（AI-3）：单一 CASE 命中即止，渠道（AI_CHANNELS_SQL）与聚合
 * （AI_AGGREGATES_SQL）两个分组维度共用同一表达式，避免出现第二套费用判定。
 * 依赖调用方 CTE 先算好 billable / cost_type / cost_value / cost_unknown /
 * cost_unbilled 列（json_extract 均在 json_valid 守卫内，R-07）。
 */
export const AI_COST_CLASS_EXPR = `CASE
  WHEN billable = 1 AND cost_type IN ('integer', 'real')
       AND cost_value >= 0 AND cost_value <= 1000000000000
    THEN 'known'
  WHEN billable = 1 AND cost_type IS NOT NULL THEN 'invalid'
  WHEN billable = 1 AND COALESCE(cost_unknown, 0) = 1 THEN 'unknown_key'
  WHEN billable = 1 AND COALESCE(cost_unbilled, 0) = 1 THEN 'unbilled'
  WHEN billable = 1 THEN 'no_key'
  ELSE 'none'
END`;

/* count_tokens 是免费计数接口，token 口径与 1.13 保持一致，不并入消耗。 */
export const AI_TOKEN_ROW_CONDITION = `path NOT LIKE '%/count\\_tokens' ESCAPE '\\'`;

/* 协议判定：detail.protocol 优先，其次按路径推断，最后按 Anthropic 不扣减。
 * JSON 读取放在 json_valid 的 THEN 分支，不依赖 AND 求值顺序（R-07）。 */
const AI_ROW_PROTOCOL_EXPR = `CASE
  WHEN json_valid(detail) THEN
    CASE
      WHEN LOWER(COALESCE(json_extract(detail, '$.protocol'), '')) IN ('openai', 'anthropic')
        THEN LOWER(json_extract(detail, '$.protocol'))
      WHEN path LIKE '%/v1/chat/completions' OR path LIKE '%/v1/responses%'
        THEN 'openai'
      ELSE 'anthropic'
    END
  WHEN path LIKE '%/v1/chat/completions' OR path LIKE '%/v1/responses%'
    THEN 'openai'
  ELSE 'anthropic'
END`;
export const AI_ROW_CACHE_READ_EXPR = `CASE
  WHEN json_valid(detail)
    THEN COALESCE(CAST(json_extract(detail, '$.cache.read_tokens') AS INTEGER), 0)
  ELSE 0
END`;
export const AI_ROW_CACHE_WRITE_EXPR = `CASE
  WHEN json_valid(detail)
    THEN COALESCE(CAST(json_extract(detail, '$.cache.creation_tokens') AS INTEGER), 0)
  ELSE 0
END`;
/*
 * OpenAI / Responses 的 input_tokens 包含缓存命中；计费输入要扣除缓存读取，
 * 避免缓存部分既算输入又算缓存读。Anthropic 的 input_tokens 本身不含缓存，
 * 保持原值。缓存读取 > 输入时按 0 处理，不做二次推断。
 */
export const AI_ROW_BILLABLE_INPUT_EXPR = `CASE
  WHEN ${AI_ROW_PROTOCOL_EXPR} = 'openai'
    THEN MAX(0, input_tokens - (${AI_ROW_CACHE_READ_EXPR}))
  ELSE input_tokens
END`;
