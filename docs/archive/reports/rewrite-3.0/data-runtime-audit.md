---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0 数据层与运行时调研

- 日期：2026-12-04
- 分支/基线：`feat/fastify-3.0`，基于 2.10.2（`9652e8e`）
- 方法：只读代码与现有文档；只读打开本机开发 `DATA_DIR` 的 SQLite 检查 schema/PRAGMA；未接触生产库。
- 口径：**事实**=代码/文档可核对；**判断**=对 3.0 的建议，不等于现状。

## 1. 数据库

### 1.1 文件、初始化、PRAGMA（事实）

- 库文件固定为 `DATA_DIR/subdeck.db`；首次启动若存在旧名 `configdeck.db`，按 `-wal`、`-shm`、主库顺序改名迁移（`src/db/connection.js:12-26`）。
- 打开即执行静态 schema：`new Database(DB_PATH)` → `db.exec(MAIN_SCHEMA_CORE_SQL + MAIN_SCHEMA_RUNTIME_SQL)`（`src/db/connection.js:28-30`）。
- PRAGMA：`journal_mode=WAL`、`synchronous=NORMAL`、`foreign_keys=ON`（`src/db/schema-core.js:2-4`）；本机开发库实测 `journal_mode=wal`。未设置 `busy_timeout`、`wal_autocheckpoint`、`user_version` 或 `application_id`（`src/db/connection.js:28-30`；迁移 CLI 另行设置 `busy_timeout=5000`，`scripts/lib/migration-backup.js:22-23`）。
- schema 分三处：核心表（`src/db/schema-core.js:1-334`）、运行时/监控/日志表（`src/db/schema-runtime.js:1-409`）、MCP 表（`src/infra/schema/mcp.js:1-123`）。业务表共 41 张，与 `docs/architecture.md:32` 一致；本机库实测也是 41 张（含两张遗留 family 表）。
- 迁移在**模块导入期**执行：`src/db.js` 最后一个 re-export 触发 `src/db/bootstrap.js:18-19` 的 `runMigrations()`，因此 `import 'src/db.js'` 即建库/迁移，不经过 `server.js` 的启动编排（`src/db/bootstrap.js:1-19`，`src/db.js:77`）。
- `db` 是进程内单连接、同步 API；所有业务模块经 `src/db.js` 门面取 `db`（`src/db.js:1-77`）。

### 1.2 表清单与用途（事实）

| 域 | 表 | 用途/备注 |
| --- | --- | --- |
| 核心 | `settings` | 单键值表，混放管理员密码哈希、加密 AI Key、UI 设置、迁移 marker、最近运行状态（`src/db/schema-core.js:6-9`） |
| 资源 | `resources` | 所有资源类型共用一张宽表；静态 schema 仅 14 列，实际 2.10.2 库 51 列（`src/db/schema-core.js:11-26`，`src/db/migrations/schema-ai-updates.js:6-80`） |
| 资源历史 | `resource_versions` | 版本 payload 整体 AES-256-GCM 加密；级联删除（`src/db/schema-core.js:36-59`） |
| 聚合 | `aggregates` | 规则/订阅/TVBox/profile 等聚合；`rule_ids`/`rule_policies`/`options`/`config` 为 JSON 文本；`cached_content` 为旧展示缓存（`src/db/schema-core.js:61-79`） |
| 聚合历史 | `aggregate_versions` | 整包配置快照，`config_json` 明文、不含访问密钥（`src/db/schema-core.js:85-104`） |
| AI 密钥 | `ai_upstream_keys` | 有序上游密钥池；`key_cipher` 加密、`key_prefix` 掩码；按资源级联（`src/db/schema-core.js:114-132`） |
| AI 用量 | `ai_usage_counters` | 日/月预算计数，主键含 `scope_type/scope_id/period_type/period_key`，周期按 Asia/Shanghai（`src/db/schema-core.js:141-170`） |
| TVBox 缓存 | `tvbox_cache`、`aggregate_tvbox_cache` | 资源/聚合的 TVBox 内容缓存，明文；资源/聚合删除级联（`src/db/schema-core.js:172-188`） |
| 订阅快照 | `subscription_content_cache` | 每个聚合×格式最近成功内容；注释明确 content 含节点凭据、明文存本地库（`src/db/schema-core.js:190-206`） |
| 订阅状态 | `subscription_states`、`subscription_access_tokens` | 按 Sub-Store 订阅名做主键；token 为 AES-GCM 密文（`src/db/schema-core.js:212-228`） |
| 体检 | `subscription_checks`、`book_source_checks`、`book_source_check_runs`、`tvbox_checks`、`tvbox_check_runs`、`tvbox_live_channels` | 历史与批次；只存 host/哈希/指标，不存完整 URL（`src/db/schema-core.js:240-330`，`src/db/schema-runtime.js:8-93`） |
| 通知/节假日 | `notification_channels`、`notification_deliveries`、`notification_event_state`、`holiday_cache`、`holiday_fetch_state` | 渠道配置整体加密；发送记录/去重状态；节假日缓存（`src/db/schema-runtime.js:99-183`） |
| 监控 | `hosts`、`host_samples`、`host_install_links`、`service_monitors`、`service_heartbeats` | token 可逆密文+查找哈希；采样 24h；短链只存哈希；监控目标加密（`src/db/schema-runtime.js:276-409`） |
| 遗留 | `family_services`、`family_service_checks` | 旧家庭服务，保留但不读写、不 DROP（`src/db/schema-runtime.js:191-219`，`docs/usage.md:965-967`） |
| 日志 | `access_logs`、`audit_logs` | 公开请求访问日志与后台操作审计（`src/db/schema-runtime.js:226-266`） |
| MCP | `mcp_servers`、`mcp_profiles`、`mcp_profile_tools`、`mcp_tool_prefs`、`mcp_tokens`、`mcp_aggregations`、`mcp_aggregation_servers`、`mcp_aggregation_tools`、`mcp_tool_cache` | 配置密文、Token 哈希、工具白名单；1.32 版本曾整组重建（`src/infra/schema/mcp.js:3-123`，`src/db/migrations/mcp-schema.js:46-89`） |

### 1.3 迁移机制：不是迁移框架（事实）

