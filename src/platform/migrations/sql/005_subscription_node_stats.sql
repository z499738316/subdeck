-- 订阅内容质量统计（4.9.0）：只新增表/索引，不改旧表、不改旧迁移。
-- 只保存计数摘要、时间与成员序列指纹；不保存节点名、服务器、端口、UUID/密码/路径/SNI、
-- 完整节点配置，也不保存节点身份哈希。节点身份只在解析进程内存中比较。
-- 回退到 4.8.0 必须同时恢复发布前 subdeck.db 与 secret.key（旧镜像遇到未知迁移会 fail-fast）。

CREATE TABLE subscription_node_stats (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id     INTEGER NOT NULL,
  format           TEXT NOT NULL DEFAULT 'mihomo' CHECK (format IN ('mihomo','singbox')),
  member_sequence  TEXT NOT NULL,
  stats_at         TEXT NOT NULL,
  node_count       INTEGER NOT NULL CHECK (node_count >= 0),
  dedupe_count     INTEGER NOT NULL CHECK (dedupe_count >= 0),
  duplicate_count  INTEGER NOT NULL CHECK (duplicate_count >= 0),
  protocol_counts  TEXT NOT NULL DEFAULT '{}',
  region_counts    TEXT NOT NULL DEFAULT '{}',
  partial          INTEGER NOT NULL DEFAULT 0 CHECK (partial IN (0,1)),
  unchanged        INTEGER NOT NULL DEFAULT 0 CHECK (unchanged IN (0,1)),
  repeat_count     INTEGER NOT NULL DEFAULT 0 CHECK (repeat_count >= 0),
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE INDEX idx_subscription_node_stats_series
  ON subscription_node_stats(aggregate_id, format, member_sequence, stats_at);
CREATE INDEX idx_subscription_node_stats_latest
  ON subscription_node_stats(aggregate_id, stats_at DESC, id DESC);

CREATE TABLE subscription_node_stats_state (
  aggregate_id     INTEGER NOT NULL,
  format           TEXT NOT NULL DEFAULT 'mihomo' CHECK (format IN ('mihomo','singbox')),
  last_attempt_at  TEXT,
  last_failure     TEXT,
  last_notified_at TEXT,
  member_epoch     INTEGER NOT NULL DEFAULT 0 CHECK (member_epoch >= 0),
  PRIMARY KEY (aggregate_id, format),
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE INDEX idx_subscription_node_stats_state_notified
  ON subscription_node_stats_state(aggregate_id, last_notified_at);
