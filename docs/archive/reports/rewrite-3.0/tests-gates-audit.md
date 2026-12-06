---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0 测试资产、门禁与文档耦合审计

- 日期：2026-12-04；分支 `feat/fastify-3.0`，基线 2.10.2（`9652e8e`）。
- 范围：只读扫描 `test/*.test.js`、`web/src/**/*.test.*`、`e2e/**`、`scripts/**`、`.claude/**`、文档；未修改源码与既有文档。
- 记号：【事实】可由文件/命令核对；【判断】为 3.0 建议。路径均相对仓库根。

## 0. 结论速览

【事实】

1. 后端 335 个测试文件、3363 个 `test()` 声明；前端 168 个文件、1632 个声明；e2e 48 个 spec、305 个声明。
2. 真正通过真实端口跑 `server.js` 的约 89 个文件 / 741 个用例，是最值钱的行为契约；纯 domain/DB/characterization 约 199 个文件 / 约 2000 个用例，基本与 HTTP 无关。
3. 直接锁旧 HTTP 实现的只有约 10 个文件：`http-response`、`http-error-middleware`、`http-access-token`、`runtime-logger`、4 个路由快照契约、`root-facade-s6-6b-3` 的 `createApp` 面、`ai-tts-audition` 的 `src/http/routes/previews.js` 静态断言。
4. 当前 `gate:dev` 已不能整链通过：`docs:check` 因 5 个报告缺 frontmatter 失败，`format:check` 因 `src/http/fastify/json-parser.js` 失败。
5. 依赖冻结是硬阻断：`pkg.dependencies === undefined` 2 处、依赖/锁与 Docker 运行阶段冻结 2 处；不改测试则 3.0 一加 Fastify 依赖 `npm test` 必红。

【判断】

- 3.0 不需要“重写 335 个测试”，只需要：约 19 个 in-process 测试改 `inject`、约 10 个锁实现测试删除/替换、4 个路由快照改集合契约、4 个依赖冻结改白名单；其余保留。
- 最大风险不是测试数量，而是三处语义：错误体/404 文案、`onRequest` 鉴权先于读 body、SSE/流式与 `reply.hijack()` 后的日志/499。

## 1. 后端测试分类（文件级，口径见注）

| 类别 | 文件数 | `test()` 数 | 代表文件 |
|---|---:|---:|---|
| 真实端口 spawn `server.js` | 89 | 741 | `test/notifications-api.test.js`、`test/handler-modules-api.test.js`、`test/ai-gateway-http.test.js` |
| 直接调 handler / fake req-res | 19 | 307 | `test/ai-gateway.test.js`、`test/monitor-services-api.test.js`、`test/http-error-middleware.test.js` |
| 静态/结构/门禁/Docker 契约 | 30 | 259 | `test/handler-modules-p2cd-contract.test.js`、`test/root-facade-s6-6b-1.test.js`、`test/layer-check.test.js` |
| characterization（文件名含 characterization） | 33 | — | `test/aggregate-config-characterization.test.js`、`test/mcp-export-http-characterization.test.js` |
| 其余 DB/领域/纯函数 | 约 199 | 约 2000 | `test/aggregates.test.js`、`test/logs.test.js`、`test/tvbox.test.js` |

注：【事实】类别有重叠（如 `handler-modules-p2cd-contract` 同时是真实端口、路由快照、Docker 冻结）；89 的判定 = 直接 `spawn(..., 'server.js')` 30 个 + 导入 `p2cd-instance` / `monitor-hosts-world` / `fixture-instance` / `realtest-instance` 等会 spawn 的 helper。`test/helpers/monitor-services-world.js:223-236` 是 in-process handler 调用，不算真实端口。

### 2.1 真实端口测试（89 / 741）

【事实】启动方式统一为临时 `DATA_DIR` + 随机端口（`net.createServer().listen(0)`），不写仓库 `data/`；代表：`test/notifications-api.test.js:23-50`、`test/ai-gateway-http.test.js:1020`、`test/server-entry-behavior.test.js:59-86`。`test/helpers/p2cd-instance.js:259`、`test/helpers/monitor-hosts-world.js:216`、`test/helpers/fixture-instance.js:173` 也 spawn `server.js`。

【判断】这批是 3.0 的行为契约主体。只要 API 路径、状态码、响应体、头和流式语义不变，可原样复用；需改的是它们对旧实现细节的少数静态断言（见 3.2）。

### 2.2 直接 handler / fake req-res（19 / 307）

