/*
 * AI 流量统计的只读查询（S4-1 自 src/logs.js 原样移出，SQL 文本逐字节不变）。
 *
 * since 一律走 ? 绑定；模板插值只有 sql.js 的模块常量与 bucketExpression()
 * 用 clamp 过的整数拼出的分桶表达式。较长的 SQL 放在模块常量里，只为满足函数行数上限。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { buildResourceMaps, groupAiChannels } from './ai-channels.js';
import type { buildAggregateMaps, buildAiAggregateStats } from './ai-aggregates.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import {
  AI_BILLABLE_REQUEST_CONDITION,
  AI_BILLABLE_REQUESTS_EXPR,
  AI_COST_CLASS_EXPR,
  AI_NONCHAT_INFERENCE_PATHS,
  AI_ROW_BILLABLE_INPUT_EXPR,
  AI_ROW_CACHE_READ_EXPR,
  AI_ROW_CACHE_WRITE_EXPR,
  AI_TOKEN_ROW_CONDITION,
  AI_UNIT_COST_UNKNOWN_EXPR,
  AI_UNIT_ESTIMATED_EXPR,
  AI_UNIT_REQUESTS_EXPR,
  AI_UNIT_SUM_EXPR,
} from './sql.js';

/* 各查询的 SQL 行形状：数值/计数由 SQL 聚合得出，读取方继续用 Number 归一。 */
type AiChannelGroupRow = Parameters<typeof groupAiChannels>[0][number];
type AiResourceRow = Parameters<typeof buildResourceMaps>[0][number];
type AggregateCatalogRow = Parameters<typeof buildAggregateMaps>[0][number];
type AiAggregateGroupRow = Parameters<typeof buildAiAggregateStats>[0][number];

interface AiTotalsRow {
  requests?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  billable_input_tokens?: unknown;
  cache_read_tokens?: unknown;
  cache_write_tokens?: unknown;
  stream_requests?: unknown;
  errors?: unknown;
  avg_first_byte_ms?: unknown;
  count_requests?: unknown;
  unit_characters?: unknown;
  unit_audio_seconds?: unknown;
  unit_images?: unknown;
  unit_video_seconds?: unknown;
  unit_tokens?: unknown;
  unit_requests?: unknown;
  unit_estimated_requests?: unknown;
  unit_cost_unknown_requests?: unknown;
  billable_requests?: unknown;
}

interface AiModelSqlRow {
  model?: string | null;
  requests?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  errors?: unknown;
  avg_first_byte_ms?: unknown;
  stream_requests?: unknown;
}

interface AiModelStatsRow {
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  errors: number;
  avgFirstByteMs: number;
  streamRequests: number;
}

interface AiSeriesRow {
  bucket?: string | null;
  input_tokens?: unknown;
  billable_input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_tokens?: unknown;
  cache_write_tokens?: unknown;
}

/*
 * AI 消耗聚合（1.13.0）：与图表同一时间窗口、同一时区口径（since 已由
 * windowStart(range, now, tz) 算出）。count_tokens 计入 requests，并单独
 * 给 countRequests 计数（用 path 尾段识别，detail JSON 不参与 SQL）。
 * token SUM 排除 count_tokens 行：它是免费计数接口且被 Claude Code 高频
 * 调用，其 input_tokens 是"被计数的输入"而非实际消耗，并入会虚增总量。
 * first_byte_ms=0 表示未采集到（老数据或上游无响应），不计入平均值。
 */