- 新表/基础列用 `CREATE TABLE IF NOT EXISTS`；增量列用 `ensureColumn()`：`PRAGMA table_info` 后手工 `ALTER TABLE ... ADD COLUMN`（`src/db/migrations/mcp-schema.js:92-97`）。
- 启动顺序是硬编码函数序列，无注册表、无版本号、无 down migration：`runSchemaMigrations()` 先做 MCP 重建/补列，再 AI 列，再运行时列（`src/db/migrations/index.js:112-149`）；随后按固定顺序跑数据迁移（`src/db/migrations/index.js:151-166`）。
- 数据迁移的一次性语义靠 `settings` 里的 marker，而非迁移表：`publish_conversion_v1`（`src/db/migrations/publish-conversion.js:30,194-198`）、`subscription_content_cache_clear_v1`（`src/db/migrations/subscription-content-cache-clear.js:23-37`）、`ai_base_url_merge_v1`（`src/db/migrations/ai-base-url-merge.js:40,283-285`）、`mcp_schema_version=2`（`src/db/migrations/mcp-schema.js:15,46-77`）。
- 部分迁移失败是“记 warn、不中止、下次启动重试”：发布转换（`src/db/migrations/publish-conversion.js:281-300`）、内容快照清理（`src/db/migrations/subscription-content-cache-clear.js:68-100`）、AI 密钥排序（`src/db/migrations/schema-ai-updates.js:150-175`）。
- 迁移前备份写在迁移代码里：发布转换/内容快照用 `PRAGMA wal_checkpoint(FULL)` + `VACUUM INTO` + `integrity_check` + 复制 `secret.key`（`src/db/migrations/publish-conversion.js:33-85`，`src/db/migrations/subscription-content-cache-clear.js:40-67`）；离线迁移脚本用 `createBackup()`（`scripts/lib/migration-backup.js:128-160`）。
- 没有 `schema_migrations` 表、没有每步事务包裹：DDL 若中途失败，可能留下“半套列/索引”，下次启动再补齐（`src/db/migrations/index.js:112-149`）。

### 1.4 判断：3.0 是否需要 schema 重设计

- **判断：不建议在 3.0 一次性重写 41 张业务表。**业务合同（资源/聚合/订阅名/AI 模型行/MCP token/监控目标）都绑在现有行与 ID 上；重写表等于同时改业务与迁移，风险远高于 Fastify 改造。
- **判断：必须换掉迁移机制，而不是换掉业务 schema。**建议 3.0 建立 `schema_migrations(version,name,checksum,applied_at)` + 顺序 SQL/JS 步骤，全部在事务中执行，失败 fail-fast；新装用一份 3.0 baseline schema，老库从 2.10.2 版本号开始逐级迁移。
- **判断：可以做“低风险清账”，不要做“高风险管理”。**适合清理的是派生表/列：`tvbox_cache`、`aggregate_tvbox_cache`、`subscription_content_cache`、体检历史、`host_samples`、`service_heartbeats`、旧 `family_*`、`resources.ai_key`/`resources.access_token`/`aggregates.cached_content` 等遗留列；不适合重置的是 `resources`、`aggregates`、`ai_upstream_keys`、`ai_usage_counters`、`settings`、MCP 配置/Token、`hosts`、`service_monitors`、`notification_channels`、`resource_versions`、`aggregate_versions`。
- **判断：`settings` 应该拆域。**现在同一张表混放密码哈希、加密 Key、UI 设置、迁移 marker、最近运行时间（`src/db/schema-core.js:6-9`，主要键见 `src/modules/settings/core/readers.js:33-200`），迁移/回滚/审计都难；3.0 可拆成 `app_settings`、`auth_settings`、`migration_markers`，但需要一次数据搬迁。

### 1.5 索引与外键（事实）

- 索引集中在 schema 文件与迁移中；关键索引：`resources(kind)`（`src/db/schema-core.js:28`）、`resource_versions(resource_id,version_no DESC)`/hash/created（`:54-59`）、`aggregates(updated_at DESC)`（`:79`）、`ai_upstream_keys(resource_id,id)`（`:131-132`）及迁移补的 `(resource_id,sort,id)`（`src/db/migrations/schema-ai-updates.js:150-175`）、`ai_usage_counters(period_type,period_key)`（`src/db/schema-core.js:169-170`）、`access_logs` 三组排序索引（`src/db/schema-runtime.js:245-249`，迁移会按 `index_xinfo` 重建，`src/db/migrations/schema-runtime-updates.js:89-140`）、`audit_logs(action,created_at)`（`src/db/schema-runtime.js:264-266`）、主机/监控/心跳索引（`:302-328,388-408`）。
- 声明了外键并级联的表：`resource_versions`、`aggregate_versions`、`ai_upstream_keys`、`tvbox_cache`、`aggregate_tvbox_cache`、`subscription_content_cache`、`family_service_checks`、`host_samples`、`host_install_links`、`service_heartbeats`（`src/db/schema-core.js:50,97,128,178,187,205`，`src/db/schema-runtime.js:215,322,343,402`）。
- **大量逻辑关系没有外键**：`aggregates.rule_ids`/`rule_policies` 是 JSON（`src/db/schema-core.js:66-67`）；`subscription_states`/`subscription_access_tokens` 用订阅名（`:212-228`）；体检表用 `subscription_name`/`source_hash`/`target_hash`（`:240-260,273-296`，`src/db/schema-runtime.js:8-38`）；`mcp_profile_tools`/`mcp_aggregation_tools`/`mcp_tool_cache` 无外键（`src/infra/schema/mcp.js:35-49,106-122`）；`notification_deliveries.channel_id` 故意不级联（`src/db/schema-runtime.js:117-128`）。
- **实际 schema 有漂移**：`resources` 静态 14 列/实际 51 列（`src/db/schema-core.js:11-26`；增量列见 `src/db/migrations/schema-ai-updates.js:6-80`、`src/db/migrations/schema-updates.js:44-80`）；`access_logs` 静态 16 列/实际 22 列（`src/db/schema-runtime.js:226-243`；AI 列见 `src/db/migrations/schema-runtime-updates.js:45-90`）。3.0 若只读静态 schema 会漏列。

### 1.6 高风险表

| 表 | 风险 | 证据 |
| --- | --- | --- |
| `resources` | 51 列宽表；公开 slug、AI 模型/密钥/计费、TVBox/书源内容全在此；旧列 `ai_key`/`access_token` 仍保留 | `src/db/schema-core.js:11-26`；`src/db/migrations/schema-ai-updates.js:6-80` |
| `aggregates` | 公开链接与配置 JSON、缓存；`rule_ids` 无外键，删除/改名需业务层同步 | `src/db/schema-core.js:61-79` |
| `ai_upstream_keys` | 密钥密文、排序/冷却；迁移错误会影响所有 AI 请求 | `src/db/schema-core.js:114-132` |
| `ai_usage_counters` | 预算执行/告警状态；计数错会导致 429 或预算失效；仅查询时懒清理 13 个月 | `src/db/schema-core.js:141-170`；`src/modules/ai-gateway/usage/counters.js:206-220`；`src/modules/ai-admin/handlers.js:263-270` |
| `access_logs` | 高增长、22 列、含 AI 费用/Token 统计；异步队列上限 1 万，崩溃会丢队列 | `src/db/schema-runtime.js:226-249`；`src/modules/logs/core/writer.js:23,62-88` |
| `audit_logs` | 合规历史；同步写入，日志失败不影响业务 | `src/db/schema-runtime.js:251-266`；`src/modules/logs/core/writer.js:149-187` |
| `hosts`/`host_samples`/`host_install_links` | token 可逆密文+哈希；采样 24h；短链一次性，误迁移会泄露或失效 | `src/db/schema-runtime.js:276-348`；`src/modules/monitor-hosts/token.js:8-14` |
| `service_monitors`/`service_heartbeats` | 目标/摘要加密；通知状态/冷却列；心跳 30 天 | `src/db/schema-runtime.js:354-409` |
| `mcp_servers`/`mcp_tokens`/`mcp_aggregations` | 配置密文、Token 哈希/端点绑定、工具白名单；MCP 流与 Token 撤销强关联 | `src/infra/schema/mcp.js:3-122`；`src/modules/mcp/gateway/streams.js:59-120` |
| `subscription_states`/`subscription_access_tokens`/`subscription_content_cache` | 以外部 Sub-Store 订阅名为主键；改名/删除要业务层 fan-out；快照含节点凭据 | `src/db/schema-core.js:190-228`；`src/db/settings-store.js:26-53,60-109`（改名/删除实现） |
| `resource_versions`/`aggregate_versions` | 资源历史加密、聚合历史明文；`secret.key` 丢失则历史不可读 | `src/db/schema-core.js:30-59,81-104`；`src/infra/crypto.js:98-125` |
| `settings` | 密码哈希、加密 AI Key、迁移 marker、运行状态混放；键空间无 schema | `src/db/schema-core.js:6-9`；`src/modules/settings/core/readers.js:33-200` |

