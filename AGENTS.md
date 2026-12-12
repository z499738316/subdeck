# AGENTS.md — Subdeck

Subdeck（订阅控制台）是自托管的订阅聚合与 AI 网关管理台：Node.js 服务 + React 前端 + 内置 MCP 服务。本文件是所有 AI 工具的唯一入口；Claude Code 通过薄 `CLAUDE.md` 的 `@AGENTS.md` 读取本文件。

## 技术栈

- 运行时：Node.js 26（以 `package.json` 的 `engines` 为准），ESM；运行时依赖白名单 `fastify`、`@fastify/cookie`、`@fastify/cors`、`@fastify/csrf-protection`、`@fastify/env`、`@fastify/error`、`@fastify/etag`、`@fastify/helmet`、`@fastify/multipart`、`@fastify/rate-limit`、`@fastify/request-context`、`@fastify/static`、`nodemailer`（4.13.0 起）、`pino`（3.0.1 起）、`undici`（4.12.0 起）。默认入口是 Fastify（`server.ts` → `src/entry/fastify-entry.ts` → `src/composition/fastify-app.ts`），无旧 HTTP 回退。
- 后端：`server.ts`、`src/entry/`、`src/composition/`、`src/http/fastify/`（路由/插件）、`src/platform/`（DB/迁移/密钥）、`src/shared/`、`src/infra/`、`src/modules/`（领域模块）、`node:sqlite`。全量 TS 迁移冻结期（4.18.0 起）：生产用 `npm run build:backend` 的 `dist/` 产物启动，新业务源文件必须 `.ts`；细则见 `docs/coding-standards.md` §27。
- 前端：`web/`（Vite + React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui/Radix），构建产物写入 `public/`。
- 测试：`node:test`、Vitest + React Testing Library、Playwright。
- 数据：SQLite `subdeck.db` + `secret.key`；测试必须用临时 `DATA_DIR`，不得碰仓库 `data/`。

## 常用命令