const AI_TOTALS_SQL = `SELECT
         COUNT(*) AS requests,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN input_tokens ELSE 0 END), 0) AS input_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN output_tokens ELSE 0 END), 0) AS output_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_BILLABLE_INPUT_EXPR} ELSE 0 END), 0) AS billable_input_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_READ_EXPR} ELSE 0 END), 0) AS cache_read_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_WRITE_EXPR} ELSE 0 END), 0) AS cache_write_tokens,
         COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests,
         COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
         COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
         COALESCE(SUM(CASE WHEN path LIKE '%/count\\_tokens' ESCAPE '\\' THEN 1 ELSE 0 END), 0) AS count_requests,
         ${AI_UNIT_SUM_EXPR('characters')} AS unit_characters,
         ${AI_UNIT_SUM_EXPR('audio_seconds')} AS unit_audio_seconds,
         ${AI_UNIT_SUM_EXPR('images')} AS unit_images,
         ${AI_UNIT_SUM_EXPR('video_seconds')} AS unit_video_seconds,
         ${AI_UNIT_SUM_EXPR('tokens')} AS unit_tokens,
         ${AI_UNIT_REQUESTS_EXPR} AS unit_requests,
         ${AI_UNIT_ESTIMATED_EXPR} AS unit_estimated_requests,
         ${AI_UNIT_COST_UNKNOWN_EXPR} AS unit_cost_unknown_requests,
         ${AI_BILLABLE_REQUESTS_EXPR} AS billable_requests
       FROM access_logs
       WHERE created_at >= ? AND kind = 'ai' AND ${AI_PROBE_EXCLUDED_CONDITION}`;

/*
 * AI 消耗按「渠道 + 模型」分组（1.26.0；AI-3 费用定格后只读定格值）。
 *
 * 渠道身份优先级与可用性面板一致：resource_id > resource_slug > 历史名称
 * （upstream_resource，缺失时用 modelName）；三者都没有的行单独归为
 * 「未记录渠道」，不按模型名猜测归属。分组键保留 ID/slug 前缀，避免两个
 * 同名资源或改名前后的记录被合并；展示名再按当前 resource 表解析。
 *
 * 费用归类（01 §4.4）：只对计费行（billable = 1）按固定顺序命中即止——
 * 合法 cost（A）→ cost 键在但不合法（B）→ cost_unknown（B）→
 * cost_unbilled（C，视同不存在）→ 其余为无键行（D，并入 B）。
 * D 用补集定义：只带计费方式/档位键或 cost_unbilled:false 的脏行
 * 也必须有归属，不能被漏计。所有 JSON 访问都包 json_valid（R-07），
 * json_extract 只出现在 `CASE WHEN json_valid(detail)` 的 THEN 分支，
 * 不放进 AND 链依赖求值顺序。
 * cost_class 的 CASE 自聚合维度（2026-12-01）起抽为 sql.js 的
 * AI_COST_CLASS_EXPR 共享常量，两维度同一来源，语义不变。
 */
