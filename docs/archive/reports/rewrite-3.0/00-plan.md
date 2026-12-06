---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0 彻底重写与开源：最新计划

- 日期：2026-12-04
- 基线：2.10.2 / `9652e8e`，分支 `feat/fastify-3.0`
- 定调：**当作新项目重写，不迁就旧实现，不做兼容层。内部 API、前端数据层、数据模型都按 3.0 新契约收敛；前后端谁不符合契约就改谁。**
- 例外只有两类：外部协议/已分发 URL（改了会断设备与客户端）和用户数据资产（`secret.key`、slug、Token 哈希等必须迁移）。这不是兼容，是契约与数据。

## 1. 目标与非目标

### 目标

1. 后端完全 Fastify 原生，删除自研 HTTP 轮子。
2. 内部 API 重新设计为 `/api/v1` 单一契约；174 条旧路由不保留、不重定向、不双轨。
3. 前端数据层重写：OpenAPI 生成类型与 client，删除手写类型、四套错误解析、前后端重复业务规则。
4. 数据模型按 3.0 重新定义 baseline schema，写一次性迁移器；旧表不参与运行时。
5. 运行时依赖白名单化；Docker 运行镜像包含生产依赖；静态层自写，不带已知 high 漏洞。
6. 安全基线补齐：`onRequest` 鉴权、CSRF/Origin、Content-Type 校验、GET 无副作用、密钥 reveal、公开面 Vary/OPTIONS。
7. 测试与门禁按新架构重写，保留真实端口行为契约与 e2e 资产。
8. 开源工程一次到位：全新 git 历史、许可证/CLA、CI、公开镜像、英文文档、SECURITY。

### 非目标（3.0 不做）

- 不新增业务功能；只做等价重写 + 契约统一 + 安全加固 + 开源基建。
- 不做多用户/RBAC/OIDC；明确“单管理员”为非目标。
- 不做多实例/外部数据库/消息队列；3.0 仍是单实例 SQLite。
- 不做完整 i18n；先做 API 错误码 + 英文 README/部署/安全文档，完整翻译放 3.x。
- 不重做 UI 视觉与交互；保留现有设计系统与页面结构，重写其数据层与契约适配。若页面逻辑与后端冲突，改页面，不改契约。

## 2. 三条硬原则

### 2.1 契约是单一事实源

- 后端每个路由用 TypeBox/JSON Schema 定义 `body/query/params/response`。
- 构建时产出 OpenAPI 3.1；前端类型与 client 由 OpenAPI 生成，不手写。
- Fastify serializer 按 response schema 输出；schema 不符即测试失败。
- 前端与后端不一致时，以 schema 为准：谁偏离改谁，不允许“前端兜底”或“后端多返回一个字段照顾前端”。
- CI 增加契约检查：OpenAPI 与路由集合一致、前端类型可重新生成且无 diff、错误模型统一。

### 2.2 内部不兼容

- 旧 `/api/*` 在 3.0 代码中不存在；不保留别名、不改写、不迁移旧前端。
- 旧 `src/http/*`、`src/*.js` legacy 模块、旧路由表、旧测试中的实现快照全部删除。
- 前端删除所有针对旧响应的 `?? fallback`、字段别名、双形状解析、`as unknown as`。
- 3.0 前后端同版发布；旧前端配新后端、新前端配旧后端都不支持。

### 2.3 外部契约与数据资产例外

以下保持对外行为不变（实现可以全新）：

| 类别 | 清单 |
| --- | --- |
| AI 协议 | `/cc/<slug>/*`：Anthropic/OpenAI 路径、SSE、二进制、错误体、CORS、`/api/hello` 探测 |
| MCP 协议 | `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`：GET SSE、POST JSON-RPC、Bearer、端点绑定 |
| 公开订阅 | `/sub`、`/profile`、`/rules`、`/tvbox`、`/booksource`、`/opml`、`/raw` 共 12 条模式，含后缀、`?target=`、`?token=`、ETag/304/HEAD/CORS |
| 短链/状态页 | `/i/<id>`、`/status-page/<slug>`，含 `/deck` 别名 |
| 探活/采集器 | `/health`、`/api/host/report`、`/api/host/agent/<version>/*` |
| 部署前缀 | `/deck` 默认保留，3.0 同时做成可配置 |

