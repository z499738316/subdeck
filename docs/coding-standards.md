---
status: current
owner: dev
updated: 2026-12-26
canonical_for: ["coding-standards"]
supersedes: []
---

# Sub-Deck 代码规范 v3.6

- 生效日期：2026-11-11
- 适用范围：`server.ts`、`src/`、`web/`、`public/`（构建产物）、`scripts/`、`test/`
- 强制级别：**必须**（违反即不合并）、**应该**（默认遵守，偏离需说明）、**可以**（建议）
- 存量代码：不要求一次性改完；**新代码必须达标，改动存量文件时不得恶化**
- v3 变更：前端改为 Vite + React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui；新增前端构建/类型/测试门禁；删除原生 `public/js`、`public/css` 规范
- v3.1 变更（2026-11-11）：新增第 26 节「AI 工具注册与双入口暴露」硬规则
- v3.2 变更（2026-11-25）：S6-7b 把单 render 函数上限由 80 收紧为 60，与单函数统一取严（`scripts/check-size.js`、`test/check-size.test.js` 同批；第 5 节）
- v3.3 变更（2026-11-25）：S6-7c 把 `tools/**` 单函数上限由 90 收紧为 60，与单函数统一取严（`scripts/check-size.js`、`test/check-size.test.js`、`test/function-size-s6-7b.test.ts` 同批；第 5 节）
- v3.4 变更（2026-12-10）：全量 TS 批次 0；生产构建改为 tsc → `dist/`，新增「新代码必须 `.ts`」与冻结期规则（第 27 节）
- v3.4 解冻记录（2026-12-15）：用户决定解除全量 TS 冻结观察期（第 27.4 节）；第 27.1–27.3 的构建/启动、tsconfig 与「新代码必须 `.ts`」规则继续有效
- v3.5 变更（2026-12-24）：新增 §26.5「接口 AI 暴露声明」硬规则——每个 `/api/v1` 操作必填二选一（声明或 false + 理由），检查落在 `contract:check` 进 `gate:dev`，敏感面机器判定（A8 三段），与 PAT 登记是两个独立判断；§26 其余条款本次未改（整体改写留待后续版本）
- v3.6 变更（2026-12-26，批次 5）：§26 按 Phase 0 修订草案整体改写——标题改「AI 工作台能力声明与内置 MCP 工具注册（硬规则）」，废除「双入口默认暴露」，确立工作台接口暴露评估（§26.2）与内置 MCP 注册（§26.3）两个独立判断；PAT 策略同步条款进 §26.2；§12/§23/§24.1 与附录 A 的「AI 助手」口径改为「AI 工作台」；工具表文档改指 `docs/ai-workbench-mcp.md`；工具回归测试名跟随 `fastify-b5a-ai-tools` 的 MCP 回归口径
- 继承：v2 的后端模块边界、密钥强制、slug 唯一实现、不兼容变更清单、质量门禁原则继续有效

---

## 0. 三条总原则

1. **先可读，再可测，最后才是“优雅”。** 设计模式只在能消除重复分支、隔离变化时使用。
2. **一个文件只服务一个变化原因。** 文件变大通常不是“代码多”，而是职责混在一起。
3. **行为和契约变更必须显式。** 不写兼容层，但必须列「旧 → 新」清单。

---

## 1. 运行时与模块

- Node.js `>=26.13.0`，ESM（`"type": "module"`），只使用稳定 API。CI/本地工具链版本以仓库根 `.node-version` 为单一来源（workflow 用 `node-version-file`，Dockerfile 基础镜像与 `THIRD_PARTY_NOTICES.md` 由一致性测试锁定）；`engines.node` 只作最低支持下限。
- 内置模块必须带 `node:` 前缀：`import fs from 'node:fs'`。
- 后端运行时依赖治理（A0，取消精确数量白名单）：以 `package.json` 的 `dependencies` 为唯一声明来源，受以下门禁约束：`package.json.dependencies` 与 `package-lock.json` 根依赖（名称 + spec）一致；运行时源码（`server.ts` + `src/**`）裸模块 import 只能解析到当前 `dependencies` 或 `node:` 内置（禁止 devDependency、未声明模块与生成器），并按目录/文件保留 Node 内置逐文件登记；Docker 运行镜像只含生产依赖；新增/升级依赖必须使用精确版本、更新锁文件、通过许可证/第三方通知（`licenses:check` 同步 `THIRD_PARTY_NOTICES.md` 与 `licenses/`）、SBOM、`npm audit --omit=dev --audit-level=high` 与 `public:check`。**依赖选型顺序（2026-12-19 用户确认，长期规范）**：① 官方插件 / 官方 SDK / 官方维护包（如 Fastify 官方 `@fastify/*`、GitHub 官方 `@octokit/*`、npm 官方 `@npmcli/*`/`npm-package-arg`/`ssri`、Node 官方 `undici` 与 WHATWG API、MCP 官方 `@modelcontextprotocol/sdk` 等）→ ② 官方标准/平台内置 API → ③ 活跃社区库（优先纯 JS/WASM、无原生构建、维护活跃、许可证与供应链清晰）→ ④ 仅当以上均无法满足安全边界或行为契约时才自研薄策略层。新增/替换依赖必须按此顺序评估并在 `docs/dependency-decisions.md` 登记结论、薄层边界与重评条件；优先利用库自身的配置、hooks、插件点、可注入 fetch/agent 等扩展能力做薄适配，**不修改第三方或官方依赖源码**；能换尽换，不以“收益低/语法子集小/只是 dev 工具”为由保留自研；仍需保留的安全策略薄层与逐项重评条件登记在 `docs/dependency-decisions.md`。
- 前端依赖（React、Vite、Tailwind、shadcn/ui 等）只放 `devDependencies`，构建成静态资源；运行镜像只包含生产 `node_modules`（`npm ci --omit=dev`），不含前端 devDependencies，不需要 Node 运行前端构建。
- 禁止 CommonJS `require` / `module.exports`；唯一例外是第三方 `.cjs` bundle（如 Sub-Store）。
- 使用**命名导出**；禁止 `export default`。
- 顶层 `await` 只在入口使用；业务函数返回 Promise，由调用方决定等待。

```js
// 好
import path from 'node:path';
import { readSettings } from './settings.js';

// 不好
const path = require('path');
module.exports = { ... };
```

---

## 2. 目录与依赖边界

### 2.1 目录结构（3.0 已落地）

> 3.0 结构已全部落地：无 `src/*.js` 根门面、无旧 HTTP 层与旧装配；新代码进入
> `src/entry/`、`src/composition/`、`src/http/fastify/`、`src/platform/`、`src/infra/`、
> `src/modules/`、`src/shared/`。替代旧功能时直接采用新路径，不建同义门面。

```text
server.ts                 # 进程入口：只动态加载 src/entry/fastify-entry.ts
src/
  entry/                  # Fastify 入口编排（initDb/buildApp/listen/关闭）
  composition/            # fastify-app 装配根 + runtime-services + b3a..b5b services
  http/fastify/           # 横切插件与守卫、routes/ 路由注册、contracts/ 契约与 schema
  platform/               # db.js(initDb)/migrations/migrator/backup/restore/crypto
  infra/                  # 配置、客户端 IP、日志、代理 socket、内嵌 Sub-Store
  modules/
    b3b/ b3c/ b4/ b5a/ b5b/ b6a/  # 3.0 业务域（资源/聚合/订阅/设置/日志/体检/监控/AI/MCP/公开订阅）
    auth/ holidays/ logs/ notifications/ settings/ tvbox/ legado/ profile/ proxy/
    rule-formats/ slug/ ai-gateway/ ai-tools/ ai-workbench/ mcp/ mcp-server/
    monitor-hosts/ monitor-services/ vm-metrics/
  shared/                 # 无副作用共享纯函数
web/
  index.html
  src/{app,pages,components,lib,hooks,styles}
public/                   # Vite 构建产物（index.html、assets/），不手写源码
```

### 2.2 依赖方向（必须）

```text
server.ts / modules  ->  infra  ->  shared
modules A            -/->  modules B        # 需要协作时走 service 接口或 shared
shared               -/->  infra / modules  # shared 必须无副作用、无 IO
web/src              -/->  src              # 前端不得引用服务端文件
src                  -/->  web              # 后端不得依赖前端源码
public               # 只存构建产物，不手写页面代码
```

- 禁止循环依赖，**已纳入门禁**，要求全仓 0 环：未安装 `import-x/no-cycle`，改用内置实现的等价脚本 `node scripts/check-import-cycles.ts`（`npm run lint` 每次先跑、对全图生效，不受变更集限制，进而进入 `gate:dev`）。扫描 `server.ts`、`src/`、`scripts/`、`web/src/`；计入静态 `import`、`export ... from`、副作用 `import '…'`、字面量 `import('…')`、`@/` 别名与目录 `index`；不计 `import type`/`export type`、裸包名与非字面量动态 import。
- `shared/` 只放纯函数与常量：不读环境变量、不读写文件、不访问数据库、不打日志。
- 分层检查（S3-6c 起，**已纳入门禁**）：`npm run lint` 每次对 `server.ts` + `src/` 全图执行（`scripts/lib/layer-check.ts`，与导入环同口径计边，不受变更集限制，不提供行内忽略注释）。
  - 分层：`src/shared/**`=shared、`src/infra/**`=infra、`src/http/**`=http、`src/modules/**`=modules；组装根 `server.ts` 与 `src/entry/fastify-entry.ts` 不受限制（`COMPOSITION_ROOTS`）。`src/composition/**` 是私有装配层，只给 `src/composition/fastify-app.ts` 与入口。
  - 目录私有（3.0 收敛）：只保留“内部实现子目录 + 同域 shared-deps 桥接”的限制；域 `core/index.ts` 与 `service.ts`（3.0 起全部 `.ts`）是公开入口，不再限制。当前 `PRIVATE_DIRS`：`src/modules/tvbox/{config,normalize,merge}/**` 只给 `src/modules/tvbox/core/shared-deps.ts`；`src/modules/holidays/{parse,fetch,window}/**` 只给 `src/modules/holidays/core/shared-deps.ts`；`src/modules/legado/parse/**` 只给 `src/modules/legado/core/shared-deps.ts`；`src/modules/settings/update/**` 只给 `src/modules/settings/core/shared-deps.ts`；`src/modules/auth/core/**` 只给 `src/modules/auth/core/service.ts`（额外 importer `src/composition/b3a-services.ts`）；`src/composition/**` 只给 `src/composition/fastify-app.ts` 与入口。清单以 `scripts/lib/layer-check.ts` 为准；owner 必须是最终树中存在的文件，不得用通配或注释绕过，该类违规不能登记白名单。
  - 规则：shared 不得依赖 infra/modules/http；modules 不得依赖 http；infra 不得依赖 modules。infra 需要业务能力时由组合根注入（例：`src/infra/proxy-socket.ts` 通过参数接收请求处理函数；内嵌 Sub-Store 只由入口编排）。
  - 永久例外：无。旧 HTTP 响应 helper 例外随 `src/http/public-content.js` 删除（3.0 删除旧层）；modules→http 必须为 0，外部面写响应只允许通过 `config.external === true` 的 Fastify 路由与 `src/http/fastify/external-framework.ts`。
  - 白名单：存量违规按边登记在 `.quality/layer-allowlist.json`（`from`/`to`/`reason`/`task`），是临时债务（清单见 `docs/tech-debt.md`）：未登记的违规失败；条目对应的违规已消失（过期）失败，必须删除；与门禁 base 版本对比只减不增，base 无该文件时条目必须是 base 代码实测违规的子集。
- 禁止用注释绕过关键规则（S3-6c 起；2026-12-02 技术债修复批把扫描面扩到 `web/src/**` 并把 jsx-a11y 纳入保护）：`npm run lint` 对 `src/**` + `web/src/**` 全量扫描（`scripts/lib/disable-comments.ts`），覆盖 `.js/.mjs/.cjs/.ts/.tsx`，含未跟踪文件，不受变更集限制。受保护规则为 `no-console`、`max-statements-per-line` 与全部 `jsx-a11y/*`（ESLint 规则名大小写敏感）。`eslint-disable`/`eslint-disable-line`/`eslint-disable-next-line`（行注释或块注释）只要涉及受保护规则，或不带规则名（整体关闭），一律失败；解析与 ESLint 对齐——先按理由分隔符 `\s-{2,}\s`（至少两个短横、两侧空白）剥离理由，再按逗号拆规则、trim、剥成对引号后比较。例外仅 `jsx-a11y/no-autofocus`、`jsx-a11y/media-has-caption`、`jsx-a11y/no-noninteractive-tabindex` 的 `eslint-disable-next-line` 形式（行注释或 JSX 块注释）且理由非空；`eslint-disable-line`、整文件 `eslint-disable`、块式整体关闭、无理由/空理由、与其它 jsx-a11y 规则混写一律失败。块注释行内配置 `/* eslint <受保护规则>: … */`（含带引号/多规则/数组值）一律失败；`eslint-enable` 不是 disable。其他规则带规则名的 disable（如 `no-control-regex`、`react-hooks/exhaustive-deps`）与非保护规则的行内配置不受影响。分层检查本身没有可关闭的注释。
- 跨模块调用只能通过对方 `service` 的公开函数；不得直接读对方表。
- 一个模块的 `repository` 只能被本模块 `service` 调用。

### 2.3 文件归属

- 新增能力先决定属于哪个模块；没有归属说明模块边界没想清楚。
- 跨模块复用的工具进 `shared/`；只有一个模块用的工具留在模块内，不提前抽象。
- 一次性迁移/修复脚本放 `scripts/`，必须支持 `--dry-run`，默认不写数据。

---

## 3. 命名