const AI_CHANNELS_SQL = `WITH ai_rows AS (
         SELECT model, method, path, input_tokens, output_tokens, status,
                first_byte_ms, is_stream, detail,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.resource_id') END AS resource_id,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.resource_slug') END AS resource_slug,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.upstream_resource') END AS upstream_resource,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.modelName') END AS model_name,
                CASE WHEN json_valid(detail) THEN json_type(detail, '$.cost') END AS cost_type,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost') END AS cost_value,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost_unknown') END AS cost_unknown,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost_unbilled') END AS cost_unbilled,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.stream_error') END AS stream_error,
                CASE WHEN json_valid(detail)
                     THEN LOWER(COALESCE(json_extract(detail, '$.protocol'), '')) END AS protocol,
                CASE WHEN json_valid(detail)
                     THEN CAST(json_extract(detail, '$.cache.read_tokens') AS INTEGER) END AS cache_read,
                CASE WHEN json_valid(detail)
                     THEN CAST(json_extract(detail, '$.cache.creation_tokens') AS INTEGER) END AS cache_write,
                CASE WHEN ${AI_BILLABLE_REQUEST_CONDITION} THEN 1 ELSE 0 END AS billable
           FROM access_logs
          WHERE created_at >= ? AND kind = 'ai' AND ${AI_PROBE_EXCLUDED_CONDITION}
       ),
       flags AS MATERIALIZED (
         SELECT model, status, input_tokens, output_tokens, first_byte_ms, is_stream, detail,
                billable, upstream_resource, model_name,
                CASE
                  WHEN resource_id IS NOT NULL THEN 'id:' || CAST(resource_id AS TEXT)
                  WHEN COALESCE(resource_slug, '') <> '' THEN 'slug:' || resource_slug
                  WHEN COALESCE(upstream_resource, '') <> '' OR COALESCE(model_name, '') <> ''
                    THEN 'hist:' || COALESCE(NULLIF(upstream_resource, ''), model_name)
                  ELSE ''
                END AS channel_key,
                CASE
                  WHEN (CASE WHEN protocol IN ('openai', 'anthropic') THEN protocol
                             WHEN path LIKE '%/v1/chat/completions' OR path LIKE '%/v1/responses%'
                             THEN 'openai'
                             ELSE 'anthropic' END) = 'openai'
                  THEN MAX(0, input_tokens - COALESCE(cache_read, 0))
                  ELSE input_tokens
                END AS billable_input_value,
                CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN 1 ELSE 0 END AS token_row,
                CASE WHEN method = 'POST' AND status >= 200 AND status < 300
                      AND ${AI_NONCHAT_INFERENCE_PATHS}
                      AND COALESCE(stream_error, 0) = 0
                     THEN 1 ELSE 0 END AS unit_row,
                ${AI_COST_CLASS_EXPR} AS cost_class,
                cost_value, cost_unknown,
                COALESCE(cache_read, 0) AS cache_read_value,
                COALESCE(cache_write, 0) AS cache_write_value
           FROM ai_rows
       )
       SELECT channel_key, model,
              MAX(COALESCE(upstream_resource, '')) AS hist_name,
              MAX(COALESCE(model_name, '')) AS hist_model_name,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN token_row = 1 THEN input_tokens ELSE 0 END), 0) AS input_tokens,
              COALESCE(SUM(CASE WHEN token_row = 1 THEN output_tokens ELSE 0 END), 0) AS output_tokens,
              COALESCE(SUM(CASE WHEN token_row = 1 THEN billable_input_value ELSE 0 END), 0) AS billable_input_tokens,
              COALESCE(SUM(CASE WHEN token_row = 1 THEN cache_write_value ELSE 0 END), 0) AS cache_write_tokens,
              COALESCE(SUM(CASE WHEN token_row = 1 THEN cache_read_value ELSE 0 END), 0) AS cache_read_tokens,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples,
              COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests,
              COALESCE(SUM(CASE WHEN unit_row = 1 AND json_valid(detail) THEN COALESCE(CAST(json_extract(detail, '$.units.characters') AS REAL), 0) ELSE 0 END), 0) AS unit_characters,
              COALESCE(SUM(CASE WHEN unit_row = 1 AND json_valid(detail) THEN COALESCE(CAST(json_extract(detail, '$.units.audio_seconds') AS REAL), 0) ELSE 0 END), 0) AS unit_audio_seconds,
              COALESCE(SUM(CASE WHEN unit_row = 1 AND json_valid(detail) THEN COALESCE(CAST(json_extract(detail, '$.units.images') AS REAL), 0) ELSE 0 END), 0) AS unit_images,
              COALESCE(SUM(CASE WHEN unit_row = 1 AND json_valid(detail) THEN COALESCE(CAST(json_extract(detail, '$.units.video_seconds') AS REAL), 0) ELSE 0 END), 0) AS unit_video_seconds,
              COALESCE(SUM(CASE WHEN unit_row = 1 AND json_valid(detail) THEN COALESCE(CAST(json_extract(detail, '$.units.tokens') AS REAL), 0) ELSE 0 END), 0) AS unit_tokens,
              COALESCE(SUM(unit_row), 0) AS unit_requests,
              COALESCE(SUM(CASE WHEN unit_row = 1 AND json_valid(detail)
                                THEN CASE WHEN COALESCE(json_extract(detail, '$.usage_estimated'), 0) = 1
                                          THEN 1 ELSE 0 END
                                ELSE 0 END), 0) AS unit_estimated_requests,
              COALESCE(SUM(CASE WHEN unit_row = 1 AND COALESCE(cost_unknown, 0) = 1 THEN 1 ELSE 0 END), 0) AS unit_cost_unknown_requests,
              COALESCE(SUM(billable), 0) AS billable_requests,
              COALESCE(SUM(CASE WHEN cost_class = 'known' THEN cost_value ELSE 0 END), 0) AS snapshot_cost,
              COALESCE(SUM(CASE WHEN cost_class = 'known' THEN 1 ELSE 0 END), 0) AS snapshot_known_requests,
              COALESCE(SUM(CASE WHEN cost_class = 'invalid' THEN 1 ELSE 0 END), 0) AS snapshot_invalid_requests,
              COALESCE(SUM(CASE WHEN cost_class = 'unknown_key' THEN 1 ELSE 0 END), 0) AS snapshot_unknown_requests,
              COALESCE(SUM(CASE WHEN cost_class = 'no_key' THEN 1 ELSE 0 END), 0) AS snapshot_no_key_requests
         FROM flags
        GROUP BY channel_key, model`;

