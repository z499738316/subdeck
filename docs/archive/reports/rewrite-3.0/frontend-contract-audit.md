---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0 前端契约审计

- 日期：2026-12-04
- 范围：分支 `feat/fastify-3.0` / `9652e8e`，只读审计；本文是唯一写入
- 关联：`docs/reports/rewrite-3.0/fastify-3.0-rewrite-plan.md`、`docs/reports/rewrite-3.0/backend-contract-audit.md`
- 记号：【事实】可由代码/行号复核；【判断】是审计结论或 3.0 建议。路径均相对仓库根。

## 1. API 使用面

### 1.1 调用通道（事实）

- 前端唯一的 HTTP 出口是 `web/src/lib/api/client.ts:46-64` 的 `fetch`；`web/src` 内没有第二处直接 `fetch`（grep 仅命中 client.ts:49）。
- 请求统一走 `request()`（client.ts:134）或 `requestFile()`（client.ts:112）；认证使用 `credentials:'same-origin'`（client.ts:51），无 CSRF 头、无 token 头。
- 8 个领域模块共 159 个客户端方法：auth 4、resources 27、aggregates 28、settings 21、mcp 37、monitor 25、checks 14、logs 3（`web/src/lib/api/*.ts` 顶层方法计数）。页面实际引用约 144 个，15 个没有调用点（见 1.3）。
- 路径约定是「模块里写 `/api/...`，client 再拼 `/deck/api`」：`API_BASE='/deck/api'`（client.ts:5），`request/requestFile` 对以 `/api/` 开头的路径做 `slice(4)` 后拼接（client.ts:117,135）。Vite 代理同样只代理 `/deck/api`（`web/vite.config.ts:21`），构建 base 是 `/deck/`（`web/vite.config.ts:14`）。
- 前端另有一条绕过 client 的下载：聚合 profile YAML 直接创建 `<a>` 指向硬编码 `/deck/api/aggregates/:id/profile/download`（`web/src/pages/aggregates/profile-editor-state.ts:79-83`）。公开链接（状态页、短链、订阅/MCP 地址）用 `window.open` 或页面内锚点，不经过 API client（`status-page-hooks.ts:109`、`hosts-command.ts:8-14`）。
- 无文件上传封装：资源导入在浏览器内读文件后作为文本提交（`web/src/pages/resources/editor/editor-toolbar.tsx:122-125`）。

### 1.2 前端在用 vs 后端路由（事实）

- 后端 `/api` 共 174 条路由（`docs/reports/rewrite-3.0/backend-contract-audit.md` §3.1 已全量列出）；前端实际调用的管理端点全部能在 `src/http/routes/*.js` 找到对应注册。逐项核对后**没有「前端在调、后端不存在」的端点**。
- 前端没有使用但后端仍存在的端点/客户端方法：

| 后端端点 | 后端证据 | 前端现状 |
| --- | --- | --- |
| `GET /api/settings/ai-key` | `src/http/routes/settings.js:13-17` | 无调用；设置页只显示掩码 |
| `GET /api/resources/:id/ai-key` | `src/http/routes/resource-versions.js:13` | 无调用 |
| `GET /api/book-source-checks/runs/:id/export` | `src/http/routes/book-source-checks.js:33-37` | 无调用，CSV 导出未接入 UI |
| `POST /api/mcp/tokens/:id/revoke` | `src/http/routes/mcp.js:110` | 前端走 `DELETE /api/mcp/tokens/:id`（`mcp.ts:52-53`） |
| `GET /api/mcp/preview` | `src/http/routes/mcp.js:112` | 前端走 `GET /api/mcp/tokens/preview`（`mcp.ts:54-55`） |
| `GET/PUT /api/resources/:id/ai-budget` | `src/http/routes/resource-versions.js:14-15` | 客户端方法存在但无调用（`resources.ts:42-44`） |
| `GET/PUT /api/aggregates/:id/ai-budget` | `src/http/routes/aggregates.js:37-46` | 客户端方法存在但无调用（`aggregates.ts:48-51`） |
| `GET /api/mcp/servers/:id`、`/api/mcp/public-url`、`/api/mcp/tools`、`/api/mcp/profiles`、`/api/mcp/tokens`、`GET /api/mcp/tokens/preview`、`POST /api/mcp/tokens`、`POST /api/tvbox/preview` | `mcp.js:26,31,101-107`；`previews.js:6-11` | 客户端有方法、页面无调用（`mcp.ts:20-21,37-46,54-55`；`resources.ts:76-77`） |
| `GET /api/mcp/tokens/:id/tools` 以外的全局 token 列表/创建 | 同上 | 端点级对话框改用 `mcpServerTokens/mcpAggregationTokens`（`endpoint.ts:17-27`） |
| `/api/host/report*`、`/api/host/agent/*` | `src/http/routes/hosts-public.js:15-23` | 设备/采集器契约，不属于管理 UI |
| 12 条公开订阅、`/i`、`/status-page`、`/health` | `subscriptions/public-routes.js`、`server.js` 分发 | 浏览器直接打开，不走 client |

【判断】3.0 若只服务本 SPA，上表第一组（密钥 reveal、CSV 导出、budget 独立端点、MCP 全局 token/tools、`/api/mcp/preview`、`POST revoke`、`/api/tvbox/preview`）可以先删或改造；设备/公开面必须保留协议契约。保留 reveal 能力时要改成审计明确的 `POST .../secrets/:name/reveal`（与 backend 审计 §7.1 一致）。

### 1.3 前端实际使用端点清单（method + 路径）

记号：`{id}` 等为路径参数；标 `[死]` 的是客户端有方法但页面无调用；标 `[直链]` 的是绕过 client。

