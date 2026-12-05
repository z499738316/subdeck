---
status: archived
owner: dev
updated: 2026-12-05
canonical_for: []
supersedes: []
---

# 3.0-B6a 前端接入与入口切换报告（研发快照）

- 基线：`feat/fastify-3.0` / `e8ba851`（B0–B5b 已提交）；应用版本以 `package.json` 为准。
- 范围：Fastify 默认入口、公开订阅输出 12 条、契约生成/校验、数据目录策略、3.0 后台任务骨架、后端测试迁移；前端数据层与全部页面接入 `/api/v1`、前端单测/typecheck/build、`ui:check` 布局自检。
- 非范围/未完成：B7 旧层删除、生产发布、CSV 导出 UI 入口；e2e 49 spec 与视觉基线已在后续研发轮完成迁移并通过（见 §2）。

## 1. 结论

1. `server.js` 默认加载 `src/entry/fastify-entry.js`：`initDb()` → `buildApp()` → 内嵌 Sub-Store（可降级）→ `PROXY_SOCKET` → `listen` → 后台任务；默认分支不静态 import 旧 `src/db.js`/旧装配/旧路由。`SUB_DECK_LEGACY_HTTP === '1'` 时动态加载 `src/entry/legacy-entry.js`，若目标库含 3.0 `schema_migrations` 则固定文案 fail-fast。
2. `src/app.js` 只导出 `buildApp`；旧 `createApp` 保留在 `src/composition/app.js`，仅 legacy 入口动态加载。`buildApp` 增加 `failWithoutDb`（入口必须注入 3.0 db）。
3. 公开订阅输出由 `src/modules/b6a/public/*` 在根路径承接 12 条成功路径/13 形态（`/sub/:slug`、`/profile/:slug.yaml`、provider、rules 三后缀、replacerule/tocrule、tvbox 多仓/单仓/子源、booksource、opml/raw、`/sub/*.y(a)ml` 守卫）。ETag/304/HEAD/CORS/token 顺序/常量时间比较/404 纯文本与旧实现逐字节对齐；`/deck/sub/*` 仍 404；公开路由 `config.accessLog:true`，sink 写 3.0 `access_logs`（含 kind/slug/variant）。
4. 契约：修正 MCP servers/aggregations 列表/详情、AI chat 200、profile download `text/yaml` 的 schema 引用；生成器新增 `API_PATHS`/`API_OPERATIONS`（157 操作）并保持两次生成逐字节一致；新增 `npm run contract:check` 并进入 `gate:dev`（生成物比对 + 前端调用路径归属 + 脱敏扫描）。
5. 数据目录策略（06 裁决 2）：运行时 `initDb` 允许显式 `/data`（容器标准，`allowDataRoot`）；迁移/备份/恢复 CLI 默认仍禁止 `/data`，需 `--allow-data-root`；系统目录与仓库 `data/` 始终禁止。
6. 后台任务：`src/modules/b6a/tasks.js` 提供 13 项任务 + stop/stopAll（资源同步、两类版本保留、订阅/书源/TVBox 体检、主机采样与短链清理、服务监控调度/心跳保留、MCP 巡检、聚合到期（含审计）、节假日、日志保留）。通知派发由 `src/modules/b6a/notifications.js` 接管：3.0 渠道解密 + 事件去重 + 投递记录 + AI 网关批量报错阈值（5 次/10 分钟、30 分钟冷却），测试环境全部 stub。
7. 关闭：停全部定时器 → `app.close()`（含 MCP SSE/services dispose）→ 关代理 socket → 停内嵌 Sub-Store → flush 通知/VM → 关库 → `exit(0)`，5 秒兜底。
8. 前端数据层：唯一出口 `web/src/lib/api/client.ts`（`apiBase()` = `BASE_URL` + 版本前缀、`apiPath(op)` 走 `API_OPERATIONS`、严格查询序列化、同源 CSRF、30s 超时、`requestFile` 文件名安全化、ETag/If-Match、401 统一处理）；单一 `ApiError`（`code/message/fieldErrors[{path,message}]/requestId/details/retryAfterSeconds`）；query key 工厂 + `invalidateByResource`。
9. 页面：auth/resources/aggregates/subscriptions/notifications/checks/settings/mcp/monitor/logs/AI 全部改读 `{data}`/`{data,pagination}`/`meta`；订阅用不可变 `sub_` ID；聚合链接由服务端 `POST /aggregates/:id/links` 生成、Profile 下载前 `prepare-links`；MCP 内置项移入 `meta.builtin`、Token 明文只一次性显示；监控删除 `confirmName` query、token/target 走 POST reveal；日志 camelCase + page/pageSize；AI chat 顶层响应。
10. 删除：手写 `api-types`、`sanitize`、`secret-vault`、4 套错误解析、旧响应别名/双形状、前端 URL/token 拼装、`one-time-link-store`、旧主题键迁移、死方法。

