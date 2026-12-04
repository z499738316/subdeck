---
status: archived
owner: dev
updated: 2026-12-04
canonical_for: []
supersedes: []
---

# 3.0-B2 数据迁移报告：2.10.2 → 3.0 baseline

- 基线：2.10.2 / `9652e8e`；任务：3.0-B1B2（B2 轨道）
- 范围：baseline schema、迁移 runner、2.10.2→3.0 一次性迁移器、`secret.key` fail-fast、备份/恢复/回滚演练、脱敏副本演练
- 非范围：不切换生产入口、不迁移业务路由、不部署；迁移只对副本/临时库执行

## 1. 结论

B2 交付了可演练的 3.0 数据基线：空库应用 41 张业务表 + `schema_migrations`；迁移器保留资源/聚合 ID、公开 slug、Token 哈希、密文原文、时间戳、订阅名、监控目标与管理员凭据；17 张派生/历史表默认重置，`audit_logs` 默认复制，`family_*` 跳过；迁移失败不发布目标、源库 SHA256 不变。备份/恢复/回滚、`secret.key` 缺失/长度/不匹配三态与脱敏副本演练均在本机临时目录完成。

## 2. 2.10.2 源表总览（41 张，逐表分类）

| # | 源表 | 分类 | 目标处理 | 列 |
| --- | --- | --- | --- | --- |
| 1 | `access_logs` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 2 | `aggregate_tvbox_cache` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 3 | `aggregate_versions` | 复制 | 显式逐列复制 | 11 列复制 |
| 4 | `aggregates` | 复制 | 显式逐列复制；不复制 `cached_content`、`cached_at` | 16 列复制 |
| 5 | `ai_upstream_keys` | 复制 | 显式逐列复制 | 13 列复制 |
| 6 | `ai_usage_counters` | 复制 | 显式逐列复制 | 18 列复制 |
| 7 | `audit_logs` | 复制 | 显式逐列复制 | 10 列复制 |
| 8 | `book_source_check_runs` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 9 | `book_source_checks` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 10 | `family_service_checks` | 跳过 | 只留在 2.10.2 备份 | 不读取 |
| 11 | `family_services` | 跳过 | 只留在 2.10.2 备份 | 不读取 |
| 12 | `holiday_cache` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 13 | `holiday_fetch_state` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 14 | `host_install_links` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 15 | `host_samples` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 16 | `hosts` | 复制 | 显式逐列复制 | 23 列复制 |
| 17 | `mcp_aggregation_servers` | 复制 | 显式逐列复制 | 14 列复制 |
| 18 | `mcp_aggregation_tools` | 复制 | 显式逐列复制 | 4 列复制 |
| 19 | `mcp_aggregations` | 复制 | 显式逐列复制 | 8 列复制 |
| 20 | `mcp_profile_tools` | 复制 | 显式逐列复制 | 3 列复制 |
| 21 | `mcp_profiles` | 复制 | 显式逐列复制 | 7 列复制 |
| 22 | `mcp_servers` | 复制 | 显式逐列复制 | 16 列复制 |
| 23 | `mcp_tokens` | 复制 | 显式逐列复制 | 15 列复制 |
| 24 | `mcp_tool_cache` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 25 | `mcp_tool_prefs` | 复制 | 显式逐列复制 | 4 列复制 |
| 26 | `notification_channels` | 复制 | 显式逐列复制 | 10 列复制 |
| 27 | `notification_deliveries` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 28 | `notification_event_state` | 复制 | 显式逐列复制 | 4 列复制 |
| 29 | `resource_versions` | 复制 | 显式逐列复制 | 13 列复制 |
| 30 | `resources` | 复制 | 显式逐列复制；不复制 `access_token`、`ai_key` | 49 列复制 |
| 31 | `service_heartbeats` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 32 | `service_monitors` | 复制 | 显式逐列复制 | 31 列复制 |
| 33 | `settings` | 复制（特殊） | 跳过 4 个旧 marker；其余键值复制 | 2 列 |
| 34 | `subscription_access_tokens` | 复制 | 显式逐列复制 | 3 列复制 |
| 35 | `subscription_checks` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 36 | `subscription_content_cache` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 37 | `subscription_states` | 复制 | 显式逐列复制 | 3 列复制 |
| 38 | `tvbox_cache` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 39 | `tvbox_check_runs` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 40 | `tvbox_checks` | 重置 | 目标空表；源行数仅统计 | 全列重置 |
| 41 | `tvbox_live_channels` | 重置 | 目标空表；源行数仅统计 | 全列重置 |

