---
status: current
owner: dev
updated: 2026-12-30
canonical_for: ["schema-3.0"]
supersedes: []
---

# Subdeck 3.0 数据库 schema

> 本文件是 3.0 baseline 的唯一 schema 事实源。基线 SQL 在 `src/platform/migrations/sql/001_baseline_3_0.sql`，后续迁移 `002`–`023` 在该目录登记（清单见 §10）；runner 另建 `schema_migrations(version,name,checksum,applied_at)`。2.10.2 → 3.0 的逐表/逐列映射见内部审计报告（不随公开仓库发布），升级步骤见 `docs/archive/migrations/3.0-upgrade.md`（迁移 CLI 已随大版本清理移除，仅存档）。

## 1. 约定

- 表名沿用 2.10.2 业务名：实体表复数；`app_meta`、`*_cache`、`*_state`、`settings` 等配置/元数据表保留单数名（2.10.2 兼容例外）。
- 标识符全部小写 snake_case；实体主键 `id`（INTEGER PRIMARY KEY AUTOINCREMENT），自然键/复合键表在表结构中标出。
- 外键 `<entity>_id` 或同名自然键；每个外键显式 `ON DELETE`，外键列必须有索引（或由主键覆盖）。
- 时间列统一 `_at`（ISO 8601 UTC 字符串）；`_ms`/`_ts` 是 2.10.2 遗留 epoch 列，作为文档化例外保留。
- 布尔列统一 `INTEGER NOT NULL DEFAULT ... CHECK (x IN (0,1))`；repository 边界转换为 boolean。
- 索引 `idx_*`，唯一索引 `uq_*`；SQLite 复合主键自动索引 `sqlite_autoindex_*` 不在命名约束内。
- 密文只存在于本文件登记的密文列与 settings 密文键；`secret.key` 必须与 DB 成对备份，缺失时 fail-fast。

## 2. 表清单

| 表 | 领域 | 2.10.2 迁移 | 说明 |
| --- | --- | --- | --- |
| `access_logs` | derived | reset | 访问日志（重置） |
| `aggregate_access_keys` | asset | copy | 聚合公开访问密钥（多密钥密文 + 掩码 + HMAC 摘要，不存明文；4.6.0 密钥回填后旧 `access_token` 清空；003 新增） |
| `aggregate_expiry_notice_state` | config | copy | 聚合到期提醒去重状态（4.5.0 新增，002 迁移） |
| `aggregate_tvbox_cache` | derived | reset | 聚合 TVBox 缓存（重置） |
| `aggregate_versions` | asset | copy | 聚合版本历史 |
| `aggregates` | asset | copy | 聚合资产（公开链接只属于聚合） |
| `ai_upstream_keys` | asset | copy | AI 上游密钥池（密文） |
| `ai_request_samples` | derived | — | AI 请求采样脱敏摘要（4.11.0 新增，重置） |
| `ai_workbench_capabilities` | config | — | AI 工作台能力注册表（路由 config.ai 声明经启动扫描落库的派生表；不存凭据/设置值；016 新增，重置） |
| `ai_workbench_agents` | config | — | AI 工作台角色（六内置角色随迁移预置；提示词、工具策略、预算策略；017 新增，重置） |
| `ai_workbench_conversations` | runtime | — | AI 工作台会话（标题、软删标记；017 新增，重置） |
| `ai_workbench_runs` | runtime | — | AI 工作台运行（状态机 5 值、预算用量、用量明细、审计快照；删除会话后保留元数据行；017 新增，重置） |
| `ai_workbench_messages` | runtime | — | AI 工作台消息时间线（用户/助手/澄清/系统注记；随会话级联删除；017 新增，重置） |
| `ai_workbench_run_events` | runtime | — | AI 工作台运行事件（写入侧脱敏的单行 JSON；SSE 回放与工具调用分批同源；017 新增，重置） |
| `ai_workbench_proposals` | runtime | — | AI 工作台提案（状态机 7 值、请求体/对比/快照列脱敏后存储、执行结果与编号 PB- 6 位；018 新增，重置） |
| `ai_workbench_knowledge_chunks` | runtime | — | AI 工作台知识块（随版本构建的文档片段、内容哈希判重、三列唯一；018 新增，重置） |
| `ai_workbench_triggers` | runtime | — | AI 工作台触发器（定时 / 事件两类，名称唯一；批 2 起接调度执行，`webhook_token` 列恒空；019 新增，重置） |
| `ai_trigger_delivery_records` | runtime | — | 触发器通知投递记录（运行 / 触发器 / 渠道 / 结果 / 尝试次数 / 错误类别；不含标题正文与提示词；020 新增，运行行删除级联清除） |
| `ai_workbench_outputs` | runtime | — | AI 工作台产出（看板组件 / 报表订阅 / 事故复盘，标题全库唯一；只存定义、投递渠道编号与引擎生成的 `content`（≤128 KiB，报表全文/复盘取证草稿），不含凭据；可创建/修改/删除/启停，启用后受总开关控制由执行引擎生成与投递，批 3 前端展示；022 新增，重置） |
| `ai_workbench_external_mcp_grants` | runtime | — | AI 工作台外部 MCP 工具按角色授权（`agent_id` 级联删除、`server_id` 弱引用无外键、`tool_name` + 双指纹，不存地址/header/凭据；023 新增，重置） |
| `ai_usage_counters` | config | copy | AI 用量计数 |
| `app_meta` | metadata | metadata | schema 来源/源 SHA256 等元数据；含订阅待清理键与插件宿主订阅本地元数据键（哈希键，不含名称明文/内容） |
| `audit_logs` | history | copy | 审计历史（默认复制） |
| `auth_sessions` | metadata | metadata | 管理员会话（token 哈希，持久化） |
| `book_source_check_runs` | derived | reset | 书源体检批次（重置） |
| `book_source_checks` | derived | reset | 书源体检（重置） |
| `holiday_cache` | derived | reset | 节假日缓存（重置） |
| `holiday_fetch_state` | derived | reset | 节假日抓取状态（重置） |
| `host_alert_state` | config | copy | 主机资源阈值告警冷却/去重状态（4.5.0 新增，002 迁移） |
| `host_install_links` | derived | reset | 一次性安装短链（重置） |
| `host_plugin_configs` | asset | — | L2 插件加密配置（整份配置 AES-256-GCM 密文，011 新增） |
| `host_plugin_versions` | asset | — | L2 插件版本记录（011 新增） |
| `host_plugins` | asset | — | L2 受控插件元数据与运行意图（011 新增） |
| `host_samples` | derived | reset | 主机采样（重置） |
| `hosts` | asset | copy | 主机资产（token 密文） |
| `mcp_aggregate_expiry_notice_state` | config | copy | MCP 聚合到期提醒去重状态（4.5.0 新增，002 迁移） |
| `mcp_aggregation_servers` | asset | copy | MCP 聚合成员（密文配置） |
| `mcp_aggregation_tools` | asset | copy | MCP 聚合工具开关 |
| `mcp_aggregation_versions` | asset | copy | MCP 聚合版本历史（009 新增） |
| `mcp_aggregations` | asset | copy | MCP 聚合 |
| `mcp_profile_tools` | asset | copy | profile 工具开关 |
| `mcp_profiles` | asset | copy | MCP profile |
| `mcp_servers` | asset | copy | MCP 服务（密文配置） |
| `mcp_tokens` | asset | copy | MCP Token 哈希 |
| `mcp_tool_cache` | derived | reset | MCP 工具缓存（重置） |
| `mcp_tool_prefs` | asset | copy | 资源层工具开关 |
| `monitor_maintenance_windows` | config | copy | 维护窗口（范围/时间/备注，4.10.0 新增） |
| `monitor_maintenance_notify_state` | derived | reset | 维护期待补发通知状态（4.10.0 新增，重置） |
| `notification_channels` | asset | copy | 通知渠道（密文配置） |
| `notification_deliveries` | derived | reset | 通知投递历史（重置） |
| `notification_event_state` | config | copy | 通知事件限频状态 |
| `pat_tokens` | metadata | — | 管理 API 访问令牌（只存 SHA-256 与元数据，4.7.0 新增） |
| `resource_change_notify_state` | config | copy | 资源变更摘要冷却状态（4.10.0 新增） |
| `resource_versions` | asset | copy | 资源版本历史（密文 payload） |
| `resources` | asset | copy | 资源资产 |
| `schema_migrations` | metadata | metadata | 迁移版本记录（runner 创建，version/name/checksum/applied_at） |
| `service_cert_notice_state` | config | copy | 服务证书到期提醒档位去重状态（4.5.0 新增，002 迁移） |
| `service_heartbeats` | derived | reset | 服务心跳（重置） |
| `service_monitors` | asset | copy | 服务监控资产（目标密文） |
| `settings` | metadata | settings | 键值设置；密文只在登记键 |
| `status_page_events` | config | copy | 状态页事件（4.10.0 新增） |
| `status_page_event_updates` | config | copy | 状态页事件时间线（4.10.0 新增） |
| `subscription_access_tokens` | config | copy | 订阅独立访问密钥（密文） |
| `subscription_checks` | derived | reset | 订阅体检（重置） |
| `subscription_content_cache` | derived | reset | 订阅内容快照（重置） |
| `subscription_node_stats` | derived | — | 订阅节点质量统计（只存计数摘要，4.9.0 新增，重置） |
| `subscription_node_stats_state` | derived | — | 订阅节点统计失败/通知冷却状态（4.9.0 新增，重置） |
| `subscription_speedtest_results` | derived | — | 订阅节点测速结果（节点显示名/协议/层级/延迟/成败/失败类别；不存地址端口凭据；015 新增，重置） |
| `subscription_states` | config | copy | 订阅启停 |
| `tvbox_check_runs` | derived | reset | TVBox 体检批次（重置） |
| `tvbox_checks` | derived | reset | TVBox 体检（重置） |
| `tvbox_live_channels` | derived | reset | 直播频道缓存（重置） |

## 3. 领域分类与 ER 说明

- **asset**：需要迁移保留的业务资产（资源/聚合/版本/密钥/MCP/监控）。
- **config**：随资产一起复制的小型配置/状态（订阅启停、事件限频、用量计数）。
- **history**：合规历史，默认复制（`audit_logs`）。
- **derived**：可重建或有过期语义的数据，保留结构但迁移默认重置（见 §7）。
- **metadata**：`app_meta`/`auth_sessions`/`settings`。`auth_sessions` 保存管理员会话的 token 哈希，进程重启后登录态仍有效。

主要关系：`resources 1—N resource_versions / ai_upstream_keys`；`aggregates 1—N aggregate_versions / aggregate_tvbox_cache / subscription_content_cache`；`hosts 1—N host_samples / host_install_links`；`service_monitors 1—N service_heartbeats`、`service_monitors 1—N monitor_maintenance_notify_state`、`status_page_events 1—N status_page_event_updates`；`mcp_aggregations 1—N mcp_aggregation_servers / mcp_aggregation_versions`。非外键弱引用列（`resources.merged_into`、`tvbox_checks.resource_id`、`notification_deliveries.channel_id`、`mcp_tokens.endpoint_id`、`mcp_tool_prefs.server_id`、`mcp_profile_tools.profile_key`、日志 `target_id`）在 §5 登记例外。

## 4. 表结构

### access_logs

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| created_at | TEXT | 是 | — | — |
| kind | TEXT | 是 | — | — |
| target_type | TEXT | 是 | — | — |
| target_id | INTEGER | 否 | — | — |
| target_name | TEXT | 是 | '' | — |
| slug | TEXT | 是 | '' | — |
| variant | TEXT | 是 | '' | — |
| method | TEXT | 是 | '' | — |
| path | TEXT | 是 | '' | — |
| status | INTEGER | 是 | 0 | — |
| bytes | INTEGER | 是 | 0 | — |
| duration_ms | INTEGER | 是 | 0 | — |
| ip | TEXT | 是 | '' | — |
| user_agent | TEXT | 是 | '' | — |
| detail | TEXT | 是 | '{}' | JSON：JSON 对象（派生） |
| model | TEXT | 是 | '' | — |
| upstream_model | TEXT | 是 | '' | — |
| input_tokens | INTEGER | 是 | 0 | — |
| output_tokens | INTEGER | 是 | 0 | — |
| is_stream | INTEGER | 是 | 0 | — |
| first_byte_ms | INTEGER | 是 | 0 | — |
| request_id | TEXT | 是 | '' | — |

索引：`idx_access_logs_request_id` (request_id ASC)；`idx_access_logs_kind_model` (kind ASC, model ASC)；`idx_access_logs_target_created` (target_type ASC, target_id ASC, created_at ASC, id ASC)；`idx_access_logs_kind_created` (kind ASC, created_at ASC, id ASC)；`idx_access_logs_created` (created_at ASC, id ASC)
外键：无

### aggregate_tvbox_cache

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| aggregate_id | INTEGER | 否 | — | PK；FK → aggregates(id) ON DELETE CASCADE |
| content | TEXT | 是 | — | JSON：JSON 或文本内容（派生） |
| cached_at | TEXT | 是 | — | — |
| signature | TEXT | 是 | '' | — |
| last_error | TEXT | 否 | — | — |

索引：无
外键：`aggregate_id` → `aggregates`(id) ON DELETE CASCADE

### aggregate_versions

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| aggregate_id | INTEGER | 是 | — | FK → aggregates(id) ON DELETE CASCADE |
| version_no | INTEGER | 是 | — | — |
| created_at | TEXT | 是 | — | — |
| actor | TEXT | 是 | '' | — |
| source | TEXT | 是 | — | — |
| content_bytes | INTEGER | 是 | 0 | — |
| content_hash | TEXT | 是 | — | — |
| summary | TEXT | 是 | '{}' | JSON：JSON 对象 |
| config_json | TEXT | 是 | '{}' | JSON：脱敏版本快照或超 1 MiB 省略标记（`summary.contentOmitted=true`） |
| restored_from_version_no | INTEGER | 否 | — | 恢复来源版本号 |

索引：`idx_aggregate_versions_created` (created_at ASC)；`idx_aggregate_versions_aggregate` (aggregate_id ASC, version_no ASC)；`uq_aggregate_versions_aggregate_version` (aggregate_id ASC, version_no ASC)
外键：`aggregate_id` → `aggregates`(id) ON DELETE CASCADE