## 2. 测试与验证

- 公开订阅：`test/public-subscriptions-contract.test.js`、`test/public-subscriptions-parity.test.js`（旧基线 worktree 逐字节对比）全绿；provider/tvbox/slug/缓存矩阵定向通过。
- 入口/生命周期：`test/server-entry-behavior.test.js`、`test/background-tasks.test.js`、4 个路由快照（routeManifest 集合）通过。
- 迁移口径：旧 `/api` 实端口测试按域迁移/删除并在 03-dev 记录映射；旧 HTTP 纯单元测试保留到 B7。
- 前端：`npm run typecheck`、`npm run build:web`、`npm run test:web`（170 文件/1719 用例）、`npm run contract:check`、`npm run gate:dev` 全绿；`ui:check` 36 组合 0 违规；真实临时实例 21 条路由 smoke 无页面异常（Sub-Store 未启动时订阅列表 503 为预期）。
- e2e：49 spec/468 用例全部迁移到 `/api/v1` 新契约并跑通 `npm run e2e:sharded`；公开/协议用例（`/cc`、`/mcp`、公开订阅、`/i`、`/status-page`、`/host/report`）路径与断言保持；12 张视觉锚点（8+4）sha256 不变，无 `--update-snapshots`；109 个参数化视觉用例全绿。e2e harness 增加临时 `secret.key`、随机 XFF + `PROXY_SECRET` 限流隔离、`kind=substore` 夹具 SQLite 播种（不启动订阅引擎）。
- 迁移中修正的前端契约缺陷：资源/聚合保存请求体不再携带 `revision`/`force`/`rulePolicies`（3.0 走 ETag/If-Match、严格 schema 拒绝额外字段）；来源同步不再发送 `revision` 且按 `{data:{changed}}` 读结果；订阅保存后收敛到 `#/subscriptions/<sub_...>` 并移除一次性链接面板。

## 3. B7 输入

- 旧 HTTP 层：`src/http/{server,routes,router,response,static,body}.js`、`src/composition/app.js`、旧 `src/*.js` 门面；仅在 `SUB_DECK_LEGACY_HTTP=1` 可达。
- 回退边界：仅配套 2.10.2 数据/备份；3.0 库 fail-fast。
- 公开订阅新实现位于 `src/modules/b6a/public/`，旧实现 `src/modules/subscriptions/public-*.js` 保留供 parity 对比后再删。
- e2e 已全部迁移并跑通；限流器桶键已在 B6a 返工加入 HTTP 方法（同 URL 的 GET 与写方法独立计数，31 次 GET 不再挤占写额度），e2e 的随机 XFF + `PROXY_SECRET` 继续用于测试隔离；`kind=substore` 聚合在无订阅引擎时无法经 API 创建，e2e 用临时库 SQLite 播种夹具。
- `kind=substore` e2e 夹具登记（B7 输入）：无订阅引擎时直接写临时 `DATA_DIR` SQLite（仅测试库、唯一前缀、`busy_timeout`、`afterAll` 经 API 删除）；B7 恢复经 API 创建或注入订阅引擎。脚本、离线包等既有遗留保留。
- 契约 schema 名称冲突：`SubscriptionDetailResponse`、`SubscriptionOverviewResponse` 由 B3c 与 B3b 重复注册，OpenAPI 生成物取了 B3c 形状，但 `/subscriptions/{id}`、`/subscriptions/overview` 运行时返回 B3b 形状；前端已用生成组件类型组合本地包裹（`SubscriptionDetailEnvelope`/`SubscriptionEngineEnvelope`）适配，B7 前应重命名后端 schema。
- 3.0 空库不生成 `secret.key`：MCP/通知等加密写入返回 503；`ui:check` 临时目录在启动前写入 32 字节 key。新装流程仍待产品/入口决定。