分类口径：复制 = 资产/配置；重置 = 派生/历史；跳过 = 旧家庭服务遗留。未知表不在 41 表指纹内，迁移器直接失败并报告表名。

## 3. 逐表/逐列映射

以下按 2.10.2 源表列出目标列；`不复制` 表示 legacy 列，只留在 2.10.2 备份。重置/跳过表不读取列值。

### access_logs

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。
- 派生 JSON 抽样：`detail`（失败只计数并重置）

### aggregate_tvbox_cache

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。
- 派生 JSON 抽样：`content`（失败只计数并重置）

### aggregate_versions

- 复制列（11）：`id`、`aggregate_id`、`version_no`、`created_at`、`actor`、`source`、`content_bytes`、`content_hash`、`summary`、`config_json`、`restored_from_version_no`
- JSON 校验：`summary`（object）、`config_json`（object）

### aggregates

- 复制列（16）：`id`、`slug`、`name`、`collection`、`rule_ids`、`rule_policies`、`options`、`access_token`、`enabled`、`revision`、`expires_at`、`created_at`、`updated_at`、`kind`、`config`、`hidden`
- 不复制：`cached_content`、`cached_at`
- JSON 校验：`rule_ids`（array）、`rule_policies`（object）、`options`（object）、`config`（object）

### ai_upstream_keys

- 复制列（13）：`id`、`resource_id`、`name`、`key_cipher`、`key_prefix`、`enabled`、`weight`、`sort`、`created_at`、`last_used_at`、`cooldown_until`、`failure_count`、`last_error_code`

### ai_usage_counters

- 复制列（18）：`scope_type`、`scope_id`、`period_type`、`period_key`、`tokens_in`、`tokens_out`、`requests`、`billable_requests`、`cost`、`cost_unknown`、`characters`、`audio_seconds`、`images`、`video_seconds`、`estimated_requests`、`soft_alert_at`、`hard_alert_at`、`updated_at`

### audit_logs

- 复制列（10）：`id`、`created_at`、`action`、`target_type`、`target_id`、`target_name`、`detail`、`username`、`ip`、`user_agent`
- JSON 校验：`detail`（object）

### book_source_check_runs

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。
- 派生 JSON 抽样：`scope_resource_ids`、`scope_names`、`skipped_resources`（失败只计数并重置）

### book_source_checks

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### family_service_checks

- 旧家庭服务遗留：不进入 baseline、不读取；只留在 2.10.2 备份。

### family_services

- 旧家庭服务遗留：不进入 baseline、不读取；只留在 2.10.2 备份。

### holiday_cache

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。
- 派生 JSON 抽样：`source_years`、`holidays_json`、`workdays_json`、`papers_json`、`warnings_json`（失败只计数并重置）

### holiday_fetch_state

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### host_install_links

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### host_samples

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### hosts

- 复制列（23）：`id`、`name`、`name_key`、`group_name`、`token_cipher`、`token_hash`、`token_hint`、`expires_at`、`tags`、`last_seen_at`、`last_seen_ms`、`last_ts`、`last_sample_json`、`last_agent_version`、`last_rotated_at`、`auto_update`、`last_upgrade_status`、`last_upgrade_from`、`last_upgrade_to`、`last_upgrade_error`、`last_upgrade_at`、`created_at`、`updated_at`
- JSON 校验：`tags`（array）、`last_sample_json`（object）
- 派生列：`last_sample_json`（无效则置空并计数）

