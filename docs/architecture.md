---
status: current
owner: dev
updated: 2026-12-05
canonical_for: ["runtime-architecture"]
supersedes: []
---

# Subdeck 运行架构与共享事实

> 本文件是进程、端口、目录、数据流、仓库地图、常用命令与公开端点摘要的唯一来源。角色文档只写差异，不复制本文件。

## 1. 形态

Subdeck 是单实例自托管服务：一个 Node.js 进程提供管理 API、Vite 构建的静态前端、公开资源/聚合端点、内置 MCP 与 AI 聚合；SQLite 持久化，无外部数据库或消息队列；运行时依赖白名单 `fastify` + `@fastify/cookie`（3.0-B0 起）。单 Docker 镜像、单容器，适合个人/小团队。

3.0-B6a 起默认入口是 Fastify：`server.js` → `src/entry/fastify-entry.js`（`initDb` → `buildApp` → listen → 后台任务）；管理 API 为 `/api/v1` 与 `/deck/api/v1`，旧 `/api` 管理路径 404。旧 HTTP（`src/composition/app.js` → `src/http/server.js`）只在 `SUB_DECK_LEGACY_HTTP=1` 时动态加载，且遇 3.0 库 fail-fast；B7 删除。

### 1.1 3.0 横切与数据基线（B1/B2；B6a 起接入默认入口）

- Fastify 入口已装配 B1 横切：requestId（`x-request-id` 与 `error.requestId`）、统一错误体 `{error:{code,message,fieldErrors,requestId,details?}}`、认证/Cookie/登录限流、CSRF Origin 校验、访问日志/499/hijack、安全头、404/405+`Allow`、body/query 语义与限流骨架。B6a 起 `server.js` 默认加载该入口，不再经过旧 HTTP 层；此前 B1/B2 的骨架与测试状态到此结束。
- 3.0 数据入口是 `src/platform/db.js` 的 `initDb()`：默认入口启动时显式调用；只在显式调用/CLI 时建库、校验 `secret.key` 并应用 baseline；`docs/schema-3.0.md` 是 3.0 schema 唯一契约；2.10.2→3.0 用 `scripts/migrate-2.10.2-to-3.0.mjs`，备份/恢复用 `scripts/db-backup.mjs`/`scripts/db-restore.mjs`。旧 HTTP/旧 DB 不再承担默认读写；旧入口仅配合 2.10.2 数据回退，B7 删除。
- B1 的 requestId 与 B2 `access_logs.request_id`/`audit_logs.request_id` 同名；`auth_sessions` 为预留空表，B6a 起默认入口仍用进程内会话，从旧入口切换后需重新登录。

## 2. 进程与端口