【事实】
- AI 网关 9 个：`test/ai-aggregate-mode-routing.test.js`、`ai-gateway-abort-log`、`ai-gateway-key-observer-error`、`ai-gateway`（95 个用例，`test/ai-gateway.test.js:17-38` 直接 import `service.js` 的 `handleMessagesRequest` 等）、`ai-nonchat-gateway`、`ai-speech-gateway`、`ai-tts-audition`、`ai-tts-providers`、`ai-video-gateway`。
- HTTP helper 3 个：`test/http-response.test.js:3-13`（`sendJson/sendText/sendError` + fake `writeHead/end`）、`test/http-error-middleware.test.js:3-30`（`withErrorHandler`）、`test/http-access-token.test.js:13-47`（`requireAccessToken`；该中间件当前无 import，属死代码）。
- 服务监控 6 个：`monitor-heartbeats`、`monitor-service-notifications`、`monitor-services-api`、`monitor-services-scheduler`、`monitor-services-vm`、`monitor-status-page`，经 `world.call` 直接调 handler。
- `test/runtime-logger.test.js:17,96` 直接 import `createRequestHandler`。

【判断】全部改为 `buildApp()` + `app.inject()`，或下移到 service 层；协议断言（SSE 帧、错误映射、音频二进制）保留。

### 2.3 静态/结构契约（30 / 259）

【事实】
- 路由快照 4 个：`test/handler-modules-contract.test.js:357`、`handler-modules-p2b.test.js:48-49`、`handler-modules-p2cd-contract.test.js:432-456`、`mcp-p4-contract.test.js:182-224`；均用 `test/helpers/route-registry.js:8-11` 静态解析 `server.js`/路由文件，断言 **174 条**、`auth:false` 13 条、**绝对下标/顺序**（如 `routes[48].path === '/api/hosts'`）。
- 根门面/收官 4 个：`root-facade-s6-6b-1/2/3`、`s6-closing-invariants`；冻结 `src/*.js` 根文件数 29、门面 ≤100 行、`PRIVATE_DIRS` 65 条、导出名称/arity、SQL 文本。
- 结构/门禁自测：`ai-gateway-p5-structure`、`layer-check`、`import-cycles`、`check-size`、`function-size-*`、`lint-changed`、`disable-comments`、`docs-check`、`gate-test`、`gate-web-changes`、`pipeline-gates`、`check-pipeline-artifacts`、`e2e-path-safety`、`test-temp-cleanup`。
- 发布/Docker/文档：`release`、`dockerfile-agent-build`、`dockerfile-migration-cli`、`dockerfile-vm-bundle`、`vm-docs-contract`、`visual-manifest-contract`。

【判断】路由快照的“绝对顺序”在 Fastify 中不存在，必须改成 `{method, path, auth}` 集合契约；根门面/结构测试大多可保留，只改与新装配根冲突的个别断言。

### 2.4 依赖冻结与零依赖

【事实】
- 直接零依赖：`test/ai-gateway-p5-structure.test.js:323`、`test/vm-docs-contract.test.js:60` 断言 `pkg.dependencies === undefined`。
- 依赖/锁冻结：`test/handler-modules-p2cd-contract.test.js:844,870-871`、`test/mcp-p4-contract.test.js:449,475-476` 要求 `dependencies` 与基线完全一致。
- Docker 冻结：`test/handler-modules-p2cd-contract.test.js:899-904,927`、`test/mcp-p4-contract.test.js:504-509,532` 冻结 `FROM` 列表并断言运行阶段无 `node_modules`。
- 运行镜像现状：`Dockerfile:96-120` 只复制源码，不安装运行依赖。

【判断】全部改为“运行时依赖白名单 + 锁文件传递依赖 + 运行阶段只允许生产 `node_modules`”；这是 3.0 第一批必须做的，否则 `gate:test` 无法开始。

### 2.5 固定端口/路径/外部依赖

【事实】
- 端口：后端测试基本随机端口；e2e 默认 18787、ui:check 18797，均可 `E2E_PORT` 覆盖（`e2e/playwright.config.ts:25`、`e2e/ui-check.config.ts:27`）。
- 固定路径：夹具 `.testdata`（`test/helpers/fixture-instance.js:18`）、真库 master `/var/lib/subdeck-realtest/`（`test/helpers/realtest-instance.js:22`）；缺失时 skip。
- 共享 `DATA_DIR`：`package.json:21` 用 `--test-concurrency=4` 且所有文件共享一个临时 `DATA_DIR`；`monitor-services-world.js` 用跨进程锁串行化 DB 迁移。
- 外部服务/key：无真实外网与真实 key；AI 上游为本地 mock，通知为本地假服务器。可选真实依赖仅真库 master（8 个文件）和真实 VictoriaMetrics（4 个文件，`VM_TEST_BINARY`/本地镜像，否则 skip）。
- e2e：`VM_ENABLED=0`、`SUBSTORE_EMBEDDED=false`、`PROXY_*=''`，默认无外部服务（`e2e/playwright.config.ts:79-86`）。

【判断】Fastify 入口必须继续支持 `node server.js`、`PORT/HOST/DATA_DIR`、随机端口与共享 `DATA_DIR`；否则 89 个真实端口测试和 e2e 会成片失败。