## 4. 本轮返工（AC-10 文档与回退夹具）

- AC-06 监控/通知、限流方法分桶、公开错误与前端契约、SSRF、Sub-Store env 等修复由并行 worker 完成，结果见 `03-dev.md`；本报告不重复其测试数字。
- AC-10 文档事实：`docs/architecture.md` 已删除“`server.js` 未切换 / 旧 HTTP/旧 DB 承担生产读写 / 旧 `src/infra/background-tasks.js` + `startApplication` 注入”，改为默认 Fastify、`/api/v1` 管理 API、`src/modules/b6a/tasks.js` 唯一任务注册点（14 项入口）与 B6a 关闭顺序；`README.md` 删除“生产入口仍是 2.x 旧 HTTP”，本地运行改为仓库外 `DATA_DIR`（3.0 `initDb` 拒绝仓库 `data/`，容器为 `/data`）；管理路径旧 `/api/hosts|monitors/*` 已改为 `/api/v1/*` 并注明旧路径 404。
- `.testdata` 2.10.2 回退夹具：由 `test/fixtures/2.10.2/seed.mjs` 的 `createFixture()` 生成合成库，再执行 `node tools/fixture-snapshot.mjs --source <fixture-source.db> --out .testdata`（源快照使用独立文件名，避免 audit 把 source 与输出 `subdeck.db` 混为同一文件）；输出 41 表、`manifest.json` 自检通过（tool 1.6.0 / masking 2026-12-03.1、`scan_hits=0`、`equality_hits=0`），目录 700、文件 600，`.testdata` 仍被 gitignore。**这是仓库合成 2.10.2 夹具，不是生产数据分布。**
- 夹具生成适配：`fixture-snapshot` 的严格哨兵白名单不含 `host-token`/`monitor-target`/`monitor-summary`，且 `host_install_links.id_hash` 不在 `HASH_COLUMNS`，合成源中这些值会触发自检；临时源（/tmp）已清空对应密文/哈希并列 `host_install_links` 空行，未修改仓库 seed 或工具。工具侧缺口留 B7 处理。
- 合成夹具的 `tools/fixture-audit.mjs`：`structure`/`manifest`/`permissions`/`gitignore`/`ciphertext`/`raw_content`/`json_columns`/`settings_values`/`ai_endpoints` 通过；`preserved_columns`/`key_names`/`fixture_shapes` 按生产分布口径报 14/4/2 项，属合成 seed 与生产审计白名单的差异。该夹具只用于 2.10.2 回退 smoke，不作为部署脱敏门禁。
- 回退 smoke（临时副本，不写 `.testdata` 原件）：`SUB_DECK_LEGACY_HTTP=1` + 2.10.2 夹具副本启动旧入口；`GET /health` 200、`POST /api/auth/login` 200 + `Set-Cookie`、`GET /api/auth/me` 200 旧形状、`GET /api/v1/auth/me` 404；SIGTERM 退出码 0、端口释放、临时目录删除。
- `test/fixture-instance.test.js`：2.10.2 夹具无 `schema_migrations`，3.0 默认入口按设计 fail-fast（`DATABASE_NOT_EMPTY_UNMIGRATED`）；因此 2.10.2 夹具分支使用 `SUB_DECK_LEGACY_HTTP=1` 回退入口并断言旧 `/api` 形状，未来 3.0 夹具分支继续断言 `/api/v1`。`.testdata` 存在时该用例不再 skip。

## 5. 本轮返工（B6a-AC-03 前端写路径 422）

