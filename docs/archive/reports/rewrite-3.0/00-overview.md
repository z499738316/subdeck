---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0 彻底重写：调研总览与决策建议

- 日期：2026-12-04
- 分支：`feat/fastify-3.0`（基于 2.10.2 / `9652e8e`）
- 输入：`docs/reports/rewrite-3.0/fastify-3.0-rewrite-plan.md`（前序调研）+ 本轮 5 份专项审计
- 结论：**3.0 不是“后端换 Fastify”，而是四条轨道同时推进：HTTP 层重写、API 契约重设、前端数据层重写、数据/开源基建。** 用户要求的“不做兼容”适用于内部实现与内部 API；外部协议、已分发 URL 和数据资产必须冻结/迁移，否则 3.0 上线即打断现有设备与客户端。

## 1. 专项报告索引

| 报告 | 覆盖 |
| --- | --- |
| `backend-contract-audit.md` | 174 条 `/api` 全量清单、外部契约识别、契约分裂证据、统一 API 草案、旧→新对照 |
| `frontend-contract-audit.md` | 159 个客户端方法、前后端不一致 26 项、前端补偿代码、可删清单、生成类型建议 |
| `data-runtime-audit.md` | 41 张表、迁移机制、配置/启动/关闭/日志、`secret.key` 风险、D1–D10 决策清单 |
| `open-source-gap.md` | 仓库脱敏、许可证/CLA、CI/镜像、Docker、安全基线、社区文件、P0/P1/P2 |
| `tests-gates-audit.md` | 335 后端测试/48 e2e 分类、锁旧实现清单、门禁耦合、测试迁移顺序 |

## 2. “不做兼容”的准确边界（最重要）

用户明确“不要兼容、当作新项目”。但“兼容”有两种，必须分开：

### 2.1 必须冻结：外部契约（改了就断现有用户）

| 契约 | 为什么不能改 |
| --- | --- |
| `/cc/<slug>/*`（Anthropic/OpenAI 协议） | Claude Code、CC Switch、OpenAI SDK 已按协议接入；SSE、二进制、错误体、CORS、`/api/hello` 探测都是协议行为 |
| `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` | MCP 客户端的 JSON-RPC/SSE 契约；Token 与端点绑定 |
| 12 条公开订阅路径（`/sub`、`/profile`、`/rules`、`/tvbox`、`/booksource`、`/opml`、`/raw`） | 用户设备里已经配置；含后缀、`?target=`、`?token=`、ETag/304/HEAD/CORS |
| `/i/<id>` | 已生成的安装命令内嵌该短链 |
| `/status-page/<slug>` | 用户已分享的公开状态页 |
| `/health` | 容器编排/反向代理探活 |
| `/api/host/report`、`/api/host/agent/<version>/*` | 已部署的采集器二进制不会随 3.0 立即升级 |
| `/deck` 部署前缀 | Docker healthcheck、反向代理 location、agent BaseURL 都依赖 |

**处理方式**：这些路径在 3.0 内部可以用全新实现（Fastify 插件、独立 handler），但对外行为逐字节保持。这不是“兼容层”，是协议实现。

### 2.2 应当重写：内部实现契约（不保留旧代码）

- 174 条 `/api` 的 URL、方法、错误体、分页、响应包裹、认证细节：全部按新规范重设。
- 前端 159 个客户端方法、8 个手写类型文件、4 个错误提取器、30 处依赖旧形状的页面逻辑：随新契约同步改。
- 旧 `src/http/*` 自研层：批次完成后一次性删除，不保留双轨。
- 不做旧 `/api` 别名、不做旧响应字段回退、不做前端 `?? fallback`、不做“新旧字段都读”。

### 2.3 必须迁移：数据资产（“不做兼容”≠ 丢数据）

代码不兼容 ≠ 数据可重置。以下必须一次性、有备份、可回滚地迁移到 3.0：

- `resources`、`aggregates`、`ai_upstream_keys`、`ai_usage_counters`
- MCP 配置/Token、`hosts`/`service_monitors`、`notification_channels`
- `resource_versions`/`aggregate_versions`、`settings`
- **`secret.key` 必须原样保留**，否则所有密文列无法恢复
- 公开 slug、Token 哈希、订阅名、监控目标保持原值