### aggregates

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| slug | TEXT | 是 | — | — |
| name | TEXT | 是 | — | — |
| collection | TEXT | 是 | — | — |
| rule_ids | TEXT | 是 | '[]' | JSON：JSON 数组（资源 id） |
| rule_policies | TEXT | 是 | '{}' | JSON：JSON 对象 |
| options | TEXT | 是 | '{}' | JSON：JSON 对象 |
| access_token | TEXT | 否 | — | 仅保留列兼容；启动迁移旧令牌到 `aggregate_access_keys` 成功后清空为 NULL，不再写入/读取明文；隐藏链接轮换只写密钥表；未迁移（缺 `secret.key`）保留旧值供重试并按零密钥 fail-closed |
| enabled | INTEGER | 是 | 1 | — |
| revision | INTEGER | 是 | 1 | — |
| expires_at | TEXT | 否 | — | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |
| kind | TEXT | 是 | 'substore' | — |
| config | TEXT | 是 | '{}' | JSON：JSON 对象（按 kind 的配置） |
| hidden | INTEGER | 是 | 0 | — |
| access_keys_migrated | INTEGER | 是 | 0 | 003：存量 access_token 已回填为默认密钥；启动时含隐藏链接一次性迁移，0 表示未迁移按零密钥处理 |

索引：`idx_aggregates_updated` (updated_at ASC)；`uq_aggregates_slug` (slug ASC)
外键：无

### aggregate_access_keys

> 领域：asset；003 新增。聚合公开访问密钥（多密钥）；`key_cipher` 为 AES-256-GCM 密文，`key_hint` 只保存末 4 位掩码，`key_digest` 为 HMAC-SHA256 摘要（同聚合值唯一）。不存明文。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK（AUTOINCREMENT，删除后不复用） |
| aggregate_id | INTEGER | 是 | — | 所属聚合 |
| name | TEXT | 是 | — | 1–40，同聚合不区分大小写唯一 |
| remark | TEXT | 是 | '' | 0–120，仅管理端展示 |
| key_cipher | TEXT | 是 | — | AES-256-GCM `v1.<iv>.<tag>.<data>` |
| key_hint | TEXT | 是 | '' | 掩码（最多末 4 位） |
| key_digest | TEXT | 是 | — | HMAC-SHA256，同聚合唯一 |
| enabled | INTEGER | 是 | 1 | 0/1 |
| is_legacy | INTEGER | 是 | 0 | 1=由旧 access_token 迁移的默认密钥 |
| last_used_at | TEXT | 否 | — | 最近一次认证通过（分钟级） |
| request_count | INTEGER | 是 | 0 | 累计请求数（含业务 4xx/5xx/304/HEAD/配额 429） |
| quota_enabled | INTEGER | 是 | 0 | 仅 AI 聚合；默认关闭 |
| quota_rpm | INTEGER | 否 | — | 1–10000，NULL=不限 |
| quota_tpm | INTEGER | 否 | — | 1–100000000，NULL=不限 |
| quota_concurrency | INTEGER | 否 | — | 1–1000，NULL=不限 |
| created_at | TEXT | 是 | — | ISO 8601 UTC |
| updated_at | TEXT | 是 | — | ISO 8601 UTC |
| budget_json | TEXT | 否 | — | 009：密钥级费用/用量限额（归一化预算 JSON；NULL=未配置，仅 AI 聚合允许） |

索引：`uq_aggregate_access_keys_name` (aggregate_id, name COLLATE NOCASE)；`uq_aggregate_access_keys_digest` (aggregate_id, key_digest)；`idx_aggregate_access_keys_aggregate` (aggregate_id, enabled)
外键：`aggregate_id` → `aggregates`

### ai_upstream_keys

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| resource_id | INTEGER | 是 | — | FK → resources(id) ON DELETE CASCADE |
| name | TEXT | 是 | — | — |
| key_cipher | TEXT | 是 | — | AES-256-GCM 密文 |
| key_prefix | TEXT | 是 | '' | — |
| enabled | INTEGER | 是 | 1 | — |
| weight | INTEGER | 是 | 10 | — |
| sort | INTEGER | 是 | 0 | — |
| created_at | TEXT | 是 | — | — |
| last_used_at | TEXT | 否 | — | — |
| cooldown_until | TEXT | 否 | — | — |
| failure_count | INTEGER | 是 | 0 | — |
| last_error_code | TEXT | 是 | '' | — |

索引：`idx_ai_upstream_keys_resource_sort` (resource_id ASC, sort ASC, id ASC)；`idx_ai_upstream_keys_resource` (resource_id ASC, id ASC)
外键：`resource_id` → `resources`(id) ON DELETE CASCADE

### ai_usage_counters

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| scope_type | TEXT | 是 | — | PK |
| scope_id | INTEGER | 是 | — | PK |
| period_type | TEXT | 是 | — | PK |
| period_key | TEXT | 是 | — | PK |
| tokens_in | INTEGER | 是 | 0 | — |
| tokens_out | INTEGER | 是 | 0 | — |
| requests | INTEGER | 是 | 0 | — |
| billable_requests | INTEGER | 是 | 0 | — |
| cost | REAL | 是 | 0 | — |
| cost_unknown | INTEGER | 是 | 0 | — |
| characters | INTEGER | 是 | 0 | — |
| audio_seconds | REAL | 是 | 0 | — |
| images | INTEGER | 是 | 0 | — |
| video_seconds | REAL | 是 | 0 | — |
| estimated_requests | INTEGER | 是 | 0 | — |
| soft_alert_at | TEXT | 否 | — | — |
| hard_alert_at | TEXT | 否 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：`idx_ai_usage_counters_period` (period_type ASC, period_key ASC)
外键：无

### ai_workbench_agents

> 领域：config；2.10.2 迁移：—（017 新增，重置）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | UNIQUE（1–64 字符） |
| builtin | INTEGER | 是 | 0 | CHECK (0/1) |
| system_prompt | TEXT | 是 | — | 角色提示词（固定安全块由运行时包裹） |
| model_override | TEXT | 否 | — | 为空取全局模型 |
| tool_policy | TEXT | 是 | '[]' | JSON 数组；空即无工具 |
| budget_policy | TEXT | 是 | '{}' | JSON 对象；空即继承全局默认 |
| enabled | INTEGER | 是 | 1 | CHECK (0/1) |
| revision | INTEGER | 是 | 1 | — |
| created_at | INTEGER | 是 | 0 | epoch 毫秒 |
| updated_at | INTEGER | 是 | 0 | epoch 毫秒 |

索引：`sqlite_autoindex_ai_workbench_agents_1` (name UNIQUE)
外键：无。六内置角色（值班诊断员 / 配置师 / 预算管家 / 事故复盘员 / 安全审计员 / 通用助手）随迁移幂等预置。

### ai_workbench_conversations

> 领域：runtime；2.10.2 迁移：—（017 新增，重置）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| title | TEXT | 是 | — | ≤200 字符 |
| status | TEXT | 是 | 'active' | CHECK (active/archived) |
| deleted_at | INTEGER | 否 | — | 软删标记（正文已清除，读取路径过滤） |
| created_at | INTEGER | 是 | 0 | epoch 毫秒 |
| updated_at | INTEGER | 是 | 0 | epoch 毫秒 |
| last_message_at | INTEGER | 是 | 0 | epoch 毫秒 |

索引：`idx_ai_workbench_conversations_last` (last_message_at DESC)
外键：无

### ai_workbench_runs

> 领域：runtime；2.10.2 迁移：—（017 新增，重置）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| conversation_id | INTEGER | 否 | — | FK → ai_workbench_conversations(id) ON DELETE SET NULL |
| source | TEXT | 是 | 'conversation' | CHECK (conversation/trigger) |
| agent_id | INTEGER | 否 | — | FK → ai_workbench_agents(id) ON DELETE SET NULL |
| agent_reason | TEXT | 是 | 'auto' | CHECK (auto/specified) |
| status | TEXT | 是 | 'running' | CHECK (running/completed/failed/aborted/budget_exceeded) |
| input | TEXT | 是 | — | 脱敏后的运行输入副本；删除会话置 `[已删除]` |
| title | TEXT | 是 | '' | ≤200 字符 |
| model | TEXT | 是 | '' | 角色覆盖或全局模型名 |
| error | TEXT | 否 | — | 固定文案 |
| budget_usage | TEXT | 是 | '{}' | 四维 used/limit/exceeded JSON |
| usage_json | TEXT | 是 | '[]' | 逐次模型调用用量明细 |
| tokens_in | INTEGER | 是 | 0 | — |
| tokens_out | INTEGER | 是 | 0 | — |
| cost | REAL | 是 | 0 | 估算成本 |
| rounds | INTEGER | 是 | 0 | — |
| tool_calls | INTEGER | 是 | 0 | — |
| event_cursor | INTEGER | 是 | 0 | 事件序号游标 |
| interrupted | INTEGER | 是 | 0 | CHECK (0/1) |
| summary_json | TEXT | 是 | '{}' | 关联对象数 / 检查数 / 工具调用数 |
| diagnosis_json | TEXT | 否 | — | 诊断结论结构 |
| started_by | TEXT | 是 | '' | 发起管理员用户名快照 |
| started_at | INTEGER | 否 | — | epoch 毫秒 |
| finished_at | INTEGER | 否 | — | epoch 毫秒 |
| created_at | INTEGER | 是 | 0 | — |
| trigger_id | INTEGER | 否 | — | FK → ai_workbench_triggers(id) ON DELETE SET NULL（可空默认 NULL；触发器被删后置空；019 补齐，ADD COLUMN 追加在表尾） |
| trigger_type | TEXT | 否 | — | 可空默认 NULL；触发器来源类型 CHECK (cron/event/webhook)；冗余列用于追溯，触发器删除后保留（019 补齐） |

索引：`uq_ai_workbench_runs_conversation_running`（部分唯一：conversation_id WHERE status='running'，会话内串行兜底）、`idx_ai_workbench_runs_conversation`、`idx_ai_workbench_runs_status`、`idx_ai_workbench_runs_agent`、`idx_ai_workbench_runs_trigger`（019）
外键：`conversation_id` → `ai_workbench_conversations`(id) ON DELETE SET NULL；`agent_id` → `ai_workbench_agents`(id) ON DELETE SET NULL；`trigger_id` → `ai_workbench_triggers`(id) ON DELETE SET NULL（017 预埋承诺的两列已随 019 补齐，替代原「不建触发器两列」注记）。

### ai_workbench_triggers

> 领域：runtime；2.10.2 迁移：—（019 新增，重置）
> 批次 1 建存储与只读投影，批次 2（Phase 2）接入调度执行：后台任务 `startAiTriggerScheduler`
> 周期评估 + 七类事件接入，启用行按调度 / 事件产生无人值守运行（`source='trigger'`）；
> 存量启用触发器在调度器首次启动时一次性停用（汇总审计 `ai.trigger.bootstrap_disabled`）。
> `webhook_token` 列恒空（Webhook 类型不开放创建，届时令牌由服务端生成、只存哈希或以
> secret.key 加密、任何接口不回显）；写操作无独立 REST 端点，一律经 AI 提案框架
> （`create_trigger` / `update_trigger` / `delete_trigger` / `toggle_trigger`，能力来源 `tool`）。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | UNIQUE；1–64 字 |
| type | TEXT | 是 | 'cron' | CHECK (cron/event)——Webhook 本批不开放创建 |
| schedule | TEXT | 否 | — | 可空默认 NULL；cron 表达式（type=cron 必填；1–512 字符；语法清单见 docs/ai-workbench-mcp.md） |
| event_key | TEXT | 否 | — | 可空默认 NULL；事件键（type=event 必填；≤64 字符；存在性校验随事件目录批次） |
| webhook_token | TEXT | 否 | — | 可空默认 NULL；Webhook 入口令牌（**本批恒空**；任何写路径与投影都不写入、不回传） |
| filter | TEXT | 是 | '{}' | 过滤条件 JSON（≤8192 字符；本批只做形状校验，不校验引用有效性） |
| agent_id | INTEGER | 否 | — | 可空默认 NULL；FK → ai_workbench_agents(id) ON DELETE SET NULL（指定角色被删回落「自动」） |
| prompt_template | TEXT | 是 | — | 提示词模板（1–8000 字；存储期不渲染） |
| delivery | TEXT | 是 | '{}' | 投递配置 JSON（≤8192 字符；本批只存不消费） |
| enabled | INTEGER | 是 | 1 | CHECK (0/1)；创建即启用（本批启用不执行） |
| last_fired_at | INTEGER | 否 | — | 可空默认 NULL；最近触发时间（**本批恒空**） |
| dedupe | TEXT | 是 | '{}' | 去重 / 冷却参数 JSON（≤8192 字符；本批只存不消费） |
| created_by | TEXT | 是 | 'proposal' | 恒为提案创建（触发器没有手工路径） |
| created_at | INTEGER | 是 | 0 | epoch 毫秒 |
| updated_at | INTEGER | 是 | 0 | epoch 毫秒 |
| preset_key | TEXT | 否 | — | 可空默认 NULL；值班总结预设键（`daily` / `weekly`；021 ADD COLUMN 追加；只由服务端常量写入、创建后不可变；普通触发器恒 NULL） |

索引：`UNIQUE(name)`（表内）、`idx_ai_workbench_triggers_enabled`、`idx_ai_workbench_triggers_type`、`idx_ai_workbench_triggers_agent`（外键列）、`uq_ai_workbench_triggers_preset`（迁移 021 部分唯一索引 `ON ai_workbench_triggers(preset_key) WHERE preset_key IS NOT NULL`——同周期值班总结至多一行，无论启停）
外键：`agent_id` → `ai_workbench_agents`(id) ON DELETE SET NULL。
注：批次 2 起 `last_fired_at` 由调度仲裁写入（到点占位；闸门拒绝回滚）；批次 3 起 `preset_key` 标记值班总结预设（`create_digest_trigger` 提案创建，内置模板不可修改）。

### ai_trigger_delivery_records

> 领域：runtime；2.10.2 迁移：—（020 新增，重置）
> 触发器通知投递记录（Phase 2 批 2）：独立于既有 `notification_deliveries` 200 行窗口，
> 按运行编号可追溯；隐私口径：不保存通知标题 / 正文 / 诊断摘要 / 提示词，只存错误类别固定短语；
> 运行行删除级联清除（ON DELETE CASCADE）；本批不自动裁剪。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| run_id | INTEGER | 是 | — | FK → ai_workbench_runs(id) ON DELETE CASCADE |
| trigger_id | INTEGER | 是 | — | 触发器编号（冗余列；触发器删除保留记录） |
| channel_id | INTEGER | 是 | — | 渠道编号（冗余列；渠道删除保留记录） |
| status | TEXT | 是 | 'success' | CHECK success/failed/skipped |
| attempts | INTEGER | 是 | 1 | CHECK 1–3 |
| error_kind | TEXT | 是 | '' | 固定错误类别短语（非自由文本） |
| created_at | INTEGER | 是 | 0 | epoch 毫秒 |

