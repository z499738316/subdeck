---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0 后端 HTTP 契约审计与统一 API 设计建议

- 日期：2026-12-04
- 范围：分支 `feat/fastify-3.0` / `9652e8e`，只读审计；不修改源码
- 关联：`docs/reports/rewrite-3.0/fastify-3.0-rewrite-plan.md`
- 记号：`【事实】` 为代码/文档可直接验证；`【判断】` 为审计结论或设计建议。路由锚点统一为「注册文件:行」，handler 符号随行给出实现模块。

## 1. 结论摘要

【事实】现有 HTTP 面由三层组成：`/api` 绝对路由表 **174 条**（161 条需 Cookie 会话、13 条 `auth:false`），`/cc` AI 协议面约 19 类路径，`/mcp` 协议面 3 条路径；另有 12 条公开订阅正则、`/i`、`/status-page`、`/health`、主机上报与采集器产物。`/api` 之外的路由不是「管理 API 的内部实现」，其中多条是设备/第三方客户端已配置的外部契约。

【判断】3.0 可以整体重写 `/api` 的 URL、错误体、分页与响应包裹；但 `/cc`、`/mcp`、12 条公开订阅路径、`/api/host/report`、`/api/host/agent/*`、`/i`、`/status-page`、`/health` 必须按协议契约冻结。内部 API 的最大问题不是单条路由，而是四套错误体、三种分页、GET 副作用、布尔/查询参数语义分裂，以及 Fastify 迁移中「鉴权晚于读 body」的默认生命周期陷阱。

## 2. 入口与分发（事实）

`server.js:39-40` 创建 `http.createServer(app.handleRequest)`；`src/composition/app.js:154-185` 装配 handler、AI 网关、MCP 网关、公开订阅与状态页。`src/http/server.js:74-125` 按固定顺序分发：

1. `/health`（`server.js:76-79`，GET/HEAD 200，其他方法 405 + `Allow`，`server.js:8-22`）。
2. `/deck` 前缀（`server.js:81-89`）：`/deck/api*` 去前缀后进入 API，`/deck/status-page*`、`/deck/i*` 与根路径同实现，其余静态。
3. `/cc*`（`server.js:91-93`）、`/mcp*`（`95-98`）、`/status-page*`（`100-103`）、`/i*`（`105-108`）。
4. 公开订阅：仅 GET/HEAD 进入 `subscriptionsPublicRoutes.handlePublic`（`110-114`）。
5. `/api*`（`116-119`）、静态（`121-123`）、纯文本 404（`124`）。

【事实】`/api` 调度是线性扫描 + method 全等 + 字符串/正则匹配（`src/http/router.js:7-29`）；命中后先鉴权再调用 handler（`router.js:19-26`），未命中统一 `404 {error:{message:'接口不存在'}}`（`router.js:30`）。路由顺序被声明为公开契约（`src/http/routes/index.js:22-25`、各域文件头注释），并有 174 条快照测试锁定（`test/handler-modules-contract.test.js:83,357`）。

【判断】这个「顺序即契约」是线性扫描器的自束缚。Fastify 的静态/参数路由优先级由框架保证，3.0 应改为「路由集合契约」，不再锁定注册顺序；但仍需用契约测试锁定 method/path/auth/响应。

## 3. 全量路由清单

### 3.1 `/api` 174 条（按域）

记法：`METHOD path (f:注册行, handler)`；未标 `[公开]` 均为 `auth:true`。路径参数用 `:id` 表示；实际正则见括号说明。

**auth（4）** `src/http/routes/auth.js`；handler `src/modules/auth/handlers.js`
`POST /api/auth/setup` (f:6,[公开]) · `POST /api/auth/login` (f:7,[公开]) · `POST /api/auth/logout` (f:8,[公开]) · `GET /api/auth/me` (f:9,[公开])

**resources（25）** `resources-core.js`、`resource-versions.js`、`resource-tvbox-templates.js`；handler `src/modules/resources/{crud,versions,ai,tvbox-templates,rule-format-preview}.js`
`GET /api/resources` (f:6) · `GET /api/resources/validation` (f:12) · `POST /api/resources` (f:18) · `POST /api/resources/import` (f:24) · `GET /api/rule-formats/preview` (f:30)
`GET /api/resources/:id/versions/diff` (f:9) · `GET /api/resources/:id/versions` (f:10) · `POST /api/resources/:id/versions/:versionId/restore` (f:11) · `POST /api/resources/:id/sync` (f:12) · `GET /api/resources/:id/ai-key` (f:13) · `GET|PUT /api/resources/:id/ai-budget` (f:14,15) · `GET|POST /api/resources/:id/ai-upstream-keys` (f:16,17) · `PUT|DELETE /api/resources/:id/ai-upstream-keys/:keyId` (f:18,19) · `PUT /api/resources/:id/ai-upstream-keys/order` (f:20) · `POST /api/resources/:id/ai-upstream-keys/:keyId/test` (f:21)
`GET|PUT|DELETE /api/resources/:id` (f:28,29,30) · `POST /api/resources/:id/duplicate` (f:31) · `GET /api/resources/:id/availability` (f:36)
`PUT /api/resources/:id/tvbox-templates` (f:6) · `POST /api/resources/:id/tvbox-templates/preview` (f:12)
（前三条版本路由用 `([^/]+)` 匹配非数字 ID，由服务层 400；其余资源路由 `(\d+)`。）

**mcp 管理面（39）** `src/http/routes/mcp.js`；handler `src/modules/mcp/{servers,aggregations,tools,tokens,export,test-call}.js`
`GET|POST /api/mcp/servers` (f:23,24) · `GET /api/mcp/export` (f:25) · `GET /api/mcp/public-url` (f:26) · `GET|PUT /api/mcp/servers/:id/tools` (f:27,28) · `GET|POST /api/mcp/servers/:id/tokens` (f:29,30) · `GET|PUT|DELETE /api/mcp/servers/:id` (f:31-33) · `POST /api/mcp/servers/:id/check` (f:34) · `POST /api/mcp/servers/:id/test-call` (f:36)
`GET|POST /api/mcp/aggregations` (f:58,59) · `GET|PUT /api/mcp/aggregations/:id/tools` (f:60,61) · `GET|POST /api/mcp/aggregations/:id/tokens` (f:62,63) · `POST /api/mcp/aggregations/:id/check` (f:64) · `POST /api/mcp/aggregations/:id/servers` (f:65) · `PUT|DELETE /api/mcp/aggregations/:id/servers/:sid` (f:66,71) · `POST /api/mcp/aggregations/:id/servers/:sid/check` (f:76) · `GET|PUT|DELETE /api/mcp/aggregations/:id` (f:81-83)
`GET|PUT /api/mcp/tools` (f:101,102) · `POST /api/mcp/tools/reset` (f:103) · `GET /api/mcp/profiles` (f:104) · `GET|POST /api/mcp/tokens` (f:105,106) · `GET /api/mcp/tokens/preview` (f:107) · `GET /api/mcp/tokens/:id/tools` (f:108) · `POST /api/mcp/tokens/:id/rotate` (f:109) · `POST /api/mcp/tokens/:id/revoke` (f:110) · `DELETE /api/mcp/tokens/:id` (f:111) · `GET /api/mcp/preview` (f:112)

