-- 迁移 021：触发器值班总结预设标记（Phase 2 批次 3，N3 / T-D-01 / T-D-03）。
-- 用途：值班总结（每日 / 每周）= 带预设标记的普通触发器。标记来源封闭：
-- 只由服务端在执行「创建值班总结」提案时按固定常量写入（专用写工具 create_digest_trigger，
-- 模板 / 名称 / 类型 / 周期键全为服务端常量，工具入参无标记键）；预设标记不以名称、
-- 提示词内容特征或 JSON 键充当（T-D-01：伪造系统信任标签防线的数据库锚点）。
-- 同周期唯一仲裁（T-D-03）：部分唯一索引——同一 preset_key 至多一行（无论启停），
-- 数据库为最终仲裁；UNIQUE(name) 不能充当该约束（名称可改、可被普通触发器占用）。
-- 隐私口径：本迁移不加任何凭据或正文列；标记列只存固定常量短语。
-- 约束：可空（普通触发器恒 NULL）；CHECK 限值域（常量集合仅 daily/weekly 两个值，
-- m7 终审修复：CHECK 直接限值而非只限长——直改库塞任意串在列层即拒绝，不再依赖
-- 读取端 digestPeriodOf 判非预设 fail-closed 单层防线）；
-- 部分唯一索引带 WHERE（NULL 不参与唯一，与基线「外键列显式索引」一致另建普通索引无必要
-- ——本列为查询键非外键）。
-- 升级幂等：全部行 preset_key 为 NULL（升级后不存在值班总结触发器，不预置，AC-08-1）。
-- 回滚口径：本批对既有表加列，回退到不含本迁移的旧镜像必须同时恢复发布前 subdeck.db 与
-- secret.key、迁移必跑、禁止只退镜像（docs/schema-3.0.md §10）；不提供自动回滚迁移；
-- 手工回退仅限演练环境并按表 / 索引名字面量操作（先撤部分唯一索引，再撤列）。

ALTER TABLE ai_workbench_triggers ADD COLUMN preset_key
  TEXT CHECK (preset_key IS NULL OR preset_key IN ('daily', 'weekly'));

CREATE UNIQUE INDEX uq_ai_workbench_triggers_preset
  ON ai_workbench_triggers(preset_key)
  WHERE preset_key IS NOT NULL;
