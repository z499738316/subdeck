---
status: archived
owner: dev
updated: 2026-12-04
canonical_for: []
supersedes: []
---

# 3.0-B1 契约横切与 Fastify 装配报告

- 基线：2.10.2 / `9652e8e`，分支 `feat/fastify-3.0`；B0 工作区改动（未提交）是本任务起点。
- 范围：错误模型与 requestId、认证/Cookie/登录限流、CSRF/Origin、访问日志/499、安全头、404/405、body/query 语义、限流骨架、契约产物；生产入口仍是旧 HTTP，B1 不切换、不部署。
- 任务：`20261204145408-3-0-b1b2-契约横切与数据3-0`（B1 轨道）。

## 1. 结论

B1-AC-01..10 全部实现并有真实断言；定向测试 115 通过 / 0 失败（含更新后的 B0 5 个 fastify 测试），契约生成两次逐字节一致，旧 HTTP 路径零 diff，运行时依赖仍只有 `fastify` + `@fastify/cookie`。B2 数据/迁移不在本报告范围。

定向命令（2026-12-04 实测）：

```bash
node --no-warnings --test test/fastify-b1-*.test.js \
  test/fastify-skeleton.test.js test/fastify-deck-mount.test.js \
  test/fastify-auth-order.test.js test/fastify-static-contract.test.js \
  test/fastify-contract-generation.test.js
# tests 115 / pass 115 / fail 0
```

## 2. AC 覆盖矩阵

| AC | 实现 | 测试/证据 | 结果 |
| --- | --- | --- | --- |
| B1-AC-01 统一错误模型 | `src/http/fastify/errors.js`：`setErrorHandler` + `frameworkErrors` + 404/405；`fieldErrors` 恒数组，`details` 只允许参数名，500 固定文案 | `test/fastify-b1-errors.test.js`（400/401/403/404/405/409/412/413/415/422/429/500 形状、状态码、no-store、requestId、无 data/error 混用） | 通过 |
| B1-AC-02 requestId | `request-id.js`：严格正则透传，否则 UUID；onRequest 最早设头；frameworkErrors 手动补 | `test/fastify-b1-request-id.test.js`（合法 8/64/128 位、非法不反射、头体一致、跨请求唯一、日志同 ID、框架 400） | 通过 |
| B1-AC-03 认证/Cookie/限流/白名单 | `auth.js` guard + `auth-routes.js`：懒加载 `src/auth.js` 门面；setup/login/logout/me；登录限流复用 core attempts；Cookie 常量取服务 | `test/fastify-b1-auth.test.js`（真实回环端口 + 临时 DATA_DIR：未初始化/已初始化、201/409、401 同体、204 幂等、Cookie 属性、Secure、Domain、8MiB 先 401、6 次失败/60s、窗口恢复、成功重置、IP 隔离、并发 pending） | 通过 |
| B1-AC-04 CSRF/Origin | `csrf.js`：非 GET/HEAD `/api/v1` 与 `/deck/api/v1` 同源校验；严格 Origin/Sec-Fetch-Site；只信可信代理；豁免仅 `csrf === false` | `test/fastify-b1-csrf.test.js`（同源/SFS、跨站/null/畸形/冲突 403、GET/HEAD 放行、curl 无头、auth 写路由受保护、可信/不可信代理、Host 畸形） | 通过 |
| B1-AC-05 访问日志/499/bytes/hijack | `access-log.js`：路由严格 opt-in；onResponse + raw finish/close + onRequestAbort 幂等；hijack/499/bytes/firstByteMs/路径脱敏/sink 异常 | `test/fastify-b1-access-log.test.js`（真实端口、socket destroy、hijack 正常/半写、bytes 差值、路径/UA、sink 抛错、管理 API 与未匹配 404 不记） | 通过 |
| B1-AC-06 安全头 | `security.js`：四基础头 + 条件 HSTS + HTML CSP；onSend 兜底；frameworkErrors 手动补 | `test/fastify-b1-security-headers.test.js`（HTTP/可信代理 HTTPS、静态 HTML/JS、401/404/500/框架 400、CSP 无 unsafe-eval） | 通过 |
| B1-AC-07 404/405 与 Allow | `errors.js` 统一解码一次的 pathname 判定；405 只匹配显式 API 路由；静态 wildcard 不参与 | `test/fastify-b1-404-405.test.js`（根/`/deck`/编码 API、Allow 集合、HEAD 405、OPTIONS 无 CORS、`/health` 文本 405、公开 404 同字节） | 通过 |
| B1-AC-08 body/query 语义 | `request-guards.js`（媒体类型/无效 query）、`json-parser.js`（空 body/非法 JSON/危险键/深度）、`query-parser.js`（null-prototype/元数据/限长）、`query-semantics.js`（数组/严格布尔/未知参数/例外） | `test/fastify-b1-body-query.test.js`（415/400/422/413 Content-Length 与分块、空 body `{}`、未知字段、重复标量/数组/布尔、未知参数 details、空值、非法百分号、数量/长度上限） | 通过 |
| B1-AC-09 限流骨架 | `rate-limit.js`：有界桶、ip/subject 键（sha256）、窗口释放、注入时钟；登录限流仍由 auth service | `test/fastify-b1-rate-limit.test.js`（max/window、路由覆盖、`rateLimit:false`、subject 分桶、伪造 XFF、可信代理 IP、登录第 7 次 429 + Retry-After 60） | 通过 |
| B1-AC-10 边界/门禁/零依赖 | 未改旧 HTTP/旧 DB/`server.js`；无新增运行时依赖；仅 B1 契约生成物进入 `web/` | `git diff --exit-code 9652e8e -- server.js src/app.js src/http/server.js src/http/router.js src/http/routes src/http/static.js src/http/body.js src/http/response.js src/http/middleware src/db` → exit 0；`npm ls --omit=dev --depth=0` → `fastify`、`@fastify/cookie`；`web/src/lib/contracts/` 为唯一前端变化 | 通过（全量 `npm test`/`gate:dev` 由父研发统一执行） |