- 入口 `server.js`：默认 `src/entry/fastify-entry.js`（`initDb` → `buildApp` → `listen` → `startFastifyServer`/`setupFastifyShutdown`）；旧入口 `src/entry/legacy-entry.js` 仅 `SUB_DECK_LEGACY_HTTP=1`。
- Docker 镜像的 PID 1 是监督脚本 `subdeck-vm-start`：默认启动内置 VictoriaMetrics（固定 `v1.157.0`，仅监听 `127.0.0.1:8428`，`-search.latencyOffset` 由 `VM_LATENCY_OFFSET` 控制，默认 `10s`、范围 1–300 秒、非法回退）与 `node --no-warnings server.js` 两个子进程；TERM/INT 转发给两者，Node 退出后终止 VM 并透传退出码。`VM_ENABLED=0` 时在 mkdir/日志前直接 exec 原命令（PID 1 为 Node）。本地 `npm start` / `npm run dev` 不启动 VM；容器仍只 `EXPOSE 8787`，不新增公开端点。
- `HOST` 默认 `0.0.0.0`，`PORT` 默认 `8787`；`PROXY_SOCKET`（可选 Unix socket）仅供反向代理，TCP 端口仍用于直连与健康检查。
- 请求体上限：普通 `8 MiB`，AI `32 MiB`；ASR 上传读取超时 60s。
- 后台任务：节假日调度、资源/订阅/书源/TVBox 体检、主机采样保留（`startHostRetention`，每小时清理、只保留最近 24 小时，并清理已用/过期超过 1 小时的一次性安装短链接）、服务监控探测与心跳保留（`startMonitorScheduler` / `startMonitorRetention`，约 5 秒 tick，全局在途 ≤10，每项同一时刻最多 1 个周期；心跳保留 30 天）、通知与 AI 用量计数。3.0 默认入口的唯一注册点是 `src/modules/b6a/tasks.js`：`BACKGROUND_TASK_NAMES` 固定 14 项（13 个 `start*` 调度 + `readHolidayRemoteConfig`），覆盖服务监控 HTTP/TCP/Ping 探测与状态变化通知、B3c 体检、B5b MCP 与来源同步通知；入口创建任务集并在关闭时 `stopAll()`。`src/infra/background-tasks.js` 只属旧入口，B7 删除。
- 启动/关闭由 B6a 入口编排：启动 `initDb` → 内嵌 Sub-Store（可降级，得到 `substoreBaseUrl`）→ `buildApp({db,dataDir,keyPath,substoreBaseUrl,accessLogSink,b4ReportEnqueue,notificationDelivery,failWithoutDb:true})` → `ensureAdminPassword` → `PROXY_SOCKET` → `listen` → 后台任务；关闭 `stopAll()` → `app.close()`（含 MCP SSE/services dispose）→ 停内嵌 Sub-Store → 通知/访问日志 flush 与 `flushVmMetrics` → 关代理 socket 并清理文件 → 关库 → `exit(0)`，5 秒兜底。任一步失败必须早于监听且不留半启动进程；VM 收尾最多尝试一次，不延长 5 秒关闭窗口。
- 健康检查 `GET /health` 返回 `{"status":"ok","version":"<package.json version>"}`；版本只在 `src/infra/config.js` 从 `package.json` 读取。

## 3. 目录与数据

| 路径 | 内容 |
| --- | --- |
| `DATA_DIR` | 运行数据根目录；进程默认解析为仓库 `data/`，但 3.0 `initDb` 拒绝仓库 `data/`，本地运行必须显式指定仓库外目录；容器内标准路径为 `/data` |
| `DATA_DIR/subdeck.db` | 资源、聚合、版本历史、设置、体检、主机与服务监控、MCP、AI 用量、通知等 SQLite 数据；3.0 baseline 共 41 张表（含 `app_meta` / `auth_sessions`；`family_services` / `family_service_checks` 只在 2.10.2 备份中，迁移跳过）；监控表为 `hosts` / `host_samples` / `host_install_links` / `service_monitors` / `service_heartbeats`，状态页设置键为 `monitor_status_page_*`；`host_install_links` 只存短链接 id 的 SHA-256、token 哈希、基地址、TTL 与已用时间 |
| `DATA_DIR/secret.key` | AES-256-GCM 密钥，解密 AI Key、通知配置、MCP 配置、主机 token、服务监控目标、服务状态页 token 等；2.10.2 备份中的旧家庭服务 URL 不迁移到 3.0；必须与 DB 一起备份 |
| `DATA_DIR/substore/` | 内置订阅转换引擎数据；Compose 可额外映射到 `./substore-data` |
| `DATA_DIR/victoriametrics/` | 内置 VictoriaMetrics 数据（Docker 默认 `/data/victoriametrics`，跟随 `DATA_DIR`）；只在容器入口启动，`VM_ENABLED=0` 时不创建/不读写；2.10.0 起在 SQLite 成功后异步写入主机/服务长期指标；旧镜像忽略但保留，备份含该目录 |
| `DATA_DIR/mcp-work/`、`mcp-home/` | MCP stdio/上游进程的隔离工作目录 |
| `public/` | Vite 构建产物与静态资源，不手写页面 JS/CSS；`public/agent/<version>/` 为构建期生成的采集器产物（不提交 git；2.9.0 起为 4 个公开件 + 2 个 `.sig`），生产镜像只从构建阶段复制，不含 Go 工具链；可选 `HOST_AGENT_ASSET_DIR`（如 `/data/agent-assets`）提供旧版本 `<version>/` 产物，查找顺序先 `public/agent` 再该目录；旧版本可只有 4 件（不参与自动升级） |
| `web/` | 前端源码；`web/src/styles/tokens.css` 是设计 token 唯一值源 |

