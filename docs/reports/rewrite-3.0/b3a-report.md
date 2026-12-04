---
status: archived
owner: dev
updated: 2026-12-05
canonical_for: []
supersedes: []
---

# 3.0-B3a 基础域迁移报告（auth / settings / logs）

- 基线：`8988a4f`（B0 工程基线 + B1 契约横切 + B2 数据 3.0），分支 `feat/fastify-3.0`。
- 范围：auth 4、settings 12、logs 3，共 19 条 `/api/v1` 路由，同一插件双挂根与 `/deck`。
- 非范围：不切换生产入口、不改旧 HTTP/旧 DB/前端页面、不部署。

## 1. 结论

19 条路由全部落在 Fastify 3.0 结构上，使用 `initDb()` 返回的 3.0 baseline 连接；旧 HTTP 面
（`server.js`/`src/app.js`/`src/http/routes`/router/server/response/middleware）与
`web/src/pages` 相对 `8988a4f` 零 diff。业务规则通过“可注入实现 + 旧门面默认绑定旧依赖”
复用，未复制第二套密码哈希、登录限流、设置默认值、日志过滤 SQL 或节假日校验。

契约由 `contracts/index.js` 单一 registry 生成：OpenAPI 3.1 恰 19 条操作（17 条路径）、
无 `/deck` 重复与旧路径；前端类型为单文件 `generated.ts`（类型别名 + 该生成物的 printWidth override），两次生成逐字节一致。

## 2. 路由清单

| 域 | 路由 | 说明 |
| --- | --- | --- |
| auth | `POST /api/v1/auth/setup`、`POST /login`、`POST /logout`、`GET /me` | 复用 B1 handler；Cookie/限流/状态码沿用；审计统一 `auth.*`；`me` 补 `icpNumber/policeNumber` |
| settings | `GET/PUT /api/v1/settings` | `{data:{settings,publicBase}}`；PUT 全量语义校验后整单落库 |
| settings | `POST /settings/secrets/ai-key/reveal` | 唯一明文入口；no-store + `ai.key_reveal` 审计 |
| settings | `PUT /settings/password` | 400 `invalid_current_password`；10 次/60s/IP；改密清全部会话 |
| settings | `POST /settings/ai/test` | 5 次/60s/IP；使用 3.0 配置；固定 502/504 安全文案 |
| settings | `POST /ai/pricing/preview` | 2000 字符先限长；422 `invalid_expression` + `details:{index,length}` |
| settings | `GET/PUT /settings/ai-holidays`、`POST reset/refresh`、`PUT source`、`DELETE cache` | 覆盖/远程源/刷新/清缓存；审计不含原始 JSON |
| logs | `GET /api/v1/logs/access`、`/logs/audit`、`/stats/traffic` | `{data,pagination}`；pageSize 1–200；空集合 totalPages=1；严格 camelCase 参数 |

## 3. 旧 → 新不兼容

| 旧 | 新 |
| --- | --- |
| `/api/*` 路径 | `/api/v1/*`；旧路径在新应用 404 |
| `{settings,...}` / `{items,...}` / 裸 traffic / `{ok}` | `{data}` / `{data,pagination}`；logout/DELETE 204 |
| pageSize 10–100、空 totalPages=0、顶层 range/retentionDays | pageSize 1–200、空 totalPages=1、无旧顶层字段 |
| `resource_id`/`resource_slug`/`stream=1`/`tz`；非法值静默回落 | `resourceId`/`resourceSlug`/`stream=true`/`tzMinutes`；非法/未知 422 |
| `GET /api/settings/ai-key` | `POST /api/v1/settings/secrets/ai-key/reveal` |
| 设置请求 `checkAutoEnabled` 等 | `autoEnabled` 等（适配层映射旧 core） |
| `Number()`/`Boolean()` 宽松转换、非法忽略、部分写入 | 严格 boolean/integer/string；整单 422 不落字段；并发 last-write-wins |
| setup 校验 400、login 未初始化 503、通用密码错误 400 | setup 校验 422、未初始化 409、`invalid_current_password` |
| me 匿名 username `''`、无备案号 | username `null`，补 `icpNumber/policeNumber` |
| 节假日 PUT/reset 裸日历、cache 200 `{clearedYears,remote}` | 统一 `{data:...}`；cache 204 |
| AI test 502 详细上游提示 | 502 `upstream_error` / 504 `timeout` 固定安全文案 |
| 认证审计裸动作名 | 统一 `auth.setup/login/login_failed/logout` |