索引：`idx_ai_trigger_delivery_records_run` (run_id)、`idx_ai_trigger_delivery_records_trigger` (trigger_id)
外键：`run_id` → `ai_workbench_runs`(id) ON DELETE CASCADE

### ai_workbench_outputs

> 领域：runtime；2.10.2 迁移：—（022 新增，重置）
> AI 工作台产出：看板组件 `widget` / 报表订阅 `report` / 事故复盘 `postmortem` 三类数据对象。
> 可创建 / 修改 / 删除 / 启停并受总开关控制由执行引擎运行：报表订阅按计划以确定性模板生成
> Markdown 全文（写入 `content`）并投递摘要；事故复盘在关联状态页事件恢复后生成取证草稿
> （写入 `content`，不覆盖 `definition.markdown`）；看板组件 `content` 与 `last_generated_at`
> 恒空，读数按需只读查询。没有独立写 REST 端点：写操作一律经 AI 提案框架（`create_output` /
> `update_output` / `delete_output` / `toggle_output`，能力来源 `tool`）；只读项目录为端点 19/20
> （`GET /api/v1/ai-workbench/outputs` 与 `/:id`）与端点 21 读数（`/:id/readings`）。
> 隐私口径：保存标题、类型、定义（含复盘正文）、计划、投递配置与生成物正文；**不含任何
> 凭据、渠道地址或密钥**——`delivery` 只存渠道编号列表（`{ channelIds, deepLink }`），`content`
> 只存生成物正文；`definition` 为封闭形状（受控指标键 / 展示枚举 / 报告枚举 / 复盘正文），
> 不存任意 SQL。创建 / 修改 / 启用时校验渠道编号存在且启用、关联事件编号存在；存量悬空引用
> 不改数据，由启用闸门拦下并在只读详情派生显示（渠道名称「编号 N 渠道」/「关联事件不存在」）。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| type | TEXT | 是 | 'widget' | CHECK (widget/report/postmortem)（数据模型草案 §1 唯一事实） |
| title | TEXT | 是 | — | UNIQUE；1–64 字；跨类型全库唯一（按名称口述定位的唯一依据） |
| definition | TEXT | 是 | '{}' | 定义 JSON（≤131072 字符 DB 兜底；服务层规范化序列化 ≤64 KiB UTF-8 字节）；按类型封闭形状：widget `{metrics, range, display}` / report `{reportKind, period}` / postmortem `{markdown, sourceEventId}` |
| schedule | TEXT | 否 | — | 可空默认 NULL；仅 report 使用（1–512 字符；复用触发器同一受控 5 段 cron 解析器；按服务器本地时间） |
| delivery | TEXT | 是 | '{}' | 投递配置 JSON（≤8192 字符 DB 兜底；服务层 ≤4096 UTF-8 字节；`{ channelIds: 0–16 个正整数, deepLink?: 布尔 }`）；只存渠道编号，不存名称/地址/凭据；创建 / 修改 / 启用校验渠道存在且启用 |
| enabled | INTEGER | 是 | 1 | CHECK (0/1)；创建即启用（实际生成 / 投递受总开关约束；升级时存量启用行一次性停用，需逐个启用） |
| last_generated_at | INTEGER | 否 | — | 可空默认 NULL；最近生成时间（报表 / 复盘生成成功时更新；看板组件恒空；非负 CHECK） |
| content | TEXT | 否 | — | 可空默认 NULL；最近一次生成物正文（报表全文 / 复盘取证草稿；≤131072 字符 DB 兜底 / 128 KiB 字节服务层上限，超限拒绝不截断；看板组件恒空） |
| created_by | TEXT | 否 | — | 可空；经提案创建恒为 `'proposal'`（产出没有手工路径） |
| created_at | INTEGER | 是 | 0 | epoch 毫秒 |
| updated_at | INTEGER | 是 | 0 | epoch 毫秒 |

索引：`UNIQUE(title)`（表内）、`idx_ai_workbench_outputs_type` (`type`, `enabled`)
外键：无（`delivery.channelIds` 与 `definition.sourceEventId` 只在 JSON 内按编号存在；创建 / 修改 / 启用与生成前复核校验存在性；只读详情派生 `channelNames` 与 `sourceEventLabel`，悬空显示「编号 N 渠道」/「关联事件不存在」，不返回事件正文）。
注：三类 definition 的封闭形状与指标键枚举见 `docs/ai-workbench-mcp.md`；删除类提案需二次确认，执行前保存脱敏快照（不含 `content`）；审计动作为 `ai.output.created` / `updated` / `deleted` / `enabled` / `disabled` / `generated` / `generate_failed` / `delivered` / `deliver_failed` / `bootstrap_disabled`。

### ai_workbench_external_mcp_grants

> 领域：runtime；2.10.2 迁移：—（023 新增，重置）
> AI 工作台外部 MCP 工具按角色授权（Phase 4 批 7）：由设置页「AI 工作台 → 外部 MCP 工具」
> 经 `GET /api/v1/ai-workbench/external-tools` 与 `PUT /api/v1/ai-workbench/external-tools/grants`
> 全量替换写入（上限 100/角色），运行时独立解析器按行复核授权。
> 隐私口径：**不存服务器地址、header、配置密文、凭据、工具入参或结果**，只存工具名与两枚
> 指纹；不建 `server_id` 外键（弱引用，服务器删除不级联，服务层读取过滤并清理孤儿行）。
> 指纹：`tool_fingerprint` = 规范 JSON `{name, callName: originalName||name, inputSchema,
> annotations:{readOnlyHint,destructiveHint}}` 的 SHA-256（64 hex）；`state_fingerprint` =
> `{server:{transport, config_cipher_hash(sha256), enabled, updated_at}, pref:{enabled,
> updated_at}}` 的 SHA-256。服务器配置轮换/停用或工具偏好变更都会改变状态指纹，运行时实时
> 复核不匹配即拒绝并同次删除授权行；工具变更（名称/hash/只读声明）同理。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| agent_id | INTEGER | 是 | — | FK → ai_workbench_agents(id) ON DELETE CASCADE |
| server_id | INTEGER | 是 | — | 弱引用 mcp_servers(id)（无外键）；CHECK (server_id > 0) |
| tool_name | TEXT | 是 | — | 外部 MCP 服务器工具原名；1–200 字 CHECK |
| tool_fingerprint | TEXT | 是 | '' | 工具指纹（服务层写 SHA-256 64 hex；CHECK length ≤ 64，DDL 宽松兼容迁移器探针） |
| state_fingerprint | TEXT | 是 | '' | 服务器/偏好状态指纹（服务层写 64 hex；CHECK length ≤ 64） |
| created_by | TEXT | 是 | '' | 创建者（管理员用户名/系统；CHECK length ≤ 128） |
| created_at | INTEGER | 是 | — | epoch 毫秒；无 DEFAULT 由服务层写入；CHECK (created_at >= 0) |

索引：`uq_ai_workbench_external_mcp_grants` (agent_id, server_id, tool_name)（唯一）、`idx_ai_workbench_external_mcp_grants_server` (server_id, tool_name)
外键：`agent_id` → `ai_workbench_agents`(id) ON DELETE CASCADE；`server_id` 无外键（弱引用；服务器/授权生命周期解耦，回滚不连带删除 MCP 服务器）。
注：授权行不保存任何服务器配置或凭据；运行时调用经 MCP 窄端口（`src/modules/b5b/mcp/external-port.ts`）复核双指纹、只读声明（`annotations` 对象 ∧ `readOnlyHint===true` ∧ `destructiveHint!==true`）与缓存 schema 后才发起调用；审计动作为 `ai.external_mcp.grant_updated` / `called` / `denied` / `rate_limited`。

### ai_workbench_messages

> 领域：runtime；2.10.2 迁移：—（017 新增，重置）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| conversation_id | INTEGER | 是 | — | FK → ai_workbench_conversations(id) ON DELETE CASCADE |
| run_id | INTEGER | 否 | — | FK → ai_workbench_runs(id) ON DELETE SET NULL |
| role | TEXT | 是 | 'user' | CHECK (user/assistant/clarification/system_note) |
| content | TEXT | 是 | — | — |
| meta | TEXT | 否 | — | 澄清候选 / 诊断结构 / 中断原因 / 用户反馈（feedback）JSON |
| parent_id | INTEGER | 否 | — | — |
| interrupted | INTEGER | 是 | 0 | CHECK (0/1) |
| created_at | INTEGER | 是 | 0 | — |

索引：`idx_ai_workbench_messages_conversation` (conversation_id, id)、`idx_ai_workbench_messages_run` (run_id)
外键：`conversation_id` → `ai_workbench_conversations`(id) ON DELETE CASCADE；`run_id` → `ai_workbench_runs`(id) ON DELETE SET NULL

### ai_workbench_run_events

> 领域：runtime；2.10.2 迁移：—（017 新增，重置）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| run_id | INTEGER | 是 | — | FK → ai_workbench_runs(id) ON DELETE CASCADE |
| seq | INTEGER | 是 | — | ≥1；UNIQUE(run_id, seq) |
| type | TEXT | 是 | 'run.status' | CHECK（run.started / run.round / tool.call.started / tool.call.finished / message.delta / clarification / run.status / run.done / proposal.created） |
| payload | TEXT | 是 | — | 写入侧脱敏的单行 JSON（≥2 字符） |
| created_at | INTEGER | 是 | 0 | — |

索引：`idx_ai_workbench_run_events_run` (run_id, seq)；UNIQUE(run_id, seq) 自动索引 `sqlite_autoindex_ai_workbench_run_events_1`
外键：`run_id` → `ai_workbench_runs`(id) ON DELETE CASCADE。事件表 INSERT 在代码中恰一处（写入即脱敏）。这五张表保存对话正文与工具结果（脱敏后），备份产物随之敏感。


### ai_workbench_proposals

> 领域：runtime；2.10.2 迁移：—（018 新增，重置）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| number_text | TEXT | 是 | — | 人类可读编号 PB- + 6 位（= 自增主键派生，UNIQUE） |
| run_id | INTEGER | 否 | — | FK → ai_workbench_runs(id) ON DELETE RESTRICT |
| conversation_id | INTEGER | 否 | — | FK → ai_workbench_conversations(id) ON DELETE SET NULL |
| tool_name | TEXT | 是 | — | 能力工具名 |
| operation_id | TEXT | 是 | — | 能力 operationId（取能力表行） |
| method | TEXT | 是 | 'POST' | CHECK POST/PUT/PATCH/DELETE |
| path | TEXT | 是 | — | 能力路径形状（取能力表行） |
| capability_hash | TEXT | 是 | '' | 创建时能力 schema_hash（执行前复核 T11-05） |
| kind | TEXT | 是 | 'update' | CHECK create/update/delete/toggle/merge/batch/config |
| target_type | TEXT | 是 | '' | 对象类型 |
| target_id | TEXT | 否 | — | 目标标识 |
| target_revision | INTEGER | 否 | — | 目标版本（有版本号对象） |
| target_fingerprint | TEXT | 否 | — | 目标内容指纹（无版本号对象） |
| title | TEXT | 是 | — | 固定句式「提案 PB-xxxxxx · 动作 + 对象名称」 |
| payload | TEXT | 是 | — | 脱敏后的请求体 JSON（≤256KB，失败关闭） |
| diff_json | TEXT | 否 | — | 变更对比 JSON（脱敏后） |
| summary | TEXT | 是 | '' | 影响摘要 |
| risk | TEXT | 是 | 'write' | CHECK read/write/delete |
| elevated | INTEGER | 是 | 0 | CHECK 0/1 且仅 risk='write' 可为 1 |
| status | TEXT | 是 | 'awaiting_approval' | CHECK 7 值：pending/awaiting_approval/executing/completed/failed/rejected/cancelled |
| proposal_revision | INTEGER | 是 | 1 | 乐观锁版本号；每次迁移 +1 |
| failure_kind | TEXT | 否 | — | 失败类别（interrupted / target_changed / snapshot_too_large 等） |
| retryable | INTEGER | 是 | 0 | CHECK 0/1（可重试失败类别） |
| attempts | INTEGER | 是 | 0 | 执行尝试次数 |
| origin | TEXT | 是 | '[]' | 提案溯源 JSON（工具调用序号与对象类型，不记值） |
| snapshot_json | TEXT | 否 | — | 删除前快照（脱敏后，≤256KB，超限不截断） |
| snapshot_size | INTEGER | 否 | — | 快照字节数 |
| snapshot_taken_at | INTEGER | 否 | — | 快照时间 |
| decided_by | TEXT | 否 | — | 决定人（管理员用户名或 system） |
| decided_at | INTEGER | 否 | — | 决定时间 |
| executed_at | INTEGER | 否 | — | 执行完成时间 |
| exec_result | TEXT | 否 | — | 执行结果 JSON（已脱敏） |
| created_by | TEXT | 是 | '' | 发起人（管理员用户名快照） |
| created_at | INTEGER | 是 | — | epoch 毫秒 |
| updated_at | INTEGER | 是 | 0 | epoch 毫秒 |

索引：`idx_ai_workbench_proposals_status` (status, created_at)、`idx_ai_workbench_proposals_run` (run_id)、`idx_ai_workbench_proposals_target` (target_type, target_id)、`idx_ai_workbench_proposals_conversation` (conversation_id)；`number_text` 唯一自动索引
外键：`run_id` → `ai_workbench_runs`(id) ON DELETE RESTRICT；`conversation_id` → `ai_workbench_conversations`(id) ON DELETE SET NULL

### ai_workbench_knowledge_chunks

> 领域：runtime；2.10.2 迁移：—（018 新增，重置）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| doc_path | TEXT | 是 | — | 相对仓库根的文档路径（路径收窄，归档目录不入库） |
| doc_version | TEXT | 是 | — | 构建时 package.json 版本 |
| chunk_index | INTEGER | 是 | — | 块序（≥0） |
| title | TEXT | 是 | — | 标题锚点 |
| content | TEXT | 是 | — | 块正文（入库前脱敏扫描，失败关闭） |
| content_hash | TEXT | 是 | '' | 内容哈希（写入层 64 位 SHA-256，判重） |
| token_count | INTEGER | 是 | 0 | 估算 token 数 |
| built_at | INTEGER | 是 | — | 构建时间 |

索引：`idx_ai_workbench_knowledge_version` (doc_version)；UNIQUE(doc_path, doc_version, chunk_index) 自动索引
外键：无