测试必须 `fs.mkdtempSync()` 创建临时 `DATA_DIR`；不得使用仓库 `data/`。`secret.key` 丢失后，已保存的密钥/密文无法恢复。

备份边界：在线直接 `tar`/复制 `/data` 可能拿到不一致的 `victoriametrics/` 文件；最稳为停止容器后整体冷备份，清单必须包含 `victoriametrics/`、`subdeck.db` 与 `secret.key`。`8428` 只在容器 loopback，宿主机访问应失败。

## 4. 数据流

1. 管理端（React）通过 `/deck/api/v1/*` 读写资源、聚合、设置、MCP、AI 管理接口；认证用 Cookie 会话。
2. 资源/聚合写入 SQLite；公开端点按 slug 读取并实时转换（规则、TVBox、书源、文件、订阅、整包、聚合内 provider、AI 聚合、MCP）。订阅聚合成功生成的内容另存 `subscription_content_cache` 快照，上游失败且签名匹配时回退上次成功内容。资源本身不再对外发布，公开链接只属于聚合。
3. 订阅聚合读取 `DATA_DIR/substore/` 的内置引擎；引擎不可用时返回 502。
4. AI 聚合按目标（模型行）的 priority/权重排序，叠加冷却、故障转移与 Key 轮换；一个 `/cc/<slug>` 可混合 chat/embedding/rerank/tts/asr/image/video/moderation，入站路径决定类型，客户端 `model` 选对外名；出站可到 Anthropic 或 OpenAI 兼容上游。
5. MCP 端点 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` 使用端点绑定的 Bearer Token 与工具白名单，独立于管理 API。
6. 主机采集器默认按 60 秒周期向 `POST /api/host/report` 上报（Bearer `hk_` token，请求体 ≤32 KiB，同 token 15 秒内只接受一次）；服务端写 `host_samples` 并更新 `hosts.last_sample_json`。2.9.0 起每主机可开启自动升级：仅当 `hosts.auto_update=1`、上报 `agent_version` 严格低于当前发布版本、`arch` 映射到 `linux-amd64/linux-arm64`、同版本二进制与 `.sig`/`SHA256SUMS` 齐全一致且公开地址为 HTTPS 时，200 响应追加 `upgrade{version,url,sha256,arch,signature}`；URL 只由服务端官方产物路径构造（根或 `/deck`），其余情况省略该键，状态码/鉴权/限流/`no-store` 不变。采集器校验 HTTPS 同源、严格递增、SHA-256、Ed25519 与 `--version` 后原子替换自身并保留 `.prev`，结果在下一次上报以 `upgrade_result` 回报（只存枚举/版本/服务端时间）。服务监控调度按间隔探测 HTTP/TCP/Ping，写 `service_heartbeats` 并按状态变化派发通知。2.10.0 起，主机上报在 SQLite 事务提交后、服务探测在 `applyProbeResult` 返回 `applied:true` 后，把固定指标异步放入有界队列（默认 2000 行、单飞 flush、2 秒写超时、失败退避 5 秒）POST 到 `VM_URL/api/v1/import/prometheus`；VM 未启用/不可达/队列满只记计数与类别，不影响上报、心跳与通知。`VM_URL` 只接受 `http` + loopback 主机（`127.0.0.1`/`localhost`/`[::1]`），非 loopback 与空值都按禁用处理（只记类别日志），不支持远程 VM。管理端 `GET /api/v1/hosts/<id>/metrics`、`GET /api/v1/monitors/<id>/metrics` 以 `range=1h|24h|7d|30d` 查询固定 PromQL，每条序列 ≤1001 点、10 秒缓存、3 秒超时，响应带 `latencyOffsetSeconds`（`VM_LATENCY_OFFSET` 生效整数秒，默认 10）；未启用 200 `enabled:false`，不可达 503 `vm_unavailable`。2.10.1 决定不注册 AI/MCP 指标查询工具（豁免理由/影响/替代见 `docs/usage.md`「长期指标」）。管理端可生成 30 分钟有效、一次性兑换的安装短链接 `GET /i/<id>`（含 `/deck` 前缀；首次 GET 原子消耗，二次/过期/轮换/删除统一 404），也可下载含 token 的 `.sh` 安装脚本与双架构离线 `tar.gz`；三者均需管理员会话或短链接凭据，响应 `no-store`，失败/超限不返回脚本或文件。根路径与 `/deck` 前缀走同一套 API、状态页与短链接实现。
7. 审计、访问、通知、体检记录写 SQLite；日志只写非敏感字段。

## 5. 仓库地图

```text
server.js                 进程入口
src/entry/                默认 Fastify 入口（fastify-entry）与旧入口动态加载（legacy-entry）
src/app.js                应用装配门面（S6-6b-3 起只做 re-export）
src/composition/          路由/handler 装配实现（S6-6b-3；owner=src/app.js；COMPOSITION_ROOTS 登记 app.js）
src/http/                 路由表、handler、中间件、静态文件、公开响应
  routes/                 按领域拆分的绝对路由表
  middleware/             访问 token、错误处理