### mcp_aggregation_servers

- 复制列（14）：`id`、`aggregation_id`、`name`、`slug`、`transport`、`config_cipher`、`host`、`enabled`、`last_check_status`、`last_check_at`、`last_error`、`last_error_code`、`created_at`、`updated_at`

### mcp_aggregation_tools

- 复制列（4）：`aggregation_id`、`server_id`、`tool_name`、`enabled`

### mcp_aggregations

- 复制列（8）：`id`、`name`、`slug`、`description`、`enabled`、`expires_at`、`created_at`、`updated_at`

### mcp_profile_tools

- 复制列（3）：`profile_key`、`tool_name`、`enabled`

### mcp_profiles

- 复制列（7）：`id`、`key`、`name`、`description`、`readonly`、`created_at`、`updated_at`

### mcp_servers

- 复制列（16）：`id`、`name`、`slug`、`transport`、`config_cipher`、`host`、`enabled`、`direct_enabled`、`builtin`、`locked`、`last_check_status`、`last_check_at`、`last_error`、`last_error_code`、`created_at`、`updated_at`

### mcp_tokens

- 复制列（15）：`id`、`name`、`endpoint_type`、`endpoint_id`、`profile`、`token_hash`、`token_prefix`、`scopes`、`tool_scope`、`rate_limit`、`expires_at`、`last_used_at`、`enabled`、`revoked_at`、`created_at`
- JSON 校验：`tool_scope`（array）

### mcp_tool_cache

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。
- 派生 JSON 抽样：`tools_json`（失败只计数并重置）

### mcp_tool_prefs

- 复制列（4）：`server_id`、`tool_name`、`enabled`、`updated_at`

### notification_channels

- 复制列（10）：`id`、`name`、`type`、`enabled`、`events`、`allow_private`、`config_encrypted`、`last_test_at`、`created_at`、`updated_at`
- JSON 校验：`events`（array）

### notification_deliveries

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### notification_event_state

- 复制列（4）：`event_type`、`event_key`、`object_name`、`last_dispatched_at`

### resource_versions

- 复制列（13）：`id`、`resource_id`、`version_no`、`created_at`、`actor`、`source`、`content_bytes`、`content_hash`、`summary`、`restored_from_version_no`、`payload_version`、`ai_flags`、`payload_encrypted`
- JSON 校验：`summary`（object）、`ai_flags`（object，允许空串，允许 NULL）

### resources

- 复制列（49）：`id`、`slug`、`name`、`kind`、`behavior`、`format`、`interval`、`description`、`content`、`enabled`、`revision`、`created_at`、`updated_at`、`source_url`、`source_auto_update`、`source_interval`、`source_synced_at`、`source_checked_at`、`source_error`、`rule_type`、`ai_protocol`、`ai_base_url`、`ai_model`、`ai_auth`、`ai_allow_private`、`ai_thinking_policy`、`ai_endpoints`、`ai_price_input`、`ai_price_output`、`ai_price_cache_write`、`ai_price_cache_read`、`ai_price_request`、`ai_multiplier`、`ai_pricing_configured`、`ai_billing_mode`、`ai_billing_expression`、`ai_billing_unit`、`ai_billing_unit_size`、`ai_billing_unit_price`、`ai_budget`、`ai_key_strategy`、`ai_model_type`、`ai_capabilities`、`ai_type_config`、`ai_limits`、`ai_models`、`tvbox_epg_template`、`tvbox_logo_template`、`merged_into`
- 不复制：`access_token`、`ai_key`
- JSON 校验：`ai_endpoints`（array）、`ai_capabilities`（array）、`ai_type_config`（object）、`ai_limits`（object）、`ai_models`（array）、`ai_budget`（object，允许空串）

