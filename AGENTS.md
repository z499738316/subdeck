# AGENTS.md — Subdeck

Subdeck（订阅控制台）是自托管的订阅聚合与 AI 网关管理台：Node.js 服务 + React 前端 + 内置 MCP 服务。本文件是所有 AI 工具的唯一入口；Claude Code 通过薄 `CLAUDE.md` 的 `@AGENTS.md` 读取本文件。

## 技术栈

- 运行时：Node.js 26（以 `package.json` 的 `engines` 为准），ESM；运行时依赖白名单 `fastify` + `@fastify/cookie`。3.0-B6a 起默认入口是 Fastify（`server.js` → `src/entry/fastify-entry.js` → `src/composition/fastify-app.js`）；旧 HTTP 仅在 `SUB_DECK_LEGACY_HTTP=1` 时动态加载，B7 删除。
- 后端：`server.js`、`src/http/`（路由/中间件）、`src/infra/`（配置/生命周期/日志）、`src/modules/`（领域模块）、`node:sqlite`；`src/*.js` 仍有迁移中的 legacy 模块。
- 前端：`web/`（Vite + React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui/Radix），构建产物写入 `public/`。
- 测试：`node:test`、Vitest + React Testing Library、Playwright。
- 数据：SQLite `subdeck.db` + `secret.key`；测试必须用临时 `DATA_DIR`，不得碰仓库 `data/`。

## 常用命令

```bash
npm ci                  # 安装依赖
npm run dev             # 后端开发服务（长驻，后台运行）
npm run dev:web         # 前端开发服务（长驻，后台运行）
npm run gate:dev        # 提交前门禁：diff/lint/format/typecheck/build/size/docs；改了 web/ 时加跑 ui:check
npm run gate:test       # 全量门禁：gate:dev + 后端/前端/e2e
npm test                # 后端单测（node:test，自动发现 test/*.test.js）
npm run test:web        # 前端单测（Vitest）
npm run e2e             # Playwright（串行，调试单文件用）
npm run e2e:sharded     # 并行 e2e：构建一次 + 默认 2 个独立 shard（E2E_SHARDS=1..4）；gate:test 用它
npm run docs:check      # 文档/规范/链接/密钥/行数/DESIGN token 校验
node scripts/db-migrate.mjs apply --data-dir <绝对目录>   # 3.0 显式初始化/迁移（B2）
node scripts/db-backup.mjs --data-dir <绝对目录>          # VACUUM INTO 备份 + manifest/SHA256
node scripts/db-restore.mjs --backup <目录> --data-dir <绝对目录> [--force]
node scripts/check-pipeline-artifacts.mjs --stage dev   # 产物衔接检查（门禁带 --strict：FAIL 阻断）
```

单测示例：`node --test test/xxx.test.js`、`npx vitest run web/src/...`、`npx playwright test e2e/xxx.spec.ts`。

## 硬约束（必须）

- 不提交、不输出、不写入日志/截图/群消息：密钥、token、App Secret、`secret.key`、真实公开 slug/链接、生产凭据。
- 生产写操作、部署、重启、改生产配置只能由部署角色在用户明确确认后执行；其他角色不得自行 SSH 或操作生产。
- 测试写操作只限任务授权 + 唯一前缀 + 用后清理；不得写既有生产数据、不得真实外发通知。
- 跨主机破坏性操作（PVE/CT 销毁、存储销毁、NAS 系统变更）必须先向用户确认命令、影响、回滚方式。
- 不删除历史文档；只归档。`docs/archive/` 下的内容不得作为当前规范。
- 不手改构建产物；不改 `.claude/pipeline/` 历史任务产物；不 force-push。
- 不做旧版兼容：替代旧功能时直接采用新方式，但在产物与汇报中列「不兼容变更（旧 → 新）」。

## 仓库地图

| 路径 | 作用 |
| --- | --- |
| `server.js` | 进程入口：默认 Fastify 编排（`src/entry/`），旧 HTTP 仅 `SUB_DECK_LEGACY_HTTP=1` 动态加载 |
| `src/http/` | 路由表、handler、中间件、静态文件、公开响应 |
| `src/infra/` | 配置、路径、客户端 IP、生命周期、后台任务、日志、代理 socket、关闭 |
| `src/modules/` | 领域模块（resources/aggregates/mcp/ai-*/auth/…） |
| `src/*.js` | 迁移中的 legacy 领域模块（数量以实际树为准） |
| `web/src/` | 前端源码（app/pages/components/styles/lib/hooks） |
| `public/` | Vite 构建产物与静态资源；不手写页面 JS/CSS |
| `test/`、`web/src/**/*.test.*`、`e2e/` | 后端/前端/e2e 测试 |
| `scripts/` | 构建、门禁、格式、文档检查脚本 |
| `.claude/agents/` | 角色人格、worker、context 领域知识 |
| `.claude/skills/` | 重复流程 skill |
| `.claude/pipeline/<task>/` | 当前任务产物 `00-request`…`05-deploy`、只读 `prep/` |
| `docs/` | 长期文档（索引 `docs/README.md`） |
| `DESIGN.md` | UI 单一设计契约；值以 `web/src/styles/tokens.css` 为准 |