### 1.7 备份与恢复（事实）

- 应用没有内置定时备份/管理端备份；`DATA_DIR/backups` 只有离线迁移脚本产物（`scripts/lib/rerandom-apply.js:296-299`）。
- 官方备份口径是停容器冷备：`docker compose stop` → 复制 `data/`（含 `subdeck.db`、`secret.key`、`victoriametrics/`）与 `substore-data/` → `start`（`docs/usage.md:1178-1191`，`.claude/agents/context/deploy.md:22,32`）。
- 迁移/离线脚本的高保证备份是 `VACUUM INTO` 一致快照 + `integrity_check` + SHA256 + 复制 `secret.key`（`scripts/lib/migration-backup.js:22-23,39-66,128-160`；`src/db/migrations/publish-conversion.js:33-85`）。
- WAL 下运行中直接复制主库可能不一致；生产迁移脚本要求停写、无未 checkpoint 的 `-wal`/`-shm`，并在前后做 checkpoint/哈希（`docs/usage.md:1220`）。
- 备份必须与 `secret.key` 成对；否则 AI Key、通知配置、MCP 配置、主机 token、服务监控目标、状态页 token、资源版本 payload 均无法解密（`docs/architecture.md:32-42`，`docs/usage.md:965,1191`）。

## 2. 配置体系

### 2.1 进程环境变量（事实）

| 变量 | 默认 | 用途/来源 |
| --- | --- | --- |
| `PORT` | `8787` | 单一 HTTP 入口（`src/infra/config.js:13`；Dockerfile 与 compose 重复，`Dockerfile:75`，`docker-compose.yml:19`） |
| `HOST` | `0.0.0.0` | 监听地址（`src/infra/config.js:14`） |
| `DATA_DIR` | 仓库下 `data/` | 数据根；导入 `paths.js` 时即 `mkdir`（`src/infra/paths.js:9-11`；Docker 为 `/data`，`Dockerfile:77`） |
| `COOKIE_DOMAIN` | 空 | 跨子域登录 Cookie 的 Domain（`src/infra/config.js:19`；`src/modules/auth/session.js:31-33`） |
| `PROXY_SOCKET` | 空 | 反代专用 Unix socket；额外监听并信任该连接（`src/infra/config.js:21`；`src/infra/proxy-socket.js:15-54`） |
| `TRUST_PROXY` | 空 | 可信代理 IP/CIDR/主机名；主机名每 30s 重解析（`src/infra/client-ip.js:23,95-143`） |
| `PROXY_SECRET` | 空 | 反代共享密钥头 `X-Subdeck-Proxy-Token`（`src/infra/client-ip.js:39-51,183-191`） |
| `ADMIN_PASSWORD` | 空 | 每次启动把管理员密码同步为该值；空则沿用 DB（`src/modules/auth/core/index.js:62-72`） |
| `AI_THINKING_MODE` | `off` | thinking 注入模式的 env 回落值；DB 设置优先（`src/modules/settings/core/readers.js:152-160`） |
| `AI_THINKING_MIN_MAX_TOKENS` | `1024` | thinking 阈值 env 回落；DB > env > 默认（`src/modules/settings/core/readers.js:162-168`） |
| `SUB_DECK_HOLIDAY_SCHEDULER` | 启用 | `0` 关闭节假日定时刷新（`src/modules/holidays/core/index.js:251-253`） |
| `SUB_DECK_MCP_SCHEDULER` | 启用 | `0` 关闭 MCP 后台巡检（`src/modules/mcp/patrol.js:40-49`） |
| `SUB_DECK_STARTUP_TRACE` | 关闭 | 严格 `'1'` 输出启动阶段耗时（`src/infra/lifecycle.js:162`） |
| `SUB_DECK_STATS_CACHE` | 启用 | `'0'` 关闭统计页 10s 进程内缓存（`src/modules/logs/traffic-stats/index.js:39-50`） |
| `SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED` | DB 值 `'0'` | AI 助手代理超时确认开关的 env 覆盖（`src/modules/ai-assistant/budgets.js:15,38-48`） |
| `SUBSTORE_EMBEDDED` | 启用 | 非 `false/0/off/no` 即启动内置 Sub-Store（`src/infra/substore-embedded.js:33-36`） |
| `SUBSTORE_EMBED_PORT` | `3100` | 内置引擎回环端口（`src/infra/substore-embedded.js:46-49`） |
| `SUBSTORE_BUNDLE_PATH` | `<root>/substore/sub-store.bundle.cjs` | 引擎 bundle（`src/infra/substore-embedded.js:18,38-40`） |
| `SUBSTORE_DATA_DIR` | `<DATA_DIR>/substore` | 引擎数据目录（`src/infra/substore-embedded.js:42-44`） |
| `SUBSTORE_API_URL` | 空 | 外部引擎地址；内置启动成功后内存覆盖优先（`src/modules/substore/core/client.js:17-27`） |
| `SUBSTORE_EMBEDDED_VERBOSE` | 空 | `'1'` 时输出引擎日志（`src/infra/substore-embedded.js:69-71`） |
| `HOST_AGENT_ASSET_DIR` | 空 | 旧版本采集器产物只读回退目录（`src/modules/monitor-hosts/agent-assets.js:31-37`） |
| `TZ` | 系统时区 | 仅用于 MCP stdio 子进程等；业务时间固定 Asia/Shanghai（`src/modules/mcp/upstream/session-stdio.js:84-89`；`src/shared/ai/budget-config.js:1-15`） |
| `VM_ENABLED` | 启用 | `1/0`；`0` 完全不写不查（`src/modules/vm-metrics/config.js:81-87,120-127`；`docker-vm-start.sh:49-56`） |
| `VM_URL` | 代码未设置=禁用；Docker 注入 loopback | 只接受 http+loopback（`src/modules/vm-metrics/config.js:93-108`；`Dockerfile:86`；`docker-compose.yml:37`） |
| `VM_LATENCY_OFFSET` | `10s` | 1–300 秒；Node 与 shell 双实现（`src/modules/vm-metrics/config.js:60-74`；`docker-vm-start.sh:164-194`） |
| `VM_QUEUE_MAX` | `2000` | 异步写入队列上限，钳制 100000（`src/modules/vm-metrics/config.js:45-52`） |
| `VM_RETENTION_PERIOD` / `VM_MEMORY_LIMIT` | `90d` / `256MB` | 仅 shell 传给 VM 二进制（`docker-vm-start.sh:226-233`） |
| `VM_STORAGE_PATH` / `VM_LISTEN_ADDR` | `${DATA_DIR}/victoriametrics` / `127.0.0.1:8428` | 仅 shell；有目录/loopback 校验（`docker-vm-start.sh:104-130,148-162`） |
| 构建期 | `SUBSTORE_VERSION` / `SUBSTORE_BUNDLE_SHA256` / `agent_signing_key` | 固定 Sub-Store 并校验 SHA；采集器私钥以 BuildKit secret 必需（`Dockerfile:12-22,48-58`） |

