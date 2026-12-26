-- 迁移 016：AI 工作台能力注册表（Phase 1 批次 1）。
-- 只新增一张表与索引，不改任何既有表/列/数据。
-- 用途：路由 config.ai 声明经启动扫描落库的唯一数据载体；
-- 派生列（tool_name/operation_id/method/path/description/input_schema/risk/elevated/
-- source/schema_hash）由启动扫描维护，管理员覆盖列（enabled/description_override/
-- role_visibility）本批尚无写入口、恒为默认值；声明变更/移除只置 stale=1，不物理删除。
-- 隐私口径：只保存路由 AI 声明的元数据（工具名/描述/入参 schema/风险分级），
-- 不保存任何凭据、密钥、设置值或环境值；扫描不读取 settings/crypto/env。
-- 约束：risk/elevated/source/enabled/stale 由 CHECK 兜底（elevated 仅 risk=write 可为 1）；
-- method 为 HTTP 方法枚举 CHECK（批次 2 MIN-11）；tool_name 全库唯一；
-- operation_id 唯一索引 uq_ai_workbench_capabilities_operation（批次 2 MIN-6：
-- 能力身份键的数据库兜底；迁移 016 未进生产，就地在原普通索引位置改为唯一索引，
-- 不另开空转迁移）；stale 建索引（逾期清理评审用）。
-- 枚举列带 DEFAULT：2.10.2 迁移器的 autoincrement 探测行（跳过有默认值的列）
-- 不会触碰这些列的 CHECK，同时业务写入路径始终显式赋值（迁移 015 同一判例）。
-- schema_hash 无长度 CHECK：写入层恒为 64 位 SHA-256；DEFAULT '' 供迁移器探针跳过。
-- 回滚口径：回退到不含本迁移的旧镜像必须同时恢复发布前 subdeck.db 与 secret.key
-- （旧镜像遇到未知迁移会 fail-fast 拒绝启动，不能只退镜像）；
-- 不提供自动回滚迁移；手工 drop 仅限演练环境并按表名字面量操作（禁止按 ai_ 前缀清理）。

CREATE TABLE ai_workbench_capabilities (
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
  source               TEXT NOT NULL DEFAULT 'route' CHECK (source IN ('route')),
  schema_hash          TEXT NOT NULL DEFAULT '',
  stale                INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
  created_at           INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at           INTEGER NOT NULL CHECK (updated_at >= 0)
);

CREATE UNIQUE INDEX uq_ai_workbench_capabilities_operation
  ON ai_workbench_capabilities(operation_id);
CREATE INDEX idx_ai_workbench_capabilities_stale
  ON ai_workbench_capabilities(stale);