### service_heartbeats

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### service_monitors

- 复制列（31）：`id`、`name`、`name_key`、`type`、`group_name`、`target_cipher`、`target_summary_cipher`、`method`、`expected_status`、`interval_seconds`、`timeout_seconds`、`retries`、`notify_enabled`、`enabled`、`status`、`last_checked_at`、`last_up_at`、`last_down_at`、`last_response_ms`、`last_error_type`、`last_http_status`、`cert_expires_at`、`last_redirects`、`last_attempts`、`last_notified_status`、`last_notified_at`、`last_notify_result`、`last_notify_detail`、`target_version`、`created_at`、`updated_at`

### settings

- 值列：`key`、`value`；不复制旧 marker：`publish_conversion_v1`、`subscription_content_cache_clear_v1`、`ai_base_url_merge_v1`、`mcp_schema_version`。
- 其余键（含管理员凭据、密文键与未知键）逐值复制；未知键名写运行期报告，不写值。

### subscription_access_tokens

- 复制列（3）：`name`、`secret_encrypted`、`updated_at`

### subscription_checks

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### subscription_content_cache

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### subscription_states

- 复制列（3）：`name`、`enabled`、`updated_at`

### tvbox_cache

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。
- 派生 JSON 抽样：`content`（失败只计数并重置）

### tvbox_check_runs

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。
- 派生 JSON 抽样：`scope_resource_ids`、`scope_names`（失败只计数并重置）

### tvbox_checks

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

### tvbox_live_channels

- 派生/历史表：目标保持空表；源行数写入报告计数，不读取/不校验值。

## 4. 资产保留与集合校验

- 保留：资源/聚合 ID、公开 slug、MCP Token 哈希、主机/服务监控 Token 哈希与密文、资源版本密文、订阅名、通知配置密文、时间戳、管理员凭据与关键 settings。
- 密文逐字节复制，不重加密；迁移器不向目标写 `secret.key`，目标 key 必须由操作者与 DB 成对放置。
- 校验集合：资源/聚合/MCP slug、主机与 MCP Token 哈希、全部密文列值、订阅名、监控目标密文；只把排序后集合的 SHA256 写报告。
- 显式 ID 复制后逐表插入探针（事务内回滚），自增 ID 必须大于当前最大值，防止 rowid/sqlite_sequence 回绕。

## 5. 演练结果摘要（本机临时目录，已脱敏）

- 源库：41 张业务表；迁移前后主库 SHA256 一致（4044f904d5c80ae5…，演练后一致：true）。
- 目标：42 张表（41 业务 + `schema_migrations`）；`integrity_check=ok`、`foreign_key_check` 为空。
- 复制表：22 张、共 31 行，逐表计数一致；settings 复制 6 个键、跳过 4 个 marker。
- 重置表：17 张，目标均为 0 行；audit_logs 保留 2 行。
- 集合摘要：资源 slug 2、聚合 slug 2、Token 哈希 2、密文 12、订阅名 2；两侧集合一致。
- 资产 JSON 校验/派生 JSON 抽样：阻断 0；派生重置计数 0。
- 幂等：同源重复迁移 `already_migrated`，目标 SHA256 不变；不同源指向已迁移目标退出 1。
- 回滚演练：备份 2.10.2 → 迁移成功 → `db-restore --force` 恢复旧备份，旧库可开、`integrity_check=ok`、关键表计数一致。
- 失败演练：源含 `-wal`/`-shm`/`-journal`、key 缺失/长度异常/不匹配、未知表/列、资产 JSON 失败均退出 1；目标不发布、源不变；`db-restore --force` 清理目标陈旧 `-wal`/`-shm`/`-journal`。

## 6. 已知限制