| 对象 | 规则 | 示例 |
|---|---|---|
| 文件 | kebab-case | `ai-gateway.ts`、`status-page.ts` |
| 目录 | kebab-case | `ai-gateway/`、`book-source/` |
| 函数/变量 | camelCase | `normalizeResourceInput` |
| 常量 | UPPER_SNAKE_CASE | `MAX_ASR_BODY_BYTES` |
| 类/错误 | PascalCase | `HttpError`、`AiUpstreamError` |
| 布尔值 | `is/has/can/should` 前缀 | `isEnabled`、`hasKey` |
| 异步函数 | 动词开头，不强制 `Async` 后缀 | `fetchUpstream` |
| 路由处理 | `handle<Domain><Action>` | `handleCreateMcpServer` |
| 事件处理 | `on<Event>` / `handle<Event>` | `onSaveClick` |
| 数据库列 | snake_case | `created_at` |
| JSON/API 字段 | camelCase | `publicPath` |

- 禁止拼音缩写、无意义缩写（`tmp`、`data2`、`obj`、`res2`）。
- 禁止 `utils.ts` 这种无边界文件名；按能力命名。
- 变量名不要带类型前缀（`strName`、`arrItems`）。

---

## 4. 格式

以 Prettier 为唯一事实来源：

```json
{
  "singleQuote": true,
  "semi": true,
  "trailingComma": "all",
  "printWidth": 100,
  "tabWidth": 2,
  "useTabs": false,
  "arrowParens": "always",
  "endOfLine": "lf"
}
```

- **不要**手工对齐、手工折行与格式化工具对抗。
- 存量文件先不整体格式化；只格式化本次改动的文件，避免巨型 diff。
- 长字符串、模板 HTML、正则不受 `printWidth` 约束，允许超长，但必须可读。
- 每个文件末尾保留一个换行；不保留行尾空格。
- 注释写“为什么”，不写“是什么”；复杂分支、反直觉处理、外部协议坑必须写。
- 禁止注释掉的死代码；需要保留的历史放 git。

---

## 5. 文件与函数规模

| 指标 | 新代码 | 存量 |
|---|---|---|
| 后端单文件行数 | ≤ 400，硬上限 600 | > 1000 行不得继续增长（例外见下方豁免登记） |
| 前端页面组件 | ≤ 400 | 新增文件严判 |
| 前端通用组件 | ≤ 300 | 新增文件严判 |
| 前端单文件（含 hooks/lib） | ≤ 400 | 同上 |
| CSS/样式单文件 | ≤ 800 | 同上 |
| 单函数行数 | ≤ 60 | 修改超过 50 行时先拆分；存量超长函数不得变长（例外见下方豁免登记） |
| 单 render 函数 | ≤ 60（与单函数统一取严） | 超过先拆 section |
| 函数参数 | ≤ 4；更多用 options 对象 | 同上 |
| 嵌套层级 | ≤ 3（`if/for/try` 合计） | 不再新增第 4 层 |
| 圈复杂度 | ≤ 15 | 超标函数加注释并登记拆分任务 |
| 测试文件（`test/**/*.js`、`test/**/*.mjs`、`e2e/**/*.ts`、`web/src/**/*.{test,spec}.{ts,tsx}`、`web/src/test/**`） | 不设行数上限；单函数仍按 ≤ 60（render 同） | 同左 |

规则：

- 不得为满足规模门禁而压行或牺牲可读性（一行多条语句、把多行对象/调用挤成一行、删必要注释等）；`src/**` 由 eslint `max-statements-per-line: 1` 强制。确需增长时在 `.quality/size-exempt.json` 登记豁免，由拆分任务（S4）消化，拆分后删除条目：
  - 文件级：>1000 行存量文件增长，登记 `maxLines`（精确到改后实际行数）、`baseLines`、`task`、`reason`；只放宽文件行数，不豁免函数规模。
  - 函数级：存量超长函数（base 已超 60 行）因还原压行/格式化变长，在该文件条目下登记 `functions: { "<函数名>#<同名序号>": { maxLines, baseLines, reason } }`，`maxLines` 精确到实际行数；只放宽这一个函数的行数上限，同文件其他函数、新增函数、新增文件照常严判。
  - 两种豁免都只登记本任务触及的存量文件/函数，新增文件登记无效；新条目不得使用 `skip`。
  - 只减不增（S3-6c 起，`check:size` 与门禁 base 版本的 `.quality/size-exempt.json` 对比，文件级与函数级都适用）：已有条目的 `maxLines` 只能减少或删除条目；新增条目或放大 `maxLines` 必须同时满足 `task` 精确等于**当前任务短码**（区分大小写，不认完整流水线 id）且 `maxLines` 等于实际行数（文件按 `countLines`，函数按实际函数行数；函数条目可写自己的 `task`，否则取文件条目的 `task`）。当前任务短码来源顺序：环境变量 `SIZE_EXEMPT_TASK`（非空即用）→ 内部流水线当前任务指针（不随公开仓库发布）指向任务的 `state.json`（`status` 为 `active`）`title` 首个空格前片段；都没有时任何新增/放大一律失败。`skip: true` 整文件豁免同样适用：新增 skip 条目或把已有条目改为 skip 都算新增/放大，`task` 必须等于当前任务短码（skip 无行数可比，只校验 `task`）；删除 skip 或去掉 skip 标记允许。拿不到 base（非 git 仓库、`GATE_BASE_REF` 无效、base 读取失败）时失败关闭（exit 2）。
- 测试文件规模与 `check:size` 一致：test 类不设文件行数上限，只检查函数行数（≤60，render 同）；`test/**/*.js` 与 `test/**/*.mjs`（fixtures/helpers）同归 test 类，不再按 backend 类（400/600 行）计。`test/` 目录不设行数上限是 2026-12-02 技术债修复批的明确授权，残余门禁风险登记在 `docs/tech-debt.md` §2。
- 超过 800 行的文件必须在 `docs/tech-debt.md` 或任务产物登记；拆分前不得新增独立功能。
- 一个函数只做一件事；“校验 + 转换 + 写库 + 发通知”必须拆成四步。
- 路由 handler 目标 ≤ 30 行：解析参数 → 调 service → 返回响应。
- 超长 HTML 模板必须拆成 `render<Section>()` 子函数或独立组件文件。
- 早返回优先，避免 `if` 金字塔。

```js
// 好：Fastify 路由只做编排（schema 已校验 body）
async function handleCreateResource(request, reply) {
  const result = await resourceService.create(request.body, {
    actor: request.session?.username,
  });
  return reply.code(201).send({ data: result });
}
```

---

## 6. 错误处理

- HTTP 业务错误统一抛 `HttpError(status, message, extra)`；禁止抛字符串/普通对象。
- 未知异常由 Fastify 统一错误出口捕获：`internalErrorSink` 只记 `name/code/requestId`（不记 stack/URL/query/token），对外只返回 `internal_error` 通用消息。
- 禁止空 `catch`；确实要忽略时必须写原因。
- 禁止 `catch (err) { return null; }` 静默吞错；要么抛出，要么返回带 `error` 的结果。
- 异步调用必须 `await` 或显式 `.catch()`；禁止“发出去就不管”的 Promise。
- 错误信息面向用户时不含堆栈、SQL、文件路径、上游响应原文、密钥片段。
- 外部服务错误必须保留可诊断信息（状态码、上游 request id），但经过脱敏后写日志。
- 事务内失败必须回滚；多写操作必须使用事务。

---

## 7. HTTP API

- 管理 API 唯一前缀 `/api/v1`；旧 `/api` 与 4.0 的 `/deck/api/v1` 管理路径均 404（4.1 起 `/deck` 前缀整体移除）。公开文件路径与 API 路径不得互相遮蔽。
- 路由在 `surface` 插件内注册，注册函数位于 `src/http/fastify/routes/**`，契约与 OpenAPI schema 在 `src/http/fastify/contracts/**`；新增路由必须同时登记契约（method/path/operationId/schema）并通过 `npm run contract:check`。
- `contracts/index.ts` 的 `API_ROUTES`/`API_SCHEMAS` 是 `/api/v1` 契约单一事实来源；运行期路由 schema 必须引用 registry，不得在路由文件内联同义定义。全局 `coerceTypes:false` 下，资源路径参数使用 `contracts/runtime-params.ts` 的共享字符串 pattern（语义等价 OpenAPI `integer ≥1`：规范十进制正整数、1–12 位、无前导零）；hosts/monitors 的 metrics 保留「未知 id 先 404、存在 id + 非法 query 才 422」的校验顺序（路由 `preValidation` 提前查实体），由 `test/fastify-contract-drift.test.ts` 与 B4 路由测试锁定。
- 路径参数用 Fastify schema `params`；禁止在 handler 里手工 `split('/')` 解析路径。
- 响应格式（冻结）：
  - 成功：`200/201` + `{ data }`（列表加 `pagination { page, pageSize, total, totalPages }`）；AI chat 等既有协议端点保持顶层形状。
  - 失败：`{ error: { code, message, fieldErrors: [{ path, message }], requestId, details? } }`；`fieldErrors` 恒为数组，`path` 用 `body.x`/`query.x`/`params.x`，`details` 只放结构化非敏感字段；错误响应 `no-store`，成功响应不含 `error`。
  - 外部冻结面（`/ai`、`/mcp`、公开订阅、`/install`、`/status`、`/api/v1/host/report`、agent）按各自协议原生错误体，由 `config.external === true` 路由与 `external-framework.ts` 输出，禁止套用 3.0 JSON 错误体。4.1 起旧 `/cc`、`/i`、`/status-page`、`/api/host/*` 不再属于外部面。
- 3.0 路由 config 冻结键：`auth`/`csrf`（严格布尔 `false` 才公开/豁免）、`accessLog`（严格布尔 `true` 才记录）、`rateLimit`（`{max,windowMs,key}` 或 `false`）、`allowUnknownQuery`（严格布尔 `true` 才放行未知 query）；禁止前缀/正则白名单。
- 状态码：`400` 参数、`401` 未登录、`403` 无权限、`404` 不存在、`409` 冲突、`413` 过大、`429` 限流、`5xx` 服务端。
- 所有写接口必须鉴权；公开读取端点必须显式标注并做访问控制。
- 新增/修改接口必须同步更新前端 `web/src/lib/api.ts`、Zod schema 与测试。
- 不做旧版兼容；破坏性变更在产物中列「旧 → 新」。

---

## 8. 数据库

- 使用 `node:sqlite`，所有 SQL 放在模块 `repository`；`server.ts` 与前端不得出现 SQL。
- 禁止字符串拼接 SQL；一律参数绑定。
- 多表写入、slug 变更、批量迁移必须包在事务中，并提供回滚路径。
- 迁移必须幂等：重复执行结果一致。
- 破坏性数据操作（删除、全量重写、slug 重生成）必须：
  1. 先备份数据库（含 `-wal`/`-shm` 或 `VACUUM INTO`）；
  2. 提供 `--dry-run`，输出变更摘要；
  3. 生产执行前获得用户确认；
  4. 生成旧值 → 新值映射报告，便于人工改外部链接。
- 时间统一存 ISO 8601 UTC 字符串；展示层再转本地时区。
- 布尔值存 `0/1`，在 repository 边界转换为 `boolean`。
- 不新增无索引的高频查询条件；新表必须说明主键、唯一约束与索引。
- 3.0 数据入口：只经 `src/platform/db.ts` 的显式 `initDb()`/CLI 建库与迁移，import 不得建库/迁移/写文件；baseline 与表/列契约以 `docs/schema-3.0.md` 为准，`schema_migrations` 记录 version/name/checksum/applied_at，checksum 为迁移文件原始字节 SHA-256。
- 迁移每步 `BEGIN IMMEDIATE` + `busy_timeout`，失败整体回滚；迁移 SQL 禁止事务控制/ATTACH/PRAGMA 等语句；未知源表/源列必须失败，不得静默丢弃。
- `secret.key` 与数据库必须成对备份；有密文时缺 key/长度异常/样例解密失败必须 fail-fast，禁止在导入既有密文时静默生成新 key。备份用 `VACUUM INTO` + `integrity_check` + SHA-256 + manifest（不写绝对生产路径），恢复前自动留 pre-restore 备份并清理陈旧 `-wal`/`-shm`；升级/回滚步骤见 `docs/migrations/3.0-upgrade.md`。

---

## 9. 密钥与访问控制（硬规则）

### 9.1 密钥即启用

- 后端**不得为密钥字段保存独立的启用标记**；有密钥 = 生效；轮换 = 换新；删除对象 = 失效。
- 前端可以保留「启用访问密钥」开关（D-1），但它只是密钥生命周期操作：关闭 = 保存时清除密钥（资源/聚合提交 `accessToken: ''`，订阅提交 `clearAccessToken: true`），开启 = 生成或输入新密钥；不存在“关闭鉴权但继续公开”。
- 已保存的密钥值**永不回显**：只显示已设置/未设置与掩码；替换、轮换、清除走 `SecretField`，不得写回 DOM 的 `value`、URL、存储或日志。
- 家庭状态页例外：它有独立 `enabled` 字段，关闭只停用公开访问并保留 token。
- **聚合多密钥例外（4.6.0，经 `06-decision-01` 与 01 书面登记）**：聚合访问密钥是独立资源，允许每枚密钥保存 `enabled` 标记与启停；`aggregates.access_keys_migrated` 只表示旧单密钥已回填，不承担鉴权；密钥表为空且标记为 1 时普通聚合按产品匿名、AI/整包 404；全部停用不等于匿名。聚合编辑保存不再提交 `accessToken`。
- 已启用访问密钥的对象，公开访问必须携带密钥，不允许匿名绕过；强制类型（AI 网关 / 整包 profile / MCP / 启用中的家庭状态页）始终如此。
- 只有“停用整个对象”能让公开链接 404。

### 9.2 强制范围