```bash
npm ci                  # 安装依赖
npm run build:backend   # tsc -> dist（生产启动入口；失败先清理旧 dist）
npm start               # 运行 dist/server.js（需先 build:backend + build:web）
npm run dev             # 后端开发：先 build:backend 再运行 dist/server.js（无源码直跑）
npm run dev:web         # 前端开发服务（长驻，后台运行）
npm run gate:dev        # 提交前门禁：diff/docs/lint/format/contract/禁新增JS/typecheck:backend/typecheck:test/typecheck:scripts/build:web/build:backend/size；改了 web/ 时加跑 ui:check
npm run gate:test       # 全量门禁：gate:dev + 后端/前端/e2e
npm run typecheck:backend # 后端类型检查（tsc --noEmit，批次 4b 起 TS-only：62 个 shared TS（25 非 ai + 18 protocol + 4 holidays + 9 pricing + 6 ai 顶层）+ 15 个 platform TS + 339 个 modules TS（auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 20 + b3b 123 + b3c 51 + b5a 10 + b5b/mcp 递归 47：顶层 23 + gateway 13 + upstream 11 + b6a 递归 22：顶层 15 + public 7）+ 112 个 http TS（49 contracts：access-token 1 + aggregates 5 + ai-sampling 1 + auth 1 + b3c 8 + b4 7 + b5a-ai-chat 1 + b5b 8 + backup-auto 1 + common 1 + holiday 1 + index 1 + logs 1 + notifications 1 + resources 4 + runtime-params 1 + settings 1 + subscriptions 3 + traffic 1 + two-factor 1；41 routes：批次 7c 前 21（access-token 1 + aggregates 4 + ai-sampling 1 + audit-helper 1 + b3b-helpers 1 + b3c 3 + b4 8 + b5a-ai-chat 1 + b5b-mcp-aggregations-handlers 1）+ 批次 7d 其余 20：b5b-mcp 6 + backup-auto 1 + holiday 1 + logs 1 + notifications 1 + pat-cookie-only 1 + resources 5（ai/route-utils/routes/tvbox/version）+ route-helpers 1 + settings 1 + subscriptions 1 + two-factor 1 + fastify 顶层 22：批次 7e 全部 22 个横切模块）+ 20 个 infra/composition/entry TS（批次 7f：infra 11 + composition 8 + entry 1）= 548 个受检 TS；批次 9c 起 + 根入口 `server.ts` = 549 个受检 TS；+4 个 src/types 骨架 = 553 个仓库 TS；include 554；--listFiles 737（含 183 个传递加载 JS：0 infra + 159 modules + 0 http + 0 routes + 24 个 composition 新拉入，checkJs:false 不检查）；src/shared 62/62、src/modules 基础域/资源监控域/b3b（aggregates 递归 54/54、resources 递归 45/45）、b3c 递归 51/51、b5a 递归 10/10（ai-chat 2 + gateway 8）、b5b/mcp 递归 47/47、b6a 递归 22/22、contracts 49/49 全部 .ts、routes 41/41 已迁 .ts（routes 收口，0 .js）、fastify 顶层 22/22 已迁 .ts（批次 7e 收口，0 .js；src/http/fastify 递归 112/112）；contracts 批次 7b 收口、routes 批次 7c 前 21 个 + 批次 7d 其余 20 个迁移、fastify 顶层批次 7e 迁移；b3c 批次 5h 收口、b5a 批次 6a 收口、b5b/mcp 批次 6c 收口（10 + 13 + 11）、b6a 顶层批次 6d 收口、b6a/public 批次 6e 收口（b6a 递归 22/22）；infra/composition/entry 批次 7f 已迁 .ts（infra 11/11、composition 8/8、entry 1/1）；test 批次 8a–8i 起全部 .ts（373 个 `test/**/*.ts`：323 个 `test/*.test.ts`（a* 38 + b* 33 + c 7 + d 8 + e 2 + f* 124 + g 2 + h 2 + l 8 + m 20 + n 5 + o 6 + p 18 + r 6 + s 22 + t 7 + u 1 + v 12 + w 2）+ 44 个 `test/helpers/*.ts` + 6 个 `test/fixtures/**/*.ts`，`test/**` 的 `.js`/`.mjs` 为 0）、scripts 批次 9a 起 44 个全部 `.ts`（根 27 + lib 14 + contract 3；`scripts/**` 的 `.js`/`.mjs` 为 0）、tools 批次 9c 起 41 个全部 `.ts`（根 4 + fixture 37；`tools/**` 的 `.js`/`.mjs` 为 0）；根业务入口为 `server.ts`）
npm run typecheck:test  # 测试类型检查（tsc --noEmit，批次 8a–8i 起：tsconfig.test.json 检查 `test/**/*.ts` 373 个（323 用例 + 44 helpers + 6 fixtures）；`test/**` 无 `.js`/`.mjs`）
npm run typecheck:scripts # scripts/tools 类型检查（tsc -p tsconfig.scripts.json --noEmit，批次 9a/9c 起：scripts/** 44 个 `.ts` + tools/** 41 个 `.ts` = program 85；tools 无 `.mjs`）
npm test                # 后端单测：先 build:backend，再用 dist loader 跑 dist（需先 build:web 产出 public/；发现 `.test.ts`（`.test.js` 兼容发现，当前 0），全量测试必须走此入口）
npm run test:web        # 前端单测（Vitest）
npm run e2e             # Playwright（串行，调试单文件用）
npm run e2e:sharded     # 并行 e2e：构建一次 + 默认 2 个独立 shard（E2E_SHARDS=1..4）；gate:test 用它
npm run docs:check      # 文档/规范/链接/密钥/行数/DESIGN token 校验
npm run licenses:check  # 生产依赖 + 前端打包闭包许可证覆盖
npm run public:check    # 公开树构建、docs:check 与脱敏扫描（末行 scanned=n hits=0）
node dist/scripts/db-migrate.js apply --data-dir <绝对目录>   # 3.0 显式初始化/迁移（需先 build:backend）
node dist/scripts/db-backup.js --data-dir <绝对目录>          # VACUUM INTO 备份 + manifest/SHA256
node dist/scripts/db-restore.js --backup <目录> --data-dir <绝对目录> [--force]
```

单测示例：先 `npm run build:backend`，再 `node --import ./test/helpers/dist-register.ts --test test/xxx.test.ts`（或直接 `npm test`）；`npx vitest run web/src/...`、`npx playwright test e2e/xxx.spec.ts`。

## 硬约束（必须）

- 不提交、不输出、不写入日志/截图/群消息：密钥、token、App Secret、`secret.key`、真实公开 slug/链接、生产凭据。
- 生产写操作、部署、重启、改生产配置必须在用户明确确认后执行；不得自行 SSH 或操作生产。
- 测试写操作只限任务授权 + 唯一前缀 + 用后清理；不得写既有生产数据、不得真实外发通知。
- 跨主机破坏性操作（PVE/CT 销毁、存储销毁、NAS 系统变更）必须先向用户确认命令、影响、回滚方式。
- 不删除历史文档；只归档。`docs/archive/` 下的内容不得作为当前规范。
- 不手改构建产物；不 force-push；不做旧版兼容，替代旧功能时在产物与汇报中列「不兼容变更（旧 → 新）」。
- 全量 TS 迁移冻结期：全量 TS 完成前不做新功能/新页面/新 API/新业务能力；仓库根（含 `server.*`，基线中已有根配置除外）、`src/**`、`web/src/**` 不得新增 `.js/.jsx/.mjs/.cjs`（`test` 批次 8、`scripts` 批次 9a、`tools` 批次 9b/9c 已完成；根业务入口 `server.ts`，`tools/**` 41/41 `.ts`）；`dist/` 不提交、不进公开树。
- 公开仓库前必须通过 `npm run public:check`（0 命中）、`npm run licenses:check` 与 `docs:check`；不公开真实域名/IP/邮箱/凭据路径。

## 仓库地图

| 路径 | 作用 |
| --- | --- |
| `server.ts` | 进程入口：Fastify 编排（`src/entry/fastify-entry.ts`） |
| `src/http/fastify/` | Fastify 路由、插件、中间件、静态文件、公开响应 |
| `src/infra/` | 配置、客户端 IP、日志、代理 socket、内嵌 Sub-Store |
| `src/modules/` | 领域模块（b3b/b3c/b4/b5a/b5b/b6a + auth/holidays/logs/…） |
| `src/platform/` | 3.0 db/迁移/备份/密钥（唯一 `initDb()` 注入） |
| `web/src/` | 前端源码（app/pages/components/styles/lib/hooks） |
| `public/` | Vite 构建产物与静态资源；不手写页面 JS/CSS |
| `test/`、`web/src/**/*.test.*`、`e2e/` | 后端/前端/e2e 测试 |
| `scripts/` | 构建、门禁、格式、文档/许可证/公开树检查脚本 |
| `docs/` | 长期文档（索引 `docs/README.md`）；`docs/en/` 为英文文档 |
| `DESIGN.md` | UI 单一设计契约；值以 `web/src/styles/tokens.css` 为准 |
| 内部 AI 流水线配置 | 属于内部研发工具，不随公开仓库发布；外部贡献者无需使用 |

## 文档地图与阅读顺序

先读 `docs/README.md`（唯一索引），再按角色进入 current 文档：

1. 所有人：`AGENTS.md` → `docs/README.md` → `README.md`。
2. 产品：`docs/architecture.md` → `README.md`。
3. UI：`DESIGN.md` → `docs/coding-standards.md` 前端章节 → `web/src/styles/tokens.css`。
4. 研发：`docs/architecture.md` → `docs/coding-standards.md` → 相关领域文档。
5. 测试：`docs/test-data-fixture.md` → `docs/coding-standards.md` 测试章节。
6. 部署：`docs/architecture.md` → `docs/migrations/3.0-upgrade.md` → `docs/usage.md` 部署/反代/备份章节。

规则：一条规则只有一个事实来源；发现文档互相矛盾，以 `docs/README.md` 标记的 `current` 为准，并在当前任务中修正。不要读取 `docs/archive/` 作为规范。

## 单一事实来源

| 事实 | 唯一来源 |
| --- | --- |
| 产品版本 | `package.json.version`；README 只保留一行当前版本 |
| 测试文件数量 | 按运行器与 `test/**/*.ts` 实际发现，不写死 |
| 进程/端口/目录/数据流/仓库地图/命令/端点摘要 | `docs/architecture.md` |
| 产品定位/硬规则/流程索引 | 本文件 |
| 代码规范 | `docs/coding-standards.md`（v3.4） |
| AI 助手/MCP 契约 | `docs/ai-assistant-mcp.md` |
| 视觉意图/token/动效预算 | `DESIGN.md`；值以 `tokens.css` 为准 |
| 公开树/脱敏口径 | `docs/open-source.md` + `scripts/open-source-manifest.json` |
| 历史 | `docs/archive/**` + `CHANGELOG.md` |

## 开发流程

- 功能变更先补测试，再跑 `npm run gate:dev`；提交前工作区干净、diff 只含预期文件。
- 生产发布必须用户确认；确认前停在待发布，回滚方案写在发布任务产物中。
- 公开仓库前必须完成：`npm run public:check` 0 命中、`npm run licenses:check`、`npm run docs:check`、`npm audit --omit=dev --audit-level=high`；仓库公开/历史重写/镜像推送由用户单独确认。
- 不把“本地能跑”当“可发布”。

## 完成定义

- 代码/文档符合 `docs/coding-standards.md`；新代码达标，改存量不恶化。
- `gate:dev`/`gate:test` 通过；文档任务额外 `docs:check` 通过。
- 变更说明、测试证据、回滚方式齐全；无密钥/真实路径泄漏。
- 不把“本地能跑”当“可发布”；生产发布以用户确认为准。