## 3. 后端测试处置清单

### 3.1 可原样复用（Fastify 行为契约）

【判断】以下文件在“API 契约不变”前提下不改测试逻辑，只随实现跑：

- 管理 API：`test/handler-modules-api.test.js`、`notifications-api.test.js`、`settings-migration-api.test.js`、`profile-api.test.js`、`versions-api.test.js`、`audit-detail-api.test.js`、`holiday-api.test.js`、`w2-remaining-api.test.js`。
- 公开/条件请求：`test/public-rules-path.test.js`、`conditional-request.test.js`（行为部分）、`public-resource-404.test.js`、`public-subscriptions-contract.test.js`、`subscription-content-cache-*.test.js`。
- AI 网关：`test/ai-gateway-http.test.js`、`ai-gateway-nonchat-http`、`ai-gateway-abort-http`、`ai-gateway-alerts-e2e`、`ai-gateway-probe`、`ai-gateway-key-log-http`。
- MCP：`test/mcp-endpoints.test.js`、`mcp-p4-public-api.test.js`、`mcp-gateway-routes-characterization.test.js`（真实端口行为部分）、`mcp-p4-transports.test.js`。
- 监控/入口：`test/monitor-hosts-report.test.js`、`monitor-hosts-install-*`、`monitor-services-api`（改 inject 后）、`server-entry-behavior.test.js`、`fixture-instance.test.js`。
- 领域/characterization：33 个 characterization、`aggregates/logs/tvbox/slug/resource-*` 等纯函数与 DB 测试。

【事实】这些测试已覆盖：401 错误体 `{ error: { message, code } }`、`cache-control: no-store`、`x-content-type-options: nosniff`、404 `{ error: { message: '接口不存在' } }`（`test/handler-modules-p2b.test.js:298-346`）、413/415/405/429（`test/monitor-hosts-report.test.js:291-342`）、ETag/304/HEAD（`test/conditional-request.test.js:253-330`）、SSE/Token 撤销（`test/mcp-p4-public-api.test.js:469-510`）。Fastify 必须逐项匹配。

### 3.2 必须改写（行为在、调用方式变）

| 文件 | 现状 | 3.0 动作 |
|---|---|---|
| `test/http-response.test.js` | 直接测 `sendJson/sendText/sendError` 的 `writeHead/end` | 改为 `inject` 后断状态/头/体；或删除，由错误/响应契约覆盖 |
| `test/http-error-middleware.test.js` | 直接测 `withErrorHandler` + `headersSent` | 改为 `setErrorHandler` + `inject`；保留 500 不泄漏原文 |
| `test/http-access-token.test.js` | 测死代码 `requireAccessToken` | 删除；公开端点访问控制改由路由 `onRequest` 契约测试覆盖 |
| `test/runtime-logger.test.js` | import `createRequestHandler` | 改为 `buildApp()` + hook/`inject` |
| `test/ai-gateway*.test.js` 9 个 | fake req/res 调 `handle*Request` | 改为 `inject`；SSE/二进制可保留真实端口 |
| 监控 6 个 in-process | `world.call(handler)` | 改为 `inject`；纯探测 `probe-http/tcp/ping` 保留 |
| `test/conditional-request.test.js:9` | import 旧 `ifNoneMatchMatches` | 单测改为 Fastify 条件请求行为；真实端口部分保留 |
| `test/ai-tts-audition.test.js:504-506` | 静态读 `src/http/routes/previews.js` 断言鉴权 | 改为路由清单/`onRequest` 契约 |
| `test/monitor-downline.test.js:154-156` | 正则断言 `server.js` 无 family | 改为路由集合契约 |

### 3.3 删除或替换（锁旧实现）

| 对象 | 原因 | 替换 |
|---|---|---|
| `test/helpers/route-registry.js` | 只解析旧 `apiRoutes` 源码 | `onRoute` 收集器 + 冻结路由清单 JSON |
| `handler-modules-contract` 的路由快照/源码断言 | 锁 174 条绝对顺序与 `server.js` 字面量 | 路由集合契约（method/path/auth）；handler 归属改为运行时断言 |
| `handler-modules-p2b` 快照段 | 同上 | 保留其真实端口 settings 行为用例 |
| `handler-modules-p2cd-contract` 快照/`create*Handlers(handlerDeps)`/Docker 段 | 锁装配源码与旧镜像 | 路由集合 + 依赖白名单 + 新 Docker 断言 |
| `mcp-p4-contract` 快照/MCP 下标/源码段 | Fastify 无注册顺序 | 路由集合 + MCP 前缀集合 + 运行时 405/404 |
| `root-facade-s6-6b-3.test.js:85,454` | 冻结 `createApp: fn:0` 与旧装配根 | 改为 `buildApp` 导出面；`COMPOSITION_ROOTS` 断言更新 |
| `ai-gateway-p5-structure.test.js:323`、`vm-docs-contract.test.js:60` | 零依赖断言 | 依赖白名单断言 |
| `handler-modules-p2cd-contract.test.js:844,870-871,927`、`mcp-p4-contract.test.js:449,475-476,532` | 依赖/镜像冻结 | 白名单 + 生产依赖镜像断言 |