export function queryAiTotals(db: PlatformDatabase, since: string): AiTotalsRow {
  return db.prepare(AI_TOTALS_SQL).get(since) as AiTotalsRow; // SQL 聚合行形状（列名见 AI_TOTALS_SQL）
}

export function queryAiModels(db: PlatformDatabase, since: string): AiModelStatsRow[] {
  return (
    (
      db
        .prepare(
          `SELECT model,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN input_tokens ELSE 0 END), 0) AS input_tokens,
              COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN output_tokens ELSE 0 END), 0) AS output_tokens,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests
         FROM access_logs
        WHERE created_at >= ? AND kind = 'ai' AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY model
        ORDER BY requests DESC, model
        LIMIT 12`,
        )
        // SQL 列形状（列名见上方 SELECT）。
        .all(since) as AiModelSqlRow[]
    ).map((row) => ({
      model: row.model || '',
      requests: Number(row.requests) || 0,
      inputTokens: Number(row.input_tokens) || 0,
      outputTokens: Number(row.output_tokens) || 0,
      errors: Number(row.errors) || 0,
      avgFirstByteMs: Math.round(Number(row.avg_first_byte_ms) || 0),
      streamRequests: Number(row.stream_requests) || 0,
    }))
  );
}

export function queryAiChannels(db: PlatformDatabase, since: string): AiChannelGroupRow[] {
  return db.prepare(AI_CHANNELS_SQL).all(since) as AiChannelGroupRow[]; // SQL 列形状（列名见 AI_CHANNELS_SQL）
}

/*
 * AI 消耗按「聚合」分组（2026-12-01）：与 AI_CHANNELS_SQL 同窗口、同条件
 * （since + kind='ai' + 探测排除），不加 target_type='aggregate' 过滤——
 * 06-decision 裁决 2：写入侧 kind='ai' 只有 AI 网关一个来源，过滤是冗余防御。
 *
 * 归属身份按行内原始三元组（target_id / slug / target_name）分组；当前聚合
 * 名解析在 ai-aggregates.js 的 JS 侧完成（id → slug → 历史名阶梯，06-decision
 * 裁决 1：slug 命中即合并进 id 行，含停用/到期/无密钥聚合的 404 行）。
 * 费用沿用 AI_COST_CLASS_EXPR 同一分类（AI-3 定格口径，禁止回算）；
 * Token 与 ai.tokens.total 同口径（非缓存输入 + 输出 + 缓存读 + 缓存写，
 * 排除 count_tokens 行）。json_extract 均在 json_valid 守卫内（R-07）。
 */
