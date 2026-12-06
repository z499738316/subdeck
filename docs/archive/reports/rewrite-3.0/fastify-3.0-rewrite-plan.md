---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0：后端 Fastify 原生重写方案

- 日期：2026-12-04
- 状态：方案与调研完成，骨架已落地，待流水线接手
- 分支：`feat/fastify-3.0`（基于 2.10.2 / `9652e8e`）
- 目标版本：3.0.0（不兼容变更）

## 1. 背景与目标

用户 2026-12-04 决定：

1. 后端从自研 `node:http` 路由彻底改为 **Fastify 原生**。
2. 不保留兼容层，不搞新旧双轨；最终代码里不能有自研 HTTP 轮子。
3. 门禁、规范、Docker、依赖声明同步改造。
4. 当作新系统实现旧系统功能，行为契约由测试保证。
5. 业务功能（订阅、聚合、AI 网关、MCP、监控）不变。

## 2. 结论摘要

- 自研 HTTP 层只有约 1,562 行，但 `/api` 实际有 **174 条路由**、15 个模块含 HTTP handler。
- 最大风险不在 CRUD，而在：`/cc` AI 网关（SSE/二进制/ASR raw multipart）、`/mcp`（GET SSE + raw JSON-RPC）、`monitor-hosts`（tar.gz/二进制流）、公开订阅（ETag/304/HEAD/12 条后缀路径）。
- 84 个后端测试通过真实端口 `spawn server.js`，是行为契约资产，重写后可直接复用。
- 零依赖由 4 个测试 + Dockerfile 硬编码，必须同步改为「运行时依赖白名单」。
- Fastify 5 的若干默认行为与旧入口不同，已用 PoC 验证并给出配置（见第 5 节）。

## 3. 现状调研

### 3.1 入口与分发

- `server.js`：`http.createServer(app.handleRequest)`，负责启动编排与优雅退出。
- `src/composition/app.js`：`createApp()` 组装 handler 依赖、AI 网关、路由表、请求入口。
- `src/http/server.js`：单入口按固定顺序分发：
  `/health` → `/deck` → `/cc` → `/mcp` → `/status-page` → `/i` → 公开订阅 → `/api` → 静态 → 404。
- `src/http/router.js`：线性扫描路由表，按 method + 字符串/正则匹配，调用 `(req, res, { params, query })`。
- `src/http/body.js`：`readJson`（8MB）、`readRawBody`（ASR 25MB、60s 超时）。
- `src/http/response.js`：`sendJson/sendText/sendError` 直接 `writeHead/end`。
- `src/http/static.js`：自研静态文件、CSP、路径穿越防护、HEAD。
- `src/http/middleware/access-token.js`：当前无任何 import，属未使用代码，可直接删除。
- `src/http/middleware/error.js`：`withErrorHandler`。

### 3.2 路由规模

- `/api` 路由 **174 条**，其中 `auth:false` **13 条**（auth 4 条 + 主机公开上报/资产 9 条）。
- 22 个路由文件（20 个定义路由 + `index.js` 装配 + `route.js` 构造器）。
- 公开路径 12 条（订阅输出），走 `public-routes.js` 手工 `pathname.match` 分发。
- `/cc` 约 19 种方法/子路径组合；`/mcp` 3 条路径（GET SSE / POST JSON-RPC）。

### 3.3 模块清单（31 个，15 个含 HTTP）

| 难度 | 模块 | 端点数 | 特殊点 |
|---|---|---|---|
| 高 | ai-gateway | 约 19 种 `/cc` | SSE、二进制、ASR raw multipart 25MB、32MB JSON、CORS、abort/499 |
| 高 | mcp | 39 管理 + 3 网关 | GET SSE、raw JSON-RPC 1MB、心跳、流注册表、token 撤销 |
| 高 | monitor-hosts | 19（7 管理 + 3 接入 + 9 公开） | tar.gz / agent 二进制 pipe、HEAD、短链 `/i/:id`、32KB 严格 JSON、限流 |
| 高 | subscriptions | 9 管理 + 12 公开 | ETag/304/HEAD/CORS、后缀路径、token 优先级 |
| 中 | resources | 25 | 大量正则参数、`URLSearchParams`、8MB body |
| 中 | aggregates | 15 | YAML 下载、profile 版本、AI 预算 |
| 中 | auth | 4 | Set-Cookie、Secure、登录限流、客户端 IP |
| 中 | book-source-checks | 10 | CSV 导出 |
| 中 | monitor-services | 13 + 状态页 | HTML 状态页、HEAD、token |
| 中 | logs | 3 | 访问日志 `res.socket.bytesWritten`、499、finish/close |
| 低 | notifications | 8 | 纯 JSON |
| 低 | ai-admin | 13 | 纯 JSON |
| 低 | settings / subscription-checks / tvbox-checks / vm-metrics | 3/5/6/2 | 纯 JSON |
| 无 HTTP | aggregate-versions、ai-assistant、ai-tools、audit-detail、holidays、legado、mcp-server、profile、proxy、rule-formats、slug、substore、tvbox、tvbox-aggregates、versions | 0 | 纯库，随依赖方回归 |