### 3.4 删除判据（判断）

满足任一即可直接删，不要求改写：

1. 只验证被删除 helper 的内部机制，且没有外部可观察行为（`sendJson` 的头拼装、`withErrorHandler` 的 `headersSent` 分支、`requireAccessToken` 全文件）。
2. 断言旧路由的绝对下标/顺序/源码字面量，Fastify 中不存在等价物（4 个快照段）。
3. 断言“源码里必须/不得出现某函数名或字符串”，而该约束已由 ESLint/import-cycles/layer-check 承接（`server.js` 不再定义 handler、`create*Handlers(handlerDeps)` 恰好 1 次）。
4. 零依赖/无 `node_modules` 的绝对断言，已被“依赖白名单 + 锁文件”取代。
5. 测试对象是死代码（`src/http/middleware/access-token.js` 当前无 import）。

保留判据：真实端口 + 外部可观察状态/头/流；纯 domain/DB；characterization；e2e UI/视觉。

## 4. 前端测试与 e2e

### 4.1 前端单测

【事实】168 个文件 / 1632 个声明；44 个文件 `vi.mock('@/lib/api')`；只有 `web/src/lib/api/auth.test.ts:14-31` stub `globalThis.fetch`，断言 `/deck/api/auth/login` → `/deck/api/auth/me` 顺序；67 个文件 import `@/lib/api-types` 固化响应字段。

【判断】契约不变时预计 0 个前端单测必须改；风险集中在 `auth.test.ts`（登录后必须再读 `auth/me`）、错误体解析 `web/src/lib/api/client.ts:74-80`、`web/src/lib/errors.ts:15-19`。

### 4.2 e2e 启动与并行

【事实】
- `webServer`：`npm run build:web && node --no-warnings server.js`；就绪探测 `/deck/api/auth/me`；端口 18787 可覆盖；`workers: 1`、`fullyParallel: false`、`retries: 0`（`e2e/playwright.config.ts:25-26,51-53,68-72`）。
- `e2e:sharded`：先构建一次，默认 2 个 shard（最多 4），端口 18787+i，各自临时 `DATA_DIR`/视觉目录，shard 内仍 `workers=1`（`scripts/e2e-sharded.mjs:16-19,46-79`）。
- ui:check：独立配置，端口 18797，`server.js` + `/deck/api/auth/me`（`e2e/ui-check.config.ts:27,60-62`）。
- 外部依赖默认关闭；真实 VM 用例显式 skip；订阅相关用例用 `page.route` 桩。

【判断】可并行（shard 级），但每个 shard 内串行；Fastify 只要保留入口、端口/`DATA_DIR` 环境变量和 `/deck/api/auth/me`，e2e 编排不用改。

### 4.3 e2e 覆盖矩阵摘要

【事实】48 spec / 305 用例；47 个使用 `page.request`/`loginApi`（唯一例外 `e2e/flows/frontend-smoke.spec.ts` 走 UI 登录+页面内 API），21 个使用 `page.route` mock；2 个 spec 使用 `toHaveScreenshot`，共 12 张基线（`e2e/visual/pixel-anchors.spec.ts`、`ai-aggregates-anchors.spec.ts`）；6 个文件有 `waitForTimeout`，共 9 处；3 处坐标/滚轮（`e2e/aggregates/ai-aggregate.spec.ts:366`、`card-grid.spec.ts:475`、`navigation/editor-back-origin.spec.ts:79-81`）。

| e2e 目录 | spec 数 | 页面/流程 | 访问方式 | 迁移风险 |
|---|---:|---|---|---|
| `a11y/` | 2 | 六页 axe、键盘、401 回登录 | 夹具 API + `page.route` mock | 中：依赖 `auth/me` 401/200 语义 |
| `aggregates/` | 5 | 聚合卡/搜索/AI 聚合/文件聚合 OPML/raw | 真实 API + mock | 高：ETag/304/HEAD/CORS/502 |
| `flows/` | 2 | 规则/书源/AI/日志/设置主流程、UI 登录 | 真实 API | 中：公开 200/404 |
| `layout/` | 17 | 壳/卡片/响应式/弹窗/设置/状态词 | 夹具 API + mock | 低：多为几何/DOM |
| `logs/` | 1 | `/cc` models、AI 消耗表 | 真实 API | 中：/cc 非流式 |
| `mcp/` | 1 | 外部 Token 工具范围/试调用 | 真实 API + mock | 中：错误码/字段 |
| `monitor/` | 4 | 主机自动升级/历史/服务 tab | 真实 API + mock | 中：host/report/metrics |
| `navigation/` | 3 | 路由矩阵/滚动/编辑器返回 | 夹具 API + mock | 低 |
| `resources/` | 7 | 资源发布/同步/订阅编辑/可用性/语言包 | 真实 API + mock + 直写 SQLite | 中高：旧直链 404、DB 造数 |
| `security/` | 1 | 13 类密钥泄漏/轮换/Token | 真实 API | 高：401/403/404/no-store |
| `states/` | 1 | 空/错/草稿/冲突 | mock + 夹具 | 中：错误体形状 |
| `visual/` | 5 | 像素锚点/动效/截图/壳布局 | UI + mock + 真实 API | 中：12 张基线 |