src/infra/                配置、路径、客户端 IP、加密（secret.key/AES-GCM）、错误类型（HttpError）、生命周期、后台任务、日志、代理 socket、关闭、内置订阅转换引擎子进程
src/modules/              领域模块：resources/aggregates/mcp/ai-gateway/ai-tools/ai-assistant/proxy/rule-formats/slug/b6a/...
  b6a/                    3.0 默认入口编排：后台任务（tasks）、通知、生命周期、公开订阅、访问日志
  mcp/upstream/          上游 HTTP/SSE/WS/stdio 与工具检查 + 限额常量/冻结 deps 工厂绑定（S4-20；S6-6b-3 增补 constants.js/bind.js；owner=src/mcp-upstream.js）
  mcp/gateway/           MCP 路由/鉴权/限流/审计/SSE（owner=src/mcp-gateway.js）
  mcp/token-store/       Token 归一化/哈希存储/轮换/鉴权（owner=src/mcp-tokens.js）
  tvbox/core/            TVBox 解析/校验/远程拉取/构建编排（S6-6b-2；owner=src/tvbox.js；shared-deps.js 承接 config/normalize/merge owner）
  book-source-checks/core/  书源体检常量/分析/全集/健康查询/域接线（S6-6b-2；owner=src/book-source-checks.js；shared-deps.js 承接 7 个既有目录 owner）
  versions/core/         版本列表/diff/恢复装配（S6-6b-2；父条目 src/modules/versions/ 覆盖，owner=src/versions.js）
  mcp/core/              MCP 配置解析/行查询/序列化/工具缓存/资源与聚合 CRUD/工具开关（S6-3 8 文件；S6-6b-2 增补 wiring/shared-deps/index；owner=src/mcp.js）
  mcp-server/service.js  MCP 归一化/导出域纯转发桥（S6-6b-2；p5 跨模块唯一入口；owner 指向 normalize/export 两私有目录）
  audit-detail/core/     审计白名单常量/清洗与掩码/结构构建/预算压缩/字段推送/工厂装配（S6-4 3 文件 + S6-6b-2 detail-builder/push/audits；owner=src/audit-detail.js）
  subscription-checks/probe/  远程探测、SSRF 重定向与错误/userinfo 解析（owner=subscription-checks/core/shared-deps.js，S6-6b-2 起）
  subscription-checks/run/    单条/批次运行、共享运行状态、自动调度与清理（owner=subscription-checks/core/shared-deps.js，S6-6b-2 起）
  subscription-checks/core/  体检 DB 行读写/看板概览与详情 + 常量/标签/阈值/条目组装/域接线（S6-4 + S6-6b-2；owner=src/subscription-checks.js）
  book-source-checks/    书源体检 7 个私有目录：fetch/run（探测内核、批次执行）+ overview/export/detail/maintenance/auto（owner=book-source-checks/core/shared-deps.js，S6-6b-2 起）
  tvbox-checks/core/     TVBox 体检常量/标签/timing 单例/行映射/频道查询/看板/详情/域接线（S6-6b-2；owner=src/tvbox-checks.js；fetch/run owner 归 core/shared-deps.js）
  tvbox-aggregates/core/ TVBox 聚合规格解析/缓存/多仓与单仓构建/预览（S6-6b-2；owner=src/tvbox-aggregates.js）
  tvbox-aggregates/index/ 多仓索引构建 3 文件（S4-7 原 modules/tvbox/index/，S6-6b-2 整目录迁入；owner=tvbox-aggregates/core/shared-deps.js）
  versions/              版本历史 5 个私有域：payload/redact/summary/record/retention + 私有 shared.js（共享常量/日志/错误/序列化）（owner=src/versions.js）
  monitor-hosts/         主机 CRUD/token（`hk_`）/安装命令/一次性短链接/`.sh` 与离线包生成/公开上报/采集器产物/采样保留（owner 即本目录；无 legacy 根门面）
  monitor-services/      服务监控 CRUD/目标守卫/HTTP/TCP/Ping 探测/调度/心跳/通知/公开状态页（owner 即本目录；无 legacy 根门面）
  vm-metrics/            VictoriaMetrics 配置（loopback-only + 延迟窗口）/文本格式/有界写入队列/固定 PromQL 查询/10s 缓存/两个管理员查询 handler（2.10.0；2.10.1 增 `latencyOffsetSeconds`；零 npm 依赖）
  holidays/core/         节假日常量/远程配置/刷新编排/缓存版本/清缓存/调度/测试钩子（S6-6b-3；owner=src/holiday-fetch.js；shared-deps.js 承接 parse/fetch/window owner）
  profile/core/          整包配置默认值/{{BASE}} 回调替换/版本快照摘要（S6-6b-3；owner=src/profile.js）
  legado/core/           书源 stringify/merge（mergeBookSources 分段）与 parse 桥（S6-6b-3；owner=src/legado.js；shared-deps.js 承接 parse owner）
  legado/rules/          规则解析/归一化/ID 唯一化 + merge/stringify（S4-24；S6-6b-3 增补 merge.js；owner=src/legado-rules.js）
  {mcp-server,resources,aggregates,logs,substore,settings,notifications}/core/  根门面化实现域（S6-6b-1；owner=对应根门面；core/shared-deps.js 承接同域既有私有目录的 owner 与桥接，只做 import/re-export）