- 派生/历史默认重置：TVBox/聚合缓存、订阅内容快照、订阅/书源/TVBox 体检与批次、直播频道缓存、主机采样、一次性安装短链、服务心跳、访问日志、MCP 工具缓存、节假日缓存与抓取状态、通知投递历史。
- 会话不保留：B1/B2 仍用进程内会话，`auth_sessions` 只是预留空表；升级后需重新登录。
- `family_services`/`family_service_checks` 不迁移；旧家庭服务状态页已移除。
- legacy 列不迁移：`resources.ai_key`、`resources.access_token`、`aggregates.cached_content`、`aggregates.cached_at`。
- `.js` 迁移明确拒绝（`MIGRATION_JS_UNSUPPORTED`）；数据转换只在迁移器/离线脚本。
- 未做 `secret.key` 轮换/全量重加密；密文格式保持 2.10.2 的 AES-256-GCM v1。
- `hosts.last_sample_json` 无效时置空并计数；其余资产 JSON 失败阻断迁移。
- 不做生产迁移执行/部署；B9 按同一 CLI 演练后操作。

## 7. B3 接入说明

- 初始化：显式调用 `initDb({ dataDir, migrationsDir?, busyTimeoutMs?, keyPath? })`；import `src/platform/db.js` 无副作用。返回 `{db, dbPath, dataDir, applied, skipped}`。
- 启动顺序：先校验 `secret.key`（有密文才要求），再应用 baseline/迁移；失败早于监听与后台任务。
- 表：直接读写 baseline 的 41 张业务表；不再读 2.10.2 旧库；旧 HTTP/legacy 代码在 B7 前仍走旧 `src/db.js`，不得 import `src/platform/**`。
- 日志：B1 的 `x-request-id` / `error.requestId` 对应 `access_logs.request_id`、`audit_logs.request_id`（`TEXT NOT NULL DEFAULT ''`）；错误码到 DB 约束的映射由 B3 定义（唯一冲突→409、校验→422、不存在→404），不把 SQL 文本回给客户端。
- 派生数据：缓存/体检/采样/访问日志由 B3+ 重新生成；不要把它们当业务事实源。

## 8. 回滚步骤

1. 停止 3.0 服务。
2. 用 `db-restore --backup <BACKUP_DIR> --data-dir <DATA_DIR> --force` 恢复 2.10.2 DB + key（自动先建 `pre-restore` 备份）。
3. 校验 `integrity_check=ok`、关键表计数与备份 manifest 一致、key 配对。
4. 运行 2.10.2 服务；不做原地降级，3.0 新增列/表不影响旧代码读取。
5. 保留 3.0 目标与备份，确认稳定后再清理。

## 9. 不兼容变更（旧 → 新）

| 旧 | 新 |
| --- | --- |
| import `src/db.js` 即建库/迁移 | 显式 `initDb()`/CLI 初始化；import 无副作用 |
| 无 `schema_migrations`，`CREATE TABLE IF NOT EXISTS` + marker 演进 | `schema_migrations(version, name, checksum, applied_at)` + 顺序 SQL + checksum + 每步事务 |
| 直接打开 2.10.2 库长期使用 | 一次性迁移器进入 3.0 baseline；旧库只作备份 |
| 失败可能半套列/表 | 失败整体回滚；迁移器失败不发布目标 |
| `resources.ai_key`/`access_token`、`aggregates.cached_content`/`cached_at` | 不进入 baseline（AI Key 走 `ai_upstream_keys`） |
| 访问/审计日志无 request_id | 新增 `request_id TEXT NOT NULL DEFAULT ''` + 索引 |
| `family_services`/`family_service_checks` | 不进入 3.0；只留在 2.10.2 备份 |

## 10. 脱敏声明

- 本文与 `docs/schema-3.0.md`、`docs/migrations/3.0-upgrade.md` 不含密钥、token、密文/明文、真实 slug/域名或生产路径；演练只使用 `example.test` / TEST-NET / 哨兵与随机夹具 key。
- 运行期迁移报告只写表/列名、计数与 SHA256 摘要；settings 只列键名不列值。