### 2.2 DB settings 与 env 的边界（事实）

- DB 负责运行时可改的业务设置：AI base URL/模型/加密 Key、thinking 覆盖/模式/阈值、预算执行开关、日志保留、体检开关/阈值、通知去重、备案号、公开地址、版本保留、MCP 内置开关/工具版本、节假日远端配置、状态页配置、各类“最近运行时间”和迁移 marker（`src/modules/settings/core/readers.js:33-200`；`src/modules/monitor-services/constants.js:8-14`；`src/modules/mcp-server/core/tool-prefs.js:137-141`）。
- env 负责进程/部署与 env-only 能力：监听、数据目录、代理 socket/信任、VM、Sub-Store、启动开关；两者有明确优先级：`DB > env > 代码默认`（thinking，`src/modules/settings/core/readers.js:152-168`）；`ADMIN_PASSWORD` 则是启动时 env → DB 单向覆盖（`src/modules/auth/core/index.js:62-72`）。
- 公开地址是 DB `public_base_url` 优先，否则从可信请求的 `X-Forwarded-Proto/Host/Prefix` 推导（`src/infra/public-url.js:111-167`；`src/modules/settings/core/readers.js:122-124`）。
- **判断：**3.0 应保留这条边界：env 只放“部署/进程/secret”，业务可调项只放 DB；不要把 DB 里的 AI/体检/保留策略搬到 env，否则开源用户无法在界面改。

### 2.3 VERSION 与前端构建（事实）

- 版本唯一来源是 `package.json.version`：`src/infra/config.js:9-12` 同步读取；`/health`（`src/http/server.js:21`，`src/http/fastify/health.js:20`）、`/api/auth/me`（`src/modules/auth/handlers.js:100-105`）、启动横幅（`src/infra/banners.js:8-13`）都用它；Docker 镜像 tag 由发布流程另行维护。
- 前端 Vite `base:'/deck/'`、`outDir=../public`，开发代理 `/deck/api` 与公开路径（`web/vite.config.ts:12-45`）；生产不使用 `VITE_*` 运行时配置，唯一 `import.meta.env` 是 `DEV` 登录捷径（`web/src/pages/login/login-page.tsx:22`）；版本由 `/api/auth/me` 返回，不注入 bundle。
- 采集器产物版本也取 `package.json.version`，且必须严格 `x.y.z`（`scripts/build-agent.mjs:55-62`；`src/shared/agent-version.js:1-13`）。

### 2.4 配置问题（事实 + 判断）

- **重复默认值**：`PORT` 在 `config.js:13`、`Dockerfile:75`、`docker-compose.yml:19`、`docs/usage.md:149` 各写一次；`DATA_DIR` 在 `paths.js:9`、`Dockerfile:77`、compose 卷各写一次；`AI_THINKING_*` 在 `readers.js:152-168`、compose、`.env.example:46-51`、文档各写一次；`VM_URL` 在 `vm-metrics/config.js:17`、Dockerfile、compose、`.env.example:27`、文档各写一次。
- **命名不一致**：运行时是 `SUB_DECK_*`（`src/infra/lifecycle.js:162`、`src/modules/mcp/patrol.js:40`），迁移/测试是 `SUBDECK_*`（`scripts/lib/rerandom-cli.js:157-158`，`test` 的 `SUBDECK_MIGRATION_*`）；`HOST_AGENT_ASSET_DIR` 无 `SUB_DECK_` 前缀（`src/modules/monitor-hosts/agent-assets.js:31`）。
- **未进入 `.env.example`/主环境变量表**：`HOST` 与 `SUBSTORE_EMBEDDED_VERBOSE` 在主文档有（`docs/usage.md:150,158`）但 `.env.example` 未列；`SUB_DECK_STATS_CACHE`、`SUB_DECK_STARTUP_TRACE` 只在技术债/报告出现（`docs/tech-debt.md:534-535`）；`SUB_DECK_MCP_SCHEDULER` 只在测试夹具文档出现（`docs/test-data-fixture.md:140`）；`SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED` 主文档未列（`src/modules/ai-assistant/budgets.js:15,38-48`）。
- **同一规则双实现**：`VM_ENABLED`/`VM_LATENCY_OFFSET`/`VM_URL`/loopback 限制在 Node（`src/modules/vm-metrics/config.js:60-176`）与 shell（`docker-vm-start.sh:46-194`）各写一遍；3.0 应只保留一份解析/测试向量，另一侧从环境读取结果或共享常量。
- **`TZ` 的语义被高估**：容器 TZ 只影响 shell/子进程；预算周期固定 Asia/Shanghai（`src/shared/ai/budget-config.js:1-15`），日志时间是 UTC ISO（`src/infra/logger.js:196-198`），MCP stdio 才读取 `TZ`（`src/modules/mcp/upstream/session-stdio.js:84-89`）。
- **判断：**3.0 应做一个集中 config 模块：启动时一次性解析、类型校验、未知变量告警、`/health` 或启动日志只输出“已启用/已禁用”不输出值；并明确“env 改动需重启、DB 设置即时生效”的边界。

## 3. 启动 / 关闭 / 生命周期

### 3.1 启动顺序（事实）