src/shared/               跨模块共享的纯函数/类型
src/*.js                  29 个 legacy 根模块（S6-6b-3 起全部为 ≤100 行纯 re-export 门面）；新代码优先进 modules
web/src/                  React 19 + Vite + TypeScript + Tailwind v4
  app/                    应用壳：浮动玻璃菜单卡、顶栏品牌/面包屑、会话 pill 标签、移动顶栏/底栏、页脚
  pages/ components/ lib/ hooks/ styles/
test/                     node:test 后端测试（文件数由脚本发现）
web/src/**/*.test.*       Vitest/RTL 前端测试
e2e/                      Playwright（真实 Chromium、临时 DATA_DIR）
scripts/                  构建/门禁/格式/文档/迁移脚本
docs/                     长期文档；索引 docs/README.md；历史 docs/archive/
DESIGN.md                 视觉契约（值以 web/src/styles/tokens.css 为准）
```

## 6. 常用命令

```bash
npm ci
npm run dev                 # 后端，长驻
npm run dev:web             # 前端 Vite，长驻
npm test                    # 后端 node:test
npm run test:web            # 前端 Vitest
npm run e2e                 # Playwright
npm run lint                # 变更文件 ESLint
npm run format:check        # 格式检查
npm run typecheck           # 前端 TypeScript
npm run build:web           # 类型检查 + Vite build
npm run build:agent         # 采集器：固定 Go 1.25.5、CGO_ENABLED=0，产物 public/agent/<version>/（4 公开件 + 2 个 .sig，需仓库外 600 Ed25519 签名 key）
npm run gate:dev            # diff/lint/format/typecheck/build/size/docs
npm run gate:test           # gate:dev + 后端/前端/e2e
npm run docs:check          # 文档治理校验
```

本地隔离实例：`DATA_DIR=$(mktemp -d) PORT=8788 node --no-warnings server.js`，然后 `curl -fsS http://127.0.0.1:8788/health`。