【事实】直接 request 的业务端点（测试体，不含登录）：`/deck/api/resources[/:id]`、`/deck/api/aggregates[/:id]`、`/deck/api/aggregates/:id/enabled`、`/deck/api/mcp/servers[/:id]`、`/deck/api/mcp/servers/:id/tokens`、`/deck/api/mcp/tokens/:id`、`/deck/api/mcp/aggregations[/:id]`、`/deck/api/hosts[/:id]`、`/deck/api/hosts/:id/token`、`/deck/api/host/report`、`/deck/api/hosts/:id/metrics`、`/deck/api/monitors[/:id]`、`/deck/api/monitors/:id/metrics`、`/deck/api/settings`、`/deck/api/stats/traffic`、`/deck/api/notification-channels[/:id]`、`/cc/<slug>/v1/models`；公开 `/rules/proxy/*`、`/opml/*`、`/raw/*`、`/sub/*`、`/tvbox/*`、`/booksource/*`、`/health`、`/deck/favicon.svg`。

【事实】协议敏感用例：
- `e2e/aggregates/file-aggregate.spec.ts:162-167,318-345,400-423,883-909`：404 文案、`no-store`、ETag/304、HEAD `content-length`、CORS、`x-subdeck-partial`、502。
- `e2e/resources/resource-publish.spec.ts:146-155,223-250`：旧直链 404 精确文案、HEAD 404、无 ETag/Last-Modified。
- `e2e/security/secret-handling.spec.ts:91-94,117-125,207-223`：404/401/403、`no-store`、Token 轮换失效。
- 错误体 mock：`e2e/a11y/keyboard.spec.ts:301-360`（401 + `auth/me` 200 unauthenticated）、`e2e/states/empty-error-states.spec.ts:66-75`（`{error:string}`）、`e2e/layout/branding.spec.ts:200-216`（500）。
- SSE：e2e 与 `web/src` 对 `text/event-stream`/`EventSource` **0 命中**；`/cc` 流式、`/mcp` GET SSE 目前只有后端测试保护。

【判断】
- 纯 UI/布局/视觉 spec 可原样保留；协议敏感 spec 必须逐条复核，不能因“UI 没变”就认为通过。
- 6 个 `waitForTimeout` 文件与 3 处坐标操作应在迁移联调时改为 `expect.poll`/请求计数/`locator.hover()`；12 张像素基线在 HTML/静态路由变化后需人工确认再重生成。
- **不要因 Fastify 重写删除任何 e2e**；它们是外部契约资产。真正要补的是 SSE/流式、公开订阅 ETag/304/HEAD、agent 二进制/tar.gz 的 e2e 缺口。

## 5. 门禁脚本与旧 HTTP 的耦合