### app_meta

> 领域：metadata；2.10.2 迁移：metadata

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| key | TEXT | 否 | — | PK |
| value | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：无
外键：无

### audit_logs

> 领域：history；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| created_at | TEXT | 是 | — | — |
| action | TEXT | 是 | — | — |
| target_type | TEXT | 是 | '' | — |
| target_id | INTEGER | 否 | — | — |
| target_name | TEXT | 是 | '' | — |
| detail | TEXT | 是 | '{}' | JSON：JSON 对象（脱敏摘要） |
| username | TEXT | 是 | '' | — |
| ip | TEXT | 是 | '' | — |
| user_agent | TEXT | 是 | '' | — |
| request_id | TEXT | 是 | '' | — |

索引：`idx_audit_logs_request_id` (request_id ASC)；`idx_audit_logs_action_created` (action ASC, created_at ASC)；`idx_audit_logs_created` (created_at ASC)
外键：无

### auth_sessions

> 领域：metadata；2.10.2 迁移：metadata

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | TEXT | 否 | — | PK |
| token_hash | TEXT | 是 | — | — |
| username | TEXT | 是 | — | — |
| created_at | TEXT | 是 | — | — |
| expires_at | TEXT | 是 | — | — |
| last_seen_at | TEXT | 否 | — | — |

索引：`uq_auth_sessions_token_hash` (token_hash ASC)
外键：无

### book_source_check_runs

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| run_id | TEXT | 否 | — | PK |
| trigger | TEXT | 是 | 'manual' | — |
| scope_mode | TEXT | 是 | 'all' | — |
| scope_resource_ids | TEXT | 是 | '[]' | JSON：JSON 数组（派生） |
| scope_names | TEXT | 是 | '[]' | JSON：JSON 数组（派生） |
| started_at | TEXT | 是 | — | — |
| finished_at | TEXT | 否 | — | — |
| total | INTEGER | 是 | 0 | — |
| checked | INTEGER | 是 | 0 | — |
| passed | INTEGER | 是 | 0 | — |
| suspect | INTEGER | 是 | 0 | — |
| unknown | INTEGER | 是 | 0 | — |
| not_started | INTEGER | 是 | 0 | — |
| cancelled | INTEGER | 是 | 0 | — |
| timed_out | INTEGER | 是 | 0 | — |
| interrupted | INTEGER | 是 | 0 | — |
| request_count | INTEGER | 是 | 0 | — |
| duration_ms | INTEGER | 是 | 0 | — |
| skipped_resources | TEXT | 是 | '[]' | JSON：JSON 数组（派生） |
| created_at | TEXT | 是 | — | — |

索引：`idx_book_source_check_runs_started` (started_at ASC)
外键：无

### book_source_checks

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| run_id | TEXT | 是 | '' | — |
| source_hash | TEXT | 是 | — | — |
| source_name | TEXT | 是 | '' | — |
| source_group | TEXT | 是 | '' | — |
| host | TEXT | 是 | '' | — |
| l2_host | TEXT | 是 | '' | — |
| status | TEXT | 是 | — | — |
| reason_code | TEXT | 是 | '' | — |
| stage | TEXT | 是 | '' | — |
| probe_level | TEXT | 是 | 'site' | — |
| http_status_l1 | INTEGER | 是 | 0 | — |
| http_status_l2 | INTEGER | 是 | 0 | — |
| attempts_l1 | INTEGER | 是 | 1 | — |
| attempts_l2 | INTEGER | 是 | 0 | — |
| redirects | INTEGER | 是 | 0 | — |
| elapsed_ms | INTEGER | 是 | 0 | — |
| body_bytes | INTEGER | 是 | 0 | — |
| truncated | INTEGER | 是 | 0 | — |
| trigger | TEXT | 是 | 'manual' | — |
| checked_at | TEXT | 是 | — | — |
| created_at | TEXT | 是 | — | — |

索引：`idx_book_source_checks_run` (run_id ASC)；`idx_book_source_checks_checked` (checked_at ASC)；`idx_book_source_checks_hash` (source_hash ASC, id ASC)
外键：无

### holiday_cache

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| year | INTEGER | 否 | — | PK |
| source | TEXT | 是 | — | — |
| source_years | TEXT | 是 | '[]' | JSON：JSON 数组（派生缓存） |
| holidays_json | TEXT | 是 | '[]' | JSON：JSON 数组（派生缓存） |
| workdays_json | TEXT | 是 | '[]' | JSON：JSON 数组（派生缓存） |
| fetched_at | TEXT | 是 | — | — |
| checked_at | TEXT | 是 | — | — |
| etag | TEXT | 是 | '' | — |
| last_modified | TEXT | 是 | '' | — |
| entries | INTEGER | 是 | 0 | — |
| payload_bytes | INTEGER | 是 | 0 | — |
| papers_json | TEXT | 是 | '[]' | JSON：JSON 数组（派生缓存） |
| status | TEXT | 是 | 'fresh' | — |
| warnings_json | TEXT | 是 | '[]' | JSON：JSON 数组（派生缓存） |

索引：无
外键：无

### holiday_fetch_state

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| source | TEXT | 是 | — | PK |
| year | INTEGER | 是 | — | PK |
| last_attempt_at | TEXT | 否 | — | — |
| last_success_at | TEXT | 否 | — | — |
| last_error_at | TEXT | 否 | — | — |
| last_error_code | TEXT | 是 | '' | — |
| last_error_host | TEXT | 是 | '' | — |
| last_http_status | INTEGER | 是 | 0 | — |
| next_retry_at | TEXT | 否 | — | — |
| consecutive_failures | INTEGER | 是 | 0 | — |

索引：无
外键：无

### host_install_links

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id_hash | TEXT | 否 | — | PK |
| host_id | INTEGER | 是 | — | FK → hosts(id) ON DELETE CASCADE |
| token_hash | TEXT | 是 | — | — |
| base_url | TEXT | 是 | — | — |
| expires_ms | INTEGER | 是 | — | epoch 毫秒/秒（_at 命名例外） |
| used_ms | INTEGER | 否 | — | epoch 毫秒/秒（_at 命名例外） |

索引：`idx_host_install_links_host` (host_id ASC)
外键：`host_id` → `hosts`(id) ON DELETE CASCADE

### host_samples

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| host_id | INTEGER | 是 | — | FK → hosts(id) ON DELETE CASCADE |
| received_ms | INTEGER | 是 | — | epoch 毫秒/秒（_at 命名例外） |
| ts | INTEGER | 是 | — | epoch 毫秒/秒（_at 命名例外） |
| cpu_pct | REAL | 是 | — | — |
| mem_total_bytes | INTEGER | 是 | — | — |
| mem_used_bytes | INTEGER | 是 | — | — |
| disk_total_bytes | INTEGER | 是 | — | — |
| disk_used_bytes | INTEGER | 是 | — | — |
| net_rx_total_bytes | INTEGER | 是 | — | — |
| net_tx_total_bytes | INTEGER | 是 | — | — |
| load1 | REAL | 是 | — | — |
| load5 | REAL | 是 | — | — |
| load15 | REAL | 是 | — | — |
| uptime_seconds | INTEGER | 是 | — | — |
| ip | TEXT | 是 | '' | — |

索引：`idx_host_samples_time` (received_ms ASC)；`idx_host_samples_host_time` (host_id ASC, received_ms ASC)
外键：`host_id` → `hosts`(id) ON DELETE CASCADE

### hosts

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | — |
| name_key | TEXT | 是 | — | — |
| group_name | TEXT | 是 | '' | — |
| token_cipher | TEXT | 是 | — | AES-256-GCM 密文 |
| token_hash | TEXT | 是 | — | — |
| token_hint | TEXT | 是 | '' | — |
| expires_at | TEXT | 否 | — | — |
| tags | TEXT | 是 | '[]' | JSON：JSON 数组（标签） |
| last_seen_at | TEXT | 否 | — | — |
| last_seen_ms | INTEGER | 是 | 0 | epoch 毫秒/秒（_at 命名例外） |
| last_ts | INTEGER | 是 | 0 | epoch 毫秒/秒（_at 命名例外） |
| last_sample_json | TEXT | 是 | '' | JSON：JSON 对象或空串（派生/可空/可重建）；派生/可空/可重建，不作为业务事实源 |
| last_agent_version | TEXT | 是 | '' | — |
| last_rotated_at | TEXT | 否 | — | — |
| auto_update | INTEGER | 是 | 0 | — |
| last_upgrade_status | TEXT | 是 | '' | — |
| last_upgrade_from | TEXT | 是 | '' | — |
| last_upgrade_to | TEXT | 是 | '' | — |
| last_upgrade_error | TEXT | 是 | '' | — |
| last_upgrade_at | TEXT | 是 | '' | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |
| alert_enabled | INTEGER | 是 | 0 | 资源告警开关（默认关闭；002 迁移） |
| alert_cpu_pct | INTEGER | 是 | 90 | CPU 使用率阈值（1–100） |
| alert_memory_pct | INTEGER | 是 | 90 | 内存使用率阈值（1–100） |
| alert_disk_pct | INTEGER | 是 | 90 | 磁盘使用率阈值（1–100） |
| alert_load_per_core | REAL | 是 | 2.0 | 每核 1 分钟负载阈值（0.1–100.0，1 位小数） |
| alert_duration_minutes | INTEGER | 是 | 5 | 连续满足时长（1–60 分钟） |
| alert_enabled_at_ms | INTEGER | 是 | 0 | 开启时刻；阈值只统计此后样本 |
| offline_notified | INTEGER | 是 | 0 | 已发离线通知且等待恢复（不受 90 天清理） |
| offline_suppressed | INTEGER | 是 | 0 | 抖动抑制中（不发离线也不发恢复） |
| offline_notice_at_ms | INTEGER | 是 | 0 | 最近一次离线通知时间 |
| offline_attempt_at_ms | INTEGER | 是 | 0 | 最近一次离线/恢复投递尝试时间（失败退避） |

索引：`idx_hosts_group` (group_name ASC)；`uq_hosts_token_hash` (token_hash ASC)；`uq_hosts_name_key` (name_key ASC)
外键：无

### mcp_aggregation_servers

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| aggregation_id | INTEGER | 是 | — | FK → mcp_aggregations(id) ON DELETE CASCADE |
| name | TEXT | 是 | — | — |
| slug | TEXT | 是 | — | — |
| transport | TEXT | 是 | — | — |
| config_cipher | TEXT | 是 | — | AES-256-GCM 密文 |
| host | TEXT | 是 | '' | — |
| enabled | INTEGER | 是 | 1 | — |
| last_check_status | TEXT | 是 | '' | — |
| last_check_at | TEXT | 否 | — | — |
| last_error | TEXT | 是 | '' | — |
| last_error_code | TEXT | 是 | '' | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：`idx_mcp_agg_servers_agg` (aggregation_id ASC)；`uq_mcp_aggregation_servers_aggregation_slug` (aggregation_id ASC, slug ASC)
外键：`aggregation_id` → `mcp_aggregations`(id) ON DELETE CASCADE

### mcp_aggregation_tools

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| aggregation_id | INTEGER | 是 | — | PK |
| server_id | INTEGER | 是 | — | PK |
| tool_name | TEXT | 是 | — | PK |
| enabled | INTEGER | 是 | 0 | — |

索引：无
外键：无

### mcp_aggregation_versions

> 领域：asset；009 新增。MCP 聚合独立版本历史（不复用 `aggregates`/`aggregate_versions`）；快照只含描述、成员非敏感字段与工具开关，经共享递归脱敏（不含任何凭据或 Token；展示/哈希为 `••••` 占位，字面 `••••` 保留）；单版本入库上限 1 MiB，超限时 `config_json` 仅存省略标记，保留 `content_bytes`/`content_hash` 并在 `summary.contentOmitted=true` 说明。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| aggregation_id | INTEGER | 是 | — | FK → mcp_aggregations(id) ON DELETE CASCADE |
| version_no | INTEGER | 是 | — | 聚合内单调递增 |
| created_at | TEXT | 是 | — | ISO 8601 UTC |
| actor | TEXT | 是 | '' | — |
| source | TEXT | 是 | — | `manual` / `restore` |
| content_bytes | INTEGER | 是 | 0 | 脱敏后快照文本字节数 |
| content_hash | TEXT | 是 | — | 脱敏规范化快照 SHA-1 |
| summary | TEXT | 是 | '{}' | JSON：变更字段摘要 |
| config_json | TEXT | 是 | '{}' | JSON：脱敏后的 MCP 快照 |
| restored_from_version_no | INTEGER | 否 | — | 恢复来源版本号 |

索引：`idx_mcp_aggregation_versions_created` (created_at ASC)；`idx_mcp_aggregation_versions_agg` (aggregation_id ASC, version_no ASC)；`uq_mcp_aggregation_versions_agg_version` (aggregation_id ASC, version_no ASC)
外键：`aggregation_id` → `mcp_aggregations`(id) ON DELETE CASCADE

### mcp_aggregations

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | — |
| slug | TEXT | 是 | — | — |
| description | TEXT | 是 | '' | — |
| enabled | INTEGER | 是 | 1 | — |
| expires_at | TEXT | 否 | — | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |
| revision | INTEGER | 是 | 1 | 009：配置修订（描述/成员/工具开关变更递增，用于恢复 If-Match） |

索引：`uq_mcp_aggregations_slug` (slug ASC)
外键：无

### mcp_profile_tools

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| profile_key | TEXT | 是 | — | PK |
| tool_name | TEXT | 是 | — | PK |
| enabled | INTEGER | 是 | 1 | — |

索引：无
外键：无

### mcp_profiles

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| key | TEXT | 是 | — | — |
| name | TEXT | 是 | — | — |
| description | TEXT | 是 | '' | — |
| readonly | INTEGER | 是 | 1 | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：`uq_mcp_profiles_key` (key ASC)
外键：无

### mcp_servers

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | — |
| slug | TEXT | 是 | — | — |
| transport | TEXT | 是 | — | — |
| config_cipher | TEXT | 是 | — | AES-256-GCM 密文 |
| host | TEXT | 是 | '' | — |
| enabled | INTEGER | 是 | 1 | — |
| direct_enabled | INTEGER | 是 | 0 | — |
| builtin | INTEGER | 是 | 0 | — |
| locked | INTEGER | 是 | 0 | — |
| last_check_status | TEXT | 是 | '' | — |
| last_check_at | TEXT | 否 | — | — |
| last_error | TEXT | 是 | '' | — |
| last_error_code | TEXT | 是 | '' | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：`idx_mcp_servers_direct` (direct_enabled ASC)；`idx_mcp_servers_enabled` (enabled ASC)；`uq_mcp_servers_slug` (slug ASC)
外键：无

