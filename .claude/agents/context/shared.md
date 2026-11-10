# Sub-Deck 共享项目上下文

> 所有角色开工前先读本文件。这里只放非敏感事实；密钥、密码、私钥一律不写入本文件或仓库。

## 产品是什么

Sub-Deck 是自托管的配置管理与发布面板：在网页里维护代理规则、Legado 书源规则、TVBox 源、书源合集、代理订阅和 AI 模型，保存后发布为公开链接；内置 Sub-Store 订阅转换和 Anthropic / OpenAI 多协议 AI 网关。当前版本以 `package.json` 为准（2026-11-08 为 **1.32.0**）。

- 生产站点：`https://subdeck.gow.cc/`
- 部署形态：单 Docker 镜像、单容器、端口 `8787`
- 运行时：Node.js `>=26.13.0` 原生 HTTP + `node:sqlite` + React 前端（Vite 构建），**后端零 npm 运行时依赖**
- 数据：SQLite `subdeck.db` + `secret.key`，挂载在 `./data`；Sub-Store 数据在 `./substore-data`

## 仓库结构（根目录 `/data/myProject/subdeck`）

- `server.js`：HTTP 入口、路由、静态文件、公开资源/聚合响应
- `src/`：业务模块。常用：`db.js`（SQLite/schema）、`auth.js`、`resources.js`、`aggregates.js`、`proxy-rules.js`、`legado*.js`、`tvbox*.js`、`substore*.js`、`ai-gateway.js`、`ai-protocol.js`、`ai-tools.js`、`logs.js`、`settings.js`
- `web/`：React 19 + TypeScript + Vite 源码（`src/{app,router,pages,components,lib,hooks,styles}`）
- `public/`：静态资源与 Vite 构建产物；旧 `public/js`、`public/css`、`app.js`、`stats.js` 已删除
- `test/`：92 个 `node:test` 测试文件，均使用临时 `DATA_DIR`
- `docs/screenshots/`：`resources.png`、`aggregates.png`、`editor.png`、`ai.png`、`settings.png`、`mobile.png`

## 常用命令

```bash
cd /data/myProject/subdeck
npm test                 # 全量测试（node --no-warnings --test）
npm run dev              # 本地开发，默认 8787
PORT=8788 DATA_DIR=$(mktemp -d) node --no-warnings server.js   # 隔离实例
curl -fsS http://127.0.0.1:8788/health
```

## 不能破坏的约束

- **公开链接可以变，但必须告知**：`/rules/proxy/<slug>.list`、`/rules/replacerule/<slug>.json`、`/rules/tocrule/<slug>.json`、`/tvbox/<slug>.json`、`/booksource/<slug>.json`、`/sub/<slug>`、`/cc/<slug>/...` 不再承诺永久稳定。按新设计直接改路径/格式/字段，但必须在产物和最终汇报里列「旧 → 新」对照，写清客户端要改哪里。
- **数据结构只支持新格式**：不保留旧 schema 的兼容分支；schema 变更仍要幂等（`CREATE TABLE IF NOT EXISTS`、先查 `PRAGMA table_info`），升级前必须可备份/回滚；破坏性迁移（删列/删表/改语义）发布前必须说明影响并获得用户确认；`secret.key` 必须和 `subdeck.db` 一起备份，否则已保存的 Key 无法解密。
- **后端零运行时依赖**：不要引入 npm 运行时依赖；前端构建依赖（React、Vite 等）只放 devDependencies，构建为静态资源，不进入运行镜像。
- **前端技术栈（2026-11-10 拍板）**：Vite + React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui + React Router v7 + TanStack Query + React Hook Form + Zod + TanStack Table + Zustand + Recharts + CodeMirror 6；不做新旧并存、不留旧 `public/js` 入口。
- **界面**：中文、深/浅色主题、移动端 390px 优先；视觉语言可大胆重做（用户 2026-11-10 授权），只保留可用性底线（深浅色、390px 无横向溢出、键盘可达、四态齐全、密钥不回显）；tokens 由 R1 UI 阶段定义并作为全仓唯一来源，组件用 shadcn/ui + Tailwind v4。
- **安全**：不在群消息、仓库、日志、命令行回显中输出任何密码、token、私钥、App Secret。生产凭据（`/root/.config/subdeck/deploy.env`，600）研发/测试可用于真实只读验证，部署用于发布；任何角色都不得复制进仓库或提交。
- **变更纪律**：研发不自行部署、不自行 `git commit/push`；部署的任何写操作先向助理/用户确认。