数据资产：`secret.key` 原样保留；资源/聚合 ID、公开 slug、MCP Token 哈希、主机/监控 Token、订阅名、通知配置、AI 密钥密文、版本历史全部迁移；派生数据（缓存、体检历史、采样、访问日志）可清空。

## 3. 3.0 目标架构

### 3.1 后端

```
server.js                          # listen / 信号 / 启动编排，不含业务
src/app.js                         # re-export buildApp
src/composition/
  fastify-app.js                   # Fastify 实例 + 全局插件 + 路由插件注册（唯一装配根）
  lifecycle.js                     # 启动顺序、后台任务、优雅关闭
src/http/fastify/
  auth.js                          # onRequest 会话 guard（路由 config 白名单）
  security.js                      # 安全头（HSTS/CSP/Referrer/Frame/Permissions-Policy）
  csrf.js                          # Origin/Sec-Fetch-Site + 双提交 token
  errors.js                        # 统一错误体 + requestId + 404/405
  access-log.js                    # onResponse/onRequestAbort/raw close，499/bytes
  static.js                        # 自写静态层（CSP/缓存/穿越防护/HEAD）
  body.js                          # JSON Content-Type、空 body、体积上限
  query.js                         # 重复键首值、严格布尔、数组、未知参数
  health.js                        # /health
src/modules/<domain>/
  core/ | service/                 # 纯业务，不依赖 HTTP
  schema.js                        # TypeBox/JSON Schema
  handlers.js                      # request/reply 适配
  routes.js                        # Fastify 路由插件
src/platform/
  db.js  migrations/  crypto.js  logger.js  config.js  http-client.js
```

规则：

- `core|service` 不 import Fastify/HTTP。
- `handlers` 只做协议适配；业务规则在 service。
- 路由按域拆文件，单文件 ≤400 行、函数 ≤60 行。
- 装配根唯一，`server.js` 只调 `buildApp()`；禁止反向 import。
- DB 初始化显式 `await initDb()`，不靠 import 副作用。

### 3.2 前端

- 保留：React 19、Vite 8、Tailwind 4、Radix/shadcn、HashRouter、React Query、RHF+zod（仅 UX）、URL 筛选、设计系统。
- 重写：
  - `web/src/lib/api/`：由 OpenAPI 生成 client/types，统一 `apiBase()`、错误映射、CSRF、超时、下载。
  - 删除 `api-types/*` 手写文件、4 套字段错误解析、`sanitize.ts`/`secret-vault.ts` 的 token 修补逻辑。
  - Query key 由资源类型生成；统一 `invalidateByResource`；长任务统一 `jobs/{id}`。
  - 页面逐页接入新 client；删除所有旧响应兜底分支与前端重复业务规则（约 1.7k 行）。
  - 公开链接由服务端返回完整 URL，前端不再拼 `/cc`、`/profile`、`/sub`。

### 3.3 数据

- 3.0 重新定义 baseline schema：按领域分表、命名统一 snake_case、外键/索引补齐、JSON 列收敛、派生数据独立。
- 新增 `schema_migrations(version, name, checksum, applied_at)`；每步事务、失败 fail-fast、可重跑幂等。
- 2.10.2 → 3.0 一次性迁移器：
  1. 备份：`VACUUM INTO` + `integrity_check` + SHA256 + 复制 `secret.key`；
  2. 迁移前校验密文样例可解密；
  3. 按领域 ETL，保留外部资产 ID/slug/token 哈希/密文；
  4. 迁移后计数、抽样、公开链接可用性比对；
  5. 失败回滚到备份，不写半套数据。
- 旧表迁移完成后归档（备份保留一版），运行时不读写。