| 对象 | 要求 |
|---|---|
| 资源（规则 / TVBox / 书源 / OPML / raw / profile） | 可选启用；启用后公开访问必须携带 token，未启用则公开 |
| 聚合（rules / tvbox / book_source 等普通类型） | 可选启用；启用后公开访问必须携带 token，未启用则公开 |
| 聚合（AI 网关 / 整包 profile） | 强制访问密钥；创建/发布时自动生成，不可关闭 |
| 订阅 | 可选启用；启用后公开订阅链接必须携带 token，关闭时保存会清除密钥 |
| 家庭状态页 | 启用即生成 token；停用=404；无“关闭鉴权” |
| MCP 服务 | 启用前必须有 Token；无 Token 自动生成 |
| MCP 聚合 | 同上；允许撤销最后一个 Token，但必须强确认并勾选「我了解端点将无可用 Token」（D-2）；撤销立即 401，记录保留 |
| AI 上游 | 公网地址强制密钥；仅本机/私网地址允许 `auth: none` |
| AI 上游密钥池 | 无“启用该密钥”开关；有密钥即参与，删除即移除 |
| 通知渠道 | 密钥字段无独立开关；渠道启用时密钥必填；保留渠道暂停 |

### 9.3 实现要求

- Token 使用 `crypto.randomBytes` 生成，长度 ≥24 字节。书面例外：聚合访问密钥沿用统一 `generateAccessToken()`（`sk-` + 48 位 base62），但允许管理员自定义 16–128 个可打印 ASCII 字符（`06-decision-01` 裁决，与 4.5.0 既有自定义行为一致）；自定义值必须无空白/控制字符，且同聚合唯一。
- 比较使用 `safeEqual`，禁止普通字符串比较。
- 公开端点由 Fastify 公开面逐路由校验访问令牌：公开订阅走 `src/modules/b6a/public/**`（`access.ts` 的 `safeEqual` 判定），外部冻结面的框架级错误出口在 `src/http/fastify/external-framework.ts`；3.0 不再有统一 `requireAccessToken` 中间件。
- `?token=` 继续保留给订阅客户端；访问日志必须脱敏，禁止记录完整 URL。
- 列表、日志、审计、接口响应只返回掩码，不返回明文。聚合访问密钥的书面例外：创建/轮换成功响应可返回一次完整密钥与受保护链接，管理员显式 `POST /api/v1/aggregates/:id/keys/:keyId/link` 可返回完整受保护链接；两者必须 `Cache-Control: no-store`，完整链接只进剪贴板、不常驻页面/DOM，审计只记密钥 id/名称，不记值、掩码、密文或完整链接。密钥掩码最多暴露末 4 位。
- 迁移补齐的 Token 明文只写入 `data/secrets/access-tokens-<timestamp>.json`（0600），不进入普通报告/日志。

---

## 10. 日志、审计与敏感信息

- 运行期（请求处理、后台任务、模块逻辑）日志统一使用 `logger`（`src/infra/logger.ts`），禁止散落 `console.log`。
- 门禁（S3-6b 起；2026-12-02 技术债修复批收窄）：`eslint.config.js` 对 `src/**/*.js` 开 `no-console: error`，新增 `console` 会被 `npm run lint`/`gate:dev` 拦下。允许清单只有一类：整文件关闭 `src/infra/banners.ts`（启动/退出横幅与固定终端提示的唯一落点；运行期错误一律走注入式 `logger`，不得通配扩大到 `src/infra/**`，不得把运行期错误放回横幅模块）。S3-6c 起不再允许用任何 `eslint-disable` 注释关闭 `no-console`（见第 2.2 节），确需例外只能经评审改 `eslint.config.js` 允许清单。`scripts/`、`tools/`、`test/`、`server.ts` 不受此规则约束。
- 写法（S3-6b2 起）：模块常量 `const LOG_MODULE = '<名>'`，默认实例 `moduleLogger(LOG_MODULE)`；对外函数可选注入 `logger` 并在使用处 `moduleLogger(LOG_MODULE, logger)`，保证注入的 logger 也带源码默认 module（已带其他 module 时以源码为准）。测试只注入 `createLogger({ sink })`（不设 module），断言源码默认值。错误摘要用 `errText(err, { max = 200, stripControl = false })`（取 message → URL 换 `[url]` → 截断；`stripControl` 额外把 C0/DEL 换空格并 trim），纯文本用 `redactUrls(text, max = 200)`；三者均由 `src/infra/logger.ts` 导出，模块内不得再复制去 URL 正则或 `scoped`/`errText` 副本。只记截断后的 message/name，不传整个 `err`。
- 日志字段：`level`、`time`、`requestId`、`module`、`message`、`context`。
- 禁止记录：API Key、token、Cookie、密码、私钥、完整上游请求头/响应体、用户隐私内容。
- 敏感字段统一脱敏：`api_key`、`authorization`、`token`、`secret`、`password`、`cookie`。
- 审计日志与运行日志分离；审计只记录“谁在何时对什么做了什么”，不记录密钥明文。
- 错误上报前再次脱敏；不要把 `err.config.headers` 原样打印。
- 用户可见错误与内部日志分离：用户看到可操作提示，日志保留诊断信息。

---

## 11. 后端测试

- 使用 `node:test` + `node:assert/strict`；测试文件 `test/<module>.test.ts`（批次 8i 起 `test/**` 全部 `.ts`：323 个用例 + 43 个 helpers + 4 个 fixtures，`test/**` 的 `.js`/`.mjs` 为 0；`.json`/`.sql` 夹具不迁）。
- 每个新模块至少覆盖：正常路径、边界值、错误路径、权限/鉴权。
- Bug 修复必须先补回归用例，再改代码。
- 数据库测试使用临时目录/临时库；**禁止连接生产数据**。
- 测试创建的临时目录必须在系统临时目录下使用唯一前缀，并在成功、失败、setup 异常与信号退出时清理；只处理自身前缀/归属、不跟随符号链接，不得删除外部传入 `DATA_DIR` 或仓库 `data/`。
- 网络测试使用本地 mock server 或注入 fetch；不得依赖真实外网。
- 测试必须可重复、可并行（默认 `--test-concurrency=4`；2 核 CI runner 可用 `SUB_DECK_TEST_CONCURRENCY=2` 显式降并发）；不得依赖执行顺序。
- 并行子代理测试时共用父角色启动的**一个**服务实例（固定端口、临时 `DATA_DIR`），用唯一前缀隔离测试数据；worker 不得各自 `spawn dist/server.js`。
- 关键纯函数（slug、计费表达式、协议转换）必须有表驱动测试。
- 测试断言行为，不断言实现细节；避免过度 mock。
- **结构基线（单一事实来源）**：迁移版本/文件清单、全链表数与列数、路由/OpenAPI 操作与路径数、模块路由子集、目录 `.ts` 计数、测试文件分组计数统一来自 `.quality/structure-baseline.json`（由 `scripts/lib/structure-baseline.ts` 扫描生成，测试经 `test/helpers/structure-baseline.ts` 读取）。禁止在测试中硬编码上述结构数字/清单；新增/删除迁移、表、路由或源文件后运行 `npm run baseline:sync` 并随改动提交基线。`npm run baseline:check` 已纳入 `gate:dev`（秒级只读），结构与基线不一致直接阻断并提示 sync；`baseline:sync` 不自动进 gate；`check:skip-baseline`、`open-source-manifest`、公开树/快照等安全与公开相关人工清单不在自动同步范围，仍需人工确认。受检文件清单（如 `backend-typecheck-pilot` 的 `CONTRACTS_FILES`/`ROUTES_FILES`/各模块 `*_FILES`）同样由目录扫描动态生成，不再手工维护；历史旧 `.js` 迁移清单/安全白名单仍为固定登记。

---

## 12. 设计模式与扩展点

只在以下场景使用，且必须能在代码里指出“变化被隔离在哪里”。

| 场景 | 模式 | 落点 |
|---|---|---|
| 多种上游协议（OpenAI/Anthropic/Responses/Gemini） | Strategy + Adapter | `modules/ai-gateway/protocol/` |
| 多供应商 TTS/ASR/图片/视频 | Strategy + Registry | `modules/ai-gateway/providers/` |
| 资源类型渲染/校验/公开路径 | Factory + Registry | `src/modules/b3b/resources/`（`kind-info.ts`/`content.ts`） |
| 聚合输出格式（mihomo/sing-box/JSON...） | Strategy | `src/modules/b3b/aggregates/`（`links.ts`/`config-build/`） |
| 数据库访问 | Repository | `modules/*/repository.ts` |
| 请求鉴权/限流/日志 | Plugin hooks | `src/http/fastify/`（`auth.ts`/`csrf.ts`/`request-guards.ts`/`access-log.ts`） |
| 路由注册 | Registry | `src/http/fastify/surface.ts` + `routes/` |
| MCP 工具定义 | Registry | `modules/mcp/tools/` |
| AI 工具定义 | Registry | `modules/ai-tools/registry.ts` |

禁止：

- 为了“以后可能扩展”提前抽象；至少有两个真实实现再抽。
- 全局事件总线、隐式依赖注入容器、万能 `BaseService`。
- 深层继承；优先组合。
- 在 `shared/` 放业务规则。

扩展点要求：

- 新增一个资源类型 = 新增一个 kind 模块 + 注册，不改核心 switch。
- 新增一个上游协议 = 新增一个 adapter + 注册，不改路由与计费核心。
- 新增一个设置分区 = 新增一个 section 模块 + Tab 注册，不改设置页主模板。
- 新增一个内置 MCP 工具 = 新增 tool 定义 + 注册到 `AI_TOOL_REGISTRY`（见第 26 节），不改网关主流程；是否同时暴露给 AI 工作台按 §26.2 单独评估。

---

## 13. 重构规则

- **行为保持优先**：先补特征测试（characterization test），再动结构。
- **小步提交**：一次只做一类变化；功能变更与结构重构不混在一个提交。
- **不做长期 Strangler**：本项目明确不做旧版兼容；每域新实现验证通过后即删除旧代码。
- **先抽接口，再搬实现**：确定输入/输出/错误契约后再移动文件。
- **每次搬迁必须可回滚**：删除旧入口/旧门面后以 git 历史恢复；不得保留过渡门面或双写分支。
- **不顺手改业务逻辑**：发现 bug 单独记录、单独修复。
- **文件拆分顺序**：纯函数 → 数据访问 → 业务服务 → 路由 handler → 启动装配。
- **删除优于保留**：旧分支、旧参数、旧字段、旧代码直接删。

---

## 14. 前端架构（React）

### 14.1 目标结构

```text
web/
  index.html
  vite.config.ts
  src/
    main.tsx
    app/
      App.tsx            # 壳、Provider、全局错误边界
      router.tsx         # 路由表（集中注册）
      providers.tsx      # QueryClient、主题等
    pages/
      settings/
      ai-editor/
      resources/
      aggregates/
      mcp/
      logs/
      services/
      ai-workbench/
      login/
      stats/
    components/
      ui/                # shadcn/ui 生成组件
      ...                # 业务组件（SecretField、DataTable 等）
    lib/
      api.ts             # 唯一 fetch 出口
      query-client.ts
      schemas/           # Zod schema 与推导类型
      format.ts
    hooks/
    styles/
      tokens.css         # P7 设计 tokens
      globals.css
public/                  # Vite 构建产物（index.html、assets/）
```

### 14.2 页面与路由约定

- 页面用**函数组件**，具名导出；路由表集中在 `app/router.tsx`，页面懒加载（`React.lazy` / route lazy）。
- 页面之间不得互相 import；共享逻辑进 `components/`、`lib/`、`hooks/`。
- URL 是筛选、分页、Tab 的事实来源：用 `useSearchParams` 读写，刷新后可恢复。
- 页面负责组合 section；单页 ≤400 行，超出拆 section 组件。
- 每个页面必须有 loading / empty / error / disabled 四态；错误态提供重试。
- 不在组件树里保存可从 URL/Query 推导的状态；禁止散落 `window.*` 全局变量。

---

## 15. 前端状态与 API

- **服务端状态**统一用 TanStack Query：query key 集中定义，mutation 成功后精确 invalidate；不用 Zustand 复制服务端数据。
- **跨页客户端状态**（主题、侧栏、未保存草稿等）才用 Zustand；页面私有状态用 `useState`/`useReducer`。
- 所有请求走 `web/src/lib/api.ts`；组件不得裸 `fetch`，不得重复实现请求封装。
- `api.ts` 统一处理 401、超时、错误消息与类型化响应；错误信息给用户可操作提示，禁止静默失败。
- 并发请求用 query key + AbortSignal 防竞态；后发请求覆盖先发请求必须有取消或序号保护。
- 敏感响应（密钥、Token）只在内存中使用，禁止写入持久化缓存、localStorage 或 URL。

---

## 16. 组件与 JSX

- 只用函数组件 + hooks；禁止 class 组件、`eval`、`new Function`、动态脚本注入。
- TypeScript `strict`；props 显式类型，禁止 `any`（确需逃生用 `unknown` + 收窄）。
- 用户数据默认按文本渲染（React 自动转义）；全仓禁止 `dangerouslySetInnerHTML` 等原生 HTML 注入用法（2026-12-25 起 `web/src` 由静态断言锁定 0 命中），无白名单清洗例外。
- 列表使用稳定 key；可重排列表禁止用数组下标作 key。
- 交互优先使用原生控件或 Radix/shadcn 组件，禁止用 `div` 模拟按钮。
- 事件处理函数具名；`useEffect` 必须返回清理函数；不在 render 中发请求或写状态。
- 派生状态优先直接计算；`useMemo`/`useCallback` 只在测量到性能问题或引用稳定性必要时使用。
- 弹窗、抽屉、Tab 切换不得销毁表单状态；用受控 open/隐藏或保留挂载。

---

## 17. 前端表单

- 统一 React Hook Form + Zod：schema 放 `lib/schemas/`，类型用 `z.infer` 推导，不手写重复类型。
- 单一提交入口；提交中禁用按钮并显示 loading，防重复提交。
- 字段级错误就近显示；表单级错误摘要；隐藏分区出错时自动切 Tab 并聚焦第一个错误字段。
- 有未保存修改时离开页面必须确认（router blocker + beforeunload）。
- 密钥字段永不回显明文；统一 `SecretField`（掩码、轮换、复制），已存值不提供“查看明文”。
- 复制含密钥的链接时必须明确提示“链接包含访问密钥”。
- slug 自动填充/校验必须与后端 `src/shared/slug.ts` 完全一致（字符集、长度、保留字、冲突后缀），不得有第二套规则；409 时给确定性建议，不随机重试。