| 文件 | 检查什么 | 旧 HTTP 耦合 / 3.0 动作 |
|---|---|---|
| `scripts/gate-dev.mjs:3-5` | 调 `runGateDev` | 无直接耦合；保留 |
| `scripts/gate-test.mjs:20-38` | gate:dev 复用 + test/test:web/e2e | 无直接耦合；保留 |
| `scripts/lib/gate-steps.mjs:37-54` | 步骤唯一事实来源 | 命令不变；若改测试入口需同步 `test/helpers/gate-scripts-contract.js:18-31` |
| `scripts/lint-changed.js:4-8,56-75` | 全图导入环/分层/disable + 变更集 ESLint | 无 HTTP 专用规则；3.0 可在最后一批加 `no-restricted-imports` 禁 `node:http` |
| `scripts/lib/layer-check.js:16` | `RESPONSE_HELPERS = ['src/http/public-content.js']` | 删除旧 helper 时同步删除；新 Fastify handler 不要 import `src/http`（让 handler 收 `request/reply`） |
| `scripts/lib/layer-check.js:17-18,169-172` | modules handler/public-* 可引 http helper | 3.0 应取消该永久例外，或仅保留迁移期 |
| `scripts/lib/layer-check.js:27` | `COMPOSITION_ROOTS` | 增加 `src/composition/fastify-app.js`；`server.js → src/app.js → fastify-app.js` 单向 |
| `scripts/lib/layer-check.js:30,146-156` | `src/composition/` 私有，owner=`src/app.js` | 保留；`server.js` 不得直连 `fastify-app.js`，否则 `private` 违规不可白名单 |
| `scripts/check-size.js:29-39` | 新文件 400 / 存量 600；函数 60 | 逻辑不改；Fastify 路由按域拆文件，单文件 ≤400、函数 ≤60 |
| `scripts/check-docs.mjs:5-17,222-244` | 必读文件、frontmatter、行数、链接、密钥 | 逻辑不改；新增报告必须带 frontmatter；`AGENTS.md` 仅余 4 行（116/120） |
| `scripts/ui-check.mjs` + `e2e/ui-check.config.ts:60-62` | 36 组合布局 | 无逻辑耦合；保留 `server.js` 与 `/deck/api/auth/me`，或三处同步改入口 |
| `scripts/e2e-sharded.mjs:16-19,46-79` | 构建一次 + 端口/数据隔离 | 无逻辑耦合；入口/env 不变即可 |
| `scripts/typecheck-web.mjs:14-24` | 仅前端 tsc | 无耦合；保留 |
| `scripts/check-pipeline-artifacts.mjs:24-33` | 01/03/04/05 产物 | 无耦合；保留 |
| `scripts/lib/import-cycles.js:7` | 全图导入环（server/src/scripts/web） | 保留；装配单向，禁止 `route → composition` 反向 import |
| `.claude/project-profile.json:35-39` | `riskPaths` | 【事实】未覆盖 `src/http`/`src/composition`；3.0 应追加 `^src/http/`、`^src/composition/` |
| `Dockerfile:96-120` | 运行阶段只复制源码 | 【事实】无 `node_modules`；3.0 必须加 deps 阶段或 `npm ci --omit=dev` |

【判断】迁移中途最先失败的顺序：`docs:check`（frontmatter）→ `format:check`（json-parser）→ `lint`（若 server.js 直连私有目录或 modules 反向 import）→ `check:size`（新路由文件过大）→ `npm test`（依赖冻结）。新旧两层同时接线不会失败，只要装配单向；但 `src/composition/` 私有规则会立刻拦住 `server.js` 直连。

【事实】“零依赖/依赖冻结”不在任何 gate 脚本里，而在测试中：`test/ai-gateway-p5-structure.test.js:323`、`test/vm-docs-contract.test.js:60`、`test/handler-modules-p2cd-contract.test.js:844,870-871,927`、`test/mcp-p4-contract.test.js:449,475-476,532`；Docker 运行阶段由后两者间接冻结。3.0 不能只改 Dockerfile，必须同步改这些断言。

## 6. 文档耦合清单

【事实】以下位置描述旧 HTTP 层，3.0 后为假或会误导实现；标“必改”的必须随代码同步，标“建议”的可最后统一清理。

| 文件:行 | 现状 | 判定 |
|---|---|---|
| `AGENTS.md:7` | “后端零 npm 运行时依赖” | 必改：最小依赖 + 白名单 |
| `AGENTS.md:8,45,46` | `src/http/` 路由/中间件；`server.js` 创建 HTTP server | 必改：Fastify 实例 + `src/http/fastify/` 插件 |
| `README.md:15,48` | 零依赖；运行镜像只含源码与产物 | 必改：白名单；含生产依赖 |
| `README.md:91,93,94` | `server.js` 装配 HTTP server；`http/` 鉴权/中间件 | 必改 |
| `docs/architecture.md:15,19,20` | 无 npm 依赖；`createApp → http.createServer` | 必改：`buildApp → listen` |
| `docs/architecture.md:58-62` | `src/composition/` 旧装配；`src/http/` 路由表/中间件 | 必改：`fastify-app.js`、`src/http/fastify/` |
| `docs/architecture.md:84,91` | “零 npm 依赖”/legacy 数量 | 建议：改为“本模块不直接引第三方包” |
| `docs/coding-standards.md:35-36` | 零第三方依赖；运行镜像无 `node_modules` | 必改 |
| `docs/coding-standards.md:57,59-90` | 目标结构含 `router.js/response.js/middleware/` | 必改：Fastify 路由插件与 `fastify-handlers.js` |
| `docs/coding-standards.md:134,136-137` | `COMPOSITION_ROOTS` 旧装配根；modules→http 永久例外 | 必改 |
| `docs/coding-standards.md:232-234,243` | `readJson(req)/sendJson(res)`；错误中间件 | 必改：`request.body/reply`；`setErrorHandler` |
| `docs/coding-standards.md:256-257,315` | `apiRoutes` 注册表/`route.auth`；`requireAccessToken` | 必改：Fastify 路由 + `onRequest` guard |
| `docs/coding-standards.md:361-362,659` | Middleware chain/`src/http/router.js`；运行镜像只含源码 | 必改 |
| `docs/ai-assistant-mcp.md:26,149,196-197` | `src/http/routes/ai-admin.js`、`src/http/routes/mcp.js`、`src/http/router.js` | 必改 |
| `.claude/agents/dev.md:32-33,36` | `node:http`、零依赖、旧路由目录 | 必改 |
| `.claude/agents/context/dev.md:7-8,9,19` | 同上；legacy 数量 46 | 必改 |
| `.claude/agents/context/shared.md:7` | 零运行时依赖 | 必改 |
| `.claude/agents/product.md:27`、`context/product.md:30,36` | “无新增运行时依赖”验收项 | 必改：白名单外 |
| `.claude/agents/ai-gateway-tester.md:25`、`ai-gateway-fixer.md:25`、`ai-gateway-judge.md:30` | `/cc` 入口在 `src/http/server.js` | 必改 |
| `.claude/skills/ai-gateway-audit/SKILL.md:3,21,140` | 触发条件与 body 解析时机指向旧入口 | 必改 |
| `.claude/skills/dev-playbook/SKILL.md:67` | “没有新增运行时依赖” | 必改 |
| `docs/README.md:35-36`、`README.md:122,153` | 规范版本 v3.1（实际 v3.3） | 建议：随 3.0 升版 |
| `DESIGN.md`、`docs/README.md` 正文 | 未发现旧 HTTP 层描述 | 无需改 |