1. `server.js` 先 `createApp()` 组装 handler/路由，再 `http.createServer(app.handleRequest)`；随后 `configureAggregateExpiryHooks` 注入 MCP 流关闭回调（`server.js:39-46`）。
2. `startApplication()` 校验注入依赖，依次：`ensureAdminPassword` → `ensureMcpProfiles` → `verifySecretKey` → 可信代理主机名解析 → 启动内嵌 Sub-Store → 启动代理 socket → TCP `listen` → 注册 server `error`（`src/infra/lifecycle.js:144-193`）。
3. `verifySecretKey` 调用 `getSecretKey()`；**文件缺失时会生成新 key**，只有文件存在但长度非 32 字节才退出（`src/infra/lifecycle.js:84-98`，`src/infra/crypto.js:34-60`）。
4. `onListening` 读 AI 配置、启动全部后台任务、打印启动横幅（`src/infra/lifecycle.js:100-114`）。
5. 启动依赖漏注入会在任何副作用前抛错；后台任务漏注入同理（`src/infra/lifecycle.js:20-24`，`src/infra/background-tasks.js:24-28`）。
6. 端口被占用或其他 listen 错误：记录后 `process.exit(1)`（`src/infra/lifecycle.js:124-135`）。
7. 内嵌 Sub-Store 启动失败只记 error、继续启动；监听失败/socket 失败则退出（`src/infra/lifecycle.js:26-34`，`src/infra/proxy-socket.js:34-54`）。
8. 同一进程没有 `uncaughtException`/`unhandledRejection` 处理器；信号处理只注册 SIGINT/SIGTERM（`src/infra/shutdown.js:97-98`）。

### 3.2 后台任务（事实）

| 任务 | 首跑/周期 | 证据 |
| --- | --- | --- |
| 资源第三方同步 | 15s 首跑，60s tick | `src/modules/resources/sync/index.js:23,185-197` |
| 订阅自动体检 | 60s 首跑，60s tick，单批 90s 预算 | `src/modules/subscription-checks/run/auto.js:85-103`；`src/modules/subscription-checks/core/constants.js:10-12` |
| 书源自动体检 | 60s 首跑，60s tick；启动先标记中断+清理 | `src/modules/book-source-checks/auto/index.js:64-80`；`src/modules/book-source-checks/core/constants.js:61-62` |
| TVBox 体检 | 无周期自动调度；启动标记中断+清理 | `src/modules/tvbox-checks/run/index.js:54-57` |
| 节假日刷新 | 5s 首跑，60s 检查；`SUB_DECK_HOLIDAY_SCHEDULER=0` 关闭 | `src/modules/holidays/core/index.js:251-269` |
| MCP 巡检 | 30s 首跑，5min；`SUB_DECK_MCP_SCHEDULER=0` 关闭 | `src/modules/mcp/patrol.js:40-49` |
| 聚合到期兜底 | 15s tick，启动先跑一次 | `src/modules/aggregates/expiry.js:14,89-109` |
| 主机采样/短链清理 | 1h tick | `src/modules/monitor-hosts/retention.js:13,27-40` |
| 服务监控调度/心跳保留 | 5s tick；心跳 1h 清理，保留 30 天 | `src/modules/monitor-services/scheduler.js:16-19,198-227` |
| 资源/聚合版本保留 | 启动后立即 + 24h | `src/modules/versions/retention/index.js:78-95`；`src/modules/aggregate-versions/retention.js:78-85` |
| 日志保留 | 启动先清理 + 6h；访问日志默认 90 天，审计固定 365 天 | `src/modules/logs/core/readers.js:30-63`；`src/modules/logs/core/writer.js:8-14` |

- 所有定时器基本 `unref()`，不阻止进程退出；启动顺序由 `src/infra/background-tasks.js:30-59` 固定，且只在 `listen` 成功后启动（`src/infra/lifecycle.js:110-113`）。

### 3.3 关闭（事实）

- SIGINT/SIGTERM：先停服务监控调度、尝试一次 VM flush（不 await）、`server.close()`（不 await）、关闭代理 socket 并删除 socket 文件、停止内嵌 Sub-Store，最后 flush 访问日志→`db.close()`→`process.exit(0)`；5 秒兜底强制走同一收尾（`src/infra/shutdown.js:52-100`）。
- 访问日志队列在关库前必须 flush，否则丢队列（`src/infra/shutdown.js:25-36`）。
- 只停了 `stopMonitorScheduler`；资源同步、体检、节假日、版本保留等定时器没有显式 stop，依赖 `unref` + 快速 exit（`src/infra/shutdown.js:62-66`；`server.js:79-89`）。
- 没有显式 `closeAllMcpStreams()`；MCP SSE 流只靠 `server.close()` 与 5 秒强制退出（`src/modules/mcp/gateway/streams.js:102-120` 提供了方法，但 `src/infra/shutdown.js` 未调用）。
- Docker 下 PID1 是 `subdeck-vm-start`，TERM/INT 转发给 Node 与 VM；Node 7 秒未退则 KILL（`docker-vm-start.sh:255-265,290-309`；`docker-entrypoint.sh:21`）。

### 3.4 端口、socket、请求体（事实）

- TCP 默认 `0.0.0.0:8787`，只 `server.listen(port, host, cb)`，未设置 Node 的 `headersTimeout`/`requestTimeout`/`keepAliveTimeout`（`src/infra/lifecycle.js:116-121`）。
- 可选 `PROXY_SOCKET` 是独立 `http.Server`，同 handler；连接上打 `TRUSTED_PROXY_SOCKET` 标记，启动时清理旧文件，socket 设为 `0666`，失败退出（`src/infra/proxy-socket.js:15-54`）。
- 请求体：普通 JSON 8MiB（`src/infra/config.js:15`，`src/http/body.js:4-18`）、AI 32MiB（`src/infra/config.js:16`）、ASR 25MiB 且读取 60s 超时（`src/modules/ai-gateway/constants.js:40`，`src/http/body.js:26-62`）、MCP 1MiB（`src/modules/mcp/gateway/rpc.js:4`）、主机上报 32KiB（`src/modules/monitor-hosts/validation.js:18`）。

### 3.5 3.0 装配根必须保留的行为（判断）

- 迁移/建库必须先于 listen，但不能在任意模块 import 时偷偷发生；建议 `buildApp()` 显式 `await initDb()`，失败即退出。
- 启动顺序：管理员凭据同步 → MCP profile 补齐 → secret.key 校验 → 信任代理解析 → 内嵌引擎 → proxy socket → listen → 后台任务；漏依赖 fail-fast。
- 内嵌 Sub-Store 失败可降级；proxy socket/listen 失败必须退出；端口占用提示保持可操作。
- `listen` 成功后才启动后台任务；关闭时先停调度、关监听、停引擎、flush 访问日志、关库；保留 5 秒兜底。
- 保留 `/health`、`/deck` 前缀、静态 CSP、全局三个安全头、公开 root 路径与 `/deck` 同实现。
- 3.0 应额外补：MCP/SSE 流显式关闭、全部后台任务 stop、`server.close()` 等待带超时、启动期 secret.key 与已有密文一致性检查。

## 4. 日志与可观测性

### 4.1 应用日志（事实）