契约产物：`npm run contract:generate` 连续两次输出 sha256 一致（`contracts/openapi.json` 与 `web/src/lib/contracts/generated.ts` 均稳定）；OpenAPI 标题 `Subdeck API (B1)`，仅含 4 条 auth 路径与 `ApiError`/`FieldError`。

## 3. 错误码与状态码（B3–B5 可追加，不可改义）

| 状态 | code | 说明 |
| --- | --- | --- |
| 400 | `invalid_json` | JSON 语法错误 |
| 400 | `invalid_query` | query 编码/语法/数量/长度错误；框架 `FST_ERR_BAD_URL` 也映射到此 |
| 401 | `unauthorized` | guard 未登录/会话无效 |
| 401 | `invalid_credentials` | 登录失败（账号不存在与密码错误同一 body/code/时序） |
| 403 | `csrf_origin_mismatch` | 跨站写请求 |
| 403 | `forbidden` | 已认证但无权 |
| 404 | `not_found` | 管理 API 路径不存在 |
| 405 | `method_not_allowed` | 路径存在方法不符，必带 `Allow` |
| 409 | `already_initialized` / `not_initialized` / `conflict` | 已初始化 / 未初始化 / 资源冲突 |
| 412 | `precondition_failed` | 前置条件失败（B3 起） |
| 413 | `payload_too_large` | 超过 8 MiB |
| 414 | `uri_too_long` | 新增码；框架 `FST_ERR_MAX_PARAM_LENGTH`（`maxParamLength=4096`） |
| 415 | `unsupported_media_type` | 非空 body 缺/错 `Content-Type` |
| 422 | `validation_failed` | schema/类型/未知 body 字段/危险键/深度超限 |
| 422 | `unknown_query_parameter` | 未知 query 参数；`details` 仅 `{ parameter }` |
| 429 | `rate_limited` | 限流；`Retry-After` 只在响应头，整数秒 |
| 500 | `internal_error` | 未处理异常；固定文案，日志只记 name/code/requestId |
| 502/503/504 | `upstream_error` / `unavailable` / `timeout` | 只定义不发射（B5） |

错误响应恒为 `application/json; charset=utf-8` + `Cache-Control: no-store` + `x-request-id`；`fieldErrors` 恒数组；成功响应不含 `error`，错误响应不含 `data`。

## 4. 路由 config 冻结项

| 键 | 取值语义 | 默认 |
| --- | --- | --- |
| `auth` | 仅严格布尔 `false` 公开；其他值（含 `'false'`/`0`/`null`）一律受保护 | 受保护 |
| `csrf` | 仅严格布尔 `false` 豁免写请求同源校验；B1 无任何豁免 | 校验开启 |
| `accessLog` | 仅严格布尔 `true` 记录访问日志；管理 API 默认不记；未匹配 404 不记 | 不记录 |
| `rateLimit` | `false` 不限制；`{ max, windowMs, key: 'ip'\|'subject' }`；非法配置视为不限（骨架） | 不限 |
| `allowUnknownQuery` | 仅严格布尔 `true` 跳过该路由未知 query 参数拒绝；必须逐条登记 | 拒绝未知参数（仅当路由声明 querystring schema） |

405 判定只使用显式 API 路由清单（`/api`、`/deck/api` 前缀），排除静态 wildcard 与挂载根；`Allow` 按命中路由方法集输出。

## 5. 公开白名单

- `GET/HEAD /health`（非 GET/HEAD 仍文本 405）。
- 静态 `GET/HEAD` 根与 `/deck`（`/`、`/*`），`/agent/**` 不公开。
- `POST /api/v1/auth/setup|login|logout`、`GET /api/v1/auth/me`，根与 `/deck` 各一套。
- 无前缀/正则白名单；其余 `/api/v1/*` 默认受保护。
- 路由清单测试断言公开 API 集合恰为上述 8 项，且不存在 `csrf:false` 路由。

## 6. CSRF 豁免清单与 B4/B5 登记要求

