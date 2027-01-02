---
status: current
owner: dev
updated: 2027-01-02
canonical_for: ["runtime-architecture"]
supersedes: []
---

# Subdeck 运行架构与共享事实

> 本文件是进程、端口、目录、数据流、仓库地图、常用命令与公开端点摘要的唯一来源。角色文档只写差异，不复制本文件。

## 1. 形态

Subdeck 是单实例自托管服务：一个 Node.js 进程提供管理 API、Vite 构建的静态前端、公开资源/聚合端点、内置 MCP 与 AI 聚合；SQLite 持久化，无外部数据库或消息队列；运行时依赖以 `package.json` 的 `dependencies` 为准，受依赖治理门禁约束（锁文件一致、运行时 import 仅可解析到已声明依赖或 `node:` 内置、许可证/通知/SBOM/`npm audit`/公开树与生产镜像检查；见 `docs/dependency-decisions.md`）。单 Docker 镜像、单容器，适合个人/小团队。

默认入口是 Fastify：源码 `server.ts` → `src/entry/fastify-entry.ts`（`initDb` → `buildApp` → listen → 后台任务）；4.18.0 起生产、Docker、开发与测试都运行 `tsc` 构建产物 `dist/`（源码结构不变；`npm run dev` 先构建再运行 `dist/server.js`，不保留源码直跑）；管理 API 为 `/api/v1`；旧 `/api` 与 4.0 的 `/deck/api/v1` 管理路径均 404（4.1 起 `/deck` 前缀整体移除，不做 301/308）。3.0 起旧 HTTP/旧装配/旧门面已删除，无回退开关；未迁移的 2.10.2 库由 `initDb` fail-fast（`DATABASE_NOT_EMPTY_UNMIGRATED`）。

### 1.1 3.0 横切与数据基线（3.0 基线）

- Fastify 入口已装配 3.0 横切：requestId（`x-request-id` 与 `error.requestId`）、统一错误体 `{error:{code,message,fieldErrors,requestId,details?}}`、认证/Cookie/登录限流、PAT Bearer 认证与路由级权限、CSRF Origin 校验、访问日志/499/hijack、安全头、404/405+`Allow`、body/query 语义与限流骨架。`server.ts` 默认加载该入口，不再经过旧 HTTP 层；迁移期骨架与测试已在 3.0 中替换。
- 3.0 数据入口是 `src/platform/db.ts` 的 `initDb()`：默认入口启动时显式调用并持有 `DATA_DIR/.subdeck.lock` 生命周期锁（关闭时释放；`db-restore.js` 含 `--recover-rollback` 与 `db-migrate.js apply` 以同一锁互斥，前者立即拒绝、后者按 busy_timeout 短暂等待后拒绝）；只在显式调用/CLI 时建库、校验 `secret.key` 并应用 baseline；`docs/schema-3.0.md` 是 3.0 schema 唯一契约；备份/恢复用 `dist/scripts/db-backup.js`/`dist/scripts/db-restore.js`（需先 `npm run build:backend`）。旧 HTTP/旧 DB 已删除，不再承担默认读写；2.10.2 及更早数据无升级路径，未迁移库由默认入口 fail-fast。
- requestId 在 `access_logs.request_id`/`audit_logs.request_id` 使用同名列；`auth_sessions` 保存会话 token 的 SHA-256，进程重启/升级后登录态仍有效。

## 2. 进程与端口

- 入口 `server.ts`：唯一入口 `src/entry/fastify-entry.ts`（`initDb` → `buildApp` → `listen` → `startFastifyServer`/`setupFastifyShutdown`）；无旧入口。生产以 `npm run build:backend` 产出 `dist/` 后运行 `node --no-warnings dist/server.js`；`dist/src/**` 与源码同构，`dist/package.json` 供版本读取，迁移 SQL 原字节复制。
- Docker 镜像的 PID 1 是监督脚本 `subdeck-vm-start`：默认启动内置 VictoriaMetrics（固定 `v1.158.0`，仅监听 `127.0.0.1:8428`，`-search.latencyOffset` 由 `VM_LATENCY_OFFSET` 控制，默认 `10s`、范围 1–300 秒、非法回退）与 `node --no-warnings dist/server.js` 两个子进程；TERM/INT 转发给两者，Node 退出后终止 VM 并透传退出码。`VM_ENABLED=0` 时在 mkdir/日志前直接 exec 原命令（PID 1 为 Node）。本地 `npm start` / `npm run dev` 不启动 VM；容器仍只 `EXPOSE 8787`，不新增公开端点。
- `HOST` 默认 `0.0.0.0`，`PORT` 默认 `8787`；`PROXY_SOCKET`（可选 Unix socket）仅供反向代理，TCP 端口仍用于直连与健康检查。
- 请求体上限：普通 `8 MiB`，AI `32 MiB`；ASR 累计读取上限 25 MiB、读取超时 60s。
- 后台任务：节假日调度、资源/订阅/书源/TVBox 体检、主机采样保留（`startHostRetention`，每小时清理、只保留最近 24 小时，并清理已用/过期超过 1 小时的一次性安装短链接）、主机离线/恢复与资源阈值告警（`startHostAlerts`，30 秒 tick，连续计时在进程内、冷却/去重状态持久化）、服务监控探测与心跳保留（`startMonitorScheduler` / `startMonitorRetention`，约 5 秒 tick，每 tick 独立推进、全局在途 ≤10，每项同一时刻最多 1 个周期，慢探测不阻塞其他监控，超限项按到期/最近检查顺序顺延；心跳保留 30 天）、服务证书到期提醒（`startCertNotices`，10 分钟 tick，只读探测已落库的证书到期时间）、聚合/MCP 聚合到期提醒与到期处理（`startAggregateExpirySweeper`，15 秒 tick，带 running 守卫；到期前提醒默认 7 天可配 1–60；非订阅聚合到期自动停用，订阅聚合保留启用并在公开链接返回到期占位订阅）、通知与 AI 用量计数、AI 请求采样保留清理（`startAiSamplingRetention`：启动即执行一次、之后每小时，只删 `ai_request_samples`，失败只 warn）、自动备份调度（`startBackupAuto`：60 秒 tick，按服务器本地时区每天最多一次，启动后清理本功能临时文件并把上次未完成运行标记为 interrupted；手动 3 次/10 分钟，运行中互斥）。3.0 默认入口的唯一注册点是 `src/modules/b6a/tasks.ts`：`BACKGROUND_TASK_NAMES` 固定 21 项（20 个 `start*` 调度 + `readHolidayRemoteConfig`），覆盖服务监控 HTTP/TCP/Ping 探测与状态变化通知、资源/订阅/书源/TVBox 体检、MCP 后台巡检（工具列表变化时向受影响端点广播 `notifications/tools/list_changed`）与 MCP 来源同步通知；入口创建任务集并在关闭时 `stopAll()`；任务注册唯一来源就是该文件。
- 启动/关闭由默认入口编排：启动 `initDb` → 内嵌 Sub-Store（可降级，得到 `substoreBaseUrl`）→ `buildApp({db,dataDir,keyPath,substoreBaseUrl,accessLogSink,b4ReportEnqueue,notificationDelivery,failWithoutDb:true})` → `ensureAdminPassword` → `TRUST_PROXY` 主机名解析（30s 刷新）→ `PROXY_SOCKET` → `listen` → 后台任务；关闭 `stopAll()` → `app.close()`（含 MCP SSE/services dispose）→ 停内嵌 Sub-Store → **await** 通知关闭（`notifier.close(min(500ms, 剩余预算))`：停止接收新派发 → 队列未开始任务写 `skipped`「服务关闭」→ 在途在预算内完成或中止并同步写 `skipped`，终态记录在关库前结算；仅旧注入无 `close` 时回退 `flush`）与 `flushVmMetrics`（各自在剩余预算内）→ 关代理 socket 并 unlink → 关库 → `exit(0)`，总预算 5 秒。启动失败（DB/装配/代理 socket/listen）与 5 秒兜底共用同一清理链：停任务/子进程（兜底 SIGKILL）、删 socket、关库；不留半启动进程。
- 健康检查 `GET /health` 返回 `{"status":"ok","version":"<package.json version>"}`；版本只在 `src/infra/config.ts` 从 `package.json` 读取。非 GET/HEAD（含 TRACE/PROPFIND 与非法 query/body）在 body/query 预检前统一 `405` + `Allow: GET, HEAD` + `no-store` + `text/plain`。