- 自研 JSON logger：级别 debug/info/warn/error，默认 stdout；`createLogger` 有 `child/setLevel`（`src/infra/logger.js:207-241`）。Fastify 骨架显式 `logger:false`（`src/composition/fastify-app.js:16-24`）。
- 脱敏在写日志前做：敏感键词表、URL userinfo/query 去除、Authorization/Bearer/JSON/赋值形式替换、错误对象序列化（`src/infra/logger.js:9-70,145-205`）；`errText` 去 URL 并截断（`:259-267`）。
- 启动横幅/阶段日志走 `console`，是唯一允许 console 的 infra 文件（`src/infra/banners.js:1-5,10-48`）。
- 访问日志与审计日志是**数据库表**，不走 logger（`src/logs.js:6-26`）。

### 4.2 访问日志、字节数、499（事实）

- 只在公开路由/AI 网关入口调用 `trackAccess(req,res)`；管理 `/api` 由 `src/http/router.js:5-31` 直接分发，不写访问日志（`src/modules/logs/core/access-tracker.js:1-16`，`src/modules/ai-gateway/public/dispatch.js:273-277`，`src/modules/subscriptions/public-routes.js:62-241`）。
- 进入时记录开始时间与 `res.socket.bytesWritten` 基线；`finish` 或 `close` 只 finalize 一次；`close` 且 `!writableFinished` 记 499；`bytes = socket.bytesWritten - start`；duration 用 `hrtime`（`src/modules/logs/core/access-tracker.js:37-94`）。
- 路径脱敏：去 query、decode、去尾斜杠、剥离控制字符、视频签名 ID 替换为 `[signed]`（`src/modules/logs/core/access-tracker.js:20-34`）。
- 499 额外上下文：AI 网关在内存 tracker 记录阶段/上游状态/候选序号/尝试次数/首字节，finalize 时写入 `abort_*`；非 499 至少有上游尝试时写 `candidate_index`/`upstream_attempts`（`src/modules/ai-gateway/abort-tracker.js:1-133`，`src/infra/access-log-detail.js:106-141`）。
- 访问日志异步队列：上限 10000，批 200，`setImmediate` flush，整批事务；失败回滚并丢弃该批，日志失败不影响业务（`src/modules/logs/core/writer.js:21-88`）。
- 查询前先 `flushAccessLogs()`，保证刚完成请求可见（`src/modules/logs/core/readers.js:13-28`）。

### 4.3 审计、AI 用量、监控指标（事实）

- 审计是同步 `INSERT audit_logs`，失败只记 logger（`src/modules/logs/core/writer.js:149-187`）；`audit()` 从请求解析 IP/UA/管理员名（`src/modules/logs/audit.js:9-24`）。
- AI 用量两条线：`access_logs` 的 model/upstream_model/input_tokens/output_tokens/is_stream/first_byte_ms + detail 费用键（`src/db/migrations/schema-runtime-updates.js:45-90`；`src/infra/access-log-detail.js:143-176`）；`ai_usage_counters` 按聚合/模型×日/月累加，支持预算软/硬告警（`src/modules/ai-gateway/usage/counters.js:21-75`）。13 个月清理只在用量查询时懒执行（`src/modules/ai-admin/handlers.js:263-270`）。
- 监控指标：SQLite 是事实源；主机上报提交/服务探测应用后异步入有界队列，POST 到 loopback VictoriaMetrics；队列满/失败只计数与类别，不影响主流程（`src/modules/vm-metrics/writer.js:1-202`，`docs/architecture.md:51`）。关闭时最多尝试一次 flush，不延长 5 秒预算（`src/infra/shutdown.js:39-45`）。

### 4.4 Fastify 重写后必须重新实现的钩子（判断）

| 旧行为 | Fastify 对应实现要点 |
| --- | --- |
| 全局安全头（`src/http/server.js:127-131`） | `onRequest` 设置；404/错误响应也要带（骨架已做，`src/http/fastify/security.js:1-8`） |
| 访问日志/499/bytes | `onRequest` 建上下文；`onResponse` + `onRequestAbort` + `reply.raw.on('close')` 三路 finalize；`reply.raw.socket.bytesWritten`；`reply.raw.writableFinished` 判 499（`src/modules/logs/core/access-tracker.js:37-94`） |
| 认证在读 body 前 | 用 `onRequest`/`preParsing` 做会话 guard；不要依赖默认 `preHandler`（默认已在 body 解析后） |
| 审计 | handler 内 `request.raw` 取 headers/socket；保持同步写与脱敏（`src/modules/logs/audit.js:9-24`） |
| AI SSE/ASR 原始流 | `reply.hijack()` + `reply.raw`；不要依赖 `onResponse` 一定触发；显式监听 raw `close/finish`（`src/modules/ai-gateway/public/dispatch.js:267-321`） |
| MCP GET SSE | 同上 + 流注册表/Token 撤销/关闭；关闭进程时显式 `closeAllMcpStreams()`（`src/modules/mcp/gateway/streams.js:1-120`） |
| 代理 socket | 独立 `http.Server` + `app.routing(req,res)`；保留连接 symbol 标记与 `0666`/unlink（`src/infra/proxy-socket.js:15-54`） |
| 静态/CSP/`/agent` 排除 | `@fastify/static` + `setHeaders`；HTML 才加 CSP；`public/agent/**` 仍只走 API 下载（`src/http/static.js:22-30,37-51`） |
| 404/错误体 | `/api`、`/deck/api` JSON；其他 text；`HttpError` 形状不变（`src/http/fastify/errors.js:1-50`） |
| cookie | `@fastify/cookie` 只负责解析；Set-Cookie 仍手工拼以保留 `HttpOnly/SameSite=Lax/Secure/Domain/Path`（`src/modules/auth/session.js:36-60`） |

- **判断：不要打开 Fastify 默认 pino 请求日志**；它会记录 URL/IP/host 等请求元数据，绕过现有脱敏与“访问日志只记公开请求”的口径。保留自研 logger，Fastify 只做协议层。

## 5. 安全与部署运行时事实

### 5.1 secret.key、密文、会话（事实）