- auth：`POST /api/auth/setup`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`（`auth.ts:5-20`）。
- resources：`GET|POST /api/resources`、`GET /api/resources/validation`、`POST /api/resources/import`、`GET|PUT|DELETE /api/resources/{id}`、`POST /api/resources/{id}/duplicate`、`POST /api/resources/{id}/sync`、`GET /api/resources/{id}/availability`、`GET /api/resources/{id}/versions`、`GET /api/resources/{id}/versions/diff`、`POST /api/resources/{id}/versions/{versionId}/restore`、`GET|POST /api/resources/{id}/ai-upstream-keys`、`PUT|DELETE /api/resources/{id}/ai-upstream-keys/{keyId}`、`PUT /api/resources/{id}/ai-upstream-keys/order`、`POST /api/resources/{id}/ai-upstream-keys/{keyId}/test`、`POST /api/ai/models/test`、`POST /api/ai/models/fetch`、`GET /api/ai/usage`、`POST /api/tvbox/preview` `[死]`、`PUT /api/resources/{id}/tvbox-templates`、`PUT /api/resources/{id}/tvbox-templates/preview`；`[死]` `GET|PUT /api/resources/{id}/ai-budget`（`resources.ts:14-84`）。
- aggregates/substore/checks：`GET|POST /api/aggregates`、`GET|PUT|DELETE /api/aggregates/{id}`、`PATCH /api/aggregates/{id}/enabled`、`DELETE /api/aggregates/{id}/content-cache`、`POST /api/aggregates/preview`、`GET /api/aggregates/{id}/profile/preview`、`GET /api/aggregates/{id}/profile/versions`、`GET /api/aggregates/{id}/profile/versions/diff`、`POST /api/aggregates/{id}/profile/versions/{versionId}/restore`、`GET|PUT /api/aggregates/{id}/ai-budget` `[死]`、`GET /api/substore/overview`、`GET|POST /api/substore/subscriptions`、`GET|PUT|DELETE /api/substore/subscriptions/{name}`、`PATCH /api/substore/subscriptions/{name}/enabled`、`POST /api/substore/subscriptions/{name}/link`、`POST /api/substore/subscriptions/preview`、`GET /api/subscription-checks`、`GET /api/subscription-checks/{name}`、`POST /api/subscription-checks/{name}/run`、`POST /api/subscription-checks/run-all`、`GET /api/subscription-checks/run/{runId}`（`aggregates.ts:12-92`）。
- settings/notifications：`GET|POST /api/notification-channels`、`PUT|DELETE /api/notification-channels/{id}`、`PATCH /api/notification-channels/{id}/enabled`、`POST /api/notification-channels/{id}/test`、`POST /api/notification-channels/test`、`GET /api/notification-deliveries`、`GET|PUT /api/settings`、`POST /api/settings/ai/test`、`PUT /api/settings/password`、`POST /api/ai/pricing/preview`、`GET|PUT /api/settings/ai-holidays`、`POST /api/settings/ai-holidays/reset`、`POST /api/settings/ai-holidays/refresh`、`PUT /api/settings/ai-holidays/source`、`DELETE /api/settings/ai-holidays/cache`、`POST /api/ai/chat`、`GET /api/rule-formats/preview`（`settings.ts:11-64`）。
- mcp：`GET|POST /api/mcp/servers`、`GET|PUT|DELETE /api/mcp/servers/{id}`、`POST /api/mcp/servers/{id}/check`、`POST /api/mcp/servers/{id}/test-call`、`GET|PUT /api/mcp/servers/{id}/tools`、`GET|POST /api/mcp/servers/{id}/tokens`、`GET|POST /api/mcp/aggregations`、`GET|PUT|DELETE /api/mcp/aggregations/{id}`、`POST /api/mcp/aggregations/{id}/check`、`GET|PUT /api/mcp/aggregations/{id}/tools`、`GET|POST /api/mcp/aggregations/{id}/tokens`、`POST /api/mcp/aggregations/{id}/servers`、`PUT|DELETE /api/mcp/aggregations/{id}/servers/{serverId}`、`POST /api/mcp/aggregations/{id}/servers/{serverId}/check`、`GET /api/mcp/export`、`POST /api/mcp/tools/reset`、`GET /api/mcp/tokens/{id}/tools`、`POST /api/mcp/tokens/{id}/rotate`、`DELETE /api/mcp/tokens/{id}`；`[死]` `GET /api/mcp/servers/{id}`、`GET /api/mcp/public-url`、`GET|PUT /api/mcp/tools`、`GET /api/mcp/profiles`、`GET|POST /api/mcp/tokens`、`GET /api/mcp/tokens/preview`（`mcp.ts:17-106`）。
- monitor：`GET|POST /api/hosts`、`PUT|DELETE /api/hosts/{id}`、`POST /api/hosts/{id}/rotate`、`POST /api/hosts/{id}/token`、`POST /api/hosts/{id}/install-command`、`POST /api/hosts/{id}/install-link`、`GET /api/hosts/{id}/install-script`、`GET /api/hosts/{id}/offline-package`、`GET /api/hosts/{id}/metrics`、`GET|POST /api/monitors`、`GET|PUT|DELETE /api/monitors/{id}`、`POST /api/monitors/{id}/pause`、`POST /api/monitors/{id}/resume`、`POST /api/monitors/{id}/target`、`GET /api/monitors/{id}/metrics`、`GET|PUT /api/monitors/status-page`、`POST /api/monitors/status-page/token`、`POST /api/monitors/status-page/rotate-token`、`POST /api/monitors/status-page/reset-slug`（`monitor.ts:23-98`）。
- checks/logs：`GET /api/tvbox-checks/summary`、`GET|POST /api/tvbox-checks/runs`、`GET /api/tvbox-checks/runs/{runId}`、`POST /api/tvbox-checks/runs/{runId}/cancel`、`GET /api/book-source-checks`、`GET /api/book-source-checks/{hash}`、`POST /api/book-source-checks/{hash}/check`、`GET|POST /api/book-source-checks/runs`、`POST /api/book-source-checks/runs/{runId}/cancel`、`GET /api/book-source-checks/estimate`、`GET /api/book-source-checks/aggregate-preview`（`checks.ts:4-38`；`GET /api/book-source-checks/runs/{runId}` `[死]` 于 `checks.ts:22-23`）；`GET /api/stats/traffic`、`GET /api/logs/access`、`GET /api/logs/audit`（`logs.ts:4-11`）。
- 直链：`GET /api/aggregates/{id}/profile/download`（`profile-editor-state.ts:81`）。

### 1.4 绕过统一 client 的具体位置（事实）

- `web/src/pages/aggregates/profile-editor-state.ts:81`：硬编码 `/deck/api/...` 的 `<a download>`；401/404/429 不会进入 `ApiError`，也不会触发登录跳转。
- `web/src/pages/monitor/services/status-page-hooks.ts:109`：状态页 `window.open(地址?token=...)`，这是公开面而非管理 API，可保留但需统一 URL 生成。
- 其余下载走 `requestFile`：安装脚本/离线包（`web/src/lib/api/monitor.ts:48-67`），host 相关 429 的 `Retry-After` 才能被 `ApiError.retryAfterSeconds` 读到（client.ts:82-87）。

## 2. 前后端不一致

### 2.1 响应包裹：最严重的一组

**F1 订阅体检 run 的包裹方向相反**【事实】后端 `POST /api/subscription-checks/run-all` 返回 `{run}`，单次查询返回 `{run}`（`src/modules/subscription-checks/handlers.js:34-46`）；前端读取 `run.runId` 与 `data.finished`（`web/src/pages/aggregates/subscription-checks-dialog.tsx:91-108`）。【判断】「全部体检」拿到空 runId，进度轮询不启动；单次进度也读不到 `finished`。这不只是类型问题，是运行时缺陷。3.0 应统一为作业资源 `{data:{id,status,progress,...}}`，前端只读 `data`。

**F2 TVBox 管理弹窗同样把 `{run,checks,...}` 当扁平 run**【事实】`GET /api/tvbox-checks/runs/:id` 返回 `{run,checks,liveLists,templates}`（`src/modules/tvbox-checks/core/detail.js:51-57`，handler 原样发送 `handlers.js:51-52`）；聚合页弹窗读 `run.data.finished/checked/total/passed/suspect`（`web/src/pages/aggregates/tvbox-check-dialog.tsx:62-69,122-135`）。同页的资源编辑器写法是正确的：`query.state.data?.run.finished`（`web/src/pages/resources/editor/tvbox/use-tvbox-data.ts:26-29`）。【判断】3.0 只保留一种读取方式，并补契约测试；当前这处弹窗进度为空。

**F3 七种成功包裹并存**【事实】集合：`{items}`（resources/aggregates/MCP/logs/notifications/checks）；单对象：`{resource}`（`resources/crud.js:61`）、`{aggregate}`（`aggregates/crud.js:103`）、`{server}`（`mcp/servers.js:78`）、`{run}`（`checks handlers`）；裸对象：订阅详情 `{subscription}`（`subscriptions/crud.js:55`）、TVBox detail `{run,checks,...}`、订阅体检 overview 裸对象（`subscription-checks/core/overview.js:158-190`）；删除：`{ok:true}`；动作：`{ok,lastRotatedAt}`（`monitor-hosts/handlers.js:229`）、`{success,url,...}`；错误体又是 `{error:{...}}`（`src/http/response.js:24-26`）。【判断】统一 `{data}`/`{data,pagination}` 是消除 F1/F2 及大量前端兜底的根因，与 backend 审计 §7.3 一致。

### 2.2 类型声明与实际 payload 不符

**F4 `/api/resources/import` 是预览对象，不是 `ResourceResponse`**【事实】前端声明为 `ResourceResponse`（`web/src/lib/api/resources.ts:23-24`），调用处用 `as unknown as ImportPreview` 强转（`web/src/pages/resources/list/use-create-resource.ts:12-28`）；后端直接返回 `{kind,ruleType,bytes,finalUrl,suggestedName,content,warnings,...}`（`src/modules/resources/crud.js:113-126`，`src/modules/resources/import/index.js:108-144`）。【判断】新契约应把 import 定义为 `ImportPreview`，创建资源仍走 `POST /api/resources`；前端不再强转。

**F5 恢复资源版本的返回没有 `resource`**【事实】前端声明 `ResourceResponse`（`resources.ts:37-41`）；后端返回 `{resourceId,revision,updatedAt,version,warnings}`（`src/modules/versions/restore.js:358-378`）。消费方目前忽略返回值并 refetch（`use-version-history.ts:99`），所以没爆，但类型是假的。【判断】改为 `RestoreResult` 或直接 204，前端按新版本号刷新。

**F6 版本 diff 的 API 类型是上一代形状**【事实】`ResourceVersionDiff` 只声明 `{from,to,diff}`（`web/src/lib/api-types/resources.ts:177-182`）；实际返回 `{from,to,identical,truncated,fields,lines,counts,redaction}`（`src/modules/versions/core/diff.js:152-168`）；页面另有 `VersionDiffPayload` 并强转（`web/src/pages/resources/editor/version-diff.ts:17-27`、`version-diff-panel.tsx:36`）。【判断】删除 `api-types` 里的旧类型，diff 类型由生成物提供；页面本地类型合并。

**F7 `Resource.tvbox` 声明了 sites/lives，后端只给模板**【事实】类型声明 `{sites?,lives?}`（`web/src/lib/api-types/resources.ts:90-94`）；后端 tvbox 字段是 `{epgTemplate,logoTemplate}`（`src/db/ai-mapping.js:261-268`）；页面只能就地强转（`web/src/pages/resources/editor/tvbox/tvbox-panel-dialogs.tsx:19`）。【判断】改成 `TvboxTemplates`，与 TVBox 编辑器类型同源。

**F8 通知渠道/投递类型与实际字段大面积不符**【事实】`NotificationChannel` 声明 `hasConfig/maskedConfig/configKeys`（`web/src/lib/api-types/settings.ts:36-46`），实际是 `typeLabel/legacy/sendable/configAvailable/maskedTarget/hasSecret/meta/lastTestAt`（`src/modules/notifications/core/public-channel.js:48-64`）；`NotificationDelivery` 声明 `event/status/error`（settings.ts:48-57），实际是 `eventType/eventLabel/objectName/result/reason/attempts/durationMs`（`src/modules/notifications/core/deliveries.js:63-79`）。前端为此另建 `ChannelView`（`web/src/pages/settings/notify/notify-model.ts:78-93`）并在日志模型里做多字段别名回退（`web/src/pages/logs/log-model.ts:238-249`）。【判断】以实际字段重新生成类型；删除 `event||eventType||eventLabel`、`result||status`、`reason||error` 三组回退。

**F9 资源校验响应存在两套前端模型，且其中一套读错字段**【事实】后端 `auditResources` 的单项是 `{id,name,slug,kind,errors:number,warnings:number,issues:[{level,message}]}`（`src/modules/resources/resource-audit.js:24-35,59-68`）。设置页模型正确：`errors/warnings` 数字 + `issues` 数组（`web/src/pages/settings/service/validation-model.ts:20-33,50-83`）。资源列表模型却把 `items[].errors` 当字符串数组，并兼容 `issues` 顶层别名（`web/src/pages/resources/list/validation-model.ts:19-25,33-66`）；结果 `messagesOf(record.errors)` 对数字返回空，问题详情永远不显示（`validation-banner.tsx:23-45`）。【判断】删掉列表页模型，复用设置页；3.0 统一为 `fieldErrors`/`details`。

**F10 撤销 MCP Token 的声明返回 `{ok}`，实际 `{item}`**【事实】`web/src/lib/api/mcp.ts:52-53`；`src/modules/mcp/tokens.js:77-91`。【判断】低危（前端忽略返回值），但必须在生成类型前修正，否则生成物会把假契约固化。

**F11 声明了后端从不产生的字段**【事实】`Resource.hidden`（`api-types/resources.ts:133`）无后端生产者；`AggregateDetail.members`（`api-types/aggregates.ts:39-44`）也不在 `serializeAggregate` 输出（`src/modules/aggregates/core/stats.js:16-27`）。【判断】删除；新类型由响应 schema 生成，禁止手写可选字段。

### 2.3 错误处理

**F12 `retryAfterSeconds` 的位置不一致，前端读错层**【事实】client 先读 `Retry-After` 头，再读 body 顶层 `data.retryAfterSeconds`（`client.ts:82-87`）；全局错误体把 extra 展开在 `error` 内（`src/http/response.js:24-26`）。书源体检 429 返回 `{error:{...,retryAfterSeconds}}`（`src/modules/book-source-checks/run/start.js:125-132,264-269`）；节假日刷新 429 同理（`src/modules/holidays/window/refresh.js:239-243`）。这些路由没有设置 `Retry-After` 头，因此前端 `ApiError.retryAfterSeconds` 为 0；节假日 UI 只能退回 60 秒（`web/src/pages/settings/ai-billing/use-holiday-remote.ts:28-31`）。【判断】3.0 只保留 `Retry-After` 响应头（backend 审计 §7.2），前端从 header 读；不要在错误体里重复。

**F13 至少四种字段错误约定，前端有四个提取器**【事实】
- `error.fieldErrors`：聚合校验（`src/modules/aggregates/crud.js:123-126`），client 统一提取（`errors.ts:51-60`）。
- `error.errorDetails`：资源保存（`src/modules/resources/crud.js:228-237`）与 MCP 创建（`src/modules/mcp/core/shared.js:17-18`），由 `serverFieldIssues` 解析（`web/src/pages/resources/ai-model/editor-api-errors.ts:8-27`）。
- `error.field` 单字段：MCP token（`src/modules/mcp/token-store/store.js:53-59`），由 `extractMcpFieldErrors` 解析（`web/src/components/mcp/endpoint.ts:101-116`）。
- `error.errors`：monitor/notification/ai-admin 等，元素可能是字符串或 `{message}`（`src/modules/monitor-services/handlers.js:64-67,80-82`；`src/modules/ai-admin/handlers.js:85-99`）。
后果：新建 AI 集群对话框只读 `err.fieldErrors`（`web/src/pages/resources/ai-models/new-ai-cluster-dialog.tsx:150-157`），而资源创建返回 `errorDetails`，服务端字段错误无法落到表单；密码修改也只读 `fieldErrors`（`web/src/pages/settings/appearance/use-password-submit.ts:38-45`），后端并不返回该字段。【判断】统一 `{error:{code,message,fieldErrors:[{path,message}],requestId,details}}`；前端只保留一个 RHF 映射器。

**F14 `errors[]` 元素类型未归一**【事实】`ApiError.errors` 用 `String(item)`（`errors.ts:62-69`），后端节假日返回 `errors:[{message}]`（`src/modules/ai-admin/handlers.js:87-99`），会变成 `"[object Object]"`；设置页另写了同时接受 string/object 的解析器（`web/src/pages/settings/settings-errors.ts:16-30`）。【判断】统一为字符串数组或对象数组二选一，推荐 `fieldErrors` + 顶层 `message`，删除 `errors[]`。

**F15 空集合分页 `totalPages` 后端给 0、前端强改 1**【事实】审计日志 `totalPages=Math.ceil(total/size)` 可为 0（`src/modules/logs/queries/audit.js:52,77-83`）；前端 `Math.max(1, ...)` 修正（`web/src/pages/logs/log-model.ts:217-227`）。【判断】新契约定义 `totalPages>=1`（或统一 `pagination.hasMore`），前端兜底删除。

### 2.4 密钥与敏感数据

**F16 聚合列表/详情下发明文 `accessToken`，但只有 profile 聚合下发 `stats.hasAccessToken`**【事实】行映射保留 `accessToken`（`src/modules/aggregates/stats/rows.js:126`），`serializeAggregate` 原样展开（`src/modules/aggregates/core/stats.js:16-27`）；`hasAccessToken` 只写进 profile 的 stats（同文件 44-52）。前端在响应进 Query 缓存前把 token 抽到内存 vault，并给非 profile 聚合补 `stats.hasAccessToken=true`（`web/src/lib/api/sanitize.ts:5-18`）；卡片/链接弹窗依赖该布尔重建完整链接（`aggregate-token.ts:13-26`、`aggregate-link-dialog.tsx:32-64`）。【判断】这是把「应该由服务端拥有的密钥与链接生成」搬到前端。3.0 应：任何列表/详情不返回 token，只返回 `hasAccessToken`（所有 kind 一致）；完整链接由 `POST /aggregates/{id}/links` 返回；`secret-vault.ts`、`sanitize.ts`、`withToken` 的大部分逻辑可删。

### 2.5 URL 前缀与部署前缀

**F17 `/deck/api` 硬编码 + `/api` 二次改写**【事实】见 1.1；路径字符串全部以 `/api/` 写（`resources.ts:14` 等），实际 URL 由 client 拼接（client.ts:117,135）。同仓另一处又硬编码完整 `/deck/api`（`profile-editor-state.ts:81`）。【判断】3.0 用单一 `apiBase()`：`import.meta.env.BASE_URL` 去尾斜杠 + `/api/v1`；删除 `path.startsWith('/api/')` 兼容分支，端点定义直接写相对资源路径。

**F18 部署前缀靠 pathname 嗅探**【事实】`hostBaseUrl` 判断 `pathname.startsWith('/deck')` 才加前缀（`web/src/pages/monitor/hosts/hosts-command.ts:8-14`）；状态页地址却始终用 `origin + /status-page/...`（`status-page-hooks.ts:12-16`）；聚合链接用 `origin + publicPath`（`aggregate-model.ts:511-515`）。【判断】API 在 `/deck` 下、公开内容默认在根路径，是两套前缀。3.0 必须明确一个部署前缀（或公开内容也走同一 base），前端全部改用 `BASE_URL`，不要再嗅探 pathname。

**F19 硬编码/复刻公开路径**【事实】前端在缺 `publicPath` 时自行拼 `/cc/<slug>`（`ai-access-dialog.tsx:60`）、`/profile/<slug>.yaml`（`profile-model.ts:314`）、`/sub/<slug>`（`subscription-list.tsx:97`）；后端规则在 `src/modules/aggregates/core/formats.js:5-23`。【判断】后端应始终返回绝对 `publicUrl`（或至少 `publicPath` 非空），前端删除三条 fallback；规则只保留一份。

### 2.6 前端兜底/兼容分支（可删）

**F20 订阅保存的 `response.subscription ?? response`**【事实】创建与更新都返回 `{subscription,...}`（`src/modules/subscriptions/crud.js:77,133-136`）；前端仍保留退回整包的分支（`web/src/pages/aggregates/subscription-editor-state.ts:70-74`）。【判断】死分支，删除。

**F21 通知测试的 `envelope.result ?? payload`**【事实】后端恒定 `{result}`（`src/modules/notifications/handlers.js:117-141`）；前端双形状（`web/src/pages/settings/notify/notify-model.ts:261-264`）。【判断】死分支。

**F22 warning 的 string 分支**【事实】后端公开地址 warning 恒为 `{code,message}` 或 null（`src/http/public-base.js:7-14`）；前端仍接受 string 并为 React error #31 兜底（`web/src/lib/warning-text.ts:4-19`）。【判断】3.0 后端 schema 固定为对象，前端只取 message。

**F23 校验/日志/保险箱的旧形状解析**【事实】`normalizeValidation` 接受 `items` 或 `issues`、错误项接受 `message/msg/detail`（`validation-model.ts:33-66`）；通知投递接受 `event/eventType/eventLabel`、`result/status`、`reason/error`（`log-model.ts:238-249`）；`stripAccessToken` 注释保留「字段缺失无法判断」分支（`secret-vault.ts:31-47`）。【判断】这些都是针对旧后端或多版本响应的防御，新契约生成类型后应整段删除。

**F24 MCP 列表同时下发内置项两次，前端兼容两种形状**【事实】后端 `items=[builtin,...external]` 又额外给 `builtin`（`src/modules/mcp/servers.js:54-66`）；前端 `data.builtin ?? items.find(...)`（`web/src/pages/mcp/servers/server-model.ts:355-360`）。【判断】3.0 二选一：`items` 只放外部、`builtin` 单列，或全部放 `items`；删除 fallback。

**F25 死选项/死方法**【事实】`RequestOptions.raw` 只在 client 内实现（client.ts:13,137-140），无调用；15 个客户端方法无页面调用（1.2）。【判断】新 client 不保留 `raw`，按新契约重新生成方法后自然淘汰死方法。

**F26 主题旧键迁移**【事实】`configdeck:theme` 迁移与 `neon -> dark` 回写（`web/src/lib/theme.ts:10,24-34`）。【判断】新项目没有旧用户，直接删。

### 2.7 同一业务规则前后端各写一遍（漂移风险）

| 规则 | 前端 | 后端 | 现状/判断 |
| --- | --- | --- | --- |
| slug 形状与保留字 | `web/src/pages/mcp/servers/server-model.ts:47-69`；`aggregations/aggregation-model.ts:193-230` | `src/shared/slug.js:37-55`；`src/modules/mcp/mcp-slugs.js:10-27` | 【事实】当前 14 个保留字、56 长度一致；【判断】两套字面量，新增保留字必漂移，应由 schema/常量包生成 |
| 聚合访问密钥最短 6 位/必填 | `web/src/pages/aggregates/aggregate-token.ts:5-42` | `src/modules/aggregates/normalize/common.js:72-77` | 【事实】一致；【判断】只保留后端为准，前端仅 UX 提示 |
| AI 预算上下限/小数/软阈值 | `web/src/lib/ai-model-budget.ts:7-116` | `src/shared/ai/budget-config.js:12-18,148-175` | 【事实】常量与文案逐字复制；【判断】schema 生成，前端不复写 |
| MCP Token 名称/限流 | `web/src/components/mcp/token-model.ts:69,71,89-117` | `src/modules/mcp/token-store/normalize.js:7-10,30-33`；`store.js:52-59` | 【事实】64/1–600 一致；【判断】同上 |
| 监控名称/分组/间隔/超时/重试 | `web/src/pages/monitor/services/service-form-model.ts:5-7,148-233` | `src/modules/monitor-services/validation.js:3-4,34-55,84-100` | 【事实】32/20/2000/60–300 等一致；【判断】常量双份 |
| 通知渠道校验（URL、Token、签名、ntfy、Bark、Gotify） | `web/src/pages/settings/notify/notify-validation.ts:1-200` | `src/modules/notifications/normalize/index.js`、`normalize/readers.js` | 【事实】大段规则与文案重复；【判断】前端校验必然滞后于后端新增规则 |
| 日志 kind/range/status 枚举与中文标签 | `web/src/pages/logs/logs-labels.ts:8-58` | `src/modules/logs/queries/filters.js:12-23`；`src/modules/logs/queries/audit.js:10` | 【事实】集合一致；【判断】标签/排序手工维护 |
| 通知事件枚举/标签 | `web/src/pages/settings/notify/notify-model.ts:16-41` | `src/modules/notifications/core/constants.js:5-40` | 【事实】10 个事件一致，后端多内部 `test`；【判断】枚举复制 |
| AI 模型类型/场景映射 | `web/src/lib/ai-models.ts:43-90` | `src/shared/ai/protocol/catalog-model-info.js:8-18`；`catalog-model.js:48` | 【事实】8 类与场景表一致；【判断】注释已承认「与后端保持一致」是人工约定 |
| AI 端点/价格/有效类型推导 | `web/src/lib/ai-endpoints.ts`（392 行）、`ai-models.ts`（357 行）、`ai-model-pricing.ts`（170 行）、`form-read.ts`（259 行） | `src/modules/resources/ai-config/*`、`src/shared/ai/protocol/*` | 【判断】前端约 1.7k 行在复算「有效端点/有效类型/有效价格」；3.0 应由后端给有效值，前端只编辑原始值 |
| 聚合公开路径/链接格式/格式选项 | `aggregate-model.ts:511-518`；`aggregate-link-dialog.tsx:40-51`；`ai-access-dialog.tsx:60`；`profile-model.ts:314`；`subscription-list.tsx:97` | `src/modules/aggregates/core/formats.js:5-23`；`src/modules/subscriptions/link.js:26-117` | 【判断】前端复刻路径、query、token 拼接；订阅已由服务端返回完整 URL，聚合没有，造成两套模式 |
| 订阅名称编解码 | 调用处统一 `encodeURIComponent`（`aggregates.ts:55-76`、`checks.ts:18-33`） | `decodeURIComponent` 一次（`src/http/route-params.js:9-15`），路由 `(.+)`（`subscriptions.js:31-57`） | 【事实】当前依赖旧 router 不解码 `%2F`；【判断】Fastify 会预解码，见 §4 第 17 项 |

## 3. 前端架构现状与 3.0 建议

### 3.1 数据层（事实 + 判断）

【事实】client 只有 152 行，能力已覆盖 JSON/文件/错误/401/查询串，但存在：路径前缀二次改写、`raw` 死选项、无默认超时、错误体解析与页面解析重复（`client.ts:22-30,66-93,134-152`）。【事实】类型层 8 个文件全部手写，`JsonObject` 在 `web/src` 出现 392 次（页面内 218 次），`as unknown as`/`as any` 23 处（如 `use-create-resource.ts:24`、`version-diff-panel.tsx:36`、`use-book-source-data.ts:15-43`）。【判断】手写类型已经无法跟随后端，3.0 应改为 schema 单一事实源：

1. Fastify 路由用 TypeBox/JSON Schema 定义 body/query/response；构建时产出 OpenAPI 3.1。
2. 前端用 `openapi-typescript` 生成类型 + `openapi-fetch`（或 orval 生成 React Query hooks）；禁止手写 `api-types`。
3. 统一的 `request` 只负责：base URL、CSRF、错误映射、超时、401、文件下载；端点不再拼 `/deck`。
4. 错误模型固定 `{error:{code,message,fieldErrors:[{path,message}],requestId,details}}`；`Retry-After` 只读头；前端一个 `ApiError` 解析器。
5. `withQuery` 换成 schema 驱动的参数序列化（数组用重复键、布尔只发 `true/false`），禁止隐式 `String(array)`。

### 3.2 React Query（事实 + 判断）

【事实】190 个 `useQuery`、45 个 `useMutation`、0 个 `useInfiniteQuery`；72 处手写 `invalidateQueries`、9 处 `setQueryData`；`queryKeys.ts` 只有 40 个键（`web/src/lib/query-keys.ts:1-48`），但全仓 `queryKey:` 出现 137 次，且存在不在键工厂里的临时键：`['subscription-check-run', runId]`（`subscription-checks-dialog.tsx:92`）、`['tvbox-check-run', runId]`（`tvbox-check-dialog.tsx:63`）、`['book-source-checks', ...]`（`use-book-source-data.ts:23,30,36,45`）、`['mcp', endpoint.type, id, 'tools']`（`tools-dialog-controller.ts:88-90`）、`['mcp','aggregations']`（`use-token-actions.ts:19`）。【判断】手工失效是 F1/F2 与多页面数据陈旧的放大器。建议：
- 由生成物按「资源类型 + 规范化参数」生成 query key，所有读取/失效共用；禁止字符串数组。
- mutation 统一 `invalidateByResource('resources')` 等函数，不再逐处猜前缀。
- 长任务（体检/同步）改为单一 `jobs/{id}` 查询，所有页面共享同一 key。
- 默认 `staleTime` 由端点 schema 决定（列表短、设置长），不要全局 15s 兜底（`query-client.ts:3-22`）。

### 3.3 URL 状态与全局状态（事实 + 判断）

【事实】路由是 `createHashRouter`（`web/src/app/router.tsx:2,24`）；筛选/分页大量放 query（`logs-url.ts`、`services-url-state.ts`、`hosts-url-state.ts`、`use-editor-section.ts`）；全局状态只有内存 sidebar store（`shell-store.ts:1-40`），无 Zustand/Redux；敏感内容只放内存 vault（`secret-vault.ts:1-5`），不写 localStorage（`editor-draft.ts:8`、`use-ai-chat.ts:95`）。【判断】这套方向正确，3.0 保留 HashRouter + URL 筛选 + 内存敏感态；需要统一每个列表页的 URL 参数 schema，由生成的路由定义驱动，避免 logs/monitor/mcp 各写一套解析。

### 3.4 表单校验（事实 + 判断）

【事实】12 个源文件直接 `import zod`，覆盖登录/资源新建/AI 模型/设置/通知等；同时后端有对应校验（见 2.7）。前端通过 `serverFieldIssues`/`fieldErrors`/`apiErrorMessages` 三种方式接服务端错误。【判断】保留 zod 做即时 UX，但规则应由共享 schema 生成（或直接使用后端 JSON Schema 的前端子集），并且只保留一个「服务端 fieldErrors -> RHF」映射；前端不再维护第二套长度/枚举/格式常量。

### 3.5 下载/上传（事实 + 判断）

【事实】三种下载：`requestFile`（host 脚本/tar.gz，`monitor.ts:48-67`）、`<a download>`（profile YAML，`profile-editor-state.ts:79-83`）、`window.open`（状态页，`status-page-hooks.ts:109`）；无上传封装。【判断】统一 `download(path, {fallbackName})`：走 `requestFile`、解析 `Content-Disposition`、复用 401/错误处理；状态页/公开链接由服务端返回完整 URL，前端只负责打开。上传若 3.0 需要，直接 `FormData` + 同一个 client，禁止另起 fetch。

### 3.6 认证（事实 + 判断）

【事实】Cookie 会话 `HttpOnly; SameSite=Lax`，HTTPS 时 `Secure`（`src/modules/auth/session.js:36-47`）；前端 `credentials:'same-origin'`，401 统一清 vault/Query 缓存并跳登录（`auth-effects.tsx:13-22`、`client.ts:89-93`）；`/api/auth/me`、login、setup 跳过 401 处理器（`auth.ts:4-19`）。当前没有 CSRF token 或 `Origin` 校验。【判断】3.0 按 backend 审计 §7.4 加 CSRF（双提交 token 或 `Origin`/`Sec-Fetch-Site` 校验）；client 统一附带 CSRF 头；保留 `skipAuthHandler` 白名单。

### 3.7 建议保留/删除的边界

保留：HashRouter、React Query、RHF+zod（仅 UX）、内存敏感态、按域拆 API 文件、统一 ApiError 思路。
删除/替换：手写 `api-types`、`JsonObject` 大范围使用、路径二次改写、三套下载、两套校验模型、四个错误提取器、`secret-vault` + `sanitize`、部署前缀嗅探、公开路径 fallback、死客户端方法。

## 4. 前端依赖旧后端行为：重写时必须同步改的位置

| # | 依赖的旧行为 | 前端位置 | 3.0 改动 |
| --- | --- | --- | --- |
| 1 | 管理 API 在 `/deck/api`，且 client 把 `/api` 改写成 `/deck/api` | `client.ts:5,117,135`；`vite.config.ts:14,21` | 改成唯一 base（`/api/v1`），所有模块路径去掉 `/api` 假设 |
| 2 | 聚合 profile 下载是 GET + 硬编码路径 | `profile-editor-state.ts:79-83` | 改用 download helper 或新端点 |
| 3 | 部署前缀可从 pathname 推断 `/deck` | `hosts-command.ts:8-14` | 使用 `import.meta.env.BASE_URL` |
| 4 | 状态页公开路径固定在根 `/status-page/*` | `status-page-hooks.ts:12-16` | 与后端确认根路径或 base 前缀，统一 URL 生成 |
| 5 | 聚合公开链接由前端拼路径/query/token | `aggregate-model.ts:511-518`；`aggregate-link-dialog.tsx:40-64`；`withToken` 两处（`aggregate-model.ts:517`、`status-page-hooks.ts:18`） | 服务端返回完整 URL；删除前端拼接 |
| 6 | `publicPath` 可能为空，前端可回退 `/cc/`、`/profile/`、`/sub/` | `ai-access-dialog.tsx:60`、`profile-model.ts:314`、`subscription-list.tsx:97` | 后端保证 `publicUrl`；删除 fallback |
| 7 | 聚合响应带明文 accessToken，profile 才有 stats.hasAccessToken | `sanitize.ts:5-18`、`aggregate-token.ts:13-26` | 全 kind 返回 `hasAccessToken`，不返回 token；删 sanitize |
| 8 | 体检 run 可能被 `{run}` 包裹，也可能被前端当扁平 | `subscription-checks-dialog.tsx:91-108`、`tvbox-check-dialog.tsx:62-69,122-135` | 统一作业资源契约；这两处必须重写 |
| 9 | 429 的等待秒数可能在 body 顶层 | `client.ts:82-87`、`use-holiday-remote.ts:28-31` | 只读 `Retry-After` |
| 10 | 错误字段可能在 `fieldErrors`/`errorDetails`/`field`/`errors[]` | `errors.ts:51-70`、`editor-api-errors.ts:8-27`、`endpoint.ts:101-116`、`settings-errors.ts:16-30` | 一个 `fieldErrors[{path,message}]` |
| 11 | 资源校验 `items[].errors` 是字符串数组 | `validation-model.ts:19-70` | 改用数字+issues 或统一 details |
| 12 | 资源导入返回预览对象 | `resources.ts:23-24`、`use-create-resource.ts:12-28` | 新增 ImportPreview 类型 |
| 13 | 资源恢复返回 `{resource}` | `resources.ts:37-41` | 新返回类型/204 |
| 14 | 版本 diff 返回 `{from,to,diff}` | `api-types/resources.ts:177-182`、`version-diff.ts:17-27` | 生成真实 diff schema |
| 15 | `resource.tvbox` 是 `{sites,lives}` | `api-types/resources.ts:90-94`、`tvbox-panel-dialogs.tsx:19` | 改为模板字段类型 |
| 16 | 通知渠道/投递字段是 hasConfig/maskedConfig/event/status/error | `api-types/settings.ts:36-57`、`notify-model.ts:78-93`、`log-model.ts:238-249` | 按实际 schema 生成 |
| 17 | 订阅名称以 `encodeURIComponent` 进入 `(.+)` 路由，后端单次解码 | `aggregates.ts:55-76`；`checks.ts:18-33`；后端 `route-params.js:9-15`、`subscriptions.js:31-57` | Fastify 预解码 `%2F`；改为不可变 ID/单段 `:name` 且禁止解码后含 `/` |
| 18 | 列表分页用 `limit`，版本页用 `page/pageSize/hasMore` | `checks.ts:6-7,20-21`；`api-types/resources.ts:165-175` | 统一 `pagination` 对象 |
| 19 | 开关是 PATCH body `{enabled}` | `aggregates.ts:24-28`、`settings.ts:26-30`、`subscriptions` 的 `aggregates.ts:68-72` | 按新契约改 `PUT .../enabled` 或动作端点 |
| 20 | 删除用 DELETE + body `{confirmName}` | `monitor.ts:29-30,74-75` | 改 query/If-Match/专用 confirm 动作 |
| 21 | 安装脚本/离线包用 `x-subdeck-base` 头 | `monitor.ts:53-66` | 若改 query/body 需同步 |
| 22 | 聚合启停不需要 revision | `aggregates.ts:24-28` | 若引入 If-Match 必须补 |
| 23 | 日志过滤参数是 snake_case `resource_id/resource_slug` | `access-combo.ts:26-28` | 统一 camelCase 或 schema 生成 |
| 24 | `withQuery` 把数组隐式 `String(array)`、空串省略 | `client.ts:22-30`；调用方 `kind-fields-book-source.tsx:129-133`、`use-book-source-start.ts:16-18` | schema 驱动序列化 |
| 25 | 审计日志空集合 `totalPages:0` | `log-model.ts:217-227` | 后端定义 >=1 或前端删除兜底 |
| 26 | 主题旧键 `configdeck:theme` 存在 | `theme.ts:10,24-34` | 新项目删除迁移 |
| 27 | warning 可能是字符串 | `warning-text.ts:11` | 只接受对象/null |
| 28 | MCP 列表内置项可能在 items 或 builtin | `server-model.ts:355-360` | 只保留一种 |
| 29 | 通知测试返回 `{result}` | `notify-model.ts:261-264` | 扁平或统一 data |
| 30 | 订阅保存返回 `{subscription}` | `subscription-editor-state.ts:70-74` | 统一 `{data}` |

## 5. 可删除/可重写的兼容代码清单

1. `web/src/lib/api/sanitize.ts` 整个文件（F16/F19）；`secret-vault.ts` 在链接服务端化后可删。
2. `web/src/pages/resources/list/validation-model.ts` 整套（F9），复用 `settings/service/validation-model.ts` 或生成类型。
3. `web/src/lib/api-types/*` 中的 `LoginResult`、`OneTimeLinkResponse`、`SubStoreSubscription`、`SubscriptionCheckItem`（无引用）、`TvboxConfig`、`NotificationChannel`、`NotificationDelivery`、`ResourceVersionDiff`（F7/F8/F6）。
4. client 的 `raw` 分支（client.ts:13,137-140）与 `/api/` 前缀改写（client.ts:117,135）。
5. `saveSubscription` 的 `response.subscription ?? response`（subscription-editor-state.ts:70-74）。
6. `readTestResult` 的 `envelope.result ?? payload`（notify-model.ts:263）。
7. `warningText` 的 string 分支（warning-text.ts:11）。
8. `normalizeValidation` 的 `items/issues` 与 `message/msg/detail` 兼容（validation-model.ts:33-66）。
9. 通知投递的 `event/eventType/eventLabel` 等别名（log-model.ts:238-249）。
10. `mcpServerParts` 的 `data.builtin ?? items.find(...)`（server-model.ts:355-360）。
11. `theme.ts` 的 `configdeck:theme` 与 `neon` 迁移（theme.ts:10,24-34）。
12. 15 个无调用客户端方法（1.2）及对应后端死路由（与 backend 审计 §6 合并处理）。
13. `aggregateUrl`/`withToken`/`formatLink` 的前端 URL 拼装（aggregate-model.ts:511-518、aggregate-link-dialog.tsx:40-64）。
14. 两套 `withToken`（aggregate-model.ts:517、status-page-hooks.ts:18）合并。
15. `ApiError.errors`（errors.ts:62-70）与页面级重复的 `apiErrorMessages`/`serverFieldIssues`/`extractMcpFieldErrors` 合并为一个映射器。

## 6. 最重要的 5 个发现

1. 体检任务的响应包裹方向相反：后端 `{run}`，聚合页前端当扁平对象读，导致「全部体检」拿不到 runId、TVBox 弹窗进度为空（`subscription-checks-dialog.tsx:91-108`、`tvbox-check-dialog.tsx:62-69` 对 `src/modules/subscription-checks/handlers.js:41-45`、`src/modules/tvbox-checks/core/detail.js:51-57`）。
2. 前端类型系统已与后端脱节：import、restore、diff、tvbox、notification、validation 六类响应存在声明与实际不符，靠 `as unknown as` 和页面本地模型维持，必须改成 schema 生成类型（`resources.ts:23-44`、`api-types/settings.ts:36-57`、`resources/list/validation-model.ts:19-70`、`src/modules/resources/resource-audit.js:24-35`）。
3. 错误契约有四套字段错误约定和一个位置错误的 `retryAfterSeconds`；前端相应有四个提取器，且新 AI 集群/密码表单读 `fieldErrors` 而后端给 `errorDetails`/无字段（`errors.ts:51-70`、`editor-api-errors.ts:8-27`、`endpoint.ts:101-116`、`src/http/response.js:24-26`）。
4. 聚合列表/详情返回明文 accessToken，却只给 profile 下发 hasAccessToken；前端用 `sanitize.ts` 抽 token 到内存并伪造布尔，这是服务端契约缺陷而非前端应做的兼容（`src/modules/aggregates/stats/rows.js:126`、`stats/stats.js:44-52`、`sanitize.ts:5-18`）。
5. 同一业务规则普遍双写：slug、预算、密钥长度、监控/通知校验、日志枚举、AI 类型与有效价格、公开链接拼装；前端约 1.7k 行在复算后端语义，3.0 应以 Fastify schema/OpenAPI 为单一事实源并删除这些兼容代码（`ai-model-budget.ts:7-116` 对 `shared/ai/budget-config.js:12-18`；`notify-validation.ts:1-200` 对 `notifications/normalize/readers.js`；`aggregate-link-dialog.tsx:40-64` 对 `subscriptions/link.js:88-117`）。