## 3. 目录与数据

| 路径 | 内容 |
| --- | --- |
| `DATA_DIR` | 运行数据根目录；未显式设置时默认入口（构建产物）算到仓库 `dist/data`（历史源码直跑为仓库 `data/`），两者都会被 3.0 `initDb` 拒绝；本地/容器运行必须显式指定仓库外目录，容器内标准路径为 `/data` |
| `DATA_DIR/subdeck.db` | 资源、聚合、版本历史、设置、体检、主机与服务监控、MCP、AI 用量、通知等 SQLite 数据（WAL + FULL，运行期同目录伴随 `-wal`/`-shm`，仅本地文件系统；3.0 baseline + 增量迁移 001–024 共 72 张表（含 `app_meta` / `auth_sessions`，4.6.0 新增 `aggregate_access_keys`，4.7.0 新增 `pat_tokens`，4.9.0 新增 `subscription_node_stats` / `subscription_node_stats_state`，4.10.0 新增 `monitor_maintenance_windows` / `monitor_maintenance_notify_state` / `status_page_events` / `status_page_event_updates` / `resource_change_notify_state`，4.11.0 新增 `ai_request_samples`，015 新增 `subscription_speedtest_results`（测速结果，只存节点显示名/协议/层级/延迟/成败/失败类别），016 新增 `ai_workbench_capabilities`（AI 工作台能力注册表，只存路由 AI 声明元数据，不存凭据/设置值），017 新增 `ai_workbench_agents` / `ai_workbench_conversations` / `ai_workbench_runs` / `ai_workbench_messages` / `ai_workbench_run_events`（AI 工作台运行时：角色、会话、运行、消息与已脱敏事件，不存凭据），018 新增 `ai_workbench_proposals` / `ai_workbench_knowledge_chunks`（提案与知识块：请求体/对比/快照列脱敏后存储、知识块随版本构建），019 新增 `ai_workbench_triggers`（触发器：定时/事件两类，`webhook_token` 恒空）并给 `ai_workbench_runs` 补 `trigger_id`/`trigger_type` 两列、能力表 `source` 扩为 route/tool，020 新增 `ai_trigger_delivery_records`（触发器通知投递记录，不含标题正文与提示词），021 给 `ai_workbench_triggers` 加可空列 `preset_key`（值班总结预设标记，部分唯一索引仲裁同周期唯一，无新表），022 新增 `ai_workbench_outputs`（AI 工作台产出：看板组件/报表订阅/事故复盘定义与生成物，只存定义、投递渠道编号与 `content`，不含凭据；启用后受总开关控制由执行引擎生成与投递），023 新增 `ai_workbench_external_mcp_grants`（外部 MCP 工具按角色授权：`agent_id` 级联、`server_id` 弱引用、`tool_name` 与双指纹，不存地址/header/凭据），D 批 3/3 迁移 009 新增 `mcp_aggregation_versions` 与 `aggregate_access_keys.budget_json`、`mcp_aggregations.revision`；迁移 010 的 L1 两表已由迁移 012 删除；迁移 011 新增 `host_plugins` / `host_plugin_versions` / `host_plugin_configs`；4.27.0 迁移 013 给 `host_plugins` 新增可空列 `display_name`（无新表）；迁移 014 把 AI 聚合 `config.targets` 无 `mapping` 的目标按模型行对外名展开（无表结构变更）；迁移 024 删除旧列（`aggregates.collection`/`access_token`/`access_keys_migrated`、`aggregate_access_keys.is_legacy`、`resources.ai_budget`/`ai_capabilities`）；`family_services` / `family_service_checks` 只在 2.10.2 备份中，迁移跳过）；监控表为 `hosts` / `host_samples` / `host_install_links` / `service_monitors` / `service_heartbeats`，状态页设置键为 `monitor_status_page_*`；服务监控还保存 `assertions_json`/`last_failure_reason` 追加列；维护窗口与状态页事件只存范围类型/监控 id/分组名，不存目标；`host_install_links` 只存短链接 id 的 SHA-256、token 哈希、基地址、TTL 与已用时间 |
| `DATA_DIR/secret.key` | 32 字节 AES-256-GCM 密钥，加密 AI 工作台/AI 模型上游 Key、通知渠道配置、资源版本 payload、聚合访问密钥、订阅访问令牌、MCP 配置、主机 token、服务监控目标/摘要、服务状态页 token、TOTP 密钥与自动备份 WebDAV 凭据，并用于恢复码/挑战/访问密钥摘要 HMAC 与视频签名密钥派生（完整清单见 `docs/schema-3.0.md` §9；普通聚合版本 `aggregate_versions.config_json` 与 MCP 版本 `mcp_aggregation_versions.config_json` 为脱敏明文（共享结构化递归脱敏 + 有限轮 percent-decode 的嵌套/编码 URL 与多行/截断/嵌套 JSON/JS 键值；对已检出的残余敏感形态失败关闭整段替换占位并告警（仅覆盖已知结构化形态）；DB 持久化内部占位 `⟦••••⟧`（非敏感值，展示/哈希映射 `••••`）；旧 profile 行不改写、读取/恢复时投影脱敏；单版本入库上限 1 MiB 超限只存 hash/字节数说明），不保存访问密钥/Token/预算/成员凭据）；空库不自动生成，已有密文缺 key/不匹配时 fail-fast；2.10.2 备份中的旧家庭服务 URL 不迁移到 3.0；必须与 DB 一起备份 |
| `DATA_DIR/substore/` | 内置订阅转换引擎数据；Compose 可额外映射到 `./substore-data` |
| `DATA_DIR/victoriametrics/` | 内置 VictoriaMetrics 数据（Docker 默认 `/data/victoriametrics`，跟随 `DATA_DIR`）；只在容器入口启动，`VM_ENABLED=0` 时不创建/不读写；2.10.0 起在 SQLite 成功后异步写入主机/服务长期指标；旧镜像忽略但保留，备份含该目录 |
| `DATA_DIR/mcp-work/`、`mcp-home/` | MCP stdio/上游进程的隔离工作目录 |
| `public/` | Vite 构建产物与静态资源，不手写页面 JS/CSS；`public/agent/<version>/` 为构建期生成的采集器产物（不提交 git；2.9.0 起为 4 个公开件 + 2 个 `.sig`），生产镜像只从构建阶段复制，不含 Go 工具链；可选 `HOST_AGENT_ASSET_DIR`（如 `/data/agent-assets`）提供旧版本 `<version>/` 产物，查找顺序先 `public/agent` 再该目录；每个版本按优先级选择首个包含四件完整公开文件的根，公开下载与自动升级同源（高优先根缺件整版本跳过、缺 `.sig`/清单不借用低根）；旧版本可只有 4 件（不参与自动升级） |
| `web/` | 前端源码；`web/src/styles/tokens.css` 是设计 token 唯一值源 |