可清空的只有派生数据（缓存、体检历史、`host_samples`、`service_heartbeats`、访问日志），且需用户确认。

## 3. 你没提到、但 3.0 必须一起处理的问题

按严重度排序，前 7 项是“会在上线/开源时直接爆”的。

### P0-1 前端已经有真实运行时缺陷，不只是“不一致”

- `POST /api/subscription-checks/run-all` 返回 `{run}`，前端读 `run.runId`，导致“全部体检”拿不到 runId、进度不启动（`web/src/pages/aggregates/subscription-checks-dialog.tsx:91-108`）。
- `GET /api/tvbox-checks/runs/:id` 返回 `{run,checks,...}`，聚合页弹窗按扁平 `run` 读取，进度永远空白（`web/src/pages/aggregates/tvbox-check-dialog.tsx:62-69`）。
- 这不是改个类型就能解决，3.0 必须统一“作业资源”契约并补真实端口测试。

### P0-2 聚合 `accessToken` 明文下发，前端用 `sanitize.ts` 擦屁股

- 列表/详情返回明文 `accessToken`，但只有 profile 聚合下发 `stats.hasAccessToken`；前端在响应进 Query 缓存前把 token 抽到内存并伪造布尔（`src/modules/aggregates/stats/rows.js:126`、`web/src/lib/api/sanitize.ts:5-18`）。
- 3.0 应：任何列表/详情不返回 token，只返回 `hasAccessToken`；完整链接由服务端 `POST .../links` 生成。前端 `secret-vault.ts`、`sanitize.ts` 大部分可删。

### P0-3 `secret.key` 缺失会静默重建，生产密文慢性损坏

- 当前只在“文件存在但长度不是 32 字节”时拒绝启动；文件不存在会生成新 key（`src/infra/crypto.js:34-60`、`src/infra/lifecycle.js:84-98`）。
- 后果：AI Key、通知配置、MCP 配置、主机 token、监控目标、资源版本历史逐步不可解密。
- 3.0 必须 fail-fast：库中存在任一密文列时，要求 key 存在且能解密样例，否则拒绝启动并给恢复指引。

### P0-4 开源前仓库本身就是“生产环境说明书”

- `.claude/` 部署手册记录生产主机、SSH 端口、域名、镜像仓库、凭据路径；`docs/usage.md` 有真实内网 IP；CHANGELOG/归档含真实生产域名；git 历史作者是公司邮箱。
- 直接 public = 暴露生产拓扑。建议 3.0 使用**全新 git 历史**（旧仓库私有归档），公开前统一脱敏为 `example.com`/占位 IP。

### P0-5 Docker 运行镜像没有 `node_modules`，接 Fastify 启动即挂

- 运行阶段只复制 `package.json`/`server.js`/`src`（`Dockerfile:96-120`），2.x 零依赖掩盖了问题。
- 另外构建强制要求 Ed25519 采集器私钥（`Dockerfile:48-58`），外部用户无法自行构建。
- 3.0 必须加 deps 阶段 `npm ci --omit=dev`，并决定“官方签名镜像 / 开发构建”双路径。

### P0-6 `@fastify/static` 8.x 有 high 漏洞，Fastify 5 线无修复版

- `npm audit`：1 high + 2 moderate；修复版本是 `@fastify/static@11`，但它依赖 `fastify-plugin ^6`，属于 Fastify 6 生态（Fastify 6 仍是 alpha）。
- 不能带 high 漏洞开源。建议：自写极简静态插件（现有 `src/http/static.js` 只有 86 行，需求是 public 目录 + CSP + 缓存 + 路径穿越防护），或直接用 `@fastify/send` 发送；不引入 `@fastify/static`。
- 若坚持用官方插件，则必须升 Fastify 6，不建议在 3.0 用 alpha。

### P0-7 GET 有写库副作用 + 密钥通过 GET 读取