## 4. 数据适配

- 3.0 路由只使用 `buildApp({db})` 注入的 `initDb()` 连接；`buildApp()`（无 db）保持 B1 面，
  不注册 settings/logs/holidays，auth 仍为 B1 行为。
- settings 键值继续用 2.10.2 键名；加密继续 AES-256-GCM `v1` 格式，但 key 由平台
  `inspectSecretKeyFile` 只读加载（缺失时不生成，写密钥返回 500），不 import
  `src/infra/crypto.js` / `src/infra/paths.js`。
- `audit_logs.request_id` 由 3.0 写入显式填 `request.id`；旧 HTTP 写路径保持默认空串。
- `access_logs.request_id` 在 3.0 读接口映射为 `requestId`；B3a 不新增访问日志写入。
- `auth_sessions` 不读写，测试断言 0 行；会话仍为进程内内存。
- 节假日 refresh 使用注入的 `fetchForYear`（测试 stub）；生产 3.0 入口不启动后台调度，
  B7 切换时统一接线。派生表 `access_logs`/`holiday_cache`/`holiday_fetch_state` 迁移后为空
  是 B2 reset 语义，读接口返回合法空结构。
- 统计缓存按 service 实例关闭（3.0 路由 `cacheEnabled:false`），避免与旧库同进程串值。
- 2.10.2 夹具迁移路径验证：表 42、无 `family_*` 与 legacy 列、settings 密文可用夹具 key 解密、
  audit 可读、access/节假日缓存为空、迁移源 SHA 不变。

## 5. B1 补缺（B3a 范围）

- 502/504 固定安全文案 + `DEFAULT_CODE_BY_STATUS` 映射；未知 5xx code 回落 `internal_error`。
- `ApiError.details` 增加 `invalid_expression.{index,length}`，与 `unknown_query_parameter.{parameter}`
  一起白名单化。
- 审计/访问日志带 request_id；auth 审计动作统一 `auth.*`（B1 测试断言同步）。
- 限流桶按去 `/deck` 前缀的归一化路径共享，根/`deck` 不翻倍；`Retry-After` 只用响应头，
  domain 429 支持 `retryAfterSeconds`。
- 查询参数新增严格 integer/number 转换（AJV `coerceTypes:false` 前），非法值保持字符串由
  schema 返回 422。
- 无 db 的 `buildApp()` 不注册新业务路由；路由 manifest 增加 schema 供契约测试。

## 6. 契约产物

- `src/http/fastify/contracts/{index,auth,common,settings,holiday,logs,traffic}-contracts.js`：
  纯常量，无 Fastify/db/service/环境依赖。
- `contracts/openapi.json`：OpenAPI 3.1，标题 `Subdeck API (3.0)`，无 `servers`。
- `web/src/lib/contracts/generated.ts`（单文件紧凑类型别名）。
- `npm run contract:generate` 两次 sha256 一致；committed 生成物与重新生成一致；`npm run typecheck` 通过。

## 7. 已知限制与残余风险

- B3a 不启动 3.0 节假日后台调度；source 配置只改设置，调度仍由旧 HTTP 进程负责。
- 节假日覆盖：3.0 保存/读取统一 256KiB（保存前复检归一化文本）；3.0 source 响应上限 64KiB；
  旧门面/旧 HTTP 仍为覆盖 64KiB、source 1MB（本批不改旧行为）。
- `aiBaseUrl` 保存时校验 http(s)、无 userinfo、无空白、端口 1–65535；私网/回环按产品设计保留
  （本机 Ollama 等内网 AI 上游），重定向仍拒绝、错误体不泄 key/URL，残余为管理员信任模型。
- `secret.key` 缺失时写入 `aiApiKey` 在写库前失败并整单回滚（不产生半写字段）；生产需在
  B9 前确保 key 与库成对（0600）。
- 大偏移 `range=all` 审计查询与 200 条上限之外未加查询超时/路由限流，沿用 B1 残余登记。
- 真实 AI 上游与真实节假日源未在 B3a 验证；测试只用 loopback stub，属设计内。
- 生成类型为单文件紧凑别名，B6 直接从 `generated.ts` 导入。

## 8. 脱敏声明

新增/修改文件、契约产物、测试与文档均未包含真实 API Key/token/私钥/App Secret/密文/真实
公开 slug/域名/生产路径；夹具与测试使用 `example.test`、TEST-NET 与合成哨兵。