测试必须 `fs.mkdtempSync()` 创建临时 `DATA_DIR`；不得使用仓库 `data/`。`secret.key` 丢失后，已保存的密钥/密文无法恢复。

备份边界：在线直接 `tar`/复制 `/data` 可能拿到不一致的 `victoriametrics/` 文件；最稳为停止容器后整体冷备份，清单必须包含 `victoriametrics/`、`subdeck.db` 与 `secret.key`。`8428` 只在容器 loopback，宿主机访问应失败。

## 4. 数据流

1. 管理端（React）通过 `/api/v1/*` 读写资源、聚合、设置、MCP、AI 管理接口；认证默认用 Cookie 会话，4.7.0 起脚本/CLI/CI 也可用 `Authorization: Bearer pat_...`（PAT：只读/读写两档、可吊销与过期、只存 SHA-256、明文只在创建时显示一次；受保护路由出现 Authorization 头即进入 PAT 通道，无效不回落 Cookie，PAT 请求不解析/创建/刷新会话；只读仅 GET/HEAD，所有 PAT 禁止访问备份导出、secrets reveal、token/访问密钥创建/轮换/删除、整包明文下载、含密钥的受保护链接、MCP 明文导出、订阅访问令牌写入、测试/体检出站接口、主机安装资产、改密与 2FA、令牌管理；PAT 跳过 CSRF token 但保留 Origin/Sec-Fetch-Site 校验，Cookie 的 CSRF 行为不变）；管理员可启用 TOTP 两步验证（密钥 AES-256-GCM 加密存 settings，恢复码用 secret.key 做 HMAC-SHA256，登录挑战 HMAC 签名 5 分钟、一次有效、失败 5 次作废；已启用但密钥不可解密时登录 503 fail closed）。
1.1 聚合版本历史（D 批 3/3）：7 类普通聚合统一 `/api/v1/aggregates/:id/versions*`（列表/详情/diff/恢复，旧 `/profile/versions*` 404），MCP 聚合使用 `/api/v1/mcp/aggregations/:id/versions*` 独立表与 revision CAS；快照按共享白名单脱敏（普通、MCP、旧 profile 行投影共用同一实现：结构化递归 + 有限轮编码解码的嵌套/编码 URL、多行/截断/嵌套键值；对已检出的残余敏感形态失败关闭整段置占位并告警（仅覆盖已知结构化形态）；DB 持久化内部占位 `⟦••••⟧`，展示/哈希映射 `••••`；字面 •••• 原样保留；单版本入库上限 1 MiB，超限只保留 hash/字节数与说明且不可恢复），恢复按稳定身份/同 host 回填当前凭据并保留当前非配置字段，保留清理覆盖两类版本表，无版本存量不补造历史；MCP 版本列表/详情/diff/恢复全部 Cookie-only。
2. 资源/聚合写入 SQLite；公开端点按 slug 读取并实时转换（规则、TVBox、书源、文件、订阅、整包、聚合内 provider、AI 聚合、MCP）。4.6.0 起可见聚合的公开鉴权读取 `aggregate_access_keys`：按固定凭据顺序匹配启用密钥，停用/删除/轮换下一次请求立即失效；命中密钥用于本次请求的 TVBox 子源/整包 rule-provider 派生链接与缓存签名，并写访问日志 `detail.access_key_id`/`access_key_name` 与密钥最后使用/请求数。隐藏订阅的默认密钥同样存放在 `aggregate_access_keys`（`is_default` 名称约定），不存在旧单 `access_token` 列。订阅聚合成功生成的内容另存 `subscription_content_cache` 快照：同一格式 30 秒内直接复用快照，超过后重新生成；上游失败且签名匹配时回退上次成功内容。4.9.0 起，真正调用引擎并成功生成新鲜内容后异步解析 mihomo `proxies` / sing-box `outbounds`，只把节点数、协议/地区计数、重复数、成员序列指纹与状态写入 `subscription_node_stats` / `subscription_node_stats_state`；失败只记固定类别，公开正文/头/缓存不变，不额外请求引擎。资源本身不再对外发布，公开链接只属于聚合。
2.2 插件宿主（L2）：`/api/v1/extensions/plugins*`（17 路径 / 20 操作）仅管理员 Cookie + CSRF（PAT 全 403），管理安装/预览/启停/配置/升级/回滚/卸载/日志/`ui-token`/显示名与检查更新；插件以独立 Node 子进程运行（`--permission` 仅读 runner/版本目录与读写自身 `plugins-data/<id>/`，最小四键环境，白名单 IPC），资源/超时/健康/崩溃隔离与关闭回收；`host.v1.*` 按 manifest 11 token 授权（config/storage.kv/http.request/subscriptions.read/subscriptions.write/subscriptions.content.write/aggregates/resources/notifications/log；`subscriptions.*` 操作真实 Sub-Store 代理订阅，字段级权限与字符串 revision CAS），受控出站复用统一 DNS 固定与逐跳校验；`/plugin-ui/<id>/*` 以专用 CSP sandbox + SAMEORIGIN 提供静态页，`/plugin-api/<id>/*` 仅接受 300 秒短期 Bearer token 并经 `handleApi` 转发；`permissions.publicHttp=true` 且运行中并导出 `handleHttp` 的插件另可经 `/plugin-http/<id>/*` 公共路由流式转发（无管理员 Cookie/CSRF/PAT、Cookie 剥离与 PAT 401、白名单头、路径/query 校验、限流/并发/字节/超时上限、CORS 无凭据、固定 404/503/错误体、`http-stream-*`/`outbound-stream-*` 有界信用流式 IPC，默认 60s 首包/120s idle/1800s 总时长/32 MiB 请求体/64 MiB 响应；插件 `host.http.stream` 复用以 `http.request` 策略层的流式出站，独立 120/分钟与并发 8/32、响应 ≤128 MiB；审计 `plugin_host.*` 共 20 个动作）；数据目录 `plugins/`、`plugins-data/`、`plugin-snapshots/`，备份在存在插件目录时追加 `plugins/` 与 `plugins-data/`（排除临时/日志/快照），旧 4 条目备份仍可恢复；4.26.0 起 L1 已移除，L2 为唯一插件系统。
3. 订阅聚合读取 `DATA_DIR/substore/` 的内置引擎；引擎未配置/不可达/超时/5xx 且无匹配快照返回 502 `Format Unavailable`，有匹配快照返回 stale 200；全部成员停用固定 503 `All Subscriptions Disabled`（优先于冷却/快照）。订阅引擎不可达时订阅启停/删除本地降级并标记待清理，编辑返回 503 不半写。
4. AI 聚合按目标（模型行 + 对外名，`resourceId + model + type + mapping` 四元组身份）的 priority/权重排序，叠加冷却、故障转移与 Key 轮换；4.6.0 起可对每枚密钥配置 RPM/TPM/并发（默认关闭），准入在读取 body 与触达上游前完成，超限 429 + `Retry-After`；D 批 3/3 起准入顺序为聚合预算 → 密钥级费用/用量限额（`aggregate_access_keys.budget_json`，日/月 Token/费用、软阈值、reject/warn，复用 `ai_budget_alert` 与 `ai_usage_counters(scope_type='key')`）→ 密钥 RPM/TPM/并发配额（模型预算只保存/回读/版本、不执行），密钥预算启用后从后续请求累计、不回算启用前同周期用量（停用/清空/重新启用与删除在管理端更新路径维护标记与当前周期计数）；配额状态只在进程内、重启清零，密钥限额配置与计数持久化；访问日志与归因记录访问密钥 id/名称/掩码（不含明文；归因上游密钥仅末 4 位掩码 `****末4`），AI 业务请求无论采样开关都在 `detail.attribution` 记录有界候选/尝试/最终轨迹（候选 ≤50、尝试 ≤20、预裁剪至 8000 字符内，随日志保留期清理），查询接口为 `GET /api/v1/logs/access/:id/attribution` 与访问日志 `retried/failover/errorCategory` 筛选；按密钥维度报表/导出见 `GET /api/v1/ai/usage/keys` 与 `section=keys`；一个 `/ai/<slug>` 可混合 chat/embedding/rerank/tts/asr/image/video/moderation，入站路径决定类型，客户端 `model` 选对外名；出站可到 Anthropic 或 OpenAI 兼容上游。
5. MCP 端点 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` 使用端点绑定的 Bearer Token 与工具白名单，独立于管理 API；GET SSE 并发流上限每 Token 5 / 每端点 50 / 每实例 200、连接限流每 IP 60/分钟 与每 Token 30/分钟，心跳复核持久化 Token/端点状态并关流；后台巡检在工具实际增删后广播 `notifications/tools/list_changed`。MCP 聚合到期扫描按端点关流，不关闭其他流。MCP `ws`/`wss` 上游连接固定已校验 IP（保留原域名 SNI/Host 与证书校验）。
5.1 外部 MCP 工具（Phase 4 批 7）：设置「AI 工作台 → 外部 MCP 工具」按角色授权工作台代调用的外部 MCP 只读工具（上限 100/角色）；运行时使用独立的外部解析器与分发器（不扩展内置能力注册表、触发器隔离、`propose_plan` 拒绝 `ext_*`），经 `src/modules/b5b/mcp/external-port.ts` 窄端口读取服务器/缓存投影与调用工具：工作台域零直读 MCP 表、零解密，端口内部解密后剥离配置字面量复检，`allowPrivate=false` 副本出站，stdio 零 spawn；授权与工具/服务器指纹不匹配时同次删行。每工具每分钟 20 次、每角色每分钟 60 次原子限流；外部结果按 20,000 字符预截断并包入统一不可信信封（`source=external-mcp`、`trust=untrusted`），敏感复扫拦截失败关闭为 `closed`。
6. 主机采集器默认按 60 秒周期向 `POST /api/v1/host/report` 上报（Bearer `hk_` token，请求体 ≤32 KiB，同 token 15 秒内只接受一次）；服务端写 `host_samples` 并更新 `hosts.last_sample_json`。2.9.0 起每主机可开启自动升级：仅当 `hosts.auto_update=1`、上报 `agent_version` 严格低于当前发布版本、`arch` 映射到 `linux-amd64/linux-arm64`、同版本二进制与 `.sig`/`SHA256SUMS` 齐全一致且公开地址为 HTTPS 时，200 响应追加 `upgrade{version,url,sha256,arch,signature}`；URL 只由服务端官方产物路径构造（站点根 + `/api/v1/host/agent`；`public_base_url` 含非根前缀时 fail closed），其余情况省略该键，状态码/鉴权/限流/`no-store` 不变。采集器校验 HTTPS 同源、严格递增、SHA-256、Ed25519 与 `--version` 后原子替换自身并保留 `.prev`，结果在下一次上报以 `upgrade_result` 回报（只存枚举/版本/服务端时间）。服务监控调度按间隔探测 HTTP/TCP/Ping，写 `service_heartbeats` 并按状态变化派发通知。2.10.0 起，主机上报在 SQLite 事务提交后、服务探测在 `applyProbeResult` 返回 `applied:true` 后，把固定指标异步放入有界队列（默认 2000 行、单飞 flush、2 秒写超时、失败退避 5 秒）POST 到 `VM_URL/api/v1/import/prometheus`；VM 未启用/不可达/队列满只记计数与类别，不影响上报、心跳与通知。`VM_URL` 只接受 `http` + loopback 主机（`127.0.0.1`/`localhost`/`[::1]`），非 loopback 与空值都按禁用处理（只记类别日志），不支持远程 VM。管理端 `GET /api/v1/hosts/<id>/metrics`、`GET /api/v1/monitors/<id>/metrics` 以 `range=1h|24h|7d|30d` 查询固定 PromQL，每条序列 ≤1001 点、10 秒缓存、3 秒超时，响应带 `latencyOffsetSeconds`（`VM_LATENCY_OFFSET` 生效整数秒，默认 10）；未启用 200 `enabled:false`，不可达 503 `vm_unavailable`。2.10.1 决定不注册 AI/MCP 指标查询工具（豁免理由/影响/替代见 `docs/usage.md`「长期指标」）。管理端可生成 30 分钟有效、一次性兑换的安装短链接 `GET /install/<id>`（首次 GET 原子消耗，二次/过期/轮换/删除统一 404），也可下载含 token 的 `.sh` 安装脚本与双架构离线 `tar.gz`；三者均需管理员会话或短链接凭据，响应 `no-store`，失败/超限不返回脚本或文件。4.1 起应用只挂根路径；旧 `/deck`、`/cc`、`/i`、`/status-page`、`/api/host/*` 与公开订阅旧后缀统一 404。子路径反向代理需在构建前端时设置 `VITE_BASE_PATH`（如 `/subdeck/`），反向代理剥离前缀并传 `X-Forwarded-Prefix`；应用本身仍只识别根路径。
7. 审计、访问、通知、体检记录写 SQLite；日志只写非敏感字段。通知派发读取启用且类型为 `webhook`/`email` 的渠道（旧下线类型在 SQL 层过滤，不解密配置、不投递、不写记录）；通用事件运行时读取 `notification_dedupe_minutes`（1–60 整数，缺失/非法回退 10）按 `ch<渠道 id>|<encodeURIComponent(事件键)>` 原子占位去重（仅成功送达保留，失败/跳过释放；恢复清理按事件类型+基础键清除全部渠道）；专用事件保留 24h/30min/冷却/状态机口径。投递使用固定并发 4、等待队列 100 的有界队列，可重试错误最多 3 次总尝试（默认间隔 1s/4s，每次重试重算时间戳与 HMAC 签名），测试通知单次尝试；结果记录统一 `sent`/`failed`/`skipped`（旧 `success` 兼容读取）并记录真实 attempts/duration；渠道测试由管理服务单层写 1 条 `test` 记录。维护结束补发按 pending 成功送达清除、失败/无渠道保留并按 ≥60s 冷却重试，部分成功仅补发失败渠道（`skipChannelIds`），进程内 in-flight 锁防并发重复；探测失败保留证书到期时间，仅确认的目标/类型变更清空证书时间并清理 `service_cert_notice_state`；维护窗/状态事件编辑剔除已删除关联监控 ID，全部删除时保留不可用范围不扩大。

## 5. 仓库地图

```text
server.ts                 进程入口（只动态加载 src/entry/fastify-entry.ts）
src/entry/                Fastify 入口编排：initDb/buildApp/TRUST_PROXY/内嵌引擎/PROXY_SOCKET/listen/关闭
src/composition/         fastify-app.ts 装配根 + runtime-services + b3a/b3b/b3c/b4/b5a/b5b services
src/http/fastify/        Fastify 横切与路由：auth/csrf/request-guards/rate-limit/errors/static/health
  contracts/             /api/v1 路由契约模块（286 操作；API_ROUTES/API_SCHEMAS 是契约单一事实来源）
  routes/                按领域拆分的路由注册函数（b3c/b4/b5a/b5b/资源/聚合/订阅/通知/日志/设置）
contracts/openapi.json   生成的 OpenAPI 契约（229 路径 / 286 操作）
src/platform/            3.0 数据基线：db.ts(initDb)、data-dir-lock、migrations、backup/restore、crypto
src/infra/               配置、客户端 IP/TRUST_PROXY、日志、代理 socket、内嵌 Sub-Store、banners、
                         统一出站传输 outbound-http.ts（undici + 已校验地址固定连接，4.12.0）
src/modules/             领域模块
  b3b/ b3c/ b4/ b5a/ b5b/ b6a/  3.0 业务域（资源/聚合/订阅/设置/日志/体检/监控/AI/MCP/公开订阅）
  auth/ audit-detail/ backup/ holidays/ legado/ logs/ notifications/ profile/ proxy/ rule-formats/
  settings/ tvbox/       基础与支撑域（slug 在 src/shared/slug.ts）
  ai-gateway/ ai-tools/ ai-workbench/  AI 核心（网关 + 工具注册表 + 工作台运行时）
  （MCP 核心在 b5b/mcp：上游传输/内置协议；Token 存储归 b5b）
  monitor-hosts/ monitor-services/ vm-metrics/  监控宿主/服务探测与 VictoriaMetrics
  plugin-host/           插件宿主（L2）：manifest/归档/Git 来源/npm ci/受控出站/子进程监督/宿主 API/页面 token/升级回滚/日志/备份辅助
src/shared/               跨模块共享纯函数（net-guard/redirect-headers 等）
src/types/                共享类型层骨架（db/ai；只含类型，批次 0 起）
web/src/                  React 19 + Vite + TypeScript + Tailwind v4
  app/ pages/ components/ lib/ hooks/ styles/
test/                     node:test 后端测试（文件数由脚本发现）
web/src/**/*.test.*       Vitest/RTL 前端测试
e2e/                      Playwright（真实 Chromium、临时 DATA_DIR）
scripts/                  构建/门禁/格式/文档/迁移/契约脚本
docs/                     长期文档；索引 docs/README.md；历史 docs/archive/
DESIGN.md                 视觉契约（值以 web/src/styles/tokens.css 为准）
```

## 6. 常用命令

```bash
npm ci
npm run dev                 # 后端，长驻
npm run dev:web             # 前端 Vite，长驻
npm run typecheck:test      # 测试类型检查（tsconfig.test.json；批次 8a–8i 起 test/** 全部 .ts：当前 633 个（575 用例 + 54 helpers + 4 fixtures，数量以结构基线为准），test/** 的 .js/.mjs 为 0；批次 10j 起 allowJs:false，批次 10k 起 strict 家族继承 tsconfig.base（单一事实来源），strict 错误 3,264 → 0）
npm run typecheck:scripts   # scripts/tools 类型检查（tsconfig.scripts.json；批次 9a/9c 起收范围，批次 10i 起 allowJs:false、10k 起 strict 家族继承 tsconfig.base：scripts/** 74 个 .ts（根 37 + lib 34 + contract 3）+ tools/** 47 个 .ts = program 121，strict 错误 283 → 0，tools 无 .mjs）
npm test                    # 后端 node:test：先 build:backend，再用 dist loader 跑 dist（需先 build:web；发现 .test.js + .test.ts）
npm run test:web            # 前端 Vitest
npm run e2e                 # Playwright
npm run lint                # 变更文件 ESLint
npm run format:check        # 格式检查
npm run typecheck           # 前端 TypeScript
npm run build:web           # 类型检查 + Vite build（产物 public/）
npm run build:backend       # tsc -> dist（生产启动入口；失败先清理旧 dist）
npm run build:agent         # 采集器：固定 Go 1.25.5、CGO_ENABLED=0，产物 public/agent/<version>/（4 公开件 + 2 个 .sig，需仓库外 600 Ed25519 签名 key）
npm run gate:dev            # diff/lint/format/contract/typecheck:backend/typecheck:test/typecheck:scripts/build/size/docs（含禁新增业务 JS；14 步）
npm run gate:test           # gate:dev + 后端/前端/e2e
npm run docs:check          # 文档治理校验
```

本地隔离实例（dist）：`npm run build:web && npm run build:backend`，然后 `DATA_DIR=$(mktemp -d) PORT=8788 node --no-warnings dist/server.js`，`curl -fsS http://127.0.0.1:8788/health`；开发用 `npm run dev`（先构建 backend，再运行 dist）。