### mcp_tokens

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | — |
| endpoint_type | TEXT | 是 | 'resource' | — |
| endpoint_id | INTEGER | 是 | 0 | — |
| profile | TEXT | 是 | 'readonly' | — |
| token_hash | TEXT | 是 | — | — |
| token_prefix | TEXT | 是 | — | — |
| scopes | TEXT | 是 | 'read' | — |
| tool_scope | TEXT | 是 | '[]' | JSON：JSON 数组（工具名） |
| rate_limit | INTEGER | 是 | 60 | — |
| expires_at | TEXT | 否 | — | — |
| last_used_at | TEXT | 否 | — | — |
| enabled | INTEGER | 是 | 1 | — |
| revoked_at | TEXT | 否 | — | — |
| created_at | TEXT | 是 | — | — |

索引：`idx_mcp_tokens_endpoint` (endpoint_type ASC, endpoint_id ASC)；`idx_mcp_tokens_hash` (token_hash ASC)；`uq_mcp_tokens_token_hash` (token_hash ASC)
外键：无

### mcp_tool_cache

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| server_kind | TEXT | 是 | — | PK |
| server_id | INTEGER | 是 | — | PK |
| tools_json | TEXT | 是 | '[]' | JSON：JSON 数组（派生缓存） |
| tool_count | INTEGER | 是 | 0 | — |
| last_seen_at | TEXT | 否 | — | — |
| last_error | TEXT | 是 | '' | — |

索引：无
外键：无

### mcp_tool_prefs

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| server_id | INTEGER | 是 | 0 | PK |
| tool_name | TEXT | 是 | — | PK |
| enabled | INTEGER | 是 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：无
外键：无

### notification_channels

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | — |
| type | TEXT | 是 | — | 仅支持 `webhook`/`email`；启动清理删除其他旧类型 |
| enabled | INTEGER | 是 | 1 | — |
| events | TEXT | 是 | '["source_sync_failed","subscription_threshold"]' | JSON：JSON 数组（事件类型） |
| config_encrypted | TEXT | 是 | '' | AES-256-GCM 密文 |
| last_test_at | TEXT | 否 | — | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：`uq_notification_channels_name` (name ASC)
外键：无

### notification_deliveries

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| created_at | TEXT | 是 | — | — |
| event_type | TEXT | 是 | — | — |
| object_name | TEXT | 是 | '' | — |
| channel_id | INTEGER | 否 | — | — |
| channel_name | TEXT | 是 | '' | — |
| result | TEXT | 是 | — | 新写入统一 `sent` / `failed` / `skipped`；旧 `success` 兼容读取 |
| reason | TEXT | 是 | '' | — |
| attempts | INTEGER | 是 | 0 | 实际尝试次数（正式 1–3、测试 1、未尝试 0） |
| duration_ms | INTEGER | 是 | 0 | 首次尝试到最终结果的实际耗时（含重试等待；未尝试为 0） |

索引：`idx_notification_deliveries_created` (created_at ASC)
外键：无

### notification_event_state

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| event_type | TEXT | 是 | — | PK |
| event_key | TEXT | 是 | — | PK；含渠道编码 `ch<channelId>\|<encodeURIComponent(baseKey)>`（旧键与不匹配有效渠道的孤儿键启动清理） |
| object_name | TEXT | 是 | '' | — |
| last_dispatched_at | TEXT | 是 | — | — |

索引：无
外键：无

### pat_tokens

> 领域：metadata；4.7.0 新增（004）。管理 API 个人访问令牌；`token_hash` 为 SHA-256 小写 hex，不存明文/前缀/末四位，不依赖 `secret.key`。未吊销名称不区分大小写唯一（含已过期）；已吊销名称可复用。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK（AUTOINCREMENT） |
| name | TEXT | 是 | — | 1–40 个 Unicode 字符；未吊销内不区分大小写唯一 |
| permission | TEXT | 是 | 'readonly' | `readonly` / `readwrite` |
| token_hash | TEXT | 是 | — | SHA-256 小写 hex（64），唯一 |
| created_at | TEXT | 是 | — | ISO 8601 UTC |
| expires_at | TEXT | 否 | — | NULL=永不过期 |
| last_used_at | TEXT | 否 | — | 分钟粒度，60 秒最多写一次 |
| revoked_at | TEXT | 否 | — | 首次吊销时间；不可恢复 |

索引：`uq_pat_tokens_token_hash` (token_hash)；`uq_pat_tokens_name_active` (name COLLATE NOCASE WHERE revoked_at IS NULL)；`idx_pat_tokens_revoked_at` (revoked_at, id)
外键：无

### resource_versions

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| resource_id | INTEGER | 是 | — | FK → resources(id) ON DELETE CASCADE |
| version_no | INTEGER | 是 | — | — |
| created_at | TEXT | 是 | — | — |
| actor | TEXT | 是 | '' | — |
| source | TEXT | 是 | — | — |
| content_bytes | INTEGER | 是 | 0 | — |
| content_hash | TEXT | 是 | — | — |
| summary | TEXT | 是 | '{}' | JSON：JSON 对象（计数/字段名/布尔） |
| restored_from_version_no | INTEGER | 否 | — | — |
| payload_version | INTEGER | 是 | 1 | — |
| ai_flags | TEXT | 否 | — | JSON：JSON 对象或 NULL |
| payload_encrypted | TEXT | 是 | '' | AES-256-GCM 密文（v1.iv.tag.data） |

索引：`idx_resource_versions_created` (created_at ASC)；`idx_resource_versions_hash` (resource_id ASC, content_hash ASC)；`idx_resource_versions_resource` (resource_id ASC, version_no ASC)；`uq_resource_versions_resource_version` (resource_id ASC, version_no ASC)
外键：`resource_id` → `resources`(id) ON DELETE CASCADE

### resources

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| slug | TEXT | 是 | — | — |
| name | TEXT | 是 | — | — |
| kind | TEXT | 是 | — | — |
| behavior | TEXT | 是 | 'classical' | — |
| format | TEXT | 是 | 'text' | — |
| interval | INTEGER | 是 | 86400 | — |
| description | TEXT | 是 | '' | — |
| content | TEXT | 是 | '' | — |
| enabled | INTEGER | 是 | 1 | — |
| revision | INTEGER | 是 | 1 | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |
| source_url | TEXT | 是 | '' | — |
| source_auto_update | INTEGER | 是 | 1 | — |
| source_interval | INTEGER | 是 | 21600 | — |
| source_synced_at | TEXT | 否 | — | — |
| source_checked_at | TEXT | 否 | — | — |
| source_error | TEXT | 是 | '' | — |
| rule_type | TEXT | 是 | 'proxy' | — |
| ai_protocol | TEXT | 是 | '' | — |
| ai_base_url | TEXT | 是 | '' | — |
| ai_model | TEXT | 是 | '' | — |
| ai_auth | TEXT | 是 | '' | — |
| ai_thinking_policy | TEXT | 是 | 'auto' | — |
| ai_endpoints | TEXT | 是 | '[]' | JSON：JSON 数组 [{type,path,method}] |
| ai_price_input | REAL | 是 | 0 | — |
| ai_price_output | REAL | 是 | 0 | — |
| ai_price_cache_write | REAL | 是 | 0 | — |
| ai_price_cache_read | REAL | 是 | 0 | — |
| ai_price_request | REAL | 是 | 0 | — |
| ai_multiplier | REAL | 是 | 1 | — |
| ai_pricing_configured | INTEGER | 是 | 0 | — |
| ai_billing_mode | TEXT | 是 | 'usage' | — |
| ai_billing_expression | TEXT | 是 | '' | — |
| ai_billing_unit | TEXT | 是 | '' | — |
| ai_billing_unit_size | INTEGER | 是 | 0 | — |
| ai_billing_unit_price | REAL | 是 | 0 | — |
| ai_budget | TEXT | 是 | '' | 旧资源级字段：停止读取，启动清理为 `''`；模型行预算在 `ai_models[].budget`、聚合预算在 `aggregates.config.budget` |
| ai_model_type | TEXT | 是 | '' | — |
| ai_capabilities | TEXT | 是 | '[]' | 旧资源级字段：停止读取，启动清理为 `'[]'` |
| ai_type_config | TEXT | 是 | '{}' | JSON：JSON 对象；仅 TTS 资源级白名单字段（启动整理 sse→http-chunked、清废弃/未知键；缺/非法 provider 资源停用需重配），非 TTS 旧值忽略请求并保留边界 |
| ai_limits | TEXT | 是 | '{}' | JSON：JSON 对象（仅存储/回显/审计） |
| ai_models | TEXT | 是 | '[]' | JSON：JSON 数组 [{model,enabled,...}] |
| tvbox_epg_template | TEXT | 是 | '' | — |
| tvbox_logo_template | TEXT | 是 | '' | — |
| merged_into | INTEGER | 否 | — | — |

索引：`idx_resources_merged_into` (merged_into ASC)；`idx_resources_kind` (kind ASC)；`uq_resources_slug` (slug ASC)
外键：无

### service_heartbeats

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| monitor_id | INTEGER | 是 | — | FK → service_monitors(id) ON DELETE CASCADE |
| status | TEXT | 是 | — | — |
| checked_at | TEXT | 是 | — | — |
| response_ms | INTEGER | 否 | — | — |
| attempts | INTEGER | 是 | 1 | — |
| error_type | TEXT | 是 | '' | — |
| http_status | INTEGER | 是 | 0 | — |
| cert_expires_at | TEXT | 否 | — | — |
| redirects | INTEGER | 是 | 0 | — |

索引：`idx_service_heartbeats_checked` (checked_at ASC)；`idx_service_heartbeats_monitor_checked` (monitor_id ASC, checked_at ASC, id ASC)
外键：`monitor_id` → `service_monitors`(id) ON DELETE CASCADE

### service_monitors

> 领域：asset；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| name | TEXT | 是 | — | — |
| name_key | TEXT | 是 | — | — |
| type | TEXT | 是 | — | 仅支持 `webhook`/`email`；启动清理删除其他旧类型 |
| group_name | TEXT | 是 | '' | — |
| target_cipher | TEXT | 是 | — | AES-256-GCM 密文 |
| target_summary_cipher | TEXT | 是 | — | AES-256-GCM 密文 |
| method | TEXT | 是 | 'GET' | — |
| expected_status | INTEGER | 是 | 200 | — |
| interval_seconds | INTEGER | 是 | 60 | — |
| timeout_seconds | INTEGER | 是 | 10 | — |
| retries | INTEGER | 是 | 0 | — |
| notify_enabled | INTEGER | 是 | 1 | — |
| enabled | INTEGER | 是 | 1 | — |
| status | TEXT | 是 | 'pending' | — |
| last_checked_at | TEXT | 否 | — | — |
| last_up_at | TEXT | 否 | — | — |
| last_down_at | TEXT | 否 | — | — |
| last_response_ms | INTEGER | 否 | — | — |
| last_error_type | TEXT | 是 | '' | — |
| last_http_status | INTEGER | 是 | 0 | — |
| cert_expires_at | TEXT | 否 | — | — |
| last_notified_status | TEXT | 是 | '' | — |
| last_notified_at | TEXT | 否 | — | — |
| last_notify_result | TEXT | 是 | '' | — |
| last_notify_detail | TEXT | 是 | '' | — |
| target_version | INTEGER | 是 | 1 | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |
| assertions_json | TEXT | 是 | '{}' | JSON：受限断言配置（4.10.0 追加） |
| last_failure_reason | TEXT | 是 | '' | 固定原因码（4.10.0 追加） |

索引：`idx_service_monitors_due` (enabled ASC, last_checked_at ASC)；`uq_service_monitors_name_key` (name_key ASC)
外键：无

### monitor_maintenance_windows

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| title | TEXT | 是 | — | — |
| scope_type | TEXT | 是 | 'all' | CHECK：all / monitors / group |
| scope_monitor_ids | TEXT | 是 | '[]' | JSON：监控 id 数组 |
| scope_group | TEXT | 是 | '' | — |
| starts_at | TEXT | 是 | — | UTC ISO |
| ends_at | TEXT | 是 | — | UTC ISO |
| note | TEXT | 是 | '' | 仅管理端可见 |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |

索引：`idx_maintenance_windows_time` (starts_at ASC, ends_at ASC)
外键：无

### monitor_maintenance_notify_state

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| monitor_id | INTEGER | 否 | — | PK；FK → service_monitors(id) ON DELETE CASCADE |
| pending_down | INTEGER | 是 | 0 | CHECK：0 / 1 |
| updated_at | TEXT | 是 | — | 维护结束补发内部状态（最近尝试时间与部分成功渠道） |

索引：无
外键：`monitor_id` → `service_monitors`(id) ON DELETE CASCADE

### status_page_events

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| title | TEXT | 是 | — | — |
| status | TEXT | 是 | 'investigating' | CHECK：investigating / identified / monitoring / resolved |
| scope_type | TEXT | 是 | 'all' | CHECK：all / monitors / group |
| scope_monitor_ids | TEXT | 是 | '[]' | JSON：监控 id 数组 |
| scope_group | TEXT | 是 | '' | — |
| created_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |
| resolved_at | TEXT | 否 | — | — |

索引：`idx_status_page_events_status` (status ASC, resolved_at ASC)
外键：无

### status_page_event_updates

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| event_id | INTEGER | 是 | — | FK → status_page_events(id) ON DELETE CASCADE |
| status | TEXT | 是 | 'investigating' | CHECK：investigating / identified / monitoring / resolved |
| note | TEXT | 是 | '' | — |
| created_at | TEXT | 是 | — | — |

索引：`idx_status_page_event_updates_event` (event_id ASC, id ASC)
外键：`event_id` → `status_page_events`(id) ON DELETE CASCADE

### resource_change_notify_state

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| resource_id | INTEGER | 否 | — | PK；FK → resources(id) ON DELETE CASCADE |
| last_notified_at | TEXT | 是 | — | — |

索引：无
外键：`resource_id` → `resources`(id) ON DELETE CASCADE

### settings

> 领域：metadata；2.10.2 迁移：settings

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| key | TEXT | 否 | — | PK |
| value | TEXT | 是 | — | — |

索引：无
外键：无

### subscription_access_tokens

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| name | TEXT | 否 | — | PK |
| secret_encrypted | TEXT | 是 | — | AES-256-GCM 密文 |
| updated_at | TEXT | 是 | — | — |

索引：无
外键：无