## 7. 角色边界

| 角色 | 负责 | 不负责 |
| --- | --- | --- |
| 产品 | 需求、范围、验收标准、优先级 | 技术实现、部署 |
| UI | 界面结构、交互、响应式、视觉契约 | 业务代码、部署 |
| 研发 | 实现、自测、改动摘要 | 生产发布、改共享配置 |
| 测试 | 独立验证、复现步骤、部署结论 | 改业务代码、部署 |
| 部署 | 构建、发布、备份、回滚、冒烟 | 需求决策、改业务代码 |
| 助理 | 澄清、调度、门禁、汇报 | 代替专业角色交付 |

生产主机、目录、镜像、备份与回滚只写在 `.claude/agents/context/deploy.md`，本文件不复制。`CHANGELOG.md` 与 `docs/usage.md` 示例中的历史域名/IP 仅为历史记录或示例，不代表当前生产入口。

## 8. 公开端点摘要

仅已发布且启用的**聚合**可访问；**资源不直接发布**，资源级旧路径（`/rules/...`、`/tvbox/<resource-slug>.json`、`/booksource/...`、`/opml/<resource-slug>.xml`、`/raw/<resource-slug>.txt`）统一 404，不回落、不重定向、不返回 ETag。访问密钥通过 `?token=`、`X-Access-Token`（AI 网关另接受 `x-api-key`/`Bearer`）校验。监控公开面（主机上报、采集器产物、服务状态页）不属于聚合，使用独立的 `hk_` token 或状态页 token。下表的管理接口（主机编辑、长期指标查询）统一走 `/api/v1`（根与 `/deck/api/v1`），旧 `/api` 管理路径 404；仅主机上报、采集器产物、一次性短链、状态页与公开聚合保留各自外部路径。

