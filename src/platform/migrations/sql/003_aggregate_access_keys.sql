-- 聚合多密钥（4.6.0）：新增访问密钥表与聚合迁移标记。
-- 只加不删：旧版本忽略新表/新列；存量 access_token 由应用层回填为默认密钥，
-- 回填成功后才把 access_keys_migrated 置 1（SQL 迁移不做加密与数据回填）。

CREATE TABLE aggregate_access_keys (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id      INTEGER NOT NULL,
  name              TEXT NOT NULL,
  remark            TEXT NOT NULL DEFAULT '',
  key_cipher        TEXT NOT NULL,
  key_hint          TEXT NOT NULL DEFAULT '',
  key_digest        TEXT NOT NULL,
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  is_legacy         INTEGER NOT NULL DEFAULT 0 CHECK (is_legacy IN (0,1)),
  last_used_at      TEXT,
  request_count     INTEGER NOT NULL DEFAULT 0,
  quota_enabled     INTEGER NOT NULL DEFAULT 0 CHECK (quota_enabled IN (0,1)),
  quota_rpm         INTEGER,
  quota_tpm         INTEGER,
  quota_concurrency INTEGER,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX uq_aggregate_access_keys_name
  ON aggregate_access_keys(aggregate_id, name COLLATE NOCASE);
CREATE UNIQUE INDEX uq_aggregate_access_keys_digest
  ON aggregate_access_keys(aggregate_id, key_digest);
CREATE INDEX idx_aggregate_access_keys_aggregate
  ON aggregate_access_keys(aggregate_id, enabled);

ALTER TABLE aggregates ADD COLUMN access_keys_migrated INTEGER NOT NULL DEFAULT 0
  CHECK (access_keys_migrated IN (0,1));