### 3.4 部署与开源

- Docker：deps 阶段 `npm ci --omit=dev`，运行阶段复制生产 `node_modules`；静态层不引 `@fastify/static`。
- 采集器构建：官方签名镜像 + 开发构建两条路径；开发构建明确“自动升级不可用”。
- 开源仓库：全新 git 历史；旧仓库私有归档；文档/测试/CI 全部脱敏。
- 许可证：AGPL-3.0-only；补版权人；接受外部 PR 前落地 CLA（或删除双许可承诺）。
- CI：gate:dev、gate:test、docs:check、npm audit、CodeQL、Playwright、镜像构建/签名/SBOM。

## 4. 新内部 API 契约（摘要）

- 前缀 `/api/v1`；同一插件挂 `/api/v1` 与 `/deck/api/v1`。
- 集合复数、小写 kebab、路径参数 `{id}`；含 `/` 的名称改不可变 ID。
- 动作 `POST .../{id}/actions/<verb>`；开关 `PUT .../{id}/enabled`（严格布尔）。
- 成功：单资源 `{data}`；集合 `{data,pagination}`；创建 201+Location；删除 204；异步 202+Location。
- 错误：`{error:{code,message,fieldErrors:[{path,message}],requestId,details}}`；状态码 400/401/403/404/405+Allow/409/412/413/415/422/429+Retry-After/5xx。
- 分页统一 `page/pageSize`（默认 50，最大 200），只给 `pagination`；不再有 `limit`/裸 `hasMore`。
- 并发用 `ETag`+`If-Match`→412，替代 `revision/force` body。
- 密钥读取 `POST .../secrets/{name}/reveal`；下载 GET+`Content-Disposition`。
- 体检统一作业资源：`POST /api/v1/check-runs`、`GET /api/v1/check-runs/{id}`、`.../actions/cancel`、`.../export?format=csv`。
- 删除：`PUT /api/resources/:id/ai-budget`（永久 400）、MCP token 预览/吊销重复路由、host report 六条 405 别名。
- 公开面按协议保留 404 防枚举；管理面方法不匹配统一 405。

旧→新逐条对照见 `backend-contract-audit.md` §8。

## 5. 实施批次

| 批次 | 范围 | 交付物 | 退出条件 | 依赖 |
| --- | --- | --- | --- | --- |
| B0 工程基线 | 分支/版本/依赖白名单/Docker deps/静态层 PoC/`/deck` PoC/契约工具链 PoC/迁移框架 PoC | 可运行的 Fastify 骨架 + 4 份 PoC 记录 | `gate:dev` 绿；PoC 结论明确；依赖白名单测试通过 | — |
| B1 契约与横切 | 错误模型、requestId、`onRequest` auth、CSRF、访问日志/499、安全头、404/405、body/query/params、健康检查、静态层 | 横切插件 + 契约测试 | 鉴权先于 body、错误/404/405/体积/query 契约全绿 | B0 |
| B2 数据 3.0 | baseline schema、迁移框架、2.10.2→3.0 迁移器、`secret.key` fail-fast、备份/回滚 | schema + 迁移 CLI + 演练报告 | 真实库副本迁移成功；计数/抽样/链接比对通过；回滚演练成功 | B0 |
| B3 核心领域 | auth、settings、logs、vm-metrics、resources、aggregates、subscriptions、notifications、checks、ai-admin | 新路由 + service + schema + 契约测试 | 每域真实端口测试绿；前端对应页面同批接入 | B1、B2 |
| B4 监控领域 | monitor-hosts、monitor-services、状态页、短链、agent 产物 | 新路由 + 公开面 | HEAD/tar.gz/二进制/状态页/短链/限流契约绿 | B1、B2 |
| B5 外部协议 | `/cc` AI 网关、`/mcp` 管理与网关 | 独立 Fastify 插件 | SSE/JSON-RPC/二进制/ASR/abort/499/Token 撤销全绿 | B1、B2 |
| B6 前端重写 | 生成 client/types、错误/CSRF、query keys、逐页接入、删兼容代码 | 新数据层 + 全页面迁移 | typecheck、前端单测、e2e 全绿；无手写 API 类型 | B3–B5 推进中 |
| B7 清理 | 删旧 HTTP/legacy/旧路由表/旧测试快照/旧文档；门禁改造 | 干净 3.0 树 | `gate:test` 全绿；仓库无旧 HTTP 引用 | B3–B6 |
| B8 开源基建 | 新 git 历史、脱敏、LICENSE/CLA、CI、镜像、SECURITY、英文文档 | 可公开仓库 | 外部环境按 README 构建并启动；CI 全绿；脱敏扫描 0 命中 | B3 起并行 |
| B9 发布 | 3.0.0、迁移演练、备份、回滚点、冒烟、镜像/tag | 发布包 | 用户确认；迁移/回滚/冒烟通过 | B7、B8 |

