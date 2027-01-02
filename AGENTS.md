# AGENTS.md — Subdeck

Subdeck（订阅控制台）是自托管的订阅聚合与 AI 网关管理台：Node.js 服务 + React 前端 + 内置 MCP 服务。本文件是所有 AI 工具的唯一入口；Claude Code 通过薄 `CLAUDE.md` 的 `@AGENTS.md` 读取本文件。

## 技术栈

- 运行时：Node.js 26（以 `package.json` 的 `engines` 为准），ESM；运行时依赖以 `package.json` 的 `dependencies` 为准，受依赖治理门禁约束（`package-lock.json` 根依赖一致、`server.ts` + `src/**` 裸模块 import 仅可解析到 `dependencies` 或 `node:` 内置、禁止 devDependency/未声明模块、按目录保留 Node 内置导入登记；新增依赖需通过许可证/第三方通知/SBOM 与 `licenses:check`、`npm audit --omit=dev --audit-level=high`、`public:check` 及 Docker 生产依赖镜像检查，规则与逐项裁决见 `docs/dependency-decisions.md`）。**依赖选型遵循官方优先顺序**：官方插件/官方 SDK/官方维护包 → 官方标准/平台内置 API → 活跃社区库 → 自研薄策略层；在库自身配置/扩展点/可注入 fetch 等范围内适配，不改依赖源码，能换尽换（详见 `docs/coding-standards.md` §1 与 `docs/dependency-decisions.md`）。默认入口是 Fastify（`server.ts` → `src/entry/fastify-entry.ts` → `src/composition/fastify-app.ts`），无旧 HTTP 回退。
- 后端：`server.ts`、`src/entry/`、`src/composition/`、`src/http/fastify/`（路由/插件）、`src/platform/`（DB/迁移/密钥）、`src/shared/`、`src/infra/`、`src/modules/`（领域模块）、`node:sqlite`。全量 TS 迁移完成（批次 0–10l，4.18.0 起）：生产用 `npm run build:backend` 的 `dist/` 产物启动，新业务源文件必须 `.ts`；冻结观察期已于 2026-12-15 由用户解冻，新功能/新页面/新 API/新业务能力恢复；细则见 `docs/coding-standards.md` §27。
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
npm run gate:dev        # 提交前门禁：diff/docs/lint（导入环+分层+禁用注释）/lint:all/format/baseline/contract/禁新增JS/typecheck:backend/typecheck:test/typecheck:scripts/build:web/build:backend/size；改了 web/ 时加跑 ui:check
npm run gate:test       # 全量门禁：gate:dev + 后端/前端/e2e
npm run typecheck:backend # 后端类型检查（tsc --noEmit，批次 4b 起 TS-only：84 个 shared TS（35 顶层 + 10 ai 顶层 + 18 protocol + 4 holidays + 9 pricing + 8 external-mcp）+ 18 个 platform TS + 925 个 modules TS（含 ai-workbench 259；各域明细以 `test/backend-typecheck-pilot.test.ts` 的派生断言为准）+ 143 个 http TS（fastify/ 下 contracts 68 + routes 53 + 顶层 22）+ 27 个 infra/composition/entry TS（infra 12 + composition 14 + entry 1）+ 根入口 server.ts = 1198 个受检 TS；+2 个 src/types 骨架 = 1200 个仓库 TS；include 1202；--listFiles 1202（1202 项 + 0 传递加载 JS；src/modules 925/925、src/** 递归 0 .js）；src/shared 84/84、src/platform 18/18、src/http 143/143 维持）；test 批次 8a–8i 起全部 .ts（633 个 `test/**/*.ts` = 575 用例 + 54 helpers + 4 fixtures）、scripts 批次 9a 起 74 个全部 `.ts`（根 37 + lib 34 + contract 3）、tools 批次 9c 起 47 个全部 `.ts`（根 4 + fixture 43）；批次 10k 起 `tsconfig.base` 统一 strict 家族 8 项（单一事实来源，派生配置不再重复覆盖），backend/build `allowJs:false`、移除 `checkJs`、build include 去 `src/**/*.js`；test 批次 10j 起 `allowJs:false`（strict 错误 0，program 638）；scripts 批次 10i 起 `allowJs:false`（283→0，program 121）；CI 静态检查显式 `check:no-new-js`，JSDoc 类型标签全仓 0）
npm run typecheck:test  # 测试类型检查（tsc --noEmit，批次 8a–8i 起：tsconfig.test.json 检查 `test/**/*.ts` 633 个（575 用例 + 54 helpers + 4 fixtures）；批次 10j 起 `allowJs:false`，批次 10k 起 strict 家族继承 base（单一事实来源），strict 错误 3,264→0；`test/**` 无 `.js`/`.mjs`）
npm run typecheck:scripts # scripts/tools 类型检查（tsc -p tsconfig.scripts.json --noEmit，批次 9a/9c 起收范围、10i 起 `allowJs:false`、10k 起 strict 家族继承 base：scripts/** 74 个 `.ts`（根 37 + lib 34 + contract 3）+ tools/** 47 个 `.ts` = program 121，strict 错误 283 → 0；tools 无 `.mjs`）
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
node dist/scripts/db-backup-verify.js --bundle <备份目录> [--min-rows <表>=<N>]   # 备份校验（只读；发版回滚点必跑）
```

单测示例：先 `npm run build:backend`；定向子集用 `SUB_DECK_TEST_FILES=test/xxx.test.ts:test/yyy.test.ts npm test`（走沙箱与残留终检）；单文件调试可 `node --import ./test/helpers/dist-register.ts --test test/xxx.test.ts`（用 `timeout` 包裹；裸跑绕过沙箱易留 /tmp 残留）；全量直接 `npm test`；`npx vitest run --config web/vitest.config.ts web/src/...`（从仓库根跑必须带 `--config`，否则 `@/` 别名不生效）、`npx playwright test e2e/xxx.spec.ts`。

## 硬约束（必须）

- 不提交、不输出、不写入日志/截图/群消息：密钥、token、App Secret、`secret.key`、真实公开 slug/链接、生产凭据。
- 生产写操作、部署、重启、改生产配置必须在用户明确确认后执行；不得自行 SSH 或操作生产。
- 测试写操作只限任务授权 + 唯一前缀 + 用后清理；不得写既有生产数据、不得真实外发通知。
- 跨主机破坏性操作（PVE/CT 销毁、存储销毁、NAS 系统变更）必须先向用户确认命令、影响、回滚方式。
- 不删除历史文档；只归档。`docs/archive/` 下的内容不得作为当前规范。
- 不手改构建产物；不 force-push；不做旧版兼容，替代旧功能时在产物与汇报中列「不兼容变更（旧 → 新）」。
- 新代码必须 `.ts`（2026-12-15 已解冻，不再冻结新功能）：仓库根（含 `server.*`，基线中已有根配置除外）、`src/**`、`web/src/**`、`test/**`、`scripts/**`、`tools/**` 不得新增 `.js/.jsx/.mjs/.cjs`（批次 10k 起无目录豁免；固定基线 `79df9c73` 中已存在的路径仍放行，公开仓库无该私有基线时回退到公开快照根提交 `f356d681`；根业务入口 `server.ts`，`tools/**` 47/47 `.ts`）；`dist/` 不提交、不进公开树。
- 公开仓库前必须通过 `npm run public:check`（0 命中）、`npm run licenses:check` 与 `docs:check`；不公开真实域名/IP/邮箱/凭据路径。

## 仓库地图

| 路径 | 作用 |
| --- | --- |
| `server.ts` | 进程入口：Fastify 编排（`src/entry/fastify-entry.ts`） |
| `src/http/fastify/` | Fastify 路由、插件、中间件、静态文件、公开响应 |
| `src/infra/` | 配置、客户端 IP、日志、代理 socket、内嵌 Sub-Store |
| `src/modules/` | 领域模块（b3b/b3c/b4/b5a/b5b/b6a + auth/holidays/logs/…） |
| `src/platform/` | 3.0 db/迁移/备份/密钥（唯一 `initDb()` 注入） |
| `src/entry/`、`src/composition/` | 进程入口编排与 Fastify 应用装配 |
| `src/shared/` | 跨域共享纯函数与类型（顶层工具 + `ai/` 协议/定价/节假日） |
| `web/src/` | 前端源码（app/pages/components/styles/lib/hooks） |
| `public/` | Vite 构建产物与静态资源；不手写页面 JS/CSS |
| `test/`、`web/src/**/*.test.*`、`e2e/` | 后端/前端/e2e 测试 |
| `scripts/` | 构建、门禁、格式、文档/许可证/公开树检查脚本 |
| `tools/` | 内部工具脚本（47 个，全部 `.ts`；根 4 + fixture 43） |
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
6. 部署：`docs/architecture.md` → `docs/usage.md` 部署/反代/备份章节。

规则：一条规则只有一个事实来源；发现文档互相矛盾，以 `docs/README.md` 标记的 `current` 为准，并在当前任务中修正。不要读取 `docs/archive/` 作为规范。

## 单一事实来源

| 事实 | 唯一来源 |
| --- | --- |
| 产品版本 | `package.json.version`；README 只保留一行当前版本 |
| 测试文件数量 | 按运行器与 `test/**/*.ts` 实际发现，不写死 |
| 进程/端口/目录/数据流/仓库地图/命令/端点摘要 | `docs/architecture.md` |
| 产品定位/硬规则/流程索引 | 本文件 |
| 代码规范 | `docs/coding-standards.md`（v3.6） |
| AI 工作台/MCP 契约 | `docs/ai-workbench-mcp.md` |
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
