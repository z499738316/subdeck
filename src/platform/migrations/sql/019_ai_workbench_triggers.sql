-- 迁移 019：AI 工作台触发器数据模型（Phase 2 批次 1）。
-- 用途：建触发器表 ai_workbench_triggers（本批只存储与只读投影，不接调度器与事件总线，
-- 「可建但不可执行」——已有行不产生任何运行，见 docs/ai-workbench-mcp.md）；
-- 运行表补触发器两列（迁移 017 预埋承诺，本批补齐）；能力注册表 source 约束扩为
-- 'route' + 'tool' 两种声明来源（非路由写提案工具，经同一校验与治理）。
-- 隐私口径：触发器表保存名称、类型、时间表达式、事件键、提示词模板与投递 / 去重 /
-- 过滤配置；不含任何凭据、上游地址或密钥——webhook_token 列本批恒空（Webhook 类型
-- 本批不开放创建，入口随后续批次启用），任何写路径与投影都不写入、不回传该列。
-- 约束：类型 / 启用状态枚举 CHECK 且带 DEFAULT（2.10.2 迁移器自增探针只插无默认值列，
-- 迁移 015/016/017 同判例）；触发器类型 CHECK 只放行本批开放创建的 cron 与 event
-- （Webhook 启用批次再随入口一并放开）；运行表 trigger_type 按数据模型草案保留三值。
-- 外键显式 ON DELETE 且各外键列建索引（基线约定）：触发器指定角色被删时置空（回落自动）；
-- 运行表 trigger_id 在触发器被删时置空、trigger_type 保留（冗余列用于追溯运行来源，
-- 依赖连接已开启 foreign_keys，见 src/platform/db.ts）。
-- 索引名统一 ai_workbench_ 前缀：idx_ai_workbench_triggers_enabled / _type / _agent、
-- idx_ai_workbench_runs_trigger。
-- 能力表 source CHECK 变更：SQLite 不能修改 CHECK，须建新表、显式列清单复制（含 id）、
-- 删旧表、改名、重建两个具名索引；该表无外键进出、无视图引用，不用 PRAGMA；
-- 复制逐行逐列保真（管理员覆盖列 enabled / description_override / role_visibility 与
-- stale / schema_hash 全部保留）。
-- 回滚口径：本批对既有表加列（ai_workbench_runs），回退到不含本迁移的旧镜像必须同时
-- 恢复发布前 subdeck.db 与 secret.key、迁移必跑、禁止只退镜像（docs/schema-3.0.md §10）；
-- 不提供自动回滚迁移；手工回退仅限演练环境并按表 / 索引名字面量、外键逆序操作
-- （先撤运行表新列与索引，再删触发器表；禁止按 ai_ 前缀清理）。

CREATE TABLE ai_workbench_triggers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE CHECK (
                    length(name) >= 1 AND length(name) <= 64),
  type            TEXT NOT NULL DEFAULT 'cron' CHECK (type IN ('cron', 'event')),
  schedule        TEXT CHECK (
                    schedule IS NULL OR (length(schedule) >= 1 AND length(schedule) <= 512)),
  event_key       TEXT CHECK (
                    event_key IS NULL OR (length(event_key) >= 1 AND length(event_key) <= 64)),
  webhook_token   TEXT,
  filter          TEXT NOT NULL DEFAULT '{}' CHECK (
                    length(filter) >= 2 AND length(filter) <= 8192),
  agent_id        INTEGER REFERENCES ai_workbench_agents(id) ON DELETE SET NULL,
  prompt_template TEXT NOT NULL CHECK (
                    length(prompt_template) >= 1 AND length(prompt_template) <= 8000),
  delivery        TEXT NOT NULL DEFAULT '{}' CHECK (
                    length(delivery) >= 2 AND length(delivery) <= 8192),
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_fired_at   INTEGER,
  dedupe          TEXT NOT NULL DEFAULT '{}' CHECK (
                    length(dedupe) >= 2 AND length(dedupe) <= 8192),
  created_by      TEXT NOT NULL DEFAULT 'proposal',
  created_at      INTEGER NOT NULL DEFAULT 0 CHECK (created_at >= 0),
  updated_at      INTEGER NOT NULL DEFAULT 0 CHECK (updated_at >= 0)
);