- `GET /api/aggregates/:id/profile/preview|download` 和公开 `GET /profile/<slug>.yaml` 会插入隐藏聚合行（`src/modules/aggregates/profile.js:29,48`、`modules/profile/content/links.js:37-65`）。
- `GET /api/settings/ai-key`、`GET /api/resources/:id/ai-key` 直接下发密钥。
- 3.0 应改为显式 `POST .../actions/prepare-links`、`POST .../secrets/:name/reveal`，GET 保持无副作用。

### P1 级（重写时顺手做）

- 认证 guard 必须用 `onRequest`，不能用 `preHandler`：Fastify 的 body 在 `preHandler` 之前已解析，会破坏“未登录不消费 8MB body”的现有安全属性。
- 公开内容补 `Vary: X-Access-Token, X-Token` 与 `OPTIONS` 预检；否则 CDN/跨域缓存会错。
- 管理 API 补 CSRF/`Origin`/`Sec-Fetch-Site` 校验；JSON body 校验 `Content-Type`（415）；补 HSTS/Permissions-Policy；Cookie 可改 `__Host-` 前缀。
- 统一错误模型：`{error:{code,message,fieldErrors,requestId,details}}`；`Retry-After` 只放响应头。
- 统一查询参数：camelCase、严格布尔 `true/false`、数组用重复键、未知参数 422。
- 删除死路由/重复路由：`PUT /api/resources/:id/ai-budget`（永久 400）、`GET /api/mcp/tokens/preview` 与 `/api/mcp/preview` 重复、`POST /api/mcp/tokens/:id/revoke` 与 `DELETE` 重复、host report 六条 405 别名。
- 测试/门禁当前是红的（docs:check 6 错、format:check 1 文件）——本轮已修复；但 4 处“零依赖/依赖冻结”断言会在加 Fastify 时立刻阻断 `gate:test`，必须改成“运行时依赖白名单”。
- e2e 对 SSE/流式 0 覆盖；`/cc` SSE、`/mcp` GET SSE、公开订阅条件请求目前主要靠后端真实端口测试保护，3.0 必须补契约测试。

## 4. 3.0 目标架构

```
server.js                         # 只做 listen/信号/启动编排
src/app.js                        # re-export buildApp
src/composition/fastify-app.js    # Fastify 实例、插件、路由插件注册（唯一装配根）
src/http/fastify/
  query-parser.js                 # 重复键取首值
  json-parser.js                  # 空 body → {}，非法 JSON → 400，Content-Type 校验
  security.js                     # 安全头（HSTS/CSP 头/Referrer/Frame）
  errors.js                       # HttpError → 统一错误体 + requestId
  auth.js                         # onRequest 会话 guard（按路由配置白名单）
  access-log.js                   # onResponse/onRequestAbort/raw close，499/bytes
  static.js                       # 自写静态层（替代有漏洞的 @fastify/static）
  routes/<domain>.js              # 按域拆分的 Fastify 路由插件
src/modules/<domain>/
  core|service                    # 纯业务，不依赖 HTTP
  schema.js                       # TypeBox/JSON Schema（body/query/response）
  fastify-handlers.js             # 只做 request/reply 适配
```

关键原则：

1. **Schema 是单一事实源**：路由 schema 同时承担运行时校验、OpenAPI 3.1 生成、前端类型生成。这样能消掉前端约 1.7k 行重复业务规则（slug、预算、通知校验、AI 有效价格等）。
2. **业务层不依赖 HTTP**：`core|service` 只收普通对象；handler 只做协议适配。这样 `inject` 测试和领域测试都稳定。
3. **外部协议独立插件**：`/cc`、`/mcp`、公开订阅、`/i`、`/status-page`、agent 产物各自一个插件，用 `reply.hijack()`/`reply.raw` 处理 SSE/流式/二进制；错误体由协议适配器生成，不走全局 `setErrorHandler`。
4. **`/deck` 前缀**：用 Fastify 插件前缀同时注册 API/状态页/短链/静态（方案 A），不做 URL 重写；需要 PoC 验证与根路径完全一致。
5. **不要开 Fastify 默认 pino 请求日志**：会绕过现有脱敏与“访问日志只记公开请求”的口径；保留自研 logger，Fastify 只做协议层。
6. **DB 初始化显式化**：`buildApp()` 里 `await initDb()`，不要靠 import 副作用；迁移失败即退出。