- B1 公开设备 CSRF 豁免清单：**空**。
- B4/B5 接入公开设备写端点时必须：逐条路由 `config.csrf === false`（严格布尔）；在对应任务 03/报告登记端点、理由、替代防护与测试；禁止前缀/正则/通配豁免；auth 写路由永远不在豁免内；CSRF 仍先于鉴权与登录限流执行。

## 7. B3 接入说明

- 错误：业务路由抛 `HttpError(status, message, { code, fieldErrors?, details? })` 即走统一出口；未知异常自动 500；如需新错误码，先在 01/03 追加映射，不得复用语义不同的 code。
- requestId：请求对象上为 `request.id`；响应头 `x-request-id`；错误体 `error.requestId`；访问日志 `record.requestId`；认证审计事件 `event.requestId`。业务日志请使用同一字段名。
- 访问日志：只有 `config.accessLog === true` 的路由记录；字段 `createdAt/method/path/status/bytes/durationMs/ip/userAgent/requestId/firstByteMs`；499 表示客户端断开且响应未完成；`bytes` 为 socket 写字节差值；路径去 query、解码一次、去尾斜杠、剥控制字符、视频签名占位。
- 认证：只 import `src/auth.js` 门面；Cookie 名/有效期取服务导出的 `SESSION_COOKIE`/`SESSION_MAX_AGE`；会话仍在内存（重启失效）；不要直接 import `src/modules/auth/core/**` 或 handlers。
- 路由声明：写 body 的路由用 `schema.body` 并设置 `additionalProperties: false`（未知字段 422）；query 需要数组/布尔语义时声明 `schema.querystring`；未知参数默认 422，例外逐条 `config.allowUnknownQuery = true`（若 schema 同时写了 `additionalProperties: false`，未知键会在校验前被移除）。
- 限流：公开面用 `config.rateLimit`；`key: 'subject'` 只对 Authorization/x-api-key/Cookie 值做 sha256，原始 token 不入键；登录限流继续由 auth service 负责，不叠加通用桶。
- 契约：请求/响应 schema 放 `src/http/fastify/contracts/`；`npm run contract:generate` 重生成 `contracts/openapi.json` 与 `web/src/lib/contracts/generated.ts`，生成物不手改。
- 装配：`registerSurface` 同时挂根与 `/deck`；新业务插件应保持现有横切顺序（cookie → requestId → security → access-log → csrf → auth → body/query 准入 → rate limit → 错误处理器 → parser → query 语义 → surface）。

## 8. 已知限制与残余风险

- DNS rebinding：CSRF 只比较 Origin 与 Host/可信转发 Host；若攻击者域名解析到本机，Origin==Host 仍会通过。产品取舍见 `prep/security-threats.md` §8；B1 未引入额外允许来源配置。
- 无 Origin/Sec-Fetch-Site 的非浏览器客户端（如 curl）放行，但仍需认证；这是 AC 默认口径。
- 直连 TLS 未覆盖：HSTS/Secure 只通过可信代理 `x-forwarded-proto: https` 实测；`socket.encrypted` 分支未用自签证书验证。
- 旧会话不保留：3.0 切换后需重新登录（内存会话，重启失效）；B1 不引入 DB 会话。
- 方法不符且 body 超限时，Fastify 默认路由会先解析 body，可能返回 413 而非 405；小/无 body 的 405 契约不受影响。
- `frameworkErrors` 覆盖非法 URL/超长参数/异步约束；其他内部错误（序列化失败等）仍由 `setErrorHandler` 处理，未逐一构造夹具验证。
- 限流为单进程内存骨架：无分布式/多实例一致性；登录限流仍是单 IP 语义（IPv6 轮换不在骨架内）。
- 例外路由若 schema 声明 `additionalProperties: false`，未知参数会在校验前被移除（handler 看不到）；需要读取未知参数的业务路由应避免该 schema 组合。
- 访问日志默认关闭，只有显式 opt-in 的公开路由记录；扫描器未匹配 404 不记录，避免日志洪泛。
- 静态层新增点文件拒绝（B0 安全项）；未来若需公开 `.well-known` 等点文件，需在 B7 显式放行并补测试。
- 未验证：`PROXY_SOCKET`/`PROXY_SECRET` 的 CSRF 分支（复用 `src/infra/client-ip.js` 既有实现与测试）、并发 setup、生产升级旧会话（按设计必然失效）。
- `COOKIE_DOMAIN` 通过 `buildApp({ cookieDomain })` 可注入（默认读 `infra/config`），用于测试 Cookie Domain；生产仍以环境变量为准。

## 9. 脱敏扫描

对 B1 源码、契约产物、生成类型与 B1 测试执行：

```bash
rg -n "sk-[A-Za-z0-9]{20,}|hk_[A-Za-z0-9]{20,}|spt_[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY|Bearer [A-Za-z0-9._-]{12,}" <B1 paths>   # 0 hits
rg -n "/data/myProject|/data/subdeck|subdeck\.db|secret\.key" <B1 paths>                                                     # 0 hits
```

结论：无真实密钥/token/生产路径/真实 slug；测试中的泄漏断言使用 `/srv/...` 合成路径与拼接的假密钥前缀，不构成真实凭据。