【判断】文档修改必须守行数上限：`AGENTS.md` 116/120（仅 4 行余量）、`docs/architecture.md` 161/220、角色文件 50-60/60、context 100、skills 200（`scripts/check-docs.mjs:245-263`）。`docs/coding-standards.md` 无总行数上限，但要求 frontmatter。`docs/reports/` 下 4 个既有报告已缺 frontmatter 并导致 `docs:check` 失败（实测 5 个 error，含 1 个过期值），3.0 第一批应一并补齐。

## 7. 建议

### 7.1 新测试金字塔（判断）

| 层 | 内容 | 规模建议 |
|---|---|---|
| L1 纯领域/DB | 现有 characterization、slug/计费/协议/DB 测试 | 保留约 200 文件；断言不变 |
| L2 Fastify inject 契约 | 路由集合、错误模型、body 上限、query/params、auth、静态/条件请求 | 新增 8-10 文件 / 约 150 用例；最快、最稳 |
| L3 真实端口 smoke | 现有 89 个真实端口文件中的高风险域：auth、公开订阅、monitor-hosts、AI `/cc`、MCP、SSE、启动关闭 | 保留并补 5-6 个流式/生命周期用例 |
| L4 e2e | 48 spec 原样保留；补 SSE/ETag/二进制下载缺口 | 不缩减 |
| L5 可选真实数据 | 真库 master、真实 VictoriaMetrics | 继续按 env 条件 skip，不纳入默认 gate |

### 7.2 必须新增的契约测试（判断）

1. **路由集合**：`onRoute` 收集 `{method, url, config.auth}`，与冻结清单比对；覆盖 174 条 `/api`、13 条 `auth:false`、`/deck` 别名、显式 HEAD；不再断言顺序。
2. **错误模型**：400 非法 JSON、401 `{error:{message:'请先登录',code:'unauthorized'}}`、404 `/api` JSON vs 公开路径纯文本 `Not Found`、405 + `Allow`、413、415、429、500 通用文案、502 上游错误；全部带 `cache-control: no-store` 与安全头。
3. **鉴权时机**：`onRequest` 在 body 解析前返回 401；未登录请求不读 body；`/deck/api` 同入口。
4. **请求体上限**：通用 JSON 8MB、AI JSON 32MB、ASR raw 25MB/60s、MCP 1MB、主机上报 32KiB；空 JSON → `{}`。
5. **SSE/流式**：`/cc` `text/event-stream` 帧、abort/499、`reply.hijack()` 后访问日志与字节数；`/mcp` GET SSE 首帧 endpoint、25s 心跳、Token 撤销关闭流；二进制/tar.gz 流式。
6. **条件请求/静态**：ETag/304/HEAD/CORS、`/agent/**` 不公开、CSP、路径穿越、`/i` 短链。
7. **启动/关闭**：`buildApp → listen → close`、SIGTERM 5 秒、端口占用、`PROXY_SOCKET`、后台任务全停、DB/日志 flush。
8. **query/params**：重复键取首值、`%2F/%20` 单次解码、`maxParamLength 4096`、`:file` 后缀拆分。
9. **依赖白名单**：`package.json.dependencies` 等于白名单；锁文件传递依赖锁定；运行镜像含生产 `node_modules`、不含前端 devDependencies。
10. **日志/观测**：`onResponse/onError` 下的 access log、499、`res.socket.bytesWritten` 等价字节数；`reply.hijack()` 后仍记录。

