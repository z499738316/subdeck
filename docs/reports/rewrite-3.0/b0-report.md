---
status: archived
owner: dev
updated: 2026-12-04
canonical_for: []
supersedes: []
---

# 3.0-B0 工程基线与 Fastify 骨架报告

- 基线：2.10.2 / `9652e8e`，分支 `feat/fastify-3.0`
- 范围：版本/依赖白名单/Docker 生产依赖/自写静态层/`/deck` 双挂载/`onRequest` 鉴权/契约链路/`schema_migrations`/测试基线迁移/文档同步
- 边界：**B0 后生产入口仍是旧 HTTP（`server.js` → `src/app.js`）**；Fastify 骨架只通过测试 `inject` 与本地容器冒烟验证，尚未接入生产启动。

## 1. 结论

B0 的 5 个 PoC（静态层、`/deck`、鉴权时机、契约链路、迁移框架）均通过真实测试；运行时依赖白名单、Docker 运行镜像生产依赖与 4 处冻结断言迁移完成；`npm test` 全绿、`gate:dev` 通过。B0 不迁移 174 条 `/api` 业务路由，不改变生产行为与页面视觉，不发布、不部署。

## 2. 五个 PoC 结论

### 2.1 自写静态层

- 实现：`src/http/fastify/static.js`；未使用第三方 static 插件，未新增运行时依赖。
- 结论：GET/HEAD 同头空 body；HTML 才带 CSP（`default-src 'self'`、`script-src 'self'`、`frame-ancestors 'none'`、无 `unsafe-eval`）；HTML/JS/CSS `no-cache`，其他资源 `public, max-age=300`；404 文本 `Not Found` 且 `no-store`。
- 安全：只解码一次；拒绝 `..`/`.` 段、反斜杠、NUL、非法编码；`realpath` + 逐级 `lstat` 拒绝符号链接；无目录列表/SPA fallback；`/agent/**`（含 `//agent`、`/.//agent`、`%61gent`、`agent%2f..`）不公开。
- 测试：`test/fastify-static-contract.test.js`，11 用例通过。

### 2.2 `/deck` 前缀双挂载

- 实现：`src/http/fastify/surface.js` 同一插件注册两次（根路径与 `prefix:'/deck'`）。
- 结论：`/health`、`/`、`/deck`、`/deck/`、静态资源、PoC API、文本/JSON 404 逐对比较状态/body/Content-Type/Cache-Control/安全头一致；无 3xx；`/deck/deck/*` 404；`/deck/api/*` JSON 404、`/deck/<非 API>` 文本 404。
- 测试：`test/fastify-deck-mount.test.js`，7 用例通过。

### 2.3 `onRequest` 鉴权先于 body

- 实现：`src/http/fastify/auth.js` 全局 `onRequest` guard；`config.auth === false` 严格布尔才公开，其余默认受保护；未匹配路由保持匿名 404。
- 结论：未登录 9 MiB 请求返回 401（非 413），测试内容类型解析器计数 0；有效测试会话 200 且 body 解析 1 次；`/deck` 同时机；401 无 `Set-Cookie`/`WWW-Authenticate`、无会话/token 文案、`no-store`；真实回环端口写出字节远小于 9 MiB。
- 测试：`test/fastify-auth-order.test.js`，6 用例通过；路由清单断言公开项为 `GET /api/v1/ping`（根与 `/deck`），其余 `/api/v1/*` 默认受保护。

### 2.4 契约链路

- 定义：`src/http/fastify/contracts/poc-contracts.js` 普通 JSON Schema；运行期由 Fastify 校验，生成器只读 registry。
- 产物：`contracts/openapi.json`（OpenAPI 3.1.0）与 `web/src/lib/contracts/generated.ts`；生成器 `scripts/contract/generate.mjs`，命令 `npm run contract:generate`。
- 结论：两次生成到不同临时目录逐字节一致；OpenAPI 仅含 `/api/v1/ping`、`/api/v1/secure/{id}` 与六个 schema（含 `ApiError`）；前端类型由刚写出的 OpenAPI 生成，`npm run typecheck` 通过；生成器只使用 devDependency 的 `prettier`，运行时依赖仍只有白名单。
- SHA-256（两次一致）：`openapi.json` `75d7a11cb7ff64d1ad7bcd5e27276da3963a39288dc68a370dff52c987d6624e`；`generated.ts` `6dd656e65ea8fa025d87abbf045de776f2616037a8a4c2d9ef98b492b0e4b928`。

### 2.5 `schema_migrations` 迁移框架

- 实现：`src/platform/migrations/runner.js` + `src/platform/migrations/sql/001_b0_probe.sql` + `scripts/migrate-b0.mjs`。
- 表结构：`schema_migrations(version TEXT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`；checksum 为迁移文件原始字节 SHA-256。
- 语义：每步 `BEGIN IMMEDIATE`/`COMMIT`，失败 `ROLLBACK`；应用任何新迁移前校验已应用版本 checksum；重复执行幂等、`applied_at` 不变；错误只含 version/name。
- 演练（临时 `mkdtemp` 空库，CLI 显式 `--data-dir`）：
  - 首次应用退出 0；`b0_probe` 1 行；迁移表 1 条；checksum 与文件一致。
  - 重复执行退出 0；记录数与 `applied_at` 不变。
  - 002 中途失败退出 1；002 的表/数据不残留，迁移表无 002 记录；输出不含临时绝对路径。
  - 篡改 001 后重跑退出 1；`b0_probe` 仍 1 行、迁移表仍 1 条。
  - 临时目录只生成 `subdeck.db`，未创建 `secret.key`；未写仓库 `data/`。