### subscription_checks

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| subscription_name | TEXT | 是 | — | — |
| display_name | TEXT | 是 | '' | — |
| trigger | TEXT | 是 | 'manual' | — |
| status | TEXT | 是 | — | — |
| http_status | INTEGER | 是 | 0 | — |
| ttfb_ms | INTEGER | 是 | 0 | — |
| error_kind | TEXT | 是 | '' | — |
| error_code | TEXT | 是 | '' | — |
| host | TEXT | 是 | '' | — |
| content_type | TEXT | 是 | '' | — |
| upload | INTEGER | 否 | — | — |
| download | INTEGER | 否 | — | — |
| total | INTEGER | 否 | — | — |
| expire | INTEGER | 否 | — | — |
| userinfo_present | INTEGER | 是 | 0 | — |
| no_flow | INTEGER | 是 | 0 | — |
| config_signature | TEXT | 是 | '' | — |
| checked_at | TEXT | 是 | — | — |
| created_at | TEXT | 是 | — | — |

索引：`idx_subscription_checks_checked` (checked_at ASC)；`idx_subscription_checks_name` (subscription_name ASC, id ASC)
外键：无

### subscription_content_cache

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| aggregate_id | INTEGER | 是 | — | PK；FK → aggregates(id) ON DELETE CASCADE |
| format_id | TEXT | 是 | — | PK |
| signature | TEXT | 是 | — | — |
| content | TEXT | 是 | — | — |
| cached_at | TEXT | 是 | — | — |
| last_error | TEXT | 否 | — | — |
| last_failed_at | TEXT | 否 | — | — |

索引：无
外键：`aggregate_id` → `aggregates`(id) ON DELETE CASCADE

### subscription_node_stats

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| aggregate_id | INTEGER | 是 | — | FK → aggregates(id) ON DELETE CASCADE |
| format | TEXT | 是 | 'mihomo' | mihomo / singbox |
| member_sequence | TEXT | 是 | — | 启用成员 + collection 指纹，不含成员名 |
| stats_at | TEXT | 是 | — | ISO 时间 |
| node_count | INTEGER | 是 | — | 节点总数 |
| dedupe_count | INTEGER | 是 | — | 去重后数量 |
| duplicate_count | INTEGER | 是 | — | 多余副本数 |
| protocol_counts | TEXT | 是 | '{}' | 协议计数 JSON，只含计数 |
| region_counts | TEXT | 是 | '{}' | 地区计数 JSON，只含计数 |
| partial | INTEGER | 是 | 0 | 部分结果标记 |
| unchanged | INTEGER | 是 | 0 | 与上一点同摘要，仅更新时间 |
| repeat_count | INTEGER | 是 | 0 | 同摘要重复次数 |

索引：`idx_subscription_node_stats_series` (aggregate_id ASC, format ASC, member_sequence ASC, stats_at ASC)；`idx_subscription_node_stats_latest` (aggregate_id ASC, stats_at DESC, id DESC)
外键：`aggregate_id` → `aggregates`(id) ON DELETE CASCADE

### subscription_node_stats_state

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| aggregate_id | INTEGER | 是 | — | PK；FK → aggregates(id) ON DELETE CASCADE |
| format | TEXT | 是 | 'mihomo' | PK；mihomo / singbox |
| last_attempt_at | TEXT | 否 | — | 最近尝试时间 |
| last_failure | TEXT | 否 | — | parse_failed / too_large / timeout / internal_error |
| last_notified_at | TEXT | 否 | — | 骤降通知冷却起点（按聚合） |
| member_epoch | INTEGER | 是 | 0 | 删除被引用代理订阅时递增；旧统计保留并标记成员已变更 |

索引：`idx_subscription_node_stats_state_notified` (aggregate_id ASC, last_notified_at ASC)
外键：`aggregate_id` → `aggregates`(id) ON DELETE CASCADE

### subscription_speedtest_results

> 领域：derived；迁移 015（订阅节点测速）；重置

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| aggregate_id | INTEGER | 是 | — | FK → aggregates(id) ON DELETE CASCADE |
| node_name | TEXT | 是 | — | 节点显示名（归一化后，1–200 字符）；不保存地址/端口/凭据及其哈希 |
| protocol | TEXT | 是 | — | 节点声明的小写协议名（1–32 字符） |
| layer | TEXT | 是 | 'tcp' | tcp / tunnel |
| latency_ms | INTEGER | 否 | — | 成功时的延迟毫秒；失败为 NULL |
| ok | INTEGER | 是 | 1 | 0/1 |
| failure | TEXT | 是 | '' | 固定枚举：''/blocked/timeout/refused/reset/dns/tls/proxy/auth/target/invalid/aborted/other |
| run_seq | INTEGER | 是 | 0 | 轮次序号（每次触发/重测递增，起点取库中最大值） |
| measured_at | TEXT | 是 | — | ISO 时间 |

索引：`idx_subscription_speedtest_node` (aggregate_id ASC, node_name ASC, layer ASC, run_seq DESC, measured_at DESC, id DESC)；`idx_subscription_speedtest_time` (aggregate_id ASC, run_seq DESC, measured_at DESC, id DESC)
外键：`aggregate_id` → `aggregates`(id) ON DELETE CASCADE

### subscription_states

> 领域：config；2.10.2 迁移：copy

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| name | TEXT | 否 | — | PK |
| enabled | INTEGER | 是 | 1 | — |
| updated_at | TEXT | 是 | — | — |

索引：无
外键：无

### tvbox_check_runs

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| run_id | TEXT | 否 | — | PK |
| trigger | TEXT | 是 | 'manual' | — |
| scope_mode | TEXT | 是 | 'all' | — |
| scope_resource_ids | TEXT | 是 | '[]' | JSON：JSON 数组（派生） |
| scope_names | TEXT | 是 | '[]' | JSON：JSON 数组（派生） |
| started_at | TEXT | 是 | — | — |
| finished_at | TEXT | 否 | — | — |
| total | INTEGER | 是 | 0 | — |
| checked | INTEGER | 是 | 0 | — |
| passed | INTEGER | 是 | 0 | — |
| suspect | INTEGER | 是 | 0 | — |
| unknown | INTEGER | 是 | 0 | — |
| not_started | INTEGER | 是 | 0 | — |
| cancelled | INTEGER | 是 | 0 | — |
| timed_out | INTEGER | 是 | 0 | — |
| interrupted | INTEGER | 是 | 0 | — |
| request_count | INTEGER | 是 | 0 | — |
| duration_ms | INTEGER | 是 | 0 | — |
| sample_channels | INTEGER | 是 | 0 | — |
| live_lists | INTEGER | 是 | 0 | — |
| channels | INTEGER | 是 | 0 | — |
| bad_lines | INTEGER | 是 | 0 | — |
| created_at | TEXT | 是 | — | — |

索引：`idx_tvbox_check_runs_started` (started_at ASC)
外键：无

### tvbox_checks

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| run_id | TEXT | 是 | '' | — |
| resource_id | INTEGER | 否 | — | — |
| resource_name | TEXT | 是 | '' | — |
| target_hash | TEXT | 是 | — | — |
| target_type | TEXT | 是 | 'site' | — |
| target_name | TEXT | 是 | '' | — |
| host | TEXT | 是 | '' | — |
| status | TEXT | 是 | — | — |
| reason_code | TEXT | 是 | '' | — |
| http_status | INTEGER | 是 | 0 | — |
| redirects | INTEGER | 是 | 0 | — |
| elapsed_ms | INTEGER | 是 | 0 | — |
| body_bytes | INTEGER | 是 | 0 | — |
| attempts | INTEGER | 是 | 1 | — |
| channel_count | INTEGER | 是 | 0 | — |
| group_count | INTEGER | 是 | 0 | — |
| bad_line_count | INTEGER | 是 | 0 | — |
| parse_status | TEXT | 是 | '' | — |
| trigger | TEXT | 是 | 'manual' | — |
| checked_at | TEXT | 是 | — | — |
| created_at | TEXT | 是 | — | — |

索引：`idx_tvbox_checks_run` (run_id ASC)；`idx_tvbox_checks_checked` (checked_at ASC)；`idx_tvbox_checks_resource` (resource_id ASC, target_hash ASC, id ASC)
外键：无

### tvbox_live_channels

> 领域：derived；2.10.2 迁移：reset

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| resource_id | INTEGER | 是 | — | — |
| target_hash | TEXT | 是 | — | — |
| run_id | TEXT | 是 | '' | — |
| channel_index | INTEGER | 是 | 0 | — |
| channel_name | TEXT | 是 | '' | — |
| group_name | TEXT | 是 | '' | — |
| tvg_id | TEXT | 是 | '' | — |
| host | TEXT | 是 | '' | — |
| reachable | TEXT | 是 | 'untested' | — |
| checked_at | TEXT | 是 | — | — |
| created_at | TEXT | 是 | — | — |

索引：`idx_tvbox_live_channels_source` (resource_id ASC, target_hash ASC, id ASC)
外键：无

### schema_migrations

> 领域：metadata；runner 创建（不在 baseline SQL）

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| version | TEXT | 是 | — | PK（迁移版本） |
| name | TEXT | 是 | — | 迁移名称 |
| checksum | TEXT | 是 | — | 文件原始字节 SHA-256 |
| applied_at | TEXT | 是 | — | ISO 8601 UTC |

索引：无
外键：无

## 5. 非外键弱引用（文档化例外）

| 列 | 目标 | 理由 |
| --- | --- | --- |
| `resources.merged_into` | `resources.id` | 一次性合并归档指针，可为 NULL；删除源资源时保留历史行 |
| `tvbox_checks.resource_id` | `resources.id` | 体检历史，资源删除后保留统计 |
| `notification_deliveries.channel_id` | `notification_channels.id` | 投递历史，渠道删除后保留快照名 |
| `mcp_tokens.endpoint_id` | 多态（资源/聚合） | endpoint_type + endpoint_id 多态 |
| `mcp_tool_prefs.server_id` | 多态（0=内置） | 工具开关同时覆盖内置与资源服务 |
| `mcp_profile_tools.profile_key` | `mcp_profiles.key` | 内置 profile 与用户 profile 共用键 |
| `access_logs.target_id` / `audit_logs.target_id` | 多态 | 日志允许目标删除后保留 |

## 6. JSON 列形状与校验

迁移器对资产 JSON 列做 `JSON.parse` + 根类型校验，失败阻断并报告表/列/ID（不回显值）；派生 JSON 失败只计数并随表重置。业务写入必须保持 §4 标注的形状。

| 列 | 形状 |
| --- | --- |
| `resources.ai_endpoints` | JSON 数组 [{type,path,method}] |
| `resources.ai_capabilities` | JSON 数组（模型能力枚举） |
| `resources.ai_type_config` | JSON 对象；TTS 资源级白名单配置（整对象替换，旧废弃/未知键启动清理），非 TTS 忽略请求并保留旧边界 |
| `resources.ai_limits` | JSON 对象（仅存储/回显/审计） |
| `resources.ai_models` | JSON 数组 [{model,enabled,...}] |
| `resources.ai_budget` | 旧资源级字段：启动清理为 `''`，不读取；模型行/聚合预算字段保留 |
| `resource_versions.summary` | JSON 对象（计数/字段名/布尔） |
| `resource_versions.ai_flags` | JSON 对象或 NULL |
| `aggregates.rule_ids` | JSON 数组（资源 id） |
| `aggregates.rule_policies` | JSON 对象 |
| `aggregates.options` | JSON 对象 |
| `aggregates.config` | JSON 对象（按 kind 的配置）；`substore` 可选 `fullConfig.templates`：键仅 `mihomo`/`loon`/`surge`/`singbox`/`shadowrocket`/`quantumultx`，值为同实例 `/raw/<slug>`（可带唯一 `?token=`）或 `http(s)://` 模板 URL（trim 后 1–2048 字符、无控制字符/空白/片段/userinfo）；旧聚合可无该键（无新表/无迁移） |
| `aggregate_versions.summary` | JSON 对象 |
| `aggregate_versions.config_json` | JSON 对象 |
| `audit_logs.detail` | JSON 对象（脱敏摘要） |
| `mcp_tokens.tool_scope` | JSON 数组（工具名） |
| `notification_channels.events` | JSON 数组（事件类型） |
| `hosts.tags` | JSON 数组（标签） |
| `hosts.last_sample_json` | JSON 对象或空串（派生/可空/可重建） |
| `aggregate_tvbox_cache.content` | JSON 或文本内容（派生） |
| `book_source_check_runs.scope_resource_ids` | JSON 数组（派生） |
| `book_source_check_runs.scope_names` | JSON 数组（派生） |
| `book_source_check_runs.skipped_resources` | JSON 数组（派生） |
| `tvbox_check_runs.scope_resource_ids` | JSON 数组（派生） |
| `tvbox_check_runs.scope_names` | JSON 数组（派生） |
| `mcp_tool_cache.tools_json` | JSON 数组（派生缓存） |
| `holiday_cache.source_years` | JSON 数组（派生缓存） |
| `holiday_cache.holidays_json` | JSON 数组（派生缓存） |
| `holiday_cache.workdays_json` | JSON 数组（派生缓存） |
| `holiday_cache.papers_json` | JSON 数组（派生缓存） |
| `holiday_cache.warnings_json` | JSON 数组（派生缓存） |
| `access_logs.detail` | JSON 对象（派生） |

### host_alert_state

> 领域：config；4.5.0（002 迁移）新增：主机资源阈值冷却/去重状态。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| host_id | INTEGER | 是 | — | PK；→ hosts |
| metric | TEXT | 是 | — | PK；cpu/memory/disk/load |
| last_attempt_at | TEXT | 是 | '' | 最近投递尝试（失败 30 分钟退避） |
| last_alert_at | TEXT | 是 | '' | 最近成功告警（60 分钟冷却） |

索引：无
外键：`host_id` → `hosts`

### service_cert_notice_state

> 领域：config；4.5.0（002 迁移）新增：服务证书档位去重状态。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| monitor_id | INTEGER | 是 | — | PK；→ service_monitors |
| cert_expires_at | TEXT | 是 | — | PK；证书到期时间（续期后重置） |
| tier | INTEGER | 是 | — | PK；30/7/1 档 |
| last_attempt_at | TEXT | 是 | '' | 最近投递尝试 |
| sent_at | TEXT | 是 | '' | 已发送时间（同档不重复） |

索引：无
外键：`monitor_id` → `service_monitors`

### aggregate_expiry_notice_state