---

## 18. 组件与状态

组件必须覆盖四态：

- **loading**：Skeleton 或占位，不用空白。
- **empty**：说明为什么空、下一步做什么。
- **error**：错误原因 + 重试入口。
- **disabled**：说明为什么不可用。

其他要求：

- 按钮、输入、开关、下拉、表格、弹窗、Toast、Tab 统一使用 shadcn/ui + 项目封装，不逐页重写。
- Toast 只做结果通知，不代替字段错误。
- 破坏性操作必须二次确认（Dialog），说明影响范围；确认按钮用危险色。
- 组件必须有明确 props、事件、可访问名称；禁止隐式全局依赖。

---

## 19. 前端可访问性

- 交互元素必须是 `button` / `a` / 原生表单控件或 Radix 原语，禁止用 `div` 模拟。
- 所有图标按钮必须有 `aria-label`；表单控件必须有 label。
- 键盘可完成主要操作：Tab、Enter、Space、Esc、方向键。
- Tab 使用 Radix Tabs 或等价的 `role="tablist"/"tab"/"tabpanel"`；支持左右方向键、Home/End。
- Dialog/Sheet 打开时焦点进入，Esc 关闭，关闭后焦点回到触发元素；焦点陷阱由 Radix 提供。
- 使用 `focus-visible` 样式，不删除焦点轮廓。
- Toast / 异步结果使用 `aria-live`。
- 颜色对比度满足 WCAG AA；不能只用颜色表达状态。

---

## 20. 前端样式与设计令牌

- 视觉语言可大胆重做（用户 2026-11-10 授权），不要求沿用 P7 tokens；R1 UI 阶段定义一组项目设计 tokens（颜色、间距、圆角、阴影、字号、断点），用 Tailwind CSS v4 `@theme` 映射为全仓唯一来源。
- 颜色、间距、圆角、阴影只用 token / Tailwind 主题变量；禁止硬编码 hex、魔法值。
- 深/浅色都必须用同一组 token 验证；新增 token 同时提供深色/浅色值。
- 断点统一：390 / 720 / 900 / 1200；禁止随意新增断点。
- 页面样式限定在页面根节点/组件作用域，禁止全局泄漏；条件类名用 `cn()`。
- 禁止 `!important`（工具类例外）；禁止无语义类名。
- 单文件 ≤800 行；超过即拆分。
- 移动端表格转卡片或横向滚动；页面不得横向溢出；长设置页顶部 Tab 横向滚动不换行。
- CodeMirror/图表主题必须从 tokens 取值，不写死颜色。

### 20.1 文案与「去 AI 味」（2026-11-26 用户要求）

AI 生成的界面显得假，根源是"求全、求平均"：满屏解释性文字、每块视觉重量相同、口号式措辞。以下规则强制执行（评审与 UI 阶段逐条检查）：

- **文案三级制**：主文案（标题/名称）/ 说明（字段 hint）/ 弱提示（空态、错误）。字号与颜色同时递减（说明 ≤12px、`--color-dim`），不靠字重区分层级；同一卡片最多两级。
- **说明文字做减法**：
  - 字段 hint 只写"格式/约束"（如"留空=同名"），一句话 ≤20 字；解释显而易见行为的（如"点击保存即可保存"）一律删除。
  - 超过 20 字的解释改放 placeholder、tooltip 或文档，不上页面。
  - 页面默认态禁止整段说明块、口号式徽章（"AI 驱动""智能赋能""一键高效"）。
  - 禁止营销形容词；用具体数字替代（"极速"→"50ms"，"流畅动画"→"250ms 打开"）。
- **说人话**：用具体动宾短语与真实组件名/行为（modal、popover、toast），禁止"赋能/一站式/全新体验"类空词。
- **换名测试**：把产品名替换成别家，若文案仍成立即为模板味——重写。
- **真实内容优先**：列表/卡片/日志用真实数据字段，禁止 lorem/占位标签残留。
- **装饰克制**：禁 Emoji 图标（业务语义除外）、禁紫粉渐变与玻璃拟态、禁卡片套卡片（嵌套 ≤2 层）、禁胶囊标签堆（单行 ≤3 个）。
- **空态一句话 + 一个动作**；错误提示 = 原因 + 下一步，不长于两行。
- **渐进披露**：高级/低频配置默认折叠，不默认全展开。

---

## 21. 前端安全

- 禁止把密钥、Token 写入 `localStorage` / `sessionStorage` / IndexedDB / URL 历史。
- 禁止把密钥拼进页面 URL；复制链接时单独提示。
- React 默认转义；富文本经安全渲染器输出元素树（不产 HTML 字符串）；全仓禁止原生 HTML 注入用法（静态断言锁定）。
- 不使用 `eval`、`new Function`、动态 `script` 注入。
- 第三方资源必须固定版本并随构建打包；不引入来源不明的 CDN。
- 错误信息不展示堆栈、接口地址、内部路径；生产构建关闭 debug 信息。
- 认证依赖 httpOnly Cookie；前端不保存会话 Token。

---

## 22. 前端性能

- 路由级懒加载；CodeMirror、Recharts 等重组件动态 `import()`。
- TanStack Query 设置合理 `staleTime`/缓存，避免重复请求和 refetch 循环。
- 列表搜索/筛选防抖；长列表分页或虚拟滚动，禁止一次渲染上千节点。
- 避免布局抖动：图表/图片固定尺寸，先占位后填充。
- `useMemo`/`useCallback` 只在必要时使用，禁止无测量优化。
- 页面切换/组件卸载必须清理定时器、轮询、WebSocket、事件监听与 AbortController。

---

## 23. 前端测试

- 组件/页面/表单/状态用 Vitest + React Testing Library；mock 请求用 fetch stub 或本地测试服务。
- 每个页面至少一个 Playwright 真实 Chromium 冒烟：渲染、主操作、390px、深浅色。
- Playwright 覆盖全部路由、登录、资源/聚合/MCP/日志/服务/AI 编辑器/AI 工作台/统计主路径与键盘操作。
- 组件测试覆盖：默认态、loading、empty、error、disabled、键盘操作。
- 表单测试覆盖：校验失败、错误定位、保存成功、dirty guard；密钥测试覆盖不回显、轮换后旧 token 失效、复制链接提示。
- `tsc --noEmit` 与 `vite build` 必须通过；构建产物不得包含旧 `public/js`/`public/css`。
- 关键页面保留证据截图（390/900/1440，深/浅色；写入 gitignored 的内部证据目录，只作证据、不做断言、不入库）；入库断言型像素锚点见 §24.3；无 Chromium 时明确 skip 或失败，不静默通过。

### 23.1 e2e 目录结构与命名

`e2e/` 按功能域分目录，文件名描述被测主题：

```text
e2e/
  a11y/            键盘、焦点、可达性、axe 冒烟
  aggregates/      聚合标准卡网格与聚合 AC 复核
  flows/           跨域主流程与前端冒烟
  layout/          响应式、页面壳/页脚、卡片网格、UI 打磨
  mcp/             MCP 治理
  navigation/      路由矩阵/回落/canonical
  resources/       资源公开链接
  security/        密钥/token/访问密钥
  states/          空/错/草稿/冲突态
  visual/          截图基线、动效、场景头
  helpers/         共享夹具与 UI 工具（e2e-helpers.ts）
  path-safety.ts   临时 DATA_DIR 安全校验（留根）
  global-setup.ts / global-teardown.ts / playwright.config.ts / ui-check.config.ts
  ui-check/        布局自检（*.uicheck.ts，不被主配置收集）
```

规则：

1. 目录名 = 功能域，单数、小写；新 spec 必须放入对应域目录，不在 `e2e/` 根新增 `*.spec.ts`。
2. 文件名 = `<主题>.spec.ts`，kebab-case，描述被测对象/行为；禁止 rN/轮次/日期/工单号前缀。
3. 跨域关键流程放 `flows/`；纯几何/响应式放 `layout/`；截图/动效等视觉表现放 `visual/`；空/错/冲突态放 `states/`。
4. 共享工具只放 `helpers/`；配置与生命周期文件留在 `e2e/` 根；`ui-check/**` 与 `*.uicheck.ts` 命名不变（避免被主配置 `testMatch` 收集）。
5. `e2e/path-safety.ts` 留根：被 `playwright.config.ts`、`ui-check.config.ts`、`global-setup.ts` 与后端单测 `test/e2e-path-safety.test.ts` 直接 import，移入 `helpers/` 会跨出 e2e 边界。

### 23.2 e2e 清单基线与并发判定

- 用例零丢失校验：移动/改名前后各执行一次 `npx playwright test --config e2e/playwright.config.ts --list`，按「describe 链 + 用例标题」截取用例全名（忽略文件路径与行号），排序（保留重复）后比较 sha256；同时逐文件比对用例数。两者一致才算零丢失；用例总数以每次实测为准，不写死。
- 并发与重试以 `e2e/playwright.config.ts` 的现行值为准（当前口径见 §24.1）。调高 `workers` 前，须在同一工作区连续 3 次全量 `npm run e2e` 全绿（failed/flaky 0、skipped 不高于基线、用例总数与基线一致）。
- 并行失败只允许夹具数据唯一性前缀修正（最多 2 轮，每轮后重新计 3 连跑）；禁止删用例、加 skip/fixme、加 retries、放宽断言、改超时或改共享初始化语义。全局态冲突（访问密钥、状态页 token、全局设置、页面级精确计数）直接回退 `workers: 1`。
- 失败产物：`test-results/` 只保留最近 N 份自有运行目录（默认 5、`E2E_KEEP_RUNS` 可配 1–50），按运行标识/时间确定性清理最旧；不删除当前运行目录、无关文件或符号链接，删除失败仅告警；CI 失败上传仍包含当前失败运行产物。

---

## 24. 质量门禁

提交/合并前必须全部通过：