- 测试：`test/fastify-schema-migrations.test.js`，7 用例通过。

## 3. AC-01..AC-10 结果矩阵

| AC | 命令 / 检查 | 结果 | 证据 |
| --- | --- | --- | --- |
| AC-01 | `npm run gate:dev`；`node scripts/check-docs.mjs`；`wc -l AGENTS.md`；零依赖口径 `rg` | gate 退出 0（9/9 步骤）；docs:check 72 文件 0 error；AGENTS 116 行；零依赖/无 node_modules 表述 0 命中 | gate 日志；`docs:check` 输出；文档已注明生产入口仍是旧 HTTP |
| AC-02 | `npm ls --omit=dev --depth=0`；`npm audit --omit=dev --audit-level=high`；`npm test` 白名单测试 | 直接依赖仅 `@fastify/cookie`、`fastify`；audit 0 vulnerabilities；白名单/锁文件/第三依赖反例测试通过 | `test/fastify-runtime-deps.test.js` |
| AC-03 | `docker build`（一次性测试 Ed25519 key + `AGENT_TEST_BUILD=1`）；容器 `/health`、`/deck/api/auth/me`、容器内依赖/产物检查 | 构建退出 0（镜像约 230 MiB）；`/health` 200 `{"status":"ok","version":"3.0.0-alpha.1"}` 且 `no-store`；`/deck/api/auth/me` 200；容器可解析 `fastify`/`@fastify/cookie`，无 `react`/`vite`/Go/前端源码/采集器源码；`/app/public/agent/3.0.0/` 6 文件、`SHA256SUMS` 3 行、`.sig` 用测试公钥验证通过；预发布路径 404；healthcheck `healthy` | 本地 Docker 构建与容器冒烟；镜像未推送；测试 key 已删除 |
| AC-04 | `node --test test/fastify-static-contract.test.js` | 11/11 通过：200/404/HEAD、CSP、缓存、MIME、穿越/编码绕过、`/agent/**`、符号链接、目录、API 不吞 | `test/fastify-static-contract.test.js` |
| AC-05 | `node --test test/fastify-deck-mount.test.js` | 7/7 通过：状态/body/头逐对一致；无 3xx；`/deck/deck/*` 404；文本/JSON 404 区分 | `test/fastify-deck-mount.test.js` |
| AC-06 | `node --test test/fastify-auth-order.test.js` | 6/6 通过：401 先于 413、解析器计数 0、有效会话 200、`/deck` 同一时机、401 无 Cookie/token、真实端口未消费 9 MiB | `test/fastify-auth-order.test.js` |
| AC-07 | `npm run contract:generate`（两次临时目录）；`sha256sum`；`npm run typecheck` | 两次 SHA-256 一致；OpenAPI 3.1.0；仅 2 条 PoC 路由；前端类型含示例字段；typecheck 通过 | `contracts/openapi.json`、`web/src/lib/contracts/generated.ts`、`test/fastify-contract-generation.test.js` |
| AC-08 | `node scripts/migrate-b0.mjs apply --data-dir <临时目录>` 四场景；`node --test test/fastify-schema-migrations.test.js` | 首次 0 / 重复 0（applied_at 不变）/ 失败 1（回滚）/ 校验和不匹配 1（库不变）；7/7 测试通过 | 第 2.5 节；`test/fastify-schema-migrations.test.js` |
| AC-09 | 本报告；`npm run docs:check`；`rg -n "b0-report.md" docs/README.md` | 报告含 frontmatter、5 PoC、AC 矩阵、风险、B1/B2 输入、已知限制；docs:check 0 error；README 索引已登记 | 本文件；`docs/README.md` |
| AC-10 | `npm test`；`rg` 冻结断言；`node --test test/w4-version.test.js test/monitor-*.test.js` | `npm test` 退出 0：3603 tests / 3565 pass / 0 fail / 38 skipped；4 处改为白名单/锁文件/生产依赖镜像；版本位点与采集器测试改用 `AGENT_VERSION` | `test/ai-gateway-p5-structure.test.js`、`test/vm-docs-contract.test.js`、`test/handler-modules-p2cd-contract.test.js`、`test/mcp-p4-contract.test.js`、`test/w4-version.test.js` |

## 4. 风险与未决项