### 7.3 门禁改造顺序（判断）

1. **先修 gate:dev 基线**：给 `docs/reports/*.md` 补 frontmatter，格式化 `src/http/fastify/json-parser.js`，确认 `docs:check`/`format:check` 绿。
2. **第一批同时改依赖**：`Dockerfile` 增加 deps 阶段；改 4 个依赖冻结/零依赖测试为白名单；新增白名单测试。否则 `gate:test` 永远红。
3. **layer-check**：把 `src/composition/fastify-app.js` 登记为装配根；保持 `src/composition/` 私有 owner=`src/app.js`；迁移期保留 `RESPONSE_HELPERS`，最后一并删除。
4. **project-profile**：`riskPaths` 增加 `^src/http/`、`^src/composition/`。
5. **ESLint**：最后一批（删除旧 `server.js` 的 `node:http` 同时）加 `no-restricted-imports`；提前加会立刻失败。
6. **gate-steps/e2e/ui-check**：入口与 `/deck/api/auth/me` 不变则完全不动；改入口需同步 `e2e/playwright.config.ts:68-72`、`e2e/ui-check.config.ts:60-62`、`Dockerfile:140-144`。

### 7.4 分批迁移与测试顺序（每批结束 gate:dev 绿）

| 批次 | 代码 | 测试动作 | 退出条件 |
|---|---|---|---|
| 0 基线 | 无业务代码 | 补 frontmatter、格式化、依赖白名单测试、Docker prod deps | `gate:dev` 绿；`npm test` 依赖段绿 |
| 1 认证/基础 | auth、settings、logs、vm-metrics、health、错误/404/安全头 | 改 `http-response/error/access-token/runtime-logger`；新增错误/路由/鉴权契约 | 4 域真实端口测试绿；`gate:dev` 绿 |
| 2 核心管理 | resources、aggregates、subscriptions 管理、notifications、ai-admin | 复用 `handler-modules-api`/`notifications-api` 等；改 `handler-modules-p2b` 快照段 | 核心 CRUD/CSV/YAML 真实端口绿 |
| 3 体检/监控 | subscription/book-source/tvbox checks、monitor-services/hosts 管理 | 监控 6 个 in-process 改 inject；保留 monitor-hosts 真实端口 | 413/415/429/HEAD 绿 |
| 4 公开/静态 | subscriptions 公开、monitor 公开/短链、状态页、静态、`/deck` | 改 `conditional-request` 单测；保留公开真实端口 | ETag/304/HEAD/CORS 绿 |
| 5 AI 网关 | `/cc` 全协议 | 9 个 fake handler 改 inject；保留 `ai-gateway-http` 真实端口；补 SSE/abort | SSE/二进制/ASR/499 绿 |
| 6 MCP | `/mcp` 管理 + 网关 | 改 `mcp-p4-contract` 快照段；保留 `mcp-endpoints`/`mcp-p4-public-api` | SSE/JSON-RPC/405/Token 撤销绿 |
| 7 收尾 | 删旧 HTTP 层、route-registry、旧测试 | 改根门面/结构断言；删 `RESPONSE_HELPERS`；改文档/版本 3.0.0 | `gate:test` 全绿 + e2e |

## 8. 最重要的 5 个发现

1. 【事实】89 个真实端口文件 / 741 个用例是 3.0 的核心资产，但其中 4 个路由契约测试用静态解析锁死 **174 条路由的绝对顺序**；Fastify 无注册顺序，必须改成 `{method,path,auth}` 集合契约，否则会误删真实行为覆盖。
2. 【事实】只有约 19 个文件 / 307 个用例直接调 handler 或 fake req-res，主要是 AI 网关和监控；改为 `app.inject()` 的工作量远小于“335 个测试要重写”的直觉。
3. 【事实】依赖冻结比 HTTP 更早阻断：2 处 `dependencies === undefined`、2 处依赖/锁与 Docker 运行阶段冻结；不改这些测试和 `Dockerfile`，`gate:test` 无法启动。
4. 【事实】`gate:dev` 当前已是红的：`docs:check` 5 个 error（4 个报告缺 frontmatter + 1 个过期值）、`format:check` 1 个文件；3.0 第一批必须先恢复基线，否则所有批次都无法验收。
5. 【事实】e2e 对 SSE/流式 **0 覆盖**，对 404/304/HEAD 只有 3 个 spec 精确断言；Fastify 重写风险最高的 `/cc` SSE、`/mcp` GET SSE、公开订阅条件请求目前主要靠后端真实端口测试保护，3.0 必须补契约测试而不是削弱现有 e2e。
