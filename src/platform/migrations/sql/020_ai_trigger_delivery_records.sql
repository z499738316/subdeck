-- 迁移 020：触发器投递记录（Phase 2 批 2，T6-06 / T-N-05 / R7）。
-- 用途：触发器通知投递记录独立于既有 notification_deliveries 的 200 行窗口
-- （既有表只保留最新 200 行且 30 天，无法满足按运行编号追溯的保留要求）；
-- 每次投递可追溯到运行、触发器、渠道、结果、尝试次数与错误类别，不含标题与正文。
-- 隐私口径：不保存通知标题 / 正文 / 诊断摘要 / 提示词（只存错误类别固定短语），
-- 无凭据、无令牌；渠道编号为管理员审批过的投递配置引用。
-- 约束：结果枚举 CHECK（success/failed/skipped）、尝试次数 CHECK（0=skipped 未尝试、1–3=已投递）、外键显式 ON DELETE
-- 且外键列建索引（基线约定）；运行行删除级联删除投递记录（ON DELETE CASCADE，与 DDL 一致——m12 终审勘误）。
-- 保留期：独立于 200 行窗口（随工作台保留清理体系另行处理，本批不自动裁剪）。
-- 回滚口径：回退到不含本迁移的旧镜像必须同时恢复发布前 subdeck.db 与 secret.key、
-- 迁移必跑、禁止只退镜像；手工 drop 仅限演练环境并按表 / 索引名字面量操作。

CREATE TABLE ai_trigger_delivery_records (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id         INTEGER NOT NULL REFERENCES ai_workbench_runs(id) ON DELETE CASCADE,
  trigger_id     INTEGER NOT NULL,
  channel_id     INTEGER NOT NULL,
  status         TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'failed', 'skipped')),
  attempts       INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 0 AND attempts <= 3),
  error_kind     TEXT NOT NULL DEFAULT '',
  created_at     INTEGER NOT NULL DEFAULT 0 CHECK (created_at >= 0)
);

CREATE INDEX idx_ai_trigger_delivery_records_run
  ON ai_trigger_delivery_records(run_id);
CREATE INDEX idx_ai_trigger_delivery_records_trigger
  ON ai_trigger_delivery_records(trigger_id);