1. **发布工具只接受严格 X.Y.Z**：当前应用版本是预发布，`scripts/release.mjs` 解析会失败；B9 发布 3.0.0 前必须升级发布工具或重置版本。B0 不发布，未改发布脚本。
2. **Docker 测试签名**：本地冒烟使用仓库外一次性 Ed25519 key 与测试公钥，镜像未推送；生产签名/公钥断言逻辑零改动。正式镜像仍必须用生产私钥构建，测试公钥镜像不得发布。
3. **生产入口未切换**：Fastify 骨架只通过 `buildApp()` + `inject`/本地容器验证；`server.js`、旧 HTTP 层与 legacy 未改（采集器版本解耦的最小位点除外）。B0 的 `/health`、静态层、鉴权与迁移结论对生产无副作用。
4. **`@fastify/cookie` 当前只用于 guard 解析 Cookie**：B1 定稿会话存储/CSRF/可信代理前，不扩大其使用面。
5. **契约生成器覆盖面有限**：只支持对象/枚举/数组/基本类型/`$ref`；B1 扩到真实路由时需补 `allOf/oneOf/nullable/format` 等。
6. **迁移 runner 未覆盖并发/JS 迁移**：无 `busy_timeout`/WAL 并发协调；`.js` 迁移在 B0 明确拒绝；已应用版本缺文件按失败处理（比仅 checksum 更严）。B2 需定稿。
7. **静态层未做 ETag/Range/Vary/SVG 加固**：属 B1/B6；B0 只保证 AC-04 契约。
8. **错误模型/413/415/405 统一**：B1 负责；B0 只保证鉴权先于 body 与 401 语义。

## 5. B1（契约与横切）输入

- 装配根：`src/composition/fastify-app.js` 的 `buildApp(options)`；安全默认值（`logger:false`、`bodyLimit`、`exposeHeadRoutes:false`、query parser、`maxParamLength`）在选项展开之后，调用方不可关闭。
- 插件顺序：`@fastify/cookie` → 安全头 `onRequest` → 鉴权 `onRequest` → 错误/404 → JSON parser → 根路径 surface → `/deck` surface。
- 鉴权模型：`config.auth === false`（严格布尔）显式公开；其余已注册路由默认受保护；未匹配路由匿名 404；`request.session` 由 `resolveSession(token, request)` 注入。
- 公开路由清单（B0）：`/health`、GET/HEAD 静态、`GET /api/v1/ping`；B1 需在此模型上扩充公开协议端点，禁止前缀白名单。
- 静态层契约：见 `src/http/fastify/static.js` 与 `test/fastify-static-contract.test.js`；B7 切换时逐项对照旧 `src/http/static.js`。
- `/deck` 挂载：同一插件双注册；前缀下静态/健康/API/404 行为一致；`/deck/api/*` JSON 404、`/deck/<非 API>` 文本 404。
- 404/405/body/query：`src/http/fastify/errors.js`、`json-parser.js`（空 body → `{}`、非法 JSON → 400）、`query-parser.js`（重复键取第一个）；B1 定稿统一错误模型与 405。
- 契约生成：`npm run contract:generate`；产物 `contracts/openapi.json`、`web/src/lib/contracts/generated.ts`；registry `src/http/fastify/contracts/poc-contracts.js` 为当前唯一 schema 源。

## 6. B2（数据 3.0）输入

- 表结构：`schema_migrations(version PRIMARY KEY, name, checksum, applied_at)`；checksum 为文件原始字节 SHA-256；迁移文件名 `^\d{3,}_[a-z0-9_]+\.(sql|js)$`。
- runner 语义：仅 SQL；逐迁移 `BEGIN IMMEDIATE` → 执行 → 参数绑定写入 → `COMMIT`，异常 `ROLLBACK`；应用前校验全部已应用 checksum；幂等且 `applied_at` 不变；错误只含 version/name。
- CLI：`node scripts/migrate-b0.mjs apply --data-dir <绝对目录> [--migrations <目录>]`；成功/幂等 0、迁移/校验失败 1、用法错误 2；拒绝仓库 `data/`、`/data`、相对路径与文件系统根。
- 演练结论：临时空库成功/幂等/失败回滚/校验和不匹配四场景通过；不创建 `secret.key`。
- 前置：B2 接入生产前需定稿 `secret.key` fail-fast、备份 manifest/恢复演练、baseline schema 与增量迁移划分、并发 runner 与 `busy_timeout`。
- 待决项：`001` 示例迁移只用于 PoC，不得当作 3.0 baseline；2.10.2→3.0 一次性迁移器与旧表保留/删除策略由 B2 决定。

## 7. 已知限制

- 采集器版本固定为严格三段 `3.0.0`；应用版本为 `3.0.0-alpha.1`，两者独立维护。
- `scripts/release.mjs` 仅接受严格 `X.Y.Z`，B9 前需处理预发布当前版本。
- Docker 冒烟使用仓库外一次性测试签名 key；镜像未推送、未部署，测试公钥与生产公钥不同。
- B0 不含 ETag/304、Range、Vary、SVG/未知 MIME 加固、统一错误模型、405 全量、CSRF/Origin、访问日志/499、完整会话存储与限流；这些归 B1/B6。
- 契约产物只覆盖 PoC 路由，不包含任何旧业务路由或真实域名/slug/token。
- 迁移框架只做空库 PoC，不做 2.10.2 真实数据迁移，不读写生产库与 `secret.key`。