const AI_AGGREGATES_SQL = `WITH ai_rows AS (
         SELECT created_at, target_id, slug, target_name, method, path,
                input_tokens, output_tokens, status, detail,
                CASE WHEN json_valid(detail) THEN json_type(detail, '$.cost') END AS cost_type,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost') END AS cost_value,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost_unknown') END AS cost_unknown,
                CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost_unbilled') END AS cost_unbilled,
                CASE WHEN json_valid(detail)
                     THEN LOWER(COALESCE(json_extract(detail, '$.protocol'), '')) END AS protocol,
                CASE WHEN json_valid(detail)
                     THEN CAST(json_extract(detail, '$.cache.read_tokens') AS INTEGER) END AS cache_read,
                CASE WHEN json_valid(detail)
                     THEN CAST(json_extract(detail, '$.cache.creation_tokens') AS INTEGER) END AS cache_write,
                CASE WHEN ${AI_BILLABLE_REQUEST_CONDITION} THEN 1 ELSE 0 END AS billable
           FROM access_logs
          WHERE created_at >= ? AND kind = 'ai' AND ${AI_PROBE_EXCLUDED_CONDITION}
       ),
       flags AS MATERIALIZED (
         SELECT target_id, slug, target_name, input_tokens, output_tokens, status,
                created_at, billable, cost_value,
                CASE
                  WHEN (CASE WHEN protocol IN ('openai', 'anthropic') THEN protocol
                             WHEN path LIKE '%/v1/chat/completions' OR path LIKE '%/v1/responses%'
                             THEN 'openai'
                             ELSE 'anthropic' END) = 'openai'
                  THEN MAX(0, input_tokens - COALESCE(cache_read, 0))
                  ELSE input_tokens
                END AS billable_input_value,
                CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN 1 ELSE 0 END AS token_row,
                COALESCE(cache_read, 0) AS cache_read_value,
                COALESCE(cache_write, 0) AS cache_write_value,
                ${AI_COST_CLASS_EXPR} AS cost_class
           FROM ai_rows
       )
       SELECT target_id, slug, target_name,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(SUM(CASE WHEN token_row = 1
                                THEN billable_input_value + output_tokens
                                     + cache_read_value + cache_write_value
                                ELSE 0 END), 0) AS total_tokens,
              MAX(created_at) AS last_at,
              COALESCE(SUM(CASE WHEN cost_class = 'known' THEN cost_value ELSE 0 END), 0) AS snapshot_cost,
              COALESCE(SUM(CASE WHEN cost_class = 'known' THEN 1 ELSE 0 END), 0) AS snapshot_known_requests,
              COALESCE(SUM(CASE WHEN cost_class = 'invalid' THEN 1 ELSE 0 END), 0) AS snapshot_invalid_requests,
              COALESCE(SUM(CASE WHEN cost_class = 'unknown_key' THEN 1 ELSE 0 END), 0) AS snapshot_unknown_requests,
              COALESCE(SUM(CASE WHEN cost_class = 'no_key' THEN 1 ELSE 0 END), 0) AS snapshot_no_key_requests
         FROM flags
        GROUP BY target_id, slug, target_name`;

export function queryAiAggregateRows(db: PlatformDatabase, since: string): AiAggregateGroupRow[] {
  return db.prepare(AI_AGGREGATES_SQL).all(since) as AiAggregateGroupRow[]; // SQL 列形状（列名见 AI_AGGREGATES_SQL）
}

/*
 * 当前聚合目录（id / slug / name）。不过滤 kind / enabled / hidden：归一阶梯
 * 只做身份解析（06-decision 裁决），停用与隐藏聚合的流量仍要合并进各自行。
 */
export function queryAggregates(db: PlatformDatabase): AggregateCatalogRow[] {
  return db.prepare('SELECT id, slug, name FROM aggregates').all() as AggregateCatalogRow[]; // SQL 列形状（id/slug/name）
}

export function queryAiResources(db: PlatformDatabase): AiResourceRow[] {
  return db
    .prepare(
      `SELECT id, slug, name,
              ai_model, ai_models, ai_model_type,
              ai_price_input, ai_price_output, ai_price_cache_write, ai_price_cache_read,
              ai_price_request, ai_multiplier, ai_pricing_configured,
              ai_billing_mode, ai_billing_expression,
              ai_billing_unit, ai_billing_unit_size, ai_billing_unit_price
         FROM resources WHERE kind = 'ai_model'`,
    )
    .all() as AiResourceRow[]; // SQL 列形状（列名见上方 SELECT）
}

export function queryAiSeriesRows(
  db: PlatformDatabase,
  bucketExpr: string,
  since: string,
): AiSeriesRow[] {
  return db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN input_tokens ELSE 0 END), 0) AS input_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_BILLABLE_INPUT_EXPR} ELSE 0 END), 0) AS billable_input_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN output_tokens ELSE 0 END), 0) AS output_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_READ_EXPR} ELSE 0 END), 0) AS cache_read_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_WRITE_EXPR} ELSE 0 END), 0) AS cache_write_tokens
         FROM access_logs
        WHERE created_at >= ? AND kind = 'ai' AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY bucket`,
    )
    .all(since) as AiSeriesRow[]; // SQL 列形状（列名见上方 SELECT）
}
