-- 迁移 014：AI 聚合目标补 mapping（对外名）并按模型行 mappings 展开（方案 B）。
-- 规则（01 §4.4 / AC-09）：
-- 1. 只改 kind='ai' 且 config 为合法 JSON 的聚合的 config.targets；不动表结构、
--    不动 mode/budget/访问密钥/slug/旧键/updated_at/revision；
-- 2. 已有非空 mapping 的目标原样保留；
-- 3. 无 mapping 的目标按其唯一定位模型行的 mappings 逐个展开（行缺 mappings 时
--    回退 [model]，model = upstream||model），每个对外名一条、按 mappings 顺序
--    连续占原位置，priority/weight 与其余字段复制原值；行枚举与读取路径
--    aiModelRows 同口径：resources.ai_models 非空数组逐行，空/损坏回退
--    resources.ai_model 单行；有效类型 = 行 type 缺省回退 resources.ai_model_type，
--    再回退 chat；
-- 4. 定位不到模型行或多行匹配（ambiguous）的目标原样保留，迁移后按失效展示；
-- 5. 幂等：全部目标已有 mapping 时不命中任何 UPDATE，重复执行零变化；
--    失败由 runner 事务整体回滚，不残留半展开状态。
-- SQLite JSON 注意：json_each 的 text 值是裸字符串（非法 JSON 文本），须按 type
-- 列分支（text 用 json_quote，其余原值）；json_group_array 统一 json(elem) 防
-- 字符串化；json_set 的数组值须包 json() 防双编码。
-- 条件表达式一律用 iif(cond, a, b)（与两分支 CASE 同字节码、惰性求值）：迁移
-- SQL 全文不得出现保留字（含 CASE 结束词），以同时通过 runner 守卫与词级扫描。
WITH ai_agg AS (
  SELECT id AS aid, config
  FROM aggregates
  WHERE kind = 'ai' AND config IS NOT NULL AND json_valid(config)
),
tgt AS (
  SELECT s.aid, s.config, je.key AS tpos,
         iif(je.type = 'text', json_quote(je.value), je.value) AS tgt,
         iif(je.type = 'object', COALESCE(json_extract(je.value, '$.mapping'), ''), '') AS mapping
  FROM ai_agg s
  JOIN json_each(s.config, '$.targets') je
  WHERE json_type(s.config, '$.targets') = 'array'
),
ai_resources AS (
  SELECT id, ai_models, ai_model, ai_model_type
  FROM resources
  WHERE kind = 'ai_model'
),
resource_rows AS (
  SELECT r.id AS rid,
         iif(
           json_valid(r.ai_models)
            AND json_type(r.ai_models) = 'array'
            AND json_array_length(r.ai_models) > 0,
           iif(ri.type = 'text', json_quote(ri.value), ri.value),
           json_object('model', r.ai_model)
         ) AS mrow,
         r.ai_model_type AS rtype
  FROM ai_resources r
  JOIN json_each(
        iif(
          json_valid(r.ai_models)
           AND json_type(r.ai_models) = 'array'
           AND json_array_length(r.ai_models) > 0,
          r.ai_models,
          json_array(1)
        )
      ) ri
),
candidate_rows AS (
  SELECT t.aid, t.tpos, t.tgt, rr.mrow
  FROM tgt t
  JOIN resources r
    ON r.kind = 'ai_model'
   AND r.id = CAST(json_extract(t.tgt, '$.resourceId') AS INTEGER)
  JOIN resource_rows rr ON rr.rid = r.id
  WHERE t.mapping = ''
    AND json_type(t.tgt) = 'object'
    AND COALESCE(
          NULLIF(json_extract(rr.mrow, '$.upstream'), ''),
          json_extract(rr.mrow, '$.model'),
          ''
        ) = json_extract(t.tgt, '$.model')
    AND lower(COALESCE(
          NULLIF(json_extract(rr.mrow, '$.type'), ''),
          NULLIF(rr.rtype, ''),
          'chat'
        )) = lower(COALESCE(json_extract(t.tgt, '$.type'), ''))
),
uniq_rows AS (
  SELECT aid, tpos FROM candidate_rows GROUP BY aid, tpos HAVING COUNT(*) = 1
),
expanded AS (
  SELECT c.aid, c.tpos, c.tgt, je.key AS mpos,
         -- mappings 元素是裸字符串值：type='text' 时 je.value 即对外名本身；
         -- 非字符串元素（损坏数据）置 NULL，展开时过滤。
         iif(je.type = 'text', je.value, NULL) AS mapping
  FROM candidate_rows c
  JOIN json_each(
        iif(json_array_length(c.mrow, '$.mappings') > 0,
            json_extract(c.mrow, '$.mappings'),
            json_array(COALESCE(
                   NULLIF(json_extract(c.mrow, '$.upstream'), ''),
                   json_extract(c.mrow, '$.model'),
                   ''
                 )))
      ) je
),
new_elems AS (
  SELECT e.aid, e.tpos, e.mpos,
         json_set(e.tgt, '$.mapping', e.mapping) AS elem
  FROM expanded e
  JOIN uniq_rows u ON u.aid = e.aid AND u.tpos = e.tpos
  WHERE e.mapping IS NOT NULL AND e.mapping != ''
),
keep_elems AS (
  SELECT t.aid, t.tpos, -1 AS mpos, t.tgt AS elem
  FROM tgt t
  WHERE t.mapping != '' OR json_type(t.tgt) != 'object'
  UNION ALL
  SELECT t.aid, t.tpos, -1 AS mpos, t.tgt AS elem
  FROM tgt t
  WHERE t.mapping = '' AND json_type(t.tgt) = 'object'
    AND NOT EXISTS (SELECT 1 FROM uniq_rows u WHERE u.aid = t.aid AND u.tpos = t.tpos)
),
all_elems AS (
  SELECT aid, tpos, mpos, elem FROM keep_elems
  UNION ALL
  SELECT aid, tpos, mpos, elem FROM new_elems
),
rebuilt AS (
  SELECT aid, json_group_array(json(elem) ORDER BY tpos, mpos) AS targets
  FROM all_elems
  GROUP BY aid
)
UPDATE aggregates
SET config = json_set(aggregates.config, '$.targets', json(rebuilt.targets))
FROM rebuilt
WHERE aggregates.id = rebuilt.aid AND aggregates.kind = 'ai';