```bash
npm run lint          # ESLint（后端 + 前端）
npm run format:check  # Prettier check（变更集）
npm run format:check:all # Prettier check（全仓，违规阻断）
npm run typecheck     # tsc --noEmit（web/）
npm run typecheck:backend # tsc --noEmit（后端类型检查，批次 4b 起 TS-only：62 个 shared .ts（25 非 ai + 18 protocol + 4 holidays + 9 pricing + 6 ai 顶层）+ 15 个 platform .ts + 523 个 modules .ts（auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 20 + b3b 123 + b3c 51 + b5a 8 + b5b/mcp 递归 53 + b6a 递归 22 + ai-gateway 62：批次 10b 前 31 个 + 批次 10c 收口；ai-workbench 65（批次 1–5）+ ai-tools 42：批次 10d/10e；backup 18：批次 10f 收口；tvbox 17 + vm-metrics 9：批次 10g 收口；monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats/proxy 各 1：批次 10h 收口；mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除）+ 112 个 http TS（49 contracts + 41 routes + 22 fastify 顶层）；733 个受检 TS（根入口 server.ts + 62 + 15 + 523 + 112 + 20 个 infra/composition/entry TS：infra 11 + composition 8 + entry 1） + 4 个 src/types 骨架 = 737 个仓库 TS；include 738；--listFiles 738（0 个传递加载 JS；src/** 递归 0 .js；批次 10k 起 backend `allowJs:false`、移除 `checkJs`））
npm run typecheck:test # tsc --noEmit（测试类型检查，批次 8a–8i 起：tsconfig.test.json 检查 `test/**/*.ts` 370 个（323 用例 + 43 helpers + 4 fixtures）；批次 10j 起 `allowJs:false`、移除 `checkJs`，批次 10k 起 strict 家族继承 base（单一事实来源），strict 错误 3,264 → 0；`test/**` 无 `.js`/`.mjs`）
npm run typecheck:scripts # tsc -p tsconfig.scripts.json --noEmit（批次 9a/9c 起收范围，批次 10i 起 `allowJs:false`、移除 `checkJs`，10k 起 strict 家族继承 base：scripts/** 44 个 `.ts` + tools/** 41 个 `.ts` = program 85，strict 错误 283 → 0；tools 无 `.mjs`；`allowImportingTsExtensions: true`）
npm run build:web     # vite build（输出 public/）
npm run build:backend # tsc -> dist（生产启动入口）
npm run check:no-new-js # 批次 0 起：新增业务 JS 阻断（10k 起覆盖根/src/web/src/test/scripts/tools）
npm run check:size    # 文件/函数规模检查（变更集）
npm run check:size:all # 全仓规模检查（违规阻断）
npm run check:tmp-residue -- --baseline-file <file>  # 测试临时目录残留检查（只阻断本次运行新增；无参数或缺少 --baseline-file/--run-id 时打印用法并 exit 2，不默认全量扫描；--help 显示用法）
npm run baseline:check # 结构基线与当前代码一致（gate:dev 步骤，秒级只读；漂移提示 npm run baseline:sync）
npm run baseline:sync  # 结构变化后更新 .quality/structure-baseline.json（显式更新，随改动提交）
npm run check:skip-baseline  # 默认跳过与 skip 基线一致性检查
npm test              # 后端 node:test 全量
npm run test:web      # Vitest + RTL
npm run e2e           # Playwright 真实 Chromium
```

附加门禁：

- `git diff --check` 无空白错误。
- 后端无文件 >600 行（存量 >1000 行不得增长，最终清零）。
- 前端无页面组件 >400 行、通用组件 >300 行、单文件 >400 行、样式 >800 行。
- 旧 `public/js`、`public/css`、`app.js`、`stats.js` 不得存在或被引用；前端只能由 Vite 构建。
- 无未转义用户数据；无密钥明文进入日志/响应/仓库。
- 所有公开端点匿名访问返回 401/404。
- Token 轮换后旧 Token 立即失效。
- 前端 a11y lint：`web/src/**/*.tsx`（含 `*.test.tsx`）启用 `eslint-plugin-jsx-a11y` 推荐集，按推荐集原值落地——`label-has-for`/`anchor-ambiguous-text`/`control-has-associated-label` 3 条保持 `off`（均为推荐集原值；`control-has-associated-label` 保留 options），其余 31 条为 `error`（保留推荐集 options）；不取子集、不按文件豁免、不加规则级/文件级 `off`。只允许 3 类带理由行内 `eslint-disable-next-line` 例外：`no-autofocus`（有意焦点管理）、`media-has-caption`（纯音频无字幕源）、`no-noninteractive-tabindex`（可滚动区域键盘可达）；禁止其它 jsx-a11y disable，禁止为过门禁新增（例外外的 jsx-a11y disable、`eslint-disable-line`、整文件 `eslint-disable`、无理由/空理由与混写由 `scripts/lib/disable-comments.ts` 在 `npm run lint` 对 `web/src/**` 全量拦截）。存量登记与清零见 `docs/tech-debt.md` §3。
- 前端 a11y 冒烟：`e2e/a11y/axe-smoke.spec.ts` 对 15 个页面默认态（`#/login`、`#/`、`#/aggregates`、`#/settings`、`#/logs`、`#/mcp`、`#/plugins`、`#/ai`、`#/monitor`、`#/monitor/services`、`#/stats`、`#/subscriptions/new`、`#/plugins/<id>`（仅宿主外壳，iframe 内部不扫）、`#/r/<id>`、`#/profile/<id>`）× 1440×900 与 390×844 × 浅/深色默认态，以及关键弹窗/表单错误态做 page 级扫描；`critical` + `serious` 按精确基线判定——新增键、节点数超出、未收敛、条目过期、`impact` 与登记不一致均失败，基线保持空且只减不增；`moderate`/`minor` 只输出“页面 × rule id × impact × 数量”清单，不阻断；不新增 axe exclude/include/disable 与 `eslint-disable`。口径见 §24.1。
- 涉及 DB/认证/MCP/路由/计费/Nginx 的改动必须走完整流程并做安全审查。
- 生产发布前工作区干净、已推送；破坏性数据变更先备份并获用户确认。
- PR/产物必须包含：改动摘要、不兼容变更、测试证据、回滚方式。

### 24.1 当前实现（2026-11-11 起，v3.1）

以上规则不变；本节只说明落地方式。

- 工具：pinned devDependencies（ESLint flat config、Prettier、TypeScript、Vite、Vitest、React Testing Library、Playwright、espree、globals）+ `scripts/` 下的变更集/规模检查脚本；`npm ci` 可复现。
- 门禁命令：`npm run gate:dev`（`scripts/gate-dev.ts`）= `git diff --check HEAD` → `docs:check` → `lint`（变更集 0 error + 全图导入环 + 全图分层检查 + `src/**` + `web/src/**` 关键规则禁用注释拦截（含全部 `jsx-a11y/*`，例外仅 3 类带理由 next-line），口径见第 2.2 节；含 `src/**` 的 `no-console` 与 `max-statements-per-line: 1`，允许清单见第 10 节）→ `lint:all`（全量 `eslint .` 0 error，warning 不阻断）→ `format:check` → `contract:check` → `check:no-new-js`（批次 0 起；批次 10k 起覆盖仓库根、`src/**`、`web/src/**`、`test/**`、`scripts/**`、`tools/**` 新增业务 JS，无目录豁免，固定基线 `79df9c73`（公开全新历史无该提交时回退公开快照根提交 `f356d681`）→ `typecheck:backend`（批次 4b 起 TS-only：62 个 `src/shared` `.ts`（25 顶层 + 18 protocol + 4 holidays + 9 pricing + 6 ai 顶层）+ 15 个 `src/platform` `.ts` + 523 个 `src/modules` `.ts`（auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 20 + b3b 123：notifications 10 + subscriptions 6 + 顶层 8 + aggregates 54 + resources 45；b3c 51：book-source 14 + subscription 9 + tvbox 17 + ai 4 + check-runs 1 + 顶层 6；b5a 8：gateway 8（批次 5 删 ai-chat 2）；b5b/mcp 递归 53：顶层 27（含批次 5 迁入 tool-data）+ gateway 13 + upstream 11 + 其余子目录 2 + b6a 递归 22：顶层 15 + public 7；ai-gateway 62：批次 10b 前 31 个 + 批次 10c 收口；ai-workbench 65（批次 1–5）+ ai-tools 42：批次 10e 收口 + backup 18：批次 10f 收口 + tvbox 17 + vm-metrics 9：批次 10g 收口 + monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats/proxy 各 1：批次 10h 收口，mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除）+ **129 个 http TS**（57 contracts（批次 5 删 b5a-ai-chat）：access-token 1 + aggregates 5 + ai-sampling 1 + auth 1 + b3c 8 + b4 7 + b5b 9 + backup-auto 1 + common 1 + holiday 1 + index 1 + logs 1 + notifications 1 + resources 4 + runtime-params 1 + settings 1 + subscriptions 3 + traffic 1 + two-factor 1；41 routes：批次 7c 前 21（access-token 1 + aggregates 4 + ai-sampling 1 + audit-helper 1 + b3b-helpers 1 + b3c 3 + b4 8 + b5b-mcp-aggregations-handlers 1）+ 批次 7d 其余 20：b5b-mcp 6 + backup-auto 1 + holiday 1 + logs 1 + notifications 1 + pat-cookie-only 1 + resources 5（ai/route-utils/routes/tvbox/version）+ route-helpers 1 + settings 1 + subscriptions 1 + two-factor 1 + fastify 顶层 22：批次 7e 全部 22 个横切模块）+ **20 个 infra/composition/entry `.ts`（批次 7f：infra 11 + composition 8 + entry 1）+ 根入口 `server.ts` = 733 个受检 TS** + 4 个 `src/types` 骨架 = 737 个仓库 TS，include 738；`--listFiles` 738（0 个未迁移 JS；`src/**` 递归 0 `.js`）；`src/shared` 62/62、`src/modules` 基础域/资源监控域/b3b（aggregates 递归 54/54、resources 递归 45/45）、b3c 递归 51/51、b5a 递归 10/10、b5b/mcp 递归 47/47、b6a 递归 22/22、**ai-assistant 8/8（批次 10d 收口）、ai-tools 42/42（批次 10e 收口）、backup 18/18（批次 10f 收口）、tvbox 17/17 与 vm-metrics 9/9（批次 10g 收口）、monitor-services 9/9、legado 6/6、notifications 5/5、monitor-hosts 5/5、rule-formats/proxy 各 1/1（批次 10h 收口；mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除）**、**contracts 49/49 全部 `.ts`**、**routes 41/41 已迁 `.ts`（routes 收口）**、**fastify 顶层 22/22 已迁 `.ts`（批次 7e 收口；`src/http/fastify` 递归 112/112）**（b3c 批次 5h 收口、b5a 批次 6a 收口、b5b/mcp 批次 6c 收口、b6a 顶层批次 6d 收口、b6a/public 批次 6e 收口、contracts 批次 7b 收口、routes 批次 7c 前 21 个 + 批次 7d 其余 20 个迁移、fastify 顶层批次 7e 迁移；contracts 目录 49 `.ts`/0 `.js`、routes 目录 41 `.ts`/0 `.js`、fastify 顶层 22 `.ts`/0 `.js`；infra/composition/entry 批次 7f 已迁 `.ts`（infra 11/11、composition 8/8、entry 1/1）；test/** 全部 `.ts`（批次 8a–8i：323 个用例 + 43 个 helpers + 4 个 fixtures，`test/**` 的 JS/MJS 为 0）、scripts 批次 9a 起 44 个全部 `.ts`（根 27 + lib 14 + contract 3；`scripts/**` 的 `.js`/`.mjs` 为 0）、tools 批次 9c 起 41 个全部 `.ts`（根 4 + fixture 37；`tools/**` 的 `.js`/`.mjs` 为 0；根业务入口 `server.ts`））；`tsconfig.backend.json`）→ `typecheck:test`（批次 8 起（8a–8i）：`tsconfig.test.json` 检查 `test/**/*.ts`，批次 10j 起 `allowJs:false`、批次 10k 起 strict 家族继承 base 且移除 `checkJs`，370 个 `.ts` 在 program（323 用例 + 43 helpers + 4 fixtures；a* 38 + b* 33 + c 7 + d 8 + e 2 + f* 124 + g 2 + h 2 + l 8 + m 20 + n 5 + o 6 + p 18 + r 6 + s 22 + t 7 + u 1 + v 12 + w 2），`test/**` 无 `.js`/`.mjs`；`gate:test` 不新增独立步骤）→ `typecheck:scripts`（批次 9a/9c：`tsc -p tsconfig.scripts.json --noEmit`，gate:dev 第 10 步；批次 10i 起 `allowJs:false`、10k 起 strict 家族继承 base 且移除 `checkJs`；`scripts/**` 44 个 `.ts` + tools/** 41 个 `.ts` 在 program、0 个 scripts `.js`/`.mjs`、tools 无 `.mjs`；`gate:test` 不新增独立步骤）→ `build:web`（内含 typecheck）→ `build:backend`（tsc → `dist`）→ `check:size`（含 size-exempt 只减不增，见第 5 章）→ `ui:check`（条件步骤，见下文“布局自检”）；`npm run gate:test`（`scripts/gate-test.ts`）= gate:dev（或复用）→ `check:no-new-js`（复用路径也重跑）→ `licenses:check` → `public:check` → 后端全量 `npm test` → 前端 `test:web` → `e2e`。步骤清单唯一来源 `scripts/lib/gate-steps.ts`，契约测试按该清单做结构断言。流水线通过项目根内部门禁配置（不随公开仓库发布）opt-in，失败即阻断 `finish`。
- gate:dev 结果复用（S2a）：gate:dev 全部步骤成功且运行前后指纹不变时写 `.tmp-gate-dev.json`（被 `.tmp-*` 忽略；只含指纹哈希、HEAD、base ref、base commit、环境指纹（关键测试环境变量与 uid 的 sha256，不含明文）、时间戳）。指纹 = HEAD + 解析出的 base commit（S6-Opt-6b 归一化：`GATE_BASE_REF` 原值不参与指纹，同 commit 的完整/短 sha/tag/空=merge-base 写法等价；baseRef 仍写入记录供查）+ 关键测试环境指纹（`VM_ENABLED`、`VM_URL`、`VM_TEST_BINARY`、`SUBDECK_REALTEST_DIR`、`E2E_VM_URL`、`E2E_VM_ENABLED`、`E2E_SHARDS`、`HOST_AGENT_ASSET_DIR` 的值 sha256 与 uid，不含明文）+ 工作区相对 HEAD 的 diff + 暂存区 diff + 未跟踪且未忽略文件的路径与内容哈希；gitignored 文件不计入。gate:test 指纹一致时打印“复用 gate:dev 结果（HEAD、记录时间）”并跳过 gate:dev 步骤；HEAD、任一已跟踪/暂存/删除/未跟踪文件内容、解析出的 base commit 变化或记录缺失/损坏/失败未写时一律全跑。测试步骤任何情况下都不跳过，任一步失败即停止并返回非 0。`node scripts/gate-test.ts --explain` 只打印判定。
- 后端本地类型声明维护：`types/node-sqlite.d.ts` 只补 `@types/node` 缺失的 `node:sqlite` `Database`（运行期等价 `DatabaseSync`），不复制上游签名，不用 `any`/压制指令；Node 或 `@types/node` 升级后按声明头复核（复核基线 Node v26.15.0、@types/node 26.6.12），上游一旦声明 `Database` 即删除该文件与 `tsconfig.backend.json` 的 include。契约测试 `test/backend-typecheck-pilot.test.ts` 锁定声明必须存在、不可省略（移除后类型检查必须失败）与受检范围。
- gate:test 结果复用（S6-Opt-6）：全量 `gate:test` 全部步骤成功、运行前后指纹一致且 `git status --porcelain` 为空时写 `.tmp-gate-test.json`（同 dev 记录字段 + `logPath`，均 gitignored）；全量输出 tee 到内部流水线日志目录（不随公开仓库发布），记录里 `logPath` 为仓库根相对路径。复用前提 = 记录存在且格式/version 合法 + 指纹/HEAD/base 与当前一致 + 工作区干净（ignored 文件不算脏）；工作区脏时 `--explain` 明确输出“不复用（工作区不干净）”。记录缺失/损坏/版本不符/缺 `logPath`、上次失败、指纹无法计算（非 git 目录/无效 `GATE_BASE_REF`）一律不复用全跑且不抛异常；失败/工作区脏/指纹失败不写记录，退出码原样透传、后续步骤不执行。`--explain` 同时打印 gate:dev 与 gate:test 两级判定，exit 0，不执行步骤、不写记录、不建日志；复用路径不新建日志、不改记录。复用不跳过任何测试步骤：test 记录等价于该指纹下 `gate:test` 全量（含 `ui:check` 口径）已通过；`gate:dev` 记录与复用语义不变（仍含 `envHash`、无 `logPath`、脏工作区可写可用）。
- 备份演练分级：L1/L2 定义、触发条件、观察窗口（L1 5 分钟 / L2 2 分钟）与产品定档责任见内部部署手册（不随公开仓库发布）；发布记录必须记录档位、依据与结果（本文不复述分级表）。
- 布局自检 `npm run ui:check`（`scripts/ui-check.ts` + `e2e/ui-check.config.ts`）：资源 `#/rules`、聚合 `#/aggregates`、MCP `#/mcp`、AI 工作台 `#/ai`、日志 `#/logs`、设置 `#/settings` × 390/900/1440 × 浅/深色共 36 组合，每个组合在默认态之外复测登记的交互状态（日志页“数据表展开”、设置页“渠道编辑弹窗”“插件列表”“安装插件弹窗”，缺状态按工具失败处理）；检测横向溢出（页面与卡片/面板，容差 1px）、触控目标 <40×40（仅 390 宽；被关联 `<label>` 包住的控件按两者外包矩形计）、相邻可点控件命中区重叠 overlap（仅 390 宽：矩形相交，或上下两行控件纵向交叠且水平间距 <40px；忽略祖先/后代、label 与其控件、不同 fixed/sticky 层、不可见与 pointer-events:none，禁用控件参与；只被非公共 overflow 祖先裁剪）、标题/徽标文字竖排。每条违规一行 `页面（状态） | 宽×主题 | 类型 | 选择器 | 尺寸`，汇总前打印已执行的检测项与交互状态，末尾汇总组合数/违规数/豁免数/耗时。exit 0 无违规、1 有违规、2 工具自身失败（输出“运行失败”）。临时 DATA_DIR/视觉/报告目录均为系统临时目录 `subdeck-uicheck-*`，默认端口 18797，不清空 e2e 的内部证据目录；豁免只能登记在 `e2e/ui-check/layout.uicheck.ts` 的 `EXEMPTIONS` 并写理由。门禁口径（S2c）：gate:dev 相对门禁 base（与指纹同序：`GATE_BASE_REF` → `merge-base HEAD origin/main` → `HEAD`）检测 `web/` 改动，集合 = base..HEAD 已提交 ∪ 工作区 ∪ 暂存区 ∪ 未跟踪且未忽略文件，重命名源/目标任一在 `web/` 下都算；有改动时在 `build:web` 之后执行 ui:check，打印“相对 base `<短 hash>`（来源）检测到 N 个 web/ 改动”，标准为违规 0、豁免 0，rc 非 0（含 2=Chromium 缺失等工具失败）即阻断且不写复用记录；没改 web 时打印“ui:check 跳过：相对 base `<短 hash>`（来源）未改动 web/”；base 或 git 判定失败时照常执行并打印原因。触发集只看 `web/`，`e2e/ui-check/**`、`scripts/ui-check.ts` 的改动靠评审把关。指纹定义不变，gate:test 复用记录即视为 ui:check 已按同一口径完成。
- 发版 `node scripts/release.ts <X.Y.Z> [--dry-run|--write]`：默认与 `--dry-run` 只预览（`路径:行号 旧 → 新`），显式 `--write` 才写盘；白名单 = `package.json` version、`package-lock.json` 根与 `packages[""]` version、`README.md`“当前版本”、`README.en.md`“Current version”，外加 CHANGELOG 顶部插入 `### <版本>（YYYY-MM-DD）` 模板段。每个位点必须恰好 1 处，任一失败整体不写；版本须严格大于当前；不碰“x.y.z 起”等历史注释与已有 CHANGELOG 段；不执行 git/npm 命令；`--write` 后提示运行 `npm run contract:generate` 同步 `contracts/openapi.json`。测试断言当前版本一律读 `package.json`，有意断言历史版本的行标注 `历史版本`。
- 全仓 size/format 检查：`npm run check:size` / `npm run format:check` 保持默认变更集口径；`npm run check:size:all` 与 `npm run format:check:all` 为全仓 full 模式，发现违规非零退出（exit 1）并接入可阻断的 CI/gate 校验点；豁免清单 `.quality/size-exempt.json`、`.quality/format-exempt.json` 保持为空且不得新增/扩大，full 模式不自动改写文件、不跳过排除路径。注：`format:check --all` 的候选列表硬编码跳过内部流水线隐藏工具目录（不随公开树发布）与构建产物目录 `public/`、`web/dist/`，并跳过非普通文件/符号链接；该排除口径记录于此，其余 `git ls-files` 候选文件违规即阻断。
- base 解析与 gate 复用：`scripts/lib/gate-common.ts` 的 `resolveBase(cwd, env = process.env)` 是唯一实现（`gate-fingerprint.ts` 只保留 `resolveGateBase` 兼容导出），所有脚本、指纹与条件步骤共用；解析顺序 `GATE_BASE_REF` → `merge-base HEAD origin/main` → `HEAD`，非 git、无效 ref 与以 `-` 开头的 ref 失败关闭，错误不回显环境敏感值；gate 复用记录字段（version/head/baseRef/baseCommit/envHash/fingerprint/recordedAt/logPath）与指纹口径不变。
- e2e 失败产物保留：默认保留最近 5 份自有运行产物目录（`E2E_KEEP_RUNS` 可配 1–50），按运行标识/时间确定性清理最旧；不删除当前运行目录、无关文件、符号链接或非自有路径，删除失败只告警不破坏当前测试结果；CI 失败上传仍包含当前失败运行产物（`test-results/`，`retention-days: 7`）。
- 测试临时目录：测试/脚本在系统临时目录创建 `DATA_DIR`/隔离目录，并在成功、失败、setup 异常与 SIGINT/SIGTERM 时清理（只处理自身前缀/归属，不跟随符号链接，不删除外部传入 `DATA_DIR` 或仓库 `data/`）；`scripts/ui-check.ts` 与 `e2e/ui-check.config.ts` 创建目录写入 ui-check 所有权标记，`e2e/ui-check/teardown.ts` 只删除带标记、位于系统临时目录且非符号链接的自建目录；`test/helpers/p2cd-instance.ts` 只清理自身 `mkdtemp` 且带所有权标记的目录，外部传入 `dataDir` 永不删除。`npm run check:tmp-residue` 无参数或缺少 `--baseline-file`/`--run-id` 时打印用法并 exit 2（不默认全量扫描）；残留门禁只阻断本次运行新增残留（不误报预存或并发目录，输出不含密钥内容）；`--clean-history` 是显式维护动作，默认仅匹配项目专有前缀（`subdeck-`/`R2-T-`/`R3-T-`/`docs-check-`，不含泛化的 `fixture-`）、必须带所有权标记、非符号链接、非活动且过龄（`--min-age-minutes` 正整数且至少 1 分钟，默认 60），无标记/历史未知外部目录一律跳过、不导致门禁失败。
- 受控真实环境用例：默认 PR/push 工作流不运行 realdata/perf、不含生产凭据；新增独立 `schedule` nightly 与 `workflow_dispatch` manual job 在受控环境/凭据齐全时运行 realdata 只读夹具与 perf 基准（缺环境时明确报告 skipped/unavailable，配置后目标套件必须执行且 0 跳过），其 `actions/*` 固定完整 commit SHA；`npm run check:skip-baseline` 对照 skip 基线登记默认跳过及原因，未登记新增跳过失败；默认门禁为源码静态扫描（`test/**/*.test.ts`、`e2e/**/*.spec.ts`、`web/src/**/*.test.{ts,tsx}`，覆盖 `test` 选项 skip / 简写 / `t.skip` / `test.skip`（含空参）/ `test.skipIf` / `test.fixme`（含空参）与 `.only`），不直接核对运行时 skipped 计数；受控 job 的 `check-skip-baseline --suite <files>` 对目标套件做运行时 TAP 0-skip 校验。
- e2e 并发：`e2e/playwright.config.ts` 维持 `workers: 1`、`retries: 0`（评估结论保存在 git 历史中）。
- 前端 a11y（S5-3 起，S6-7 清理完成）：`eslint-plugin-jsx-a11y@6.10.2` 在 `eslint.config.js` 只作用于 `web/src/**/*.tsx`（含 `*.test.tsx`），规则集 = `flatConfigs.recommended`（6.10.2 为 34 条）按推荐集原值落地——3 条推荐集 `off` 保持 `off`（`label-has-for` 为废弃规则；`control-has-associated-label` 保留 options），其余 31 条为 `error`；`web/*.ts` 与 `e2e/**` 不纳入。仅 3 类带理由行内 disable 例外（`no-autofocus`/`media-has-caption`/`no-noninteractive-tabindex`），禁止规则级/文件级 off；例外外的 jsx-a11y disable 由 `scripts/lib/disable-comments.ts` 在 `npm run lint` 全量拦截。`@axe-core/playwright@4.14.1` 的冒烟 `e2e/a11y/axe-smoke.spec.ts` 覆盖 15 个页面默认态（`#/login`、`#/`、`#/aggregates`、`#/settings`、`#/logs`、`#/mcp`、`#/plugins`、`#/ai`、`#/monitor`、`#/monitor/services`、`#/stats`、`#/subscriptions/new`、`#/plugins/<id>`（仅宿主外壳，iframe 内部不扫）、`#/r/<id>`、`#/profile/<id>`）× 1440×900 与 390×844 × 浅/深色默认态；关键弹窗（聚合编辑、新建资源/资源设置、设置通知渠道编辑、添加插件）与表单错误态（新建资源校验错误、聚合表单校验/保存错误）在 1440 浅/深与 390 浅色下扫描；page 级扫描（不用 `include`/`exclude`/`withTags` 抑制，不隐藏节点，不加 `retries`/`skip`），扫描前等待字体与数据稳定，复用 `e2e/helpers/e2e-helpers.ts` 的脱敏夹具并在结束后清理；critical/serious 必须为 0（`BASELINE` 保持为空，新增直接失败；禁止新增 axe exclude/include/disable 与 `eslint-disable`），moderate/minor 只出清单、不新增；失败输出定位页面/视口/主题/状态/规则/target 且夹具值替换为占位符；随 `npm run e2e` 自动进入 `gate:test`，既有键盘冒烟保留。
- a11y 依赖兼容裁决（S5-3）：`eslint-plugin-jsx-a11y@6.10.2` 的 peerDependencies 只声明 `eslint ^3–^9`，项目为 ESLint 10.15.0，靠既有 `.npmrc` 的 `legacy-peer-deps=true` 解析，属**有条件接受**：已在真实 TSX 上验证规则命中（warn）且全量 `lint:all` 0 error、未出现插件级崩溃；升级 ESLint 或该插件时必须复查兼容并重跑负向自证。不降级 ESLint、不改 `.npmrc`、不引入运行时依赖；出现插件级崩溃或误报即停止并升级裁决，不得关规则或降级绕过。
- 构建：`vite build` 输出到 `public/`，运行镜像只含后端源码、构建产物与生产 `node_modules`；Dockerfile 多阶段构建，前端 devDependencies 不进入运行镜像。
- 变更口径：format/size 只检查相对任务 base 的新增/修改文件与未跟踪文件；新文件严判，存量文件按基线/阈值判定，不要求一次性清理历史违规。lint 不分新旧：变更集 0 error，且全仓 `eslint .` 0 error（S3-5b 起），任何新增 error 直接阻断 gate:dev。
- 基线：`.quality/format-exempt.json`（base 即不干净的存量文件）、`.quality/size-exempt.json`（显式豁免及理由）。size 豁免两种：`skip`（整文件跳过，含函数规模，存量用法）与 `maxLines`（S3-6b2 起，只把“>1000 行存量不得增长”放宽到登记行数，超出输出 `> maxLines（豁免上限）`；函数规模与阈值跨越照常检查；须同时写 `baseLines`/`task`/`reason`，拆分后删除条目），以及函数级 `functions`（S3-6b2 起，按 `名称#序号` 只把该存量超长函数“不得变长”放宽到登记行数，超出输出 `> maxLines（<key> 豁免上限）`）。新条目禁止 `skip`。S3-6c 起 `maxLines`（文件级与函数级）只减不增，新增/放大须带当前任务短码（`SIZE_EXEMPT_TASK` → active 任务 title 首段）且等于实际行数；新增 `skip`（含已有条目改为 skip）同样须带当前任务短码，口径见第 5 章。基线只由显式命令生成/更新（格式豁免用 `npm run format:baseline`），门禁内不自动写入。
- 基线读取：lint 已无基线（S3-5b 删除 `.quality/lint-baseline.json` 与 `lint:baseline`，不再支持用基线豁免存量 error；确需例外只能用带 `--` 理由的同行 `eslint-disable-line`，且不得针对 `max-statements-per-line`/`no-console`，见第 2.2 节）。分层白名单 `.quality/layer-allowlist.json` 只减不增、过期即失败。size 豁免只对 base 已存在的文件生效，新增文件不得豁免。
- 工具类：`tools/**` 作为独立 tooling 分类（`.mjs`/`.js`/`.ts` 同口径），新文件 ≤1600 行、函数 ≤60 行（当前全局流水线工具 1573 行）；仍执行阈值跨越与 >1000 行不得增长规则。
- 已知限制：全量 lint 只拦 error，warning 只报告（数量以 `lint:all` 输出为准；登记见 `docs/tech-debt.md` §3）；脏格式存量文件的新增行不做逐行格式拦截（空白错误仍由 `git diff --check` 覆盖）；函数规模按 AST 名称 + 出现顺序近似匹配，重命名/移动按新函数严判。导入环已纳入门禁（`npm run lint` 内含 `node scripts/check-import-cycles.ts`，全图 0 环，口径见第 2 节）。参数个数与圈复杂度已以 warn 纳入（范围/阈值、不阻断）：`max-params`（warn 6）、`complexity`（warn 30），仅作用于 `src/**/*.js` 与 `web/src/**/*.{ts,tsx}`；阈值经 01 D4 程序按存量上调，清理方向见 `docs/tech-debt.md` §2。未纳入当前门禁：嵌套层级、HTML/Markdown 格式。

### 24.2 产物衔接检查（2026-11-23 起，strict）

- 命令：内部产物衔接检查（工具不随公开仓库发布，仅在维护者流水线中运行）；只读，默认任务取内部流水线当前任务指针（不随公开仓库发布）。
- 门禁接入：内部门禁配置（不随公开仓库发布）的 dev/test 命令末尾均带 `--strict`，`finish dev/test` 时 FAIL 阻断；`--strict` 只影响 FAIL 退出码，WARN 永不阻断。
- 阻断清单（strict）：01 缺文件或无 `AC-NN` 编号；02-ui 在 UI 非 `skipped`/`pending` 时缺失；03 缺文件、缺 `## 2. AC 覆盖对照` 章节或未提及任一 AC；04 缺文件或未提及任一 AC；05 缺文件（任何 deploy 状态均不豁免）、release 路径缺回滚/备份/冒烟/不兼容变更/镜像 digest、skip 路径缺跳过原因/回滚/不兼容变更。
- 保留 WARN：04 提及 AC 但同行无明确结论；skip 路径缺备份/冒烟/镜像 digest。
- findings 含 `level/stage/file/message/fix/ac`；退出码 0=通过或仅 WARN、1=strict 且有 FAIL、2=参数或任务目录错误。细节见 `docs/pipeline-artifacts.md`。