| 路径形态 | 内容 |
| --- | --- |
| `/rules/proxy/<aggregate-slug>.list`、`.sing-box.json`、`.adguard.txt` | 代理规则聚合 |
| `/rules/replacerule/<aggregate-slug>.json`、`/rules/tocrule/<aggregate-slug>.json` | Legado 净化/目录规则聚合 |
| `/tvbox/<aggregate-slug>.json`（`?format=single`） | TVBox 多仓/单仓索引 |
| `/tvbox/<aggregate-slug>/source/<key>.json` | TVBox 聚合内单配置子源（聚合自身 token，仅限已声明成员） |
| `/booksource/<aggregate-slug>.json` | Legado 书源数组 |
| `/sub/<slug>`、`/sub/<slug>?target=<格式>` | 订阅聚合（Sub-Store 透传；无 target 默认 mihomo） |
| `/profile/<slug>.yaml` | 整包 mihomo/Nikki 配置（强制密钥） |
| `/profile/<slug>/rule/<key>.list` | 整包规则 provider（profile 自身 token，仅限配置内规则源） |
| `/opml/<file-slug>.xml`、`/raw/<file-slug>.txt` | 文件聚合（OPML / raw；`file-` 前缀 slug） |
| `/status-page/<slug>` | 服务监控只读状态页（默认关闭；可选 token；只显示名称/分组/状态/可用率/心跳/最近检查） |
| `POST /api/host/report` | 主机采集器上报（Bearer `hk_` token，请求体 ≤32 KiB；根与 `/deck` 同实现；可选 `upgrade_result` 结果字段；仅 200 成功路径可按每主机开关追加可选 `upgrade{version,url,sha256,arch,signature}`，无指令时不出现该键） |
| `PUT /api/v1/hosts/<id>` | 主机编辑（名称/分组/到期/标签/`autoUpdate` 布尔；开关实际变化单独写 `host.auto_update` 审计，detail 仅 `{enabled}`）；旧 `/api/hosts/<id>` 返回 404 |
| `GET /api/v1/hosts/<id>/metrics`、`GET /api/v1/monitors/<id>/metrics` | 管理员会话的长期指标查询（2.10.0）；只接受 `range=1h|24h|7d|30d` 与 `step=30..86400`，不接受任意 PromQL；返回 `{enabled,range,step,latencyOffsetSeconds,series}`，未启用 200 `enabled:false`、不可达 503 `vm_unavailable`，`no-store`；`VM_URL` 仅 loopback，非 loopback 直接禁用 |
| `GET /i/<id>`（`/deck/i/<id>`） | 一次性主机安装短链接兑换：30 分钟有效、首次 GET 即消耗、原子一次性；返回内嵌 token/基地址/版本/探测目标的引导脚本（`text/x-shellscript`、`no-store`、不重定向）；HEAD/其他方法 405 不消耗，失败/过期/未知统一 404；每 IP 30 次/分钟；每次可匹配到链接行的合法 GET 写 `host.install_link.redeem` 审计（仅 result/可选 host_id/server time，不含链接 id/token/IP/UA；not_found 不写） |
| `GET/HEAD /api/host/agent/<version>/{install.sh,SHA256SUMS,linux-amd64,linux-arm64}` | 采集器安装脚本、SHA-256 清单与二进制（公开；版本化路径不可变；流式发送；先查镜像 `public/agent/<version>`，再回退 `HOST_AGENT_ASSET_DIR/<version>` 提供旧版本；静态 `/agent/**` 不再公开；`<arch>.sig` 只由服务端内部读取，不进入公开路由/离线包/清单） |
| `/cc/<slug>`、`/cc/<slug>/v1/messages`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`、`/v1/models`、`/v1/messages/count_tokens`、`/cc/<slug>/api/hello` | AI 聚合（Anthropic/OpenAI 协议）；`/cc/<slug>/api/hello` 只用于连接预热探测，不带凭据的 HEAD / GET 回 200 |
| `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` | MCP 端点（独立 Bearer Token、端点绑定、限流） |

公开聚合端点支持 ETag/304、CORS 与 `Last-Modified`（按类型）；停用/不存在/token 错误统一 404 `Cache-Control: no-store`。聚合有效期到期后与手动停用一致：普通聚合全部公开入口返回 404 `no-store`（旧 ETag 条件请求也 404），MCP 聚合 `/mcp/g/<slug>` 返回 403 `endpoint_disabled`；请求时判定，不依赖缓存或后台任务。旧订阅地址 `/sub/<slug>.yaml` 已停用并返回 404，`/profile/<slug>.yaml`（整包配置）保留。2.7.0 起 `/sub/<slug>` 成功响应带 `X-SubDeck-Cache: fresh|stale`，快照回退时另带 `X-SubDeck-Cache-Age`（整数秒）；错误响应不带缓存头。AI 聚合不缓存，响应带 `request-id`；TVBox/规则/书源/文件聚合带 `X-SubDeck-*` 元数据头；provider 子路径的 key 不透明，只按生成方聚合的配置映射。主机上报与采集器产物同时支持根路径与 `/deck` 前缀（同一实现）；状态页同样挂在部署前缀下，关闭/停用/slug 不存在/token 错误统一 404 `no-store`，带固定 CSP、`no-referrer` 与 `noindex`；授权通过的页面在服务端缓存渲染结果 30 秒（客户端仍 `no-store`）。旧家庭服务状态页 `/status/<slug>` 已移除并返回 404，历史数据保留但不展示。不要把真实生产域名或 slug 写入文档、截图或日志。