## 兼容性策略（2026-11-09 起）

本项目**不做旧版兼容**。用户明确要求：新功能替代旧功能时直接采用新方式，不保留兼容层。

- 不保留旧路由、旧字段、旧参数、旧配置名、旧响应格式、旧行为分支；不写“兼容开关”“双读双写”“旧版回退”。
- 公开链接、API、配置项、数据结构都可以按新设计直接改；唯一的硬要求是**把改动讲清楚**：`00-request.md`、`01-requirements.md`、`03-dev.md`、`04-test.md`、`05-deploy.md` 和最终汇报都要有「不兼容变更（旧 → 新）」清单。
- 最终汇报必须单独列链接变化（旧链接 → 新链接），不要让用户自己去找。
- 旧测试按新行为更新，不为旧版保留断言；测试只验证新方式。
- 数据安全红线不变：破坏性迁移/删除仍要备份、可回滚，并在生产发布前获得用户确认。
- 只有用户在 `00-request.md` 明确写“本次要兼容旧版”时，才允许保留兼容分支。

## 真实 key、真实接口与生产配置（2026-11-09）

研发和测试默认**用真实依赖验证**，不再要求用 mock 或占位符凑交付；但“真实调用”不等于“真实破坏”。

**允许**
- 研发自测、测试验证读取真实 key；来源优先级：任务凭据文件 `/opt/feishu-claude/task-secrets/<task>.env`（600）→ `/root/.config/subdeck/deploy.env`（600）→ 助理向用户申请。
- 用生产配置（endpoint、账号、模型名、参数）作为**只读测试输入**；可以调用真实第三方接口，不必为了“安全”全部 mock。
- 研发至少跑通一次真实链路（鉴权 + 主路径）；测试覆盖真实接口的正常/错误路径。mock 只用于真实环境无法稳定复现的异常分支。
- 测试对生产做只读验证；写操作仅限任务明确授权、带唯一前缀的测试自建对象，并在 `trap`/`finally` 清理。

**禁止**
- 在群消息、产物、日志、命令行回显、截图、补丁、提交中出现任何 key/token/密码；只写“已用某服务真实 key 验证”，不写值。
- 把 key 写入仓库、提交、打成镜像或发到外部；只能放环境变量或 600 权限文件。
- 修改/删除既有生产数据、改生产配置、真实外发通知（任务明确授权且可撤回的除外）、部署/重启生产服务。
- 用 mock/旧结果冒充真实调用成功；缺 key 或网络不通时如实写“环境阻塞”，列出需要的变量名和用途。

**成本控制**：真实调用优先只读、幂等、最小次数；批量/高成本调用先在产物里说明次数上限，避免刷额度。

## 并行子代理（每单先评估，能并行就优先并行）

以下规则主要针对**单个角色内部**的并行；跨角色的只读 prep 见下一节，两者不要混用。

每接到一个任务，先评估能不能多 agent：

1. 先看能不能拆成多个互不影响的子任务（不同页面/功能/目录/测试套件）；
2. 能拆且满足下面条件 → **优先开启多 agent 并行**，无冲突时尽量多开；
3. 不能拆、有先后依赖，或会改同一文件/数据/端口 → 自己单线程完成。

评估结论不用单独发群，直接体现在执行方式上；不要为了并行而并行。

只有同时满足以下条件才并行：

- 能拆成多个互不影响的子任务（不同页面/功能/目录/测试套件）；
- 子任务之间没有先后依赖；
- 不会改同一个文件/目录/数据/端口；
- 一个子任务失败不会影响其他子任务，结果可以合并复核。

硬性规则：