### 24.3 像素锚点基线（2026-11-24 起，S5-4）

入库 + 断言的视觉回归最小锚点；与 §23 的 `captureShot` 证据截图是两套并存机制，互不写入。

- 范围（冻结）：2 页 × 2 视口 × 2 主题 = 8 张。登录页 `#/login`（未登录态）与设置页 `#/settings`（默认 service 分区）；视口 1280×800、390×844；主题 light/dark。不扩大页面/断点/主题，不增加第 9 张；错误态、设置其他分区、900/1024/1200/1440 不在范围。
- 断言与阈值：全部由 Playwright `toHaveScreenshot` 做真实比较；`e2e/playwright.config.ts` 的 `expect.toHaveScreenshot.maxDiffPixelRatio: 0.01` 是唯一阈值来源，**不可放宽**，不追加 `maxDiffPixels`、不改 `threshold`；`retries: 0`、`workers: 1`、`timeout: 90s` 保持原值，不 skip/fixme、不删断言、不为截图改写业务代码或共享初始化语义。
- 路径与命名：`snapshotPathTemplate: 'visual/snapshots/{arg}{ext}'`（相对 `e2e/`）固定到 `e2e/visual/snapshots/`，平铺无子目录；`<page>-<W>x<H>-<theme>.png`，`page ∈ {login, settings-service}`、`theme ∈ {light, dark}`，全小写，无日期/版本/浏览器/平台后缀。spec 为 `e2e/visual/pixel-anchors.spec.ts`，8 个独立 test（一测一张，标题 `像素锚点 <页面> <WxH> <theme>`）。
- 截图稳定口径：viewport 截图（`fullPage: false`，CSS 像素，PNG 尺寸=视口）；截图前 `window.scrollTo(0, 0)`，设置页另置 `settings-pane.scrollTop = 0` 并断言为 0；等 `document.fonts.ready`；登录页终态为“登录按钮可见 + 截图前 blur 自动聚焦、不聚焦任何输入框”；设置页终态为 `page-settings`/`settings-pane`/`section-service` 可见、订阅引擎无“检查中”且“重新检查”可用、侧栏计数不为 `—`、`.sd-route-progress` 已移除；断言 `html[data-theme]`；spec 级 `reducedMotion: 'reduce'`；每次截图 `animations: 'disabled'`、`caret: 'hide'`。禁止 `networkidle`、固定 sleep、等待随机文案；不 seed 夹具（不 import `seedFixtures`/`uniqueSuffix`），设置页数据取临时库默认值。
- mask 清单与规则：仅登录页 `footer`（唯一例外：版本号文本宽度随构建变化，居中 flex 会带动同排兄弟元素位移，只遮版本片段不足以稳定）与 `input[type="password"]`（隐私防御），设置页默认 service 首屏无 mask。每个 mask 必须在 spec 常量中写选择器与理由、静态断言命中数（命中 0 即失败，不得静默跳过），并在本节登记。只允许遮动态时间/版本/提示条/计数及其布局耦合的最小容器；禁止遮 `body`/`main`/面板/卡片/导航/按钮/静态文案/整页。新增 mask 必须同时具备：真实 flaky 证据（04 记录）、spec 常量与理由、本节登记；不得用 mask 掩盖真实视觉差异。
- 更新流程：`--update-snapshots` 只允许两种情况——首次生成；有意 UI/视觉变更且经人工审查。更新必须在任务或 PR 说明变更点与原因、附前后图，PNG diff 必须人工查看；不允许“失败了就 update”。日常 `npm run e2e`/`gate:test` 一律不带 update，运行后基线文件不得变化。更新后重新满足“同一工作区连续 3 次全量 e2e 全绿 + 基线 sha256 零漂移”。
- flaky 处置：任一失败先按合法手段修稳定性（补窄 mask/稳定终态等待），mask 须按上一条登记；仍不稳定则把该页整体（4 张）移出范围，在 04 与本节写明失败输出、已尝试手段与运行次数。禁止放宽阈值、加 retries、skip/fixme、删断言、改超时、加任意 sleep、改共享初始化语义或 gate 本体。
- §23 区分：§23 的 390/900/1440 截图是内部证据目录下的证据截图（gitignored、每轮清空、无断言）；§24.3 的 1280×800/390×844 是入库断言基线。二者并存，前者不能替代后者，反之亦然。
- 已知限制：只在单机单 Chromium（`deviceScaleFactor=1`）上运行，无跨机器字体差异承诺；`reducedMotion: 'reduce'` 下不覆盖粒子/漂移/聚光等动效（由 `e2e/visual/motion.spec.ts` 与 DESIGN 契约覆盖）；不覆盖错误态与设置页其他分区；设置页基线依赖默认 e2e host/port（`127.0.0.1:18787`）与空临时库默认数据，“当前解析”URL 与侧栏计数随环境变化；页脚/侧栏版本号来自 `package.json`，发版导致的文本变化属有意变更，需按更新流程审查后更新 4 张设置页基线；1% 阈值会放过局部小面积色差，负向自证应使用覆盖面积超过 1% 视口的可见 token（如按钮主色 `--color-accent-fill`），装饰性小面积 token 单独变化可能不触发。