- `secret.key` 32 字节、0600；存在但长度异常会启动失败；**不存在时会生成新 key**（`src/infra/crypto.js:9-60`，`src/infra/lifecycle.js:84-98`）。
- 加密列：`resources` 的 AI key（旧列）、`resource_versions.payload_encrypted`、`ai_upstream_keys.key_cipher`、`subscription_access_tokens.secret_encrypted`、`notification_channels.config_encrypted`、`mcp_servers.config_cipher`、`mcp_aggregation_servers.config_cipher`、`hosts.token_cipher`、`service_monitors.target_cipher/target_summary_cipher`、`family_services.url_cipher`、状态页 token（`src/db/schema-core.js:49,118,226`；`src/db/schema-runtime.js:106,195,281,360-361`；`src/infra/schema/mcp.js:8-20,84-101`；`src/modules/monitor-services/constants.js:8-14`）。
- `settings.value` 本身不做整表加密：密码是 scrypt 哈希、AI Key 是 AES-GCM 密文、迁移 marker 与普通 UI 设置是明文文本（`src/db/schema-core.js:6-9`）；`aggregate_versions.config_json` 明确不含密钥但也是明文；`subscription_content_cache.content`、TVBox 缓存、`hosts.last_sample_json` 明文（`src/db/schema-core.js:95,199-200`，`src/db/schema-runtime.js:289`）。
- **判断：这是 3.0 最高优先级的安全/数据问题。**如果生产 `secret.key` 丢失/不匹配，当前启动会生成新 key 继续跑，而不是 fail-fast；AI Key 读取会静默变空（`src/modules/settings/core/readers.js:170-177`），主机/服务/MCP/版本历史随后才在解密时失败。3.0 必须在启动时检查“库中是否存在任一密文列”，存在则要求 `secret.key` 存在且能解密一条样例，否则拒绝启动。
- `secret.key` 没有轮换实现；只有主机 token、MCP token、状态页 token 的轮换（`src/modules/monitor-hosts/token.js:8-14`，`src/modules/mcp/tokens.js:62,79`，`src/modules/monitor-services/handlers.js:341-371`）。轮换 `secret.key` 等于全量重加密，3.0 需要单独迁移工具与回滚。
- 会话是进程内 `Map`，7 天 TTL，60s 清理；重启/多实例即失效；改密会清空全部会话（`src/modules/auth/core/index.js:15-16,46-50,102-125,160-168`）。

### 5.2 Cookie、限流、客户端 IP（事实）

- Cookie 名 `cd_session`；`Path=/`、`HttpOnly`、`SameSite=Lax`、可选 `Domain`、可选 `Secure`；`Secure` 只看 `req.socket.encrypted` 或任意 `X-Forwarded-Proto=https`，不校验该头是否来自可信代理（`src/modules/auth/session.js:23-29,36-60`，`src/modules/auth/core/index.js:230-231`）。
- 登录限流按 `resolveClientIp()`：同一 IP 6 次失败/分钟，锁 60s；校验前先占 pending，防并发绕过；尝试表 15min TTL、上限 1 万（`src/modules/auth/core/index.js:20-44,175-207`）。
- MCP 限流：IP 120/min、端点 300/min、Token 默认 60/min（可配 1–600）、工具 60/min（网络工具 30/min）；桶是进程内 Map，无全局容量上限/后台清理（`src/modules/mcp/gateway/rate-limit.js:1-66`）。
- 主机上报：IP 120/min（鉴权前），同 token 15s 一次；失败/限流不读 body（`src/modules/monitor-hosts/rate-limit.js:10-48`，`src/modules/monitor-hosts/report.js:7-14`）。安装短链/脚本/离线包分别 30/20/5 次/分钟/IP（`src/modules/monitor-hosts/rate-limiter.js:11-65`）。
- 客户端 IP：可信 socket 标记 / `PROXY_SECRET` 常量时间比较 / `TRUST_PROXY` BlockList 三选一；XFF 从右向左取第一个非信任地址，解析失败回退 socket；不可信直连完全不看 XFF/X-Real-IP（`src/infra/client-ip.js:183-249`）。
- **判断：**Cookie 的 `Secure` 判断绕过可信代理校验，是现有行为；3.0 若统一用 `resolveClientIp` 的信任模型，应把 `X-Forwarded-Proto` 也纳入“仅可信代理”判断，或明确保留并测试。

### 5.3 Docker / 入口 / 运行时假设（事实）

- 运行镜像 `node:26.13.0-alpine`，`NODE_ENV=production`、`PORT=8787`、`HOST=0.0.0.0`、`DATA_DIR=/data`、Sub-Store 内置、VM 默认开启（`Dockerfile:72-87`）。
- 运行阶段只复制 `package.json`、`server.js`、`src`、构建后的 `public`、`public/agent`、Sub-Store bundle、VM 二进制、许可证；**没有 `node_modules`**（`Dockerfile:96-135`；这与 2.x“零 npm 运行时依赖”一致，`docs/architecture.md:15`）。
- PID1 是 `sub-deck-entrypoint` → root 时 `chown -R node:node DATA_DIR`、处理 `PROXY_SOCKET` 目录后 `su-exec node subdeck-vm-start`；非 root 直接 exec（`docker-entrypoint.sh:8-24`）。`subdeck-vm-start` 可选启动 VM，并转发 TERM/INT、7 秒强杀 Node（`docker-vm-start.sh:255-265,290-309`）。
- 健康检查是 `GET /deck/api/auth/me`（未登录也 200），30s 间隔、5s 超时、15s start-period、3 次重试（`Dockerfile:140-141`）；它依赖 DB 迁移/`isInitialized` 能读 settings，属于 readiness 而非纯 liveness。
- 升级方式是替换镜像 + `docker compose up -d --wait`；数据卷 `./data:/data`、`./substore-data:/data/substore`、`./proxy:/run/subdeck-proxy`（`docker-compose.yml:14-16,56-61`；`.claude/agents/context/deploy.md:32-35`）。没有应用内升级器/迁移协调器。
- 构建需要 `agent_signing_key` BuildKit secret，缺失即失败；采集器源码内置生产公钥并断言一致（`Dockerfile:48-58`）。**判断：开源后外部用户没有这把私钥就无法构建镜像/采集器**；3.0 必须决定“只发布官方签名镜像”还是“提供无采集器/测试签名的开发构建”。
- 采集器产物由 `scripts/build-agent.mjs` 生成到 `public/agent/<version>/`（4 个公开件 + 2 个 `.sig`），版本严格 `x.y.z`，需要 Ed25519 私钥（`scripts/build-agent.mjs:1-10,296-304`）；旧版本可用 `HOST_AGENT_ASSET_DIR` 回退（`src/modules/monitor-hosts/agent-assets.js:31-37`）。`tools/` 是流水线/夹具工具，不进入运行镜像（`.dockerignore:4-11`）。

### 5.4 开源后的多实例 / 反向代理 / 子路径假设（事实 + 判断）

- 架构明确是单实例：单 Node 进程、SQLite、无外部数据库/队列（`docs/architecture.md:15`）。会话、登录限流、MCP 限流/SSE 流、访问日志队列、VM 写队列、后台定时器都是进程内状态（`src/modules/auth/core/index.js:16`；`src/modules/mcp/gateway/rate-limit.js:6-20`；`src/modules/mcp/gateway/streams.js:1-8`；`src/modules/logs/core/writer.js:26-29`）。
- **判断：**3.0 仍应声明“单实例”；多实例需要外部 session/限流/SSE broker + SQLite 写协调，不能只靠 Fastify 多开。
- 应用假设部署在域名根路径，明确“暂不支持子路径反向代理”（`docs/usage.md:1028`）。管理端固定 `/deck/`（`web/vite.config.ts:12`，`src/http/static.js:25-27`）；公开地址可以用 `public_base_url` 或可信代理的 `X-Forwarded-Prefix` 生成，但这只影响生成的链接，不改变路由匹配（`src/infra/public-url.js:79-89,111-167`）。
- 反向代理需要：HTTPS、放行 `/cc`/`/mcp`/公开订阅/`/i`/主机上报与下载、`client_max_body_size ≥34m`、SSE 关闭 buffering、`TRUST_PROXY`/`PROXY_SOCKET`/`PROXY_SECRET` 三选一（`docs/usage.md:978-1035`）。
- **判断：**如果 3.0 要作为开源项目面向更广用户，子路径/base path 与“非 Docker 裸机 + 反向代理”应至少文档化；如果要做多实例，必须单独立项，不能混在 Fastify 重写里。