**hosts（19）** `hosts.js`、`host-access.js`、`hosts-public.js`；handler `src/modules/monitor-hosts/handlers.js`
管理 7：`GET|POST /api/hosts` (f:10,11) · `POST /api/hosts/:id/rotate` (f:12) · `POST /api/hosts/:id/token` (f:13) · `POST /api/hosts/:id/install-command` (f:14) · `PUT|DELETE /api/hosts/:id` (f:19,20)
接入 3：`POST /api/hosts/:id/install-link` (f:11) · `GET /api/hosts/:id/install-script` (f:16) · `GET /api/hosts/:id/offline-package` (f:21)
公开 9：`POST /api/host/report` (hosts-public.js:15,[公开]) · `GET|PUT|PATCH|DELETE|OPTIONS|HEAD /api/host/report` 六条 405 别名 (f:16-21,[公开]) · `GET|HEAD /api/host/agent/:version/(install.sh|SHA256SUMS|linux-amd64|linux-arm64)` (f:22,23,[公开])

**monitors（13）与 metrics（2）** `monitors.js`、`metrics.js`；handler `src/modules/monitor-services/handlers.js`、`src/modules/vm-metrics/handlers.js`
`GET|POST /api/monitors` (f:11,12) · `GET|PUT /api/monitors/status-page` (f:13,14) · `POST /api/monitors/status-page/token` (f:15) · `POST /api/monitors/status-page/rotate-token` (f:16) · `POST /api/monitors/status-page/reset-slug` (f:21) · `POST /api/monitors/:id/pause|resume|target` (f:26-28) · `GET|PUT|DELETE /api/monitors/:id` (f:29-31)
`GET /api/hosts/:id/metrics` (metrics.js:11) · `GET /api/monitors/:id/metrics` (metrics.js:12)

**aggregates（15）** `aggregates.js`；handler `src/modules/aggregates/{crud,profile,ai-budget}.js`
`GET|POST /api/aggregates` (f:8,9) · `POST /api/aggregates/preview` (f:10) · `GET|PUT|DELETE /api/aggregates/:id` (f:11,47,53) · `GET /api/aggregates/:id/profile/preview|download|versions|versions/diff` (f:12,17,22,27) · `POST /api/aggregates/:id/profile/versions/:vid/restore` (f:32) · `GET|PUT /api/aggregates/:id/ai-budget` (f:37,42) · `PATCH /api/aggregates/:id/enabled` (f:48) · `DELETE /api/aggregates/:id/content-cache` (f:64)

**subscriptions（9）** `subscriptions.js`；handler `src/modules/subscriptions/{crud,link}.js`
`GET /api/substore/overview` (f:6) · `GET|POST /api/substore/subscriptions` (f:12,18) · `POST /api/substore/subscriptions/preview` (f:24) · `POST /api/substore/subscriptions/:name/link` (f:30，`:name` 为 `(.+)` 可跨 `/`) · `PATCH /api/substore/subscriptions/:name/enabled` (f:36) · `GET|PUT|DELETE /api/substore/subscriptions/:name` (f:42,48,54)

**体检域（20）** `subscription-checks.js`、`book-source-checks.js`、`tvbox-checks.js`
`GET /api/subscription-checks` (f:6) · `POST /api/subscription-checks/run-all` (f:12) · `GET /api/subscription-checks/run/:id` (f:18) · `POST /api/subscription-checks/:name/run` (f:24) · `GET /api/subscription-checks/:name` (f:30)
`GET /api/book-source-checks` (f:8) · `GET .../estimate` (f:13) · `GET .../aggregate-preview` (f:18) · `GET|POST .../runs` (f:23,28) · `GET .../runs/:id/export` (f:33) · `GET .../runs/:id` (f:38) · `POST .../runs/:id/cancel` (f:43) · `POST .../:hash/check` (f:48) · `GET .../:hash` (f:53)
`GET /api/tvbox-checks/summary` (f:6) · `GET|POST /api/tvbox-checks/runs` (f:12,18) · `POST .../runs/:id/cancel` (f:24) · `GET .../runs/:id` (f:30)

**notifications（8）** `notifications.js`；handler `src/modules/notifications/handlers.js`
`GET|POST /api/notification-channels` (f:6,12) · `POST /api/notification-channels/test` (f:18) · `POST /api/notification-channels/:id/test` (f:24) · `PATCH /api/notification-channels/:id/enabled` (f:30) · `PUT|DELETE /api/notification-channels/:id` (f:36,42) · `GET /api/notification-deliveries` (f:48)

**settings / ai-admin / previews / logs（20）**
`GET|PUT /api/settings` (settings.js:6,18) · `GET /api/settings/ai-key` (f:12)
`GET|PUT /api/settings/ai-holidays` (ai-admin.js:19,20) · `POST .../reset|refresh` (f:21,22) · `PUT .../source` (f:23) · `DELETE .../cache` (f:24) · `POST /api/ai/pricing/preview` (f:25) · `POST /api/settings/ai/test` (f:26) · `PUT /api/settings/password` (f:27) · `POST /api/ai/chat` (f:28)
`POST /api/tvbox/preview` (previews.js:6) · `POST /api/ai/models/test|fetch` (f:12,13) · `GET /api/ai/usage` (f:14)
`GET /api/stats/traffic` (logs.js:6) · `GET /api/logs/access|audit` (f:12,13)

### 3.2 统计

