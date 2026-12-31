-- 迁移 023：AI 工作台外部 MCP 工具授权表（Phase 4 批 7 / F9）。
-- 用途：按角色显式授权可被 AI 工作台会话调用的外部 MCP 只读工具；行存在=已授权，
-- 默认 0 行=未授权。授权同时绑定工具定义指纹与服务器/开关状态指纹：定义变化或服务器
-- 配置轮换/启停/改名、工具开关变化后旧授权失效，须管理员重新保存授权（不静默复活）。
-- 隐私口径：只保存编号/工具名/两枚 SHA-256 指纹/创建者与时间；不保存 URL、host、header、
-- env、token、密文、工具描述或参数 schema。
-- 约束：agent_id 为工作台表真外键（ON DELETE CASCADE，角色删除事务内另显式删行）；
-- server_id 为跨域弱引用 mcp_servers.id（无外键，CHECK > 0，登记弱引用例外，id 自增不复用）；
-- tool_fingerprint / state_fingerprint 采用 016 同款 DEFAULT '' + 宽松长度 CHECK：
-- 2.10.2 迁移器 verifyAutoincrement 自增探针只插无 DEFAULT 的 NOT NULL 列，探针文本（约 23 字符）必须可插入；
-- 64 位小写 hex 非空由服务层强制校验（Q-05）；
-- tool_name 1–200 字符（缓存清洗后的 name）；created_by 默认 '' ≤128；created_at epoch 毫秒 ≥0。
-- 索引：唯一 uq_ai_workbench_external_mcp_grants(agent_id, server_id, tool_name)；
-- 普通 idx_ai_workbench_external_mcp_grants_server(server_id, tool_name)。
-- 回滚口径：本批为建表类（只新增表与索引，不改既有表）；回退到不含本迁移的旧镜像按生产
-- 统一口径必须成对恢复发布前 subdeck.db 与 secret.key、迁移必跑、禁止仅退镜像
-- （旧镜像遇未知迁移 023 fail-fast，docs/schema-3.0.md §10）；不提供自动回滚迁移；
-- 手工回退仅限演练环境并按表/索引名字面量逆序操作（先删索引
-- idx_ai_workbench_external_mcp_grants_server、uq_ai_workbench_external_mcp_grants，
-- 再删表 ai_workbench_external_mcp_grants，删 023 迁移记录后重放）；禁止按前缀通配清理。

CREATE TABLE ai_workbench_external_mcp_grants (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id          INTEGER NOT NULL REFERENCES ai_workbench_agents(id) ON DELETE CASCADE,
  server_id         INTEGER NOT NULL CHECK (server_id > 0),
  tool_name         TEXT NOT NULL CHECK (length(tool_name) >= 1 AND length(tool_name) <= 200),
  tool_fingerprint  TEXT NOT NULL DEFAULT '' CHECK (length(tool_fingerprint) <= 64),
  state_fingerprint TEXT NOT NULL DEFAULT '' CHECK (length(state_fingerprint) <= 64),
  created_by        TEXT NOT NULL DEFAULT '' CHECK (length(created_by) <= 128),
  created_at        INTEGER NOT NULL CHECK (created_at >= 0)
);

CREATE UNIQUE INDEX uq_ai_workbench_external_mcp_grants
  ON ai_workbench_external_mcp_grants(agent_id, server_id, tool_name);

CREATE INDEX idx_ai_workbench_external_mcp_grants_server
  ON ai_workbench_external_mcp_grants(server_id, tool_name);
