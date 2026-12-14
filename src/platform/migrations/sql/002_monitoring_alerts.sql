-- 4.5.0 监控告警闭环（只做加法）。
--
-- 约定：
-- - 只新增可空列或带常量默认值的列，以及 CREATE TABLE IF NOT EXISTS；
-- - 不改 001 baseline、不重命名/删除列、不加触发器；
-- - 4.4.0 代码不认识这些列/表，省略写入仍可创建/更新主机，回退安全；
-- - 新表外键显式 ON DELETE CASCADE，删除主机/监控/聚合时清理对应去重状态。

-- 主机：资源告警配置（默认关闭）、开启时间（阈值连续计时从开启时刻起算）与离线通知状态。
ALTER TABLE hosts ADD COLUMN alert_enabled INTEGER NOT NULL DEFAULT 0 CHECK (alert_enabled IN (0,1));
ALTER TABLE hosts ADD COLUMN alert_cpu_pct INTEGER NOT NULL DEFAULT 90;
ALTER TABLE hosts ADD COLUMN alert_memory_pct INTEGER NOT NULL DEFAULT 90;
ALTER TABLE hosts ADD COLUMN alert_disk_pct INTEGER NOT NULL DEFAULT 90;
ALTER TABLE hosts ADD COLUMN alert_load_per_core REAL NOT NULL DEFAULT 2.0;
ALTER TABLE hosts ADD COLUMN alert_duration_minutes INTEGER NOT NULL DEFAULT 5;
ALTER TABLE hosts ADD COLUMN alert_enabled_at_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hosts ADD COLUMN offline_notified INTEGER NOT NULL DEFAULT 0 CHECK (offline_notified IN (0,1));
ALTER TABLE hosts ADD COLUMN offline_suppressed INTEGER NOT NULL DEFAULT 0 CHECK (offline_suppressed IN (0,1));
ALTER TABLE hosts ADD COLUMN offline_notice_at_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hosts ADD COLUMN offline_attempt_at_ms INTEGER NOT NULL DEFAULT 0;

-- 主机资源阈值：按（主机, 指标）记录投递尝试与最近成功告警时间（60 分钟冷却）。
-- 连续计时只在进程内进行（重启后重新开始），冷却/去重必须跨重启保留。
CREATE TABLE IF NOT EXISTS host_alert_state (
  host_id         INTEGER NOT NULL,
  metric          TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL DEFAULT '',
  last_alert_at   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (host_id, metric),
  FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
);

-- 服务证书提醒：按（监控, 证书到期时间, 档位）去重；续期后到期时间变化即重新计档。
CREATE TABLE IF NOT EXISTS service_cert_notice_state (
  monitor_id      INTEGER NOT NULL,
  cert_expires_at TEXT NOT NULL,
  tier            INTEGER NOT NULL,
  last_attempt_at TEXT NOT NULL DEFAULT '',
  sent_at         TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (monitor_id, cert_expires_at, tier),
  FOREIGN KEY (monitor_id) REFERENCES service_monitors(id) ON DELETE CASCADE
);

-- 聚合/MCP 聚合到期提醒：按（记录, 到期时间, 提醒类型）去重；续期后到期时间变化重新计档。
CREATE TABLE IF NOT EXISTS aggregate_expiry_notice_state (
  aggregate_id    INTEGER NOT NULL,
  expires_at      TEXT NOT NULL,
  kind            TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL DEFAULT '',
  sent_at         TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (aggregate_id, expires_at, kind),
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mcp_aggregate_expiry_notice_state (
  aggregation_id  INTEGER NOT NULL,
  expires_at      TEXT NOT NULL,
  kind            TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL DEFAULT '',
  sent_at         TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (aggregation_id, expires_at, kind),
  FOREIGN KEY (aggregation_id) REFERENCES mcp_aggregations(id) ON DELETE CASCADE
);
