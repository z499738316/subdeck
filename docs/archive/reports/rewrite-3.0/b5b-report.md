---
status: archived
owner: dev
updated: 2026-12-05
canonical_for: []
supersedes: []
---

# 3.0-B5b MCP 管理与网关迁移报告

- 基线：`a2d0a53`（B0–B5a 已提交），分支 `feat/fastify-3.0`；应用版本以 `package.json` 为准。
- 范围：`/api/v1/mcp/*` 管理面 37 操作/24 路径（根与 `/deck` 双挂载）+ 公开网关 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` 冻结迁移 + 3.0 数据/注入 seam。
- 非范围：前端页面/数据层（B6）、生产入口切换与旧层删除（B7）、MCP 后台巡检/聚合到期钩子/通知派发（B7）、发布部署。

## 1. 结论

1. 管理面按 3.0 惯例重写成 37 操作/24 路径：统一 `{data}`/`{data,pagination,meta?}`、201+Location、204、错误模型（`fieldErrors` + 白名单 `details.tool`）、默认 CSRF、路由级限流（读 120/写 30/动作与导出 10 每分钟/IP）、字段白名单与写审计。管理写审计 `detail` 走按 action 的键白名单，不含上游 host/IP/URL 或凭据；`lastError` 与上游错误共用强脱敏（URL、host:port、裸 IP/IPv6、域名、localhost、连字符单标签主机名、`authorization:`/`api_key=` 等，裸单标签主机名为已知残余）。旧 `/api/mcp/*`、`/deck/api/mcp/*` 在新应用 404，无别名。
2. 网关 `/mcp` 根路径逐方法显式注册（GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS），`onRequest` 在 body 解析前 `reply.hijack()`，逐字节保持旧协议：四 SSE 头/首帧/25s 心跳/撤销轮换停用删除关流、Bearer-only、绑定/启停 403、404→405→认证顺序、415/413（声明+chunked）/200 解析错误/400 数组/202 通知、cursor 100、20k/64k 截断、四维限流。7 方法之外的请求（TRACE/PROPFIND/MKCOL 等）由 notFound 兜底复用同一协议处理器，仍输出 405/404 JSON。`/mcp` 不进 OpenAPI/前端类型，`/deck/mcp` 与 `/mcpfoo` 保持非网关。
3. 数据：只消费 3.0 baseline 9 张 mcp 表（8 copy + `mcp_tool_cache` reset）；`ensureMcpProfiles()` 在 `initDb` 后幂等播种；内置 id=0 为虚拟端点，只改 settings `mcp_builtin_enabled`。所有 db/crypto/fetch/clock/publicUrl/audit/notification 均由组合根注入，SSE 注册表/限流桶/stdio 状态每 app 实例；B5b 通知 seam 默认强制 no-op（B7 需显式打开）。
4. 契约：`contracts/openapi.json` 120 路径/157 操作（MCP 24/37），两次生成逐字节一致；`/mcp` 0 命中。`npm run typecheck` 通过。
5. 旧层零改动：`server.js`、`src/app.js`、旧 `src/http/**`、`web/src/pages`、`public/`、`package.json`、锁文件相对 `a2d0a53` 无 diff；旧 `test/mcp-*.test.js` 全量通过。

## 2. `/mcp` 冻结清单

- 路径：`/mcp`（= `/mcp/s/subdeck`）、`/mcp/s/<单段>`、`/mcp/g/<单段>`；`/mcp/`、`/mcp/x`、多段、超长 slug、`%zz` → 404 JSON `-32004 endpoint_not_found`；`/mcpfoo` → 外层 `text/plain` 404；`/deck/mcp` 非网关；根注册、不随 `/deck` 双挂载。
- 方法：GET SSE、POST JSON-RPC；其他方法 405 + `Allow: GET, POST` + 协议 JSON；HEAD 无 body。判定顺序：路径→端点→方法→认证→绑定→启停→Content-Type→大小→JSON。7 方法之外的方法同样进入协议出口（notFound 兜底），不落外层纯文本 404。
- SSE：`text/event-stream; charset=utf-8`、`no-store`、`keep-alive`、`X-Accel-Buffering: no`；首帧 `event: endpoint\ndata: <请求路径>\n\n`；25s `: keep-alive\n\n`（定时器 `unref`）；忽略 `Accept`；无 CORS。聚合自然到期由既有心跳周期检查并以 `endpoint_disabled` 关流（不新增后台巡检）。
- 认证/绑定：只认 `Authorization: Bearer`；401 + `WWW-Authenticate: Bearer` + `mcp.denied`；绑定不符 403 `token_endpoint_mismatch`；内置停用 403 `server_disabled`，资源/聚合停用或到期 403 `endpoint_disabled`（停用不写审计）。
- 关流：撤销/轮换/停用/删除先写 `event: message` + `notifications/tools/list_changed` + `params.reason`（`token_revoked`/`token_rotated`/`endpoint_disabled`/`endpoint_deleted`/`server_disabled`）再 EOF；注册表与心跳清理；同 Token 可重连；Token 自然过期不关流（冻结现状）；聚合自然到期在心跳周期按 `endpoint_disabled` 关流。
- JSON-RPC：`^application/json\b`；1 MiB 局部上限（声明与 chunked 双检）；坏 JSON/空 body HTTP 200 `-32700 parse_error`；数组 400 `-32600 invalid_request`；合法通知 202 空 body；方法白名单 `initialize/ping/tools/list/tools/call`；cursor base64url 十进制偏移、每页 100、末页省略；内置结果 20k/64k，上游 `tools/call` 结果同样按 20k/64k 截断；`tools/call` 四维限流 429 `-32000 rate_limited` + `Retry-After`；聚合 `tools/list` 成员并发上限 4。
- 横切：不写 `access_logs`；只写 `mcp.call|denied|rate_limited`；保留旧安全三头，新增 `x-request-id`/`Permissions-Policy`/条件 HSTS；无 CORS/重定向/`Content-Disposition`。

## 3. 管理面旧 → 新（摘要）

| 旧 | 新 |
| --- | --- |
| `/api/mcp/*`、`/deck/api/mcp/*` | `/api/v1/mcp/*`、`/deck/api/v1/mcp/*`（旧 404） |
| `GET /tokens/preview` | 删除，只保留 `GET /preview` |
| `POST /tokens/:id/revoke` | 删除，只保留 `DELETE /tokens/{id}`（204 幂等） |
| `.../check`、`.../test-call`、`.../reset`、`.../rotate` | `.../actions/<verb>` |
| `{items}`/`{server}`/`{ok:true}` | `{data}`/`{data,pagination,meta?}`，创建 201+Location，删除 204 |
| `error.field`/`error.tool` 平铺 | `fieldErrors`；`details.tool`（白名单 code） |
| 无分页/无 CSRF/无限流 | `page/pageSize`（默认 50、上限 200）、默认 CSRF、路由限流 |
| `builtinOnly`、`confirmDelete`、`expiryDays`、`validity`、`scopes` | 删除；`target=resource&id=0`、`confirm=true`、`expiresInDays`/`permanent` |
| `GET /servers/{id}/tokens` 对不存在端点返回空列表 | 404（id=0 除外） |

## 4. 9 张 mcp 表处置

| 表 | 处置 |
| --- | --- |
| `mcp_servers`（16 列） | copy；保留 id/slug/`config_cipher`/启停/检查状态 |
| `mcp_profiles`（7 列） | copy；启动幂等播种 4 个内置 Profile，不覆盖既有行 |
| `mcp_profile_tools`（3 列） | copy |
| `mcp_tool_prefs`（4 列） | copy；`server_id=0` 内置；新工具默认关闭 |
| `mcp_tokens`（15 列） | copy；哈希/12 位前缀/绑定/限流/撤销/到期不重置 |
| `mcp_aggregations`（8 列） | copy；到期视为停用 |
| `mcp_aggregation_servers`（14 列） | copy；FK `ON DELETE CASCADE` |
| `mcp_aggregation_tools`（4 列） | copy；默认关闭 |
| `mcp_tool_cache`（6 列） | derived/reset；迁移后为空，由 check/tools 重新填充 |

不新增表/列；`mcp_schema_version` settings marker 不进入 3.0。

## 5. 注入 seam 与 import 图

- 组合根：`src/composition/b5b-services.js`（`buildB5bRuntime` + `createB5bServices`）、`src/composition/runtime-services.js`（服务装配）。
- 注入：3.0 `db`、平台 `crypto`（`keyPresent`/`encryptSecret`/`decryptSecret`，缺 key fail-closed 503，不生成新 key；含 Token 创建/轮换）、`fetchImpl`（所有管理 check/test-call/tools 与网关上游；`globalThis.fetch` poison 0 调用）、`clock`、`publicUrl`（B4 seam）、`auditWriter`、`notification`（B5b 强制 no-op，`notificationsEnabled:true` 才启用）。
- 每实例：SSE 注册表、四维限流桶、stdio 并发/锁/重启冷却、Token `lastUsed` memo、工具缓存均不跨实例。
- B5b 可达静态 import 图 0 命中：旧 `src/db.js`、`src/infra/{crypto,paths,public-url}.js`、`src/logs.js`、`src/notifications.js`、旧根门面 `src/mcp*.js`、旧 `src/http/**`、`src/modules/ai-tools/{service,legacy-data}.js`。允许的纯模块在图中：`src/shared/token-format.js`、`src/shared/aggregate-expiry.js`、`src/modules/ai-tools/core.js`。
- 已知例外：`src/modules/ai-tools/data.js` 保留 `createRequire` + `require('./legacy-data.js')` 的懒加载兜底（不在静态 import 边）；B5b 组合根注入 `ctx.data`，测试断言该分支不执行（poison DATA_DIR/双实例）。

## 6. 测试证据（研发自测）

- 定向：`node --no-warnings --test test/fastify-b5b-mcp-*.test.js` → 67 通过 / 0 失败（含 25s 心跳真实端口用例与返工安全用例）。
- 旧回归：`node --no-warnings --test test/mcp-*.test.js` → 343 通过 / 0 失败（6 skipped）。
- 契约：`npm run contract:generate` ×2 逐字节一致；120 路径/157 操作，MCP 24/37，`/mcp` 0 命中；`npm run typecheck` 通过。
- `npm test`：4203 tests，4165 通过 / 0 失败 / 38 skipped，退出 0。
- `npm run gate:dev`：9/9 通过（diff/docs/lint/lint:all/format/typecheck/build:web/size/ui:check）；ui:check 36 组合 0 违规、0 豁免。
- 详见任务 `03-dev.md`。

## 7. B6 输入

- 使用 `web/src/lib/contracts/generated.ts`；新增 `McpServerView`/`McpAggregationView`/`McpTokenView` 等类型。
- 删除旧 `/api/mcp/*`、`{items}`/`{ok:true}` 解析、`limit`、`builtinOnly`、`confirmDelete`、`expiryDays`/`validity`、Token `token` 同值字段；适配 204、201+Location、`fieldErrors`、`details.tool`、分页。
- 内置端点 id=0 只能启停；Tool 列表/开关三形态保持不变（prefs、category+enabled、tools+categories）。

## 8. B7 输入

- 删除旧 MCP 路由/根门面/旧测试快照；接线 MCP 5 分钟巡检、聚合到期自动停用钩子、通知派发（B5b 已强制 no-op；B7 需通过 `notificationsEnabled:true` 显式打开）。
- 切换生产入口到 Fastify 装配；更新 `docs/ai-assistant-mcp.md` 的代码证据索引。
- 部署层需为 `/mcp` 配置连接/速率限制；`secret.key` 与 `subdeck.db` 必须成对备份。

## 9. 已知限制（冻结/接受）

1. 已建立 SSE 不因 Token 自然过期关闭（旧实现无过期轮询）；聚合自然到期已由心跳周期按 `endpoint_disabled` 关流。
2. 默认无 SSE 连接数/单 IP/空闲超时硬上限（D2 裁决），依赖部署层；只保证心跳 `unref`、断开清理、注册表归零、每实例隔离。
3. 管理面不引入 ETag/If-Match（MCP 表无 revision，单管理员最后写入）。
4. 网关未认证 401 每次写 `mcp.denied`，存在日志洪泛面（旧契约，部署层限流）。
5. 未知 slug 404 先于鉴权，可枚举 slug（旧契约）。
6. `/export` 明文导出为 GET（无 CSRF，靠同源策略 + no-store + `confirm=true`）；保持 JSON、无文件名（D3）。
7. stdio 是管理员授权任意命令执行，shell/`-c` 检查只防误用，不构成沙箱；`env -S`/解释器边界登记为信任模型。
8. `tools/list` 非 `tools/call` 方法无路由级限流（旧契约）；聚合成员上游会话并发已限制为 4，单上游响应仍有 4 MiB/1 MiB 上限。
9. SSE 首帧/心跳/关流依赖真实端口；框架级 `%zz`/超长在 `external-framework` 出口按协议 404。
10. 错误文本脱敏覆盖 URL、host:port、裸 IP/IPv6、域名、localhost、连字符单标签主机名与常见凭据赋值；不含符号的裸单标签主机名（如 `intranet`）无法与普通 prose 区分，仍属残余。管理审计 detail 走键白名单，不含上游 host/URL/凭据。