> 领域：config；4.5.0（002 迁移）新增：普通聚合到期提醒去重状态。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| aggregate_id | INTEGER | 是 | — | PK；→ aggregates |
| expires_at | TEXT | 是 | — | PK；到期时间（续期后重置） |
| kind | TEXT | 是 | — | PK；expiring/expired |
| last_attempt_at | TEXT | 是 | '' | 最近投递尝试 |
| sent_at | TEXT | 是 | '' | 已发送时间 |

索引：无
外键：`aggregate_id` → `aggregates`

### mcp_aggregate_expiry_notice_state

> 领域：config；4.5.0（002 迁移）新增：MCP 聚合到期提醒去重状态。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| aggregation_id | INTEGER | 是 | — | PK；→ mcp_aggregations |
| expires_at | TEXT | 是 | — | PK；到期时间（续期后重置） |
| kind | TEXT | 是 | — | PK；expiring/expired |
| last_attempt_at | TEXT | 是 | '' | 最近投递尝试 |
| sent_at | TEXT | 是 | '' | 已发送时间 |

索引：无
外键：`aggregation_id` → `mcp_aggregations`

### ai_request_samples

> 领域：derived；4.11.0（007 迁移）新增：AI 请求采样的脱敏摘要（只存计数/枚举/名称，无正文/密钥/IP/UA/URL）。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| created_at | TEXT | 是 | — | 记录时间（ISO 8601 UTC） |
| request_id | TEXT | 是 | '' | 与访问日志 request_id 对应 |
| aggregate_id | INTEGER | 是 | 0 | 聚合 id（不关联外键，聚合删除后保留） |
| aggregate_name | TEXT | 是 | '' | 聚合名称（去控制字符/限长） |
| resource_id | INTEGER | 是 | 0 | AI 资源 id |
| resource_name | TEXT | 是 | '' | AI 资源名称 |
| client_model | TEXT | 是 | '' | 客户端 model（清洗/限长） |
| upstream_model | TEXT | 是 | '' | 上游 model（清洗/限长） |
| protocol | TEXT | 是 | '' | anthropic/openai/空 |
| endpoint_type | TEXT | 是 | '' | 固定端点枚举 |
| is_stream | INTEGER | 是 | 0 | 0/1 CHECK |
| candidate_index | INTEGER | 是 | 0 | 候选序号（0–999） |
| attempts | INTEGER | 是 | 0 | 上游尝试次数（0–999） |
| upstream_status | INTEGER | 是 | 0 | 上游状态码（0–999） |
| client_status | INTEGER | 是 | 0 | 客户端状态码（499=客户端中断） |
| response_type | TEXT | 是 | '' | json/sse/binary/空 |
| usage_source | TEXT | 是 | '' | upstream/estimated/空 |
| first_byte_ms | INTEGER | 是 | 0 | 首字节耗时（0–86400000） |
| duration_ms | INTEGER | 是 | 0 | 总耗时（0–86400000） |
| input_tokens | INTEGER | 是 | 0 | 输入 Token（非负） |
| output_tokens | INTEGER | 是 | 0 | 输出 Token（非负） |
| cache_read_tokens | INTEGER | 是 | 0 | 缓存读 Token（非负） |
| cache_write_tokens | INTEGER | 是 | 0 | 缓存写 Token（非负） |
| message_count | INTEGER | 是 | 0 | 消息条数（只存计数） |
| has_system | INTEGER | 是 | 0 | 是否带 system（0/1 CHECK） |
| tool_count | INTEGER | 是 | 0 | 工具数量（只存计数） |
| max_tokens | INTEGER | 是 | 0 | max_tokens（非负） |
| stop_reason | TEXT | 是 | '' | 固定枚举（未知归一 other） |
| error_category | TEXT | 是 | 'none' | 固定错误类别枚举 |
| upstream_error_status | INTEGER | 是 | 0 | 上游错误状态（0–999） |
| stream_error | INTEGER | 是 | 0 | 流式中途错误布尔（0/1 CHECK） |
| abort_stage | TEXT | 是 | '' | 中断阶段固定枚举 |

索引：`idx_ai_request_samples_created` (created_at DESC, id DESC)；`idx_ai_request_samples_request` (request_id ASC)
外键：无


## 7. 派生/可重建列与表

- 独立派生表：`aggregate_tvbox_cache`、`subscription_content_cache`、`subscription_checks`、`book_source_checks`、`book_source_check_runs`、`tvbox_checks`、`tvbox_check_runs`、`tvbox_live_channels`、`host_samples`、`host_install_links`、`service_heartbeats`、`access_logs`、`mcp_tool_cache`、`holiday_cache`、`holiday_fetch_state`、`notification_deliveries`。它们保留结构以便 3.0 重新生成，2.10.2 → 3.0 迁移默认置空。
- 保留在资产表中的派生列：`hosts.last_sample_json`（最后一次被接受的采样快照，可空、可重建，不作为业务事实源）；`hosts.last_seen_at`/`last_seen_ms`/`last_ts` 与 `service_monitors.last_*` 是展示缓存，可由心跳/采样重建，但作为运维便利列保留。
- `mcp_tool_cache.tools_json`、`holiday_cache.*_json`、`book_source_check_runs.scope_*`、`tvbox_check_runs.scope_*`、`access_logs.detail` 属派生 JSON；迁移只扫描计数。

## 8. 不进入 3.0 baseline 的 2.10.2 对象

- `family_services`、`family_service_checks`：旧家庭服务入口已移除，只留在 2.10.2 备份（迁移 skip）。
- `resources.ai_key`、`resources.access_token`：legacy 列（AI Key 以 `ai_upstream_keys.key_cipher` 为准；资源的旧访问密钥不进入 3.0）。
- `aggregates.cached_content`、`aggregates.cached_at`：旧展示缓存，改用派生缓存表/快照。
- 旧 settings marker：`publish_conversion_v1`、`subscription_content_cache_clear_v1`、`ai_base_url_merge_v1`、`mcp_schema_version` 不迁移。

### ai_workbench_capabilities

> 领域：config；016 新增。AI 工作台能力注册表：路由 `config.ai` 声明经启动扫描落库的派生表（事实来源是路由声明，本表不得手改）。不存任何凭据/密钥/设置值/环境值；声明移除置 `stale=1` 不物理删除；覆盖列（`enabled`/`description_override`/`role_visibility`）目前没有写入口，恒为默认值（覆盖写入口在后续版本提供）。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 否 | — | PK |
| tool_name | TEXT | 是 | — | UNIQUE；模型侧工具名（2–64 字符） |
| operation_id | TEXT | 是 | — | 契约 operationId（能力身份键） |
| method | TEXT | 是 | 'GET' | HTTP 方法 CHECK 枚举（GET/HEAD/POST/PUT/PATCH/DELETE，批次 2 MIN-11） |
| path | TEXT | 是 | — | 路由路径（≤500 字符） |
| description | TEXT | 是 | — | 模型可读描述（≥20 字符） |
| input_schema | TEXT | 是 | — | 入参 schema JSON 文本（递归封闭对象） |
| risk | TEXT | 是 | 'read' | `read`/`write`/`delete` CHECK |
| elevated | INTEGER | 是 | 0 | 0/1 CHECK；仅 `risk='write'` 可为 1 |
| enabled | INTEGER | 是 | 1 | 0/1 CHECK；管理员启停（覆盖列） |
| description_override | TEXT | 否 | — | 管理员描述覆盖（覆盖列） |
| role_visibility | TEXT | 是 | '[]' | 角色可见性 JSON（覆盖列） |
| source | TEXT | 是 | 'route' | CHECK (`route`/`tool`；019 扩枚举——路由声明 + 非路由写提案工具声明，见 `declaration-non-route.ts`) |
| schema_hash | TEXT | 是 | '' | 声明派生字段 SHA-256（写入层恒 64 位；无长度 CHECK，默认空串供迁移器探针跳过） |
| stale | INTEGER | 是 | 0 | 0/1 CHECK；声明已变更/删除置 1（清除路径属端点 22 批次） |
| created_at | INTEGER | 是 | — | epoch 毫秒 |
| updated_at | INTEGER | 是 | — | epoch 毫秒 |

索引：`uq_ai_workbench_capabilities_operation`(`operation_id` UNIQUE，批次 2 MIN-6)、`idx_ai_workbench_capabilities_stale`(`stale`)、`tool_name` 唯一（sqlite_autoindex）
外键：无（不指向任何既有表）


### host_plugins

> 领域：asset；011 新增，013 加 `display_name` 可空列。L2 受控插件元数据（当前版本 manifest JSON、来源摘要、启用/自动更新/自动重启、运行意图、最近错误与自定义显示名）；当前版本由元数据唯一记录，无 `current` 符号链接；不存密码明文（配置在 `host_plugin_configs` 加密）。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| id | TEXT | 是 | — | PK |
| name | TEXT | 是 | — | — |
| version | TEXT | 是 | — | — |
| type | TEXT | 是 | — | — |
| description | TEXT | 是 | '' | — |
| enabled | INTEGER | 是 | 0 | — |
| auto_update | INTEGER | 是 | 0 | — |
| auto_restart | INTEGER | 是 | 0 | — |
| config_reload | TEXT | 是 | 'restart' | — |
| data_version | INTEGER | 是 | 1 | — |
| manifest_json | TEXT | 是 | — | — |
| source_kind | TEXT | 是 | — | — |
| source_repo_url | TEXT | 否 | — | — |
| source_path | TEXT | 否 | — | — |
| source_ref | TEXT | 否 | — | — |
| source_ref_kind | TEXT | 否 | — | — |
| source_commit | TEXT | 否 | — | — |
| archive_sha256 | TEXT | 否 | — | — |
| lockfile_sha256 | TEXT | 否 | — | — |
| previous_version | TEXT | 否 | — | — |
| last_snapshot | TEXT | 否 | — | — |
| installed_at | TEXT | 是 | — | — |
| updated_at | TEXT | 是 | — | — |
| health_at | TEXT | 否 | — | — |
| last_error_category | TEXT | 否 | — | — |
| last_error_at | TEXT | 否 | — | — |
| last_error_message | TEXT | 否 | — | — |
| last_status | TEXT | 是 | 'stopped' | — |
| revision | INTEGER | 是 | 1 | — |
| display_name | TEXT | 否 | — | 自定义显示名（013 新增；去首尾空白 1–60 码点；null=未设置；仅展示，不参与路由/ID/权限匹配） |

索引：`idx_host_plugins_status` (last_status ASC)；PK 自动索引。
外键：无

### host_plugin_versions

> 领域：asset；011 新增。每个成功安装版本一条记录，保留当前与上一成功版本用于回滚。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| plugin_id | TEXT | 是 | — | PK；FK → host_plugins(id) ON DELETE CASCADE |
| version | TEXT | 是 | — | PK |
| manifest_json | TEXT | 是 | — | 版本 manifest JSON |
| source_kind | TEXT | 是 | — | — |
| source_repo_url | TEXT | 否 | — | — |
| source_path | TEXT | 否 | — | — |
| source_ref | TEXT | 否 | — | — |
| source_ref_kind | TEXT | 否 | — | — |
| source_commit | TEXT | 否 | — | — |
| archive_sha256 | TEXT | 否 | — | — |
| lockfile_sha256 | TEXT | 否 | — | — |
| installed_at | TEXT | 是 | — | — |

索引：`idx_host_plugin_versions_plugin` (plugin_id ASC, installed_at DESC)；复合 PK 自动索引。
外键：`plugin_id` → `host_plugins`(id) ON DELETE CASCADE

### host_plugin_configs

> 领域：asset；011 新增。`config_cipher` 为整份配置（含密码字段）的 AES-256-GCM 密文（`secret.key` 配对校验覆盖），`updated_at` 记录保存时间；API 只回显非密码值与 `secrets[key].isSet`。

| 列 | 类型 | 非空 | 默认 | 键/备注 |
| --- | --- | --- | --- | --- |
| plugin_id | TEXT | 是 | — | PK；FK → host_plugins(id) ON DELETE CASCADE |
| config_cipher | TEXT | 是 | — | AES-256-GCM 整份配置密文 |
| updated_at | TEXT | 是 | — | ISO 8601 UTC |

索引：PK 自动索引。
外键：`plugin_id` → `host_plugins`(id) ON DELETE CASCADE

## 9. 密文列与 secret.key

密文列：`resource_versions.payload_encrypted`、`ai_upstream_keys.key_cipher`、`aggregate_access_keys.key_cipher`、`subscription_access_tokens.secret_encrypted`、`notification_channels.config_encrypted`、`mcp_servers.config_cipher`、`mcp_aggregation_servers.config_cipher`、`hosts.token_cipher`、`service_monitors.target_cipher`、`service_monitors.target_summary_cipher`、`host_plugin_configs.config_cipher`。settings 密文键：`ai_api_key`、`monitor_status_page_token_cipher`、`auth_2fa_secret_cipher`、`auth_2fa_pending_cipher`、`backup_remote_username_cipher`、`backup_remote_password_cipher`。4.8.0 新增的两个备份凭据键只存密文，不嵌入 JSON 配置。
3.0 初始化与恢复前必须校验 `secret.key`：库中存在任一密文且有值而 key 缺失/长度非 32/样例解密失败时拒绝启动（`SECRET_KEY_MISSING`/`SECRET_KEY_INVALID`/`SECRET_KEY_MISMATCH`），只给表/列与固定恢复指引；空库/空密文不要求 key、也不生成 key。

## 10. 迁移与 runner 语义

- 迁移目录 `src/platform/migrations/sql/NNN_name.sql`；只执行 SQL，`.js` 迁移拒绝（`MIGRATION_JS_UNSUPPORTED`）。
- `schema_migrations(version TEXT PRIMARY KEY, name, checksum, applied_at)`；checksum 为文件原始字节 SHA-256；每步 `BEGIN IMMEDIATE` 内执行 SQL + 写记录并提交，失败回滚。
- 已应用版本缺文件/checksum 不匹配在应用新步骤前失败；写锁内重读已应用集合，并发 runner 只有一个应用；`busy_timeout` 默认 5000ms。
- 写连接统一 `journal_mode=WAL` + `synchronous=FULL`（`DELETE` 回退见 `docs/usage.md`）；`busy_timeout=5000`、业务连接 `foreign_keys=ON`。
- 初始化只在显式 `initDb()`/CLI 发生；import 平台模块无副作用。

### 启动幂等清理清单（不新增 SQL 迁移，计数保持迁移清单最新号）