并行关系：

- B2 与 B1 可并行（数据层与横切层独立）。
- B3/B4/B5 在 B1/B2 后可按域并行，但共享文件/端口/装配根时回退串行。
- B6 从 B3 开始逐页跟随，不等全部后端完成。
- B8 从 B3 起并行准备，仓库公开必须等 B7/B8 完成。

## 6. 每批验收标准

- 代码：`gate:dev` 绿；新文件 ≤400 行、函数 ≤60 行；无 `node:http`；无旧 `src/http` import。
- 契约：路由集合（method/path/auth/response schema）冻结；错误模型/分页/包裹一致。
- 测试：新增/改造 `inject` 契约测试；高风险域保留真实端口测试；B5 起补 SSE/流式；B6 起 e2e 全绿。
- 数据：B2 起每个迁移步骤有备份、校验和、失败回滚；B9 用真实库副本演练。
- 安全：每个公开端点有鉴权/限流/防枚举测试；密钥不出现在响应/日志/错误体。
- 文档：本批涉及的 `AGENTS.md`、`docs/*`、角色文件同步改；`docs:check` 绿。
- 开源：B8 起每个 PR 跑依赖审计与脱敏扫描；公开镜像可复现构建。

## 7. 测试与门禁策略

- 保留：89 个真实端口测试 / 741 用例中的行为断言；纯领域/DB/characterization；48 个 e2e 的 UI/协议敏感用例。
- 改写：19 个直接调 handler/fake req-res → `inject`；4 个路由快照 → `{method,path,auth}` 集合契约；4 处零依赖/依赖冻结 → 运行时依赖白名单。
- 删除：只验证旧 helper 内部机制的测试、死代码测试、源码字面量断言。
- 新增：路由集合、错误模型、鉴权时机、体积上限、query/params 解码、静态/条件请求、SSE/流式、启动关闭、依赖白名单、日志/499。
- 门禁：`gate:dev`（diff/docs/lint/format/typecheck/build/size）、`gate:test`（+后端/前端/e2e）、`docs:check`、新增 `contract:check`（OpenAPI 与生成物一致）、`audit`（生产依赖）。

## 8. 开源工程清单

### 公开前必须完成

1. 全新 git 历史；旧仓库私有归档；移除 `.claude/` 生产手册或脱敏。
2. 文档/CHANGELOG/归档/test fixture 中真实域名、内网 IP、凭据路径全部替换为 `example.com`/占位值。
3. `LICENSE` 补版权人/年份；`THIRD_PARTY_NOTICES.md` 补 Fastify 与前端打包依赖；`licenses/` 补 MIT/Apache 文本。
4. CLA 或删除双许可承诺（README 当前宣称闭源商用需授权）。
5. 公开镜像与 CI；采集器开发构建路径；README 镜像地址不再是占位符。
6. `SECURITY.md`、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、issue/PR 模板、CODEOWNERS。
7. 英文 README/快速开始/部署/安全；截图更新到 3.0。

### 3.0 必须有的工程能力