## 5. 新 API 契约（内部 API，全部可改）

- 前缀：`/api/v1`，同一插件挂 `/api/v1` 与 `/deck/api/v1`（部署别名，不是兼容层）。
- 资源：小写 kebab、集合复数、参数 `{id}`；订阅等含 `/` 的名称改为不可变 ID，禁止 `(.+)` 通配。
- 动作：`POST .../{id}/actions/<verb>`；开关统一 `PUT .../{id}/enabled`（严格布尔），不再 PATCH/POST 三套并存。
- 成功：单资源 `{data}`，集合 `{data,pagination}`；创建 201 + `Location`；删除 204；异步任务 202 + `Location: /api/v1/jobs/{id}`。
- 错误：`{error:{code,message,fieldErrors:[{path,message}],requestId,details}}`；状态码 400/401/403/404/405+Allow/409/412/413/415/422/429+Retry-After/5xx。
- 分页：统一 `page/pageSize`（默认 50，最大 200），响应只给 `pagination`；日志可另加 cursor，但不得再混用 `limit`。
- 并发：`ETag` + `If-Match` 失败 412，替代自定义 `revision/force` body。
- 体检统一为作业资源：`POST /api/v1/check-runs`（type=subscription/book-source/tvbox）、`GET /api/v1/check-runs/{id}`、`POST .../actions/cancel`、`GET .../export?format=csv`。
- 密钥读取改 `POST .../secrets/{name}/reveal`；下载保留 GET + `Content-Disposition`。
- 删死路由/重复路由；方法不匹配统一 405 + `Allow`（公开面按协议保留 404 防枚举）。

旧→新对照表见 `backend-contract-audit.md` §8。

## 6. 前端改造（保留 UI，重写数据层）

建议保留：HashRouter、React Query、RHF+zod（仅 UX 即时校验）、URL 筛选、内存敏感态、按域拆 API 文件、统一 `ApiError` 思路。

重写/删除：

1. 手写 `web/src/lib/api-types/*` → 由 OpenAPI 生成；禁止 `as unknown as` 固化假契约。
2. `client.ts` 的 `/api` → `/deck/api` 二次改写 → 单一 `apiBase() = BASE_URL + /api/v1`；删除 `raw` 死分支。
3. 4 套字段错误解析（`fieldErrors`/`errorDetails`/`field`/`errors[]`）→ 1 个 `fieldErrors[{path,message}]` 映射器。
4. `sanitize.ts`、`secret-vault.ts`、聚合链接前端拼接（`aggregate-model.ts:511-518` 等）→ 服务端返回 `hasAccessToken`/完整 URL。
5. 15 个无页面调用的客户端方法、2 套下载、2 套校验模型、`?? fallback` 死分支 → 删除（清单见 `frontend-contract-audit.md` §5）。
6. React Query 的 137 处手写 queryKey / 72 处手写 invalidate → 生成 key + 统一 `invalidateByResource`；长任务统一 `jobs/{id}` key。
7. 体检弹窗两处必须重写（P0-1）。

## 7. 数据与运行时

- 换迁移机制，不重写 41 张业务表：新增 `schema_migrations(version,name,checksum,applied_at)`，每步事务、失败 fail-fast；新装用 3.0 baseline，老库从 2.10.2 逐级迁移。
- `settings` 可拆 `app_settings`/`auth_settings`/`migration_markers`（需一次数据搬迁）。
- 启动顺序保留：管理员凭据同步 → MCP profile 补齐 → secret.key 校验（新增密文自检）→ 信任代理解析 → 内嵌 Sub-Store → proxy socket → listen → 后台任务。
- 关闭补齐：`app.close()` + 停全部后台任务 + 显式 `closeAllMcpStreams()` + 等待 server close（带超时）+ flush 访问日志/VM + 关库。
- 访问日志/499/bytes 用 `onRequest` 建上下文 + `onResponse`/`onRequestAbort`/`raw.on('close')` 三路 finalize；`reply.hijack()` 后仍要记录。
- Docker：deps 阶段 `npm ci --omit=dev`；运行阶段复制生产 `node_modules`；静态插件自写；健康检查保留 `/health` 或 `/deck/api/auth/me`。
- 配置集中解析：启动时校验类型、未知变量告警、只输出“已启用/已禁用”；统一 `SUB_DECK_*` 前缀；`VM_*` Node/shell 只保留一份解析。
- 维持单实例 + 域名根路径；多实例/子路径另立项目，不在 3.0 混做。