- Phase 3 批 2 采用零迁移等价方案：内置角色「值班诊断员」「事故复盘员」的 7 个新取证工具策略与提示词约束由启动期 `syncForensicsBuiltinRoles` 幂等同步（只匹配已知旧值，不覆盖管理员自定义，不触碰 enabled / model_override / budget_policy；回滚旧镜像忽略未知工具名）；产出存量一次性处置标记 `ai_output_bootstrap_disabled_done` 写 settings，无表结构变更；迁移清单与表数当时保持 001–022 / 71 表（Phase 4 批 7 迁移 023 后为 001–023 / 72 表）。

以下整理在服务启动时由 `createB3bServices` 的启动清理协调器执行，每步独立事务/吞错记录非敏感结构化日志，重复执行结果不再变化（幂等），且不修改 `schema_migrations`；缺 `secret.key`/写库失败等失败时不半写并保留可重试状态，不影响服务启动：

1. **TTS 遗留配置**：合法 provider 的 `protocol=sse` 自动改为 `http-chunked`，收敛到当前 provider 白名单并清除废弃键 `voices/formats/sampleRates/strictVoices/speaker`（旧单厂商废弃键清理后保持启用）及未知键；缺/非法 provider、无法解析配置或含旧 `volc-tts` 端点保留数据但置 `resources.enabled=0` 并标「需重新配置 provider」；保存改为整对象替换；移除 `tts_resource_needs_resave` 特判。
2. **旧通知渠道类型**：删除 `notification_channels.type` 非 `webhook`/`email` 的行；删除 `notification_event_state` 中旧格式或不匹配有效渠道的孤儿键；`notification_deliveries` 历史发送记录保留只读，渠道名快照保留。
3. **旧聚合访问令牌**：所有未迁移聚合（含隐藏链接）的 `access_token` 迁入 `aggregate_access_keys`（密文 + HMAC 摘要），迁移成功后清空旧列 `aggregates.access_token` 为 NULL 并清理已迁移行残留明文，不再写入/读取明文（列仅保留 schema 兼容）；隐藏链接创建/轮换只写密钥表；缺 `secret.key` 时无法迁移按零密钥 fail-closed（鉴权 404）并保留旧值供补 key 重试，不再运行时回退旧列；显式写入旧 `accessToken` 同步新密钥表且不建影子密钥。
4. **公开 profile 幽灵订阅**：启动、订阅变更时及后台定期（初始 5 秒后，固定周期 10 分钟）在引擎可达时按引擎订阅列表对账，清理本地不存在的 state/token/隐藏链接/体检记录/profile 引用/内容缓存；引擎不可达不删除并退避；待清理元数据旧格式/损坏时清空并按本地残留重算；公开 GET 仍为本地只读、不查询引擎、不写库。
5. **旧资源级 AI 字段与版本快照**：`resources.ai_budget`/`ai_capabilities` 清理为 `''`/`'[]'` 并停止读回；旧版本快照读取时剥离资源级 `capabilities`/`budget` 与废弃 TTS 键，启动清理旧版本加密 payload；`GET/PUT /api/v1/resources/:id/ai-budget` 接口移除（404）；模型行预算与聚合预算不变。

### 迁移清单（001–023）

| 版本 | 名称 | 内容摘要 |
| --- | --- | --- |
| 001 | `baseline_3_0` | 3.0 baseline 全部表/列/约束/索引（本文件主体） |
| 002 | `monitoring_alerts` | 监控告警冷却/去重状态与维护相关派生表 |
| 003 | `aggregate_access_keys` | 聚合多访问密钥（密文）与迁移标记 |
| 004 | `pat_tokens` | 管理 API 个人访问令牌（只存 SHA-256） |
| 005 | `subscription_node_stats` | 订阅节点质量统计与状态 |
| 006 | `monitoring_assertions_events` | 监控断言失败原因、维护窗口与状态页事件 |
| 007 | `ai_request_samples` | AI 请求采样脱敏摘要与索引 |
| 008 | `remove_unused_columns` | 删除不再读写的死表 `tvbox_cache` 与死列（`notification_channels.allow_private`、`host_samples.sampled_at`、`service_monitors.last_attempts`/`last_redirects`、`host_install_links.created_ms`、`resources.ai_key_strategy`/`ai_allow_private`）；当前 schema 与文档均不再包含这些对象 |
| 009 | `key_budgets_mcp_versions` | 新增密钥级限额列 `aggregate_access_keys.budget_json`、MCP 聚合修订列 `mcp_aggregations.revision` 与独立版本表 `mcp_aggregation_versions`（只增不删、不回填历史） |
| 010 | `plugins`（`010_plugins.sql`） | 新增插件表 `plugins` 与规则聚合绑定表 `plugin_aggregate_bindings`（`aggregate_id` 唯一、FK `aggregates`/`plugins` 级联删除；只增不删；4.26.0 起两表由迁移 012 删除） |
| 011 | `plugin_host`（`011_plugin_host.sql`） | 新增 L2 插件宿主三张表 `host_plugins`、`host_plugin_versions`、`host_plugin_configs`（含 `config_cipher` 密文列；只增不删；旧备份恢复后自动应用 011 为空列表） |
| 012 | `drop_l1_plugins`（`012_drop_l1_plugins.sql`） | 4.26.0 移除 L1 受限转换插件：`DROP TABLE IF EXISTS plugin_aggregate_bindings`（先子表，持两外键与索引）、`DROP TABLE IF EXISTS plugins`（后父表）；生产两表 0 行零数据损失；幂等、无事务/PRAGMA；回滚需成对恢复发布前备份（旧 4.25.0 遇 012 fail-fast） |
| 013 | `plugin_display_name`（`013_plugin_display_name.sql`） | 插件自定义显示名：`host_plugins` 加可空列 `display_name`（无默认值、不回填、不改既有列）；升级/回滚/启停/重启/宿主重启保留，卸载随行删除；回退到不含 013 的旧镜像必须成对恢复发布前备份（旧代码遇未知迁移 fail-fast，禁止仅退镜像或手工删列） |
| 014 | `ai_target_mappings`（`014_ai_target_mappings.sql`） | AI 聚合目标按对外名展开（方案 B）：`kind='ai'` 聚合 `config.targets` 中无 `mapping` 的目标按其唯一定位模型行的 `mappings` 逐个展开（每对外名一条、按 mappings 顺序连续占原位置、priority/weight 复制；行缺 mappings 回退 `[model]`；定位不到行或多行匹配的原样保留为失效）；已有 `mapping` 的目标原样保留；不改表结构、不动 mode/budget/访问密钥/slug/旧键/updated_at/revision；幂等（全部已有 mapping 时零变化）、失败整体回滚；迁移为升级必跑项，跳过时无 `mapping` 的目标一律判失效（网关 404/503），回滚禁止只退镜像（须成对恢复发布前备份，旧代码会把 `mapping` 当未知字段拒绝、把同行两目标当重复） |
| 015 | `subscription_speedtest`（`015_subscription_speedtest.sql`） | 订阅节点测速结果表：新表 `subscription_speedtest_results`（`aggregate_id` 外键 `ON DELETE CASCADE`、节点显示名/协议/层级/延迟/成败/失败类别固定枚举/时间，全部 NOT NULL 或显式可空 + CHECK）与两个索引（每节点最近记录、聚合时间线）；只增不改，不动任何既有表列；每节点每层级保留最近 20 条由写入路径滚动删除；隐私口径：不保存服务器地址、端口、认证信息、路径、SNI 及其哈希；回滚到旧镜像必须成对恢复发布前备份（旧代码遇未知迁移 fail-fast） |
| 016 | `ai_workbench_capabilities`（`016_ai_workbench_capabilities.sql`） | AI 工作台能力注册表：新表 `ai_workbench_capabilities`（工具名唯一、`operation_id`/`method`/`path`/`description`/`input_schema`/`risk`/`elevated`/`source`/`schema_hash` 派生列 + `enabled`/`description_override`/`role_visibility` 覆盖列 + `stale`，全部 NOT NULL 或显式可空 + CHECK 兜底，`elevated` 仅 `risk='write'` 可为 1）与两个索引（`operation_id` 唯一索引 `uq_ai_workbench_capabilities_operation`——批次 2 MIN-6 就地修改、`method` 枚举 CHECK——批次 2 MIN-11 就地修改、`stale`）；只增不改，不动任何既有表列，无外键指向既有表；隐私口径：只保存路由 AI 声明元数据，不存凭据/密钥/设置值/环境值；启动扫描只更新派生列、覆盖列不动，声明移除置 `stale=1` 不物理删除；回滚到旧镜像必须成对恢复发布前备份（旧代码遇未知迁移 fail-fast），手工 drop 仅限演练并按表名字面量 |
| 017 | `ai_workbench_runtime`（`017_ai_workbench_runtime.sql`） | AI 工作台运行时五表：`ai_workbench_agents`（name UNIQUE；六内置角色幂等预置，工具策略显式列出、空即无工具；预算预置诊断类 10 轮/20 次/240 秒）、`ai_workbench_conversations`、`ai_workbench_runs`（状态 5 值 CHECK、`event_cursor` 事件游标、会话内串行部分唯一索引 `uq_ai_workbench_runs_conversation_running`）、`ai_workbench_messages`（角色 4 值 CHECK，随会话级联删除）、`ai_workbench_run_events`（9 值事件类型 CHECK、UNIQUE(run_id, seq)）；枚举列全部带 DEFAULT，外键只在新表之间（触发器两列预埋承诺随 019 补齐）；只增不改，不动任何既有表列；这些表保存对话正文与工具结果（写入侧脱敏），备份产物随之敏感；回滚到旧镜像必须成对恢复发布前备份（旧代码遇未知迁移 fail-fast），手工 drop 仅限演练并按表名字面量（外键逆序） |
| 018 | `ai_workbench_proposals_knowledge`（`018_ai_workbench_proposals_knowledge.sql`） | AI 工作台提案与知识块：新表 `ai_workbench_proposals`（状态机 7 值 CHECK、kind/risk 枚举、elevated 仅 write 可为 1、risk=delete ⇔ kind∈(delete,batch)、payload/snapshot ≤256KB、外键 run_id→ai_workbench_runs RESTRICT / conversation_id→ai_workbench_conversations SET NULL，4 索引 + number_text 唯一）与 `ai_workbench_knowledge_chunks`（UNIQUE(doc_path, doc_version, chunk_index)、版本索引）；只增不改，不动既有表列；隐私口径：payload/diff/snapshot 均为脱敏后内容，不含凭据，备份产物随之敏感；回滚口径同上（成对恢复发布前备份，禁止只退镜像，手工 drop 按表名字面量） |
| 019 | `ai_workbench_triggers`（`019_ai_workbench_triggers.sql`） | AI 工作台触发器数据模型：新建 `ai_workbench_triggers`（type 只放行 cron/event、`UNIQUE(name)`、`webhook_token` 恒空、filter/delivery/dedupe 带体积 CHECK）、`ai_workbench_runs` ADD COLUMN `trigger_id`（FK ON DELETE SET NULL）与 `trigger_type`（枚举 CHECK）及 `idx_ai_workbench_runs_trigger`、能力注册表 `source` CHECK 扩为 `route`/`tool`（建新表 → 显式列清单复制 → 删旧表 → 改名 → 重建两个具名索引，覆盖列逐行保真）；外键列各建索引；回滚口径为成对恢复发布前备份 + 迁移必跑 + 禁止只退镜像（本批有加列），手工回退仅限演练并按表 / 索引名字面量、外键逆序 |
| 020 | `ai_trigger_delivery_records`（`020_ai_trigger_delivery_records.sql`） | 触发器通知投递记录：新表 `ai_trigger_delivery_records`（`run_id` FK `ai_workbench_runs` ON DELETE CASCADE、`trigger_id`/`channel_id` NOT NULL、status CHECK（success/failed/skipped）、attempts CHECK 1–3、`error_kind` 固定短语；run 与 trigger 两索引）；隐私口径：不保存通知标题/正文/诊断摘要/提示词，只存错误类别固定短语；保留期独立于既有 `notification_deliveries` 200 行窗口（本批不自动裁剪）；回滚口径：成对恢复发布前备份 + 迁移必跑 + 禁止只退镜像，手工 drop 仅限演练并按表/索引名字面量 |
| 021 | `ai_trigger_digest_preset`（`021_ai_trigger_digest_preset.sql`） | 值班总结预设标记（Phase 2 批 3）：`ai_workbench_triggers` ADD COLUMN `preset_key`（可空默认 NULL；CHECK 限长 1–32；升级后全部行 NULL，不预置值班总结）与部分唯一索引 `uq_ai_workbench_triggers_preset`（`ON ai_workbench_triggers(preset_key) WHERE preset_key IS NOT NULL`——同周期至多一行，数据库最终仲裁）；只加列不改既有列；回滚口径：成对恢复发布前备份 + 迁移必跑 + 禁止只退镜像（本批有加列），手工回退仅限演练并按列 / 索引名字面量 |
| 022 | `ai_workbench_outputs`（`022_ai_workbench_outputs.sql`） | AI 工作台产出数据模型（Phase 3 批 1）：新表 `ai_workbench_outputs`（12 列：type CHECK 三值、title UNIQUE 1–64 字、definition/delivery 长度 CHECK、schedule/content/last_generated_at 可空、enabled CHECK 0/1 DEFAULT 1，时间戳非负 CHECK）与索引 `idx_ai_workbench_outputs_type(type, enabled)`；隐私口径：只存标题/类型/定义（含复盘正文）/计划与投递渠道编号，不含凭据、渠道地址或密钥；只增不改，无外键；回滚口径为建表类：生产按成对恢复发布前备份 + 迁移必跑 + 禁止只退镜像（「仅退镜像技术上安全」如实登记，由 4.38.0 发版单裁决），手工回退仅限演练并按表/索引名字面量（先删索引再删表，删 022 记录后重放） |
| 023 | `ai_workbench_external_mcp_grants`（`023_ai_workbench_external_mcp_grants.sql`） | AI 工作台外部 MCP 工具授权（Phase 4 批 7）：新表 `ai_workbench_external_mcp_grants`（8 列：`agent_id` FK→`ai_workbench_agents`(id) ON DELETE CASCADE；`server_id` 正整数弱引用 `mcp_servers` 无外键；`tool_name` 1–200、`tool_fingerprint`/`state_fingerprint` 双指纹（≤64 CHECK）；`uq(agent_id, server_id, tool_name)` 与 `idx(server_id, tool_name)`）；只增不改、不动既有表；隐私口径：不存地址/header/配置密文/凭据/入参/结果，备份随库敏感管理；回滚口径为建表类：生产按成对恢复发布前备份 + 迁移必跑 + 禁止只退镜像（「仅退镜像技术上安全」如实登记），手工回退仅限演练并按表/索引名字面量（先删索引再删表，删 023 记录后重放） |