- CI：lint/typecheck/单测/门禁/e2e/audit/契约检查/镜像构建。
- 镜像：多架构、签名、SBOM、OCI labels。
- 发布：SemVer、Keep a Changelog、3.0.0 迁移指南、回滚文档。
- 文档：OpenAPI 3.1、DB schema/迁移规则、架构图、配置参考。
- 可配置：`/deck` 前缀、品牌/标题、默认语言（至少预留）。

## 9. 固定决策（默认执行，除非你明确反对）

| # | 决策 | 值 |
| --- | --- | --- |
| F1 | 3.0 范围 | 等价重写 + 契约统一 + 安全 + 开源，不加新功能 |
| F2 | 内部 API | `/api/v1` 全新契约，旧路由不保留 |
| F3 | 前端 | 保留 UI，重写数据层；OpenAPI 生成类型/client |
| F4 | 数据 | 3.0 新 baseline schema + 一次性迁移器；`secret.key`/slug/Token 哈希保留 |
| F5 | 后端 | Fastify 5 + 自写静态层；不用 `@fastify/static` |
| F6 | 外部契约 | `/cc`、`/mcp`、12 条公开订阅、`/i`、`/status-page`、`/health`、agent 路径、`/deck` 冻结 |
| F7 | 开源仓库 | 全新 git 历史 + 旧仓库私有归档 |
| F8 | 许可证 | AGPL-3.0-only；接受外部 PR 前落地 CLA |
| F9 | 部署 | 单实例 SQLite；多实例/子路径不做 |
| F10 | 用户模型 | 单管理员；不做 RBAC/MFA |
| F11 | i18n | 3.0 做错误码 + 英文文档；完整翻译 3.x |
| F12 | 发布 | 用户确认后发布；备份/回滚/迁移演练是硬门槛 |

## 10. 风险与应对

| 风险 | 应对 |
| --- | --- |
| 外部契约遗漏导致设备/客户端中断 | 冻结清单 + 每条外部路径的协议契约测试；B5/B4 退出条件逐条勾 |
| 数据迁移失败/半完成 | 迁移框架事务化 + 备份 manifest + 副本演练 + 回滚演练；失败不写 marker |
| `secret.key` 丢失/不匹配 | 启动 fail-fast；迁移前样例解密；备份与 key 成对 |
| SSE/流式在 Fastify 下语义变化 | `reply.hijack()`/`reply.raw` + 真实端口测试；补 SSE/abort/499 覆盖 |
| 前端大改引入回归 | 保留 UI 组件与 e2e；数据层逐页迁移；类型生成 + typecheck 卡口 |
| 范围膨胀 | 固定 F1；新功能进 3.1+；每批独立验收 |
| 开源信息泄漏 | 全新历史 + 脱敏扫描 + 人工复核；`.claude/` 不随公开仓库发布 |
| 依赖漏洞 | 自写静态层；生产依赖 audit 进 CI；最小白名单 |
| 迁移后旧表/旧代码残留 | B7 清理批次 + 仓库扫描；旧表归档不参与运行时 |

## 11. 立即开始（B0）

1. 建 `feat/3.0-rewrite` 分支（或沿用当前分支），版本改 `3.0.0-alpha.1`。
2. 依赖白名单：`fastify` + `@fastify/cookie`（如需要）；静态层自写；删除 `@fastify/static`。
3. Docker deps 阶段；改 4 处依赖冻结/零依赖测试为白名单。
4. 四个 PoC：
   - 自写静态层（CSP/缓存/穿越/HEAD）；
   - `/deck` 前缀双挂载；
   - `onRequest` 鉴权先于 body；
   - TypeBox→OpenAPI→前端类型生成链路。
5. 迁移框架 PoC：`schema_migrations` + 事务 + 2.10.2 副本导入一张表。
6. 恢复并保持 `gate:dev` 绿；产出 B0 报告。

B0 完成后进入 B1/B2 并行。**从 B0 起，所有新代码只写 3.0 结构，不再向旧 `src/http` 和 legacy 模块添加任何东西。**