## 8. 开源化（独立轨道）

### P0（公开前必须完成）

1. 仓库脱敏：移除/脱敏 `.claude/`、docs 中真实域名/IP/凭据路径；建议全新 git 历史。
2. 许可证：`LICENSE` 补项目版权人/年份；`THIRD_PARTY_NOTICES.md` 补 Fastify 与前端打包依赖；`licenses/` 补 MIT/Apache 文本。
3. 双许可：README 宣称闭源商用需授权，但没有 CLA/DCO；接受首个外部 PR 前必须落地 CLA，或删除双许可承诺。
4. 构建与镜像：提供公开镜像（CI 签名）或“无采集器/测试签名”的开发构建；README 镜像地址不能是占位符。
5. 安全：不带 `@fastify/static` high 漏洞开源；补 SECURITY.md、CSRF/Origin、HSTS、全局限流、`__Host-` Cookie。
6. 依赖：`npm audit --omit=dev` 纳入 CI；Dependabot/Renovate。

### P1（开源前应做）

CONTRIBUTING、CODE_OF_CONDUCT、SECURITY、issue/PR 模板、CODEOWNERS；GitHub Actions（gate:dev/gate:test/docs:check/audit/CodeQL/Playwright）；Keep a Changelog/SemVer；3.0.0 迁移指南；英文 README/快速开始/部署/安全；截图与版本更新；OpenAPI 3.1；DB schema 文档；OCI labels/SBOM。

### P2（开源后迭代）

完整 i18n、插件/扩展 API、可配置前缀/品牌、多用户/RBAC、公开 demo、SBOM/SLSA、社区运营、性能文档、LTS 策略。

### 需要明确的取舍

- **Node 26**（当前 `>=26.13.0`）对开源贡献者是高门槛；建议评估 Node 24 LTS，或明确写“仅支持 Node 26”。
- **`/deck` 前缀**是部署契约；开源友好度上建议 3.0 保留默认值但做成配置（需同步 Docker/agent/反代文档）。
- **中文硬编码**：3.0 至少给 API 错误加稳定 `code`，英文 README/部署文档先落地；完整 i18n 放 3.x。

## 9. 实施路线（四条轨道，发布串行）

| 轨道 | 内容 | 依赖 |
| --- | --- | --- |
| A. 契约与重写 | 批次 0–7：基线/依赖白名单 → auth/settings/logs → 核心 CRUD → 体检/监控 → 公开/静态 → AI → MCP → 删旧层 | 决策 D1–D4 |
| B. 数据迁移 | 3.0 baseline schema、`schema_migrations`、secret.key fail-fast、真实库副本演练、备份/回滚 | D1–D3/DB 决策 |
| C. 开源基建 | 仓库脱敏/新历史、许可证/CLA、CI/镜像、社区文件、英文文档 | D6–D9 |
| D. 安全加固 | onRequest 鉴权、CSRF、Content-Type、Vary/OPTIONS、密钥 reveal、GET 无副作用、限流 | A 同步 |

批次 0（先做，否则后续都无法验收）：

1. 修复 `docs:check`/`format:check` 基线（本轮已完成）。
2. Docker 加 deps 阶段；4 处零依赖/依赖冻结测试改“运行时依赖白名单”。
3. `src/composition/fastify-app.js` 登记为装配根；`project-profile.riskPaths` 加 `src/http`、`src/composition`。
4. 自写静态插件 PoC；`/deck` 前缀方案 PoC；`onRequest` 鉴权时机契约测试。
5. 3.0 baseline schema + 迁移框架设计评审。

