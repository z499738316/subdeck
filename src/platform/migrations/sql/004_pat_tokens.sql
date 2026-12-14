-- 管理 API 个人访问令牌（PAT，4.7.0）：只新增表/索引，不改旧表、不改旧迁移。
-- 只保存 SHA-256 小写 hex 哈希与元数据；不存明文、前缀、末四位或任何可逆密文，
-- 不依赖 secret.key。未吊销名称不区分大小写唯一（含已过期）；已吊销名称可复用。

CREATE TABLE pat_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  permission   TEXT NOT NULL DEFAULT 'readonly' CHECK (permission IN ('readonly','readwrite')),
  token_hash   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT,
  last_used_at TEXT,
  revoked_at   TEXT
);

CREATE UNIQUE INDEX uq_pat_tokens_token_hash ON pat_tokens(token_hash);
CREATE UNIQUE INDEX uq_pat_tokens_name_active
  ON pat_tokens(name COLLATE NOCASE) WHERE revoked_at IS NULL;
CREATE INDEX idx_pat_tokens_revoked_at ON pat_tokens(revoked_at, id);