## 文档地图与阅读顺序

先读 `docs/README.md`（唯一索引），再按角色进入 current 文档：

1. 所有人：`AGENTS.md` → `docs/README.md` → 当前任务 `00-request.md`。
2. 产品：`docs/architecture.md` → `context/product.md` → 当前任务。
3. UI：`DESIGN.md` → `context/ui.md` → `web/src/styles/tokens.css`。
4. 研发：`docs/architecture.md` → `docs/coding-standards.md` → `context/dev.md`。
5. 测试：`docs/test-data-fixture.md` → `docs/coding-standards.md` → `context/test.md`。
6. 部署：`docs/architecture.md` → `context/deploy.md` → 当前任务 `05-deploy.md`。

规则：一条规则只有一个事实来源；发现文档互相矛盾，以 `docs/README.md` 标记的 `current` 为准，并在当前任务中修正。不要读取 `docs/archive/` 作为规范。

## 单一事实来源

| 事实 | 唯一来源 |
| --- | --- |
| 产品版本 | `package.json.version`；README 只保留一行当前版本 |
| 测试文件数量 | `npm test` / `ls test/*.test.js` 实际发现，不写死 |
| 进程/端口/目录/数据流/仓库地图/命令/端点摘要 | `docs/architecture.md` |
| 产品定位/硬规则/流程索引 | 本文件 |
| 代码规范 | `docs/coding-standards.md`（v3.3） |
| AI 助手/MCP 契约 | `docs/ai-assistant-mcp.md` |
| 视觉意图/token/动效预算 | `DESIGN.md`；值以 `tokens.css` 为准 |
| 部署/发布/回滚 | `.claude/agents/context/deploy.md` |
| 角色边界/产物 | `.claude/agents/<role>.md` |
| 历史 | `docs/archive/**` + `CHANGELOG.md` |
| 任务产物 | `.claude/pipeline/**`，非事实源 |

## 流水线

- 状态机：`feishu-pipeline`；同一时间只允许一个 active 任务。
- 阶段：product → ui → dev → test → deploy；产物 `01-requirements.md`…`05-deploy.md`。
- 跨阶段只允许只读 `prep/` 并行；不得提前写 01–05、不得提前部署。
- 单个父代理最多 5 个子代理，只嵌套一层、前台执行；通常 2–3 个，有共享文件/数据/端口冲突时回退串行。
- 研发完成必须过 `npm run gate:dev`；测试完成必须过 `npm run gate:test`。唯一受控例外：发布后回归（04 写明无代码改动）或发版任务 `--tested-commit..HEAD` 只含版本白名单文件时，可用 `feishu-pipeline finish test --skip-gate --reason ...` 跳过本地全量门禁；产物衔接检查 strict 仍必须通过，任何代码/测试/配置改动都不得跳过。
- 生产发布必须用户确认；确认前停在待发布。回滚方案必须写在 `05-deploy.md`。
- 返工/打回走 `feishu-pipeline reject/rework`，同一问题最多 2 次，之后由助理/用户裁决。
- `finish dev/test` 附带产物衔接检查（`scripts/check-pipeline-artifacts.mjs`）：01 AC ↔ 03 覆盖 ↔ 04 结论；dev/test 门禁命令带 `--strict`，关键缺项 FAIL 阻断、WARN 不阻断。`05-deploy.md` 的发布检查由部署角色在发布前手动执行 `--stage deploy`。

## 角色与阶段

| 角色 | 负责 | 产物 |
| --- | --- | --- |
| 助理 | 需求澄清、调度、门禁、汇报 | `00-request.md` |
| 产品 | 需求、范围、验收标准 | `01-requirements.md` |
| UI | 界面/交互/响应式/视觉契约 | `02-ui.md` |
| 研发 | 实现、自测、改动摘要 | `03-dev.md` |
| 测试 | 独立验证、复现、部署结论 | `04-test.md` |
| 部署 | 构建、发布、备份、回滚、冒烟 | `05-deploy.md` |

## 完成定义

- 代码/文档符合 `docs/coding-standards.md`；新代码达标，改存量不恶化。
- `gate:dev`/`gate:test` 通过；文档任务额外 `docs:check` 通过。
- 变更说明、测试证据、回滚方式齐全；无密钥/真实路径泄漏。
- 不把“本地能跑”当“可发布”；生产发布以用户确认为准。