- 资源启停/待处理停用：`web/src/pages/resources/list/use-resource-mutations.ts` 不再只发 `{enabled}`；新增 `resource-write-payloads.ts` 从页面 `ResourceSummary` 合并 `name/kind/slug` 等摘要字段与 `enabled` 组成 strict schema 合法 body，`content/ai/tvbox` 由服务端按现有值合并（避免列表摘要缺 `content` 时误清空），修订号仍只走 If-Match。04 F5 的 422 消失。
- AI 助手“保存修改”：`use-ai-actions.ts` 发送必填 `name` + `content`；提案缺 `name`/`revision` 时读取一次资源详情补齐，409/412 都提示刷新后重新生成提案。04 F6 的 422 消失。
- AI 助手“新建资源”：`ai-model.ts` 的 `createPayload` 删除 2.x `accessToken`/`origin` 字段，AI 来源由服务端审计记录；04 F7 的 422 消失。
- 同类缺陷：资源页订阅卡的启停/删除误用 `item.name` 而非 3.0 不可变 `item.id`（旧名称路由已删除）；已改为 id，并用 `id ≠ name` 的夹具覆盖，避免再次被同名夹具掩盖。
- 真实写路径证据：新增 `test/b6a-frontend-write-paths.test.js`，用默认 Fastify 组合 + 临时 `DATA_DIR` 真实 inject：AI 新建 201、资源启停 PUT 200 且内容保留、AI 保存修改 200；旧 `accessToken`/`origin` body 仍被 strict schema 422。`e2e/layout/ui-polish.spec.ts` 在真实 `server.js` 端口上断言启停 PUT body 含必填 `name` 且 PUT 200 后开关落到停用态（aria-checked=false）。

## 6. 本轮返工（04 F8/F9 资源新建与通知渠道编辑 422）

- 资源新建：`new-resource-schema.ts` 的 `buildCreateInput` 不再对非规则类型发送 `ruleType: ''`（strict schema 枚举不接受空串），`ruleType` 只对 `rules` 发送，`behavior/format` 只对代理规则发送；OPML 新建改为空内容（前端原模板 `feeds: []` 会被服务端判为「订阅清单至少需要 1 个 feed」，修复 F8 后仍会 422）。04 F8 的 422 消失。
- 来源导入预览：`use-create-resource.ts` 的 `POST /resources/import` body 同样只在 `rules` 时发送 `ruleType`；空串规则子类型不再出现。
- 通知渠道编辑：`notify-model.ts` 的 `buildChannelPayload` 删除 `editingId` 参数与 `payload.id`，创建/更新 body 不再带 `id`（id 只走路径）；`use-channel-dialog.ts` 的草稿测试仍单独补 `id` 作为审计目标。04 F9 的 422 消失。
- 真实写路径证据：`test/b6a-frontend-write-paths.test.js` 新增 TVBox/书源/OPML/通用真实 POST 201、导入预览真实 POST 200（空 `ruleType` 回归 422）、通知渠道无 id 真实 PUT 200（带 id 回归 422）；`e2e/flows/core-flows.spec.ts` 新增 F11 浏览器级 TVBox 新建 201 与已保存渠道编辑 200。
- 同类排查：其余资源/聚合/订阅/AI/MCP/监控/设置写路径逐项核对，未再发现 `id` 进 body、`revision/force` 进 body、旧 `accessToken/origin`、空枚举等 strict schema 冲突。
- F10（0 模型 AI 资源启停 422）按 04 结论保留为 2.x 同源既有问题，不在本轮修复范围；已记录在 `03-dev.md` 已知风险。

## 7. 本轮收尾（F8 同源：AI 助手新建非规则资源）

- 排查同类空枚举写路径时发现：AI 工具对非规则提案返回 `ruleType: ''`（`src/modules/ai-tools/tools/admin.js`、`src/modules/ai-assistant/result.js`），`ai-model.ts` 的 `createPayload` 原样透传，会让「创建资源 / 新建配置」对 TVBox/书源/OPML/通用资源触发与 F8 相同的 `body.ruleType` 422。
- 修复：`createPayload` 只为 `kind==='rules'` 且 `ruleType` 非空时发送 `ruleType`；`behavior/format` 只为代理规则发送。REST 资源新建/导入（F8）逻辑不变。
- 证据：`web/src/pages/ai/ai-cards.test.tsx` 新增两条「空 `ruleType` 不进 body」断言；`test/b6a-frontend-write-paths.test.js` 新增 AI 非规则资源真实 POST 201 + 空 `ruleType` 回归 422；全部命令结果见 `03-dev.md`。