---


## 25. AI 研发约定

- 开工前读 `AGENTS.md` → `docs/README.md` → 本文；产物中引用本规范版本。
- 不得自行扩大范围；需求外的“顺手重构”必须单列。
- 不得引入兼容层；破坏性变更列「旧 → 新」。
- 不得把密钥、token、生产数据写入代码、测试、日志或产物。
- 新增依赖、修改数据库 schema、改变公开路径必须显式标注并等待确认。
- 代码写完后先自检第 5、6、9、10、23 节，再交给测试。

---

## 26. AI 工作台能力声明与内置 MCP 工具注册（硬规则）

AI 工作台与内置 MCP 是**两个独立入口**，各自判断是否暴露，不是二选一，也不要求同时暴露（批次 5 起生效；旧「双入口默认暴露」规则废除）。

- **AI 工作台**：通过**接口 AI 暴露评估**决定（§26.2）。每个 `/api/v1` 操作必须有明确结论——声明 AI 元数据成为能力，或写明不暴露理由。
- **内置 MCP**：通过 `src/modules/ai-tools/` 工具注册表决定（§26.3），规则与现行一致，本节修订不改变 MCP 的任何暴露行为。

### 26.1 单一事实来源

- AI 工作台能力的事实来源是**路由声明**：路由 `config.ai` 上的元数据是唯一声明处；`ai_workbench_capabilities` 表是启动扫描的派生物，不得手改。
- 内置 MCP 工具的事实来源是 `src/modules/ai-tools/` 注册表：工具只在 `src/modules/ai-tools/` 注册一次；MCP、工作台、前端不得另维护工具清单。每个工具必须同时提供：
  1. `definitions/<分类>.ts`：OpenAI schema。`name` 匹配 `^[a-z][a-z0-9_]{1,63}$`，`description` ≥ 20 字，`inputSchema.type === 'object'`。
  2. `definitions/index.ts` 的 `TOOL_SPEC_ORDER`：加入工具名，顺序与数量必须一致。
  3. `registry.ts` 的 `TOOL_META`：`title`、`category`、`risk`、`scopes`、`label`、`describe`、`summarize`。
  4. `registry.ts` 的 `HANDLERS`：执行函数；业务逻辑复用所属模块 service，不在工具里重写。
- `createToolRegistry` 在启动 / 测试时校验并冻结；缺声明、缺元数据、缺 handler 直接报错，禁止“声明了但执行不到”。
- 工具参数统一 `additionalProperties: false`；密钥、Token、Cookie、完整 URL 不进入 schema、结果或日志。
- 两套清单各自独立；同一业务能力可以只在一侧出现。共用实现只有 `src/shared/tool-registry.ts` 的注册表派生函数（`createToolRegistry` / `toOpenAiSpec` / `toMcpTool`），不得为工作台另写一份业务逻辑。

### 26.2 接口 AI 暴露评估（必填）

见 §26.5（检查落点与规则细则）；两条要点：

1. **暴露给 AI 工作台**：在路由 `config.ai` 声明 `{ tool, description, risk, elevated?, inputSchema? }`；`risk` 只取 `read` / `write` / `delete`，`read` 可被模型直接调用，`write` / `delete` 只走提案路径（预演 → 影响与差异 → 管理员确认 → 同一服务执行 → 审计），模型不可直接执行。
2. **不暴露**：`config.ai` 写严格布尔 `false` 并在 `config.aiReason` 写类别化理由（≥ 8 字）。未声明（`undefined`）即违规。

任务留痕：任务单与研发产物须列出本次涉及的操作及其评估结论（暴露 + 风险等级 / 不暴露 + 理由）。

**PAT 策略同步（与 AI 暴露评估是两个独立判断）**：PAT 访问策略是登记制——未登记为 Cookie-only 的路由，读写 PAT 默认全放行、只读 PAT 放行 GET；子路径不继承父模板，须逐条登记。新增路由若只应由登录会话使用（工作台的全部运行、审批、配置、能力开关端点，以及任何能改上游地址或携带已存凭据出站的端点），必须同时在 `src/modules/auth/pat/policy.ts` 登记并补 `test/pat-permissions.test.ts` 断言。`config.ai: false` 只表示不暴露给模型，不影响 PAT 可达性；登记了 Cookie-only 也不替代 AI 暴露评估。

### 26.3 内置 MCP 工具注册（规则不变）

