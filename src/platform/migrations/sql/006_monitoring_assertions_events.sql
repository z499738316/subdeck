-- 监控断言、维护窗口与状态页事件（4.10.0）：只新增表/列与索引，不改旧表、不改旧迁移。
-- 断言配置按普通监控配置明文保存（不含目标/URL/凭据）；失败原因只存固定原因码。
-- 维护/事件范围只存类型、监控 id 数组与分组名，不存目标/URL/备注以外的内容。
-- 回退到 4.9.0 必须同时恢复发布前 subdeck.db 与 secret.key（旧镜像遇到未知迁移会 fail-fast）。

ALTER TABLE service_monitors ADD COLUMN assertions_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE service_monitors ADD COLUMN last_failure_reason TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS monitor_maintenance_windows (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  title              TEXT NOT NULL,
  scope_type         TEXT NOT NULL DEFAULT 'all'
                       CHECK (scope_type IN ('all', 'monitors', 'group')),
  scope_monitor_ids  TEXT NOT NULL DEFAULT '[]',
  scope_group        TEXT NOT NULL DEFAULT '',
  starts_at          TEXT NOT NULL,
  ends_at            TEXT NOT NULL,
  note               TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_maintenance_windows_time
  ON monitor_maintenance_windows(starts_at, ends_at);

CREATE TABLE IF NOT EXISTS monitor_maintenance_notify_state (
  monitor_id   INTEGER PRIMARY KEY,
  pending_down INTEGER NOT NULL DEFAULT 0 CHECK (pending_down IN (0, 1)),
  updated_at   TEXT NOT NULL,
  FOREIGN KEY (monitor_id) REFERENCES service_monitors(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS status_page_events (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  title              TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'investigating'
                       CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
  scope_type         TEXT NOT NULL DEFAULT 'all'
                       CHECK (scope_type IN ('all', 'monitors', 'group')),
  scope_monitor_ids  TEXT NOT NULL DEFAULT '[]',
  scope_group        TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  resolved_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_status_page_events_status
  ON status_page_events(status, resolved_at);

CREATE TABLE IF NOT EXISTS status_page_event_updates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id   INTEGER NOT NULL,
  status     TEXT NOT NULL DEFAULT 'investigating'
               CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES status_page_events(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_status_page_event_updates_event
  ON status_page_event_updates(event_id, id);

CREATE TABLE IF NOT EXISTS resource_change_notify_state (
  resource_id      INTEGER PRIMARY KEY,
  last_notified_at TEXT NOT NULL,
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);
