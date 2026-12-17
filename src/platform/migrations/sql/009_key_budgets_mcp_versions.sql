-- 密钥级费用/用量限额（仅 AI 聚合）与 MCP 聚合独立版本历史/修订。
-- 只增不删：旧版本忽略新增列/表；不修改既有数据，不做加密或历史回填。

ALTER TABLE aggregate_access_keys ADD COLUMN budget_json TEXT;

ALTER TABLE mcp_aggregations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

CREATE TABLE mcp_aggregation_versions (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregation_id           INTEGER NOT NULL,
  version_no               INTEGER NOT NULL,
  created_at               TEXT NOT NULL,
  actor                    TEXT NOT NULL DEFAULT '',
  source                   TEXT NOT NULL,
  content_bytes            INTEGER NOT NULL DEFAULT 0,
  content_hash             TEXT NOT NULL,
  summary                  TEXT NOT NULL DEFAULT '{}',
  config_json              TEXT NOT NULL DEFAULT '{}',
  restored_from_version_no INTEGER,
  FOREIGN KEY (aggregation_id) REFERENCES mcp_aggregations(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX uq_mcp_aggregation_versions_agg_version
  ON mcp_aggregation_versions(aggregation_id, version_no);
CREATE INDEX idx_mcp_aggregation_versions_agg
  ON mcp_aggregation_versions(aggregation_id, version_no DESC);
CREATE INDEX idx_mcp_aggregation_versions_created
  ON mcp_aggregation_versions(created_at);