每批退出条件：`gate:dev` 绿；该批真实端口测试绿；批次 5/6 额外跑 SSE/二进制/abort 与 e2e。批次 7 删除旧 HTTP 层后跑 `gate:test` + 全量 e2e。

## 10. 需要你拍板的决策

| # | 问题 | 默认建议 |
| --- | --- | --- |
| D1 | 3.0 是否只做“等价重写 + 契约统一”，不加新功能？ | 是；新功能留给 3.1+ |
| D2 | 老数据是否必须平滑升级？ | 是；保留 ID、时间、slug、Token 哈希、配置 |
| D3 | `secret.key` 与密文是否原样保留？ | 必须；启动加“有密文必须可解密”检查 |
| D4 | 公开 slug/订阅/状态页/MCP 端点是否保持？ | 保持；不改名、不重定向 |
| D5 | 外部契约冻结清单（§2.1）是否认可？ | 认可；这是唯一保留的“兼容” |
| D6 | 开源仓库用全新 git 历史？ | 是；旧仓库私有归档，避免生产信息/身份泄漏 |
| D7 | 许可证是否最终选 AGPL-3.0-only？双许可是否要 CLA？ | 维持 AGPL；接受外部贡献前落地 CLA，否则删除双许可承诺 |
| D8 | 镜像策略：官方签名镜像 + 开发构建？ | 两者都提供；开发构建明确“自动升级不可用” |
| D9 | Node 版本：继续 26，还是降到 24 LTS？ | 评估 24 LTS 以降低贡献门槛；若依赖 Node 26 特性则明确声明 |
| D10 | `/deck` 前缀是否做成配置？ | 3.0 保留默认 `/deck`，同时配置化；同步 Docker/agent/反代 |
| D11 | 前端是否接受 OpenAPI 生成类型/client（构建期依赖）？ | 是；这是消除前后端漂移的关键 |
| D12 | 3.0 是否做多用户/RBAC？ | 不做；明确“单管理员”为非目标，写入威胁模型 |
| D13 | 3.0 是否做完整 i18n？ | 不做；先英文 README/部署文档 + API 错误码，i18n 放 3.x |
| D14 | 派生数据（缓存/体检历史/采样/访问日志）是否可清空？ | 缓存/采样/体检历史可清；审计与访问日志按现有保留策略 |

## 11. 风险与未决

1. **Fastify 静态层**：`@fastify/static` 8.x high 无修复；自写静态层需覆盖 CSP、缓存、路径穿越、HEAD、`/agent` 排除，必须补安全测试。
2. **Fastify 6 alpha**：不建议在 3.0 采用；若未来升级，`fastify-plugin` 生态整体迁移。
3. **SSE/流式测试缺口**：e2e 0 覆盖；必须在批次 5/6 补真实端口契约测试，不能只靠 mock。
4. **迁移中断恢复**：需要“迁移锁 + 备份 manifest + 失败回滚 + 重跑幂等”设计；不能只靠 `CREATE TABLE IF NOT EXISTS`。
5. **范围膨胀**：前端 12.8 万行、后端 8.8 万行；建议保留 UI 与设计系统，只重写数据层/HTTP 层。若连 UI 一起重做，需单独立项。
6. **开源后的安全披露**：先有 SECURITY.md 与私密报告渠道，再公开；否则漏洞会直接进公开 issue。
7. **真实端口测试是最大资产**：89 个文件/741 用例必须继续跑；不要为了 Fastify 重写而删 e2e。

## 12. 建议下一步

1. 你对 §10 的 D1–D14 给一个总体答复（认可默认值即可说“按默认开工”）。
2. 我按统一研发流程开一个高风险完整任务：00-request 以本总览 + 5 份专项为需求原文，先做批次 0（基线/依赖白名单/静态与 `/deck` PoC/迁移框架设计），不直接改 174 条路由。
3. 批次 0 验收通过后，再进入批次 1（auth/settings/logs/vm-metrics + `onRequest` guard），每批独立验收。
4. 开源轨道与重写轨道并行准备，但仓库公开、镜像发布、CLA 落地必须在 3.0 发布前完成。