## 7. 角色边界

| 角色 | 负责 | 不负责 |
| --- | --- | --- |
| 产品 | 需求、范围、验收标准、优先级 | 技术实现、部署 |
| UI | 界面结构、交互、响应式、视觉契约 | 业务代码、部署 |
| 研发 | 实现、自测、改动摘要 | 生产发布、改共享配置 |
| 测试 | 独立验证、复现步骤、部署结论 | 改业务代码、部署 |
| 部署 | 构建、发布、备份、回滚、冒烟 | 需求决策、改业务代码 |
| 助理 | 澄清、调度、门禁、汇报 | 代替专业角色交付 |

生产主机、目录、镜像、备份与回滚只写在内部部署手册（不随公开仓库发布），本文件不复制。`CHANGELOG.md` 与 `docs/usage.md` 示例中的历史域名/IP 仅为历史记录或示例，不代表当前生产入口。

## 8. 公开端点摘要

仅已发布且启用的**聚合**可访问；**资源不直接发布**，资源级旧路径（`/rules/...`、`/tvbox/<resource-slug>.json`、`/booksource/...`、`/opml/<resource-slug>.xml`、`/raw/<resource-slug>.txt`）统一 404，不回落、不重定向、不返回 ETag。访问密钥通过 `?token=`、`X-Access-Token`（AI 网关另接受 `x-api-key`/`Bearer`）校验；4.6.0 起每个可见聚合可签发最多 20 枚密钥，普通聚合只取第一个非空凭据、AI 保持既有凭据顺序，停用/删除/轮换即时生效；全部停用不等于匿名（普通 404、AI 401），迁移后零密钥的普通聚合匿名、AI/整包 404。监控公开面（主机上报、采集器产物、服务状态页）不属于聚合，使用独立的 `hk_` token 或状态页 token。下表的管理接口（主机编辑、长期指标查询）统一走 `/api/v1`，旧 `/api` 管理路径与 4.0 的 `/deck/api/v1` 均 404；仅主机上报、采集器产物、一次性短链、状态页与公开聚合保留各自外部路径。