### 3.4 自研轮子清单（最终全部删除）

`src/http/router.js`、`body.js`、`response.js`、`static.js`、`http-conditional.js`、`public-base.js`、`public-content.js`、`route-params.js`、`middleware/error.js`、`middleware/access-token.js`、`src/http/server.js`。

`src/composition/app.js` 的 `createApp/handleApi/createRequestHandler` 装配整体替换为 Fastify。

## 4. 目标架构

```
server.js                        # buildApp() + listen + 优雅关闭
src/app.js                       # re-export buildApp
src/composition/fastify-app.js   # Fastify 实例、插件、路由注册（组装根）
src/http/fastify/                # 自写 Fastify 插件
  query-parser.js                # 重复键取第一个
  json-parser.js                 # 空 body → {}，非法 JSON → 400
  security.js                    # 全局安全头
  errors.js                      # HttpError 映射 + 404（/api 与公开路径两套）
  health.js                      # /health
src/http/fastify/routes/         # 按域拆分的 Fastify 路由插件
src/modules/*/fastify-handlers.js # Fastify handler (request, reply)
src/modules/*/core|service        # 业务层保留，不依赖 HTTP
```

依赖（Fastify 5 线，已安装）：

- `fastify 5.12.8`
- `@fastify/static 8.3.0`（不要用 11.x，它跟随 Fastify 6 alpha）
- `@fastify/cookie 11.1.5`

### 4.1 关键映射

| 旧 | 新 |
|---|---|
| `createRequestHandler` 分发 | Fastify 路由树 + `setNotFoundHandler` |
| `readJson` | `request.body`（bodyLimit 8MB） |
| `readRawBody` | `addContentTypeParser(parseAs:'buffer')`（`/cc` ASR 32MB） |
| `sendJson/sendText/sendError` | `reply.code().send()` + `setErrorHandler` |
| 全局安全头 | `onRequest` hook |
| 路由 `auth: true` | 路由级 `preHandler` 会话 guard |
| 自研 cookie | `@fastify/cookie`（Secure 仍看 `request.raw.socket.encrypted`） |
| 静态 `serveStatic` | `@fastify/static`（`setHeaders` 加 CSP，排除 `/agent`） |
| 代理 socket | `fastify.routing(req, res)` 挂独立 `http.Server`，保留 `TRUSTED_PROXY_SOCKET` 标记 |
| SSE/流式（`/cc`、`/mcp`） | `reply.hijack()` + `reply.raw`（框架原生逃生通道） |
| 404 | `setNotFoundHandler`：`/api`、`/deck/api` → JSON；其他 → text |
| 错误体 | `setErrorHandler` → `{ error: { message, ...extra } }` |

## 5. 已验证的 Fastify 行为（PoC）

在 `/tmp/fastify-probe` 用 Fastify 5.12.8 实测：

1. `:slug` 能匹配 `abc.yaml`，参数值含后缀，需要在 handler 内拆后缀。
2. `%2F`、`%20` 会被 find-my-way 自动解码（无关闭选项）。公开订阅 `decodeName` 需改为幂等，并单独处理双重编码边界。
3. 参数默认上限 100，`maxParamLength: 4096` 后 501 字符才 414；`frameworkErrors` 可定制 414 错误体。
4. 空 JSON body 默认 400；自定义 `application/json` parser 返回 `{}` 可恢复旧行为。
5. 重复 query 默认变数组；自定义 `querystringParser` 取第一个值，中文解码正确。
6. `exposeHeadRoutes: true` 会自动注册 HEAD；为逐项保持旧语义，设为 `false`，显式注册 HEAD。
7. `reply.hijack()` + `reply.raw` 可正常输出流式响应（chunked）。
8. `setErrorHandler` / `setNotFoundHandler` 可完全定制错误体。