CREATE INDEX idx_ai_workbench_triggers_enabled
  ON ai_workbench_triggers(enabled);
CREATE INDEX idx_ai_workbench_triggers_type
  ON ai_workbench_triggers(type);
-- 外键列显式索引（基线约定：每个外键列必须有索引）。
CREATE INDEX idx_ai_workbench_triggers_agent
  ON ai_workbench_triggers(agent_id);

-- 运行表补触发器两列（迁移 017 注释预埋承诺）：ALTER TABLE 加列要求可空（默认 NULL），
-- 存量行两列全空；trigger_type 带枚举 CHECK 兜底。
ALTER TABLE ai_workbench_runs ADD COLUMN trigger_id
  INTEGER REFERENCES ai_workbench_triggers(id) ON DELETE SET NULL;
ALTER TABLE ai_workbench_runs ADD COLUMN trigger_type
  TEXT CHECK (trigger_type IN ('cron', 'event', 'webhook'));
CREATE INDEX idx_ai_workbench_runs_trigger
  ON ai_workbench_runs(trigger_id);

-- 能力注册表 source 约束扩展：'route'（路由声明）+ 'tool'（非路由写提案工具声明）。
-- 重建步骤：建新表（与迁移 016 逐列一致，仅 source CHECK 扩）→ 显式列清单复制（含 id）
-- → 删旧表 → 改名 → 重建两个具名索引（索引名全库唯一，须先删旧表再建，顺序不可颠倒）。
CREATE TABLE ai_workbench_capabilities_rebuild (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_name            TEXT NOT NULL UNIQUE CHECK (
                         length(tool_name) >= 2 AND length(tool_name) <= 64),
  operation_id         TEXT NOT NULL CHECK (length(operation_id) >= 1),
  method               TEXT NOT NULL DEFAULT 'GET' CHECK (
                         method IN ('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE')),
  path                 TEXT NOT NULL CHECK (length(path) >= 1 AND length(path) <= 500),
  description          TEXT NOT NULL CHECK (length(description) >= 20),
  input_schema         TEXT NOT NULL CHECK (length(input_schema) >= 2),
  risk                 TEXT NOT NULL DEFAULT 'read' CHECK (risk IN ('read', 'write', 'delete')),
  elevated             INTEGER NOT NULL DEFAULT 0 CHECK (
                         elevated IN (0, 1) AND (elevated = 0 OR risk = 'write')),
  enabled              INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  description_override TEXT,
  role_visibility      TEXT NOT NULL DEFAULT '[]',
  source               TEXT NOT NULL DEFAULT 'route' CHECK (source IN ('route', 'tool')),
  schema_hash          TEXT NOT NULL DEFAULT '',
  stale                INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
  created_at           INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at           INTEGER NOT NULL CHECK (updated_at >= 0)
);

INSERT INTO ai_workbench_capabilities_rebuild
  (id, tool_name, operation_id, method, path, description, input_schema, risk, elevated,
   enabled, description_override, role_visibility, source, schema_hash, stale,
   created_at, updated_at)
SELECT id, tool_name, operation_id, method, path, description, input_schema, risk, elevated,
       enabled, description_override, role_visibility, source, schema_hash, stale,
       created_at, updated_at
  FROM ai_workbench_capabilities;

DROP TABLE ai_workbench_capabilities;
ALTER TABLE ai_workbench_capabilities_rebuild RENAME TO ai_workbench_capabilities;

CREATE UNIQUE INDEX uq_ai_workbench_capabilities_operation
  ON ai_workbench_capabilities(operation_id);
CREATE INDEX idx_ai_workbench_capabilities_stale
  ON ai_workbench_capabilities(stale);