| 域 | 条数 | auth:false | 备注 |
| --- | ---: | ---: | --- |
| auth | 4 | 4 | setup/login/logout/me |
| resources | 25 | 0 | 含版本、上游密钥、TVBox 模板 |
| mcp 管理 | 39 | 0 | 13 server + 14 aggregation + 12 tool/token/export |
| hosts | 19 | 9 | 7 管理 + 3 接入 + 9 公开 |
| monitors + metrics | 15 | 0 | 服务监控 + VM 指标 |
| aggregates | 15 | 0 | |
| subscriptions | 9 | 0 | |
| 体检（subscription/book-source/tvbox） | 20 | 0 | |
| notifications | 8 | 0 | |
| settings/ai-admin/previews/logs | 20 | 0 | |
| **合计** | **174** | **13** | GET 69 / POST 61 / PUT 23 / PATCH 4 / DELETE 14 / OPTIONS 1 / HEAD 2 |

### 3.3 `/api` 之外的外部路径（事实）

| 面 | 路径/方法 | 实现 |
| --- | --- | --- |
| AI 网关 | `OPTIONS /cc/<slug>/*`；`GET/HEAD /cc/<slug>`、`/v1/models`、`/v1/models/<model>`；`GET/HEAD /cc/<slug>/api/hello`；`POST /v1/messages`、`/v1/messages/count_tokens`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`、`/v1/embeddings`、`/v1/rerank`、`/v1/audio/speech`、`/v1/audio/transcriptions`、`/v1/images/generations`、`/v1/moderations`、`/v1/videos`；`GET /v1/videos/:id`、`/v1/videos/:id/content` | `src/modules/ai-gateway/public/dispatch.js:263-311`、`routes.js:152-164,301-316` |
| MCP 网关 | `GET /mcp`（SSE）、`POST /mcp`（JSON-RPC）、`/mcp/s/<slug>`、`/mcp/g/<slug>`；其他方法 405 | `src/modules/mcp/gateway/index.js:177-204`、`paths.js:10-17` |
| 公开订阅 | 12 条匹配：`/sub/:slug`、`/profile/:slug.yaml`、`/profile/:slug/rule/:key.list`、`/rules/proxy/:slug.list`、`/rules/proxy/:slug` + `.sing-box.json`/`.adguard.txt`（后两者共用一个正则）、`/rules/replacerule/:slug.json`、`/rules/tocrule/:slug.json`、`/tvbox/:slug.json`、`/tvbox/:slug/source/:key.json`、`/booksource/:slug.json`、`/opml/:slug.xml`、`/raw/:slug.txt`；另有 `/sub/*.y(a)ml` 无条件 404 守卫 | `src/modules/subscriptions/public-routes.js:57-147` |
| 状态页 | `GET/HEAD /status-page/<slug>`，其他方法 404 | `src/modules/monitor-services/public-status-page.js:212-232` |
| 一次性短链 | `GET /i/<id>`（30 分钟、一次性），其他方法 405 | `src/modules/monitor-hosts/handlers.js:354-386`、`install-link.js:18-20` |
| 主机上报/产物 | `POST /api/host/report`；`GET/HEAD /api/host/agent/<x.y.z>/*` | `hosts-public.js:15-23`、`agent-assets.js` |
| 健康检查 | `GET/HEAD /health` | `src/http/server.js:8-22` |
| 静态 | `GET/HEAD /`、`/deck/*`、`/assets/*` 等 `public/` 文件；排除 `/agent/**` | `src/http/static.js:41-86` |

## 4. 不一致与坏味道（逐项证据）

### 4.1 路径命名

【事实】
- 动词化路径普遍存在：`POST /api/hosts/:id/rotate`（hosts.js:12）、`POST /api/mcp/tokens/:id/revoke` 与 `DELETE /api/mcp/tokens/:id` 同 handler（mcp.js:110-111）、`POST /api/monitors/:id/pause|resume`（monitors.js:26-27）、`POST /api/subscription-checks/run-all`（subscription-checks.js:12-17）、`POST /api/book-source-checks/runs/:id/cancel`（book-source-checks.js:43-47）。
- 单复数混用：公开主机面是单数 `/api/host/report`、`/api/host/agent/*`（hosts-public.js:15,22），管理面是复数 `/api/hosts`（hosts.js:10）；`/api/mcp/public-url`（mcp.js:26）、`/api/mcp/preview`（112）没有复数/资源层级。
- 品牌名混入：`/api/substore/...`（subscriptions.js:6-58）与 `/api/subscription-checks`（subscription-checks.js）描述同一类对象。
- 路径段本身均为小写/kebab（未发现 camelCase 或 snake_case 路径段）；不一致集中在查询参数（§4.4）。一级前缀按域混用：`/api/<domain>`、`/api/substore`、`/api/settings/ai-holidays`、`/api/ai/*`。
- 路径参数规则不统一：资源详情的 `(\d+)`（resource-versions.js:28-30）与版本路由的 `([^/]+)`（9-11）；订阅名用 `(.+)` 可跨 `/`（subscriptions.js:30-58）；公开 slug 用 `[A-Za-z0-9._-]+`（public-routes.js:61-133）。【判断】`(.+)` 会让 `/api/substore/subscriptions/a/b` 被当成名称，Fastify 必须改用通配或 ID，否则路由歧义/编码穿越。
- 重复读接口：`GET /api/mcp/tokens/preview`（mcp.js:107）与 `GET /api/mcp/preview`（112）同 handler。
- 死路由：`PUT /api/resources/:id/ai-budget` 注册后永远 400（resource-versions.js:15；`src/modules/resources/ai.js:154-162` 返回 `ai_resource_budget_disabled`）。
- 变更历史约束：路由只能追加不能重排（routes/index.js:22-25），导致同一资源的路由分散在多个文件/表尾（如 host-access 追加在 aggregates 之后，host-access.js:1-6、index.js:49-54）。

### 4.2 鉴权语义

【事实】
- `auth:false` 共 13 条：4 条 auth（auth.js:6-9）+ 9 条 host 公开（hosts-public.js:15-23）。其中 `/api/auth/logout` 也公开，但 destroy 依赖 Cookie。
- 公开但靠 handler 内 token 的：`/cc`（四种凭据，`dispatch.js:131-141`、`validate.js:184-198`）、`/mcp`（仅 `Authorization: Bearer`，`token-store/auth.js:6-21`）、公开订阅（`?token` → `X-Access-Token` → `X-Token`，`public-access.js:12-14`）、状态页（`?token` → `X-Access-Token`，`public-status-page.js:172-179`）、主机上报（`Bearer hk_`，`monitor-hosts/report.js:31-46`）。
- token 组合语义不同：`/cc` 收集全部候选并任一匹配（`dispatch.js:134-135`）；公开订阅只取第一个非空候选再单次比较（`public-access.js:13,19-21`）。同一请求「query 错 + header 对」在 `/cc` 通过、在公开订阅失败。
- `auth:true` 的检查在 handler 之前、读 body 之前（router.js:4,19-26）；这是现有安全属性（未登录请求不消费 8MB body）。Fastify 的 `preHandler` 在 body 解析之后执行（见 §6.1 PoC），直接映射会退化。
- CORS/OPTIONS：只有 `/cc` 有 OPTIONS 204 与 CORS（`dispatch.js:266-271`、`ai-gateway/constants.js:113-120`）；公开内容只在 200/304 带 `Access-Control-Allow-Origin: *`（`public-content.js:18`），没有 OPTIONS 预检、没有 `Vary`；`/api` 无 CORS。浏览器跨域调用公开订阅时预检会落到 404。
- Cookie：`HttpOnly; SameSite=Lax; Path=/`，HTTPS 时 `Secure`（`src/modules/auth/session.js:36-47`）；没有 CSRF token，也没有 `Origin` 校验。当前依赖 SameSite=Lax 阻止跨站 POST；但存在 GET 副作用（§4.6）。
- 密钥读取走 GET：`GET /api/settings/ai-key`（settings.js:12-17）、`GET /api/resources/:id/ai-key`（resource-versions.js:13；实现 ai.js:103-123）。靠 `Cache-Control: no-store` 与审计兜底，但 URL 可被浏览器/代理历史记录。

### 4.3 错误体与状态码

【事实】至少四套错误协议：
1. 管理 API：`sendError` → `{error:{message, ...extra}}`（`src/http/response.js:24-25`、`src/http/fastify/errors.js:27-32`）。`extra` 可带 `code`、`errors`、`warnings`、`fieldErrors`、`errorDetails`、`field/index/length`，甚至完整 `resource`/`aggregate` 快照（`resources/crud.js:232-237,243-245`、`aggregates/crud.js:124-126,282-284`）。
2. 公开订阅/`/i`/静态：纯文本 `Not Found`/`Unsupported Format` 等（`public-content.js:184,242`、`monitor-hosts/handlers.js:357,363`、`server.js:43,124`）。
3. 状态页：HTML 404（`public-status-page.js:27-30,158-160`）。
4. 协议面：MCP JSON-RPC `{jsonrpc,error:{code,message,data.error_code}}`（`mcp/gateway/rpc.js:8-13`）；`/cc` Anthropic `{type:'error',error}` 或 OpenAI `{error:{message,type,param,code}}`（`ai-gateway/errors.js:60-95,123-152`）；解析错误在 MCP 反而返回 HTTP 200（`gateway/index.js:149-155`）。

【事实】状态码语义漂移：
- `405` 仅 `/health`、`/api/host/report`、`/cc`、`/mcp`、`/i`；`/api` 命中路径但方法不对一律 `404`（router.js:8,30），Fastify 默认同样是 404（§6.1 PoC）。
- `409` 同时表示「已初始化」（auth/handlers.js:29）、「修订冲突」（resources/crud.js:243）、「监控名称重复」（monitor-services/handlers.js:48）、「改目标需确认」（monitor-services/handlers.js:163-165）。
- `422` 从未发送，但 OpenAI 错误映射把它归入 `invalid_request_error`（errors.js:99-105）。
- `404` 在公开面承担「未授权」语义（`public-access.js:16-22`、`public-content.js:177-185`），这是正确的防枚举设计，但与 API 的 401/403 语义不同。
- 删除统一 200 `{ok:true}`（resources/crud.js:195、monitor-hosts/handlers.js:216），没有 204。

### 4.4 查询参数解析

【事实】65 处 `query.get()` 依赖 `URLSearchParams`（如 `logs/handlers.js:9-42`、`book-source-checks/handlers.js:36-76`、`resources/versions.js:30-40`）；Fastify 自定义 parser 已选择「重复键取第一个」（`src/http/fastify/query-parser.js:5-19`），但 handler 需从 `.get()` 改为属性访问。

- 布尔：`queryFlag` 只认 `1/true/yes`（`src/shared/query-flag.js:2-5`）；日志 `stream` 注释只认 `'1'`（logs/handlers.js:35）；TVBox 只认 `format=single` 小写（public-tvbox.js:14）；请求体布尔则分三派：严格布尔（monitor-services/handlers.js:64-67,148-153；notifications/handlers.js:99-101）、`Boolean()` 强转（monitor-services/handlers.js:302-304；aggregates/crud.js:226）、默认取反切换（aggregates/crud.js:226）。
- 数值：`Number(x)||默认值` 把 `0`/`NaN` 当缺省（book-source-checks/handlers.js:43,51-52,76；notifications/core/deliveries.js:51）；版本分页则显式拒绝非法值（`versions/core/list.js:34-40`）。
- 数组：HTTP 层重复键只取第一个，但 `parseIdList` 仍保留数组分支并支持逗号列表（book-source-checks/handlers.js:28-34）；数组分支实际不可达。
- 空串：`status`/`kind` 等用 `|| 'all'`/`|| ''` 吞掉空串，无法区分「未传」与「显式空」（logs/handlers.js:30-31、book-source-checks/handlers.js:48）。
- 命名：camelCase 与 snake_case 并存：`pageSize`/`resourceIds`/`collectionId`/`healthFilter`（book-source-checks/handlers.js:37-69）vs `resource_id`/`resource_slug`（logs/handlers.js:38-39）。

### 4.5 分页、排序、过滤

【事实】
- 日志：`{items,total,page,pageSize,totalPages,range}`，pageSize 钳制 10–100，page 收敛到总页数（`logs/queries/audit.js:39-86`；access.js 同口径）。
- 资源/聚合版本：`{items,page,pageSize,total,hasMore,currentVersionId,...,retention,note}`，非法分页直接 400，pageSize ≤200（`versions/core/list.js:34-77`、`aggregate-versions/operations.js:133-156`）。
- 列表型接口大多完全不分页：resources 全量（resources/crud.js:45-51）、aggregates 全量且只有 `kind` 过滤（aggregates/crud.js:84-92）、hosts 全量（monitor-hosts/handlers.js:133-140）、monitors 全量（monitor-services/handlers.js:52-62）、MCP 全量。
- 另一种「limit」：通知投递 `limit`（notifications/handlers.js:42）、书源批次 `limit`（book-source-checks/handlers.js:76）、TVBox 批次 `limit`（tvbox-checks/handlers.js:28）；书源总览却是 `page/pageSize`（44-53）。
- 排序：所有 SQL 固定 `ORDER BY created_at/version_no DESC`，无 `sort` 参数（audit.js:60、list.js:52）；仅 MCP 工具有 cursor（`gateway/rpc.js:51-71`，协议面）。

### 4.6 GET 有副作用 / POST 用于读取 / PUT-PATCH 混用 / 批量

【事实】
- **GET 写库**：`GET /api/aggregates/:id/profile/preview` 与 `/download` 调 `ensureProfileSubscriptionLinks`（`aggregates/profile.js:29,48`），后者会 INSERT 隐藏订阅聚合（`modules/profile/content/links.js:59-65,37-49`）；公开 `GET /profile/<slug>.yaml` 同样触发（`subscriptions/public-content.js:195`）。`GET /api/settings/ai-key`、`GET /api/resources/:id/ai-key`、`GET .../profile/download`、`GET .../runs/:id/export` 都写审计（settings/handlers.js:32-35、resources/ai.js:117-121、aggregates/profile.js:65、book-source-checks/handlers.js:149-157）。【判断】违反 RFC 9110 安全方法语义，且 SameSite=Lax 下顶层 GET 导航可触发隐藏聚合并发/写入。
- **POST 读**：`POST /api/hosts/:id/token`（hosts.js:13）、`POST /api/monitors/:id/target`（monitors.js:28）、`POST /api/monitors/status-page/token`（monitors.js:15）都是读密钥/目标；选 POST 是为避免缓存，但语义上仍是 GET。
- **PUT 实际是部分更新**：`PUT /api/hosts/:id` 对缺失字段不修改（monitor-hosts/handlers.js:184-206）；`PUT /api/monitors/:id` 也是部分字段（monitor-services/handlers.js:188-211）。`PATCH` 只用于三个 `enabled` 路径（aggregates.js:48、notifications.js:30、subscriptions.js:36），监控启停却用 `POST pause/resume`（monitors.js:26-27）。
- **DELETE 需要 body**：主机/监控删除要求 `{confirmName}`（monitor-hosts/handlers.js:211-213；monitor-services/handlers.js:225-227），部分代理会剥离 DELETE body。
- **批量**：无批量删除/批量更新；只有 `run-all` 与单次 `run`（subscription-checks/handlers.js:12-29），书源/TVBox 各一套 run/cancel（book-source-checks/handlers.js:28-47、tvbox-checks/handlers.js:18-29）。

### 4.7 响应包裹风格

【事实】至少七种：
- `{items}`：resources（resources/crud.js:50）、通知渠道（notifications/handlers.js:38）、书源批次（book-source-checks/handlers.js:75）、MCP token 列表（mcp/tokens.js:30-36）。
- `{items,formats}`（aggregates/crud.js:88-91）、`{hosts,summary,agentLatestVersion}`（monitor-hosts/handlers.js:140）、`{monitors,summary,...}`（monitor-services/handlers.js:55-61）。
- 单资源用 `{resource}`/`{aggregate}`/`{monitor}`/`{host}`/`{server}`/`{channel}`/`{subscription}`/`{run}`/`{item}`（如 resources/crud.js:61、aggregates/crud.js:103、mcp/servers.js:78）。
- 裸对象：订阅总览（subscriptions/crud.js:47）、流量统计（logs/handlers.js:12-19）、通知投递（notifications/handlers.js:42）、资源校验（resources/crud.js:55）、AI 用量（ai-admin/handlers.js:271-278）、版本列表自身是 `{items,...}`。
- `{ok:true}`（resources/crud.js:195）与 `{ok:true,message}`（auth/handlers.js:149）、`{ok:false}`（mcp/test-call.js:268）。
- 协议面：Anthropic/OpenAI/MCP 各自固定。
- `sendJson` 统一 `Cache-Control: no-store`（response.js:6），但部分错误/下载走 `writeHead` 自定义头，容易漏。

### 4.8 内容类型与下载

【事实】
- YAML：`text/yaml; charset=utf-8`（aggregates/profile.js:57、aggregates/stats/formats.js:27-75）。
- CSV：`text/csv; charset=utf-8` + `Content-Disposition` + `X-Export-Rows`（book-source-checks/handlers.js:158-165）。
- gzip：`application/gzip` + `Content-Disposition` + `Cache-Control: no-store`（monitor-hosts/handlers.js:426-431）。
- `.sh`：`/i` 是 `text/x-shellscript; charset=utf-8` 无 Content-Disposition（monitor-hosts/handlers.js:385）；管理下载是 `text/x-shellscript; charset=utf-8` + attachment（397-404）；采集器 `install.sh` 是 `text/x-shellscript` 无 charset 且长缓存（agent-assets.js:21,26）。
- 二进制：`application/octet-stream`，长缓存 immutable；`SHA256SUMS` 例外 no-store（agent-assets.js:23-24,100）。
- Content-Disposition 只写 `filename="..."`，没有 RFC 5987 `filename*`（install-script.js:47-49）；文件名已做 ASCII 清洗（40-45）。
- HEAD 不支持下载路由（路由只注册 GET），HEAD `/api/.../download` 会 404。

### 4.9 HEAD / 304 / ETag / CORS / 缓存

【事实】
- ETag/304 只在公开内容：`sha1(body)`，弱比较 If-None-Match，304 无 body（`public-content.js:13-33`、`http-conditional.js:118-128`）；`Last-Modified` 由规则/TVBox/文件聚合附带，但不处理 If-Modified-Since（http-conditional.js:1-8 只实现 If-None-Match）。
- 静态文件没有 ETag/Last-Modified/304；html/js/css `no-cache`，其他 `public,max-age=300`（static.js:64-70）。
- 公开内容 `Cache-Control: no-cache` + CORS `*`，无 `Vary`；token 可经 `X-Access-Token`/`X-Token` 头传入（public-access.js:13）。【判断】共享缓存/CDN 场景下必须加 `Vary: X-Access-Token, X-Token`，否则缓存正确性依赖「每次都回源校验」。
- HEAD：`/health`、静态、公开内容、采集器产物、状态页、`/cc` models 显式支持；`/api` 的 HEAD 全部 404（router method 全等）。Fastify `exposeHeadRoutes` 默认 true，必须显式关闭或逐条注册（骨架已设 false，fastify-app.js:19）。
- 错误响应不带 CORS（公开 404 也不带 ACAO），跨域客户端会得到网络错误而非可读 404。

### 4.10 请求体上限、超时、multipart/raw

【事实】
- 通用 JSON 8MB（`src/infra/config.js:15`），AI JSON 32MB（16），ASR raw 25MB + 60s 读取超时（17-18、`ai-gateway/constants.js:40`），MCP 1MB（`mcp/gateway/rpc.js:4`），主机上报 32KiB（`monitor-hosts/validation.js:18`）。
- `readJson` 不检查 Content-Type，任何请求体都按 JSON 解析；空 body → `{}`，非法 JSON → 400（`src/http/body.js:4-18`）。主机上报与 MCP 另外严格检查 `application/json`（report.js:18-24、gateway/index.js:129-133），造成同一服务内 Content-Type 语义不一致。
- 只有 ASR 读取有超时（body.js:26-58）；其余 JSON/上报/MCP 无读取超时，进程也没有 `requestTimeout`/`headersTimeout` 设置（`server.js`、`infra/lifecycle.js` 均未设置）。【判断】慢速上传可长期占用连接。
- multipart 只在 `/cc/v1/audio/transcriptions` 作为 raw buffer 转发，严格解析 boundary（routes.js:93-133、providers/multipart.js）；没有通用 multipart 上传。

## 5. 外部契约识别

| 路径/协议 | 类型 | 依赖证据 | 3.0 处理建议 |
| --- | --- | --- | --- |
| `/cc/<slug>/*`（Anthropic/OpenAI 兼容） | **协议契约** | `docs/ai-model-types.md:63,74,86`；README.md:131；Claude Code/CC Switch/OpenAI SDK 客户端 | **冻结**路径、方法、SSE/二进制、错误体、CORS、request-id、`/api/hello` 探测。可用 Fastify 重写实现，但协议行为逐字节保持；不做 `/v1` 前缀。 |
| `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` | **协议契约** | README.md:132；`docs/architecture.md:159`；MCP 客户端按 JSON-RPC/SSE 接入 | **冻结** GET SSE/POST JSON-RPC、Bearer、端点绑定、202/200 解析错误语义、工具 cursor。 |
| 12 条公开订阅正则（`/sub`、`/profile`、`/rules`、`/tvbox`、`/booksource`、`/opml`、`/raw`） | **设备契约** | README.md:129-130；`docs/architecture.md:143-151,161`；用户设备已配置；README.md:136 明确「公共链接不承诺永久稳定」 | **3.0 保留原路径原样**（含后缀、`?target=`、`?token=`、ETag/304/HEAD/CORS）。如要引入新规范路径，只能新增并在后续版本迁移，不能在 3.0 删除旧路径。 |
| `/i/<id>`（含 `/deck/i/<id>`） | **外部短链** | `docs/architecture.md:156`；生成的安装命令内嵌该路径；TTL 30 分钟、每 IP 30 次/分钟 | **保留**；旧链接会自然过期，但新链接格式不应变；保留 405/404 同响应。 |
| `/status-page/<slug>`（含 `/deck`） | **外部分享链接** | `docs/architecture.md:152,161`；用户已分享随机 slug；服务端渲染缓存 30s、客户端 `no-store` | **保留**路径、token 语义、404 统一、CSP/noindex。改路径需迁移期或重定向。 |
| `/health` | **基础设施契约** | `docs/architecture.md:25`；容器编排/反代/运维探活 | **保留** `{status,version}`、GET/HEAD、405+Allow、no-store。 |
| `/deck` 前缀 | **部署契约** | `web/src/lib/api/client.ts:5,117`；`Dockerfile:141` 健康检查用 `/deck/api/auth/me`；agent 以 `/deck` 作为 BaseURL（`agent/upgrade_flow_test.go:106`） | **保留挂载前缀**。`/deck/api/*` 内部路径可与前端同版重写；但 Docker healthcheck、反代 location、agent BaseURL 的 `/deck` 不能去掉。 |
| `POST /api/host/report` | **外部 agent 契约** | `docs/architecture.md:153`；`agent/upload_test.go:64`；已部署采集器二进制不会随 3.0 立即升级 | **冻结** 路径、Bearer `hk_`、32KiB、15s 去重、429/401 同体、200 可选 `upgrade`。 |
| `/api/host/agent/<version>/*` | **外部 agent 契约** | `agent/install.sh:379`；升级 URL 由服务端构造（`docs/architecture.md:51`） | **冻结** 版本化路径、文件白名单、Content-Type、immutable/no-store 缓存。 |
| `/api/hosts/:id/install-script`、`/offline-package`、`/install-command` | **内部管理** | 仅前端/管理员会话使用 | 可改名/改响应；但产物内必须继续引用上述外部路径。 |
| `/api/auth/*`、`/api/settings*`、`/api/resources*`、`/api/aggregates*`、`/api/mcp/*` 管理面、`/api/monitors*`、`/api/logs*` 等 | **内部实现契约** | 前端同仓发布（`web/src/lib/api/client.ts:117`），无第三方公开文档 | **可整体重写**；随 3.0 前端同步改，不保留兼容层。 |
| `/api/mcp/tokens/preview`、`POST /api/mcp/tokens/:id/revoke`、host report 六条 405 别名、`PUT /api/resources/:id/ai-budget` | **重复/死路由** | mcp.js:107,110-111；hosts-public.js:16-21；resource-versions.js:15 | **建议删除**；用统一 405 机制与单一路由替代。 |

## 6. Fastify 迁移关键事实（PoC）

### 6.1 鉴权必须在 `onRequest`，不能在 `preHandler`

【事实】Fastify 5.12.8 实测 hook 顺序：`onRequest > [body parse] > preValidation(body 已就绪) > preHandler`。路由级 `preHandler` 做会话 guard 时，未登录请求的 body 已被完整读取（最多 8MB）。旧实现明确「鉴权在读取请求体之前完成」（router.js:4），主机上报也声明「校验前不读 body」（report.js:1-10）。
【判断】3.0 必须用 `onRequest` + `request.routeOptions.config.auth`（或每路由插件 guard）做会话检查；公开路由显式 `auth:false`。这既是安全属性，也是 DoS 防护。

### 6.2 Fastify 默认行为与旧契约差异

【事实】PoC：
- 方法不匹配返回 **404**（`Route POST:/x not found`），不会自动 405；旧 `/api` 也是 404，但外部路径需要显式 405。
- `exposeHeadRoutes` 默认 true 会自动注册 HEAD；骨架已设 false（fastify-app.js:19），此时 HEAD 未显式注册返回 404，与旧 `/api` 一致。
- 参数会被 find-my-way 自动解码（`%2F`、`%20`），公开订阅的 slug 解析需要单次解码策略（见 plan §5）。
- query 默认数组，自定义 parser 取首值（query-parser.js:15-17），但 handler 需要从 `URLSearchParams.get()` 改为对象属性，涉及 65 处调用点。

## 7. 3.0 统一 API 设计建议（草案）

### 7.1 URL 与版本

- 管理 API 统一 `/api/v1/<plural-kebab>`；同一路由插件同时挂载 `/api/v1` 与 `/deck/api/v1`（部署别名，不是兼容层）。
- 协议面不版本化：`/cc`、`/mcp`、12 条公开订阅、`/i`、`/status-page`、`/health`。
- 资源路径只用小写 kebab-case；集合用复数；参数用 `{id}`。名称含 `/` 的资源（订阅）改为暴露不可变 ID，禁止 `(.+)` 通配；如必须按名称，使用单段 `:name` 并要求客户端 `encodeURIComponent`，服务端拒绝解码后仍含 `/`。
- 非 CRUD 动作：`POST /api/v1/<collection>/{id}/actions/<verb>`（如 `sync`、`rotate-token`、`test`、`create-link`）；状态开关：`PUT /api/v1/<collection>/{id}/enabled`，body `{enabled: boolean}`，严格布尔。禁止 PATCH、POST 动作、body 内 `enabled` 三套并存。
- 读取密钥改为 `POST /api/v1/<collection>/{id}/secrets/<name>/reveal`（有审计、不可缓存）；下载类保留 GET + `Content-Disposition`。
- 取消「注册顺序即契约」；用路由集合契约测试锁定 `{method,path,auth}`，不锁 index。

### 7.2 错误模型

```json
{
  "error": {
    "code": "validation_failed",
    "message": "给用户看的中文说明",
    "fieldErrors": [{ "path": "body.name", "code": "too_long", "message": "最多 32 字" }],
    "requestId": "uuid",
    "details": {}
  }
}
```

- `code` 稳定、机器可读、snake_case；首批：`validation_failed`、`unauthorized`、`forbidden`、`not_found`、`method_not_allowed`、`conflict`、`revision_mismatch`、`precondition_failed`、`payload_too_large`、`unsupported_media_type`、`rate_limited`、`upstream_error`、`unavailable`、`internal_error`。
- 状态码：400 语法/查询参数错误；401 未认证；403 无权；404 不存在或公开面防枚举；405 + `Allow`；409 资源冲突/重复；412 `If-Match` 失败；413；415；422 语义校验失败；429 + `Retry-After`；500/502/503/504。
- 成功响应不返回 `error`；错误响应不返回 `data`。禁止把完整 `resource`/`aggregate` 快照塞进错误体。

### 7.3 响应包裹、分页、排序、过滤

- 单资源：`{ "data": { ... } }`；集合：`{ "data": [...], "pagination": { "page":1,"pageSize":50,"total":123,"totalPages":3,"hasMore":true } }`。
- 创建 201 + `Location`；异步任务 202 + `Location: /api/v1/jobs/{id}`；删除 204 无 body；动作返回 `{data:{...}}`。
- 分页统一 `page`（1 起）/`pageSize`（默认 50，最大 200）；深分页用 `cursor` 仅用于追加型日志（可选，响应含 `nextCursor`）。不得再出现 `limit`、`page/pageSize`、`hasMore` 三种分页口径，统一为 `pagination` 对象。
- 排序 `sort=-createdAt`（`-` 降序），字段白名单；过滤显式参数 + `q`；数组用重复键 `?status=a&status=b`；布尔只接受 `true`/`false`；未知 query 参数返回 422 `unknown_query_parameter`（或至少 400）。
- 体检类统一为作业资源：`POST /api/v1/check-runs`（body `{type:'subscription'|'book-source'|'tvbox', scope}`）、`GET /api/v1/check-runs/{id}`、`POST /api/v1/check-runs/{id}/actions/cancel`、`GET /api/v1/check-runs/{id}/export?format=csv`。

### 7.4 认证、CSRF、限流

- 管理面：Cookie 会话 + CSRF（双提交 token 或校验 `Origin`/`Sec-Fetch-Site`）；所有写请求必须携带 CSRF 或同源标记。Cookie 建议 `__Host-` 前缀（无 Domain）+ `SameSite=Lax`/`Strict`。
- 公开面：`/cc` 保持四种凭据兼容但查询 token 仅作为兼容入口，文档标注不推荐；`/mcp` 仅 Bearer；公开订阅保留 `?token`（设备兼容）并加 `Vary`；状态页保留 query/header token。
- 限流：全局按 IP/主体 + 路由级覆盖（登录、上报、`/i`、MCP、AI 预算/ASR 并发）；429 统一 `Retry-After` + `rate_limited`。
- 会话 guard 用 `onRequest`；公开路由用路由配置白名单，禁止 handler 内隐式跳过。

### 7.5 HTTP 语义、内容与缓存

- JSON 接口要求 `Content-Type: application/json`（非空 body 时缺省/错误 415）；空 body 仅对显式允许的 DELETE/POST 返回 `{}`。
- 内容协商：管理 API 固定返回 `application/json`，不用 `Accept` 切换格式；导出/下载由独立端点 + `format` 参数决定（CSV/YAML/gzip/二进制），公开内容由路径后缀决定类型；`Accept` 不匹配时忽略而非 406。
- 请求体上限：默认 8MiB；按路由覆盖 `/cc` 32MiB、ASR 25MiB+60s、MCP 1MiB、上报 32KiB；全局 `requestTimeout`/`headersTimeout`/`bodyLimit` 显式设置。
- 请求 ID：所有请求生成/透传 `request-id`，响应头与错误体都带；`/cc` 保持 `request-id`/`x-request-id`。
- CORS：`/cc` 与公开内容保留 `*`；公开内容补 `OPTIONS` 204 与 `Vary: X-Access-Token, X-Token`；管理 API 默认同源，不开放 CORS。
- 缓存：管理 JSON 一律 `no-store`；公开内容 `no-cache` + 强 ETag（建议 sha256）+ 304 + HEAD；支持 `If-Modified-Since`（有 `Last-Modified` 时）；静态资源加 ETag/304；下载 `no-store`。
- 下载：统一 `Content-Disposition`，非 ASCII 文件名用 `filename*=UTF-8''...`；CSV/YAML/gzip/二进制按类型给 charset 或 `application/octet-stream`；大文件流式。
- HEAD：仅对幂等公开 GET/下载/健康检查显式注册；管理 API 默认不支持 HEAD（或显式支持无副作用 GET）。
- 幂等/并发：`PUT` 全量替换、`PATCH` 局部更新；创建/动作支持 `Idempotency-Key`；资源/聚合用 `ETag` + `If-Match`，失败 412，替代自定义 `revision/force` body 字段。
- GET 必须无应用状态副作用：profile 预览/下载的隐藏链接创建改为显式 `POST .../actions/prepare-links` 或在保存聚合时完成；下载审计视为可观测性，不改变业务状态。

### 7.6 外部协议的 3.0 落地方式

- `/cc`、`/mcp` 用独立 Fastify 插件 + `reply.hijack()`/`reply.raw` 保留 SSE/流式；错误体由协议适配器生成，不经过全局 `setErrorHandler`。
- 公开订阅用「每家族一个 `:file` 路由 + 后缀解析」或 find-my-way 参数正则；必须保留 12 条匹配模式、ETag/304/HEAD/CORS、404 防枚举。
- `/i`、`/status-page`、`/health`、agent 产物分别为独立插件；`/deck` 用前缀插件同时挂载 API/状态页/短链/静态。

## 8. 旧 → 新对照表（仅内部契约）

| 旧 | 新 | 说明 |
| --- | --- | --- |
| `/api/resources` | `/api/v1/resources` | 前缀 + 资源化 |
| `GET /api/resources/:id/ai-key` | `POST /api/v1/resources/{id}/secrets/ai-key/reveal` | 密钥读取改 POST，no-store |
| `GET /api/settings/ai-key` | `POST /api/v1/settings/secrets/ai-key/reveal` | 同上 |
| `PUT /api/resources/:id/ai-budget` | 删除 | 现为永久 400 死路由 |
| `GET /api/resources/:id/versions` | `GET /api/v1/resources/{id}/versions` | 分页统一 |
| `POST /api/resources/:id/sync` | `POST /api/v1/resources/{id}/actions/sync` | 动作命名空间 |
| `POST /api/substore/subscriptions/:name/link` | `POST /api/v1/subscriptions/{id}/actions/create-link` | 去品牌名/去跨 `/` 名称 |
| `GET/POST/PUT/PATCH/DELETE /api/substore/subscriptions*` | `/api/v1/subscriptions*` | 同上 |
| `PATCH /api/aggregates/:id/enabled`、`PATCH /api/notification-channels/:id/enabled`、`PATCH /api/substore/subscriptions/:name/enabled` | `PUT /api/v1/<collection>/{id}/enabled` | 统一开关 |
| `POST /api/monitors/:id/pause`、`/resume` | `PUT /api/v1/monitors/{id}/enabled` | 用状态替代动词 |
| `POST /api/hosts/:id/token` | `POST /api/v1/hosts/{id}/secrets/token/reveal` | 读密钥改 reveal |
| `POST /api/monitors/:id/target` | `POST /api/v1/monitors/{id}/secrets/target/reveal` | 同上 |
| `GET/PUT /api/monitors/status-page` | `GET/PUT /api/v1/status-pages/current` | 单例资源化 |
| `POST /api/monitors/status-page/rotate-token` | `POST /api/v1/status-pages/current/actions/rotate-token` | 动作命名空间 |
| `POST /api/mcp/tokens/:id/revoke` + `DELETE /api/mcp/tokens/:id` | `DELETE /api/v1/mcp/tokens/{id}` | 去重复 |
| `GET /api/mcp/tokens/preview` + `GET /api/mcp/preview` | `GET /api/v1/mcp/previews/tools` | 单一路径 |
| `POST /api/subscription-checks/run-all`、`POST /api/book-source-checks/runs`、`POST /api/tvbox-checks/runs` | `POST /api/v1/check-runs`（type=…） | 三套体检统一为作业资源 |
| `GET /api/logs/access`、`/audit` | `GET /api/v1/logs/access`、`/audit` | 分页统一为 `{data,pagination}` |
| 列表 `{items}` / 裸对象 / `{resource}` | `{data}` / `{data,pagination}` | 统一包裹 |
| `{error:{message,errors,warnings,...}}` | `{error:{code,message,fieldErrors,requestId,details}}` | 统一错误模型 |
| `DELETE` + body `{confirmName}` 返回 200 | `DELETE ...?confirmName=` 返回 204 | 避免 DELETE body |
| `revision` + `force` body | `ETag`/`If-Match` + 412 | 标准并发控制 |
| `?pageSize=50&resource_id=1` | `?pageSize=50&resourceId=1` | 查询统一 camelCase |
| `stream=1`、`?flag=yes` | `stream=true`、`?flag=true` | 布尔严格 |
| `/api/host/report` 六条 405 别名 | 删除；统一 405 + `Allow` | 框架/插件生成 |
| 路由表顺序快照 | 路由集合（method/path/auth）契约 | 不锁注册顺序 |

## 9. 最重要的 5 个发现

1. **174 条 `/api` 只是冰山一角**：真正的兼容风险在 `/api` 之外——约 19 类 `/cc`、3 条 `/mcp`、12 条公开订阅、`/i`、`/status-page`、`/health`、`/api/host/report` 与 `/api/host/agent/*`。这些是协议/设备/部署契约，3.0 必须冻结；`/api` 内部的 174 条可以整体重写。
2. **Fastify 默认生命周期会破坏现有「先鉴权后读 body」安全属性**：实测 body 在 `preValidation`/`preHandler` 之前已解析；必须把会话 guard 放到 `onRequest`（按路由配置白名单），否则未登录请求可先灌 8MB。
3. **GET 有真实写库副作用**：`GET /api/aggregates/:id/profile/preview|download` 和公开 `GET /profile/<slug>.yaml` 会通过 `ensureProfileSubscriptionLinks` 插入隐藏聚合行（aggregates/profile.js:29,48；profile/content/links.js:37-49,59-65）。这违反安全方法语义，也让「GET 预览」在 SameSite=Lax 下可被顶层导航触发。
4. **契约分裂是系统性的**：四套错误体（管理 JSON / 公开纯文本 / 状态页 HTML / MCP 与 AI 协议）、三种分页（page/pageSize、limit、无分页）、七种响应包裹、GET/POST/PUT/PATCH/DELETE 语义混用；查询参数同时存在 camelCase/snake_case、`1/true/yes`、`Boolean()` 强转与严格布尔。3.0 应一次性统一，而不是逐条修补。
5. **外部/内部还有几个隐蔽缺口**：公开内容用 header token 但无 `Vary`（CDN/共享缓存正确性风险，public-access.js:13、public-content.js:15-22），公开路径没有 OPTIONS/CORS 预检（浏览器跨域会 404）；同时 `/api` 方法不匹配返回 404、`PUT /api/resources/:id/ai-budget` 是永久 400 死路由、MCP token 预览/吊销有两套重复路由——这些都应在 3.0 直接删除而非兼容。