| 路径形态 | 内容 |
| --- | --- |
| `/rules/proxy/<aggregate-slug>`、`.sing-box.json`、`.adguard.txt`、`.qx.txt` | 代理规则聚合（无后缀 `.list`；三个格式端点保留后缀；classical 简写行输出前规范化） |
| `/rules/replacerule/<aggregate-slug>`、`/rules/tocrule/<aggregate-slug>` | Legado 净化/目录规则聚合 |
| `/tvbox/<aggregate-slug>`（`?format=single`） | TVBox 多仓/单仓索引 |
| `/tvbox/<aggregate-slug>/source/<key>.json` | TVBox 聚合内单配置子源（聚合自身 token，仅限已声明成员） |
| `/booksource/<aggregate-slug>` | Legado 书源数组 |
| `/sub/<slug>`、`/sub/<slug>?target=<格式>`、`/sub/<slug>?full=1&target=<client>` | 订阅聚合（Sub-Store 透传；无 target 默认 mihomo；`full=1` 合并六客户端完整配置模板） |
| `/profile/<slug>` | 整包 mihomo/Nikki 配置（强制密钥） |
| `/profile/<slug>/rule/<key>` | 整包规则 provider（profile 自身 token，仅限配置内规则源） |
| `/opml/<file-slug>`、`/raw/<file-slug>` | 文件聚合（OPML / raw；`file-` 前缀 slug） |
| `/status/<slug>` | 服务监控只读状态页（默认关闭；可选 token；只显示名称/分组/状态/可用率/心跳/最近检查） |
| `GET/POST /api/v1/settings/access-tokens`、`DELETE /api/v1/settings/access-tokens/<id>`、`POST /api/v1/settings/access-tokens/<id>/actions/purge` | 管理 API 访问令牌（4.7.0）：列表固定 `pat_****`；创建 201 的 `token` 是明文唯一出现位置；吊销 204 幂等、未知 404；purge 物理删除仅已吊销行（有效/过期 409、未知 404），写 `pat.purge` 审计；统一 `no-store`；四个操作仅管理员 Cookie 会话可用（PAT 访问 403 并写 `pat.write_denied`）。受保护 `/api/v1` 出现 `Authorization: Bearer pat_...` 时进入 PAT 通道：无效/过期/吊销/格式错统一 401、不回落 Cookie、不建会话；只读仅 GET/HEAD；所有 PAT 禁止备份导出、secrets reveal、token/访问密钥创建轮换删除、整包明文下载、含密钥的受保护链接、MCP 明文导出、订阅访问令牌写入、测试/体检出站接口、MCP 服务器/聚合配置写入与 tools 刷新、主机安装资产、改密与 2FA、令牌管理 |
| `POST /api/v1/host/report` | 主机采集器上报（Bearer `hk_` token，请求体 ≤32 KiB；可选 `upgrade_result` 结果字段；仅 200 成功路径可按每主机开关追加可选 `upgrade{version,url,sha256,arch,signature}`，无指令时不出现该键） |
| `PUT /api/v1/hosts/<id>` | 主机编辑（名称/分组/到期/标签/`autoUpdate` 布尔；开关实际变化单独写 `host.auto_update` 审计，detail 仅 `{enabled}`）；旧 `/api/hosts/<id>` 返回 404 |
| `GET /api/v1/hosts/<id>/metrics`、`GET /api/v1/monitors/<id>/metrics` | 管理员会话的长期指标查询（2.10.0）；只接受 `range=1h|24h|7d|30d` 与 `step=30..86400`，不接受任意 PromQL；返回 `{enabled,range,step,latencyOffsetSeconds,series}`，未启用 200 `enabled:false`、不可达 503 `vm_unavailable`，`no-store`；`VM_URL` 仅 loopback，非 loopback 直接禁用 |
| `GET /install/<id>` | 一次性主机安装短链接兑换：30 分钟有效、首次 GET 即消耗、原子一次性；返回内嵌 token/基地址/版本/探测目标的引导脚本（`text/x-shellscript`、`no-store`、不重定向）；HEAD/其他方法 405 不消耗，失败/过期/未知统一 404；每 IP 30 次/分钟；每次可匹配到链接行的合法 GET 写 `host.install_link.redeem` 审计（仅 result/可选 host_id/server time，不含链接 id/token/IP/UA；not_found 不写） |
| `GET/HEAD /api/v1/host/agent/<version>/{install.sh,SHA256SUMS,linux-amd64,linux-arm64}` | 采集器安装脚本、SHA-256 清单与二进制（公开；版本化路径不可变；流式发送；先查镜像 `public/agent/<version>`，再回退 `HOST_AGENT_ASSET_DIR/<version>` 提供旧版本；静态 `/agent/**` 不再公开；`<arch>.sig` 只由服务端内部读取，不进入公开路由/离线包/清单） |
| `/ai/<slug>`、`/ai/<slug>/v1/messages`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`、`/v1/models`、`/v1/messages/count_tokens`、`/ai/<slug>/api/hello` | AI 聚合（Anthropic/OpenAI 协议）；`/ai/<slug>/api/hello` 只用于连接预热探测，不带凭据的 HEAD / GET 回 200 |
| `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` | MCP 端点（独立 Bearer Token、端点绑定、限流） |
| `/plugin-ui/<id>/*`、`/plugin-api/<id>/*` | L2 插件页面静态资源（CSP sandbox、SAMEORIGIN）与插件运行 API（短期插件 Bearer token、CORS 无凭据、不落管理员会话） |
| `/plugin-http/<id>/*` | L2 插件公共流式 HTTP 路由（需 `permissions.publicHttp` + 启用 + 运行中 + `handleHttp`；无管理员认证/Cookie/PAT 隔离；CORS 无凭据；固定 404/503；限流/超时/大小/审计 20 动作） |
| `/api/v1/extensions/plugins*` | L2 插件管理 API（仅管理员 Cookie + CSRF；PAT 全 403；no-store；限流 10/30/60 档） |

公开聚合端点支持 ETag/304、CORS 与 `Last-Modified`（按类型）；派生链接（TVBox 子源、整包 rule-provider）与内容缓存按本次命中密钥隔离；AI 密钥配额超限返回 429 `ai_rpm_exceeded`/`ai_tpm_exceeded`/`ai_concurrency_exceeded` 并带窗口剩余秒数的 `Retry-After`；停用/不存在/token 错误统一 404 `Cache-Control: no-store`。聚合有效期到期后：订阅聚合（`/sub/<slug>`）不自动停用，访问密钥校验通过后返回 200 的占位订阅（按 `target` 格式只含一个名为「当前订阅已到期停止」的占位节点，`X-SubDeck-Mode: expired`、`X-SubDeck-Expired: 1`，不调用订阅引擎、不读写内容快照）；其他普通聚合全部公开入口返回 404 `no-store`（旧 ETag 条件请求也 404），MCP 聚合 `/mcp/g/<slug>` 返回 403 `endpoint_disabled`；手动停用仍统一 404。请求时判定，不依赖缓存或后台任务。4.1 起公开聚合只保留无后缀路径：`/sub/<slug>`、`/profile/<slug>`、`/profile/<slug>/rule/<key>`、`/rules/proxy/<slug>`、`/rules/replacerule/<slug>`、`/rules/tocrule/<slug>`、`/tvbox/<slug>`、`/booksource/<slug>`、`/opml/<slug>`、`/raw/<slug>`；旧后缀（`.yaml`/`.json`/`.xml`/`.txt`/`.list`）统一 404，格式端点 `/rules/proxy/<slug>.sing-box.json`、`.adguard.txt` 与 `/tvbox/<slug>/source/<key>.json` 保留。2.7.0 起 `/sub/<slug>` 成功响应带 `X-SubDeck-Cache: fresh|stale`：同一格式的成功快照在 30 秒内直接复用、不触达订阅引擎，超过 30 秒后重新生成；快照回退时返回 `stale` 并另带 `X-SubDeck-Cache-Age`（整数秒）；错误响应不带缓存头。公开错误语义：全部成员停用 503 纯文本 `All Subscriptions Disabled`；引擎未配置/不可达/连接失败/5xx/超时且无快照 502 纯文本 `Format Unavailable`；有匹配快照仍 stale 200/304/HEAD（不读快照的全停用除外）。`/sub/<slug>?full=1&target=<client>`（`mihomo`/`loon`/`surge`/`singbox`/`shadowrocket`/`quantumultx`，别名 clash/meta/clashmeta、qx；无 target 默认 mihomo）输出合并后的完整配置：成功响应带 `X-SubDeck-Mode: full-config`、`X-SubDeck-Format: <client>`、`X-SubDeck-Full: 1`、`X-SubDeck-Cache: fresh|stale`（stale 另带 `X-SubDeck-Cache-Age`）与按客户端 Content-Type；未配置该客户端 404 `Full Config Not Configured`（不回退纯节点），模板获取/解析/合并/引擎失败（无匹配快照）502 `Full Config Unavailable`，不支持 target 400 `Unsupported Full Config Target`，全停用 503、无成员 502 `Format Unavailable` 与到期占位沿用纯节点优先级；缓存使用 `subscription_content_cache` 的 `full:<client>` 行（与纯节点隔离），签名含模板 URL 与内容哈希，模板获取失败不返回 stale；模板源 `/raw/<slug>` 内部解析（按 raw 访问密钥校验 `?token=`），外部 http(s) 经统一安全出站（逐跳校验/≤3 跳/≤10 秒/≤1 MiB/拒绝 HTML）；日志/审计/版本快照不记录模板 URL、token 或正文；`full` 未精确等于 `1` 时纯节点路径逐字节不变。公开聚合 slug 创建后固定，普通资源/通用聚合 PUT 修改 slug 返回 422；显式例外为 MCP 服务/聚合/成员修改（二次确认 + `slugChanged` 审计）与状态页重置地址，均使旧地址/工具前缀立即失效。AI 聚合不缓存，响应带 `request-id`；TVBox/规则/书源/文件聚合带 `X-SubDeck-*` 元数据头；provider 子路径的 key 不透明，只按生成方聚合的配置映射。AI 工作台前缀能力声明例外 23 条（知识检索 + 7 条取证 / 诊断只读路由 + 3 条配置时光机只读路由 + 5 条虚拟客户端模拟只读路由 + 3 条混沌自检只读路由 + 3 条预算管家只读路由 + 1 条通知渠道清单只读路由，逐条精确三元组、GET + read；另新增计划视图与整体确认 2 条 Cookie-only 路由及通知渠道清单 1 条只读路由；Phase 4 批 7 新增外部 MCP 授权列表与全量替换 2 条 Cookie-only 管理路由（`GET /external-tools`、`PUT /external-tools/grants`，`config.ai:false`），总数 229 路径 / 286 操作）；主机上报、采集器产物、安装短链与状态页只提供根路径；状态页关闭/停用/slug 不存在/token 错误统一 404 `no-store`，带固定 CSP、`no-referrer` 与 `noindex`；授权通过的页面在服务端缓存渲染结果 30 秒（客户端仍 `no-store`）。旧家庭服务功能已下线，历史数据保留但不展示。不要把真实生产域名或 slug 写入文档、截图或日志。