## 6. 3.0 数据迁移决策清单（必须用户拍板）

> **先区分两件事：**“不做兼容层”指 3.0 代码不再读旧 schema/旧 API/旧路由，不搞双轨；**不等于**生产数据可以随意丢。用户已有的资源、聚合、AI 密钥、MCP 配置、主机/服务监控、公开链接与 `secret.key` 是外部资产，默认必须通过一次性、有备份、可回滚的迁移进入 3.0 库。

| # | 问题 | 默认建议 | 影响/需要用户确认 |
| --- | --- | --- | --- |
| D1 | 老数据是否必须平滑升级？ | **是**：2.10.2 库一次性迁移到 3.0 baseline；保留原 ID、创建/更新时间、slug、token 哈希与配置 | 否则生产公开链接/AI 客户端/MCP 客户端/采集器全部失效；用户需接受重新配置 |
| D2 | schema 能否重置？ | **不重置用户数据**；仅派生数据可在确认后清空：缓存、体检历史、`host_samples`、`service_heartbeats`、访问日志 | 重置 `resources/aggregates/ai_upstream_keys/settings/MCP/hosts/service_monitors` 等于丢业务；派生数据重置只丢历史趋势 |
| D3 | `secret.key` 与密文是否保留？ | **必须原样保留**；3.0 启动增加“有密文则 key 必须可解密”检查；如改加密格式，提供离线重加密工具+备份 | 丢 key 则 AI Key、通知、MCP、主机 token、监控目标、版本历史不可恢复；轮换需全量重加密与回滚方案 |
| D4 | 登录会话是否保留？ | **不保留**：内存会话升级后重新登录；如需“升级不掉线”，改用 DB/签名 cookie 会话（额外设计与安全评审） | 不保留无数据损失，仅一次重新登录；保留会增加会话存储与多实例复杂度 |
| D5 | 公开 slug/链接是否必须保持？ | **保持**：资源/聚合/MCP/状态页 slug 原样迁移；若统一命名空间，增加 alias/301 或明确接受 404 | 改 slug 会打断订阅、规则、TVBox、书源、AI 客户端、MCP 客户端与状态页；用户必须逐条更新 |
| D6 | 备份/回滚要求？ | **发布前冷备**：停容器复制 `data/`（含 `subdeck.db`、`secret.key`、`victoriametrics/`）与 `substore-data/`；迁移用 `VACUUM INTO`+manifest；回滚=整库恢复，不做代码降级 | 在线复制 WAL/VM 可能不一致；恢复会丢备份后的写入，需用户确认维护窗口 |
| D7 | 旧列/旧表是否删除？ | **先保留一版只读**：`resources.ai_key`/`access_token`、`aggregates.cached_content`、旧 `family_*`、旧 AI 列；确认 3.0 稳定且备份完整后再另立清理任务 | 立刻 DROP 会失去回滚读旧数据的能力；保留会增加 schema 噪音与迁移复杂度 |
| D8 | 日志/历史保留多少？ | 审计固定 365 天保留；访问日志按现有 7–365 天设置；体检/采样/缓存可清 | 清空审计/访问日志会丢合规与排障证据；清空体检/采样只丢历史趋势 |
| D9 | 开源构建/采集器签名怎么发？ | 二选一：只发布官方签名镜像；或提供“无采集器/测试签名”的开发构建，并明确自动升级不可用 | 当前 `Dockerfile:48-58` 强制私钥，外部用户无法自行构建；影响开源可用性 |
| D10 | 目标部署形态：单实例根路径，还是多实例/子路径？ | **3.0 保持单实例 + 域名根路径（管理端 `/deck`）**；多实例/子路径另立项目 | 多实例需外部 session/限流/SSE/SQLite 协调；子路径需改 Vite base、静态/API/公开路由与生成的链接 |

## 7. 建议的 3.0 落地顺序（判断）

1. 先写 3.0 baseline schema + `schema_migrations`，用 2.10.2 真实库副本做一次“迁移演练→`integrity_check`→关键表计数/slug 抽样比对”，再改业务路由。
2. 把 DB 初始化从 `src/db.js` 的 import 副作用改成 `buildApp()` 显式 `await initDb()`；所有迁移 fail-fast、每步事务/校验和、失败不写 marker。
3. 加启动期 `secret.key` 一致性检查；对密文列做“样例解密”自检；缺 key/不匹配直接拒绝启动并给出恢复指引。
4. Fastify 骨架先补四条横向能力：认证先于 body、访问日志/499/bytes、SSE/`reply.raw` 生命周期、MCP 流显式关闭；再按模块迁移。
5. 关闭流程改为 Fastify `app.close()` + 显式停全部后台任务 + 关闭 MCP 流 + 等待 server close（带超时）+ flush 访问日志/VM + 关库。
6. Dockerfile 加 `deps` 阶段 `npm ci --omit=dev`；决定 agent 签名策略；健康检查保留 `/health` 或 `/deck/api/auth/me` 的 readiness 语义。
7. 配置集中解析并补文档/`.env.example`；统一 `SUB_DECK_*` 前缀，明确 env 与 DB 优先级；`VM_*` 解析只保留一份。
8. 在 00-request 中明确 D1–D10 的答复；把“数据迁移”与“Fastify 重写”拆成两个可独立验收的阶段，迁移先于路由重写。

## 8. 五条结论

1. **没有真正的迁移框架**：41 张表靠 `CREATE TABLE IF NOT EXISTS` + 启动时 `ensureColumn`/settings marker 演进，失败可半完成；3.0 应先换迁移机制，而不是重写所有表。
2. **`secret.key` 缺失会被静默重建**：当前启动只校验“文件存在时长度是否为 32 字节”，不存在会生成新 key；生产密文会逐步不可解密。3.0 必须 fail-fast 并保留原 key。
3. **运行时是单实例设计**：SQLite 单连接、内存 session/限流/MCP SSE、进程内队列与定时器；多实例/子路径不能靠 Fastify 重写顺带解决。
4. **Fastify 的真正风险在生命周期钩子**：访问日志/499/socket 字节、认证先于 body、SSE hijack、proxy socket、MCP 流关闭与优雅退出，都需要逐项重写并用真实端口测试锁定。
5. **开源/部署前提未闭合**：当前运行镜像无 `node_modules`，构建强制 agent 私钥；3.0 必须补生产依赖安装，并决定官方签名镜像或开发构建，否则外部用户无法构建。