- `mcpExposed` 默认 `true`。当前只暴露非写工具，自动进入 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` 的 `tools/list`；`propose_*` 与写工具不暴露。Profile、分类与单工具开关只做收窄。
- `risk` 只能取 `read` / `network` / `write`；`category` 必须取现有 `TOOL_CATEGORIES`，新增分类要同时扩展 `TOOL_CATEGORY_LABELS` 和前端筛选。
- **写能力（目标口径，当前未实现）**：MCP 目前是只读通道。新增写工具时必须同时落地显式 `write` scope（默认仍为 `read`），只有创建 / 轮换时明确勾选“允许写入”的 Token 才能在 `tools/list` 看到写工具并调用；只读 Token 的 `tools/list` 不得出现写工具。落地前不得在文档、页面或汇报中声称 MCP 已支持写入。
- **写工具分级**：`create_*` / `update_*` 在 `write` scope 下可直接调用；删除、批量覆盖、修改设置 / Token 等破坏性操作必须额外要求 `admin` scope 与二次确认参数（如 `confirm` 传对象 slug / 名称），并在审计中单独标记。
- **实现边界**：MCP 写工具复用所属模块 service、校验与事务，不得在工具里重写业务，不得绕过 slug 规则、密钥规则、权限与审计。AI 工作台的写能力走提案路径（§26.2），不经 `propose_*` 工具。
- 是否注册 MCP 工具按本节规则判断；是否暴露给 AI 工作台按 §26.2 判断，两者互不推导。

### 26.4 同步更新与验收

- 更新数量与契约测试：`test/fastify-b5a-ai-tools.test.ts`（批次 5 起为内置 MCP 工具回归）、`test/fastify-b5b-mcp-contracts.test.ts`、`test/mcp-endpoints.test.ts`、`test/fastify-b5b-mcp-servers.test.ts`。
- 更新 `docs/ai-workbench-mcp.md` 的 MCP 工具表与数量；README 中涉及工具数量的口径同步。
- 新增工具必须补测试：schema 校验、handler 成功 / 失败、MCP `tools/list` 可见性；写提案工具额外验证“不落库”。
- 新增写工具时必须补 MCP 专项测试：只读 Token 看不到 / 调不到写工具；`write` Token 可以；破坏性操作缺 `confirm` 被拒；每次写调用有 `mcp.write` 审计（参数摘要、before / after、结果）。
- 只在运行时动态加入、不写注册表的工具不算完成，不予合并。
- 验收：`npm test` 的注册表校验与数量契约通过；MCP 页面统计（总数 / 可暴露 / 只读 / 可用）与代码派生值一致；MCP `tools/list` 能列出新工具；只读 Token 的 `tools/list` 不含写工具；工作台运行事件流能看到能力被调用（或契约测试等价覆盖）。

### 26.5 接口 AI 暴露声明（硬规则）

**每个 `/api/v1` 操作必须有明确的 AI 暴露结论，二选一并在代码留痕**；遗漏即 `gate:dev` 红灯。非 `/api/v1` 路由不强制声明，但携带 `config.ai` 即违规（启动失败）。

1. **暴露给 AI 工作台**：路由 `config.ai` 声明 `{ tool, description, risk, elevated?, inputSchema? }`。
   - `tool` 匹配 `^[a-z][a-z0-9_]{1,63}$`；`description` ≥ 20 字且不含内部路径、敏感词；
   - `risk` 只取 `read` / `write` / `delete`（与内置 MCP 工具的 `read` / `network` / `write` 是两套，互不映射）；`elevated` 仅用于 `write`；
   - 方法与 risk 一致：`GET`/`HEAD` 只能 `read`，`DELETE` 只能 `delete`，其余方法不得 `read`；
   - `inputSchema`（如声明）每一层对象都须 `type: 'object'` 且 `additionalProperties: false`，禁止 `$ref`；属性名按「含」匹配拒绝凭据 / 出站地址词根（`key`、`secret`、`token`、`password`、`passwd`、`credential`、`cookie`、`authorization`、`authHeader`、`bearer`、`url`、`host`、`endpoint`、`proxy`、`allowPrivate`），只有显式白名单内的完整属性名放行（`maxTokens`、`tokenCount`、`sortKey`、`idempotencyKey`、`keyword`、`hostId`；清单以 `src/modules/ai-workbench/schema-rules.ts` 为准，新增须经评审）；
   - 声明对象不得携带 `method` / `path` / `operationId` 等身份键（三者取自路由与契约 registry）。
2. **不暴露**：`config.ai` 写严格布尔 `false`，并在 `config.aiReason` 写类别化理由（去空格 ≥ 8 字、≤ 120 字，不含 URL/IP/邮箱/密钥模式/绝对路径）。

- **敏感面默认不暴露（门禁机器判定，A8 四段）**：PAT Cookie-only / 只读拒绝面（直接 import `src/modules/auth/pat/policy.ts` 名单，形状归一同法）；敏感首段 `auth`、`settings`、`extensions`、`mcp`、`notification-channels`、`notification-deliveries`、`ai-workbench`；路径含 `secrets`、`reveal`、`tokens`、`keys`、`actions/test`、`actions/check`、`install-`、`rotate` 子串（「含」匹配，`keys` 同时覆盖 `/keys` 与 `/ai-upstream-keys`）；请求体可写凭据的写操作按方法 + 路径逐条登记（现为 `POST /api/v1/aggregates`、`PUT /api/v1/aggregates/:id`，清单在 `src/modules/ai-workbench/rules.ts`）。
- **单一事实来源**：路由 `config.ai` 是唯一声明处；`ai_workbench_capabilities` 表是启动扫描的派生物，不得手改。契约 registry 条目携带同一份声明（`ai` / `aiReason` 字段，生成 OpenAPI `x-ai` / `x-ai-reason`），与路由侧的深度相等由等价性测试与启动期全量校验兜底。
- **PAT 策略同步（与 AI 暴露评估是两个独立判断）**：PAT 是登记制，未登记为 Cookie-only 的路由读写 PAT 默认放行；只应由登录会话使用的路由必须同时在 `policy.ts` 登记并补 `test/pat-permissions.test.ts` 断言。`config.ai: false` 不影响 PAT 可达性，反之亦然。
- **检查落点**：`scripts/contract/check.ts` 的 AI 暴露检查（`npm run contract:check`，`gate:dev` 第 7 步、无条件执行）；违规消息形如 `METHOD path：缺少 AI 暴露声明，须设置 config.ai（声明或 false）`。不提供警告模式、豁免开关或白名单文件。契约检查对路由侧 `config.ai` 是盲的——由 `npm test` 的等价性断言与启动期全量校验（任一违规即启动失败）兜底。
- 任务留痕：任务单与研发产物须列出本次涉及的操作及其评估结论（暴露 + 风险等级 / 不暴露 + 理由）。存量操作已一次性补齐（全部不暴露 + 类别理由）；任何新增或修改不带声明即红。理由文本随 OpenAPI 进入公开仓库：只写类别化短语，不写内部任务、批次或产品计划语境。

---

## 27. 全量 TypeScript 迁移（4.18.0 起）

### 27.1 构建与启动（唯一路径）

- 生产与 Docker 只运行构建产物：`npm run build:backend`（固定 tsc 7.0.2 → `dist/`）后 `npm start`（`node --no-warnings dist/server.js`）；Dockerfile 的 backend 阶段与运行阶段 `CMD` 必须一致。开发/排障同样只有 build+dist 一条路径（`npm run dev` 先 build:backend 再运行 `dist/server.js`）；`start:src`/`node server.js` 源码直跑已删除，不得再引入第三套运行路径（如运行期类型剥离）。测试唯一路径：`npm test` 先 build:backend，再用 `test/helpers/dist-register.ts` 把测试对 `src/**` 的运行期 import 映射到 `dist/src/**`（失败关闭，不回落源码）；测试子进程、运行期 SQL/资产读取、e2e 与 ui:check 同样走 dist。DB CLI 只支持 `dist/scripts/*.js`（需先 build:backend），仓库内源码 CLI 入口不再支持。
- `build-backend.ts` 的 `--out` 仅供测试/隔离构建：只允许默认 `dist`、仓库内 `dist` 子目录（含 `.tmp-*/dist` 测试隔离目录）与系统临时目录子目录；空值、文件系统根、仓库根、仓库祖先目录与仓库内非 `dist` 路径在递归删除前拒绝。CI/流水线使用默认 `dist`，不得设置 `GATE_JS_BASELINE_REF`。
- `dist/` 是构建产物：`.gitignore`、ESLint、Prettier、check-size、public-check 均排除；构建前先清理，`noEmitOnError` 失败即非 0 且不得留下可启动旧产物；不依赖全局 `tsc`，构建脚本自校验版本。
- 运行期资产与源码同构：`package.json`、`public/`、`licenses/`、迁移 SQL、DB 维护 CLI、Sub-Store bundle 必须进入 `dist`；source map 保留但不内嵌源码（`inlineSources: false`），默认不开启 `--enable-source-maps`。

### 27.2 tsconfig 分层

- `tsconfig.base.json`：`module/moduleResolution: nodenext`、`target: es2022`、`verbatimModuleSyntax: true`；批次 10k 起统一 `strict: true` + `strictNullChecks`/`strictFunctionTypes`/`strictBindCallApply`/`strictPropertyInitialization`/`noImplicitThis`/`useUnknownInCatchVariables`/`noImplicitAny` 全 true（单一事实来源，派生配置不再重复覆盖）；`backend` 继承并对 `.ts` 做类型检查（批次 4b 起 TS-only；批次 10b–10h 已迁完 `src/modules`；批次 10k 起 `allowJs:false`、移除 `checkJs`，program 733 受检/738 `--listFiles`/0 传递 JS），`build` 用 `noEmitOnError + sourceMap` 产出 `dist`（批次 10k 起 `allowJs:false`、include 无 `src/**/*.js`）；`test` 批次 8 起（8a–8i）纳入、批次 10j 起 `allowJs:false`、10k 起 strict 继承 base（`checkJs` 在 `allowJs:false` 下无效已移除；strict 错误 3,264 → 0），检查 `test/**/*.ts` 370 个（323 用例 + 43 helpers + 4 fixtures；a* 38 + b* 33 + c 7 + d 8 + e 2 + f* 124 + g 2 + h 2 + l 8 + m 20 + n 5 + o 6 + p 18 + r 6 + s 22 + t 7 + u 1 + v 12 + w 2），`test/**` 无 `.js`/`.mjs`；`npm run typecheck:test` + `gate:dev` 第 9 步），`scripts` 批次 9a 起 `tsconfig.scripts.json` 纳入 44 个 `.ts`（`allowImportingTsExtensions: true`、`noEmit: true`，program 44 个 scripts `.ts`/0 个 scripts JS，`gate:dev` 第 10 步）；批次 10i 起该配置 `allowJs:false`，10k 起 strict 继承 base（`checkJs` 已移除；strict 错误 283 → 0）；`tools` 批次 9c 起 41 个 `.ts` 全部纳入（program 85），tools 无 `.mjs`；根入口 `server.ts` 纳入 `tsconfig.backend.json`（733/737/738/738，10h 后 0 个传递 JS）。
- strict 批次收口（10k 完成）：批次 10a 开 backend、10i 开 scripts、10j 开 test；批次 10k 起统一收口到 `tsconfig.base.json` 的 strict 家族 8 项 true，backend/test/scripts/build 均继承且不重复声明；backend/build `allowJs:false`、移除 `checkJs`。禁止未登记的一次性放宽、禁止全局 `any`/`@ts-ignore`/`@ts-nocheck`、禁止按文件关闭 strict；`.ts` 文件禁用 JSDoc 类型标签（`@type`/`@param`/`@returns`/`@typedef`/`@property`）与补充类型的注释，全仓 0。
- `src/types/{contracts,db,ai,mcp}.ts` 只放共享类型：不得 import 运行期模块、不得有副作用；批次 3/6/7 随领域迁移填充，不得各域重复手写两套。

### 27.3 新代码必须 `.ts`

- 仓库根（含 `server.*`）、`src/**`、`web/src/**`、`test/**`、`scripts/**`、`tools/**` 不得新增 `.js`/`.jsx`/`.mjs`/`.cjs`；判定固定以批次 0 基线 `79df9c73`（4.17.0）为准，不随门禁 base/CI push 事件漂移，基线中已存在的根配置（如 `eslint.config.js`）允许修改；公开仓库的全新历史不含该私有基线时回退到公开快照根提交 `f356d681`，判定口径不变；`npm run check:no-new-js` 在 `gate:dev` 与 `gate:test` 中阻断，CI 静态检查阶段显式执行（含 `.gitignore` 隐藏文件与符号链接），两条基线都不可解析时 fail closed。`GATE_JS_BASELINE_REF` 仅供测试夹具覆盖基线，流水线与 CI 不得设置。
- 存量 JS 可以修改、可以 rename 为 `.ts`；`.d.ts`、`.mts`、`.cts` 与生成物放行；批次 10k 起 `test/**`、`scripts/**`、`tools/**` 不再豁免（目录豁免清单为空，只减不增；基线路径仍按路径集合放行）。
- JSDoc 类型标注只在把该文件迁移到 `.ts` 时删除；批次 4b 起 `checkJs: false` 期间未迁移 JS 不再被类型检查，也不再为其新增/维护 JSDoc 类型注解；批次 10k 起 `allowJs:false`、全仓 `.ts` JSDoc 类型标签为 0。

### 27.4 冻结期（2026-12-15 已解冻）

- 开始：4.18.0 批次 0 合入；结束：2026-12-15 用户决定解冻（全量 TS 随 4.18.0 于 2026-12-13 发布，观察期内无回滚、无类型相关线上故障）。
- 进度：批次 0–10l 已完成，并随 4.18.0 于 2026-12-13 发布（tag `v4.18.0`）；源目录 0 个 `.js/.mjs/.cjs`（仅根 `eslint.config.js` 与 `web/public/theme-init.js` 两个非业务 JS），JSDoc 类型标签全仓 0。2026-12-15 用户解冻，冻结观察期结束。
- 冻结期内（已结束）禁止：新功能、新页面、新 API、新业务能力、新运行时依赖、无关重构、非必要 schema 变更、UI 改版。
- 冻结期内（已结束）允许：TS 迁移与类型化、测试/文档/门禁/CI 调整、必要 bug 修复与安全修复（最小改动、恢复既有行为）、发布与回滚。
- 冻结期内（已结束）例外只有用户能批准，并在任务产物记录批准来源；新需求登记 backlog（`docs/tech-debt.md` §6）不实现；紧急安全修复单独任务、单独发布、写回滚。解冻后新功能/新页面/新 API/新业务能力按正常流程与风险分级实施，§27.1–§27.3 的构建/启动、tsconfig 与「新代码必须 `.ts`」规则继续有效。
- 迁移规则：先 rename 再补类型；不改行为/文案/契约；每批独立发布、行为等价、可回滚；测试与业务同批迁移，最晚批次 8。批次 10a 已完成后端 strict 收口；批次 10b/10c 已完成 ai-gateway 62 个 `.js → .ts`（62/62 收口），批次 10d 已完成 ai-assistant 8 个 `.js → .ts`（8/8 收口）与 ai-tools 前 21 个 `.ts`，批次 10e 已完成 ai-tools 其余 21 个 `.js → .ts`（42/42 收口），批次 10f 已完成 backup 18 个 `.js → .ts`（18/18 收口），批次 10g 已完成 tvbox 17 + vm-metrics 9 个 `.js → .ts`（17/17、9/9 收口），批次 10h 已完成 monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats/proxy/mcp-server 各 1 个 `.js → .ts`（28/28 收口，`src/modules` 全 TS、`src/**` 递归 0 `.js`）；strict 直接 0 错误，733 受检/523 modules/737 仓库 TS/738 include/738 `--listFiles`/0 传递 JS；`tsconfig.test` 批次 10j 起 `allowJs:false`（3,264 → 0，program 370）；批次 10k 已完成 base strict 家族 8 项统一、backend/build `allowJs:false`、`check-no-new-js` 覆盖 test/scripts/tools 与 CI 显式检查、JSDoc 类型标签全仓 0；批次 10l 已完成 `outboundFetch` 语义 any 宽 seam 清理（迁移终点）；2026-12-22（4.30 体检批 2）删除 mcp-server 兜底常量文件（发版位点 6 → 5）并把 4.30 体检批 1 新增的 b6a/tasks-status-events.ts 并入受检，受检计数现为 733/523 modules/737 仓库 TS/738 include/738 `--listFiles`；上文批次 10h 的 28/28 收口叙述为历史口径，不改写。
- 门禁步骤清单唯一来源是 `scripts/lib/gate-steps.ts`；新增/删除步骤必须同步契约测试，防止静默删除。

---

## 附录 A：提交前自检清单

- [ ] 文件和函数没有超过规模上限
- [ ] 没有新增循环依赖
- [ ] 错误没有被吞掉，用户错误不含内部细节
- [ ] 日志没有密钥/token/隐私
- [ ] 后端没有“启用鉴权”标记（密钥存在即生效）；前端开关只表达密钥生命周期，强制类型不可关闭
- [ ] SQL 参数化，多写操作有事务
- [ ] 新路由有鉴权声明与测试
- [ ] 前端用户数据默认转义，危险 HTML 已白名单清洗；Tab/弹窗可键盘操作
- [ ] 页面有 loading/empty/error/disabled 四态
- [ ] 移动端 390px 无横向溢出，深浅色都检查
- [ ] 密钥/Token 未进入 localStorage、URL、日志或构建产物
- [ ] slug 自动填充与后端规则一致
- [ ] 旧 `public/js`、`public/css`、`app.js`、`stats.js` 已删除且无引用
- [ ] 新功能有测试，bugfix 有回归用例；前端有 Vitest/Playwright 覆盖
- [ ] 新增/修改的每个 `/api/v1` 操作有 AI 暴露评估结论（`config.ai` 声明含风险等级，或 `false` + 理由）；内置 MCP 是否注册工具另按 §26.3 判断
- [ ] 破坏性变更已列「旧 → 新」，数据变更可回滚
- [ ] `npm run lint && npm run format:check && npm run typecheck && npm run typecheck:backend && npm run typecheck:test && npm run typecheck:scripts && npm run build:web && npm run check:size && npm test && npm run test:web && npm run e2e` 通过
