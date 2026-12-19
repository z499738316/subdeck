-- 插件系统 L2（受控插件宿主与插件管理）：插件元数据、版本记录与加密配置。
-- 只增不改；不触碰 L1 plugins / plugin_aggregate_bindings 表。

CREATE TABLE host_plugins (
  id                  TEXT NOT NULL PRIMARY KEY,
  name                TEXT NOT NULL,
  version             TEXT NOT NULL,
  type                TEXT NOT NULL CHECK (type IN ('connector', 'ai-adapter', 'utility')),
  description         TEXT NOT NULL DEFAULT '',
  enabled             INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  auto_update         INTEGER NOT NULL DEFAULT 0 CHECK (auto_update IN (0, 1)),
  auto_restart        INTEGER NOT NULL DEFAULT 0 CHECK (auto_restart IN (0, 1)),
  config_reload       TEXT NOT NULL DEFAULT 'restart' CHECK (config_reload IN ('restart', 'live')),
  data_version        INTEGER NOT NULL DEFAULT 1 CHECK (data_version >= 1),
  manifest_json       TEXT NOT NULL,
  source_kind         TEXT NOT NULL CHECK (source_kind IN ('git', 'upload')),
  source_repo_url     TEXT,
  source_path         TEXT,
  source_ref          TEXT,
  source_ref_kind     TEXT CHECK (source_ref_kind IS NULL OR source_ref_kind IN ('branch', 'tag', 'commit', 'default')),
  source_commit       TEXT,
  archive_sha256      TEXT,
  lockfile_sha256     TEXT,
  previous_version    TEXT,
  last_snapshot       TEXT,
  installed_at        TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  health_at           TEXT,
  last_error_category TEXT,
  last_error_at       TEXT,
  last_error_message  TEXT,
  last_status         TEXT NOT NULL DEFAULT 'stopped' CHECK (last_status IN ('stopped', 'running', 'error')),
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);

CREATE INDEX idx_host_plugins_status ON host_plugins(last_status);

CREATE TABLE host_plugin_versions (
  plugin_id       TEXT NOT NULL,
  version         TEXT NOT NULL,
  manifest_json   TEXT NOT NULL,
  source_kind     TEXT NOT NULL CHECK (source_kind IN ('git', 'upload')),
  source_repo_url TEXT,
  source_path     TEXT,
  source_ref      TEXT,
  source_ref_kind TEXT CHECK (source_ref_kind IS NULL OR source_ref_kind IN ('branch', 'tag', 'commit', 'default')),
  source_commit   TEXT,
  archive_sha256  TEXT,
  lockfile_sha256 TEXT,
  installed_at    TEXT NOT NULL,
  PRIMARY KEY (plugin_id, version),
  FOREIGN KEY (plugin_id) REFERENCES host_plugins(id) ON DELETE CASCADE
);

CREATE INDEX idx_host_plugin_versions_plugin ON host_plugin_versions(plugin_id, installed_at DESC);

CREATE TABLE host_plugin_configs (
  plugin_id     TEXT NOT NULL PRIMARY KEY,
  config_cipher TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  FOREIGN KEY (plugin_id) REFERENCES host_plugins(id) ON DELETE CASCADE
);
