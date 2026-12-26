-- 迁移 018：AI 工作台提案表与知识块表（Phase 1 批次 3）。
-- 用途：
--   ai_workbench_proposals 承载写提案（payload / diff / 快照三列存脱敏后的请求体、变更对比与
--   删除前对象投影，均不含凭据；审计与事件不记值），快照为提案列（不单设快照表）。
--   ai_workbench_knowledge_chunks 承载随版本构建的文档知识块（入库前脱敏扫描，失败关闭）。
-- 隐私口径：这些表保存脱敏后的对话衍生内容与对象投影，备份产物随之敏感。
-- 约束：枚举列全部带 DEFAULT 与 CHECK（迁移器自增探针只插入无默认值列）；无 CASE…END、
--   无 IF NOT EXISTS；外键只在工作台表之间且显式 ON DELETE，每个外键列有索引。
-- 回滚口径（docs/schema-3.0.md §10）：生产回滚唯一口径为成对恢复发布前 subdeck.db 与
--   secret.key、迁移必跑、禁止只退镜像（旧代码遇未知迁移 fail-fast）。不提供回滚迁移文件；
--   手工 drop 仅限演练环境且按表 / 索引名字面量（外键逆序），禁按 ai_ 前缀清理。

CREATE TABLE ai_workbench_proposals (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  number_text        TEXT NOT NULL UNIQUE,
  run_id             INTEGER REFERENCES ai_workbench_runs(id) ON DELETE RESTRICT,
  conversation_id    INTEGER REFERENCES ai_workbench_conversations(id) ON DELETE SET NULL,
  tool_name          TEXT NOT NULL CHECK (length(tool_name) >= 2 AND length(tool_name) <= 64),
  operation_id       TEXT NOT NULL CHECK (length(operation_id) >= 1),
  method             TEXT NOT NULL DEFAULT 'POST' CHECK (method IN ('POST', 'PUT', 'PATCH', 'DELETE')),
  path               TEXT NOT NULL CHECK (length(path) >= 1 AND length(path) <= 500),
  capability_hash    TEXT NOT NULL DEFAULT '' CHECK (length(capability_hash) <= 128),
  kind               TEXT NOT NULL DEFAULT 'update'
                     CHECK (kind IN ('create', 'update', 'delete', 'toggle', 'merge', 'batch', 'config')),
  target_type        TEXT NOT NULL DEFAULT '' CHECK (length(target_type) <= 64),
  target_id          TEXT,
  target_revision    INTEGER,
  target_fingerprint TEXT,
  title              TEXT NOT NULL CHECK (length(title) >= 1 AND length(title) <= 200),
  payload            TEXT NOT NULL CHECK (length(payload) >= 2 AND length(payload) <= 262144),
  diff_json          TEXT,
  summary            TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 2000),
  risk               TEXT NOT NULL DEFAULT 'write' CHECK (risk IN ('read', 'write', 'delete')),
  elevated           INTEGER NOT NULL DEFAULT 0 CHECK (elevated IN (0, 1) AND (elevated = 0 OR risk = 'write')),
  status             TEXT NOT NULL DEFAULT 'awaiting_approval'
                     CHECK (status IN ('pending', 'awaiting_approval', 'executing', 'completed',
                                       'failed', 'rejected', 'cancelled')),
  proposal_revision  INTEGER NOT NULL DEFAULT 1 CHECK (proposal_revision >= 1),
  failure_kind       TEXT,
  retryable          INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
  attempts           INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  origin             TEXT NOT NULL DEFAULT '[]' CHECK (length(origin) >= 2 AND length(origin) <= 4096),
  snapshot_json      TEXT CHECK (snapshot_json IS NULL OR length(snapshot_json) <= 262144),
  snapshot_size      INTEGER,
  snapshot_taken_at  INTEGER,
  decided_by         TEXT,
  decided_at         INTEGER,
  executed_at        INTEGER,
  exec_result        TEXT,
  created_by         TEXT NOT NULL DEFAULT '' CHECK (length(created_by) <= 128),
  created_at         INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at         INTEGER NOT NULL DEFAULT 0 CHECK (updated_at >= 0),
  CHECK ((risk = 'delete') = (kind IN ('delete', 'batch')))
);

CREATE INDEX idx_ai_workbench_proposals_status
  ON ai_workbench_proposals(status, created_at);
CREATE INDEX idx_ai_workbench_proposals_run
  ON ai_workbench_proposals(run_id);
CREATE INDEX idx_ai_workbench_proposals_target
  ON ai_workbench_proposals(target_type, target_id);
CREATE INDEX idx_ai_workbench_proposals_conversation
  ON ai_workbench_proposals(conversation_id);

CREATE TABLE ai_workbench_knowledge_chunks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_path     TEXT NOT NULL CHECK (length(doc_path) >= 1 AND length(doc_path) <= 500),
  doc_version  TEXT NOT NULL CHECK (length(doc_version) >= 1 AND length(doc_version) <= 32),
  chunk_index  INTEGER NOT NULL CHECK (chunk_index >= 0),
  title        TEXT NOT NULL CHECK (length(title) >= 1 AND length(title) <= 500),
  content      TEXT NOT NULL CHECK (length(content) >= 1 AND length(content) <= 65536),
  content_hash TEXT NOT NULL DEFAULT '' CHECK (length(content_hash) <= 64),
  token_count  INTEGER NOT NULL DEFAULT 0 CHECK (token_count >= 0),
  built_at     INTEGER NOT NULL CHECK (built_at >= 0),
  UNIQUE (doc_path, doc_version, chunk_index)
);

CREATE INDEX idx_ai_workbench_knowledge_version
  ON ai_workbench_knowledge_chunks(doc_version);