推荐 Fastify 初始化选项：

```js
Fastify({
  logger: false,
  bodyLimit: 8 * 1024 * 1024,
  exposeHeadRoutes: false,
  routerOptions: {
    maxParamLength: 4096,
    querystringParser: parseFirstValueQuery,
  },
})
```

## 6. 分批迁移计划

| 批次 | 模块 | 端点 | 退出条件 |
|---|---|---|---|
| 1. 认证与基础 | auth、settings、logs、vm-metrics | 12 | Fastify 骨架、错误/404/安全头、会话 preHandler、访问日志、`/health` 就绪；4 模块 e2e 通过 |
| 2. 核心管理 API | resources、aggregates、subscriptions 管理面、notifications、ai-admin | 70 | 174 条中的核心 CRUD 行为一致；YAML、CSV、AI 预算、decodeName 边界通过 |
| 3. 体检与监控管理 | subscription-checks、book-source-checks、tvbox-checks、monitor-services 管理面、monitor-hosts 管理面 | 44 | CSV、`.sh`、tar.gz、HEAD、限流通过 |
| 4. 公开路由与静态 | subscriptions 公开、monitor-hosts 公开/短链、状态页、静态、`/health`、`/deck` | 12 + 9 + `/i` + `/status-page` | 304/HEAD/CORS/no-store 逐项一致 |
| 5. AI 网关 | ai-gateway、ai-assistant、ai-tools | 约 19 | SSE、二进制、ASR、错误协议、CORS、abort/499、32MB/25MB/1MB 上限 |
| 6. MCP | mcp、mcp-server | 39 + 3 | GET SSE、POST JSON-RPC、405、1MB、心跳、token 撤销关闭流 |
| 7. 收尾 | 删除旧 HTTP 层、门禁/规范/Docker/文档、3.0.0 | — | `gate:dev` / `gate:test` / `docs:check` 全绿 |

批次 6 不拆开：MCP 管理面与网关共享 `mcp-server`、工具链和 SSE 流注册表，拆开会产生半迁移状态。

### 6.1 `/deck` 前缀

需在批次 1 决策并验证：

- 方案 A：同一套路由插件注册两次（`/` 与 `/deck` 前缀）；
- 方案 B：`onRequest` 重写 URL，去掉 `/deck` 前缀后再匹配。

要求 `/deck/api`、`/deck/i`、`/deck/status-page` 与根路径完全一致。

## 7. 测试策略

### 保留（行为契约）

- 84 个真实端口 `spawn server.js` 测试，重点：notifications-api、handler-modules-api、ai-gateway-alerts-e2e、public-rules-path、conditional-request、server-entry-behavior、mcp-endpoints、mcp-p4-public-api、monitor-hosts-report、ai-gateway-nonchat-http、subscription-content-cache。
- 48 个 Playwright e2e。
- 纯领域/DB/characterization 测试。

### 重写（直接调 handler / fake req-res）

- `test/http-response.test.js`、`http-error-middleware.test.js`、`http-access-token.test.js`：改为 `buildApp()` + `app.inject()`。
- `test/runtime-logger.test.js`：改为 Fastify 错误处理器 + inject。
- AI 网关 7 个直接 handler 测试：保留协议断言，改为 inject。
- `monitor-services-api` / `monitor-service-security`：fake req/res 改为 inject 或 service 层。
- `logs` / `ai-gateway-abort-log` / `control-char-bom-validation`：改为 Fastify hook 或 `reply.raw` 测试。

### 删除或大幅改写（锁定旧实现）

- `root-facade-s6-6b-1/2/3.test.js`、`s6-closing-invariants.test.js`
- `handler-modules-contract.test.js`、`handler-modules-p2b.test.js`、`handler-modules-p2cd-contract.test.js`、`mcp-p4-contract.test.js` 中的路由快照/源码断言/依赖冻结部分
- 零依赖断言（4 处）改为「运行时依赖白名单」
- `test/helpers/route-registry.js` 的旧路由静态解析器

### 新增

- Fastify 路由契约（method/path/auth 集合，不依赖注册顺序）
- 错误/404/安全头/请求体上限/query 重复键/参数解码
- 静态文件、条件请求、SSE/流式、客户端中止 499
- 启动/关闭、Unix `PROXY_SOCKET`、SIGTERM