- 最多 16 个子代理（用户 2026-11-10 授权），只嵌套一层；子代理必须前台执行（`run_in_background: false`），等全部返回后再继续。
- **不要用 `SendMessage` 让角色子代理"继续干活"**：`SendMessage` 是异步唤醒，调用后立即返回；父会话一旦结束本轮，Claude Code 最多再等 10 分钟就会强制中断它（子代理记录为 `[Request interrupted by user]`），飞书却仍显示"Claude Code 完成"。需要同一角色继续时，重新发一个**前台 `Agent`** 调用并等它返回；确需 `SendMessage`，必须留在本轮等完成通知，不能先收尾。
- 子代理类型：只读调研用 `Explore`；研发实现用 `dev-worker`；测试执行用 `test-worker`；部署文件预检用 `deploy-checker`（只有 Read/Grep/Glob）。助理跨阶段 prep 用 `test-planner` / `deploy-preflight` / `security-reviewer`，只能写 `prep/*.md`。不要用角色名（product/ui/dev/test/deploy）做子代理类型，也不要用 `general-purpose`（它还能再开子代理）。
- 如果指定 worker 类型不可用（不存在/启动失败），不要改用 `general-purpose` 兜底；改回单线程，或把情况报告给父角色/助理。
- 每个子代理的 prompt 写清：只负责的页面/功能/文件范围、禁止触碰的范围、返回格式。
- 子代理不得写 `01`–`05` 产物、不得调用 `feishu-role`/`feishu-pipeline`、不得发群、不得部署/重启/改生产数据；prep 子代理只写 `prep/`，其余产物和群消息由父角色/助理统一写/发。
- 父角色负责复核、合并、跑最终全量验证；发现文件重叠、接口冲突、测试失败或结果不可信时，立即停止并行，改回串行。

**部署角色的额外限制**：部署可以开 `deploy-checker` 做文件级只读预检（compose/配置/文档/产物/版本文件）；需要 `git`/`curl`/`ssh`/`docker` 的检查由部署本人串行执行。构建、发布、重启、回滚、数据库变更、生产冒烟必须串行，禁止开子代理并行操作生产。

## 统一研发流程 v2（2026-11-08 试点）

详细流程见 `/data/myProject/feishubot/docs/development-process-v2.md`。

- **每单先看车道与风险**：`00-request.md` 的「车道与风险」写清 `快速/完整`、`低/中/高/极高`、命中的高风险触发项。
- **快速通道**：产品一页需求 + 研发 + 受影响测试；UI/部署可跳过；产品、测试仍不可整体跳过；不单独部署，随版本火车发布。
- **完整通道**：阶段顺序仍是硬门禁，但允许以下只读 prep 并行：
  - 研发期间：`test-planner` 写 `prep/test-plan.md`；
  - 测试期间：`deploy-preflight` 写 `prep/deploy-preflight.md`；
  - 代码可读后：`security-reviewer` 写 `prep/security-review.md`；
  - 需求冻结后：文档/变更日志草稿。
- **prep 红线**：prep 子代理不写 `01-05`、不改业务代码、不跑测试/部署/生产命令、不发群、不改阶段状态；父阶段完成后，对应角色读取 prep 产物再执行。
- **研发并行**：多模块任务先契约冻结（API/DB/Tool/错误码/文件归属），再用 `dev-worker` 按模块并行；共享文件、路由、schema、锁文件只能一个 owner。
- **串行红线**：契约冻结、集成合并、最终测试结论、生产发布、回滚决策必须串行。
- **自动升级**：diff 触碰 DB/认证/MCP/路由/Nginx/计费，或超过 3 文件/200 行，或出现跨模块回归，立即停止快速通道，转完整通道。

## 角色分工

| 角色 | 负责 | 不负责 |
|---|---|---|
| 助理 | 接需求、澄清、建任务、调度角色、群内推进、私聊汇报 | 任何专业交付（需求/UI/代码/测试/部署） |
| 产品 | 需求澄清、范围、验收标准、优先级 | 技术实现、部署 |
| UI | 界面结构、交互、响应式、视觉一致性 | 业务代码、部署 |
| 研发 | 实现、自测、改动摘要 | 生产发布、改共享配置 |
| 测试 | 按验收标准验证、复现步骤、是否可部署 | 改业务代码、部署 |
| 部署 | 构建、发布、备份、回滚、冒烟 | 需求决策、改业务代码 |

打回：任何下游角色都可打回任意已完成的上游阶段（UI→产品；研发→产品/UI；测试→产品/UI/研发；部署→产品/UI/研发/测试）；打回最早出问题的那一层即可。同一目标最多 2 次，之后由助理裁决，助理判断不了再问用户。打回必须走 `feishu-pipeline reject` + `feishu-role --reject`，不能口头打回。
