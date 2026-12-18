-- 插件系统 MVP（L1 受限转换插件）：插件定义/源码/状态与规则聚合绑定。
-- 只增不删；不新增 DATA_DIR 插件目录；连续失败窗口/日志限频为内存状态。

CREATE TABLE plugins (
  id                  TEXT NOT NULL PRIMARY KEY,
  name                TEXT NOT NULL,
  version             TEXT NOT NULL,
  api_version         INTEGER NOT NULL DEFAULT 1 CHECK (api_version = 1),
  entry               TEXT NOT NULL DEFAULT 'index.mjs' CHECK (entry = 'index.mjs'),
  description         TEXT NOT NULL,
  hook                TEXT NOT NULL CHECK (hook = 'rules.output.transform'),
  source              TEXT NOT NULL,
  source_bytes        INTEGER NOT NULL CHECK (source_bytes >= 0),
  enabled             INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  auto_disabled       INTEGER NOT NULL DEFAULT 0 CHECK (auto_disabled IN (0, 1)),
  last_error_category TEXT CHECK (
    last_error_category IS NULL OR last_error_category IN (
      'timeout', 'crash', 'invalid_output', 'output_too_large',
      'input_too_large', 'busy', 'runner_error'
    )
  ),
  last_error_at       TEXT,
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  CHECK ((last_error_category IS NULL) = (last_error_at IS NULL))
);

CREATE TABLE plugin_aggregate_bindings (
  aggregate_id INTEGER NOT NULL PRIMARY KEY,
  plugin_id    TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE,
  FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
);

CREATE INDEX idx_plugin_aggregate_bindings_plugin
  ON plugin_aggregate_bindings(plugin_id);