## 8. 门禁与规范改造清单

| 文件 | 修改 |
|---|---|
| `scripts/lib/layer-check.js` | `RESPONSE_HELPERS`、handler 例外、`COMPOSITION_ROOTS` 增加 Fastify 装配根；`src/http/fastify/**` 层级归属；删除 `src/http/public-content.js` 例外 |
| `scripts/check-size.js` | 逻辑不改；新路由文件必须按域拆分，守住 400 行/60 行 |
| `scripts/lib/gate-steps.mjs` | 测试命令不变则不改 |
| `.claude/project-profile.json` | `riskPaths` 增加 `src/http`、`src/composition`、新入口 |
| `AGENTS.md` | 删除「后端零 npm 运行时依赖」，改为「最小运行时依赖 + 白名单」；更新结构描述 |
| `docs/architecture.md` | 更新入口、目录地图、测试说明（上限 220 行） |
| `docs/coding-standards.md` | 更新依赖、分层、HTTP API、测试、门禁章节 |
| `docs/ai-assistant-mcp.md`、`.claude/agents/**`、`.claude/skills/ai-gateway-audit/SKILL.md` | 替换旧 `src/http/server.js`、`route.auth` 等路径描述 |
| `README.md` | 零依赖表述、项目结构、入口 |

## 9. 构建与依赖改造

- `Dockerfile`：运行阶段当前没有 `node_modules`。需新增 deps 阶段：
  `COPY package.json package-lock.json .npmrc` + `npm ci --omit=dev`，运行阶段 `COPY --from=deps /app/node_modules ./node_modules`。
- `.dockerignore` 保持排除宿主机 `node_modules`。
- `THIRD_PARTY_NOTICES.md`、`licenses/`：登记 Fastify 及其传递依赖。
- `package.json`：`dependencies` 已加入三件套；测试脚本不变。
- 需验证 `npm ci --omit=dev` 在 `legacy-peer-deps=true` 下可用，以及 Alpine 镜像构建。

## 10. 风险与待确认

1. Fastify 自动解码参数导致的二次解码边界（`%2F`、双重编码）。
2. `maxParamLength` 与超长 slug 的行为。
3. “参数 + 静态后缀”路由用 `:file` + 手工拆后缀，还是 find-my-way 正则参数。
4. `/api/substore/subscriptions/(.+)` 允许名称跨 `/`，需用通配路由。
5. 自动 HEAD 语义（已选 `exposeHeadRoutes: false` + 显式注册）。
6. `reply.hijack()` 后 `onResponse` / 日志钩子 / 超时钩子的行为。
7. 空 JSON body、重复 query 已用自定义 parser 解决，需行为测试锁定。
8. `/deck` 前缀方案（A/B 待验证）。
9. 是否允许 `reply.raw` 继续承担 SSE/流式（建议允许，这是框架原生能力，不是兼容层）。

## 11. 已落地内容（分支 `feat/fastify-3.0`）

新增：

- `src/composition/fastify-app.js`：`buildApp()`，Fastify 5 实例 + 全局插件
- `src/http/fastify/query-parser.js`：重复 query 取第一个
- `src/http/fastify/json-parser.js`：空 body → `{}`，非法 JSON → 400
- `src/http/fastify/security.js`：全局安全头
- `src/http/fastify/errors.js`：HttpError 映射、`/api` 与公开路径两套 404
- `src/http/fastify/health.js`：`/health` GET/HEAD/405
- `test/fastify-skeleton.test.js`：6 个测试，全部通过
- `package.json` / `package-lock.json`：Fastify 三件套

尚未开始：认证 guard、174 条路由迁移、旧层删除、测试/门禁/Docker 改造。

## 12. 给 Subdeck 助理的执行建议

1. 以此文档作为 00-request 的需求原文，按统一研发流程开任务（建议完整流程，风险高）。
2. 先跑一个 PoC 任务：批次 1（骨架 + auth + settings/logs/vm-metrics），验证 Fastify 骨架和 `/deck` 前缀方案。
3. 每批完成后必须跑 `gate:dev`，批次 5/6 额外跑真实端口与 e2e。
4. 旧 HTTP 层在批次 7 一次性删除，不在中间批次保留兼容层。
5. 3.0.0 发布前需完成 Docker 生产依赖安装、许可证登记、依赖白名单测试。
