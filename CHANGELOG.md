---
status: current
owner: dev
updated: 2026-12-09
canonical_for: ["changelog"]
supersedes: []
---

# 版本历史

本文件由 README 的版本历史迁出，按版本倒序追加；已发布版本不再改写。当前版本以 `package.json` 为准。

> 以下为历史变更记录；其中的前端文件名指当时版本的静态入口脚本，P8-R1 后已由 `web/` React 源码替代，仅作历史参考。
> 历史条目中的生产域名已脱敏为 `example.com`，版本、日期与变更语义不变。

### 4.18.0（2026-12-10）

全量 TypeScript 迁移批次 0（基建，不迁业务代码）：A/B 构建 spike 后选定 **B（tsc → `dist/`）**，生产与 Docker 改为运行构建产物；建立 tsconfig 分层与 `src/types/` 骨架，工具链支持 `.ts`，新增「禁止新增业务 JS」门禁，并进入全量 TS 完成的冻结期。无运行期行为、公开链接、API/字段/错误体、数据库 schema/迁移 SQL、前端与依赖变化。

- **构建方式（批次 0 定死，不中途更换）**：A（Node 26 type stripping）启动中位数本地 +34.6% / 容器 +19.2%，超 +10% 硬门槛且 enum/namespace/参数属性不可擦除、迁移期需改写 2,905 处说明符，淘汰；B 重复构建逐文件 SHA-256 一致，本地启动 +3.6%、容器 +1.6%，镜像 +1.65%，`gate:dev` 增量约 +1.1 秒，迁移 SQL/public/agent/licenses/Sub-Store/DB CLI 资产齐全，通过全部硬门槛。生产 `npm start` → `node --no-warnings dist/server.js`；开发保留 `npm run start:src` / `npm run dev`（源码直跑）。`npm run build:backend` 先清理 `dist`，`noEmitOnError` 失败即非 0 且不留可启动旧产物，并镜像 `package.json`、`public/`、`licenses/`、迁移 SQL、5 个 DB CLI 与 Sub-Store bundle（若存在）。
- **tsconfig 分层**：新增 `tsconfig.base.json`（nodenext / es2022 / `verbatimModuleSyntax` / `noImplicitAny`）、`tsconfig.build.json`（allowJs、`outDir: dist`、sourceMap、`inlineSources: false`、noEmitOnError）、`tsconfig.test.json`、`tsconfig.scripts.json` 骨架；`tsconfig.backend.json` 改为继承 base，受检集合保持 3 shared 试点 + 22 shared 顶层 + 15 platform + `types/node-sqlite.d.ts`，并新增 4 个 `src/types` 骨架（`--listFiles` 共 45 项）。未开 `strict`，未放宽既有 40 个 JS。
- **类型共享层骨架**：新增 `src/types/contracts.ts`、`db.ts`、`ai.ts`、`mcp.ts`，只含类型与归属说明，无运行期 import/副作用，不被运行代码引用。
- **工具链 `.ts` 支持**：ESLint 解析后端/测试/脚本 `.ts` 并带 Node globals，`no-explicit-any`、`ban-ts-comment` 与本地 `ts-migration/no-jsdoc-types` 为 error（不新增依赖）；Prettier 覆盖 `.ts`；check-size 把 `src/**/*.ts` 归 backend（新文件 400 行/函数 60 行）、`test/**/*.ts` 归 test，dist/tsbuildinfo 不参与；contract registry 支持 `.ts` 入口（`.js` 说明符映射，遇到不可剥离语法明确失败）。
- **禁止新增业务 JS（新门禁）**：`npm run check:no-new-js` 接入 `gate:dev`（contract:check 之后、typecheck:backend 之前）与 `gate:test`；阻断仓库根（含 `server.*`，基线中已有根配置除外）、`src/**`、`web/src/**` 新增 `.js/.jsx/.mjs/.cjs`。判定固定以批次 0 基线 `79df9c73`（4.17.0）为准，不随门禁 base/CI push 事件漂移（push-to-main 不再空转），按基线路径集合 + 文件系统扫描（含 `.gitignore` 隐藏文件与符号链接），rename 为 `.ts` 放行、rename 成新路径 JS 失败，基线不可解析时 fail closed；`test/**`、`scripts/**`、`tools/**` 豁免到批次 8/9。`gate:dev` 新增 `build:backend`，`typecheck:backend` 位置不变。`build-backend.mjs --out` 只允许默认 `dist`、仓库内 `dist` 子目录与系统临时目录子目录，拒绝文件系统根/仓库根/仓库祖先与仓库内非 `dist` 路径，避免递归误删。
- **Docker 多阶段**：新增 backend 构建阶段（共 7 阶段），运行镜像只带 `dist/`（server/src/scripts/package.json）、`dist/public`（含 agent 资产）、`/app/licenses`、生产 `node_modules`、VM 二进制与入口脚本；不含 `src`、`server.js`、测试、源码密钥、devDependencies 或 `tsc`。`SUBSTORE_BUNDLE_PATH` 与 compose 改为 `/app/dist/substore/sub-store.bundle.cjs`；`/app/scripts` 链接到 `dist/scripts` 保持 DB CLI 命令入口；非 root、端口/健康检查/数据挂载/签名 secret 边界不变。Docker CI 增加 dist-only 布局检查与启动容器 `/health` 冒烟。
- **文档与冻结**：`AGENTS.md`、`docs/coding-standards.md`（v3.4 §27）、`docs/architecture.md`、README/README.en、`docs/usage.md`、`docs/tech-debt.md` §6 登记构建/启动方式、新代码必须 `.ts` 的范围与豁免、JSDoc 只在迁移到 TS 时删除、冻结期允许/禁止/例外/backlog 与解冻条件。
- **零运行期变更**：未改 `server.js`、`src/**` 业务逻辑、前端、契约、DB schema/迁移 SQL、环境变量语义与运行时依赖；`contracts/openapi.json` 仅 `info.version` 变化；数据库与 4.17.0 互通，无数据迁移。
- **不兼容变更（旧 → 新）**：生产启动由 `node --no-warnings server.js` → 先 `npm run build:backend` 后 `node --no-warnings dist/server.js`（`npm start`）；镜像内部布局 `src/**`、`server.js`、`public/**`、`substore/**` → `dist/src/**`、`dist/server.js`、`dist/public/**`、`dist/substore/**`（`/app/licenses`、`/app/scripts` 命令入口保留）；开发门禁新增「禁止新增业务 JS」与后端构建步骤；进入全量 TS 冻结期（新功能/新页面/新 API/新业务能力暂停）。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md` 统一为 4.18.0，采集器 `AGENT_VERSION` 同步 4.18.0；`/health` 返回 `{"status":"ok","version":"4.18.0"}`，MCP `serverInfo.version` 同步。
- **回退**：批次 0 可整体 revert 到 4.17.0；若已发布，换回 4.17.0 镜像 + 发布前 `subdeck.db`/`secret.key` 备份，无数据迁移；回滚不使用 4.18.0 生成的 `dist`。
- **批次 1（唯一测试路径 + platform 迁移）**：`npm test` 先执行 `build:backend`，再用 `test/helpers/dist-register.mjs` 把测试对 `src/**` 的运行期 import 映射到 `dist/src/**`；dist 缺失、映射目标缺失、构建失败或未加载 loader 均失败关闭，不回落源码。测试启动的 server/DB CLI 子进程、运行期迁移 SQL 读取、preload（`realtest-preload`/`p2cd-fetch-stub`）与 e2e/ui:check 全部显式走 dist；`e2e:sharded` 在启动 shard 前构建 backend+web。`src/platform` 15 个文件由 `.js` 迁为 `.ts`（真实 TS 类型、JSDoc 类型标签清零、无 `any`/压制指令，strict 口径不变），迁移 SQL 7 个文件字节不变；`typecheck:backend` 受检集合同步为 25 shared JS + 15 platform TS + 4 types 骨架（`--listFiles` 45 项）。静态治理扫描（runtime-deps、node26-sqlite-semantics、outbound-http-unified、b7-legacy-removal、eslint `src/**` 规则）补齐 `.ts`，`check-size` 识别 `.js→.ts` 扩展名 rename（backup/mapping 等存量不被误判为新文件，未新增 size-exempt）。DB CLI 只支持 `dist/scripts/*.mjs`（`npm run db:*` 已改指向；需先 `build:backend`，不自动构建；镜像 `/app/scripts → /app/dist/scripts` 不变）。测试路径修复同时收口 `REPO_DATA_DIR`：dist 布局仍解析真实 `<repo>/data`，并拒绝 `<repo>/dist/data`。
- **批次 1 不兼容变更（旧 → 新）**：`npm run start:src` 删除；`npm run dev` 由源码 watch 改为先 `build:backend` 再运行 `dist/server.js`；测试与 e2e 不再读源码（须先构建）；仓库内 `node scripts/db-*.mjs` 不再是支持入口（改用 `npm run db:*` 或 `node dist/scripts/db-*.mjs`）；`src/platform/*.js` 源文件改为 `.ts`（运行期产物仍为 `dist/**/*.js`）。运行期行为、公开链接、API/字段/错误体、DB schema/迁移 SQL、前端与依赖不变。
- **批次 2（shared 非 ai 25 文件迁 `.ts`）**：`src/shared` 顶层 25 个文件（3 个 4.15.0 试点 + 22 个 4.17.0 wave1）由 `.js` 迁为 `.ts`，补真实 TS 类型并删除 JSDoc 类型标签与补充类型注释（业务/安全/why 注释保留，无 `any`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`）；strict 家族与批次 0/1 一致（`noImplicitAny: true`、`strictNullChecks: false`），`src/shared/ai/**` 37 个 JS 仍排除。`typecheck:backend` 受检集合为 25 shared `.ts` + 15 platform `.ts` + 4 个 `src/types` 骨架 + 本地声明（`--listFiles` 45 项），25 个文件归一化 AST 与迁移前逐文件一致，运行期产物仍为 `dist/src/shared/*.js`，导入说明符保持 `.js`。静态治理（runtime-deps、node26-sqlite-semantics、outbound-http-unified、b7-legacy-removal、function-size-s6-6c、cookie/plugin/s6/b4/b3b/b3c/b5b 扫描与导入图、eslint/format/check-size）同步覆盖 `.ts` 并保留负向断言；`src/shared` 顶层 `.js` 为 0，无兼容转出口。`scripts/release.mjs` 版本位点改为 `agent-version.ts`（strict 仍 7 位点）；采集器构建只读 `dist/src/shared/agent-version.js`（`npm run build:agent` 的正式构建前需先 `npm run build:backend`，`--test` 不需要），Docker `agent` 阶段改为 `COPY --from=backend` 该 dist 文件，不再 COPY 源码；最终镜像仍不含 `.ts`。`AGENTS.md`、`docs/coding-standards.md`、`docs/ai-assistant-mcp.md` 同步计数与路径。无运行期行为、公开链接、API/字段/错误体、数据库 schema/迁移 SQL、前端与依赖变化。
- **批次 2 不兼容变更（旧 → 新）**：`src/shared/*.js`（25 个）→ `src/shared/*.ts`（运行期产物仍为 `dist/src/shared/*.js`，不保留 `.js` 兼容文件/转出口）；`agent-version` 源码路径改为 `.ts`，`scripts/build-agent.mjs` 只从 dist 读取版本且正式构建需先 `npm run build:backend`（不再直接 import 源码），Docker `agent` 阶段构建输入改为 backend 阶段的 dist 产物；静态治理/契约测试的扫描集合与期望路径由 `.js` 改为 `.ts`（断言强度不变）；`src/shared/ai/**` 仍为 JS，后续批次迁移。
- **批次 3a（shared/ai protocol 18 文件迁 `.ts`）**：`src/shared/ai/protocol` 18 个文件（2,577 行）由 `.js` 迁为 `.ts`，补真实 TS 类型（请求/响应/SSE/工具参数/usage/目录/端点/错误体），动态 JSON 入口保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签与补充类型注释（基线 JSDoc 类型标签为 0；rename 后 212 个 TypeScript 基线错误全部消除，212 不是 JSDoc 标签数）；无 `any`/`as any`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`，`as` 0 处、外部输入无非空断言；strict 家族与批次 0/1/2 一致（`noImplicitAny: true`、`strictNullChecks: false`）。`src/types/ai.ts` 按需填充协议行类型（只含类型、以 `import type` 被引用、无运行期 import）。`typecheck:backend` 受检集合扩为 43 shared `.ts`（25 非 ai + 18 protocol）+ 15 platform `.ts` + 4 个 `src/types` 骨架 + 本地声明（`--listFiles` 63），剩余 19 个 `src/shared/ai` `.js`（holidays 4 + pricing 9 + 顶层 6）显式排除；18 文件归一化 AST 与 `d28b0bfe` 逐文件一致（18/18 SAME），`index` 65 个运行期导出不变、18 个 dist 模块逐个 `import()` 成功；导入说明符保持 `.js`，运行期产物仍 `dist/src/shared/ai/protocol/*.js`。静态治理（runtime-deps、node26-sqlite-semantics、outbound-http-unified、b7-legacy-removal、function-size-s6-6c、cookie/plugin/s6、b3b/b3c 导入图、backend-typecheck-pilot、eslint/format/check-size）同步覆盖 protocol 18 个 `.ts` 并保留负向断言；`src/shared/ai/protocol` 递归 `.js` 为 0、无兼容转出口。无运行期行为、公开链接、API/字段/错误体、数据库 schema/迁移 SQL、前端与依赖变化。
- **批次 3a 不兼容变更（旧 → 新）**：`src/shared/ai/protocol/*.js`（18 个）→ `src/shared/ai/protocol/*.ts`（运行期产物仍为 `dist/src/shared/ai/protocol/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 覆盖从 25 shared 顶层扩到 43 shared `.ts`（新增 protocol 18 个；剩余 19 个 ai `.js` 显式排除），仓库 TS 44 → 62、`--listFiles` 45 → 63；静态治理/契约测试的扫描集合、期望路径与导入图断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；3b（holidays + pricing）与 3c（ai 顶层）仍为 JS，另行迁移。
- **批次 3b（shared/ai holidays 4 + pricing 9 迁 `.ts`）**：`src/shared/ai/holidays`（`builtin`/`dates`/`validate`/`index`）与 `src/shared/ai/pricing`（`cost`/`evaluate`/`expression-core`/`expression`/`index`/`lexer`/`parser`/`validate`/`variables`）共 13 个文件（1,837 行）由 `.js` 迁为 `.ts`，补真实 TS 类型（表达式 token/AST、计费配置行、用量行、节假日 parts/calendar 经 `src/types/ai.ts` 以 `import type` 共享），动态 JSON 入口保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签与补充类型注释（基线 JSDoc 类型标签为 0；rename 后 169 个 TypeScript 基线错误全部消除，169 不是 JSDoc 标签数）；无 `any`/`as any`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`，`as` 仅 6 处运行期守卫后的类型收窄（擦除后与迁移前源码一致），外部输入无非空断言；strict 家族与批次 0/1/2/3a 一致（`noImplicitAny: true`、`strictNullChecks: false`）。`typecheck:backend` 受检集合扩为 56 shared `.ts`（25 非 ai + 18 protocol + 4 holidays + 9 pricing）+ 15 platform `.ts` + 4 个 `src/types` 骨架 + 本地声明（`--listFiles` 76），剩余 6 个 `src/shared/ai` 顶层 `.js` 显式排除；13 文件归一化 AST 与 `54f833b5` 逐文件一致（13/13 SAME），`holidays/index` 14、`pricing/index` 26 个运行期导出不变、13 个 dist 模块逐个 `import()` 成功；计费/费用/预算/用量/节假日/表达式纯函数矩阵（544 断言）与定向套件全绿；导入说明符保持 `.js`，运行期产物仍 `dist/src/shared/ai/holidays|pricing/*.js`。静态治理（runtime-deps、node26-sqlite-semantics、outbound-http-unified、b7-legacy-removal、function-size-s6-6c、cookie/plugin/s6、b3b/b3c 导入图、backend-typecheck-pilot、eslint/format/check-size）同步覆盖 13 个 `.ts` 并保留负向断言；`holidays`/`pricing` 递归 `.js` 为 0、无兼容转出口。无运行期行为、公开链接、API/字段/错误体、数据库 schema/迁移 SQL、前端与依赖变化。
- **批次 3b 不兼容变更（旧 → 新）**：`src/shared/ai/holidays/*.js`（4 个）与 `src/shared/ai/pricing/*.js`（9 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/shared/ai/holidays|pricing/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 覆盖从 43 shared `.ts` 扩到 56 shared `.ts`（新增 holidays 4 + pricing 9），仓库 TS 62 → 75、`--listFiles` 63 → 76，剩余 6 个 ai 顶层 `.js` 显式排除；静态治理/契约测试的扫描集合、期望路径、导入图与 13 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；3c（ai 顶层 6 文件）仍为 JS，另行迁移。
- **批次 3c（shared/ai 顶层 6 文件迁 `.ts`）**：`src/shared/ai` 顶层 `aggregate-targets`/`billable-request`/`budget-config`/`budget-forecast`/`model-pricing`/`models` 共 6 个文件（1,372 行）由 `.js` 迁为 `.ts`，补真实 TS 类型（模型行/端点/pricing 12 键/预算值/聚合目标/计费请求行经 `src/types/ai.ts` 以 `import type` 共享），动态 JSON 入口保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签与补充类型注释（JSDoc 类型标签 9 → 0；rename 后 202 个 TypeScript 基线错误全部消除，202 不是 JSDoc 标签数）；无 `any`/`as any`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`，`as` 仅 14 处运行期守卫/`Array.isArray` 之后的类型层收窄（擦除后与迁移前源码逐节点一致），外部输入无非空断言；strict 家族与批次 0/1/2/3a/3b 一致（`noImplicitAny: true`、`strictNullChecks: false`）。`typecheck:backend` 受检集合扩为 62 shared `.ts`（25 非 ai + 18 protocol + 4 holidays + 9 pricing + 6 ai 顶层）+ 15 platform `.ts` + 4 个 `src/types` 骨架 + 本地声明（`--listFiles` 82），ai 排除清单为空；`src/shared` 62/62 全部 `.ts`、递归 0 个 `.js`。6 文件归一化 AST 与 `de6d4e59` 逐文件一致（6/6 SAME），运行期导出不变（`models` 34、`budget-config` 27、`aggregate-targets` 20、`model-pricing` 5、`billable-request` 1、`budget-forecast` 1；`models` 4 个再导出与 `model-pricing` 为同一运行期绑定），`AI_ROW_PRICING_KEYS` 12 键顺序与 `Object.freeze`、`DEFAULT_AI_BUDGET` 键顺序与冻结均不变；模型/预算/聚合/计费谓词纯函数矩阵（3,418 断言）与定向套件全绿；导入说明符保持 `.js`，运行期产物仍 `dist/src/shared/ai/*.js`。静态治理（runtime-deps、node26-sqlite-semantics、outbound-http-unified、b7-legacy-removal、function-size-s6-6c、cookie/plugin/s6、b3b/b3c 导入图、backend-typecheck-pilot、eslint/format/check-size）同步覆盖 6 个 `.ts` 并保留负向断言。无运行期行为、公开链接、API/字段/错误体、数据库 schema/迁移 SQL、前端与依赖变化。
- **批次 3c 不兼容变更（旧 → 新）**：`src/shared/ai/*.js`（顶层 6 个：`aggregate-targets`/`billable-request`/`budget-config`/`budget-forecast`/`model-pricing`/`models`）→ 同路径 `.ts`（运行期产物仍为 `dist/src/shared/ai/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 覆盖从 56 shared `.ts` 扩到 62 shared `.ts`（新增 ai 顶层 6），仓库 TS 75 → 81、`--listFiles` 76 → 82，ai 排除清单清空；`src/shared` 62/62 全部 `.ts`、递归 `.js` 为 0；静态治理/契约测试的扫描集合、期望路径、导入图与 6 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）。
- **批次 4a（modules auth 10 + settings 9 + audit-detail 6 迁 `.ts`）**：`src/modules/auth/core`（`attempts`/`sessions`/`session-store`/`totp`/`two-factor`/`service`）、`src/modules/auth/pat`（`format`/`repository`/`service`/`policy`）、`src/modules/settings`（`core/shared-deps`/`core/parse`/`core/read-service`/`core/service`/`core/constants`/`core/read-helpers`/`core/validate-update`/`update/update`/`pricing-service`）、`src/modules/audit-detail/core`（`sanitize`/`push`/`detail-builder`/`settings-only`/`settings`/`constants`）共 25 个文件（3,300 行）由 `.js` 迁为 `.ts`，补真实 TS 类型，动态输入（Cookie token、登录体、2FA 挑战/恢复码、PAT 输入、设置 PUT body/DB/env、pricing 表达式、审计 changes/content/extra）保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签（1 → 0）；无 `any`/`as any`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`，`as` 仅用于既有运行期守卫/`Array.isArray`/SQL 行形状之后的类型层收窄并逐条登记，外部输入无非空断言；strict 家族与批次 0–3c 一致（`noImplicitAny: true`、`strictNullChecks: false`）。4 个传递进入 program 的 `src/infra/*.js`（`passwords`/`errors`/`public-url`/`client-ip`）只补 JSDoc 类型、不 rename、不改运行期。`typecheck:backend` 受检集合扩为 62 shared `.ts` + 15 platform `.ts` + 25 modules `.ts` = **102 个受检 TS**，+4 个 `src/types` 骨架 = **106 个仓库 TS**，`--listFiles` **111**（含 4 个传递 infra JS），modules 排除清单为空；auth/settings/audit-detail 递归 25/25 `.ts`、0 个 `.js`。25 文件归一化 AST 与 `5ebaecb4` 一致（24/25 SAME；`detail-builder` 仅 3 处 `let`→`const`，为 TS `prefer-const` 强制且 base 中同样从未重赋值，已登记），运行期导出与常量/`Object.freeze`/`settings-only` import 时装配顺序不变，认证/2FA/PAT/CSRF/权限/设置/审计定向套件与全量测试全绿；导入说明符保持 `.js`，运行期产物仍 `dist/src/modules/**/*.js`。静态治理（backend-typecheck-pilot、b7-legacy-removal、layer-check、fastify-b2-boundary/b2-baseline-schema/b3a-isolation、runtime-deps、node26-sqlite-semantics、outbound-http-unified、function-size、cookie/plugin/s6、disable-comments、check-size）同步覆盖 25 个 `.ts` 并保留负向断言。无运行期行为、公开链接、API/字段/错误体、Cookie/2FA/PAT/CSRF/权限/设置默认与校验、审计脱敏、数据库 schema/迁移 SQL、前端与依赖变化。
- **批次 4a 不兼容变更（旧 → 新）**：`src/modules/auth/**/*.js`（10 个）、`src/modules/settings/**/*.js`（9 个）、`src/modules/audit-detail/core/*.js`（6 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/**/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 覆盖从 62 shared + 15 platform 扩到 +25 modules = 102 受检 TS，仓库 TS 81 → 106、include 82 → 107、`--listFiles` 82 → 111（4 个传递 `src/infra/*.js` 显式登记、不进 include）；静态治理/契约测试的扫描集合、期望路径、owner/walker 白名单与 25 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 auth/settings/audit-detail 不再以 JS/JSDoc 类型双轨维护。
- **批次 4b（modules logs 13 + profile 14 迁 `.ts`，typecheck 切 TS-only）**：`src/modules/logs`（`audit-export`、`audit/{insert,service}`、`queries/{access-query,audit-query,filters,service}`、`traffic-stats/{ai-aggregates,ai-channels,ai-queries,service,sql,window}`）与 `src/modules/profile`（`constants`、`interval`、`service`、`content/{core,format,groups,render,sources}`、`normalize/{core,cycles,entries,groups,parse,settings}`）共 27 个文件（3,254 行）由 `.js` 迁为 `.ts`，补真实 TS 类型；HTTP query、DB 行、审计 detail JSON、整包 config/previous 与条目/设置/final、deps 返回行、baseUrl/token/slug/accessToken 一律 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签（4 → 0）；无 `any`/`as any`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`，`as` 仅 44 处用于既有守卫/SQL 行形状/动态 JSON 收窄并逐条附理由，外部输入无非空断言；strict 家族与批次 0–4a 一致（`noImplicitAny: true`、`strictNullChecks: false`）。按 06-decision-01 把 `tsconfig.backend.json` 切为 **`checkJs:false` + `allowJs:true`**：typecheck 只检查已迁移 `.ts`，未迁移 JS 只作为模块依赖载入 program、不被检查，也不再为传递 JS 补注解（4a 的 4 个 infra JSDoc 保留但不作为 checkJs 依赖；批次 5–9 同口径，批次 10 `allowJs:false` + strict 收口）。受检集合扩为 62 shared + 15 platform + 52 modules = **129 个受检 TS**，+4 个 `src/types` 骨架 = **133 个仓库 TS**，include **134**，`--listFiles` **159**（含 25 个传递加载 JS：7 infra + 18 modules，显式登记、不检查）；logs 13/13、profile 14/14 递归 0 个 `.js`。27 文件归一化 AST 与 `3a6d7821` 逐文件一致（27/27 SAME），运行期导出名/值/顺序不变（137 项检查 0 失败）；日志查询/分页/筛选/脱敏/裁剪/CSV 导出/AI 统计口径与公开 profile YAML/链接/token 掩码/ETag/旧后缀 404/provider 路径行为等价；导入说明符保持 `.js`，运行期产物仍 `dist/src/modules/**/*.js`。静态治理（backend-typecheck-pilot、b7-legacy-removal、fastify-b2-boundary、b3a-isolation、b5a-isolation、runtime-deps、node26-sqlite-semantics、outbound-http-unified、function-size、cookie/plugin/s6、disable-comments、check-size、import-cycles/layer-check）同步覆盖 27 个 `.ts` 并保留负向断言；pilot 锁 129/134/159、checkJs:false 反证与 25 个传递加载 JS 清单。无运行期行为、公开链接、API/字段/错误体、日志/审计脱敏与导出、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 4b 不兼容变更（旧 → 新）**：`src/modules/logs/**/*.js`（13 个）与 `src/modules/profile/**/*.js`（14 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/**/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 从 `checkJs:true`（JSDoc 双轨、传递 JS 也检查）切为 TS-only `checkJs:false`（未迁移 JS 只载入不检查；批次 10 再 `allowJs:false` + strict），覆盖从 102 受检扩到 129 受检 TS、仓库 TS 106 → 133、include 107 → 134、`--listFiles` 111 → 159（25 个传递加载 JS 7 infra + 18 modules 显式登记）；静态治理/契约测试的扫描集合、期望路径、walker/白名单/导入图与 27 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 logs/profile 不再以 JS/JSDoc 类型双轨维护，后续批次不再为传递 JS 补 JSDoc。
- **批次 4c（modules holidays 14 文件迁 `.ts`，modules 基础域收口）**：`src/modules/holidays` 全部 14 个文件（`constants`、`core/{shared-deps,service}`、`calendar`、`calendar-service`、`describe`、`remote-config`、`parse/index`、`fetch/{index,state,document}`、`window/{index,snapshot,refresh}`，2,001 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（fetch 结果/文档记录/缓存行/拉取状态/远程配置/日历视图/刷新结果由实现处单一定义，跨文件 `import type` 以 `.js` 说明符引用；覆盖值经 `ReturnType<typeof validateHolidayOverrides>` 复用 shared 单一定义）；动态输入（`getSetting` 原文、覆盖 `rawText`、`holiday_cache`/`holiday_fetch_state` 行、来源响应文本与 `JSON.parse` 结果、CN/Timor 文档字段、`fetchImpl`/`assertSafeUrl`/`truncateText` 注入、HTTP `enabled`/`refreshHours`/`year`）保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签（基线 0 → 0；补充类型注释 0）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`，`as` 仅 17 处（SQL 行形状 5 处、`JSON.parse`/object 守卫后的 `Record<string, unknown>` 收窄 6 处、循环必产出的失败结果 1 处、`Number.isInteger` 后的 `number` 收窄 3 处、ctx 工厂形状 1 处、prepareRefresh 既有数组/对象双形状 1 处），擦除后与迁移前源码逐节点一致；外部输入无非空断言；strict 家族与批次 0–4b 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。TS1016（`checkSourceUrl` 默认参数后接必填 `deps`）用类型层「deps 可选」适配，运行期参数顺序/默认值/缺参行为不变。受检集合扩为 62 shared + 15 platform + 66 modules = **143 个受检 TS**，+4 个 `src/types` 骨架 = **147 个仓库 TS**，include **148**，`--listFiles` **173**（仍为 25 个传递加载 JS：7 infra + 18 modules，无新增闭包）；`src/modules/holidays` 14/14 `.ts`、递归 0 个 `.js`，modules 基础域（auth/settings/audit-detail/logs/profile/holidays）66/66 全 `.ts`。14 文件归一化 AST 与 `e69ff897` 逐文件一致（14/14 SAME，无 `let→const`），运行期导出名/值/顺序、常量值、对象属性顺序与顶层装配顺序不变；`/tmp` base-dist vs 本批 dist 直接矩阵（覆盖/日历/来源拉取/刷新/自动 tick/解析/描述/导出面/常量）逐字节一致；覆盖/日历/来源/刷新定向套件与全量测试全绿；来源拉取安全语义（先 `assertSafeUrl` 再固定 host 白名单、仅 https/无 userinfo/端口、主备 host、逐跳 manual/GET 重新校验、≤3 次、10s 单跳/30s 总截止覆盖正文、content-length + 流式双重上限 64KiB/1MiB、304 仅同 source、404 `not_published`、失败仅 code+host、统一出站固定 IP）不变；导出说明符保持 `.js`，运行期产物仍 `dist/src/modules/holidays/**/*.js`。静态治理（backend-typecheck-pilot、b7-legacy-removal、b2-boundary、b3a-isolation、layer-check owner `core/shared-deps.ts`、runtime-deps、node26-sqlite-semantics、outbound-http-unified 的 `fetch/document.ts`、function-size、cookie/plugin/s6、disable-comments、check-size 14 对 rename）同步覆盖 14 个 `.ts` 并保留负向断言。无运行期行为、公开链接、API/字段/错误体、节假日端点与覆盖/日历/来源/刷新/缓存语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 4c 不兼容变更（旧 → 新）**：`src/modules/holidays/**/*.js`（14 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/holidays/**/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 覆盖从 129 受检扩到 **143 受检 TS**（modules 52 → 66），仓库 TS 133 → **147**、include 134 → **148**、`--listFiles` 159 → **173**（25 个传递加载 JS 清单不变）；`backend-typecheck-pilot` 锁 62/0/62/143/173，`b7-legacy-removal` 断言 holidays 14 个旧 `.js` 路径不存在，`layer-check` 的 holidays 三个私有目录 owner 改为 `core/shared-deps.ts`，静态治理/契约测试的扫描集合、期望路径与 14 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 holidays 不再以 JS/JSDoc 类型双轨维护，modules 基础域全部 `.ts`。
- **批次 5a（modules b4 20 文件迁 `.ts`，资源/监控域）**：`src/modules/b4` 全部 20 个文件（`agent/assets`、`common/{crypto,errors,settings}`、`hosts/{series,service,store,token}`、`install-links/store`、`maintenance/{service,store}`、`metrics/service`、`monitors/{service,store}`、`report/{service,upgrade}`、`status-events/{service,store}`、`status-page/{service,store}`，3,540 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（主机行/采样/升级结果/监控行/事件/维护窗口/状态页设置与公开行等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用）；动态输入（公开上报的 headers/流/`JSON.parse`/Bearer `hk_`/载荷字段、主机创建/更新/删除与 `confirmName`、安装基地址与短链 id、采集器 `roots/version/fileName/arch` 与文件 stat/hash/签名、监控 create/update 与 `enabled/confirmTargetChange`、状态页 `enabled/tokenRequired`、维护/事件 input 与 `confirmTitle`、指标 query、10 张表 DB 行与 JSON 列、settings 与密文 payload、注入的 clock/limiter/tokens/store/crypto/dnsLookup/pingCapability）保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签（2 → 0；`agent/assets` 的根优先级 why 保留为普通注释）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 仅 32 处（SQL/聚合行形状 29、未迁移 `HttpError.extra` 1、动态列值 1、settings 值 1）逐条登记，擦除后与迁移前源码逐节点一致；strict 家族与批次 0–4c 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。20 文件归一化 AST 与 `22459f93` 逐文件一致（20/20 SAME，仅忽略注释/JSDoc、位置、冗余括号与尾逗号）；20 个 dist 模块 `import()` 成功、运行期导出名/常量/`Object.freeze`/对象属性顺序与 base 逐项一致（139 项检查 0 失败）；`/tmp` base-dist vs 本批 dist 直接矩阵 12 组（错误工厂/加密设置/主机视图纯函数/安装短链/维护/事件/状态页/监控存取/主机 token 与安装产物/采集器资产/上报顺序与升级指令/指标）逐例一致；14 个 `fastify-b4-*` 套件（163）+ `b4-host-alert-config`（9）+ 相关 b6a 套件共 **245 tests / 245 pass / 0 fail**。静态治理同步：pilot 锁 62/0/62/**163**、include **168**、`--listFiles` **207**（**39** 个传递加载 JS：原 25 + monitor-hosts 4 + monitor-services 5 + vm-metrics 5），modules 86/86、b4 20/20、排除 0；`b7-legacy-removal` 断言 b4 20 个旧 `.js` 路径不存在；`fastify-b2-boundary` 86；`fastify-b3a-isolation` 纳入 10 个 b4 服务入口 `.ts`；`fastify-b4-data` 读取 `report/upgrade.ts`；runtime-deps 按文件登记 `agent/assets`（crypto/fs/path）、`hosts/service`（fs）、`status-page/service`（crypto），其余只允许相对 import；sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 86；`check-size` 识别 20 对 `.js→.ts` rename（0 失败、0 豁免），`createMetricsServices` 保持 60 行上限。`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 163 受检/167 仓库 TS/include 168/`--listFiles` 207。无运行期行为、公开链接、API/字段/错误体、主机 token/安装命令/短链/采集器资产/上报/监控/维护/事件/指标/状态页语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5a 不兼容变更（旧 → 新）**：`src/modules/b4/**/*.js`（20 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b4/**/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 覆盖从 143 受检扩到 **163 受检 TS**（modules 66 → 86：新增 b4 20），仓库 TS 147 → **167**、include 148 → **168**、`--listFiles` 173 → **207**（新增 14 个传递加载 JS：`monitor-hosts` 4 + `monitor-services` 5 + `vm-metrics` 5，仅载入不检查、不补注解、不 rename）；`backend-typecheck-pilot` 锁 62/0/62/163/207 与 39 个传递 JS；`b7-legacy-removal` 断言 b4 20 个旧 `.js` 路径不存在；`fastify-b2-boundary` 66 → 86；`fastify-b3a-isolation` 新增 10 个 b4 服务入口 `.ts`；`fastify-b4-data` 的升级源读取 `report/upgrade.ts`；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 66 → 86，`fastify-runtime-deps` 的 node 内置按 b4 文件登记；静态治理/契约测试的扫描集合、期望路径与 20 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 b4 不再以 JS/JSDoc 类型双轨维护，modules 资源/监控域 86/86 全部 `.ts`。
- **批次 5b（b3b notifications 10 + subscriptions 6 + 顶层 8 迁 `.ts`）**：`src/modules/b3b` 的 24 个文件（notifications：`service`/`channels`/`repository`/`delivery`/`delivery/{deliver,errors,request,timing}`/`normalize/{index,readers}`；subscriptions：`service`/`repository`/`input`/`links`/`engine`/`views`；顶层：`crypto`/`etag`/`pagination`/`service`/`settings`/`subscription-id`/`substore-client`/`text`，2,891 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（渠道行/渠道输入/归一化依赖/投递依赖与结果/请求构造/定时器状态、订阅输入与上游记录/链接格式与选项/引擎与仓储、加密适配/ETag/分页/设置/订阅 ID 等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用；`UpstreamRecord`/`SubstoreClient` 在 `substore-client.ts` 单一定义）；动态输入（HTTP body、渠道配置与解密 payload、投递 fetch/SMTP 结果、Sub-Store 上游 `JSON.parse`、DB 行与 JSON 列、注入 crypto/clock/fetchImpl/lookup/onMembersRemoved）保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签（基线 0 → 0，补充类型注释 0，业务/安全/why 注释删除 0）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 仅 18 处（SQL 行形状 16：notifications/repository 4 + subscriptions/repository 11 + settings 1；JS seam 参数形状 2：`assertSafeUrl` 的 `lookup` 选项，因 `checkJs:false` 的 JS 推断只含 `allowPrivate`），逐条登记、擦除后与迁移前源码逐节点一致；strict 家族与批次 0–5a 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。24 文件归一化 AST 与 `798c943b` 逐文件一致（24/24 SAME，仅忽略注释/位置/冗余括号/尾逗号/类型断言）；24 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/`Object.freeze`/对象属性顺序与 base 逐项一致（229 项检查 0 失败）；`/tmp` base-dist vs 本批 dist 直接矩阵 585 项（渠道常量/事件解析/掩码/视图与审计/readers/归一化 10×4/错误映射与分类/timing/请求构造与签名/投递 200/4xx/5xx/301-302-307/跨源/64KB/超时/重定向上限/私网 Webhook/无效 URL、订阅输入与 token 16–128/格式 14 种与别名/链接路径与 token 编码/隐藏链接创建复用回滚/视图与排序过滤/引擎 3 场景/仓储状态 token 隐藏链接引用缓存删除级联/加密/ETag/分页/设置/订阅 ID/文本）逐例一致；`fastify-b3b-notifications`、`fastify-b3b-subscriptions`、`notifications-*`、`pat-redact`、`public-subscriptions-contract`、`subscription-*`、b6a 通知套件、`fastify-b3b-contract`、`fastify-b3b-injection` 等定向 **271 tests / 271 pass / 0 fail**。静态治理同步：pilot 锁 62/0/62/**187**、include **192**、`--listFiles` **252**（**60** 个传递加载 JS：原 39 + 本批按 `tsc` 实际新增 21——b3b resources 13 + legado 5 + notifications delivery 2 + proxy 1，仅载入不检查、不补注解、不 rename），modules 110/110、B3B 24/24、排除 0；`b7-legacy-removal` 断言 b3b 24 个旧 `.js` 路径不存在、notifications 10/subscriptions 6 子目录 0 `.js`、顶层 8 `.ts`（不对 b3b 整目录断言，aggregates/resources 仍 JS）；`fastify-b2-boundary` 86 → 110；`fastify-b3a-isolation` 纳入 24 个 b3b 服务入口 `.ts`；`fastify-b3b-data-boundary` 断言 24 个 `.ts` 在导入图中可达；`b7-ssrf-core` 改读 `notifications/delivery/deliver.ts`；runtime-deps 按文件登记 `crypto.ts`/`subscription-id.ts`/`delivery/request.ts`（`node:crypto`）与 `subscriptions/input.ts`（`node:net`，per-file 白名单，未登记文件仍报错），`process.env` 仅 `substore-client.ts`；sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 110；`check-size` 识别 24 对 `.js→.ts` rename（0 失败、0 豁免），`deliverOnceWithDeps` 58、`resolveRedirectHop` 60 行。`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 187 受检/191 仓库 TS/include 192/`--listFiles` 252（60 个传递加载 JS），`docs/tech-debt.md` 的 b3b 现行路径同步 `.ts`。无运行期行为、公开链接、API/字段/错误体、通知渠道与投递/错误分类/脱敏、订阅 ID/名称不可改/token 隐藏链接/格式/公开链接、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5b 不兼容变更（旧 → 新）**：`src/modules/b3b/notifications/*.js`（10 个）、`src/modules/b3b/subscriptions/*.js`（6 个）、`src/modules/b3b/*.js`（顶层 8 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b3b/**/*.js`，不保留 `.js` 兼容文件/转出口；`b3b/aggregates/**`、`b3b/resources/**` 仍为 `.js`，留给 5c–5f）；`typecheck:backend` 覆盖从 163 受检扩到 **187 受检 TS**（modules 86 → 110：新增 b3b 24），仓库 TS 167 → **191**、include 168 → **192**、`--listFiles` 207 → **252**（按 `tsc --listFiles` 实际新增 21 个传递加载 JS：b3b resources 13 + legado 5 + notifications delivery 2 + proxy 1，仅载入不检查、不补注解、不 rename）；`backend-typecheck-pilot` 锁 62/0/62/187/252 与 60 个传递 JS；`b7-legacy-removal` 断言 b3b 24 个旧 `.js` 路径不存在（只断言本批文件/子目录，不对部分迁移的 b3b 整目录断言 0 JS）；`fastify-b2-boundary` 86 → 110；`fastify-b3a-isolation` 新增 24 个 b3b 服务入口 `.ts`；`fastify-b3b-data-boundary` 新增 24 个 `.ts` 可达断言；`b7-ssrf-core` 的源码读取路径由 `deliver.js` 改 `deliver.ts`；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 86 → 110，runtime-deps 的 `node:*` 改为逐文件白名单（`subscriptions/input.ts` 放行 `node:net`，未登记文件仍报错）；静态治理/契约测试的扫描集合、期望路径与 24 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 b3b 通知/订阅/顶层不再以 JS/JSDoc 类型双轨维护，b3b 剩余 aggregates/resources 后续批次迁移。
- **批次 5c（b3b aggregates 顶层 13 + access-keys 6 + config-build 6 迁 `.ts`）**：`src/modules/b3b/aggregates` 的 25 个文件（顶层 `bind`/`content`/`gateway`/`links`/`normalize`/`preview`/`repository-data`/`repository`/`service-mutations`/`service-profile`/`service`/`versions`/`views`；`access-keys` 6；`config-build` 6，4,550 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（聚合行/写入值/CAS 结果、隐藏链接与版本/缓存行、预算与用量行、资源配置行与视图、访问密钥行/配额/视图、链接格式表与选项、Sub-Store 网关集合/代理记录、config-build 生成/预览/文件/规则/集合 deps 等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；动态输入（聚合 create/update/preview/link 的 query/input/expectedRevision、访问密钥 create/update/rotate 的 input 与 aggregateId/keyId/enabled/baseUrl、链接 aggregate/baseUrl/format/3 个布尔选项、profile 版本 from/to/versionId、AI 预算 input/usage 行、Sub-Store 列表项/请求文本/`JSON.parse`、OPML feeds、DB 行与 JSON 列、注入 db/crypto/clock/substore/quotaState/notificationDelivery）保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签（2 → 0；`access-keys/auth` 的 `resolve` 两行），补充类型注释 0，业务/安全/why 注释删除 0；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 仅 36 处（SQL 行形状 31：`access-keys/repository` 10 + `repository-data` 18 + `repository` 3；checkJs:false JS seam 返回/参数形状 4：`bind` 映射类型 1、`rules-content-core` 既有额外 deps 参数 1、`preview` tvbox JSDoc 返回/参数 2；`service` node-stats JSDoc 参数 1），逐条登记、擦除后与迁移前源码逐节点一致；strict 家族与批次 0–5b 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。25 文件归一化 AST 与 `f3a2a2e0` 逐文件一致（25/25 SAME，仅忽略注释/位置/冗余括号/尾逗号/类型断言）；25 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/`Object.freeze`/对象属性顺序与 base 逐项一致（42 项检查 0 失败）；`/tmp` base-dist vs 本批 dist 直接矩阵 319 项（links 14 格式/别名/选项/路径/token/下载名、access-keys model 校验/掩码/配额/视图、auth 凭据顺序/迁移标记/旧列回退/全停用/解密失败/DB 错误、support 加密/摘要/链接/审计/默认行、主表 insert/CAS/预算/config/删除、隐藏链接/订阅状态/版本/缓存、access-keys 仓储与 CRUD/轮换/启停/删除/默认密钥/迁移幂等/旧字段同步、normalize 白名单/422、views 名称去重/视图白名单、versions record/list/diff/cleanup、config-build YAML/集合/生成/文件 OPML+raw/规则/预览分发、gateway 集合创建 409 回退/删除 404/代理文本与 JSON/502 重试、bind、预算/启停/缓存）逐例一致；`fastify-b3b-aggregates`、`fastify-b3b-aggregate-links`、`aggregate-access-keys`、`aggregate-access-key-migration`、`public-access-keys-http`、`access-key-logs`、`aggregate-provider-paths`、`file-aggregate*`、`b6a-aggregate-expiry-notify`、`public-subscriptions-contract`、`fastify-b3b-contract`、`fastify-b3b-injection` 定向 **116 tests / 116 pass / 0 fail**。静态治理同步：pilot 锁 62/0/62/**212**、include **217**、`--listFiles` **306**（**89** 个传递加载 JS：原 60 + 按 `tsc --listFiles` 实际新增 29——aggregates normalize 11 + stats 3 + node-stats 12 + tvbox-index 3，仅载入不检查、不补注解、不 rename），modules 135/135、B3B 49/49、排除 0；`b7-legacy-removal` 断言 aggregates 25 个旧 `.js` 路径不存在、顶层 13 `.ts`/0 `.js`、access-keys 6/config-build 6 子目录 0 `.js`（不对 aggregates 整目录递归断言，子目录仍 JS）；`fastify-b2-boundary` 110 → 135；`fastify-b3a-isolation` 纳入 25 个 aggregates 服务入口 `.ts`；`fastify-b3b-data-boundary` 断言 49 个 `.ts` 在导入图中可达；runtime-deps 按文件登记 `aggregates/access-keys/auth.ts`/`aggregates/content.ts`/`aggregates/normalize.ts`（`node:crypto`，per-file 白名单，未登记文件仍报错）；sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 135；`check-size` 识别 25 对 `.js→.ts` rename（0 失败、0 豁免），`service.ts` 585 行、`createRuntime`/`update` 60 行、`access-keys/service.ts` 424 行、`createKey` ≤60。`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 212 受检/216 仓库 TS/include 217/`--listFiles` 306（89 个传递加载 JS），`docs/tech-debt.md`/`docs/subscription-content-fallback.md` 与 `docs/coding-standards.md` §12 的 aggregates 现行路径同步 `.ts`。无运行期行为、公开链接、管理/公开 API、聚合/访问密钥/链接/配置构建/公开订阅语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5c 不兼容变更（旧 → 新）**：`src/modules/b3b/aggregates/*.js`（顶层 13 个）、`src/modules/b3b/aggregates/access-keys/*.js`（6 个）、`src/modules/b3b/aggregates/config-build/*.js`（6 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b3b/aggregates/**/*.js`，不保留 `.js` 兼容文件/转出口；`aggregates/normalize|stats|node-stats|tvbox-index/**` 与 `b3b/resources/**` 仍为 `.js`，留给 5d–5f）；`typecheck:backend` 覆盖从 187 受检扩到 **212 受检 TS**（modules 110 → 135：新增 aggregates 25），仓库 TS 191 → **216**、include 192 → **217**、`--listFiles` 252 → **306**（按 `tsc --listFiles` 实际新增 29 个传递加载 JS：aggregates normalize 11 + stats 3 + node-stats 12 + tvbox-index 3，仅载入不检查、不补注解、不 rename）；`backend-typecheck-pilot` 锁 62/0/62/212/306 与 89 个传递 JS；`b7-legacy-removal` 断言 aggregates 25 个旧 `.js` 路径不存在（只断言本批 25 个文件、顶层 13/access-keys 6/config-build 6，不对部分迁移的 aggregates 整目录断言 0 JS）；`fastify-b2-boundary` 110 → 135；`fastify-b3a-isolation` 新增 25 个 aggregates 服务入口 `.ts`；`fastify-b3b-data-boundary` 新增 25 个 `.ts` 可达断言（49 个 b3b `.ts`）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 110 → 135，runtime-deps 新增 3 个 `node:crypto` 逐文件登记；静态治理/契约测试的扫描集合、期望路径与 25 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 aggregates 顶层/access-keys/config-build 不再以 JS/JSDoc 类型双轨维护，aggregates 其余子目录与 resources 后续批次迁移。
- **批次 5d（b3b aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3 迁 `.ts`，aggregates 收口）**：`src/modules/b3b/aggregates` 的 29 个文件（`node-stats`：`decision`/`parse-singbox`/`parse-yaml`/`parser`/`payload`/`record`/`regions`/`repository`/`sequence`/`service`/`summarize`/`view`；`normalize`：`ai-weights`/`ai`/`book-source`/`common`/`constants`/`core`/`file`/`profile`/`rules`/`substore`/`tvbox`；`stats`：`formats`/`rows`/`stats`；`tvbox-index`：`build`/`entries`/`resources`，3,400 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（节点统计点/仓储行/调度上下文、归一化输入/既有聚合/各 kind 配置、AI 权重、聚合统计 deps/资源行、TVBox 规格/索引 ctx/资源/条目等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；动态输入（`schedule` 的 aggregate/formatId/body/partial、YAML/sing-box 正文与解析结果、节点对象/计数表、序列/判定/记录/视图、DB 行与 JSON 列、`normalizeAggregateWithDeps` 的 input/existing/deps 与 7 kind config/options/nodeDrop/targets/modelIds/weights/budget、`mapRowToAggregate` 行与 JSON 列、`aggregateStats` 资源行、`buildTvboxIndex` 的 spec/资源 content/urls/sources/publicBaseUrl/aggregate）保留 `unknown`/明确行类型 + 原有运行期守卫，删除 JSDoc 类型标签（1 → 0；`tvbox-index/build` 的 `@returns` 结构注解改为显式 `TvboxIndexResult`/`TvboxIndexDeps` TS 类型），补充类型注释 0，业务/安全/why 注释删除 0（注释多重集 removed=1/added=1，均类型型）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 仅 7 处 SQL 行形状（全在 `node-stats/repository` 的 `db.prepare().get/all`），逐条登记、擦除后与迁移前源码逐节点一致；`NodeStatsParseError` 的 `name`/`code` 用 `declare` 声明（dist 无 emit 类字段，实例自有键仍为 name/code，`instanceof` 不变）；strict 家族与批次 0–5c 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。29 文件归一化 AST 与 `1573863e` 一致（**28/29 SAME**；唯一差异为 `parse-yaml` 的 1 处局部 `let→const`，base 从未重赋值、`prefer-const` 强制，已登记），5c 消费方 `normalize.ts`/`preview.ts`/`service.ts`/`views.ts` 与 `profile/constants.ts` 的纯类型适配 dist AST 全 **SAME**；29 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/`Object.freeze`（8 处）/对象属性顺序与 base 逐项一致（254 项检查 0 失败）；`/tmp` base-dist vs 本批 dist 直接矩阵 207 项（YAML 7 支持+13 不支持项、sing-box 10 样本、parser 超时/aborted、摘要/地区/身份/上限、序列、判定全条件、payload 脱敏截断、记录 touch/insert/prune/通知/冷却/失败降级、视图、仓储 SQL/retention/epoch/notified、7 kind 归一化 39 用例、AI 权重 12 值与 warning、stats rows/14 格式表/aggregateStats 10 用例、tvbox-index 9 规格+单仓/相对 base/无 resolver）逐例一致；7 个 `subscription-node-stats-*` + 8 个聚合/统计/索引套件定向 **157 tests / 157 pass / 0 fail**。静态治理同步：pilot 锁 62/0/62/**241**、include **246**、`--listFiles` **306**（**60** 个传递加载 JS：7 infra + 53 modules；29 个文件移出 `TRANSITIVE_MODULE_JS`），modules **164**、B3B **78**、排除 0；`b7-legacy-removal` 断言 29 个旧 `.js` 路径不存在、`aggregates/**` 递归 **54 `.ts`/0 `.js`**、`resources/**` 仍 JS 零 diff；`fastify-b2-boundary` 135 → **164**；`fastify-b3a-isolation` 追加 29 个服务入口 `.ts`；`fastify-b3b-data-boundary` 断言 **78** 个 `.ts` 可达；runtime-deps 按文件新增 `aggregates/node-stats/sequence.ts → node:crypto`（其余 28 个只允许相对 import）；sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 135 → **164**；`check-size` 识别 **29 对** `.js→.ts` rename（48 文件 0 失败 0 豁免），函数 ≤60（`createNodeStatsService` 60）、`parse-yaml.ts` 459/600。`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 241 受检/245 仓库 TS/include 246/`--listFiles` 306（60 个传递加载 JS）。无运行期行为、公开链接、管理/公开 API、节点统计/归一化/聚合统计/TVBox 索引语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5d 不兼容变更（旧 → 新）**：`src/modules/b3b/aggregates/node-stats/*.js`（12 个）、`normalize/*.js`（11 个）、`stats/*.js`（3 个）、`tvbox-index/*.js`（3 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b3b/aggregates/**/*.js`，不保留 `.js` 兼容文件/转出口；`aggregates` 至此 **54/54 `.ts`、递归 0 `.js`**；`b3b/resources/**` 仍为 `.js`，留给 5e/5f）；`typecheck:backend` 覆盖从 212 受检扩到 **241 受检 TS**（modules 135 → 164：新增 aggregates 29），仓库 TS 216 → **245**、include 217 → **246**、`--listFiles` 306 集合改为 **241 + 4 + 1 + 60**（29 个文件移出传递清单，89 → 60）；`backend-typecheck-pilot` 锁 62/0/62/241/306 与 60 个传递 JS，B3B 78、modules 164，`aggregates` 改递归 54/0 断言；`b7-legacy-removal` 断言 29 个旧 `.js` 路径不存在且 `aggregates/**` 递归 0 `.js`；`fastify-b2-boundary` 135 → 164；`fastify-b3a-isolation` 新增 29 个 aggregates 服务入口 `.ts`；`fastify-b3b-data-boundary` 49 → 78 个 `.ts` 可达；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 135 → 164，runtime-deps 新增 `node-stats/sequence.ts` 逐文件 `node:crypto` 登记；5c 消费方 `normalize.ts`/`preview.ts`/`service.ts`/`views.ts` 删除 3 处失效 JS seam `as` 并对齐导出签名，`profile/constants.ts` 的 `NormalizedProfileConfig` 由 interface 改 type 别名（均类型层，dist AST SAME）；静态治理/契约测试的扫描集合、期望路径与 29 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 aggregates 四个子目录不再以 JS/JSDoc 类型双轨维护，b3b 仅剩 resources 后续批次迁移。
- **批次 5e（b3b resources 顶层 23 文件迁 `.ts`）**：`src/modules/b3b/resources` 顶层 23 个文件（装配/CRUD/DB：`service`/`operations`/`repository`/`write`/`normalize`/`key-change`/`constants`/`kind-info`/`context`/`intervals`/`window`/`validation`；导入/同步：`import`/`import-preview`；视图/公开输出：`content`/`view`/`version-diff`/`versions-service`；AI/TVBox：`ai`/`tvbox`；版本/可用性/直播解析：`versions`/`availability`/`live-parse`，3,625 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（资源 49 列行/写入值/AI 视图/TVBox 视图/统计形状/版本行与元数据/密钥行与计划/导入结果等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；动态输入（CRUD 的 query/body/id/revision、导入 URL/正文/kind/ruleType/fetchImpl/maxBytes、同步 row/expectedRevision、规则格式预览 query、版本 from/to/versionId/revision、AI 密钥 name/key/enabled/ids/modelRowId、TVBox epgTemplate/logoTemplate、DB 行与 JSON 列、公开输出 row/content）保留 `unknown`/明确行类型 + 原有运行期守卫，JSDoc 类型标签 0 → 0，补充 12 条类型声明 doc（无业务/安全/why 注释删除；`ai.ts` 的 `no-control-regex -- 拒绝控制字符` 保留）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 仅 26 处边界（SQL 行形状 23：`repository` 5 + `ai` 9 + `versions` 6 + `operations` 1 + `validation` 1 + `tvbox` 1；JS seam 3：`import-preview` 已校验 format 索引 1、`ai` 单密钥测试 seam 参数 1、`versions` 恢复 seam 返回 1），逐条登记、擦除后与迁移前源码逐节点一致；strict 家族与批次 0–5d 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。23 文件归一化 AST 与 `9be221c1` 一致（**23/23 SAME**，忽略注释/位置/尾逗号/类型擦除）；23 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/`Object.freeze`（`RESOURCE_COLUMNS` 49 列）/对象属性顺序/再导出（`ai` 4 个 key-change 再导出、`versions-service` 5f 纯能力、`KIND_INFO`/`RULE_TYPE_INFO`/`IMPORT_KINDS` 等）与 base 逐项一致（169 项检查 0 失败）；资源/导入/链接/版本/AI/TVBox 定向套件与 `/tmp` 直接矩阵全绿。静态治理同步：pilot 锁 62/0/62/**264**、include **269**、`--listFiles` **356**（**87** 个传递加载 JS：7 infra + 80 modules；resources 顶层 3 个移出、新增 normalize 6 + versions 6 + ai-gateway 17 + rule-formats 1），modules **187**、B3B **101**、排除 0；`b7-legacy-removal` 断言 23 个旧 `.js` 路径不存在、resources **顶层 23 `.ts`/0 `.js`**（子目录 22 个 `.js` 合法，不递归断言）；`fastify-b2-boundary` 164 → **187**；`fastify-b3a-isolation` 追加 23 个 resources 入口 `.ts`；`fastify-b3b-data-boundary` 可达 **99/101**（`context.ts`/`kind-info.ts` 只被 AI 助手 prompt 引用，单独登记为不可达）；runtime-deps/ sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 164 → **187**、b3b 101；`b7-ssrf-core` 仅把源码读取路径改为 `import.ts`；`check-size` 识别 **23 对** `.js→.ts` rename（0 失败、0 豁免），文件 ≤600/函数 ≤60（`createKeyTestRunner` 保持 ≤60）。`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 264 受检/268 仓库 TS/include 269/`--listFiles` 356（87 个传递加载 JS），`docs/coding-standards.md` §12 与 `docs/tech-debt.md` 的 resources 现行路径同步 `.ts`。无运行期行为、公开链接、管理/公开 API、资源/导入/同步/版本/AI 密钥/TVBox/公开输出语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5e 不兼容变更（旧 → 新）**：`src/modules/b3b/resources/*.js`（顶层 23 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b3b/resources/*.js`，不保留 `.js` 兼容文件/转出口；子目录 `ai-config` 10 + `normalize` 6 + `versions` 6 共 22 个 `.js` 仍为 JS，留给 5f）；`typecheck:backend` 覆盖从 241 受检扩到 **264 受检 TS**（modules 164 → 187：新增 resources 顶层 23），仓库 TS 245 → **268**、include 246 → **269**、`--listFiles` 306 → **356**（3 个原传递 resources 顶层文件移出，按 `tsc --listFiles` 实际新增 30 个传递加载 JS：resources normalize 6 + versions 6 + ai-gateway 17 + rule-formats 1，仅载入不检查、不补注解、不 rename）；`backend-typecheck-pilot` 锁 62/0/62/264/356 与 87 个传递 JS，B3B **101**、modules **187**；`b7-legacy-removal` 断言 resources 23 个旧 `.js` 不存在且顶层 23 `.ts`/0 `.js`（子目录 22 个 `.js` 合法，不递归断言整目录）；`fastify-b2-boundary` 164 → 187；`fastify-b3a-isolation` 新增 23 个 resources 入口 `.ts`；`fastify-b3b-data-boundary` 78 → 99 个可达 `.ts`（迁移总数 101，`context.ts`/`kind-info.ts` 单独登记不可达）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 164 → 187（23 个文件只允许相对 import，无新增 node 白名单）；静态治理/契约测试的扫描集合、期望路径与 23 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 resources 顶层不再以 JS/JSDoc 类型双轨维护，resources 子目录 22 个 `.js` 与 b3c/b5/b6 后续批次迁移。
- **批次 5f（b3b resources 子目录 ai-config 10 + normalize 6 + versions 6 迁 `.ts`，b3b 收口）**：`src/modules/b3b/resources` 子目录 22 个文件（`ai-config`：`common`/`endpoint-fields`/`endpoints`/`model-config`/`model-endpoints`/`model-fields`/`models`/`pricing-number`/`pricing`/`type-config-specs`；`normalize`：`ai-model`/`checks`/`documents`/`fields`/`index`/`tvbox`；`versions`：`diff`/`payload`/`redact`/`restore`/`shared`/`summary`，3,360 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（AI 配置输入/既有/选项/deps、模型行/端点/计费结果、归一化输入/既有视图/状态/错误明细、版本 payload/行/恢复依赖等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；动态输入（HTTP/旧客户端 AI 配置、模型行与端点条目、计费数字/开关、归一化 input/existing/deps、TVBox 解析结果、版本 payload/decrypt 结果、restore 参数与注入 deps）保留 `unknown`/明确行/输入类型 + 原有运行期守卫，JSDoc 类型标签 0 → 0，补充类型声明 doc，业务/安全/why 注释内容零删除（`endpoints.ts` 的 `no-control-regex -- 有意拒绝 C0 控制字符、空格和 DEL` 保留；`resolveAiModelShape` 的错误顺序说明注释原位移到函数上方、文本不变）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 仅 4 处边界（SQL 行形状 2：`versions/restore` 的 `db.prepare().get`；既有 `typeof` 守卫后的类型层收窄 2：`ai-config/pricing` 的 `normalizeAiRowPricingInput` 对象入参、`versions/shared` 的 `stableStringify` 键索引），`as const` 1 处（`versions/redact` 的 `[payload, sink]` 元组迭代），逐条登记、擦除后与迁移前源码逐节点一致；`SensitiveKeySink` 的 `map` 用 `declare` 声明（dist 无 emit 类字段，实例自有键仍只有 `map`）；strict 家族与批次 0–5e 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。22 文件归一化 AST 与 `7b2e426e` 一致（**21/22 SAME**；`versions/restore` 1 处 prefer-const 强制 `let→const`（4 个变量均只赋值一次、赋值前无读取、异常/回滚路径不读取），已登记；忽略注释/位置/尾逗号/类型擦除；`node:crypto` 默认导入无需变更）；22 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/对象键序/Set 顺序/`versionLogger` 装配/再导出（`versions-service` 22 个、`ai-config/common` 的 `isPlainObject`、`versions/shared` 的 `parsePositiveInt`）与 base 逐项一致；AI 配置/定价、归一化、版本 payload/AES/还原/diff 脱敏、资源 CRUD/导入/公开输出定向套件与 `/tmp` 直接矩阵全绿。静态治理同步：pilot 锁 62/0/62/**286**、include **291**、`--listFiles` **356**（**65** 个传递加载 JS：7 infra + 58 modules；22 个文件移入 include，无新增），modules **209**、B3B **123**、排除 0；`b7-legacy-removal` 断言 22 个旧 `.js` 路径不存在、resources **递归 45/45 `.ts`/0 `.js`**；`fastify-b2-boundary` 187 → **209**；`fastify-b3a-isolation` 追加 22 个 resources 子目录入口 `.ts`；`fastify-b3b-data-boundary` 可达 **121/123**（`context.ts`/`kind-info.ts` 仍单独登记不可达）；runtime-deps 新增 `versions/payload.ts → node:crypto` 逐文件登记；sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 187 → **209**、b3b 123；`check-size` 识别 **22 对** `.js→.ts` rename（0 失败、0 豁免），文件 ≤600/函数 ≤60（`restoreAiResource`/`executeRestore` 60）；`fixture-sensitive-keys` 源码读取路径改为 `redact.ts`（断言不变）。`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 286 受检/290 仓库 TS/include 291/`--listFiles` 356（65 个传递加载 JS），`docs/test-data-fixture.md` 与 `docs/tech-debt.md` 现行路径同步。无运行期行为、公开链接、管理/公开 API、AI 配置/定价/预算、归一化、版本 payload/脱敏/还原语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5f 不兼容变更（旧 → 新）**：`src/modules/b3b/resources/{ai-config,normalize,versions}/*.js`（22 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b3b/resources/**/*.js`，不保留 `.js` 兼容文件/转出口；`resources` 至此 **递归 45/45 `.ts`、0 `.js`**，`b3b` **递归 123/123 `.ts`、0 `.js`**）；`typecheck:backend` 覆盖从 264 受检扩到 **286 受检 TS**（modules 187 → 209：新增 resources 子目录 22），仓库 TS 268 → **290**、include 269 → **291**，`--listFiles` 保持 **356**（22 个原传递 resources 子目录文件移入 include，传递 JS 87 → **65**：7 infra + 58 modules，无新增）；`backend-typecheck-pilot` 锁 62/0/62/286/356 与 65 个传递 JS，B3B **123**、modules **209**、resources 改递归 45/0 断言；`b7-legacy-removal` 断言 22 个旧 `.js` 不存在且 resources 递归 45 `.ts`/0 `.js`；`fastify-b2-boundary` 187 → 209；`fastify-b3a-isolation` 新增 22 个 resources 子目录入口 `.ts`；`fastify-b3b-data-boundary` 99 → **121** 个可达 `.ts`（迁移总数 123，`context.ts`/`kind-info.ts` 单独登记不可达）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 187 → 209、b3b 123，runtime-deps 新增 `versions/payload.ts` 的 `node:crypto` 逐文件登记；`fixture-sensitive-keys` 源码读取路径改 `redact.ts`；静态治理/契约测试的扫描集合、期望路径与 22 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；5e 消费方 `resources/service.ts`/`normalize.ts`/`versions.ts`/`version-diff.ts` 仅做类型层适配（deps 回调/行 payload/输入形状，dist AST SAME）；开发流程上 b3b 全部 `.ts`，b3c/b5/b6 后续批次迁移。
- **批次 5g（b3c book-source 14 + subscription 9 迁 `.ts`，b3c 安全关键子目录收口）**：`src/modules/b3c/book-source`（`challenge`/`constants`/`execute`/`export`/`fetch`/`notify`/`outcome`/`probe`/`rows`/`run`/`service`/`single`/`universe`/`views`，2,675 行）与 `src/modules/b3c/subscription`（`directory`/`helpers`/`item`/`notify`/`probe`/`rows`/`run`/`service`/`views`，1,587 行）共 23 个文件由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（计时参数、探测/组合结果、run 状态、视图 item、订阅 userinfo/阈值命中、目录项等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；动态输入（书源条目/`header`、L1/L2 目标、注入 fetch/assertSafeUrl/timing、DB 行、Sub-Store 列表项、订阅地址/UA、query/hash）先 `unknown`/宽松行类型再由原有运行期守卫收窄，JSDoc 类型标签 0 → 0，业务/安全/why 注释内容零删除（逐跳 SSRF、manual/5 跳、body cancel、2 MB/64 KB、预算 vs 请求超时、CSV 公式注入、UA 清洗、userinfo 仅 2xx、取消冻结、`attention.any` 均保留；`challenge.ts` 2 处 `no-control-regex -- 拒绝控制字符` 原文保留；注释审计 removed=0/added=15，均为类型声明 doc 与 1 行格式指令）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 24 处全部为 SQL 行形状（`db.prepare().get/all` → 本地行接口；含 `book-source/run` 与 `book-source/views` 各 1 处），逐条登记、擦除后与迁移前源码逐节点一致；strict 家族与批次 0–5f 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。23 文件归一化 AST 与 `08d27317` 一致（**22/23 SAME**；`book-source/probe` 1 处 prefer-const 强制 `let→const`（`sourceTimedOut` 从未重赋值），已登记；`combineBookSourceProbes` 参数默认值/`hostOf`/`summarize…` 语句顺序与 base 逐字一致）；23 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/对象键序/`Object.freeze` 5 处/再导出（`clampText`、`STATUS_LABELS`/`ERROR_KIND_LABELS`）与 base 逐项一致，`detectBookSourceChallenge` 仍可被 tvbox JS 以 `.js` 说明符消费；书源 fetch/probe/execute/export、订阅 probe/run/views、统一出站/SSRF/重定向/大小/超时定向套件与 `/tmp` 直接矩阵全绿。静态治理同步：pilot 锁 62/0/62/**309**、include **314**、`--listFiles` **384**（**70** 个传递加载 JS：7 infra + 63 modules；新增 b3c 顶层 `check-run-view`/`hash`/`ids`/`repository`/`settings` 5 个 seam），modules **232**（+ b3c 23）、B3B 123、排除 0；`b7-legacy-removal` 断言 23 个旧 `.js` 路径不存在、book-source **递归 14/0**、subscription **9/0**，b3c 其余 28 个 `.js`（5h）原样保留且不断言整目录 0 `.js`；`fastify-b2-boundary` 209 → **232**；`fastify-b3a-isolation` 追加 23 个 b3c 入口 `.ts`；`fastify-b3c-data-isolation` roots 收 `.ts` 并断言 23 个文件可达；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 209 → **232**；`check-size` 识别 **23 对** `.js→.ts` rename（0 失败、0 豁免），文件 ≤600/函数 ≤60（`performHopRequest` 为维持单行签名新增 1 行 `// prettier-ignore`，非 `.quality` 豁免、非 eslint disable、不改变运行期/产物；同 5c `qualityReader` 判例）；`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 309 受检/313 仓库 TS/include 314/`--listFiles` 384（70 个传递加载 JS），`docs/tech-debt.md` 现行路径同步为 `subscription/run.ts`。无运行期行为、公开链接、管理/公开 API、书源/订阅体检语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5g 不兼容变更（旧 → 新）**：`src/modules/b3c/book-source/*.js`（14 个）与 `src/modules/b3c/subscription/*.js`（9 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b3c/{book-source,subscription}/*.js`，不保留 `.js` 兼容文件/转出口）；`typecheck:backend` 覆盖从 286 受检扩到 **309 受检 TS**（modules 209 → **232**：新增 b3c 23），仓库 TS 290 → **313**、include 291 → **314**，`--listFiles` 356 → **384**（新增 b3c 顶层 5 个传递 JS seam：`check-run-view`/`hash`/`ids`/`repository`/`settings`；传递 JS 65 → **70**：7 infra + 63 modules）；`backend-typecheck-pilot` 锁 62/0/62/309/384 与 70 个传递 JS，B3C **23**、modules **232**；`b7-legacy-removal` 断言 23 个旧 `.js` 不存在且 book-source 递归 14 `.ts`/0 `.js`、subscription 递归 9 `.ts`/0 `.js`，b3c 其余 **28 个 `.js`（5h）保持原样**；`fastify-b3c-data-isolation` roots 由仅 `.js` 改为 `.js`+`.ts` 并新增 23 个 `.ts` 可达断言（避免 import 图静默缩水）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 209 → 232、`disable-comments` 追加 `book-source/challenge.ts`（2 处既有 `no-control-regex` 理由）；静态治理/契约测试的扫描集合、期望路径与 23 对 `.js→.ts` rename 断言由 `.js` 改为 `.ts`（覆盖收紧、断言只增不减）；开发流程上 b3c 的 book-source/subscription 不再以 JS/JSDoc 双轨维护，b3c 待 5h 收口（顶层 6 + tvbox 17 + ai 4 + check-runs 1）。

- **批次 5h（b3c tvbox 17 + ai 4 + check-runs 1 + 顶层 6 迁 `.ts`，b3c 收口）**：`src/modules/b3c` 剩余 28 个文件（`tvbox` 17：`channel-sample`/`constants`/`execute`/`fetch-domain`/`fetch`/`judge`/`live-parse`/`notify`/`outcome`/`preview`/`probe`/`rows`/`run`/`service`/`summary`/`targets`/`universe`；`ai` 4：`models`/`service`/`usage`/`usage-export`；`check-runs/service` 1；顶层 6：`check-run-view`/`hash`/`ids`/`repository`/`safe-url`/`settings`）共 3,640 行由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（TVBox 目标/直播频道/探测结果/run state/行接口、AI 模型配置与用量报表行、CheckRunView/行/state、SafeUrlTarget 等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；动态输入（TVBox 资源 content/sourceUrl、多仓 JSON、预览 input、目标 URL、直播文本、DB 行/state；AI baseUrl/apiKey/上游 JSON/用量行/聚合 config/导出参数；check-runs type/scope/status/id；settings 原文）先 `unknown`/宽松行类型再由原有运行期守卫收窄，JSDoc 类型标签 0 → 0，业务/安全/why 注释内容零删除（逐跳 SSRF、manual/5 跳、body cancel、2 MB/64 KB、预算 vs 请求超时、请求上限 1200、预览掩码、2 处 `no-control-regex` 理由、AI key/URL/正文不外泄、CSV 公式防护、check-runs 不透明 ID 与 404 语义全部保留；注释审计 removed=0）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 19 处（15 处 SQL 行形状 → 本地行接口；3 处 `checkJs:false` JS seam 入参（`testAiUpstream`/`fetchAiUpstream`/`HttpError.extra`）；1 处 `channel-sample` 既有 `typeof`/属性真值守卫后的类型层收窄），逐条登记、擦除后与迁移前源码逐节点一致；`as const` 0；strict 家族与批次 0–5g 一致（`noImplicitAny: true`、`strictNullChecks: false`），`allowJs:true`/`checkJs:false` 不变。28 文件归一化 AST 与 `807a2e92` 一致（**28/28 SAME**；5g 23 文件在类型层适配后 dist AST 仍 23/23 SAME）；28 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/对象键序/`Object.freeze` 9 处/再导出（`clampText`、`safeHost`、`maskUrl`、`TEST_ENDPOINT_TIMEOUT_MS`/`TEST_TOTAL_DEADLINE_MS`、`csvCell`、`runViewForList`）与 base 逐项一致，工厂返回键不变（tvbox 9/7/2、ai 4/1+all/2、check-runs 9）；TVBox fetch/probe/preview/execute/summary/notify、AI 模型测试/拉取与用量报表/CSV 导出、check-runs 生命周期/列表剥离/仅书源导出、`safe-url` 私网/fake-IP/`allowPrivate`、`hash`/`ids` 数据兼容定向套件与 `/tmp` base-dist vs 本批 dist 直接矩阵（164 项）全绿。静态治理同步：pilot 锁 62/0/62/**337**、include **342**、`--listFiles` **408**（**66** 个传递加载 JS：7 infra + 59 modules；移出 b3c 顶层 5 个 seam、新拉入 `ai-gateway/b3c-admin/service.js`），modules **260**（+ b3c 51）、B3C **51**、排除 0；`b7-legacy-removal` 断言 b3c 51 个旧 `.js` 路径不存在且递归 **51/0**；`fastify-b2-boundary`/`fastify-b3a-isolation`/`fastify-b3c-data-isolation` 追加 28 个 `.ts`（b3c 51/51 可达）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 232 → **260**，`fastify-runtime-deps` 逐文件登记 `hash.ts → node:crypto`、`safe-url.ts → node:dns/promises`（其余 26 个文件 `node:*` 为 0），`outbound-http-unified` 的 `safe-url` 源路径改 `.ts`；`disable-comments` 追加 `tvbox/preview.ts`/`tvbox/targets.ts`（b3c 4 处/全仓 11 处）；`check-size` 识别 **28 对** `.js→.ts` rename（0 失败、0 豁免），文件 ≤600/函数 ≤60（`createTvboxServices` 60、`fetchTvboxWithRedirects` 59、`performHopRequest` 59、`createWorker` 58，后 4 处为维持单行签名各新增 1 行 `// prettier-ignore`，非 `.quality` 豁免、非 eslint disable、不改变运行期/产物）；`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 337 受检/341 仓库 TS/include 342/`--listFiles` 408（66 个传递加载 JS），B3C 51、b3c 递归 51/51。无运行期行为、公开链接、管理/公开 API、TVBox/AI/check-runs 语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 5h 不兼容变更（旧 → 新）**：`src/modules/b3c/{tvbox,ai,check-runs}/*.js`（22 个）与 `src/modules/b3c/{check-run-view,hash,ids,repository,safe-url,settings}.js`（6 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b3c/**/*.js`，不保留 `.js` 兼容文件/转出口；b3c 至此 **递归 51/51 `.ts`、0 `.js`**）；`typecheck:backend` 覆盖从 309 受检扩到 **337 受检 TS**（modules 232 → **260**：新增 b3c 28），仓库 TS 313 → **341**、include 314 → **342**，`--listFiles` 384 → **408**（移出 b3c 顶层 5 个传递 JS seam：`check-run-view`/`hash`/`ids`/`repository`/`settings`；新拉入 `ai-gateway/b3c-admin/service.js`；传递 JS 70 → **66**：7 infra + 59 modules）；`backend-typecheck-pilot` 锁 62/0/62/337/408 与 66 个传递 JS，B3C **51**、modules **260**；`b7-legacy-removal` 断言 b3c 51 个旧 `.js` 不存在且递归 51 `.ts`/0 `.js`（不再允许任何 b3c `.js`）；`fastify-b3c-data-isolation` 断言 b3c 51 个 `.ts` 全部可达；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 232 → 260、`disable-comments` 追加 `tvbox/preview.ts`/`tvbox/targets.ts`（2 处既有 `no-control-regex` 理由）；`fastify-b3c-check-runs` 的 5g 第三实参由 `check-run-view` 的类型层 overload 承接（实现仍两参数，`.length` 与 dist AST 不变）；开发流程上 b3c 不再以 JS/JSDoc 双轨维护，b5a/b5b/b6a、`src/http`/`src/entry`/`src/composition`/`src/infra`、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）。

- **批次 6a（b5a AI 网关 10 文件迁 `.ts`，b5a 收口）**：`src/modules/b5a` 全部 10 个文件（`ai-chat` 2：`service`/`tool-data`；`gateway` 8：`access-log`/`body`/`dispatch-errors`/`dispatch-routes`/`dispatch`/`plugin`/`quota`/`runtime`，合计 2,035 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（网关上下文/请求响应 seam、聚合行与上游密钥行、配额状态/槽位、ASR multipart part、采样 collector、AI 助手错误入参等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；外部/被动输入（JSON/raw/multipart 请求体、`content-type`/`content-length`/`anthropic-version`、`rawUrl`/query token、上游 `upstream`/`usage`/`err`、访问日志 patch、DB 行、`getSetting` 原文、订阅 overview、`mapAiChatError` 入参）先 `unknown`/宽松行类型再由原有运行期守卫收窄，JSDoc 类型标签 0 → 0，业务/安全/why 注释零删除（严格 `/ai` 前缀与根 404、聚合不可用先于鉴权、预算优先于配额、采样在鉴权后预算/配额拒绝前、四类凭据、CORS/request-id、499、首字节/字节/截断、ASR 容量与 32 MB、非对话错误 sanitize 2,048、429 Retry-After、Key 冷却 300/30/15 秒、thinking 五级、视频签名 fail-closed、工具不写库、AI key/上游 URL/正文不外泄全部保留）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 逐条登记为 SQL 行形状、`checkJs:false`/注入 seam 入参与既有守卫后收窄，擦除后与迁移前源码逐节点一致；strict 家族与批次 0–5h 一致，`allowJs:true`/`checkJs:false` 不变。10 文件归一化 AST 与 `5582ebf5` 一致（**10/10 SAME**，含负向对照）；10 个 dist 模块 `import()` 成功、26 个运行期导出名/函数 name/arity/常量/对象键序/`Object.freeze` 3 处/再导出（`AGENT_REQUEST_TIMEOUT_MS`）与 base 逐项一致，工厂返回键不变（dispatcher 带 `quotaState`、quota 5、requestLog 4、toolData 16、aiChat 2）；`/ai` 分发/路由/配额/运行时/插件/访问日志/请求体/错误映射/鉴权/CORS/AI 助手定向套件与 `/tmp` base-dist vs 本批 dist 直接矩阵全绿。静态治理同步：pilot 锁 62/0/62/**347**、include **352**、`--listFiles` **505**（**153** 个传递加载 JS：7 infra + 146 modules；b5a 10 个 `.ts` 新拉入 ai-gateway core/handlers/providers/routing/stream/usage 38 + ai-assistant 7 + ai-tools 42 共 87 个传递 JS，逐名登记），modules **270**（+ b5a 10）、B5A **10**、排除 0；`b7-legacy-removal` 断言 b5a 10 个旧 `.js` 路径不存在且递归 **10/0**；`fastify-b2-boundary`/`fastify-b3a-isolation` 追加 10 个/8 个 b5a `.ts`，`fastify-b5a-isolation` 的 8 个源入口改 `.ts` 且可达集合仍覆盖全部 b5a 文件、forbidden 0；`fastify-runtime-deps` 逐文件登记 `dispatch.ts → node:crypto`、`runtime.ts → process.env`（其余 8 个文件 `node:*`/`process.env` 为 0）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 260 → **270**，`outbound-http-unified` 的 b5a 源路径改 `.ts`；`check-size` 识别 **10 对** `.js→.ts` rename（0 失败、0 豁免），文件 ≤600/函数 ≤60（`createB5aGatewayRuntime` 60 与 base 一致，未新增 `prettier-ignore`）；`scripts/contract/load-registry.mjs` 的解析钩子对 `.js` 入口的传递 `.ts` 依赖同样生效（b5a 契约 import `quota.ts`）；`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 347 受检/351 仓库 TS/include 352/`--listFiles` 505（153 个传递加载 JS），B5A 10、b5a 递归 10/10。无运行期行为、公开链接、管理/公开 API、`/ai` 协议/鉴权/CORS/错误映射/配额/访问日志/AI 助手语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 6a 不兼容变更（旧 → 新）**：`src/modules/b5a/ai-chat/{service,tool-data}.js` 与 `src/modules/b5a/gateway/{access-log,body,dispatch-errors,dispatch-routes,dispatch,plugin,quota,runtime}.js`（共 10 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b5a/**/*.js`，不保留 `.js` 兼容文件/转出口；b5a 至此 **递归 10/10 `.ts`、0 `.js`**）；`typecheck:backend` 覆盖从 337 受检扩到 **347 受检 TS**（modules 260 → **270**：新增 b5a 10），仓库 TS 341 → **351**、include 342 → **352**，`--listFiles` 408 → **505**（b5a 10 个 `.ts` 新拉入 87 个传递 JS；传递 JS 66 → **153**：7 infra + 146 modules）；`backend-typecheck-pilot` 锁 62/0/62/347/505 与 153 个传递 JS，B5A **10**、modules **270**；`b7-legacy-removal` 断言 b5a 10 个旧 `.js` 不存在且递归 10 `.ts`/0 `.js`（不再允许任何 b5a `.js`）；`fastify-b5a-isolation` 8 个 b5a 源入口改 `.ts`；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 260 → 270；`fastify-runtime-deps` 逐文件登记 `dispatch.ts → node:crypto`、`runtime.ts → process.env`；`scripts/contract/load-registry.mjs` 对 `.js` registry 的传递 `.ts` 依赖注册解析钩子（契约仍 148 路径/195 操作）；开发流程上 b5a 不再以 JS/JSDoc 双轨维护，b5b/b6a、`src/http`/`src/entry`/`src/composition`/`src/infra`、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）。

- **批次 6b（b5b MCP 顶层 23 文件迁 `.ts`，b5b/mcp 顶层收口）**：`src/modules/b5b/mcp` 顶层 23 个文件（`admin-service`/`aggregation-service`/`builtin-config`/`builtin-view`/`cache`/`check-service`/`config`/`constants`/`crypto`/`export-service`/`normalize`/`normalize-server`/`normalize-validation`/`profiles`/`repository`/`resource-service`/`serialize`/`slug`/`test-call-service`/`text`/`token-scope`/`token-service`/`tools-service`，合计 3,807 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（DB 行/仓库接口、MCP 配置与键值对、Token 公开视图、工具缓存与上游结果视图、资源/聚合/内置视图与导出变量等按域单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；请求/上游/配置/DB 行先 `unknown`/宽松类型接收再由原有运行期守卫收窄（Token create/rotate、资源/聚合/成员、工具三形态、试调用、导出、内置开关；`authorization` 头；7 张 MCP 表与 settings/audit_logs 行），JSDoc 类型标签 4 → 0，业务/安全/why 注释零删除（Bearer-only、SHA-256+12 位前缀+`timingSafeEqual`、明文只出现一次、撤销幂等/轮换拒绝已撤销、缺 key 503、作用域 id=0 跳过、聚合 `<slug>__<tool>`、AES-256-GCM 只消费注入端口、删除事务先解密后 `BEGIN IMMEDIATE` 级联、体检仅完整结果替换、试调用 confirm/1000–300000ms/20k-64k、导出 Token 占位、lastError/URL/凭据脱敏全部保留）；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言；`as` 16 处（13 处 SQL 行形状 → 本地行接口、3 处既有 `typeof`/`Array.isArray` 守卫后收窄），逐条登记，擦除后与迁移前源码逐节点一致；strict 家族与批次 0–6a 一致，`allowJs:true`/`checkJs:false` 不变。23 文件归一化 AST 与 `b652a06d` 一致（**22/23 SAME**；唯一差异 `normalize-validation` 的 `command` 1 处 `prefer-const` 强制 `let→const`（从未重赋值），已登记；含可选链/async/负向对照）；23 个 dist 模块 `import()` 成功、运行期导出名/函数 name/arity/常量/对象键序/再导出（`decodeMcpConfig`/`emptyConfig`/`normalizeMcpServerInput`/`ENV_KEY_RE`/`HEADER_KEY_RE`/`checkStdioCommand`/`isControlFree`/`validateStdioCwd`/`validationError`/`crossLayerError`/`readBoolean`/`clampText`）与 base 逐项一致，工厂返回键不变（admin 15、repo 全部查询组、token 12、资源/聚合/工具/检查/试调用/导出/内置/缓存/作用域）；MCP 令牌/作用域/加解密/资源/聚合/工具/体检/试调用/导出/序列化定向套件与 `/tmp` base-dist vs 本批 dist 直接矩阵全绿。静态治理同步：pilot 锁 62/0/62/**370**、include **375**、`--listFiles` **529**（**154** 个传递加载 JS：8 infra + 146 modules；b5b 顶层 23 个 `.ts` 仅新拉入 `infra/config.js`），modules **293**（+ b5b 23）、B5B **23**、排除 0；`b7-legacy-removal` 断言 b5b/mcp 顶层 23 个旧 `.js` 不存在且 **23/0**，gateway **13 `.js`/0 `.ts`**、upstream **11 `.js`/0 `.ts`** 原样（不对 b5b 整目录断言 0 JS）；`fastify-b2-boundary`/`fastify-b3a-isolation` 追加 23 个 `.ts`，`fastify-b5b-mcp-isolation` 的 `admin-service` 入口改 `.ts`、可达图仍覆盖全部顶层文件且 forbidden 0；`b7-ssrf-core` 的 `normalize-validation` 源路径改 `.ts`；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 均 270 → **293**，`fastify-runtime-deps` 逐文件登记 `token-service.ts → node:crypto`、`normalize-validation.ts → node:fs/node:net/node:path`（其余 21 个文件 `node:*`/`process.env` 为 0）；`check-size` 识别 **23 对** `.js→.ts` rename（0 失败、0 豁免），文件 ≤600/函数 ≤60（`normalizeMcpServerInput`/`createToken` 为维持单行签名各新增 1 行带理由 `// prettier-ignore`，实际 56 行；`createExportService` 用命名选项类型保持 56 行，均不改变运行期/产物）；`AGENTS.md`/`docs/coding-standards.md`/`scripts/lib/gate-steps.mjs` 的 typecheck 口径改为 370 受检/374 仓库 TS/include 375/`--listFiles` 529，B5B 23、b5b/mcp 顶层 23/23；`docs/ai-assistant-mcp.md` 顶层路径同步 `.ts`（gateway/upstream 保持 `.js`）。无运行期行为、公开链接、管理/公开 API、MCP 认证/令牌/作用域/加解密/资源/聚合/工具/体检/试调用/导出/序列化语义、数据库 schema/迁移 SQL、前端与依赖变化；版本保持 4.18.0。
- **批次 6b 不兼容变更（旧 → 新）**：`src/modules/b5b/mcp/{admin-service,aggregation-service,builtin-config,builtin-view,cache,check-service,config,constants,crypto,export-service,normalize,normalize-server,normalize-validation,profiles,repository,resource-service,serialize,slug,test-call-service,text,token-scope,token-service,tools-service}.js`（共 23 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b5b/mcp/*.js`，不保留 `.js` 兼容文件/转出口；b5b/mcp **顶层 23/23 `.ts`、0 `.js`**，`gateway` 13 + `upstream` 11 共 24 个 `.js` 留批次 6c，b5b 整体未收口）；`typecheck:backend` 覆盖从 347 受检扩到 **370 受检 TS**（modules 270 → **293**：新增 b5b 顶层 23），仓库 TS 351 → **374**、include 352 → **375**，`--listFiles` 505 → **529**（新增 `infra/config.js`；传递 JS 153 → **154**：8 infra + 146 modules）；`backend-typecheck-pilot` 锁 62/0/62/370/529 与 154 个传递 JS，B5B **23**、modules **293**；`b7-legacy-removal` 断言 b5b/mcp 顶层 23 个旧 `.js` 不存在且 23 `.ts`/0 `.js`，gateway 13 `.js`/0 `.ts`、upstream 11 `.js`/0 `.ts`（不对 b5b 整目录断言 0 JS）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 270 → 293；`fastify-runtime-deps` 逐文件登记 `token-service.ts → node:crypto`、`normalize-validation.ts → node:fs/node:net/node:path`；`fastify-b5b-mcp-isolation` 的 `admin-service` 源入口改 `.ts`；`b7-ssrf-core` 的 `normalize-validation` 源路径改 `.ts`（契约仍 148 路径/195 操作）；开发流程上 b5b/mcp 顶层不再以 JS/JSDoc 双轨维护，b5b gateway/upstream、b6a、`src/http`/`src/entry`/`src/composition`/`src/infra`、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）。
- **批次 6c（b5b MCP gateway 13 + upstream 11 迁 `.ts`，b5b 收口）**：`src/modules/b5b/mcp/gateway` 13 个文件（`audit`/`handler`/`headers`/`index`/`messages`/`paths`/`plugin`/`rpc`/`state`/`state-rate-limit`/`state-streams`/`tools-call`/`tools-list`）+ `upstream` 11 个文件（`api`/`constants`/`index`/`messages`/`session-http`/`session-sse`/`session-sse-stream`/`session-stdio`/`session-ws`/`tools`/`upstream-http`）共 **24 个 / 3,418 行**由 `.js` 迁为同路径 `.ts`（补类型后 4,550 行），补真实 TS 类型（HTTP 原始 req/res、SSE/WS/stdio 消息与事件、上游响应与工具条目、四维限流桶/会话状态按本地 `interface`/`type` 单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；外部/被动输入（`url`/`method`/`headers`/`authorization`/`content-type`/`content-length`/body、SSE/WS 事件、stdio stdout/stderr/exit/stdin error 与 config、注入 fetch/WebSocket/spawn/now/dataDir/dnsLookup、DB 行与内联 `mcp_aggregation_tools` 查询、工具注册表）先 `unknown`/宽松类型再由原有运行期守卫收窄，JSDoc 类型标签 0 → 0，业务/安全/why 注释内容零删除；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言/`enum`/`namespace`/参数属性/`as const`/`satisfies`；`as` 0 处；类字段全部 `declare`（不 emit 实例字段，`UpstreamError` own 键仍 `name`/`code`、四个会话类 own-property 集合与顺序不变、`SseSession.pump` 仍只在 `openSseStream` 后动态出现）；24 文件归一化 AST 与 `0f9837df` 的 base-dist **24/24 SAME**，dist 模块导出名/顺序、函数 `name`/`arity`、类原型方法、常量值、再导出（`MCP_REDIRECT_LIMIT`、`sendRpc`/`sendRpcError`）与 `Object.freeze` 3 处逐项一致；`/tmp` base-dist vs 本批 dist 直接矩阵 **57 组 0 差异**（rpc/paths/messages/限流/流注册表/审计/安全头/tools-list/tools-call/handler 判定链/SSE/plugin 路由注册/上游常量/SSRF/重定向 3 跳/四会话/工具发现/check 状态）；strict 家族与 `allowJs:true`/`checkJs:false` 不变；`callUpstreamAndAudit` 58 行等热点函数全部 ≤60（唯一新增 1 处带中文理由 `// prettier-ignore` 维持单行签名，不改变 dist AST）；6b 顶层 2 处类型层适配（`config.ts` `upstreamRowOf` 行入参、`profiles.ts` `McpToolLike.inputSchema` 的 `properties` 形状）已登记且 dist AST 不变。静态治理同步：pilot 锁 62/0/62/**394**、include **399**、`--listFiles` **553 = 399 + 154**（新增 24 个 `.ts`、移出 0、无新增/移出传递 JS）、modules **317**、B5B **47**；b7-legacy-removal 24 个旧 `.js` 不存在 + b5b 递归 **47/0** + gateway **13/0** + upstream **11/0**；b2/b3a/runtime-deps/outbound/cookie/plugin/s6/function/node26/disable 同步 317 与 47（runtime-deps 逐文件登记 `upstream/index.ts → node:child_process`、`upstream/session-stdio.ts → node:fs`/`node:path` 与 `session-stdio.ts` 的 `process.env.TZ`）；`check-size` 24 对 rename；`contract:check` 148/195、MCP 契约 24/37 不变。验证：`typecheck:backend` 0 error、`npm test` **2743 tests / 2708 pass / 0 fail / 35 skip**、`test:web` 203/2007、`gate:dev` 12/12、MCP 定向 22 文件 188 tests/182 pass/6 既有 skip、Docker 7 阶段 dist-only 且 `/health` 4.18.0、4.17 库 `applied=0 skipped=7`；无新增运行时/开发依赖，`package*.json`/契约/迁移 SQL/`Dockerfile`/`web`/`e2e`/`src/{http,composition,infra,entry,types}`/`server.js`/`b6a` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 6c 不兼容变更（旧 → 新）**：`src/modules/b5b/mcp/gateway/{audit,handler,headers,index,messages,paths,plugin,rpc,state,state-rate-limit,state-streams,tools-call,tools-list}.js` 与 `src/modules/b5b/mcp/upstream/{api,constants,index,messages,session-http,session-sse,session-sse-stream,session-stdio,session-ws,tools,upstream-http}.js`（共 24 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b5b/mcp/{gateway,upstream}/*.js`，不保留 `.js` 兼容文件/转出口；`b5b/mcp` 至此**递归 47/47 `.ts`、0 `.js`**，b5b 收口）；`typecheck:backend` 受检 370 → **394**、仓库 TS 374 → **398**、include 375 → **399**、`--listFiles` 529 → **553**；`b6a`/`src/http`/`test`/`scripts` 仍为 JS，项目不是全仓全量 TS；公开/管理 API、字段、响应体、错误体、状态码、鉴权/限流/RPC/工具/上游会话/SSRF/stdio/DB schema/迁移 SQL/前端均无变化。
- **批次 6d（b6a 顶层 15 文件迁 `.ts`，b6a 顶层收口）**：`src/modules/b6a` 顶层 15 个文件（`access-log`/`cert-notices`/`expiry-notices`/`host-alert-dispatch`/`host-alert-format`/`host-alerts`/`host-offline-alerts`/`lifecycle`/`maintenance-notify`/`monitor-notify`/`notifications`/`resource-changed`/`tasks-monitor`/`tasks-support`/`tasks`，合计 3,479 行）由 `.js` 迁为同路径 `.ts`（补类型后 4,453 行），补真实 TS 类型（通知 payload/派发 seam、DB 行/主机行/样本/监控行/维护窗口/资源行、任务上下文与 services seam 按域本地 `interface`/`type` 单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；外部/被动输入（通知渠道 `config_encrypted` 解密明文、事件订阅、投递结果/reason、`onSettled`、主机行/样本/离线列、`service_monitors`/证书/到期行、维护窗口/`pending_down`、资源同步结果、探测结果、settings/env、注入 dispatch/clock/db/Fastify seam、访问日志 record）先 `unknown`/宽松类型再由原有运行期守卫收窄；JSDoc 类型标签 **1 → 0**（`lifecycle` 的 `@returns`，why 注释保留），业务/安全/why 注释零删除；无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言/`enum`/`namespace`/参数属性/新增 class/`as const`/`satisfies`；`as` 24 处（20 处 SQL 行形状、3 处既有 `typeof` 守卫后收窄——`capabilityOf` 的 `PingCapability`、`guarded` 的 `Catchable`/`Required<Catchable>`、1 处注入 seam `clearSourceSyncEventState`），逐条登记、擦除后与迁移前 dist 逐节点一致；15 文件归一化 AST（完整结构遍历，忽略注释/位置/格式）与 `d8077661` 的 base-dist **15/15 SAME**（负向对照改 1 个字符串即 DIFF）；15 个 dist 模块 `import()` 成功、导出名/顺序/typeof/函数 `name`/`arity`/常量值/数组内容/`Object.freeze` 与 base 逐项一致（access-log 1、cert-notices 6、expiry-notices 10、host-alert-dispatch 2、host-alert-format 3、host-alerts 11、host-offline-alerts 4、lifecycle 7、maintenance-notify 8、monitor-notify 11、notifications 1、resource-changed 13、tasks-monitor 3、tasks-support 15、tasks 9），`createBackgroundTasks` 36 键与 `createNotificationDispatcher` 6 键顺序一致；`/tmp` base-dist vs 本批 dist 直接矩阵 **51 组 0 差异**（通知去重/投递失败回滚/AI 批量阈值、告警离线/抖动/恢复/阈值冷却、证书档位/去重/退避、到期 1–60/去重/单 tick 20、维护抑制/补发/对账、资源冷却/名称净化、任务到期 SQL/保留清理/到期停用/审计、监控事务复核、访问日志脱敏、生命周期清理顺序/预算、导出面），全部使用内存 SQLite、注入 dispatch/clock 与本机回环，未真实外发。静态治理同步：pilot 锁 62/0/62/**409**、include **414**、`--listFiles` **581 = 414 + 167**（新增 15 个 `.ts` + 13 个传递加载 JS：infra `banners`/`proxy-socket`/`substore-embedded` 3、notifications delivery `request`/`deliver`/`timing` 3、monitor-services `probe-ping`/`probe-http`/`probe-tcp` 3、vm-metrics `service`/`writer`/`handlers`/`config` 4；移出 0）、modules **332**、B6A **15**；`b7-legacy-removal` 15 个旧 `.js` 不存在 + b6a 顶层 **15 `.ts`/0 `.js`** + public **7 `.js`/0 `.ts`** + 递归 15 `.ts` + 7 `.js`（未用递归 0 `.js` 误断言）；b2/b3a/runtime-deps/outbound/cookie/plugin/s6/function/node26/disable 同步 332 与 b6a 15（runtime-deps 逐文件登记 `lifecycle.ts → node:fs` 与 `lifecycle.ts`/`tasks.ts` 的 `process.env`，其余 13 个 0；outbound 的默认 fetch 文件改 `notifications.ts`）；`check-size` 识别 **15 对** `.js→.ts` rename、0 失败/0 新豁免；`contract:check` **148 路径/195 操作**不变。规模：15 文件 ≤600（`tasks.ts` 600 恰好压线）、函数 ≤60（最大 `createBackgroundTasks`/`dispatch` 59、`processStatusChange` 57），未新增 `prettier-ignore`；15 个 `setInterval` + 11 个 `setTimeout` 计数与 unref 纪律不变。验证：`typecheck:backend` 0 error；`npm test` **2743 tests / 2708 pass / 0 fail / 35 skip**、`test:web` **203 files / 2007 tests**、`gate:dev` **12/12**；b6a 域 25 个定向套件 **192 tests（顶层 180）/ 0 fail**；Dockerfile 仍 7 阶段，测试镜像（临时 Ed25519 key）dist-only 且 `/health` 4.18.0、b6a 顶层 15 + public 7 `.js`/0 `.ts`、agent 4.18.0 资产 6、迁移 SQL 7、licenses 11、DB CLI 5、Sub-Store bundle，启动中位数 4.17 **1560.8ms** vs 本批 **1604.8ms**（+2.8%，门槛 ≤+10%）；4.17 库挂载 `/health` 200 `4.18.0`、`db-migrate apply` **applied=0 skipped=7**、schema 7/56/49/13/13/索引 3/4/2；无新增运行时/开发依赖，`package*.json`/契约/迁移 SQL/`Dockerfile`/`web`/`e2e`/`src/{http,composition,infra,entry,types}`/`server.js`/`b6a/public` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 6d 不兼容变更（旧 → 新）**：`src/modules/b6a/{access-log,cert-notices,expiry-notices,host-alert-dispatch,host-alert-format,host-alerts,host-offline-alerts,lifecycle,maintenance-notify,monitor-notify,notifications,resource-changed,tasks-monitor,tasks-support,tasks}.js`（共 15 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b6a/*.js`，不保留 `.js` 兼容文件/转出口；b6a **顶层 15/15 `.ts`、0 `.js`**，`b6a/public` **7 个 `.js` 留批次 6e**，b6a 目录未整体收口）；`typecheck:backend` 覆盖从 394 受检扩到 **409 受检 TS**（modules 317 → **332**：新增 b6a 顶层 15），仓库 TS 398 → **413**、include 399 → **414**，`--listFiles` 553 → **581**（新增 15 个 `.ts` + 13 个传递加载 JS，移出 0）；`backend-typecheck-pilot` 锁 62/0/62/409/581 与 167 个传递 JS，B6A **15**、modules **332**；`b7-legacy-removal` 断言 b6a 顶层 15/0 且 public 7 `.js`/0 `.ts`（不用递归 0 `.js`）；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 317 → 332；`fastify-runtime-deps` 逐文件登记 `lifecycle.ts → node:fs` 与 `lifecycle.ts`/`tasks.ts` 的 `process.env`；`outbound-http-unified` 的 b6a 默认 fetch 文件改 `notifications.ts`；`check-size` 识别 15 对 rename（契约仍 148 路径/195 操作）；开发流程上 b6a 顶层不再以 JS/JSDoc 双轨维护，b6a/public、`src/http`/`src/entry`/`src/composition`/`src/infra`、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；公开/管理 API、通知渠道/事件/去重/投递、Webhook/邮件、主机告警、证书/到期、维护抑制、资源变更、18 个后台任务、生命周期关闭、访问日志字段、DB schema/迁移 SQL、前端均无变化。
- **批次 6e（b6a/public 7 文件迁 `.ts`，b6a 收口）**：`src/modules/b6a/public` 全部 7 个文件（`access`/`cache`/`content`/`plugin`/`source`/`tvbox-builder`/`util`，合计 1,570 行）由 `.js` 迁为同路径 `.ts`，补真实 TS 类型（公开请求/响应 seam、聚合与资源行、多密钥命中结果、内容缓存行与签名入参、`subscription_content_cache`/`aggregate_tvbox_cache` 行形状、TVBox spec 与构建结果按域本地 `interface`/`type` 单一定义，跨文件 `import type` 以 `.js` 说明符引用，未新增 `src/types` 文件）；外部/被动输入（`request.raw.url`/headers、聚合与 `config`、`accessKeyAuth.resolve` 结果、缓存行、TVBox spec、上游内容/渲染结果、错误对象、注入 `publicBase`/`publicSubstore`/`nodeStats`/db seam）先 `unknown`/宽松类型再由原有运行期守卫收窄；JSDoc 类型标签 0 → 0，业务/安全/why 注释零删除（`no-control-regex -- 剥离 C0/DEL 防日志注入` 保留），无 `any`/`as any`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入非空断言/`enum`/`namespace`/参数属性/新增 class/`as const`/`satisfies`；`as` 0 处（SQL 行与 JS seam 改为本地声明式接口，字段仍按既有守卫读取）；7 个文件归一化 AST（完整结构遍历，忽略注释/位置/格式）与 `a30142da` 的 base-dist **7/7 SAME**（负向对照改 1 个字符串/比较符/键序即 DIFF）；7 个 dist 模块 `import()` 成功、导出数 **6/10/1/2/1/2/7**、导出名/顺序/typeof/函数 `name`/`arity`/常量值/`Object.keys`/`Object.isFrozen` 与 base 逐项一致，`access` 的 `safeEqual` 仍为运行期再导出、`PUBLIC_RATE_LIMIT` 仍 `Object.freeze({max:120,windowMs:60_000,key:'ip'})`、`createPublicContent` **8 键**与 `createTvboxBuilder` **2 键**顺序一致；`/tmp` base-dist vs 本批 dist 直接矩阵 **27 组 0 差异**（访问判定/单 token 回退/多密钥 allowed+浅拷贝/404、token 顺序与不 trim、sha1/safeEqual/公开响应头/原始 path-query 回退、缓存成员/签名逐字段/30s fresh/300s 冷却/续期与全量保存/失败摘要状态映射+C0/DEL+≤1000、rules/rule format/booksource/file/profile/sub 主路径与 503/502/400/retry-partial/stale、source 子源/多仓/单仓/书源/opml/raw、plugin 7 路由族注册/旧后缀守卫/保留例外/ETag 哈希与 ≥400 移除/CORS、TVBox spec 字符串与对象/签名/inflight/内存与 SQLite 命中/revision 复核/stale/无效配置 500/单仓 JSON 末尾换行），全部使用临时 SQLite 桩、注入 seam 与本机回环，未访问真实站点/CDN/生产。静态治理同步：pilot 锁 62/0/62/**416**、include **421**、`--listFiles` **588 = 421 + 167**（新增 7 个 `.ts`、移出 0，传递 JS 仍 167）、modules **339 = 332 + 7**、B6A **22**；`b7-legacy-removal` 追加 7 个旧 public `.js` 不存在，b6a 顶层 **15 `.ts`/0 `.js`** + public **7 `.ts`/0 `.js`** + 递归 **22 `.ts`/0 `.js`** 分项断言；b2/b3a/runtime-deps/outbound/cookie/plugin/s6/function/node26/disable-comments 同步 339 与 b6a 22；`fastify-runtime-deps` 逐文件登记 `public/util.ts → node:crypto`、`public/plugin.ts → node:crypto` 与既有白名单 `@fastify/cors`/`@fastify/etag`，其余 5 个 `.ts` 的 `node:*`/`process.env` 为 0；`check-size` 识别 **7 对** `.js→.ts` rename（4 处热点函数（3 文件）≤57，按既有判例以带中文理由的 `prettier-ignore` 保持单行签名）；`contract:check` **148 路径/195 操作**与 MCP **24/37** 不变。规模：7 文件 ≤417（最大 `plugin`）、函数 ≤60；无新增 `size-exempt`/`format-exempt`/`layer-allowlist`/eslint disable。验证：`typecheck:backend` 0 error；`npm test`（dist） **2743 tests / 2708 pass / 0 fail / 35 skip**、`test:web` **203 files / 2007 tests**、`gate:dev` **12/12**；Dockerfile 仍 7 阶段，测试镜像 dist-only 且 `/health` 4.18.0、`dist/src/modules/b6a` 递归 22 `.js`/0 `.ts`；4.17 库挂载 `/health` 200 `4.18.0`、`db-migrate apply` **applied=0 skipped=7**；无新增运行时/开发依赖，`package*.json`/契约/迁移 SQL/`Dockerfile`/`web`/`e2e`/`src/{http,composition,infra,entry,types}`/`server.js` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 6e 不兼容变更（旧 → 新）**：`src/modules/b6a/public/{access,cache,content,plugin,source,tvbox-builder,util}.js`（共 7 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/modules/b6a/public/*.js`，不保留 `.js` 兼容文件/转出口；b6a 至此 **递归 22/22 `.ts`、0 `.js`**，批次 6 收口）；`typecheck:backend` 覆盖从 409 受检扩到 **416 受检 TS**（modules 332 → **339**：新增 b6a/public 7），仓库 TS 413 → **420**、include 414 → **421**，`--listFiles` 581 → **588**（新增 7 个 `.ts`、移出 0，传递加载 JS 仍 167）；`backend-typecheck-pilot` 锁 62/0/62/416/588 与 167 个传递 JS，B6A **22**、modules **339**；`b7-legacy-removal` 断言 b6a 顶层 15/0、public 7/0、递归 22/0；runtime-deps/sqlite/outbound/cookie/plugin/s6/function-size/disable-comments 的扫描集合 332 → 339；`fastify-runtime-deps` 逐文件登记 `public/util.ts → node:crypto` 与 `public/plugin.ts → node:crypto` + `@fastify/cors`/`@fastify/etag`；`check-size` 识别 7 对 rename（契约仍 148 路径/195 操作）；开发流程上 b6a 全目录不再以 JS/JSDoc 双轨维护，`src/http`/`src/entry`/`src/composition`/`src/infra`、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；公开链接/公开与管理 API、公开访问控制与多密钥、缓存签名与 30s/300s、内容生成与错误映射、TVBox 多仓/单仓/子源与缓存、ETag/CORS/限流/HEAD、DB schema/迁移 SQL、前端均无变化。
- **批次 7a（`src/http/fastify/contracts` 第一批 25 文件迁 `.ts`）**：contracts 字典序前 25 个文件（access-token 1、aggregates 5、ai-sampling 1、auth 1、b3c 8、b4 7、b5a-ai-chat 1、b5b-mcp-base 1，合计 4,382 行）由 `.js` 迁为同路径 `.ts`，为 schema/路由常量补真实 TS 类型（本地 `type Schema = Record<string, unknown>` 表达 schema 节点与 helper 参数/返回值，`RouteContract` 表达路由项；未新增 `src/types` 文件，无运行期语句/默认值/键序/导出变化）；schema 字段/keys/`required`（含顺序）/`enum`（含顺序）/pattern/上下界/`$ref`/`anyOf`/`additionalProperties`/`description` 逐字节冻结，b3c 域的字段名 `any` 原样保留（订阅视图 `flowHit`/`expireHit`/`any`/`reasons`）；`Object.freeze` **12 处**不加不减；`as`/`as const`/`satisfies` **0 处**，无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入 `!`/`enum`/`namespace`/参数属性/class/`console`/`process.env`/`node:*`/第三方 import/裸 `fetch(`/`undici`/动态 `import()`/`require()`；JSDoc 类型标签 0 → 0，业务/安全/why 注释删除 0（注释多重集 37 → 37）；25 个文件归一化 AST（完整结构遍历，忽略注释/位置/格式）与 `81429f72` 的 base-dist **25/25 SAME**（负向对照改 1 个字符串/键序/`required` 顺序/`enum` 顺序/pattern/删 `Object.freeze` 均 DIFF）；25 个 dist 模块 `import()` 成功、导出名/顺序/typeof/函数 `name`/`length`/键序/数组顺序/freeze 与 base 逐项一致（含 `b3c-view-schemas` 四个 `export *`、`aggregates-contracts` 再导出、`b5a` 配额错误码运行期 spread、`b3c-view-common`/`b5b-mcp-base` helper 矩阵 0 差异）；`contract:check` **148 路径/195 操作**、MCP **24/37** 不变，`contracts/openapi.json` 与 `web/src/lib/contracts/generated.ts` 零 diff（两次生成 SHA-256 相同）；`b3c-view-schemas` 的 4 个再导出与 registry `API_SCHEMAS` **324 键**/`API_ROUTES` **195 操作** 键序不变。静态治理同步：pilot 锁 62/0/62/**441**（62 shared + 15 platform + 339 modules + 25 contracts）、include **446**、仓库 TS **445**、`--listFiles` **616 = 446 + 170**（新增 25 个 contracts `.ts` + 3 个传递加载 JS：`common-contracts.js`/`resources-schemas.js`/`two-factor-contracts.js`，移出 0；contracts 不在 modules 计数内，modules 保持 **339**）；`b7-legacy-removal` 追加 25 个旧 contracts `.js` 不存在，contracts 目录 **25 `.ts`/24 `.js`**（7b 24 个逐名仍存在，不列为已删除）；b2/b3a/runtime-deps/outbound/disable/function/s6/node26/cookie/plugin 扫描集合覆盖 25 个 contracts `.ts`；`fastify-b4-data` 的 b4 contracts 根由 `.js` 扩为 `.js/.ts` 并断言 7 个 `.ts`；`vm-security` 两处源码读取改 `.ts`；`check-size` 识别 **25 对**同路径 rename、0 失败/0 新豁免、文件 ≤387/函数 ≤60；`docs/ai-assistant-mcp.md` 的 `b3c-contracts.js` 同步 `.ts`。验证：`typecheck:backend` 0 error；`npm test`（dist）**2743 tests / 2708 pass / 0 fail / 35 skip**、`test:web` **203 files / 2007 tests**、`gate:dev` **12/12**；Dockerfile 仍 7 阶段，测试镜像 dist-only 且 `/health` 4.18.0、`dist/src/http/fastify/contracts` **49 `.js`/0 `.ts`**；4.17 库挂载 `/health` 200 `4.18.0`、`db-migrate apply` **applied=0 skipped=7**；无新增运行时/开发依赖，`package*.json`/契约生成物/迁移 SQL/`Dockerfile`/`web`/`e2e`/7b 24 个 `.js`/`src/{composition,infra,entry,types}`/`server.js` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 7a 不兼容变更（旧 → 新）**：`src/http/fastify/contracts/{access-token-contracts,aggregates-contracts,aggregates-key-schemas,aggregates-routes-contracts,aggregates-schemas,aggregates-version-schemas,ai-sampling-contracts,auth-contracts,b3c-ai-schemas,b3c-book-source-schemas,b3c-check-schemas,b3c-contracts,b3c-subscription-schemas,b3c-tvbox-schemas,b3c-view-common,b3c-view-schemas,b4-common-contracts,b4-hosts-contracts,b4-hosts-routes-contracts,b4-maintenance-contracts,b4-monitors-contracts,b4-status-events-contracts,b4-status-pages-contracts,b5a-ai-chat-contracts,b5b-mcp-base-schemas}.js`（共 25 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/http/fastify/contracts/*.js`，不保留 `.js` 兼容文件/转出口；contracts 目录为 **25 `.ts` + 24 `.js`**，7b 其余 24 个仍 JS）；`typecheck:backend` 覆盖从 416 受检扩到 **441 受检 TS**（新增 contracts 25，modules 保持 339），仓库 TS 420 → **445**、include 421 → **446**，`--listFiles` 588 → **616**（新增 25 `.ts` + 3 个传递加载 JS，移出 0）；`backend-typecheck-pilot` 锁 62/0/62/441/616、contracts 25、modules 339、传递 JS 170；`b7-legacy-removal` 断言 contracts 25 `.ts` + 7b 24 `.js` 且 25 个旧 `.js` 不存在；`check-size` 识别 25 对 rename；开发流程上 contracts 第一批以 TS 单轨维护，7b 其余、`src/http` 顶层、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；管理 API/公开链接/字段/响应体/错误体、OpenAPI 与前端生成类型、registry 顺序/操作数、DB schema/迁移 SQL、前端均无变化。
- **批次 7b（`src/http/fastify/contracts` 其余 24 文件迁 `.ts`，contracts 收口）**：contracts 其余 24 个文件（`b5b-mcp-common-schemas`/`b5b-mcp-contracts`/`b5b-mcp-entity-schemas`/`b5b-mcp-request-schemas`/`b5b-mcp-response-schemas`/`b5b-mcp-routes-registry`/`b5b-mcp-view-schemas`、`backup-auto-contracts`、`common-contracts`、`holiday-contracts`、`index`、`logs-contracts`、`notifications-contracts`、`resources-ai-schemas`/`resources-contracts`/`resources-routes-contracts`/`resources-schemas`、`runtime-params`、`settings-contracts`、`subscriptions-contracts`/`subscriptions-routes-contracts`/`subscriptions-schemas`、`traffic-contracts`、`two-factor-contracts`，合计 4,850 行）由 `.js` 迁为同路径 `.ts`，为 schema/路由/registry 常量补真实 TS 类型（本地 `type Schema = Record<string, unknown>` 表达 schema 节点与本地 helper 参数/返回值，`subscriptions-schemas` 的 `obj` 用本地 `ObjectSchema` 保留 `.properties`/`.required` 运行期引用；未新增 `src/types` 文件；迁移后合计 4,872 行，新增 22 行均为类型别名/注解）；schema 字段/keys/`required`（含顺序）/`enum`（含顺序与 `null` 元素）/pattern/上下界/`const`/`anyOf`/`additionalProperties`/`description` 逐字节冻结；`MCP_MEMBER_CREATE/UPDATE` 的 `delete MEMBER_FIELDS.directEnabled`、`{ ...RESOURCE_AI, type: ['object','null'] }`/`{ ...RESOURCE_VIEW, type: [...] }` 覆盖顺序、`SUBSCRIPTION_DETAIL` 的 `...SUBSCRIPTION_SUMMARY.properties` 与 `[...required, ...]`、`dataOf`/`dataOfSchema`/`ok` 默认参数与键序、`runtime-params.isPositiveIdLiteral` 判定集合均原样；`Object.freeze` **13 处**不加不减；`as`/`as const`/`satisfies` **0 处**，无 `any`/`as any`/`<any>`/`any[]`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入 `!`/`enum`/`namespace`/参数属性/class/`console`/`process.env`/`node:*`/第三方 import/裸 `fetch(`/`undici`/动态 `import()`/`require()`；JSDoc 类型标签 0 → 0，业务/安全/why 注释删除 0（注释多重集 removed=0/added=0）；24 个文件归一化 AST（完整结构遍历，忽略注释/位置/格式）与 `ab9d4046` 的 base-dist **24/24 SAME**（负向对照改 1 个字符串/键序/`required` 顺序/`enum` 顺序/pattern/删 `Object.freeze` 均 DIFF）；24 个 dist 模块 `import()` 成功、导出名/顺序/typeof/函数 `name`/`length`/键序/数组顺序/freeze 与 base 逐项一致（含 `b5b-mcp-common-schemas` 门面再导出、`b5b-mcp-contracts` 的 `R` 命名空间与 `ROUTES` 运行期再导出、`subscriptions-contracts`/`resources-contracts` 再导出、`MCP_LIST_QUERY`/`MCP_EMPTY_BODY`/`EmptyBody`/`Pagination`/`PublicBaseView` 同绑定、`auth-contracts` → `two-factor-contracts` 运行期再导出）；`contract:check` **148 路径/195 操作**、MCP **24/37** 不变，`index.ts` 经 Node 类型剥离加载全部 49 个 contracts `.ts`，`contracts/openapi.json` 与 `web/src/lib/contracts/generated.ts` 三方（base/本批×2/committed）逐字节一致、零 diff；registry `API_SCHEMAS` **324 键**/`API_ROUTES` **195 操作**/`B3A_ROUTES` **30 条** 键序不变。静态治理同步：pilot 锁 62/0/62/**465**（62 shared + 15 platform + 339 modules + 49 contracts）、include **470**、仓库 TS **469**、`--listFiles` **637 = 470 + 167**（新增 24 个 contracts `.ts`；`common-contracts`/`resources-schemas`/`two-factor-contracts` 转为受检 TS、移出传递 JS，167 = 11 infra + 156 modules；contracts 不在 modules 计数内，modules 保持 **339**）；`b7-legacy-removal` 追加 24 个旧 contracts `.js` 不存在，contracts 目录 **49 `.ts`/0 `.js`**；`fastify-b5b-mcp-isolation` 契约图入口改 `b5b-mcp-contracts.ts` 并断言 7b 的 `.ts` 在图中；b2/b3a/runtime-deps/outbound/disable/function/s6/node26/cookie/plugin 扫描集合扩到 49 个 contracts `.ts`；`check-size` 识别 **24 对**同路径 rename、0 失败/0 新豁免、文件 ≤391（`index`）/函数 ≤60；`docs/coding-standards.md` 契约章节路径改 `.ts` 并把 contracts 移出 modules 括号。验证：`typecheck:backend` 0 error；定向契约/生成 9 文件 **47/47** + `backup-automation-doc` 3；静态/契约/扫描器 26 文件 **221/221**；`npm test`（dist）**2743 tests / 2708 pass / 0 fail / 35 skip**、`test:web` **203 files / 2007 tests**、`gate:dev` **12/12**；Dockerfile 仍 7 阶段，测试镜像 dist-only 且 `/health` 4.18.0、`dist/src/http/fastify/contracts` **49 `.js`/0 `.ts`**；4.17 库挂载 `/health` 200 `4.18.0`、`db-migrate apply` **applied=0 skipped=7**；无新增运行时/开发依赖，`package*.json`/契约生成物/迁移 SQL/`Dockerfile`/`web`/`e2e`/7a 25 个 `.ts`/`src/{composition,infra,entry,types}`/`server.js` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 7b 不兼容变更（旧 → 新）**：`src/http/fastify/contracts/{b5b-mcp-common-schemas,b5b-mcp-contracts,b5b-mcp-entity-schemas,b5b-mcp-request-schemas,b5b-mcp-response-schemas,b5b-mcp-routes-registry,b5b-mcp-view-schemas,backup-auto-contracts,common-contracts,holiday-contracts,index,logs-contracts,notifications-contracts,resources-ai-schemas,resources-contracts,resources-routes-contracts,resources-schemas,runtime-params,settings-contracts,subscriptions-contracts,subscriptions-routes-contracts,subscriptions-schemas,traffic-contracts,two-factor-contracts}.js`（共 24 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/http/fastify/contracts/*.js`，不保留 `.js` 兼容文件/转出口；contracts 目录 **49 `.ts` + 0 `.js`**，批次 7b 收口）；`typecheck:backend` 覆盖从 441 受检扩到 **465 受检 TS**（新增 contracts 24，modules 保持 339），仓库 TS 445 → **469**、include 446 → **470**，`--listFiles` 616 → **637**（新增 24 `.ts`；3 个 contracts 传递 JS 转为受检 TS、传递 JS 170 → 167）；`backend-typecheck-pilot` 锁 62/0/62/465/637、contracts 49、modules 339、传递 JS 167；`b7-legacy-removal` 断言 contracts 49 `.ts`/0 `.js` 且 49 个旧 `.js` 不存在；`contracts/index.ts` 成为 registry 入口；`check-size` 识别 24 对 rename；开发流程上 contracts 全目录以 TS 单轨维护，`src/http` 顶层与 `routes/**`、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；管理 API/公开链接/字段/响应体/错误体、OpenAPI 与前端生成类型、registry 顺序/操作数、DB schema/迁移 SQL、前端均无变化。
- **批次 7c（`src/http/fastify/routes` 前 21 文件迁 `.ts`）**：routes 文件名排序前 21 个文件（access-token-routes、aggregates-handlers/aggregates-key-handlers/aggregates-key-routes/aggregates-routes、ai-sampling-routes、audit-helper、b3b-helpers、b3c-ai/check-runs/check-view-routes、b4-external-helpers/external/hosts/maintenance/monitors/route-utils/status-events/status-pages-routes、b5a-ai-chat-routes、b5b-mcp-aggregations-handlers，合计 3,094 行）由 `.js` 迁为同路径 `.ts`，为路由注册/Fastify 请求/reply/上下文补本地结构类型（接口与类型别名只存在于编译期，运行期由 Fastify 注入；请求 body/query/params 用宽松/unknown 类型，转换与守卫 `Number()`/`Boolean()`/`String()`/`|| {}`/`?.`/`=== true` 逐字保留）；路由 method/path/operationId/注册顺序/config（rateLimit/accessLog）/preValidation/handler/schema 引用/导出面与 base 逐项一致；`as` 仅 `b4-route-utils` 的 5 处 registry 常量按字符串名查表 seam（类型层断言、运行期同一次属性读取，已在 03 逐条登记），无 `any`/`as any`/`<any>`/`any[]`/`Record<string, any>`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入 `!`/`enum`/`namespace`/参数属性/class/`console`/`process.env`/新增 `node:*`/第三方 import/裸 `fetch(`/`undici`/动态 `import()`/`require()`（既有 `node:stream`/`node:fs` 各 1 处保留）；JSDoc 类型标签 0 → 0，业务/安全/why 注释删除 0；21/21 归一化 AST 与 `b7a519e0` 的 base-dist **SAME**（负向对照改字符串/键序/删审计字段均 DIFF）；76 个导出名/顺序/typeof/函数 `name`/`length`/对象键序 0 差异；surface 路由 manifest **245/245** 逐条（method/url/config/preValidation/handler/schema 键序与 deref 结果）一致；`contract:check` **148 路径/195 操作**、MCP **24/37** 不变，`contracts/openapi.json` 与 `web/src/lib/contracts/generated.ts` 零 diff。静态治理同步：pilot 锁 **486**（62 shared + 15 platform + 339 modules + 70 http = 49 contracts + 21 routes）、include **491**、仓库 TS **490**、`--listFiles` **670 = 491 + 179**（新增 21 routes `.ts` + 12 个传递加载 JS：8 fastify 顶层 + 3 routes 7d helper + `public-status-page.js`，移出 0；routes 不并入 modules，modules 保持 **339**）；`b7-legacy-removal` 追加 21 个旧 routes `.js` 不存在并断言 routes **21 `.ts` + 20 个 7d `.js`**；b2/b3a/runtime-deps/outbound/disable/function/s6/node26/cookie/plugin 扫描集合覆盖 21 个 routes `.ts`（node 内置仅 b3c-ai `node:stream`、b4-external `node:fs`）；`fastify-b4-data` 的 b4 路由根过滤同时收 `.ts` 并断言 8 个路由根；`fastify-b3b-data-boundary`/`fastify-b3c-data-isolation`/`vm-security`/`fastify-b5a-isolation`/`fastify-b5b-mcp-isolation` 源码路径改 `.ts` 并新增图内断言；`check-size` 识别 **21 对**同路径 rename、0 失败/0 新豁免、文件 ≤448（b5b-mcp-aggregations-handlers）/函数 ≤60；`AGENTS.md`、`docs/coding-standards.md`、`scripts/lib/gate-steps.mjs` 计数统一为 70 http（49 contracts + 21 routes）/486/490/491/670。验证：`typecheck:backend` 0 error；本地 dist `routes 41 .js/0 .ts`、`/health` 4.18.0；`npm test`（dist）与 `test:web`、`gate:dev`（12/12）见 03；Dockerfile 仍 7 阶段、镜像 dist-only、4.17 库 `applied=0 skipped=7`；无新增运行时/开发依赖，`package*.json`/契约生成物/迁移 SQL/`Dockerfile`/`web`/`e2e`/contracts 49 `.ts`/7d 20 个 `.js`/http 顶层/`src/{composition,infra,entry,types}`/`server.js` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 7c 不兼容变更（旧 → 新）**：`src/http/fastify/routes/{access-token-routes,aggregates-handlers,aggregates-key-handlers,aggregates-key-routes,aggregates-routes,ai-sampling-routes,audit-helper,b3b-helpers,b3c-ai-routes,b3c-check-runs-routes,b3c-check-view-routes,b4-external-helpers,b4-external-routes,b4-hosts-routes,b4-maintenance-routes,b4-monitors-routes,b4-route-utils,b4-status-events-routes,b4-status-pages-routes,b5a-ai-chat-routes,b5b-mcp-aggregations-handlers}.js`（共 21 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/http/fastify/routes/*.js`，不保留 `.js` 兼容文件/转出口；routes 目录 **21 `.ts` + 20 `.js`**，其余 20 个属批次 7d 仍 JS）；`typecheck:backend` 覆盖从 465 受检扩到 **486 受检 TS**（新增 routes 21，modules 保持 339、contracts 保持 49），仓库 TS 469 → **490**、include 470 → **491**，`--listFiles` 637 → **670**（新增 21 `.ts` + 12 个传递加载 JS，传递 JS 167 → 179）；`backend-typecheck-pilot` 锁 62/15/339/49/21/70/486/491/490/670、传递 JS 179；`b7-legacy-removal` 断言 routes 21 `.ts`/20 `.js` 且 21 个旧 `.js` 不存在；`check-size` 识别 21 对 rename；开发流程上 routes 前 21 个以 TS 单轨维护，routes 其余 20 个、`src/http` 顶层、infra/composition/entry、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；管理 API/公开链接/字段/响应体/错误体/状态码、OpenAPI 与前端生成类型、registry 顺序/操作数、DB schema/迁移 SQL、前端均无变化。
- **批次 7d（`src/http/fastify/routes` 其余 20 文件迁 `.ts`，routes 收口）**：routes 其余 20 个文件（b5b-mcp-aggregations-routes/route-utils/routes/servers-handlers/servers-routes/tokens-routes、backup-auto-routes、holiday-routes、logs-routes、notifications-routes、pat-cookie-only、resources-ai/route-utils/routes/tvbox/version-routes、route-helpers、settings-routes、subscriptions-routes、two-factor-routes，合计 3,489 行）由 `.js` 迁为同路径 `.ts`，为路由注册/Fastify 请求/reply/上下文/服务 seam 补本地结构类型（接口与类型别名只存在于编译期，运行期由 Fastify 注入；请求 body/query/params 用宽松/unknown 类型，承重转换与守卫 `Number()`/`String(request.params.id) !== '0'`/`Object.hasOwn`/`|| {}`/`?.`/`=== true`/`Buffer.byteLength`/`Number.isInteger`/`errors.slice(0, 20)`/`Object.freeze` 逐字保留）；路由 method/path/operationId/注册顺序/config（rateLimit/bodyLimit）/preValidation/requestOptions/handler/schema 引用/导出面与 base 逐项一致；`as`/`as const`/`satisfies` **0 处**，无 `any`/`as any`/`<any>`/`any[]`/`Record<string, any>`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入 `!`/`enum`/`namespace`/参数属性/class/`console`/`process.env`/新增 `node:*`/第三方 import/裸 `fetch(`/`undici`/动态 `import()`/`require()`；JSDoc 类型标签 0 → 0，业务/安全/why 注释删除 0（两处 `eslint-disable-line no-control-regex` 原样保留）；20/20 归一化 AST 与 `0b978cfb` 的 base-dist **SAME**（负向对照改字符串/换键序/删审计字段均 DIFF）；20 模块导出面 0 差异（含 helper re-export 身份、`EmptyBodySchema`/`EMPTY_QUERY`/`EMPTY_BODY` 值别名与 `B5B_AUDIT_DETAIL_KEYS` frozen/键序）；helper/PAT 矩阵（send*/setEtag/conflictOrThrow/params*/filterAuditDetail/assertBuiltinBody/denyPat* 的 own-property/严格 true/403+reason/60 秒节流）SAME；7d 唯一操作 **103 条**（b5b 37 + backup 4 + holiday 6 + logs 4 + notifications 8 + resources 24 + settings 11（含 2FA 4）+ subscriptions 9；two-factor 4 不重复计）逐条一致，全 app `routeManifest` **289/289** 逐条一致；`contract:check` **148 路径/195 操作**、MCP **24/37** 不变，`contracts/openapi.json` 与 `web/src/lib/contracts/generated.ts` 零 diff。静态治理同步：pilot 锁 **506**（62 shared + 15 platform + 339 modules + 90 http = 49 contracts + 41 routes）、include **511**、仓库 TS **510**、`--listFiles` **690 = 511 + 179**（新增 20 routes `.ts` + `auth-routes.js` + `backup/{tar,constants}.js`，移出 3 个 routes helper JS：b5b-mcp-route-utils/pat-cookie-only/route-helpers；传递 JS 仍 179 = 11 infra + 159 modules + 9 fastify 顶层 + 0 routes；routes 不并入 modules，modules 保持 339）；`b7-legacy-removal` 追加 20 个旧 routes `.js` 不存在并断言 routes **41 `.ts` + 0 `.js`**；b2/b3a/runtime-deps/outbound/disable/function/s6/node26/cookie/plugin 扫描集合覆盖 41 个 routes `.ts`；`fastify-b3b-data-boundary` roots 改 `.ts`、`fastify-b5b-mcp-isolation` entry 改 `.ts` 并断言 route-utils/pat-cookie-only `.ts` 在图中；`pat-permissions` 新增 PAT 共享 seam 直接矩阵（own-property/严格 true/403+reason/60 秒节流）；`check-size` 识别 **20 对**同路径 rename、0 失败/0 新豁免、文件 ≤549（b5b-mcp-servers-handlers）/函数 ≤60；`AGENTS.md`、`docs/coding-standards.md`、`scripts/lib/gate-steps.mjs` 计数统一为 90 http（49 contracts + 41 routes）/506/510/511/690。验证：`typecheck:backend` 0 error；`npm test`（dist）与 `test:web`、`gate:dev`（12/12）见 03；Dockerfile 仍 7 阶段、镜像 dist-only routes 41 `.js`/0 `.ts`、`/health` 4.18.0；4.17 库 `applied=0 skipped=7`；无新增运行时/开发依赖，`package*.json`/契约生成物/迁移 SQL/`Dockerfile`/`web`/`e2e`/contracts 49 `.ts`/7c 21 个 routes/http 顶层/`src/{infra,composition,entry,types}`/`server.js` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 7d 不兼容变更（旧 → 新）**：`src/http/fastify/routes/{b5b-mcp-aggregations-routes,b5b-mcp-route-utils,b5b-mcp-routes,b5b-mcp-servers-handlers,b5b-mcp-servers-routes,b5b-mcp-tokens-routes,backup-auto-routes,holiday-routes,logs-routes,notifications-routes,pat-cookie-only,resources-ai-routes,resources-route-utils,resources-routes,resources-tvbox-routes,resources-version-routes,route-helpers,settings-routes,subscriptions-routes,two-factor-routes}.js`（共 20 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/http/fastify/routes/*.js`，不保留 `.js` 兼容文件/转出口；routes 目录 **41 `.ts` + 0 `.js`，routes 收口**）；`typecheck:backend` 覆盖从 486 受检扩到 **506 受检 TS**（新增 routes 20，modules 保持 339、contracts 保持 49），仓库 TS 490 → **510**、include 491 → **511**，`--listFiles` 670 → **690**（新增 20 `.ts` + `auth-routes.js` + `backup/{tar,constants}.js`，移出 3 个 routes helper JS；传递 JS 仍 179）；`backend-typecheck-pilot` 锁 62/15/339/49/41/90/506/511/510/690、传递 JS 179；`b7-legacy-removal` 断言 routes 41 `.ts`/0 `.js` 且 41 个旧 `.js` 不存在；`check-size` 识别 20 对 rename；开发流程上 routes 以 TS 单轨维护（41/41），`src/http` 顶层、infra/composition/entry、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；管理 API/公开链接/字段/响应体/错误体/状态码、OpenAPI 与前端生成类型、registry 顺序/操作数、DB schema/迁移 SQL、前端均无变化。
- **批次 7e（`src/http/fastify` 顶层 22 文件迁 `.ts`，fastify 顶层收口）**：fastify 顶层 22 个横切模块（access-log、auth、auth-routes、csrf、error-details、errors、external-framework、health、json-parser、pat-audit、pat-auth、pat-rate-limit、query-parser、query-semantics、rate-limit、request-guards、request-id、route-path、security、static、surface、text，合计 2,684 行）由 `.js` 迁为同路径 `.ts`，为 Fastify 插件选项/请求/reply/错误对象/raw 响应补本地 seam 与结构类型（接口、类型别名与 `declare module` 增强只存在于编译期，运行期由 Fastify 注入；承重条件与守卫 `=== false`/`=== true`/`!== undefined`/`=== null`/`??`/`|| {}`/`?.`/`Object.hasOwn`/`Object.create(null)`/`Number()`/`String()`/`Number.isInteger`/`Number.isFinite`/`Buffer.byteLength` 逐字保留）；插件注册顺序（cookie → requestId → security → access-log → auth → csrf → request-guards → rate-limit → errors → json-parser → query-semantics → surface）与 surface 内部顺序、hook 序列、错误映射、安全头/HSTS/CSP、CORS/OPTIONS、CSRF、限流桶与 429 头、静态文件路径安全、404/405/414、PAT 拒绝、访问日志与 requestId 全部不变；`as`/`as const`/`satisfies` **0 处**（`createApiError`/`withPatMeta` 用重载声明放宽外部入参，运行期同一函数），无 `any`/`as any`/`<any>`/`any[]`/`Record<string, any>`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`as unknown as`/外部输入 `!`/`enum`/`namespace`/参数属性/新增 class/会 emit 的类字段/`console`/`process.env`/新增 `node:*`/第三方 import/裸 `fetch(`/`undici`/动态 `import()`/`require()`；JSDoc 类型标签 1 → 0（唯一 `pat-auth` 的 `@returns` 删除），业务/安全/why 注释删除 0，既有 3 处 `eslint-disable-line no-control-regex` 原样保留；既有 3 处 class（`AuthServiceMissingError`、`SharedWindowStore`、`createSharedWindowStore` 匿名子类）只补类型、`declare` 字段不 emit，类名/原型/方法 arity/own-property 不变。22/22 归一化 AST 与 `57afd9bb` 的 base-dist **SAME**（负向对照改字符串/换键序/改常量/删审计字段 4/4 DIFF）；22 模块 **80 个导出**名称/顺序/typeof/函数 `name`/`length`/对象键序/数组顺序/class 原型与再导出身份 0 差异；全 app `routeManifest` **289/289** 与插件注册序列 **340/340** 逐条一致；`contract:check` **148 路径/195 操作**、MCP **24/37** 不变，`contracts/openapi.json` 与 `web/src/lib/contracts/generated.ts` 零 diff。静态治理同步：pilot 锁 **528**（62 shared + 15 platform + 339 modules + 112 http = 49 contracts + 41 routes + 22 fastify 顶层）、include **533**、仓库 TS **532**、`--listFiles` **703 = 533 + 170**（原 9 个 fastify 顶层传递 JS 转为受检 TS 并移出，传递 JS 170 = 11 infra + 159 modules + 0 http + 0 routes；fastify 顶层不并入 modules，modules 保持 339）；`b7-legacy-removal` 追加 22 个旧 fastify 顶层 `.js` 不存在并断言顶层 **22 `.ts` + 0 `.js`**、routes 41/0、contracts 49/0 不误伤；b2/b3a/runtime-deps/outbound/disable/function/s6/node26/cookie/plugin 扫描集合覆盖 22 个 fastify 顶层 `.ts`；`check-size` 识别 **22 对**同路径 rename、0 失败/0 新豁免、文件 ≤约 600/函数 ≤60；`AGENTS.md`、`docs/coding-standards.md`、`scripts/lib/gate-steps.mjs` 计数统一为 112 http（49 contracts + 41 routes + 22 fastify 顶层）/528/532/533/703。验证：`typecheck:backend` 0 error；`npm test`（dist）与 `test:web`、`gate:dev`（12/12）见 03；Dockerfile 仍 7 阶段、镜像 dist-only 顶层 22 `.js`/0 `.ts`、`/health` 4.18.0；4.17 库 `applied=0 skipped=7`；无新增运行时/开发依赖，`package*.json`/契约生成物/迁移 SQL/`Dockerfile`/`web`/`e2e`/contracts 49 `.ts`/routes 41 `.ts`/`src/{infra,composition,entry,types}`/`server.js` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 7e 不兼容变更（旧 → 新）**：`src/http/fastify/{access-log,auth,auth-routes,csrf,error-details,errors,external-framework,health,json-parser,pat-audit,pat-auth,pat-rate-limit,query-parser,query-semantics,rate-limit,request-guards,request-id,route-path,security,static,surface,text}.js`（共 22 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/http/fastify/*.js`，不保留 `.js` 兼容文件/转出口；fastify 顶层 **22 `.ts` + 0 `.js`，fastify 顶层收口**，`src/http/fastify` 递归 **112 `.ts` + 0 `.js`**）；`typecheck:backend` 覆盖从 506 受检扩到 **528 受检 TS**（新增 fastify 顶层 22，modules 保持 339、contracts 保持 49、routes 保持 41），仓库 TS 510 → **532**、include 511 → **533**，`--listFiles` 690 → **703**（原 9 个 fastify 顶层传递 JS 转为受检 TS，传递 JS 179 → 170）；`backend-typecheck-pilot` 锁 62/15/339/49/41/22/112/528/533/532/703、传递 JS 170；`b7-legacy-removal` 断言 fastify 顶层 22 `.ts`/0 `.js` 且 22 个旧 `.js` 不存在；`check-size` 识别 22 对 rename；开发流程上 fastify 顶层 22/22 以 TS 单轨维护，infra/composition/entry、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；管理 API/公开链接/字段/响应体/错误体/状态码、OpenAPI 与前端生成类型、registry 顺序/操作数、DB schema/迁移 SQL、前端均无变化。
- **批次 7f（`src/infra` 11 + `src/composition` 8 + `src/entry` 1 迁 `.ts`，批次 7 收口）**：infra 11 个文件（access-log-detail、banners、client-ip、config、errors、logger、outbound-http、passwords、proxy-socket、public-url、substore-embedded）+ composition 8 个（b3a/b3b/b3c/b4/b5a/b5b-services、fastify-app、runtime-services）+ entry 1 个（fastify-entry），合计 3,729 行，由 `.js` 迁为同路径 `.ts`；类型只存在于编译期（本地 seam/结构类型/`import type`/`declare` 字段不 emit）。统一出站固定 IP 连接、DNS 一次解析、pinned lookup、family 不匹配 `EAI_AGAIN` 失败关闭、fake-IP 仅域名、`allowPrivate` 边界、每请求 `Agent` 与正文销毁、AbortSignal 透传、无自有超时/重试、错误 400/502 与 `setOutboundFetchImpl` 替换点不变；client-ip 三通道（socket 标记 / `PROXY_SECRET` 常量时间比较 / `TRUST_PROXY` BlockList）、XFF 从右向左与失败关闭、X-Real-IP/socket 回落、主机名刷新失败移除不变；Sub-Store 子进程 env 白名单/敏感键删除/overrides 最后、127.0.0.1、ready 200ms×1500ms/30s、SIGTERM→4s→SIGKILL、退避 1s·2^(n-1) 上限 30s、60s 重置、状态六字段不变；代理 socket 残留清理/chmod 0666 仅告警/`TRUSTED_PROXY_SOCKET` 打标/启动 banner 不变；logger 脱敏顺序、access-log-detail 摘要与 499/费用键、passwords scrypt 与 `maskSecret`、public-url 校验与反代推导、`HttpError` 原型/own-property/code/statusCode 不变；composition 装配顺序、cross-cutting 顺序、`onClose` b5b→b4→b5a→b3c→b3b→dispose、runtime-services 38 键与创建顺序（b3c 最后）、env schema 8 键与 auth fail closed 不变；entry 启动/关闭链、内嵌失败回退、退出码 0/1、SIGINT/SIGTERM 幂等与清理预算 1750ms/5000ms 不变。20/20 归一化 AST 与 `bc7180e2` 的 base-dist **SAME**（负向对照改字符串/键序/数组序/常量 DIFF）；20 模块 **69 个导出**名称/顺序/typeof/函数 `name`/`length`/对象键序/数组顺序/`HttpError` 类名/原型/own-property 0 差异；静态治理同步：pilot 锁 **548 = 62 + 15 + 339 + 112 + 20**（infra 11 + composition 8 + entry 1）、include **553**、仓库 TS **552**、`--listFiles` **736 = 553 + 183**（11 个原 infra 传递 JS 转为受检 TS 并移出；composition/entry 首次进入 program 新拉入 24 个传递 JS：backup 16 + sampling 6 + ai-assistant/test-service 1 + monitor-hosts/rate-limiter 1，逐名登记）；`b7-legacy-removal` 追加 20 个旧 `.js` 不存在并断言 infra 11/0、composition 8/0、entry 1/0；b2/b3a/b3b/b3c/b4/b5a/b5b/runtime-deps/outbound/disable/function/s6/node26/cookie/plugin/layer-check 覆盖 20 个 `.ts` 且 modules 339/http 112 不混算；`check-size` 识别 **20 对**同路径 rename、0 失败/0 新豁免、文件 ≤600/函数 ≤60；`AGENTS.md`、`docs/coding-standards.md`、`docs/architecture.md`、`scripts/lib/gate-steps.mjs` 计数统一为 548/552/553/736。验证：`typecheck:backend` 0 error；`npm test`（dist）、`test:web`、`gate:dev` 见 03；Docker 7 阶段 dist-only（infra 11 `.js`/0 `.ts`、composition 8/0、entry 1/0）、`/health` 4.18.0、4.17 库 `applied=0 skipped=7`；无新增运行时/开发依赖、`package*.json` 零 diff；版本保持 4.18.0，不发布、不推送、不打 tag。
- **批次 7f 不兼容变更（旧 → 新）**：`src/infra/{access-log-detail,banners,client-ip,config,errors,logger,outbound-http,passwords,proxy-socket,public-url,substore-embedded}.js`、`src/composition/{b3a,b3b,b3c,b4,b5a,b5b}-services.js`、`src/composition/{fastify-app,runtime-services}.js`、`src/entry/fastify-entry.js`（共 20 个）→ 同路径 `.ts`（运行期产物仍为 `dist/src/{infra,composition,entry}/*.js`，不保留 `.js` 兼容文件/转出口；**infra 11/11、composition 8/8、entry 1/1，批次 7 收口**）；`typecheck:backend` 覆盖从 528 扩到 **548 受检 TS**（新增 20，modules 保持 339、contracts 49、routes 41、http 112），仓库 TS 532 → **552**、include 533 → **553**，`--listFiles` 703 → **736**（移出 11 个 infra 传递 JS、新拉入 24 个 modules 传递 JS）；`backend-typecheck-pilot` 锁 62/15/339/112/20/548/553/552/736、传递 JS 183；`b7-legacy-removal` 断言三目录 11/0、8/0、1/0 且 20 个旧 `.js` 不存在；`check-size` 识别 20 对 rename；开发流程上 infra/composition/entry 以 TS 单轨维护，`server.js`、`test/**`、`scripts/**` 仍为 JS（项目不是全量 TS）；管理 API/公开链接/字段/响应体/错误体/状态码、OpenAPI 与前端生成类型、DB schema/迁移 SQL、前端均无变化。

- **批次 8a（`test/a*.test.js` 38 文件迁 `.test.ts`）**：38 个 `test/a*.test.js`（access-key-logs、aggregate-*、ai-*、audit-*、auth-*，合计 20,096 行）同路径迁 `.test.ts`，由 Node 26 原生 type stripping 直接执行，只做类型层适配（参数/返回/局部类型、本地 `type`/`interface`、`import type`、类型层 `as`，无 `any`/`as any`/`@ts-*`/非空断言/`enum`/`namespace`/参数属性/装饰器），测试用例名/顺序/选项、断言方法与期望值、字符串/数字/阈值/超时/端口/临时目录/清理、skip 条件与文案全部不变（38 文件静态 `test()` 355 个、`ai-gateway-p5-realdata` 11 个条件 skip、`assert.*` 2,951 个均与迁移前一致）。`npm test` 运行器同时发现 `.test.js` + `.test.ts`，仍保持先 `build:backend`、`test/helpers/dist-register.mjs` dist loader、`--test-concurrency=4`、临时 `DATA_DIR` 与跑完清理、失败非 0。新增 `npm run typecheck:test`（`scripts/typecheck-test.mjs`，固定本地 tsc 7.0.2 + `tsconfig.test.json`：`allowJs:true`、`checkJs:false`、`noImplicitAny:true`，38 个 `.test.ts` 进入 program，未迁移 `.js`/`.mjs` 只载入不检查），并作为 `gate:dev` 非条件步骤位于 `typecheck:backend` 之后、`build:web` 之前（`gate:dev` 12 → 13 步；`gate:test` 不新增独立步骤）。契约测试同步运行器两后缀/构建前置/失败关闭、`typecheck:test` 步骤与顺序、`tsconfig.test.json` 有效选项；`scripts/public-check.mjs` 的 `EXPORT_STRUCTURE_TESTS` 指向 `test/ai-assistant-mcp-doc.test.ts`（列表仍 11 项、`export_failures=0`）。文件构成：`test/*.test.js` **285** + `.test.ts` **38** = 323；`test/**` **327 `.js` + 38 `.ts` = 365**（helpers/fixtures `.mjs` 4 个不计入，helpers/fixtures 零 diff）。无运行期行为、管理 API、公开链接、契约/生成物、DB schema/迁移 SQL、前端、Dockerfile、依赖或 `package-lock.json` 变化；本批不是 test 全量 TS（其余 285 个 `.test.js` 留 8b–8h），也不是全仓全量 TS；版本保持 4.18.0，不发布。
- **批次 8a 不兼容变更（旧 → 新）**：38 个测试源码 `test/a*.test.js` → 同基名 `test/a*.test.ts`（不保留 `.js` 兼容副本/转出口）；`npm test` 发现规则由「仅 `.test.js`」→「`.test.js` + `.test.ts`」（其余入口行为不变）；新增 `npm run typecheck:test`，`gate:dev` 由 12 步 → **13 步**（新增非条件 `typecheck:test`）；其余测试、`test/helpers/**`、`test/fixtures/**`、`scripts/**`、`server.js` 仍为 JS。

- **批次 8b（`test/b*.test.js` 33 文件迁 `.test.ts`）**：33 个 `test/b*.test.js`（b3c-fetch-security、b4-host-alert-config、b6a-*、b7-*、backend-dist-entry、backend-typecheck-pilot、background-tasks、backup-automation-*、backup-export，合计 10,893 行）同路径迁 `.test.ts`，由 Node 26 原生 type stripping 直接执行，只做类型层适配（参数/返回/局部类型、本地 `type`/`interface`、`import type`、类型层 `as`，无 `any`/`as any`/`@ts-*`/非空断言/`enum`/`namespace`/参数属性/装饰器），测试用例名/顺序/选项、断言方法与期望值、字符串/数字/阈值/超时/端口/临时目录/清理、skip 条件与文案全部不变（33 文件静态 `test()` 231 个、`b6a-monitor-notifications` 6 个 `{ skip: !PRIVATE_IP }` 条件 skip、`assert.*` 1,453 个均与迁移前一致）。`npm test` 运行器、`scripts/typecheck-test.mjs` 与 `tsconfig.test.json` 本批零 diff；`typecheck:test` program 由 38 个扩为 **71 个** `.test.ts`（a* 38 + b* 33，未迁移 `.js`/`.mjs` 只载入不检查），`gate:dev` 仍 **13 步**、`gate:test` 无独立步骤。契约测试同步：`dist-test-path-contract` 迁移前缀断言覆盖 a*+b*（33 个 b* `.test.ts`）且 `staticGovernance` 指向 `backend-dist-entry.test.ts`、`backup-automation-security.test.ts`；`scripts/public-check.mjs` 的 `EXPORT_STRUCTURE_TESTS` 指向 `test/b7-structure-invariants.test.ts`、`test/b7-legacy-removal.test.ts`（列表仍 11 项、`export_failures=0`）；`b7-residual-helpers` 的 `GUARD_WHITELIST` 指向 `b7-legacy-removal.test.ts`。文件构成：`test/*.test.js` **252** + `.test.ts` **71** = 323；`test/**` **294 `.js` + 71 `.ts` = 365**（helpers/fixtures 零 diff、0 `.ts`）。无运行期行为、管理 API、公开链接、契约/生成物、DB schema/迁移 SQL、前端、Dockerfile、依赖或 `package-lock.json` 变化；本批不是 test 全量 TS（其余 252 个 `.test.js` 留 8c–8h），也不是全仓全量 TS；版本保持 4.18.0，不发布。
- **批次 8b 不兼容变更（旧 → 新）**：33 个测试源码 `test/b*.test.js` → 同基名 `test/b*.test.ts`（不保留 `.js` 兼容副本/转出口）；`npm test` 发现规则与运行方式不变（仍 `.test.js` + `.test.ts`、先 build、dist loader、并发 4、临时 DATA_DIR）；`typecheck:test` 不变，program 由 38 → **71 个** `.test.ts`；`gate:dev` 仍 13 步；其余 252 个测试、`test/helpers/**`、`test/fixtures/**`、`scripts/**`、`server.js` 仍为 JS。


- **批次 8c（`test/{c,d,e,g,h,l}*.test.js` 29 文件迁 `.test.ts`）**：29 个 `test/{c,d,e,g,h,l}*.test.js`（c 7：check-no-new-js、内部流水线产物检查测试、check-size、ci-workflows、client-ip、community-files、contract-registry-ts；d 8：disable-comments、dist-test-path-contract、docker-vm-start、dockerfile-agent-build、dockerfile-db-cli、dockerfile-open-source、dockerfile-vm-bundle、docs-check；e 2：e2e-path-safety、english-docs；g 2：gate-test、gate-web-changes；h 2：handler-modules-p2cd-realdata、holidays-fetch-security；l 8：layer-check、legado-parse-characterization、legado-rules-parse-characterization、license-coverage、lint-changed、log-retention-cleanup、logger-redact、logger，合计 8,192 行）同路径迁 `.test.ts`，由 Node 26 原生 type stripping 直接执行，只做类型层适配（参数/返回/局部类型、本地 `type`/`interface`、`import type`、类型层 `as`，无 `any`/`as any`/`@ts-*`/非空断言/`enum`/`namespace`/参数属性/装饰器），测试用例名/顺序/选项、断言方法与期望值、字符串/数字/阈值/超时/端口/临时目录/清理、skip 条件与文案全部不变（29 文件静态 `test()` 308 个、`dockerfile-open-source` 4 个 root 条件 skip 与 `handler-modules-p2cd-realdata` 6 个 `REALTEST_DIR` 条件 skip、`assert.*` 1,225 个均与迁移前一致；归一化 AST 28/29 严格相同，`dist-test-path-contract` 的迁移集合断言/自身路径同口径变换后 29/29 相同）。运行器、`scripts/typecheck-test.mjs` 与 `scripts/lib/gate-steps.mjs` 本批零 diff；`typecheck:test` program 由 71 个扩为 **100 个** `.test.ts`（a* 38 + b* 33 + c/d/e/g/h/l* 29，未迁移 `.js`/`.mjs` 只载入不检查），`gate:dev` 仍 **13 步**、`gate:test` 无独立步骤；`tsconfig.test.json` 仅新增 `allowImportingTsExtensions: true`（`noEmit` 下单行、不 emit、无运行期影响，用于 `e2e-path-safety` 既有的 `../e2e/path-safety.ts` 说明符）。契约/公开清单同步：`dist-test-path-contract` 迁移前缀断言覆盖 a*+b*+c/d/e/g/h/l*、六组计数 7/8/2/2/2/8 与总数 100、自身路径 `.test.ts`；`scripts/public-check.mjs` 的 `EXPORT_STRUCTURE_TESTS` 中 docs-check/e2e-path-safety/dockerfile-vm-bundle/english-docs 四项指向 `.test.ts`（列表仍 11 项）；`scripts/open-source-manifest.json` 的内部排除项与 `open-source-manifest.test.js` 夹具同步为同基名 `.test.ts`；`b7-legacy-removal` 的 `IMPORT_FIXTURES` 指向 `layer-check.test.ts`。文件构成：`test/*.test.js` **223** + `.test.ts` **100** = 323；`test/**` **265 `.js` + 100 `.ts` = 365**（helpers/fixtures 零 diff、0 `.ts`）。无运行期行为、管理 API、公开链接、契约/生成物、DB schema/迁移 SQL、前端、Dockerfile、依赖或 `package-lock.json` 变化；本批不是 test 全量 TS（其余 223 个 `.test.js` 留 8d–8h），也不是全仓全量 TS；版本保持 4.18.0，不发布。
- **批次 8c 不兼容变更（旧 → 新）**：29 个测试源码 `test/{c,d,e,g,h,l}*.test.js` → 同基名 `test/*.test.ts`（不保留 `.js` 兼容副本/转出口）；`npm test` 发现规则与运行方式不变（仍 `.test.js` + `.test.ts`、先 build、dist loader、并发 4、临时 DATA_DIR）；`typecheck:test` 命令与 `gate:dev` 13 步不变，program 由 71 → **100 个** `.test.ts`；`tsconfig.test.json` 新增 `allowImportingTsExtensions: true`（仅测试配置、`noEmit`、不 emit、无运行期影响）；其余 223 个测试、`test/helpers/**`、`test/fixtures/**`、`scripts/**`、`server.js` 仍为 JS。

- **批次 8d（`test/f*.test.js` 前 62 文件迁 `.test.ts`）**：62 个 `test/fastify-*.test.js`（ai 1：ai-sampling；auth 1：auth-order；b1 11：404-405、access-log、auth、body-query、csrf、errors、rate-limit、request-id、security-headers、two-factor、uri-too-long；b2 8：backup-restore、baseline-schema、boundary、migration-runner、migrator、report、sanitized-drill、secret-key；b3a 9：auth、contract、db、holidays、isolation、logs、secrets、settings-actions、settings；b3b 12：aggregate-links、aggregates、contract、data-boundary、injection、notifications、resources-ai、resources-crud、resources-import、resources-tvbox、resources-versions、subscriptions；b3c 8：ai-admin、check-export、check-runs、check-views、contract、data-isolation、security、tvbox-cap；b4 12：agent-assets、contracts、data、framework-errors、host-report、host-token、hosts、install-links、maintenance-windows、monitor-assertions、monitors、status-events，合计 21,561 行）同路径迁 `.test.ts`，由 Node 26 原生 type stripping 直接执行，只做类型层适配（参数/返回/局部类型、本地 `type`/`interface`、`import type`、类型层 `as`，无 `any`/`as any`/`@ts-*`/非空断言/`enum`/`namespace`/参数属性/装饰器），测试用例名/顺序/选项、断言方法与期望值、字符串/数字/阈值/超时/端口/临时目录/清理、skip 条件与文案全部不变（62 文件静态 `test()` 494 个、`assert.*` 3,675 个、0 静态 skip 均与迁移前一致；`b4-status-events` 的局部变量 `skip` 非测试 skip；去类型归一化 AST 60/62 严格相同，其余 2 个仅 4 处 ESLint `prefer-const` 的 `let`→`const`（`b3b-subscriptions` clock ×2、`b4-monitors` data/res），同口径变换后 62/62 相同；62 文件逐文件 TAP 用例名/顺序/SKIP 与 base 一致）。运行器、`scripts/typecheck-test.mjs`、`scripts/lib/gate-steps.mjs` 与 `tsconfig.test.json` 本批零 diff；`typecheck:test` program 由 100 个扩为 **162 个** `.test.ts`（a* 38 + b* 33 + c 7 + d 8 + e 2 + f* 62 + g 2 + h 2 + l 8，未迁移 `.js`/`.mjs` 只载入不检查），`gate:dev` 仍 **13 步**、`gate:test` 无独立步骤。契约/公开清单同步：`dist-test-path-contract` 迁移前缀断言覆盖 a*+b*+c/d/e/f/g/h/l*、七组计数 7/8/2/62/2/2/8 与总数 **162**，`staticGovernance` 白名单指向 `test/fastify-b2-boundary.test.ts`；`scripts/public-check.mjs` 的 `EXPORT_STRUCTURE_TESTS` 中 `fastify-b2-report` 指向 `.test.ts`（列表仍 11 项、`export_failures=0`），`public-check.test.js` 新增对应 `.ts` 在清单/旧 `.js` 不残留/清单仍 11 项断言。文件构成：`test/*.test.js` **161** + `.test.ts` **162** = 323；`test/**` **203 `.js` + 162 `.ts` = 365**（helpers/fixtures 零 diff、0 `.ts`）。无运行期行为、管理 API、公开链接、契约/生成物、DB schema/迁移 SQL、前端、Dockerfile、依赖或 `package-lock.json` 变化；本批不是 test 全量 TS（其余 161 个 `.test.js` 留 8e–8h），也不是全仓全量 TS；版本保持 4.18.0，不发布。
- **批次 8d 不兼容变更（旧 → 新）**：62 个测试源码 `test/fastify-*.test.js` → 同基名 `test/*.test.ts`（不保留 `.js` 兼容副本/转出口；第 63 个 `fastify-b4-status-page.test.js` 及其后 `f*` 留 8e）；`npm test` 发现规则与运行方式不变（仍 `.test.js` + `.test.ts`、先 build、dist loader、并发 4、临时 DATA_DIR）；`typecheck:test` 命令与 `gate:dev` 13 步不变，program 由 100 → **162 个** `.test.ts`；`EXPORT_STRUCTURE_TESTS` 仍 11 项，`fastify-b2-report` 由 `.test.js` → `.test.ts`；`dist-test-path-contract` 的 `staticGovernance` 白名单由 `fastify-b2-boundary.test.js` → `.test.ts`；`test/*.test.js` 223 → **161**、`.test.ts` 100 → **162**；`test/**` 265 `.js` + 100 `.ts` → **203 `.js` + 162 `.ts`**；其余 161 个测试、`test/helpers/**`、`test/fixtures/**`、`scripts/**`、`server.js` 仍为 JS。

- **批次 8e（`test/f*.test.js` 其余 62 文件迁 `.test.ts`）**：62 个 `test/f*.test.js`（b4 2：status-page、streaming-head；b5a 10：ai-chat、ai-tools、cc-audio、cc-chat、cc-external、cc-messages、cc-nonchat、cc-probe、cc-video、isolation；b5b 11：mcp-aggregations、mcp-contracts、mcp-data、mcp-external、mcp-gateway-rpc、mcp-gateway-sse、mcp-hardening、mcp-isolation、mcp-servers、mcp-token-security、mcp-tokens-export；b6a 1：public-errors；fastify 其他 11：contract-drift、contract-generation、cookie-contract、env-schema、legacy-paths-404、no-plugin-effects、runtime-deps、schema-migrations、skeleton、static-contract、version-decoupling；file 2：file-aggregate、file-aggregate-public；fixture 21：audit、domain-denylist、instance、mcp-tool-names、multimatch、p2data-r5/r6/r7/r8/r9、perf、publish-safety、raw-sanitize、schema-policy、security-rework、sensitive-keys、snapshot、snapshot-cli、token-formats、url-scheme、v1-ciphertext-scan；format 1：format-changed；function 3：function-size-s6-6c/7b/7c，合计 18,312 行）同路径迁 `.test.ts`，由 Node 26 原生 type stripping 直接执行，只做类型层适配（参数/返回/局部类型、本地 `type`/`interface`、`import type`、类型层 `as`，无 `any`/`as any`/`@ts-*`/非空断言/`enum`/`namespace`/参数属性/装饰器），测试用例名/顺序/选项、断言方法与期望值、字符串/数字/阈值/超时/端口/临时目录/清理、skip 条件与文案全部不变（62 文件静态 `test()` 403 个、`assert.*` 3,040 个、1 个静态条件 skip（`fixture-perf`）与 2 个运行期 `t.skip`（`fixture-audit`/`fixture-instance`）均与迁移前一致；去类型归一化 AST 59/62 严格相同，其余 3 个为登记的运行期等价差异：`b5a-cc-chat` 的 `failStatus` 与 `b5a-cc-messages` 的 `mode` 为 ESLint `prefer-const` 的 `let`→`const`，`b5a-cc-external` 的局部数组 `target`→`a`（受单函数 60 行上限与 Prettier 行宽约束，运行期等价）；同口径变换后 62/62 相同；62 文件逐文件 TAP 用例名/顺序/SKIP 与 base 一致）。**3 处函数规模测试自扫描路径随 rename 更新**：`function-size-s6-6c`/`7b`/`7c` 各 1 处 `<self>.test.js` → `<self>.test.ts`（伪造样本字符串不变）。运行器、`scripts/typecheck-test.mjs`、`scripts/lib/gate-steps.mjs` 与 `tsconfig.test.json` 本批零 diff；`typecheck:test` program 由 162 个扩为 **224 个** `.test.ts`（a* 38 + b* 33 + c 7 + d 8 + e 2 + f* 124 + g 2 + h 2 + l 8，未迁移 `.js`/`.mjs` 只载入不检查），`gate:dev` 仍 **13 步**、`gate:test` 无独立步骤。契约同步：`dist-test-path-contract` 的 f 组计数 62 → **124**、总数 162 → **224**，注释同步 8e；既有前缀/双轨/构建前置/失败关闭/自身路径断言保留；`EXPORT_STRUCTURE_TESTS` 仍 11 项、`public-check.test.js`/`scripts/public-check.mjs` 零 diff。文件构成：`test/*.test.js` **99** + `.test.ts` **224** = 323；`test/**` **141 `.js` + 224 `.ts` = 365**（helpers/fixtures 零 diff、0 `.ts`）。无运行期行为、管理 API、公开链接、契约/生成物、DB schema/迁移 SQL、前端、Dockerfile、依赖或 `package-lock.json` 变化；本批不是 test 全量 TS（其余 99 个 `.test.js` 留 8f–8h，helpers/fixtures 留 8i），也不是全仓全量 TS；版本保持 4.18.0，不发布。

- **批次 8e 不兼容变更（旧 → 新）**：62 个测试源码 `test/f*.test.js` → 同基名 `test/*.test.ts`（不保留 `.js` 兼容副本/转出口；`test/f*.test.js` 归 0、`test/f*.test.ts` 62 → **124**）；3 个函数规模测试自扫描路径 `<self>.test.js` → `<self>.test.ts`（伪造样本文件名不变）；`npm test` 发现规则与运行方式不变（仍 `.test.js` + `.test.ts`、先 build、dist loader、并发 4、临时 DATA_DIR）；`typecheck:test` 命令与 `gate:dev` 13 步不变，program 由 162 → **224 个** `.test.ts`；`test/*.test.js` 161 → **99**、`.test.ts` 162 → **224**；`test/**` 203 `.js` + 162 `.ts` → **141 `.js` + 224 `.ts`**；`EXPORT_STRUCTURE_TESTS` 仍 11 项；其余 99 个测试、`test/helpers/**`、`test/fixtures/**`、`scripts/**`、`server.js` 仍为 JS。

### 4.17.0（2026-12-10）

platform 类型化收口 + shared 类型化第一批：`src/platform` 剩余 5 个文件（`backup.js`、`restore.js`、`migrator/etl.js`、`migrator/verify.js`、`migrator/migrator.js`，约 1,350 行）纳入 `checkJs + noImplicitAny`（217 → 0 error，4.16.0 同口径 219），`src/platform` 全部 15 个文件纳入检查；随后把 `src/shared` 非 ai 顶层 22 个文件（1,668 行）纳入同一检查，190 → 0 error，`src/shared` 顶层 25 个 JS 全部纳入。无运行期行为、契约、DB、前端、依赖与公开链接变化。**4.16.0 未单独发布，本版本一并包含其 platform 基线扩面与 `node:sqlite` 本地声明改动；发布版本以 `package.json` 4.17.0 为准，上一已发布版本为 4.15.0。**

- **扩面范围**：`tsconfig.backend.json` 的 include 在 4.16.0 的 3 个 `src/shared` + 6 个 `src/platform` + 本地声明基础上，先纳入迁移 CLI 规划/映射/报告/预检 4 个文件（42 → 0 error），再纳入 platform 剩余 5 个文件（217 → 0 error），最后纳入 shared 非 ai 顶层 22 个文件（190 → 0 error）；最终为 3 shared 试点 + 22 shared 顶层 + 15 platform + 声明（共 41 项；`--listFiles` 实际检查 40 个仓库 JS + 1 个声明），`src/platform` 15/15 与 `src/shared` 顶层 25/25 全部在范围内，剩余 37 个 `src/shared/ai/**` 文件未纳入。`strict: false` 与 strict 家族选项、本地声明均不变。
- **shared 第一批（非 ai 顶层 22 文件）**：基线 190 error（`opml.js` 56、`slug.js` 28、`resource-aggregate-links.js` 26、`redirect-headers.js` 21、`aggregate-node-drop.js` 10 等；分类 TS7006 134、TS7031 29、TS2339 9、TS7053 6、TS7005 6、TS7019 3、TS7018 2、TS7034 1）全部通过 JSDoc 修复到 0；仅新增注释（含少量 JSDoc 类型断言与局部 `@type` 收窄、`isPlainObject` 返回值 boolean 注释），未改运行期。剩余 37 个 `src/shared/ai/**` 文件基线 583 error / 5,786 行（holidays 4 文件/43、pricing 9/126、ai 顶层 6/202、protocol 18/212），下一批建议先 `ai/protocol`（叶子组，18 文件/212 错）再 `ai/holidays+pricing`（13 文件/1,837 行/169 直接错；pricing 传递依赖 protocol），最后 `ai` 顶层 6 文件/202 错；本版本不纳入。
- **门禁变化（旧 → 新）**：`gate:dev` 的后端类型检查范围由 3 个 shared + 15 个 platform（实际 18 个仓库 JS）扩到 3 个 shared 试点 + 22 个 shared 顶层 + 15 个 platform（实际 40 个仓库 JS + 1 个声明）；单次 `typecheck:backend` 实测约 0.1–0.2 秒（目标 <1 秒、硬上限 5 秒）。修改任一 shared 顶层或 platform 文件出现新的隐式 any 会在提交前被阻断。`npm run typecheck` 保持 web-only。
- **零运行期变更**：platform 5 文件与 shared 顶层 22 个新增文件中 20 个有 JSDoc 注释改动（2 个基线已 0 未改），均未改运行期（含 JSDoc 类型断言、局部 `@type` 收窄与 `isPlainObject` 返回值 boolean 注释）；去注释后 AST：shared 22/22 与开工快照一致、21 个未受前序波次影响文件与 base `899a8cc` 一致、`agent-version.js` 相对 base 仅 `AGENT_VERSION` `4.15.0 → 4.17.0`（前序版本位点）；platform 5 文件与 base 逐文件一致；无 `@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`any` 压制；无 import/export、可执行语句、契约、DB schema/迁移 SQL、前端、环境变量变化。
- **基线（任务产物 03-dev.md）**：platform 5 文件修复前 217 error（当前树；4.16.0 同口径 219），修复后 0；shared 22 文件逐文件 190 → 0；platform 15/15 与 shared 顶层 25/25 全部 0 error。契约测试 `test/backend-typecheck-pilot.test.js` 的受检集合同步为 3 shared 试点 + 22 shared 顶层 + 15 platform，并新增 `src/shared/ai/**` 前缀排除与 37 文件计数断言（`src/shared` 全部 JS = 25 已纳入 + 37 排除），保留「移除本地声明必须失败」负向探针。全量 `strict` 仍不启用。
- **版本与文档**：`package.json`、`package-lock.json`、README、`README.en.md`、`src/modules/mcp-server/core/constants.js` 兜底与 `src/shared/agent-version.js` 统一 4.17.0；`contracts/openapi.json` 仅 `info.version` 变化。`AGENTS.md` 命令表、`docs/coding-standards.md` §24/§24.1 与 `scripts/lib/gate-steps.mjs` 注释同步为「25 个 shared 顶层（3 个试点 + 22 个本批）+ 15 个 platform（全部）」，并注明剩余 37 个 `src/shared/ai/**` 未纳入；契约测试锁定 include（41 项）、shared 顶层 25/25、platform 15/15、ai 前缀排除与 37 文件计数。4.16.0 段保留原样，未改写。
- **不兼容变更（旧 → 新）**：无运行期、接口、链接、配置与数据变更；仅开发门禁的后端类型检查范围扩大（4.15.0 已发布基线：3 个 shared 试点，实际 3 个仓库 JS → 3 个 shared 试点 + 22 个 shared 顶层 + 15 个 platform，实际 40 个仓库 JS + 声明）；shared 纳入状态由 3/25 顶层扩到 25/25，剩余 37 个 `src/shared/ai/**` 未纳入并在契约测试中显式排除；修改这 25 个 shared 顶层文件需保持 `noImplicitAny` 0 error。
- **回退**：把 `tsconfig.backend.json` 的 include 还原为 3 shared 试点 + 15 platform + 声明（19 项），移除 shared 22 个文件的 JSDoc 改动，并还原契约测试/文档/CHANGELOG 即可；保留 4.16.0 与 platform 收口改动；无数据迁移、无配置变更。若 4.17.0 已发布，生产回滚到上一已发布镜像 4.15.0（4.16.0 从未有生产镜像）。

### 4.16.0（2026-12-09）

platform 类型化扩面：新增仓库内 `node:sqlite` 本地类型声明补上 `@types/node` 缺失的 `Database`，把 `src/platform` 基线子集（`db.js`、`errors.js`、`database-file.js` 及其传递导入 `crypto.js`、`migrations/runner.js`、`migrations/sql-guard.js`，共 6 文件 / 1000 行）纳入 `checkJs + noImplicitAny`，6 文件从 124 error 修复到 0 error。无运行期行为、契约、DB、前端、依赖与公开链接变化。

- **扩面范围**：`tsconfig.backend.json` 的 include 在 4.15.0 的 3 个 `src/shared` 试点文件之外新增 6 个 `src/platform` 文件与本地声明；`strict: false` 与 strict 家族选项保持 4.15.0 口径不变，仅 `noImplicitAny: true`。`src/platform` 其余 9 文件不在本批（基线见下）。
- **本地声明（新增 `types/node-sqlite.d.ts`）**：Node 26 运行期 `node:sqlite` 导出 `Database` 且 `Database === DatabaseSync`，但 `@types/node@26.6.7` 只声明 `DatabaseSync`（TS2305）；声明以 `export { DatabaseSync as Database }` 等价复用上游类型，不复制签名、不改运行期 import，并附 3 个仅供 JSDoc 引用的全局类型别名（`NodeSqliteDatabase`/`NodeSqliteOutputValue`/`NodeFsDirent`，避免业务注释出现 `import(...)` 被导入图扫描误判）。维护口径：不用 `any`/压制指令；Node 或 `@types/node` 升级后按声明头复核（复核基线 Node v26.13.0、@types/node 26.6.7）；上游一旦声明 `Database` 即删除该文件与 include。
- **门禁变化（旧 → 新）**：`gate:dev` 的后端类型检查范围由 3 个 `src/shared` 文件扩到 3 个 shared + 6 个 platform（含传递导入，实际检查 9 个仓库 JS 文件）；单次 `typecheck:backend` 实测约 0.22 秒（4.15.0 约 0.20 秒）。修改这 6 个 platform 文件出现新的隐式 any 会在提交前被阻断。`npm run typecheck` 保持 web-only。
- **零运行期变更**：6 个 platform 文件只有 JSDoc 注释变化（3 处 JSDoc 类型断言 + 2 处局部 `@type` 变量注释，用于把 SQL `Record<string, SQLOutputValue>` 收窄为已知字符串列与 token 字面量联合）；去注释后 AST 与 4.15.0 逐文件一致，`src/**` 除版本位点外无可执行代码 diff；无 `@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`any`。
- **基线（任务产物 03-dev.md）**：platform 剩余 9 文件（`backup.js`、`restore.js`、`migrator/*.js`，2180 行）261 error，其中隐式 any 类 240（92.0%）、属性/签名 19、缺失声明 0、其他 2；本地声明同时消除了这些文件在无声明口径下的 29 处 `Database` 缺失声明错误（290 → 261：19 TS2304 + 4 TS2305 + 6 连带 TS7006）。下一批先闭合 platform 剩余 9 文件；全量 `strict` 仍不启用。
- **版本与文档**：`package.json`、`package-lock.json`、README、`README.en.md`、`src/modules/mcp-server/core/constants.js` 兜底与 `src/shared/agent-version.js` 统一 4.16.0；`contracts/openapi.json` 仅 `info.version` 变化。`AGENTS.md` 命令表与 `docs/coding-standards.md` §24/§24.1 同步检查范围与本地声明维护口径；契约测试 `test/backend-typecheck-pilot.test.js` 锁定 include 范围、声明存在与「移除声明即失败」。
- **不兼容变更（旧 → 新）**：无运行期、接口、链接、配置与数据变更；仅开发门禁的后端类型检查范围扩大（3 个 shared 文件 → 9 个文件），修改这 6 个 platform 文件需保持 `noImplicitAny` 0 error。
- **回退**：删除 `types/node-sqlite.d.ts`、把 `tsconfig.backend.json` include 还原为 3 个 shared 文件，并还原 JSDoc/契约测试/文档/版本/CHANGELOG 即可；无数据迁移、无配置变更。也可整体 revert 到 4.15.0。


### 4.15.0（2026-12-09）

后端 JSDoc + checkJs 试点：为 `src/shared/net-guard.js`、`safe-target.js`、`csv.js` 三个纯函数模块补 JSDoc 类型，新增独立 `npm run typecheck:backend`（`tsconfig.backend.json`，allowJs + checkJs + noEmit + `noImplicitAny`）并接入 `gate:dev`。无运行期行为、契约、DB、前端、依赖与公开链接变化。

- **试点范围**：仅 `src/shared/net-guard.js`、`src/shared/safe-target.js`、`src/shared/csv.js`（共 297 行）；`tsconfig.backend.json` 的 include 固定这 3 个文件，`strict: false` 且仅启用 `noImplicitAny: true`，`skipLibCheck: true`、`module/moduleResolution: nodenext`、`target: es2022`、`types: ["node"]`。其余 strict 家族选项逐个关闭（口径与理由见任务产物 03-dev.md；后续扩面建议 `noImplicitThis` → `strictNullChecks` 按模块分批）。
- **门禁变化（旧 → 新）**：`gate:dev` 在 `contract:check` 与 `build:web` 之间新增 `typecheck:backend` 步骤（native tsc 7.0.2，单次实测约 0.2 秒）；试点文件出现新的隐式 any 会在提交前被阻断，需补 JSDoc。`npm run typecheck` 保持 web-only，不合并入口。
- **零运行期变更**：3 个试点文件只有 JSDoc 注释新增，去注释后 AST 与 4.14.0 逐文件一致；`src/**` 除版本位点外无可执行代码 diff；无 `@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`any` 压制。
- **基线数据（任务产物 03-dev.md）**：试点 3 文件修复前 28 error（297 行）；`src/platform` 子集（db/errors/database-file 及传递依赖 6 文件 1000 行）124 error；全后端（733 文件 114,971 行）15,523 error，约 90.8% 为隐式 any；耗时均 <1 秒。扩面按模块分批，不一次性 `strict: true`。
- **版本与文档**：`package.json`、`package-lock.json`、README、`README.en.md`、`src/modules/mcp-server/core/constants.js` 兜底与 `src/shared/agent-version.js` 统一 4.15.0；`contracts/openapi.json` 仅 `info.version` 变化；`AGENTS.md` 命令表与 `docs/coding-standards.md` §24 门禁清单登记 `typecheck:backend`。
- **依赖**：无新增/变更，运行时依赖白名单仍 15 项。
- **不兼容变更（旧 → 新）**：无运行期、接口、链接、配置与数据变更；仅开发门禁新增后端试点类型检查步骤。
- **回退**：删除 `tsconfig.backend.json`、`scripts/typecheck-backend.mjs` 与 package script，移除 `GATE_DEV_STEPS` 的 `typecheck:backend` 条目并还原 JSDoc/版本/CHANGELOG 即可；无数据迁移、无配置变更。仅需解除门禁时可只移除该 gate 步骤（JSDoc 不影响运行期）。

### 4.14.0（2026-12-09）

契约单一事实来源收口：`src/http/fastify/contracts/` 的 registry（`API_ROUTES`/`API_SCHEMAS`）本就是 `/api/v1` 契约唯一来源，本次把 6 个路由文件残留的内联 param/query schema 收敛回 registry 与共享运行时模块，并新增漂移测试锁定「运行期校验 = 已发布 OpenAPI」。外部契约、前端、DB、错误码与依赖均不变。

- **运行期 schema 收口**：resources 的 `id`/`versionId`/`keyId` 路径参数不再各文件重复定义，统一引用 `contracts/runtime-params.js` 的共享字符串 pattern `^[1-9][0-9]{0,11}$`；hosts/monitors 的 metrics query 改用 registry 的 `B4_METRICS_QUERY`（`range` 枚举 `1h/24h/7d/30d`、`step` 整数 30–86400，query 严格转换仍由既有 query 语义负责）。registry/OpenAPI 的 resources params 仍为 `integer, minimum 1`，未改语义。
- **404 优先保留（06-decision-01）**：metrics 仍先判实体存在性（未知 id → 404），再由 AJV 校验 query（存在 id + 非法 range/step → 422）。实现改为路由 `preValidation` 提前查实体（AJV 校验在其后执行），未知 id + 非法 query 不会变成 422。
- **漂移测试**：新增 `test/fastify-contract-drift.test.js`，以 `routeManifest` 对本次 6 个文件注册的操作比较 `params`/`querystring`/`body`：query/body 与 registry 常量解引用后深度相等；路径参数断言运行期字符串 pattern 与 OpenAPI `integer ≥1` 语义等价（正整数 1–12 位、无前导零）。失败信息含 operationId/method/path/组件名/首个差异路径/期望/实际。
- **行为变化（旧 → 新，均为内部校验对齐，不改变外部契约）**：① 资源 id 族接受集合不变（规范十进制正整数通过；`abc`、`0`、`1.5`、`+1`、`-1`、`01`、13 位及以上仍 422），仅 schema 来源从各路由内联改为共享模块；② metrics 非法 `range`/`step` 仍在存在实体时 422、未知 id 仍 404，错误体仍为 `validation_failed` + `fieldErrors` 指向 `query.range`/`query.step`，但错误 message 由业务文案改为统一校验文案（顶层 `请求参数校验未通过`、fieldErrors `字段校验未通过`）；空的 `step=` 由「按缺省处理 200」收紧为 422（`step` 声明为整数，空串不是合法整数）。
- **保持不变**：API 路径/方法/operationId/参数与响应语义、公开链接、前端生成类型（`web/src/lib/contracts/generated.ts` 逐字节不变）、DB schema/迁移、错误码集合、运行时依赖（无新增）均不变；`contracts/openapi.json` 除 `info.version` 外无 diff（195 操作/148 路径）。
- **文档**：`docs/architecture.md` 的契约计数纠正为 148 路径/195 操作并注明 registry 是单一事实来源；`docs/coding-standards.md` 登记运行期路径参数与 metrics 404 优先口径。
- **回退**：代码整体 revert 到 4.13.0 即可；无数据迁移、无配置/依赖变更。

### 4.13.0（2026-12-09）

SMTP 通知投递改用 nodemailer：用现成、仍在维护的 SMTP 客户端替换自研传输实现，配置字段与默认值、通知渠道契约、前端与 DB schema 不变。新增唯一运行时依赖 `nodemailer@10.6.5`（零传递依赖，MIT-0），运行时白名单 14 → 15 项。

- **行为等价**：隐式 TLS / STARTTLS、PLAIN / LOGIN（外加 nodemailer 默认协商的服务器通告机制）、明文密码保护（有密码且未启用 `allowInsecureAuth` 时要求 STARTTLS，缺失直接失败）、地址与邮件头注入防护（host/port/from/to、CR/LF、收件人上限 10、地址上限 254）、正文 192 KiB 上限、单次 10 秒总 deadline、错误类别 `invalid_url/auth/tls/timeout/dns/connect/invalid_response/too_large/smtp` 与固定文案保持；密码、AUTH token、服务器响应原文不进入结果、通知记录或日志。
- **超时**：nodemailer 的连接/问候/套接字/解析超时都取剩余 deadline；外层 `Promise.race` 到点后用 `AbortSignal` 中止在途连接（`transport.close()` 不关闭活动连接，仅作补充清理），静默或持续发送数据的异常服务器都在 10 秒内返回 `timeout`，不再有 30/120/600 秒默认等待；中止后 socket 关闭，返回后无悬挂套接字，也不会在超时返回后再次完成投递。
- **多收件人部分拒绝（旧 → 新）**：旧实现遇首个 RCPT 拒绝即失败、不投递；新实现按 nodemailer 语义可能已向已接受收件人投递，返回 `ok:false, kind:'smtp'`、固定文案「SMTP 部分收件人被拒绝」（不含地址）。单收件人/全部被拒仍不写入邮件（06-decision-01）。
- **认证协商（旧 → 新）**：旧实现只使用服务器通告的 PLAIN/LOGIN，未通告可用机制即失败；新实现接受 nodemailer 默认协商（含 CRAM-MD5 等服务器通告机制），认证失败统一 `kind:'auth'`。服务器未通告任何可用机制时不发送凭据，仍返回 `auth`，文案保留「SMTP 服务器不支持可用的认证方式」；535/534 与其它认证失败文案统一为「SMTP 认证失败，请检查用户名与密码」。
- **响应上限（旧 → 新）**：移除旧 16 KiB SMTP 响应硬上限，改由 nodemailer 1 MiB 单响应上限 + 分阶段超时 + 10 秒总 deadline 兜底；可识别的解析异常仍为 `invalid_response`（06-decision-01）。
- **编码**：正文固定 `Content-Transfer-Encoding: base64`（纯 ASCII 亦然），字符集 `utf-8`；中文标题仍为 RFC 2047 `=?UTF-8?B?...?=`，长标题由 nodemailer 折行；`Message-ID` 保持 `<uuid@subdeck.local>`，EHLO 名 `subdeck.local`，不新增 X-Mailer/Bcc。
- **依赖与许可证**：唯一新增运行时依赖 `nodemailer@10.6.5`（MIT-0，无传递依赖、无 `preinstall`/`install`/`postinstall` 安装脚本）；新增 `licenses/MIT-0.txt`、`THIRD_PARTY_NOTICES.md` 清单与 MIT-0 索引，`licenses:check` 覆盖 MIT-0；运行时白名单 14 → 15 项，`AGENTS.md`、`README.md`、`README.en.md`、`docs/architecture.md`、`docs/coding-standards.md` 同步。
- **不兼容变更（旧 → 新）**：无用户可见的配置、接口、前端或公开链接变更；内部 SMTP 客户端由自研实现换为 nodemailer，含三处内部可观察行为变化：①多收件人部分 RCPT 拒绝（旧全有或全无 → 新可能已向接受者投递，仍返回失败与固定文案）；②默认认证协商（旧仅 PLAIN/LOGIN → 新按服务器通告机制，含 CRAM-MD5，失败统一 `auth`）；③去掉 16 KiB SMTP 响应硬上限（改为 nodemailer 1 MiB 单响应上限 + 超时兜底）。边界响应的错误类别可能在既有集合内换位（仍只含固定文案/数字）：EHLO/HELO 双失败、STARTTLS 454 拒绝、MAIL/RCPT/DATA 的 534/535 等。依赖白名单 14 → 15 项，版本 4.12.0 → 4.13.0。
- **回退**：代码与依赖整体 revert 到 4.12.0 即可，无数据迁移、无配置变更，通知渠道数据不受影响。

### 4.12.0（2026-12-09）

出站 HTTP 统一 undici Agent（P0 安全）：修复 SSRF 校验与连接分离导致的 DNS rebinding 窗口。所有基于 fetch 的生产出站路径改为同一 undici 传输，连接只使用紧邻连接的那次校验解析出的地址；新增唯一运行时依赖 `undici`。外部 HTTP 契约、路由、状态码、通知 payload、AI/MCP 协议、环境变量与数据库 schema 不变。

- **固定 IP**：`assertSafeUrl`/`createSafeUrl` 校验后把本次解析结果附在 URL 上，统一传输用自定义 `lookup` 把同一份地址交给 `net`/`tls`，连接阶段不再二次解析；公网地址不可达时按网络错误失败，不会回退到后解析出的内网地址。重定向每一跳独立校验并固定该跳地址。
- **覆盖范围**：通知 Webhook（b6a 与 b3b 两份投递副本）、订阅探测、书源体检、TVBox 拉取/体检/导入预览、节假日、AI 网关（对话/非对话/SSE/工具/故障转移/密钥测试）、AI 助手、AI 工具 URL 抓取、MCP HTTP/SSE（含事件流重连与 endpoint 事件后的 POST）、Sub-Store 客户端、VM 指标与入口通知派发全部接入同一默认实现；`src/infra/substore-embedded.js` 固定 127.0.0.1 探活为书面豁免。不纳入：MCP WebSocket、外置 Sub-Store 私网校验（管理员配置视为受信）、服务监控 HTTP/TCP/Ping、WebDAV、SMTP、内嵌 Sub-Store 自身拉源与 Go 采集器。
- **保持不变**：TLS SNI/Host 与证书校验、IPv4/IPv6 与多地址、SSE 流式（不整体缓冲）、调用方超时/中止、各路径 `allowPrivate` 口径、fake-IP 例外（仅域名解析结果）、逐跳重定向上限、跨源头剥离与方法改写；不新增代理能力、不读取代理环境变量、不使用全局 dispatcher。
- **Agent 生命周期**：每个请求（含每跳）独立 Agent，正文结束/取消/中止后销毁；不跨请求、不跨 policy 复用连接，不做 host→地址缓存。
- **测试与门禁**：新增传输层、路径级与静态不变量测试（固定 IP、二次解析私网零请求、SNI/Host、证书负向、多地址、SSE、超时中止、allowPrivate 矩阵、生产默认装配负向）；同步 p2cd 合成实例与真库副本 preload（0 真实外呼），依赖白名单/许可证检查同步 14 项。
- **发布前安全加固（4 项非阻断项）**：MCP HTTP/SSE 与 TVBox 早退/抛错路径补 `body.cancel()`（400/404、非 2xx、非事件流、无正文、`content-length` 超限），不再依赖 keep-alive/bodyTimeout 兜底释放连接；`trustedTarget` 补协议（仅 http/https）与账号密码校验（仍跳过私网/DNS），静态不变量锁定仅 Sub-Store、VM、AI 助手三个调用方使用；AI 助手连接失败统一为固定文案 + 固定类别（解析失败/连接被拒/连接超时/证书或 TLS/其它网络错误），不再透传 `cause.message`（可能含解析地址/端口）；固定地址 lookup 在请求 family 无匹配时按 `EAI_AGAIN` 失败关闭，不跨 family 回退。
- **依赖**：唯一新增运行时依赖 `undici@8.14.1`（MIT），运行时白名单 13 → 14 项；镜像体积略增，不新增服务、端口、环境变量或 DB 迁移。
- **不兼容变更（旧 → 新）**：无用户可见不兼容变更；内部出站由 Node 内置 fetch（连接阶段二次解析）改为 undici fetch + 固定已校验地址的 Agent。AI 助手连接失败文案由 `无法连接 AI 接口：<原始 cause>` 改为 `无法连接 AI 接口：<固定类别>`，状态仍 502、超时仍 504、客户端断开仍按 `CLIENT_ABORTED` 收尾；受信目标非 http(s)/带账号密码的配置在发出请求前被拒，合法配置行为不变。
- **回退**：代码与依赖整体回退到 4.11.0 即可，无数据迁移；回退会重新打开 DNS rebinding 窗口，回退记录必须注明该已知风险。

### 4.11.0（2026-12-08）

AI 用量导出与请求采样：AI 消耗页两张聚合报表可导出 CSV，预算表新增线性外推预测与 50% / 软阈值 / 100% 三档刻度；日志页新增默认关闭的「AI 采样」，按比例与每小时上限记录脱敏摘要，短保留期自动清理。全部新能力可选或默认关闭，AI 网关协议、路由、鉴权、预算与通知事件不变。

- **CSV 导出**：`GET /api/v1/ai/usage/export?section=budget|channels` 分别导出「预算与限额」与「渠道与模型明细」；预算按 scope/period 导出全部已配置预算作用域（跨分页），渠道按 range 导出全部渠道·模型组合（不受页面「前 12 组」限制，选择某组时只导该组）。UTF-8 BOM、CRLF、RFC 4180、公式注入前缀防护；文件名 ASCII、服务器 UTC 时间戳；响应头 `X-Export-Rows`/`X-Export-Truncated`；按行流式生成、不落临时文件、上限 20,000 行；每 IP 每分钟 6 次；成功写一条 `ai_usage.export` 审计（只含 section/scope/period/range/rows/truncated）。Cookie 会话与读写 PAT 可导出；只读 PAT 403（06-decision-03），匿名 401。空报表返回仅表头 CSV 200。
- **预算预测与分档**：`GET /api/v1/ai/usage` 每行追加 `prediction`（只读）：按北京时间自然日/月已过时间线性外推期末 Token/费用、预测使用率（允许 >100%）与预计达到限额时间；周期已过不足 5% 显示不可用、零额度/已超限显示已耗尽、无限额或非 token 计费不参与。预测不写库、不进通知/审计、不影响 429/warn。预算进度条新增 50% 提示、软阈值与 100% 硬限额三档刻度与图例；50% 仅视觉提示，不改变状态、不发通知；事件清单仍 20 项、默认勾选仍 10 项。
- **请求采样**：默认关闭；比例 1–100%、每小时上限 1–1000 条（北京时间自然小时，写入事务内按 DB 计数，跨重启/并发不突破）、保留 1–72 小时、总量硬上限 20,000（超限最旧优先删除）。只采样鉴权通过的 `/ai` 推理请求（messages/chat/responses/embeddings/rerank/moderations/tts/asr/image/video POST），不采样 `/api/hello`、`/v1/models`、`/info`、OPTIONS、鉴权失败与视频查询/下载。样本只存白名单字段：请求 ID、聚合/资源名称与 id、客户端/上游 model、协议/端点/传输方式、候选/尝试、上游/客户端状态、响应类型、用量来源、首字节/总耗时、四个 token 数、请求计数摘要（消息数/是否带 system/工具数量/max_tokens）、stop_reason、错误类别与中断阶段；不存 prompt、响应正文、SSE 帧、工具名/参数、媒体字节、Authorization/Cookie、访问密钥或上游 key、IP、User-Agent、上游 URL/host/query。写入在响应结束后、经独立连接 + 短超时，失败/超限直接丢样本，不影响响应、SSE、访问日志、用量与预算。每小时清理任务启动即执行一次。
- **管理端**：AI 消耗页预算/渠道两张表各新增「导出 CSV」（加载/空态禁用、失败 toast、截断提示）；预算表新增「预测」列与三档刻度/图例；日志页新增第 3 个标签「AI 采样」，含配置卡（开关即时保存、数值表单、清空确认）、状态摘要、时间/聚合/模型/结果/错误类别/request_id 筛选、50/页列表与详情抽屉（复制 request ID、跳转访问日志并按 request_id 预填）。关闭态只显示配置卡与「采样未开启」空态，保留期内历史样本需手动展开。不新增页面路由、设置分区或运行时依赖。
- **权限与审计**：采样配置、样本列表/详情与清空全部 Cookie-only（只读/读写 PAT 均 403，匿名 401，写操作走 CSRF/同源）；采样键不进入通用 `/api/v1/settings` 的读写白名单与视图，PAT 无法经该旁路读写（422 且不改库）。`ai_sampling.update` 记录四个配置值，`ai_sampling.clear` 记录删除行数，均不含样本内容。
- **数据与契约**：新增迁移 007，追加 `ai_request_samples` 表与两个索引（只加不删、不回填）；新增 5 条采样管理路由与 1 条导出路由，OpenAPI 生成物同步；后台任务清单 18 项。
- **不兼容变更（旧 → 新）**：无用户可见不兼容变更。未开启采样、未使用导出时 AI 网关、预算、告警、访问日志、用量报表与通知行为与 4.10.0 一致；`GET /api/v1/ai/usage` 仅追加 `prediction` 字段。
- **回退**：回退到 4.10.0 必须同时恢复发布前 `subdeck.db` 与 `secret.key`；仅换旧镜像会因 `schema_migrations` 存在 007 而 `MIGRATION_FILE_MISSING` fail-fast。采样数据随 DB/WebDAV 备份保留，保留期只作用于活库；回退后采样停止、导出入口消失、预测/分档不再展示，既有预算计数、告警时间戳、访问日志与公开 AI 链接不受影响。
- **版本与文档**：`package.json`、`package-lock.json`、README、`src/shared/agent-version.js` 统一 4.11.0；`docs/usage.md` AI 网关/统计章节、`docs/schema-3.0.md` 新表、`docs/architecture.md` 表数与后台任务、`docs/ai-model-types.md` 报表口径同步。

### 4.10.0（2026-12-08）

监控增强与状态页事件：HTTP 服务监控支持响应断言（关键字、JSON、响应头、响应时间），状态页支持维护窗口与手动事件时间线，第三方来源自动同步内容变化时可发送不含正文的摘要通知。全部新能力可选或默认关闭，公开状态页路径、token、404/200 响应头与 30 秒缓存语义不变。

- **服务监控断言**：HTTP 监控新增可选的响应体包含/不包含、JSON 路径存在/等值、响应头存在/包含、响应时间上限；保存时严格校验（关键字 1–200、受限 JSON 路径 ≤16 段、期望值仅 JSON 标量、阈值 100–60000 且小于超时、断言总长 ≤4 KiB），HEAD 不接受正文断言，类型改为 TCP/Ping 时清空断言。探测按状态码 → 响应时间 → 响应头 → 响应体 → JSON 固定顺序判定，首个失败即停；状态码不符不读正文、响应时间超限记 `slow` 且不读正文。仅在配置正文断言时读取正文（`Accept-Encoding: identity`），上限 256 KiB、超限立即销毁并判 `body_too_large`，压缩/非 UTF-8 判 `body_undecodable`；不解压、不保存正文、不记录断言值。新增错误类别 `content_mismatch`/`slow`，通知只显示固定标签与 slow 的实际毫秒/阈值。
- **维护窗口**：新增一次性维护窗口（全部服务/指定服务/分组），探测继续、心跳与可用率照常计入；维护期内抑制服务离线/恢复/证书提醒，不抑制主机/资源/聚合等其他事件。维护中进入离线只记待补发，结束后仍离线补发一次并注明「维护窗口已结束，服务仍离线」；维护中恢复静默置正常、结束后不补发；维护前已发离线不重复。重叠窗口取并集，最后一个结束才解除；支持编辑、提前结束与删除（服务端二次确认）。公开状态页展示维护横幅与条目「维护中」，维护中的离线不计为异常。
- **状态页事件**：新增手动事件（标题、影响范围、更新说明），四态调查中 → 已定位 → 监控中 → 已恢复，只允许向前与跳级，同状态可追加说明，已恢复为终态；每个事件最多 50 条更新，结束不被上限阻断。公开页展示进行中事件与最近 30 天内已恢复事件（已恢复最多 20 条），标题/说明统一转义；事件不发通知、不进入 MCP 或公开聚合。
- **资源变更摘要**：新增通知事件 `resource_changed`（资源内容变更，第 20 类，归入「来源与订阅」，默认不订阅，已有渠道事件集合不变）。仅在自动同步成功、此前已有成功基线、内容变化且应用成功时发送一次，摘要只含净化后的资源名、类型中文名、行/条目计数与时间；首次同步、手动同步、内容相同、失败、停用/合并/关闭自动更新均不发送。全局冷却 1–168 小时、默认 6 小时（设置 → 通知 → 通知策略），按资源尝试计时，投递失败不每轮重试。
- **管理端**：服务表单新增响应断言折叠区（HTTP 下显示、HEAD 隐藏正文断言、TCP/Ping 不显示），监控列表第三行显示维护中/错误/断言数量，详情显示维护说明、断言只读配置与固定失败原因标签；服务工具栏新增「事件与维护」对话框（事件/维护窗口列表、创建、编辑、推进、结束、删除与二次确认）；通知事件清单新增资源内容变更与冷却设置。
- **数据与契约**：新增迁移 006，追加 `service_monitors.assertions_json`/`last_failure_reason` 两列与 `monitor_maintenance_windows`、`monitor_maintenance_notify_state`、`status_page_events`、`status_page_event_updates`、`resource_change_notify_state` 五表（只加不删、不回填）。管理 API 新增维护窗口与状态页事件路由；监控视图追加 `assertionCount`/`assertions`/`lastFailureReason`/`maintenance`；设置视图追加 `resourceChangeCooldownHours`。
- **不兼容变更（旧 → 新）**：无用户可见不兼容变更。未配置断言的监控不读正文、行为与 4.9.0 一致；无维护/事件时公开页与旧版一致；通知事件由 19 类增至 20 类但默认勾选仍为 10 类，已有渠道不变。
- **回退**：回退到 4.9.0 必须同时恢复发布前 `subdeck.db` 与 `secret.key`；仅换旧镜像会因 `schema_migrations` 存在 006 而 `MIGRATION_FILE_MISSING` fail-fast。回退后断言停止、维护/事件不再展示、资源变更摘要停止，公开链接、心跳与既有通知恢复 4.9.0 行为。
- **版本与文档**：`package.json`、`package-lock.json`、README、`src/shared/agent-version.js`、MCP `serverInfo` 兜底统一 4.10.0；`docs/usage.md` 监控/通知章节、`docs/architecture.md` 数据流、`docs/schema-3.0.md` 新表同步。

### 4.9.0（2026-12-08）

订阅内容质量分析：对订阅聚合成功生成的新鲜内容做只读解析，管理端展示节点数、协议/地区分布、重复节点、较上次变化与趋势；可选节点数骤降通知。不测速、不保存完整节点配置、不改变公开订阅内容与响应。

- **解析范围**：「聚合 × 格式」分别统计；只解析 mihomo/Clash YAML 的 `proxies` 与 sing-box JSON 的 `outbounds`；`clash`/`meta`/`ClashMeta` 归一 mihomo。selector/urltest/direct/block/dns 等非节点出站不计入。其他格式不解析、不写失败状态、不覆盖已有统计。
- **统计口径**：节点数、协议计数、地区计数（内置 40+ 旗帜/关键词规则，未知归「未知」）、重复数（协议 + 服务器 + 端口 + 认证标识/路径/SNI 的身份在内存中去重，缺关键字段不判重）、去重后数量；协议/地区计数之和等于节点数。只保存计数摘要、时间、成员序列指纹与状态类别，不保存节点名/服务器/端口/UUID/密码/路径/SNI/完整节点或身份哈希。
- **异步与兜底**：只在真正调用订阅引擎并成功生成新鲜内容后统计；响应返回后异步执行，不阻塞公开响应、不改变缓存/ETag/CORS/响应头，不额外请求订阅引擎。正文 >5 MiB 记 `too_large`、解析 >5 秒记 `timeout`、结构不支持记 `parse_failed`、统计写库失败记 `internal_error`；失败保留上次成功统计、不新增点、不发通知。同一聚合×格式单飞、30 秒最多解析一次、全局并发有界；进程关闭丢弃未完成统计。
- **历史与序列**：每「聚合 × 格式」最多 30 点；摘要相同只更新时间，变化才追加；成员增删/启停/collection 变化开始新序列（新序列首点不比较、不通知；改名/到期/密钥/通知配置不重置）；删除聚合级联删除统计，清除内容快照不清统计。
- **骤降通知**：新增事件 `subscription_nodes_dropped`（「订阅节点骤降」，第 19 项，追加在末尾，默认不订阅，已有渠道不变）。按聚合配置，默认关闭；绝对阈值默认 5（1–10000）、相对阈值默认 20%（1–100）、冷却默认 6 小时（1–168），开启时校验。必须同时满足「减少数 ≥ 绝对阈值」与「减少比例 ≥ 相对阈值」，且上一点存在、同格式同序列、间隔 ≤30 天、当前不是部分结果、上一点 >0 才触发；事件键为聚合 id，冷却内最多一条。正文只含聚合名、格式、上一点→当前、减少数/比例、时间。
- **管理端**：聚合列表新增最小统计摘要；订阅聚合卡片有统计时用「节点数」替换「格式」事实（仍 3 项、卡高不变）。「订阅链接」弹窗新增「内容质量」区：格式切换、节点大字、去重/重复、统计时间、变化与分项差、协议/地区分布、趋势图与数据表、空态/待首次/不支持/失败/部分结果/成员已变更/0 节点；刷新只重读库。聚合编辑器新增「节点骤降通知」配置（唯一写入口）。不新增页面、路由或运行时依赖。
- **数据与契约**：新增迁移 005，追加 `subscription_node_stats` 与 `subscription_node_stats_state` 两表（只加不删、不回填、升级不自动外发）；聚合视图新增可选 `quality` 字段，`config` 允许 `nodeDrop`；OpenAPI 仍为 137 路径/178 操作。统计只在管理端 API 返回，公开 `/sub/<slug>` 无任何新字段/响应头。
- **不兼容变更（旧 → 新）**：无用户可见不兼容变更。公开链接、公开正文/状态/响应头/缓存与 4.8.0 完全一致；既有通知渠道事件集合不变；新增能力默认关闭/不订阅。
- **回退**：回退到 4.8.0 必须同时恢复发布前 `subdeck.db` 与 `secret.key`；仅换旧镜像会因 `schema_migrations` 存在 005 而 `MIGRATION_FILE_MISSING` fail-fast。回退后统计与骤降通知停止，公开链接、内容快照、通知渠道与其他后台任务恢复 4.8.0 行为。
- **版本与文档**：`package.json`、`package-lock.json`、README、`src/shared/agent-version.js`、MCP `serverInfo` 兜底统一 4.9.0；`docs/usage.md` 订阅章节、`docs/architecture.md` 数据流、`docs/schema-3.0.md` 新表同步。

### 4.8.0（2026-12-08）

备份自动化与异地副本：把手动下载在线快照升级为可运营的备份能力——按日自动生成本地滚动备份、可选口令加密、可选 WebDAV 异地副本、成功/失败通知；默认关闭，不改变现有手动导出与公开链接。

- **配置与界面**：「设置 → 服务与集成 → 数据备份」之后新增「自动备份与异地副本」面板（无新页面/路由/分区）。自动备份开关、执行时间（默认 03:00，服务器本地时区）、本地目录（默认 `DATA_DIR/backups`，可填绝对路径）、本地保留 1–30（默认 7）、加密开关、WebDAV 开关与 URL/用户名/密码、远程保留 1–30（默认 7）。概览显示自动备份/加密/远程状态、当前状态、上次结果与下次执行（含服务器时区）；最近 5 条运行摘要只读，文件名只显示 basename。危险变更（开关自动备份、开关加密、开关远程、改 URL/目录、清除凭据）需二次确认；未加密时持续提示包内包含 `secret.key` 与密码哈希。不提供备份浏览/下载/删除/恢复，不提供 S3 选项，不提供「测试连接」。
- **本地备份包**：每次生成单个 `subdeck-backup-<UTC 时间戳>-<随机>.tar.gz`，只含 `subdeck.db`（`VACUUM INTO` 在线一致快照）、`secret.key`、`manifest.json`、`SHA256SUMS`；不含 `substore/`、`victoriametrics/`、`mcp-work/`、`mcp-home/`、备份目录自身或外部采集器产物。发布前校验数据库完整性、表计数、DB/key 配对与 SHA256；临时文件同目录 0600、目录 0700、fsync 后原子 rename，失败清理且不发布半成品；同一秒不覆盖已有文件。
- **定时、手动与互斥**：后台任务新增 `startBackupAuto`（`BACKGROUND_TASK_NAMES` 16→17），60 秒 tick，按服务器本地时区每天最多一次；启动后清理本功能临时文件并把上次未完成运行标记为 `interrupted`（不发布半成品、发一次失败通知）。手动「立即备份」与定时共用管线与保留集合，运行中再次触发返回 409，手动限 3 次/10 分钟（429 + `Retry-After`）；定时运行不受 HTTP 限流。错过计划在启动后一个 tick 内补跑一次，首次开启不立即补跑，时钟回拨不重复。
- **本地滚动保留**：先成功发布新包再删除最旧；只匹配 `subdeck-backup-<UTC>[-随机].tar.gz[.enc]` 的普通文件，不递归、不跟随符号链接、不删目录、不碰 `backup-*`、`web-export-*` 或其他前缀；删除失败保留并提示「清理未完成」，下次运行重试；保存保留份数不立即删文件。
- **可选加密**：默认关闭；开启后包为单个 `.tar.gz.enc`（AES-256-GCM + scrypt 显式参数、AAD 覆盖包头、每包新 salt+nonce，流式加解密）。口令只从环境变量 `BACKUP_PASSPHRASE` 读取（12–128 字符、至少一个非空白、拒绝控制字符），不写入数据库/设置/包/日志/审计/通知/URL/前端存储，页面只显示「已配置/未配置/不满足要求」。启用时未配置/过弱返回 422 且不保存；运行期缺失/过弱按失败关闭，绝不降级生成未加密包。不提供口令找回、旧包重加密或服务端解密。
- **离线解密/校验 CLI**：新增 `scripts/backup-decrypt.mjs`（随镜像提供），口令只从 `BACKUP_PASSPHRASE` 或终端隐藏输入读取、拒绝命令行口令参数；输出必须为新建空目录（0700），先验证 GCM 认证、包结构、`SHA256SUMS`、数据库完整性、DB/key 配对，再原子写出四件 0600 文件；错误口令/篡改/缺文件/目标已存在均失败且不留明文；只接受固定四个条目，拒绝目录、符号链接、绝对路径、`..`、额外条目并限制解压体积。
- **WebDAV 异地副本（本期仅 WebDAV）**：仅 HTTPS + Basic Auth；URL 指向已存在目录、不自动创建；只接受公网地址，拒绝环回/RFC1918/链路本地/CGNAT/组播/保留/云元数据与 `localhost/.local/.internal/.lan`，不复用带 fake-IP 例外的 SSRF 实现；每次请求重新解析 DNS 并把连接固定到已校验地址；重定向逐跳复检，跨源/降级按 `unsafe_redirect` 失败且不泄露 `Authorization`。上传先写唯一临时名再 `MOVE` 为正式名（不覆盖已有对象），失败清理临时对象；401/403/404/413 不重试，429/5xx/408/网络最多 3 次（30s/120s）；远程保留只列举并删除配置 origin、配置目录、前缀+扩展名匹配的最旧对象，列举失败不删除。用户名/密码用 `secret.key` 加密存储（新增密文 settings 键并登记 `SETTINGS_CIPHERTEXT_KEYS`），接口只返回是否已配置；省略密码保持原值、空串清除、`clearRemoteCredentials` 显式清除。S3/SigV4 留待后续版本。
- **通知**：新增 `backup_succeeded` / `backup_failed`（事件 16→18，中文标签「备份成功/备份失败」），**不加入**新建渠道默认事件集合，也不修改已有渠道；成功每次运行最多一条（basename/大小/耗时/加密/远程结果/清理提示），失败 6 小时内只发一条（阶段/类别/是否保留本地包/下次计划）；正文不含 URL、用户名、口令、绝对路径、响应体；投递失败不影响备份结果与文件。现有手动导出仍只写原有下载审计，不触发新事件。
- **权限、审计与安全接线**：配置读取/保存、状态、立即备份四个接口全部仅管理员 Cookie 会话（所有 PAT 403 且无副作用），沿用全局 Origin/CSRF，统一 `Cache-Control: no-store`；配置变更写 `backup.config_update`、手动触发写 `backup.run_manual`，只记开关/时间/份数/origin/加密/结果，不含密码、口令、完整 URL、query 或绝对路径。本地目录保存与每次运行都校验绝对路径、拒绝根/DATA_DIR 根/仓库根/静态根/系统目录/符号链接/组或其他用户可写目录；静态层新增 `.tar.gz`/`.tar.gz.enc`/`.enc`/`.db`/`.key` 与 `subdeck-backup-*` 拒绝规则；日志脱敏词表补充 `passphrase`/`BACKUP_PASSPHRASE`。
- **不兼容变更（旧 → 新）**：无公开链接、公开端点、公开字段、公开配置、手动导出接口或 Cookie 会话的不兼容变更。新增能力默认关闭；新增 `BACKUP_PASSPHRASE` 环境变量仅影响启用加密的自动备份；新增四个仅 Cookie 的管理接口；新增两个默认不订阅的通知事件。回退到 4.7.0 无需迁移：本期不新增数据库表/列/迁移，配置与最近结果存 settings 键，旧版本忽略；换回镜像后自动备份停止，已有本地/远程文件保留但不自动清理。
- **版本与文档**：`package.json`、`package-lock.json`、README、`src/shared/agent-version.js`、MCP `serverInfo` 兜底统一 4.8.0；OpenAPI 137 路径/178 操作；`docs/usage.md`、`docs/architecture.md`、`docs/en/deployment.md`、`docs/en/security.md` 与 `docs/schema-3.0.md` 同步。已知边界：在线包不含 `substore/` 与 `victoriametrics/`，完整冷备仍按部署文档执行；只支持 WebDAV，不做 S3、多目标、断点续传、远程浏览或管理端恢复。

### 4.7.0（2026-12-08）

管理 API 访问令牌（PAT）：脚本、CLI、CI 与外部自动化可用 `Authorization: Bearer pat_...` 调用 `/api/v1`，不必复用浏览器 Cookie；只读/读写两档、可选过期、可即时吊销、记录最后使用并写审计。浏览器登录、CSRF 与公开端点不变。

- **数据模型**：新增 `pat_tokens`（名称、权限、SHA-256 小写 hex、创建/过期/最后使用/吊销时间）与三个索引；只加不删，不改旧表/旧迁移。只保存哈希，不存明文、前缀、末四位或可逆密文，不依赖 `secret.key`。未吊销名称（含已过期）不区分大小写唯一，已吊销名称可复用；最多 50 枚未吊销令牌，计数与插入在同一写事务内完成。
- **管理 API**：`GET/POST /api/v1/settings/access-tokens`、`DELETE /api/v1/settings/access-tokens/:id`；列表固定 `pat_****`，创建 201 的 `token` 是明文唯一出现位置，吊销 204 幂等、未知 id 404；创建/列表/吊销统一 `Cache-Control: no-store`。名称 trim 后 1–40 个 Unicode 字符并拒绝 C0/DEL/Cf/Cs；权限仅 `readonly`/`readwrite`（省略默认只读）；`expiresInDays` 省略/null 永不过期，否则 1–365 整数。三个接口仅管理员 Cookie 会话可用。
- **认证与权限**：受保护 `/api/v1` 只要出现 `Authorization` 头就进入 PAT 通道，只接受 `Bearer pat_<48位base62>`；无效/过期/吊销/格式错/非 Bearer 统一 401，不回落到 Cookie；有效 PAT 忽略 Cookie，不解析/创建/刷新/清除会话，不写会话表、不 Set-Cookie；数据库查询异常 500 fail-closed。只读仅 GET/HEAD，写方法 403；所有 PAT（含读写）禁止访问 Cookie-only 高敏面：备份导出、所有 secrets reveal、所有 token/访问密钥创建/轮换/删除（MCP、主机、聚合、状态页、PAT 本身）、主机安装脚本/离线包/安装链接/安装命令、整包配置明文下载、含现有访问密钥/订阅令牌的受保护链接、MCP 明文导出、订阅访问令牌写入、会携带已存凭据出站的测试/体检接口（AI/资源密钥/通知渠道/MCP check 与 test-call/书源体检）、MCP 服务器/聚合的创建、更新、删除（含成员）与 tools 开关读取/刷新、改密与 2FA、令牌管理。PAT 写请求跳过 CSRF token、保留 Origin/Sec-Fetch-Site 同源校验；Cookie 的 CSRF 与 Origin 行为完全不变。
- **审计与限流**：新增 `pat.create` / `pat.revoke` / `pat.write_denied`（只记 id/名称/权限/过期/方法/去 query 路径/原因/结果，不记明文/哈希/掩码/请求体/Cookie/Authorization）；拒绝审计按「令牌 + 方法 + 去 query 路径 + 原因」60 秒窗口节流只留首条，避免刷爆审计；经 PAT 的业务写保留原 action/target/结果并补 `via=pat`、`tokenId`、`tokenName`，审计详情显示「经访问令牌」。最后使用按分钟粒度、同令牌 60 秒最多写一次；401 不更新、403 更新、429 不更新。PAT 专属固定 60 秒窗口：每令牌 600、每 IP 1200、失败每 IP 30（DB 查询前判定，成功不清零）；429 + `Retry-After`，Cookie 不受影响；计数只在进程内，重启清零。
- **前端**：设置页新增「访问令牌」分区（AI 预算后、外观与安全前，`?section=access-tokens`），列表（名称/权限/固定掩码/创建/过期/最后使用/状态/吊销）、创建弹窗（默认只读、读写风险提示、过期开关 1–365）、一次性明文弹窗（复制成功文案、未复制关闭二次确认、关闭即清）、吊销二次确认；390px、深浅色、键盘与空/加载/错误四态沿用现有组件。审计详情显示令牌来源与拒绝原因。不新增页面、路由或运行时依赖。
- **不兼容变更（旧 → 新）**：无公开链接、公开端点、公开字段、公开配置或现有 Cookie 会话的不兼容变更。行为变化：受保护路由出现 `Authorization` 头不再被忽略，按 PAT 认证且无效即 401；只读 PAT 不能写；所有 PAT 不能访问上述 Cookie-only 高敏面；新增令牌管理 API 与设置分区。
- **回退**：保留 4.6.0 镜像与发布前 `subdeck.db` + `secret.key` 备份。4.6.0 无法原地打开 4.7.0 已迁移的数据库（迁移 runner 对已应用但无文件的 004 会 `MIGRATION_FILE_MISSING` fail-fast），回退固定为「4.6.0 镜像 + 恢复发布前 DB 与 `secret.key`」；回退后 PAT 表不存在，升级后创建的 PAT 随备份丢失，需要重建；重新升级会重新创建空 PAT 表。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md`、`src/shared/agent-version.js` 统一为 4.7.0；`/health` 返回 `{"status":"ok","version":"4.7.0"}`，OpenAPI `info.version` 与 MCP `serverInfo.version` 同步。

### 4.6.0（2026-12-08）

聚合多密钥与 AI 网关按密钥配额：每个可见聚合可签发最多 20 枚访问密钥，AI 聚合可按密钥限制 RPM / TPM / 并发；默认关闭，旧链接与旧单密钥继续可用。

- **多密钥数据模型**：新增 `aggregate_access_keys`（聚合 id、名称、备注、AES-256-GCM 密文、末 4 位掩码、HMAC 摘要、启停、旧密钥标记、最后使用、累计请求数、AI 配额、创建/更新时间）与聚合迁移标记 `access_keys_migrated`；密钥值只以密文落库，值摘要用 `secret.key` 做 HMAC-SHA256，DB 泄露时也无法离线校验猜测。`aggregates.access_token` 保留为 4.5.0 回退镜像，始终指向第一枚启用密钥，不作为 4.6.0 鉴权或展示来源。
- **旧密钥迁移**：启动时把七类可见聚合（订阅、规则、TVBox、书源、AI、整包、文件）的非空旧 `access_token` 回填为第一枚「默认密钥」（旧密钥标记、启用、列表第一）；幂等、按聚合并发安全；隐藏的单条订阅公开链接不迁移，继续走旧单密钥；无密钥聚合保持 0 枚与匿名可读；AI / 整包异常空密钥保持公开链接不可用。缺少 `secret.key` 时回填失败不阻断启动，旧列继续回退，补齐 key 后下一轮重试成功。
- **密钥管理 API**：列表（只回显名称/备注/掩码/状态/最后使用/请求数/创建时间）、创建（完整值只返回一次）、编辑名称/备注/配额、启停、轮换（旧值立即失效、最后使用重置、请求数与内存配额窗口保留）、删除、显式复制受保护链接（`POST`、`no-store`、写审计）。上限 20 枚（含停用），名称同聚合不区分大小写唯一，密钥值同聚合唯一；所有管理路由沿用会话 + CSRF + 审计，跨聚合 keyId 返回 404。
- **公开鉴权**：普通公开聚合按 `?token=` → `X-Access-Token` → `X-Token` 只取第一个非空凭据并匹配启用密钥；AI 网关继续接受 `x-api-key` → `Bearer` → `X-Access-Token` → `?token=`。停用/删除/轮换在下一次请求立即失效；全部停用不等于匿名（普通 404、AI 401）；迁移标记为 1 且零密钥时普通聚合匿名、AI / 整包 404；解密或 DB 错误一律拒绝，绝不回退旧列。
- **派生链接与缓存隔离**：TVBox 子源、整包 rule-provider 与「复制受保护链接」使用本次请求命中的密钥；TVBox 与订阅内容缓存签名加入命中密钥身份，A 的响应不会出现 B 的密钥，交替请求不串缓存。
- **按密钥统计**：认证通过的公开请求更新密钥 `last_used_at`（分钟级）与累计请求数；访问日志新增 `detail.access_key_id` / `access_key_name`（不写明文、掩码、密文或完整链接），日志页可按密钥筛选、详情显示「访问密钥（聚合）」；删除密钥后历史日志仍保留 id/名称。统计写入失败不阻塞公开请求。
- **AI 配额**：仅 AI 聚合的密钥可配置 RPM / TPM / 并发，按「聚合 + 密钥」生效，对该密钥下所有模型有效；默认关闭，未配置时行为与 4.5.0 一致。开启后默认 60 次/分钟、200,000 tokens/分钟、并发 4；三项可留空表示不限但至少填写一项；范围 RPM 1–10,000、TPM 1–100,000,000、并发 1–1,000 整数。超限统一 429：`ai_rpm_exceeded` / `ai_tpm_exceeded` / `ai_concurrency_exceeded`，`Retry-After` 为当前 60 秒窗口剩余秒数（并发固定 1），响应体同时带 `retryAfter`；预算 `ai_budget_exceeded` 优先于配额，预算 `warn` 时配额仍拦截；上游 429 保留上游语义与 `Retry-After`，不会伪装成配额码。
- **配额执行口径**：准入在读取请求体与触达上游之前完成「并发 → RPM → TPM」的单一同步检查与预留；被拒不消耗任何额度，但仍记密钥统计与访问日志。RPM 统计消息/对话/Responses/count_tokens/向量/重排/语音/图像/视频创建/审核，排除 `GET /v1/models`、网关信息、`/api/hello`、视频查询/下载与 OPTIONS。并发槽位在成功、失败、异常、超时、客户端断开、流式中断所有路径幂等释放。TPM 按输入 + 输出、只对 token 类型（对话/Responses/向量/重排/审核）生效，流式以最终 usage 只入账一次，中断按已观测或估算入账一次，不中途打断已开始的响应；`count_tokens` 不计 TPM，语音/图像/视频不耗 TPM 但仍受 RPM/并发。配额状态只在进程内（60 秒窗口 + 计数器），不写数据库，重启清零；轮换/停用保留窗口；关闭配额立即丢弃该密钥的窗口与并发计数（无需等下一次请求），关闭期间不检查、不计数，重新开启从开启时刻从零开始；删除密钥即清理其内存状态，新建密钥从零开始。三个错误码与 `retryAfter`（1–60）登记为 OpenAPI `components.schemas.AiGatewayQuotaError`（公开 `/ai` 路径不在管理面 OpenAPI 内，仅固定错误字段口径）。
- **前端**：聚合卡片与编辑弹窗共用「访问密钥」面板（列表、新建、编辑、启停、轮换、删除、复制专属链接、一次性明文结果、确认/影响提示、空态区分匿名可读与不可用）；AI 密钥行内配置 RPM/TPM/并发，默认关闭、关闭时字段禁用并保留值；访问日志新增「访问密钥」列、筛选与详情行。不新增页面、路由或依赖。
- **不兼容变更（旧 → 新）**：无公开链接、公开端点、公开字段或公开配置的不兼容变更。行为变化：聚合编辑改为密钥管理（旧值成为默认密钥，编辑保存不再提交 `accessToken`，旧接口显式提交时同步为默认密钥轮换；显式提交 `accessToken: ''` 或 `null` 会**删除该聚合全部密钥**，不只是默认密钥，普通聚合随后匿名可读、AI / 整包公开链接不可用，脚本 / 旧客户端不得用空值清理单密钥）；已迁移聚合编辑保存时旧列镜像始终由密钥表重写（第一枚启用密钥，零启用为 NULL），不产生无密钥行对应的影子令牌；卡片复制默认使用第一枚启用密钥；访问日志新增密钥维度；AI 密钥新增默认关闭的配额；统计页（流量 / AI 消耗 / 费用）不新增密钥维度。
- **回退**：保留 4.5.0 镜像与发布前 `subdeck.db` + `secret.key` 备份。4.5.0 无法原地打开 4.6.0 已迁移的数据库（迁移 runner 对已应用但无文件的 003 会 `MIGRATION_FILE_MISSING` fail-fast），回退固定为「4.5.0 镜像 + 恢复发布前 DB 与 `secret.key`」；回退后默认密钥镜像继续可用，新建密钥与配额配置不被 4.5.0 识别。再升级时按旧列重新回填默认密钥。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md`、`src/shared/agent-version.js` 统一为 4.6.0；`/health` 返回 `{"status":"ok","version":"4.6.0"}`，OpenAPI `info.version` 与 MCP `serverInfo.version` 同步。

### 4.5.0（2026-12-07）

监控告警闭环：主机离线/恢复、主机资源阈值、服务证书到期与聚合/MCP 聚合到期提醒接入已有通知渠道。

- **6 个新通知事件**：`host_offline`（主机离线）、`host_recovered`（主机恢复）、`host_threshold_alert`（主机资源告警）、`service_cert_expiring`（服务证书即将到期）、`aggregate_expiring`（聚合即将到期）、`aggregate_expired`（聚合到期）。只复用现有 Webhook / 邮件渠道与按事件订阅，不新增渠道类型。
- **主机离线/恢复**：曾有成功上报的主机超过 5 分钟无上报时发一次「主机离线」，恢复后发一次「主机恢复」；同一次离线只发一次；距上次离线通知不足 10 分钟再次离线视为抖动，不发离线也不发对应恢复；从未上报的待接入主机不告警；主机卡在线状态仍按 2 分钟窗口，两者并存。
- **主机资源阈值**：主机编辑新增「资源告警」分区，按主机开关、默认关闭；CPU / 内存 / 磁盘使用率与每核 1 分钟负载阈值（默认 90% / 90% / 90% / 2.0），连续满足时长默认 5 分钟；同一主机同一指标 60 分钟内最多一条；连续低于阈值静默解除，不发恢复事件；缺少 CPU 核心数时跳过负载；只用最近 5 分钟成功上报样本，主机离线后不再判定。
- **服务证书提醒**：启用且开启通知的 HTTPS 监控项在证书剩余 ≤30 / ≤7 / ≤1 天时各提醒一次；同一证书同一档不重复，续期（到期时间变化）后重新计档；首次观察已落入更紧档时只发当前档；只使用探测已落库的证书到期时间，不新增 TLS 查询，正文不含探测目标。
- **聚合到期提醒**：聚合与 MCP 聚合在剩余天数 ≤ 设置值（设置 → 通知「聚合到期提醒」，默认 7 天、范围 1–60）时发一次「聚合即将到期」；到期扫描自动停用时发一次「聚合到期」；每条记录每个到期时间只发一次，手动停用不发；到期通知每轮最多派发 20 条（普通与 MCP 聚合共享额度），剩余下一轮补发；自动停用与审计行为不变，正文不含公开 slug。
- **通知渠道事件**：触发事件从 10 项增加到 16 项，原有 10 项顺序与文案不变，6 个新事件追加在后并按 3 组展示；新建渠道默认只勾选原有 10 项，6 个新事件必须手动勾选；已有渠道订阅不被自动追加；事件数组上限放宽到 16，重复事件按首次出现去重。
- **去重与失败退避**：离线/证书档位/聚合临期/到期状态持久化，重启后不重发；周期事件（主机离线/恢复、主机资源阈值、证书档位、聚合临期）全部渠道失败按 30 分钟退避重试，不随后台 tick 重发；`aggregate_expired`（聚合到期）只在停用成功后尝试一次，失败不重试（避免重复通知）；无订阅渠道时不发送、不写失败记录。新增后台任务 `startHostAlerts` 与 `startCertNotices`，聚合到期扫描增加 running 守卫。
- **不兼容变更（旧 → 新）**：无。行为变化：主机此前没有任何通知事件，聚合/MCP 聚合到期此前只停用并写审计，服务证书此前只在列表标警示；本次均以新事件（默认不订阅）追加，公开链接、公开端点、既有事件语义、主机上报协议与聚合到期停用行为不变。回退 4.4.0 必须同时恢复发布前的 `subdeck.db` 与 `secret.key` 后再换镜像：仅换镜像时 4.4.0 的迁移 runner 会因 `schema_migrations` 已应用 002 而 `MIGRATION_FILE_MISSING` fail-fast，无法启动；恢复备份后新增设置键/列/表不存在，新事件也不再发送。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md`、`src/shared/agent-version.js` 统一为 4.5.0；`/health` 返回 `{"status":"ok","version":"4.5.0"}`，MCP `serverInfo.version` 同步。

### 4.4.0（2026-12-07）

通用 Webhook 支持请求体格式：标准 JSON、飞书文本与自定义 JSON 模板。

- **请求体格式**：Webhook 新增 `bodyFormat`：`standard`（默认，保持现有 `event/object/title/message/timestamp` 结构）、`feishu`（`msg_type=text`，可直接对接飞书群机器人）、`custom`（自定义 JSON 模板）。
- **自定义模板**：占位符只允许 `{{event}}`、`{{object}}`、`{{title}}`、`{{message}}`、`{{timestamp}}`，必须放在 JSON 字符串内；最长 8192 字符；保存时校验 JSON 合法性与占位符白名单，发送时按 JSON 字符串转义替换；HMAC 签名仍基于替换后的原始 body。
- **存储与接口**：模板随 Webhook 配置整体 AES-256-GCM 加密；公开接口只返回 `bodyFormat` 与 `hasBodyTemplate`，不回显模板原文；编辑时模板留空保持，可显式清除。
- **兼容性**：默认仍为标准 JSON，现有 Webhook 渠道行为不变；飞书预设与自定义模板为可选能力。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md`、`src/shared/agent-version.js` 统一为 4.4.0；`/health` 返回 `{"status":"ok","version":"4.4.0"}`，MCP `serverInfo.version` 同步。

### 4.3.0（2026-12-07）

通知渠道按产品口径收敛为「通用 Webhook + 邮件（SMTP）」两种。

- **通知渠道**：移除飞书群机器人、PushPlus、ntfy、Bark、Gotify 的新建、编辑与发送能力，只保留通用 Webhook 与邮件（SMTP）。Webhook 的 HMAC 签名、鉴权头、重定向与 SSRF 校验保持不变；邮件 SMTP 能力保留。
- **旧数据**：已存在的旧类型渠道显示为「旧类型（已下线）」，不再发送，可删除或编辑转换为 Webhook/邮件；历史发送记录保留，不自动删除数据。
- **API/前端**：通知渠道 schema 的 `type` 枚举收敛为 `webhook`/`email`，旧渠道字段（token/topic/priority/tags/key/group/sound/level）不再接受；前端渠道类型、字段、校验与清除标记同步收敛。
- **不兼容变更（旧 → 新）**：`feishu` / `pushplus` / `ntfy` / `bark` / `gotify` → 下线；需删除或转换为 `webhook` / `email`。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md`、`src/shared/agent-version.js` 统一为 4.3.0；`/health` 返回 `{"status":"ok","version":"4.3.0"}`，MCP `serverInfo.version` 同步。

### 4.2.0（2026-12-07）

新增邮件通知、管理员两步验证与子路径反向代理构建支持，并优化公开订阅内容缓存。

- **邮件通知（SMTP）**：通知渠道新增「邮件（SMTP）」，支持隐式 TLS、STARTTLS、PLAIN/LOGIN 认证与最多 10 个收件人；密码加密保存，服务器不支持 STARTTLS 且已填密码时默认拒绝明文认证，需显式勾选「允许明文认证」。测试通知与事件通知走同一投递链，错误只显示固定分类。
- **两步验证（TOTP）**：管理员可在「设置 → 管理员账号与密码」启用 TOTP；启用后登录先校验密码，再要求验证器验证码或一次性恢复码（10 个、16 位，只显示一次）。密钥用 `secret.key` 加密保存，恢复码用 HMAC-SHA256；挑战 5 分钟有效、一次有效、单挑战失败 5 次作废；2FA 失败使用独立限流计数（6 次/60 秒），密码阶段成功不会清零。已启用但密钥不可解密时登录 fail closed（503）。已启用时换绑验证器需先关闭，关闭需当前密码与验证码。
- **公开订阅缓存**：`/sub/<slug>` 成功内容 30 秒内直接复用快照，客户端突发拉取不再反复触达订阅引擎；超过 30 秒重新生成，失败仍回退 stale。
- **子路径反向代理**：前端构建支持 `VITE_BASE_PATH`（Docker `--build-arg VITE_BASE_PATH=/subdeck/`），反向代理剥离前缀并传 `X-Forwarded-Prefix`；应用本身仍只识别根路径，公开链接与健康检查按子路径生成。登录 Cookie `Path` 仍为 `/`，同域多应用需用独立子域名隔离。
- **安全加固**：SMTP 传输层二次校验发件人/收件人，拒绝 CRLF 与超量收件人；TOTP 拒绝同一时间步重复使用；`auth_2fa_secret_cipher` / `auth_2fa_pending_cipher` 纳入启动密文校验；已启用 2FA 时不允许静默换绑。
- **不兼容变更（旧 → 新）**：无；两步验证默认关闭，通知渠道默认不变，子路径构建需显式设置 `VITE_BASE_PATH`。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md`、`src/shared/agent-version.js` 统一为 4.2.0；`/health` 返回 `{"status":"ok","version":"4.2.0"}`，MCP `serverInfo.version` 同步。

### 4.1.2（2026-12-07）

修复存量聚合开启访问密钥后无法保存的问题。

- **访问密钥开关**：编辑原本没有密钥的聚合时，打开「访问密钥」会自动生成 `sk-` 密钥；已有密钥或正在输入的值保持不变。此前只标记为“保留”，保存会被空密钥校验拦截，表现为点击保存无反应。
- **保存反馈**：客户端校验失败时额外 toast 首条错误，长表单滚动后也能看到保存失败原因。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md` 统一为 4.1.2；`/health` 返回 `{"status":"ok","version":"4.1.2"}`，MCP `serverInfo.version` 同步。

### 4.1.1（2026-12-07）

移除内部一次性工具与死代码，并修复资源自动同步、列表刷新和体检联动问题。

- **资源自动同步**：到期条件与 `LIMIT` 下推到同一条 SQL，并加单飞；资源超过 20 个时不再出现部分资源长期不更新，单轮同步也不会与下一轮重叠。
- **列表刷新容错**：资源、代理订阅与 MCP 列表在后台刷新失败时保留已加载卡片并提示「刷新失败」，不再整页替换为错误态；首次加载失败仍显示错误页。
- **TVBox 体检联动**：体检结束后正确失效 TVBox 运行列表，编辑器不再展示旧记录。
- **主题与日志**：跟随系统深浅色变化时同步更新主题菜单与 Toaster；日志页刷新按钮只响应日志相关请求；访问日志的超长 detail 会降级为合法摘要。
- **维护**：移除旧 `src/infra/crypto.js`/`paths.js`、MCP/监控/versions 死副本、前端无引用组件与内部一次性迁移/重随机工具；公开树收缩并归档历史报告。无 API、数据或配置变更。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md` 统一为 4.1.1；`/health` 返回 `{"status":"ok","version":"4.1.1"}`，MCP `serverInfo.version` 同步。

### 4.1.0（2026-12-06）

移除 4.0 的全部旧路径兼容，清理零生效插件，并统一 Cookie 写入与启动 env 口径。

- **旧路径全部 404（不保留 301/308）**：`/deck` 双挂载与 `/deck/health`、`/cc`、公开订阅旧后缀（`.yaml`/`.yml`/`.json`/`.xml`/`.txt`/`.list`）、`/i`、`/status-page`、`/api/host/*` 直接返回 404，不再跳转、不消耗短链、不触发上游/写库；带后缀 slug 继续在任何 slug 查询前拒绝，`/rules/proxy/<slug>.sing-box.json`、`.adguard.txt`、`/tvbox/<slug>/source/<key>.json` 保留。
- **生成链接**：聚合公开链接、AI 接入端点、监控安装命令/预览、状态页地址、AI 助手工具输出、slug 迁移报告只生成新路径；升级指令固定下发 `/api/v1/host/agent/<version>/<arch>`，`public_base_url` 含非根前缀时 fail closed（不生成 `upgrade.url`）。
- **采集器门槛**：`agent/install.sh` 的 SHA256SUMS/二进制下载改为 `/api/v1/host/agent/<version>`；未升级到会走 `/api/v1/host/report` 的旧采集器将无法上报/自动升级，发布前必须逐台升级。
- **插件清理**：移除 `@fastify/compress`、`@fastify/sensible`、`@fastify/under-pressure` 依赖与注册；运行时依赖精确 13 项（补列 `@fastify/csrf-protection`、`@fastify/error`）。响应不再新增 `content-encoding`/`vary: accept-encoding`，`/health` 无压力字段。
- **会话 Cookie**：统一改用 `@fastify/cookie` 的 `reply.setCookie`/`clearCookie`；名称、`Path=/`、`HttpOnly`、`SameSite=Lax`、`Max-Age`、HTTPS 才 `Secure`、合法 `Domain` 语义不变；401/429 不设 Cookie。
- **env 口径**：保留 `@fastify/env` 启动校验，只校验 `PORT`、`HOST`、`COOKIE_DOMAIN`、`PROXY_SOCKET`、`DATA_DIR`、`TRUST_PROXY`、`VM_ENABLED`、`VM_URL` 八个变量，只校验不消费；其余变量按运行时/启动早期处理。
- **不兼容变更（旧 → 新）**：`/deck`、`/deck/`、`/deck/health`、`/deck/api/v1/*`、`/deck/*` 静态 → 404（改用 `/`、`/health`、`/api/v1/*`、根静态）；`/cc/<slug>/*` → `/ai/<slug>/*`；`POST /api/host/report` → `POST /api/v1/host/report`；`/api/host/agent/<version>/*` → `/api/v1/host/agent/<version>/*`；`GET /i/<id>` → `GET /install/<id>`；`GET /status-page/<slug>` → `GET /status/<slug>`；`/sub/<slug>.yaml` → `/sub/<slug>`；`/profile/<slug>.yaml` → `/profile/<slug>`；`/profile/<slug>/rule/<key>.list` → `/profile/<slug>/rule/<key>`；`/rules/proxy/<slug>.list` → `/rules/proxy/<slug>`；`/rules/replacerule/<slug>.json` → `/rules/replacerule/<slug>`；`/rules/tocrule/<slug>.json` → `/rules/tocrule/<slug>`；`/tvbox/<slug>.json` → `/tvbox/<slug>`；`/booksource/<slug>.json` → `/booksource/<slug>`；`/opml/<slug>.xml` → `/opml/<slug>`；`/raw/<slug>.txt` → `/raw/<slug>`；`public_base_url`/反代前缀含 `/deck` 必须改为根地址（不自动改写）。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`src/shared/agent-version.js`、`README.md`、`README.en.md`、`contracts/openapi.json` 统一为 4.1.0；`/health` 返回 `{"status":"ok","version":"4.1.0"}`，MCP `serverInfo.version` 同步。

### 4.0.3（2026-12-06）

公开订阅在无快照时支持忽略失效成员发布其余内容，并恢复 AI 聚合接入弹窗的「复制密钥」。

- **公开订阅容错**：严格生成失败且没有内容快照时，自动按 `ignoreFailedRemoteSub=true` 重试一次；成功则发布其余可用成员并写入快照，避免一个失效远端子订阅导致整个聚合 502。有快照时仍优先回退上次完整内容，不用部分结果覆盖；超时、引擎未启动等非 502 错误不重试。整包配置生成使用同一容错顺序。
- **AI 聚合接入**：恢复「复制密钥」按钮；点击时按需生成含 token 的公开链接并二次确认，只把密钥写入剪贴板，明文不进入页面、日志或存储。
- **不兼容变更（旧 → 新）**：无快照且单个成员故障时，公开订阅由 502 变为 200（其余成员）；有快照时行为不变。无 API/数据变更。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md` 统一为 4.0.3；`/health` 返回 `{"status":"ok","version":"4.0.3"}`，MCP `serverInfo.version` 同步。

### 4.0.2（2026-12-06）

采集器版本规则改回跟随正式应用版本，并重新发布采集器。

- **采集器版本**：`AGENT_VERSION` 由独立的 3.1.1 改为跟随正式应用版本（本版为 4.0.2）；正式发布时由 `scripts/release.mjs --strict` 自动同步，预发布不更新采集器版本。
- **升级**：新采集器仍上报 `/api/v1/host/report`，升级 URL 校验同时接受新旧 `/api[/v1]/host/agent/*` 路径；已升级到 3.1.1 的主机会自动升级到 4.0.2。
- **不兼容变更（旧 → 新）**：无 API/数据变更；仅采集器版本号改为与正式应用版本一致。
- **版本**：`package.json` 等统一为 4.0.2；`/health` 返回 `{"status":"ok","version":"4.0.2"}`，MCP `serverInfo.version` 同步。

### 4.0.1（2026-12-06）

修复 4.0.0 采集器自动升级失败（`origin_invalid`）：旧采集器只接受 `/api/host/agent/*` 升级路径，而服务端统一下发 `/api/v1/host/agent/*`。

- **服务端**：升级指令按上报路径双端下发——旧 `/api/host/report` 上报得到 `/api/host/agent/*`；新 `/api/v1/host/report` 上报得到 `/api/v1/host/agent/*`。
- **采集器**：`AGENT_VERSION` 升至 3.1.1，升级 URL 校验同时接受新旧 `/api[/v1]/host/agent/*` 路径；上报仍走 `/api/v1/host/report`。
- **不兼容变更（旧 → 新）**：无；旧采集器可正常升级到 3.1.1。
- **版本**：`package.json` 等统一为 4.0.1；`/health` 返回 `{"status":"ok","version":"4.0.1"}`，MCP `serverInfo.version` 同步。

### 4.0.0（2026-12-06）

Fastify 原生大版本：横切层全部改用官方插件，对外路径完成双端迁移，并重构 ASR multipart。

- **横切层插件化（13 项）**：pino、@fastify/helmet、@fastify/request-context、@fastify/rate-limit、@fastify/etag、@fastify/cors、@fastify/static、@fastify/env、@fastify/compress、@fastify/under-pressure、@fastify/csrf-protection、@fastify/error、@fastify/sensible、@fastify/multipart。
- **ASR multipart**：ASR 拆为具体 Fastify 路由，@fastify/multipart 解析字段/文件后以 FormData 重建上游请求；删除 426 行自研 multipart 解析，保留 model 改写、415/413/503 与并发/预算边界。
- **CSRF**：升级为 token 校验（前端自动获取并携带），Origin 校验保留为前置防线。
- **对外路径（新旧双端，旧路径保留至下一版）**：
  - 管理/前端：前端从 `/deck/` 切到根路径，数据层统一 `/api/v1`；`/deck/*` 双端暂保留。
  - AI 网关：新增 `/ai/*`，旧 `/cc/*` 保留；聚合链接、模型 endpoints、视频 URL 改为 `/ai`。
  - 公开订阅：`/profile/<slug>`、资源无后缀（rules/tvbox/booksource/opml/raw）；旧 `.yaml`/`.list`/`.json`/`.xml`/`.txt` 保留。
  - 安装短链 `/install/<id>`、状态页 `/status/<slug>`；旧 `/i`、`/status-page` 保留。
  - 采集器：`/api/v1/host/*` 与旧 `/api/host/*` 双端；新版采集器上报走新路径。
- **行为变化**：限流按 current > max；公开 404 也带 ETag/CORS；`If-None-Match: *` 不再 304；静态 MIME/目录行为按 @fastify/static；日志为 pino JSON。
- **不兼容变更（旧 → 新）**：错误响应生成机制、CSRF 校验方式、公开响应头与静态 MIME 变化；旧路径将在下一版移除，客户端/采集器需在迁移期完成切换。
- **版本**：`package.json` 等统一为 4.0.0；`/health` 返回 `{"status":"ok","version":"4.0.0"}`，MCP `serverInfo.version` 同步。

### 4.0.0-alpha.1（2026-12-06）

Fastify 原生改造的 alpha 基线：横切层全部改用官方插件；对外路径重构与 ASR multipart 替换尚未包含。

- **已替换**：pino、@fastify/helmet、@fastify/request-context、@fastify/rate-limit、@fastify/etag、@fastify/cors、@fastify/static、@fastify/env、@fastify/compress、@fastify/under-pressure、@fastify/csrf-protection、@fastify/error、@fastify/sensible。
- **行为变化**：CSRF 增加 token（前端自动获取并携带）；公开订阅 404 也带 ETag/CORS；`If-None-Match: *` 不再返回 304；静态 MIME/目录行为按 @fastify/static；限流按 current > max 判定；日志改为 pino。
- **不兼容变更（旧 → 新）**：错误响应生成机制、CSRF 校验方式、公开订阅部分响应头与静态 MIME 变化；前端已同步，外部客户端的公开链接内容不变。
- **未包含**：multipart ASR 重构、路径重构（去 `/deck`、公开订阅去后缀、`/cc` → `/ai`）、采集器 v2。
- **版本**：`package.json` 等统一为 4.0.0-alpha.1；`/health` 返回 `{"status":"ok","version":"4.0.0-alpha.1"}`，MCP `serverInfo.version` 同步。

### 3.0.1（2026-12-06）

本版本把 3.0 横切层中已有成熟 Fastify 生态实现的模块切换为官方插件，外部 API、公开链接与响应契约保持不变。

- **技术栈生态化**：运行日志改为 pino 10.4（保留 JSON 字段与全部脱敏规则）；基础安全头接入 @fastify/helmet 13.2（条件 HSTS、HTML CSP、Permissions-Policy 仍按请求/类型设置）；requestId 接入 @fastify/request-context 7.0，日志自动补充请求上下文中的 requestId。
- **依赖**：运行时依赖白名单新增 `@fastify/helmet`、`@fastify/request-context`、`pino`；许可证清单新增 BlueOak-1.0.0 文本与映射。
- **评估后保留**：限流（时钟注入）、静态层（符号链接/目录列表/缓存/404 语义）、ASR multipart（严格 RFC 2046）、公开订阅 CORS/ETag（逐字节契约）、CSRF/错误/配置等按现有实现保留，理由见内部审计报告（不随公开仓库发布）。
- **不兼容变更（旧 → 新）**：无；管理/公开 API、公开链接、错误体、状态码与响应头保持不变。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、`README.md`、`README.en.md` 统一为 3.0.1；`/health` 返回 `{"status":"ok","version":"3.0.1"}`，MCP `serverInfo.version` 同步。

### 3.0.0（2026-12-06）

3.0 是等价重写版本：Fastify 成为默认且唯一入口，管理 API 统一到 `/api/v1`，数据切到 3.0 baseline schema，公开端点默认不变，同时完成安全加固、采集器版本解耦与开源基建。

- **默认入口**：`server.js` 只加载 Fastify 装配（`src/entry/fastify-entry.js` → `src/composition/fastify-app.js`）；旧 HTTP 入口与 `SUB_DECK_LEGACY_HTTP=1` 回退开关删除，无降级路径。
- **管理 API**：管理面统一为 `/api/v1`（根与 `/deck/api/v1` 同一实现），契约 `contracts/openapi.json` 共 120 条路径 / 157 个操作；旧 `/api` 管理路径返回 404。
- **前端数据层**：页面改为经 `/deck/api/v1` 读写，统一分页（`page`/`pageSize`）、错误体、ETag/If-Match、作业资源、密钥 reveal 与下载 GET 契约。
- **数据迁移**：新增 3.0 baseline（`src/platform/migrations/sql/001_baseline_3_0.sql` + `schema_migrations` runner）与一次性迁移器 `scripts/migrate-2.10.2-to-3.0.mjs`；2.10.2 库不可原地读取，未迁移库启动即 fail-fast（`DATABASE_NOT_EMPTY_UNMIGRATED`）。
- **安全基线**：默认无密码、默认不内置密钥；管理 API 统一 Cookie 会话与 CSRF/Origin 校验；公开端点按 token/CORS/限流边界；SSRF 本地/内网地址拦截；CSP/HSTS；Docker 运行镜像非 root；生产依赖仅 `fastify` + `@fastify/cookie`，运行时审计 0 high/critical。
- **采集器**：采集器版本与 `package.json` 解耦，`AGENT_VERSION=3.0.0` 固定严格三段；产物路径 `/api/host/agent/<version>/*`、升级比较与签名逻辑不随应用预发布版本漂移。
- **开源基建**：AGPL-3.0-only 许可证与 CLA、`CONTRIBUTING`/`SECURITY`/行为准则、第三方通知与许可证清单、GitHub Actions（CI/e2e/CodeQL/dependency-review/docker-build）与 Dependabot、英文 README/部署/安全文档、公开树脱敏清单与 `public:check`/`licenses:check`。
- **不兼容变更（旧 → 新）**：
  1. 管理 API：`/api/*` → `/api/v1/*`；旧管理路径 404（管理脚本/自动化需改路径，公开客户端不受影响）。
  2. 入口/回退：旧 HTTP 入口与 `SUB_DECK_LEGACY_HTTP=1` → 仅 Fastify 默认入口，开关删除；未迁移的 2.10.2 库启动失败 `DATABASE_NOT_EMPTY_UNMIGRATED`。
  3. 数据升级：原地读取 2.10.2 库 → 一次性迁移到 3.0 baseline；3.0 不做原地降级，回滚 = 恢复 2.10.2 DB + key + 上一镜像。
  4. 会话：旧会话/Cookie 不迁移；升级后需重新登录。
  5. 派生/历史数据：17 张派生/历史表默认重置（缓存、体检、采样、访问日志、通知投递等）；`audit_logs` 默认复制。需保留的历史请在发布前导出。
  6. 不迁移数据：`family_services`/`family_service_checks`、`resources.ai_key`/`access_token`、`aggregates.cached_content`/`cached_at` 不进入 3.0；4 个旧 settings marker（`publish_conversion_v1`、`subscription_content_cache_clear_v1`、`ai_base_url_merge_v1`、`mcp_schema_version`）跳过。
  7. MCP 管理：重复管理路由删除；公开 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` 与 Token 哈希保留，现有客户端 Token 不变。
  8. 主机上报：6 条 405 别名删除；`POST /api/host/report` 与 `/api/host/agent/<version>/*` 保留，采集器路径/协议不变。
  9. 管理 API 形状：`limit`/裸 `hasMore` → `page`/`pageSize`；`revision`/`force` → ETag/`If-Match`；分散错误体 → 统一 `{error:{code,...}}`；作业资源、密钥 reveal、下载改为对应 GET 资源。
  10. `PUT /api/resources/:id/ai-budget` 永久 400；改用资源 `aiBudget` 字段。
  11. 公开链接：默认不变（见下方「公开链接」）；资源级旧路径继续 404。
  12. 运行时/依赖：Node `>=26.13.0`；运行时依赖仅 `fastify` + `@fastify/cookie`；镜像内置 VictoriaMetrics（2.9.2 起），`VM_ENABLED=0` 可回退单进程行为。
  13. 开源/许可证：双许可承诺、无 CLA → AGPL-3.0-only + CLA（默认）。
- **迁移**：先停止 2.10.2 并冷备份 `subdeck.db` 与 `secret.key`（必须成对，key 0600）；2.10.2 库不可原地读取，按 `docs/migrations/3.0-upgrade.md` 用 `scripts/migrate-2.10.2-to-3.0.mjs` 迁移到新的 `DATA_DIR`，再启动 3.0。迁移失败不发布目标、源库不变，继续使用 2.10.2。
- **回滚**：恢复 2.10.2 的 DB + key 与上一镜像；3.0 不做原地降级；回滚会丢失备份点之后的所有写入。
- **已知限制**：单管理员、无 MFA/RBAC；无全局 API 限流；公开 token 可放在 URL；派生/历史数据升级时重置；家庭服务数据不迁移；资源级旧公开路径仍 404。
- **公开链接**：默认配置下 12 类公开链接 + `/cc` + `/mcp` + `/i` + `/status-page` + `/health` + agent 路径 + `/deck` 不变；改成其他部署前缀时旧前缀 404。
- **版本**：`package.json`、`package-lock.json`（根与 `packages[""]`）、`README.md`、`README.en.md`、`src/modules/mcp-server/core/constants.js` 兜底共 6 个位点统一为 3.0.0；采集器 `AGENT_VERSION=3.0.0`；`/health` 返回 `{"status":"ok","version":"3.0.0"}`，MCP `serverInfo.version` 同步。

### 3.0.0-alpha.1（2026-12-04）

3.0 工程基线与 Fastify 骨架（未切换生产入口）：运行时依赖白名单 `fastify` + `@fastify/cookie`（移除 `@fastify/static`）；Docker 运行镜像加入生产 `node_modules`；自写静态层、`/deck` 前缀双挂载、`onRequest` 鉴权、契约生成与 `schema_migrations` 迁移框架 PoC；采集器版本与应用版本解耦（采集器固定严格三段 `3.0.0`）。

### 2.10.2（2026-12-04）

延迟参数与环境空白处理一致、监控启停/通知开关严格布尔。

- **VM 延迟参数**：启动脚本与 Node 侧都先去除 `VM_LATENCY_OFFSET` 两端 ASCII 空白（空格/制表符/换行/回车/垂直制表/换页）再校验；`" 30s"`、`"1m "` 等按 trim 后的值生效，启动参数、`latencyOffsetSeconds` 与历史提示一致。纯空白按未设置取 `10s` 且不告警；内部空白（如 `30 s`）与非法值仍回退 `10s`，日志只记类别，不打印原始值。NBSP(U+00A0)、全角空格(U+3000)、BOM(U+FEFF) 等其他 Unicode 空白不 trim，两侧一致按非法处理回退 `10s`。
- **VM 启停开关**：`VM_ENABLED` 在启动脚本与 Node 侧都先做 ASCII trim，仅 `1`/`0` 有效；`" 0 "` 两侧一致禁用，禁用路径仍在任何 mkdir/日志前直接执行主进程。未设置默认启用且不告警；空串/纯空白/其他值（含非 ASCII 空白）按默认启用并只记类别日志，不打印原始值。
- **编辑监控通知开关**：`PUT /api/monitors/:id` 的 `notifyEnabled` 只接受布尔 `true`/`false`；字符串、数字、`null`、数组、对象返回 400，且在写库前拒绝，同请求的名称/分组变更不会被部分写入；不传保持原值。`POST /api/monitors` 语义不变（缺省 `false`，仅布尔 `true` 开启）。
- **监控启停开关**：`PUT`/`POST /api/monitors` 的 `enabled` 只接受布尔 `true`/`false`（2.10.2 起）。`PUT` 非布尔 400 且不落库、不写成功审计、不部分写入，不传保持；`POST` 非布尔 400 且不创建监控行、不写成功创建审计，缺省仍按启用。启停状态转换沿用既有语义（恢复 `pending` 并清 `last_checked_at`，暂停 `paused`）。
- **通知开关列默认值**：`service_monitors.notify_enabled` 列默认仍为 `1`，2.10.2 决定不迁移；运行时唯一插入路径显式写 `0`/`1`，不依赖列默认。SQLite 改列默认值需重建表/迁移，风险大于收益；绕过 API 直插且省略该列会得到 `1`（当前无其他插入路径），需要时另立 schema 任务。结论记录在 `docs/usage.md`。
- **无变化**：未改 SQLite schema、VM 协议/查询与缓存语义、前端、路由、公开链接或已创建监控数据；`VM_ENABLED=0`/空 `VM_URL` 回退不变。
- **不兼容变更（旧 → 新）**：
  1. `PUT /api/monitors/:id` 的 `notifyEnabled`：旧 = 任意非缺省值按 JS 真值写入（`"false"` 会写成开启）；新 = 只接受布尔，其他非缺省值 400 且不写；不传仍保持原值。
  2. `VM_LATENCY_OFFSET` 带两端空白：旧 = shell 回退 `10s`，应用按 trim 后值，参数与提示不一致；新 = shell/应用/提示统一按 trim 后值。纯空白旧 = shell 记「非法」并用 `10s`；新 = 统一按未设置静默取 `10s`。
  3. `notify_enabled` 列默认值 `1` → `1`（不变，记录为接受的残余）；API/响应字段类型不变。
  4. `VM_LATENCY_OFFSET` 含非 ASCII 空白：旧 = JS trim 后可能取 `30s`、shell 回退 `10s`（不一致）；新 = 两侧统一按非法回退 `10s`，日志不打印原值；ASCII 空白行为不变。
  5. `VM_ENABLED` 两端空白/非法值：旧 = shell 只认字面量 `0`（`" 0 "` 会启动 VM），JS trim 后按 `0` 禁用（不一致），非法值静默按启用；新 = 两侧先 ASCII trim，`" 0 "` 一致禁用；纯空白/非法值一致按默认启用并记类别日志（不打印原值）。
  6. `PUT`/`POST /api/monitors` 的 `enabled`：旧 = 任意非缺省值按 JS 真值生效（`"false"`/`"0"`/`[]`/`{}` 等会被当作开启或关闭）；新 = 只接受布尔 `true`/`false`，其他非缺省值 400 且不写；`PUT` 不传保持、`POST` 缺省仍启用。

### 2.10.1（2026-12-04）

VictoriaMetrics 延迟窗口、loopback 强制与服务监控通知默认值修复。

- **VM 延迟**：启动脚本读取 `VM_LATENCY_OFFSET`（默认 `10s`，整数 + `s`/`m`/`h`，换算后 1–300 秒），传给 VM `-search.latencyOffset`；非法/空白回退 `10s`，日志只记「延迟参数非法」类别，不打印原始值。Dockerfile/Compose/.env.example 同步默认值。
- **查询与提示**：两个历史查询 200 响应新增 `latencyOffsetSeconds`（生效整数秒，默认 10；未启用也携带），主机/服务历史对话框按该值显示「最新点可能延迟约 N 秒」，字段缺失/非法才回退 10；不再写死 30 秒，`1m` 显示 60 秒。
- **VM_URL 仅 loopback**：应用侧只接受 `http://127.0.0.1[:port]`、`http://localhost[:port]`、`http://[::1][:port]`；`0.0.0.0`、`127.0.0.2`、内网 IP/域名等非 loopback 地址按 fail closed 禁用集成，只记 `non_loopback` 类别日志，不向该地址发起请求；空值仍禁用，不支持远程 VM。
- **服务监控通知**：`POST /api/monitors` 尊重 `notifyEnabled`，缺省 `false`，仅布尔 `true` 开启；`PUT`/读取保持（不传时保留原值）；UI 新建表单通知开关默认关，编辑仍回填存储值。
- **残余与豁免**：VM 无 HTTP 鉴权作为既有残余接受，信任边界为「仅 loopback + 同容器进程」，不得映射 8428 或使用 host 网络；按 `coding-standards` §26 豁免注册 AI/MCP 指标查询工具（理由、影响与替代见 `docs/usage.md`「长期指标」）。`05-deploy.md` 记录发布验证。
- **不兼容变更（旧 → 新）**：
  1. 新建监控默认通知：`notifyEnabled` 缺省 `true` → `false`；依赖旧默认的脚本需显式传 `true`。已有监控行与心跳不回填、不改写。
  2. UI 新建监控通知开关：默认开 → 默认关（仍可手动打开）。
  3. 远程 VM：任意 `http(s)`（仅告警）→ 仅 `http` + loopback，非 loopback 拒绝并禁用集成。
  4. VM 可见延迟：VM 默认约 30 秒 → 显式默认 `10s`，可用 `VM_LATENCY_OFFSET` 调整（1–300 秒）。
  5. 历史提示：固定「约 30 秒」→ 按生效值显示，默认「约 10 秒」。
  6. 历史查询响应新增 `latencyOffsetSeconds`（增量字段）；公开链接/路由/SQLite schema 不变。

### 2.10.0（2026-12-04）

VictoriaMetrics T2：主机与服务长期指标写入、管理员查询 API 与历史图表。

- **写入**：主机 14 个固定指标（CPU/负载/内存/磁盘/网络累计/uptime/延迟/丢包/up）在 SQLite 上报事务成功后入队；服务 4 个（up/延迟/HTTP 状态/证书到期）在 `applyProbeResult` 应用后入队。标签仅 `host_id/host_name/group`、`monitor_id/name/group`，值按 Prometheus 规则转义。有界队列默认 2000 行、单飞 flush、2 秒写超时、失败退避约 5 秒；VM 关闭/不可达/队列满只记计数与类别，不影响上报/探测/通知。
- **查询 API**：`GET /api/hosts/:id/metrics`、`GET /api/monitors/:id/metrics`（管理员会话、仅 GET）；`range=1h|24h|7d|30d`、`step=30..86400`，每条序列 ≤1001 点（自动提升并回显实际 step），10 秒缓存、3 秒超时。未启用 200 `enabled:false`；不可达 503 `vm_unavailable`；不接受任意 PromQL/起止时间。
- **前端**：主机卡底部「历史」图标与服务详情「历史」按钮；两个对话框各含 1h/24h/7d/30d 范围、30 秒延迟说明、加载/空/未启用/错误四态；主机 7 组、服务 4 组（HTTP 状态仅 HTTP、证书仅 HTTPS 且有点）。现有 24h 卡片、24h 响应图与 24h/30d 可用率仍走 SQLite。
- **配置**：新增 `VM_URL`（Docker 默认 `http://127.0.0.1:8428`，空值=禁用）与 `VM_QUEUE_MAX`（默认 2000）；`VM_ENABLED=0` 或空 `VM_URL` 完全回到 2.9.2 行为。
- **边界**：SQLite schema 不变、不回填；VM 仍仅容器 loopback、无鉴权（本地信任边界的残余风险见 `docs/usage.md`）；删除对象后 VM 序列保留至保留期，查询返回 404。
- **不兼容变更**：无；现有 API/页面/公开链接不变。

### 2.9.2（2026-12-04）

镜像内置 VictoriaMetrics v1.157.0 与容器生命周期：默认随主容器启动、数据存 `/data/victoriametrics`、`VM_ENABLED=0` 完全回退。

- **内置固定版本**：构建阶段使用官方 `victoriametrics/victoria-metrics:v1.157.0`，仅原样复制 `/victoriametrics-prod` 到 `/usr/local/bin/victoria-metrics`；不在运行时下载，不新增 npm 依赖、容器或宿主机端口映射。amd64 镜像增量 28,666,392 B（27.34MiB）。
- **进程模型**：PID 1 变为 `subdeck-vm-start` 监督者，默认启动 `victoria-metrics` 与 `node` 主进程两个子进程（均 node 用户）；VM 最多等待约 10 秒就绪，失败或运行中退出不阻塞、不重试；停止时转发 TERM/INT 并回收子进程。
- **配置与默认值**：`VM_ENABLED=1`、`VM_RETENTION_PERIOD=90d`、`VM_MEMORY_LIMIT=256MB`、`VM_STORAGE_PATH=${DATA_DIR}/victoriametrics`、`VM_LISTEN_ADDR=127.0.0.1:8428`；8428 仅容器 loopback，不新增宿主机端口；`VM_MEMORY_LIMIT` 是缓存预算，不是 cgroup 硬上限。
- **数据与备份**：新增 `/data/victoriametrics`，跟随 `/data` 卷；在线 tar `/data` 可能得到不一致的 VM 文件，改为停容器冷备份；备份清单含 `victoriametrics/`、`subdeck.db`、`secret.key`。
- **合规**：`THIRD_PARTY_NOTICES.md` 记录版本、来源、索引 digest 与 Apache-2.0；镜像内含 Apache-2.0 原文。
- **不兼容变更（旧 → 新）**：
  1. 单 Node PID 1 → 监督者 + VM + Node 三个进程（`VM_ENABLED=0` 回到单 Node）。
  2. 镜像约 +27.34MiB。
  3. 新增 `DATA_DIR/victoriametrics`；旧镜像忽略并保留该目录。
  4. 默认开启 VM，不需要时须显式 `VM_ENABLED=0`。
  5. VM 不健康时 Node 最多延后约 10 秒启动；停止约 1 秒。
  6. 备份口径改为停容器冷备份。
  7. 无 API/前端/SQLite/公开链接变更，`HEALTHCHECK` 仍只查 Subdeck。
  8. 本地 `npm start`/`npm run dev` 不启动 VM；无旧变量别名。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.9.2；`/health` 返回 `{"status":"ok","version":"2.9.2"}`，MCP `serverInfo.version` 同步。

### 2.9.1（2026-12-04）

安装与上报错误提示修复：采集器按状态码输出真实原因、安装试报区分 429、短链接使用说明补全、兑换新增审计。

- **采集器错误映射**：非 2xx 输出单行 `report failed: HTTP <状态码> <分类>`：401 token 无效或已轮换（退出 3）、400 载荷无效或时钟偏差（退出 4）、409 采样时间戳重复或乱序（退出 2）、429 上报过于频繁（约 60 秒周期，稍后重试，退出 2）、5xx 服务暂不可用（退出 2）、其他非 2xx 未预期响应（退出 2）。只追加服务端 JSON 的 `error.message` → `error` → `message` 第一个字符串字段，去控制字符/压成单行、自身 token 替换为 `***`、最多 200 字符（含省略号）；不回显 HTML、完整响应体、请求头、请求体或 URL。网络/超时/TLS/重定向统一 `report failed: network error`，可选细分 `：timeout`/`：connection`/`：tls`/`：redirect`，不打印 Go 原始错误。上报请求、方法、headers、payload、400 去 `upgrade_result` 重试一次、周期、重试与退出码均不变；2xx 仍静默。
- **安装试报 429**：采集器 429 与其他退出码 2 的失败共用退出码，安装脚本按采集器固定诊断行（行首 `subdeck-agent: report failed: HTTP 429`）识别：输出「提示：试报被限流（429），已跳过试报；定时任务将在下一周期重试」，保留采集器/600 配置/调度并退出 2，不再警告「网络或服务暂不可用」；401/400/5xx/网络失败保持原处理与提示。
- **短链接使用说明**：卡片 `title`、接入信息说明/就绪态、复制成功 toast、失败对话框与剪贴板手动面板补全 6 条规则：30 分钟内有效并显示到期时间、仅能成功打开一次、勿在聊天或浏览器预览（打开即消耗）、重新生成立即作废旧链接且勿重复生成、生成后直接复制到终端执行、执行报 404/安装失败时重新生成。布局、按钮、复制/生成行为、TTL、一次性与统一 404 均不变。
- **兑换审计**：每次可匹配到链接行的合法 `GET /i/<id>` 在兑换判定后写一条 `host.install_link.redeem`：`detail` 仅 `{result}`（`success`/`used`/`expired`/`token_mismatch`），`success` 时 `target_id` 为主机 id，失败不记 host_id，`target_name`/`username`/`ip`/`user_agent` 为空，`created_at` 为服务端时间；不记链接 id/hash/token/基地址。查不到（`not_found`）、405、格式非法 id 与限流 429 不写。公开响应仍为成功 200 脚本、失败统一 404 `Not Found`；审计写失败不影响响应；保留沿用 365 天。
- **不兼容变更（旧 → 新）**：
  1. 采集器 401：`report rejected: token invalid or rotated` → `report failed: HTTP 401 token 无效或已轮换：…`；400 同理；409/429/5xx/网络不再统一为 `network or server error`，网络单列 `network error`。退出码不变；依赖旧英文错误串的外部脚本需改为匹配 `HTTP <code>`/`network error`。
  2. 安装试报 429：`警告：试报失败（网络或服务暂不可用）…` → `提示：试报被限流（429），已跳过试报；定时任务将在下一周期重试`；其他失败提示不变。
  3. 短链接说明与 toast 文案改为 6 条完整规则；行为、接口、TTL、一次性与统一 404 不变。
  4. 新增 `host.install_link.redeem` 操作日志；无 API/字段/schema/协议变更。
  5. 采集器版本 2.9.0 → 2.9.1；自动升级关闭的主机保持旧文案，需手动重装或开启自动升级。

### 2.9.0（2026-12-04）

主机采集器按主机自动升级（默认关闭）：每主机开关、带签名的升级指令、采集器校验后原子替换、升级结果展示与审计。

- **每主机开关**：`hosts.auto_update`（默认 0，幂等迁移；旧库可读可插入）与最近升级结果列（状态/版本/错误码/服务端时间）；`GET /api/hosts` 与创建/更新响应新增 `autoUpdate`、`lastUpgrade`；`PUT /api/hosts/<id>` 接受严格布尔 `autoUpdate`，非法类型 400；未知 `upgradeUrl/command/force/lastUpgrade` 不存储、不执行。开关实际变化单独写 `host.auto_update`（detail 仅 `{enabled}`），同值不写，同次其它字段仍写 `host.update`。
- **升级指令**：上报 200 成功路径按条件追加可选 `upgrade{version,url,sha256,arch,signature}`：开关开启、`agent_version` 严格低于当前发布版本、`arch` 映射为 linux-amd64/linux-arm64、同版本二进制 + `.sig` + `SHA256SUMS` 齐全一致、公开地址为 HTTPS。URL 只由服务端官方版本化产物路径构造（根或 `/deck`，无 userinfo/query/fragment）；其余情况省略该键，状态码/鉴权/限流/409/429/`no-store` 不变；旧采集器忽略新字段。
- **升级结果**：上报请求新增可选 `upgrade_result{from,to,status,error}`，白名单/严格版本/枚举/长度校验，非法整条忽略但仍 200；只保留最近一条枚举/版本/服务端时间，不存原始文本/URL/响应体；旧服务端 400 时采集器去字段重试一次。
- **采集器自升级**：仅 HTTPS 同源、严格版本递增、架构匹配；下载 ≤32 MiB、连接 10s/总 120s、禁代理/重定向、TLS 校验；按大小 → SHA-256 → Ed25519（源码内置生产公钥）→ `--version` 精确匹配顺序校验；失败不执行不替换；同文件系统私有临时目录 + fsync + 原子 rename，保留 root-only `subdeck-agent.prev`；24 小时同目标节流；结果脱敏上报；`--loop` 升级后退出由 procd 重启。
- **构建/签名**：`npm run build:agent` 每版本产出 4 个公开件 + 2 个 `.sig`（`SHA256SUMS` 仍只列 install.sh 与两个二进制）；`AGENT_SIGNING_KEY` 必须为仓库外 600 Ed25519 私钥，缺 key 或与源码内置生产公钥不一致时构建失败；Dockerfile 以 BuildKit secret `agent_signing_key` 挂载，运行镜像无私钥；测试构建用独立测试公钥（`AGENT_TEST_BUILD=1`），生产构建不信任测试 key。
- **管理端**：卡片标签行只读 `自动升级 开/关`（失败 `· 失败`，高度仍 480/440、无卡片开关）；接入信息新增自动升级面板（开关/状态/最近结果/旧采集器与非 HTTPS 提示/风险）；编辑对话框编辑态提供开关；off→on 复用二次确认（远程二进制替换、HTTPS 同源、哈希/签名、失败保留旧版、Subdeck 被控风险、不提供远程命令），取消不发请求，on→off 立即生效；错误码中文映射，未知码「升级失败（未知原因）」，不显示 URL/token/原始错误。
- **不兼容变更（旧 → 新）**：
  1. 上报响应：`{ok:true}` → 条件性 `{ok:true,upgrade}`；无指令时仍 `{ok:true}` 且不出现 `upgrade` 键；既有状态码/鉴权/限流/`no-store` 不变，旧采集器忽略。
  2. 上报请求：白名单新增可选 `upgrade_result`；旧服务端 400 时采集器自动去字段重试一次。
  3. 主机对象：`GET /api/hosts`/创建/更新新增 `autoUpdate`、`lastUpgrade`（只增不改）；`PUT /api/hosts/<id>` 追加布尔 `autoUpdate`。
  4. 数据库 `hosts`：新增 `auto_update` 与 5 个最近升级结果列；无新表/索引，幂等迁移，旧版本可忽略新列。
  5. 采集器产物目录：每版本 4 件 → 6 件（追加两个 `.sig`）；公开四件路径/内容/`SHA256SUMS` 与安装链不变，`.sig` 不公开、不进入离线包/清单。
  6. `npm run build:agent` / Docker agent 阶段：无签名 key 也能构建 → 必须提供发布签名 key（BuildKit secret），否则失败；镜像不含私钥。
  7. 采集器安装目录：仅当前二进制 → 追加 `subdeck-agent.prev` 与 `upgrade` 状态文件（600）；配置/调度/token 不变。
  8. 卡片/接入信息/编辑：升级提示固定「不自动升级」→ 三变体（关/开且支持/开但旧采集器），新增只读状态、面板、开关与确认；关闭时仍为手动升级。
  9. 首次生效：旧采集器需手动安装/升级到 2.9.0 一次；2.9.0 发布后首次真实自动升级在下一版本（如 2.9.1）。手动安装链本期不校验签名，属于一次性残余风险。

### 2.8.3（2026-12-03）

主机卡复制图标默认复制一次性兼容短命令；接入信息精简、token 只读+轮换；安装脚本兼容无 sudo 与 noexec。

- **默认短命令**：卡片底部最左复制图标点击后调用 `POST /api/hosts/<id>/install-link` 生成 30 分钟一次性短链接，并复制响应中的兼容命令 `curl -fsSL '<链接>' | sh -c '<root/sudo 判断>'`：root 直接以 `sh` 执行，非 root 有 sudo 用 `sudo sh`，非 root 无 sudo 输出「需要 root 或 sudo 权限」并非零退出。三种短命令统一 POSIX sh，不依赖 bash。每次点击生成新链接，同主机旧链接立即失效。生成中 spinner、禁用且 `aria-busy`，按主机独立 loading；成功 Check 1.6s + toast「复制成功」（说明 30 分钟有效、仅可使用一次、root 直接执行/非 root 用 sudo、安装失败或过期后重新复制）。
- **失败与回退**：生成失败不写剪贴板、不自动复制完整命令，打开「复制短命令失败」对话框（重试生成 / 复制完整命令 / 取消）；剪贴板被拒打开短命令手动面板，展示本次兼容命令（只读自动全选），「重试复制」只复制同一条、不重新生成，关闭即清。
- **完整命令入口**：完整安装命令（root/sudo）、卸载命令、支持范围与安装失败处理、延迟探测说明收进接入信息「高级」折叠区，默认收起；更多菜单置顶保留「复制完整命令」（root 完整命令，沿用 HTTP 二次确认与手动回退），不触发生成接口。
- **非 HTTPS**：卡片复制图标禁用（不可点击、不可聚焦），`title` 与 sr-only 说明「短命令需要 HTTPS；可在「更多」菜单或接入信息复制完整安装命令」；不生成任何短链接；接入信息顶部警示压缩为一行，完整命令从「高级」进入。
- **接入信息精简**：核心区只保留升级提示（有新版时）、短命令（root `| sh` 与 sudo `| sudo sh` 两版 + 兼容说明 + root/sudo 选择说明）、下载安装脚本、下载离线包、token 只读+轮换；长说明压缩或移入「高级」，保留 token/脚本/离线包含凭据、用后删除与短命令 30 分钟一次性安全短句。
- **token 只读与轮换**：token 由只读输入框改为只读文本块（非输入框，可聚焦全选），行内新增显眼「轮换」按钮，复用现有轮换确认流程；成功后保持接入信息打开、刷新主机数据、清除旧 token 与已展示短命令；更多菜单「轮换 token」保留并复用同一流程。
- **安装脚本 noexec 兼容**：采集器二进制通过 SHA-256 后若临时目录不可执行，先探测 noexec；自动在安装目录或 `/var/tmp`、`/dev/shm` 创建 root 私有可执行目录完成版本校验与安装，退出时清理；无法自动切换时输出「临时目录不可执行（noexec）」与 `TMPDIR=/可写卷` 重试指引（root 与 sudo 两种写法）并非零退出。正常临时目录行为不变，显式 `TMPDIR` 优先；SHA-256 校验、HTTPS-only、失败非零与无半安装不变。
- **无 sudo 安装**：OpenWrt 系系统 root 直接使用卡片兼容命令或接入信息 root 版 `| sh`；有 sudo 的普通用户用 sudo 版 `| sudo sh`；非 root 且无 sudo 明确提示需要 root 或 sudo 权限并非零退出，不写采集器/配置/调度。
- **安全**：短链接与 token 只在内存和剪贴板；不进入页面 URL、localStorage/sessionStorage、应用/访问日志、审计、错误响应；不渲染 `<a>`；手动面板关闭即清；审计字段不变（动作/主机/版本/TTL）；短链接仍为 30 分钟一次性 bearer 凭据。
- **不兼容变更（旧 → 新）**：
  1. 卡片最左复制图标默认行为：复制完整 root 安装命令 → 生成并复制一次性兼容短命令；完整命令改由接入信息「高级」或「更多 → 复制完整命令」显式复制。
  2. 卡片默认剪贴板文本：完整命令 → `curl -fsSL '<url>' | sh -c '<root/sudo 判断>'`。
  3. 接入信息 root/sudo 短命令解释器：bash → POSIX sh（root 版 `| sh`、sudo 版 `| sudo sh`）；语义不变。
  4. 短链接生成响应：追加兼容命令字段（additive）；路由/TTL/存储/审计/采集器协议不变。
  5. 接入信息信息架构：完整命令/卸载/支持范围/失败处理/延迟探测移入「高级」；token 只读输入框 → 只读文本块并新增行内「轮换」按钮。
  6. install.sh：临时目录 noexec 时自动切换私有可执行目录或输出 TMPDIR 指引；正常环境与显式 TMPDIR 行为不变。
  7. 图标 `aria-label`「复制安装命令」→「复制短命令」；非 HTTPS 下该图标由「二次确认后复制完整命令」改为禁用。
- **提醒**：若主机 token 曾在聊天、截图等场景暴露，请在「监控 → 主机 → 接入信息 → token」行点「轮换」；轮换会使该主机旧短链接、已下载 `.sh` 与离线包失效，已安装采集器需重新执行安装命令。

### 2.8.2（2026-12-03）

主机卡显示采集器版本与可升级提示，移除网络迷你曲线，底部操作改为图标按钮。

- **可升级提示**：`GET /api/hosts` 顶层新增 `agentLatestVersion`（当前发布版本，与安装命令/产物同源）；卡片系统信息第 2 行末尾显示 `agent <版本>`，低于最新显示 `agent <当前> · 可升级 <最新>`（warn 文本，无独立徽标、底色或边框）；缺失/非法/待接入显示 `agent —`。接入信息顶部显示升级说明：重新执行任一安装命令即升级，不自动升级；不更换 token、不修改主机记录。
- **卡片布局**：移除网络上下行下的 60 分钟双线迷你曲线与颜色图例，保留上下行实时值、出站/入站累计、块状进度条与探测条；卡片固定高桌面 480、移动 440，所有状态、骨架与空/错误占位同高。
- **底部操作**：复制安装命令、接入信息、更多改为一行图标按钮（桌面 32×32、小于 900px 40×40、图标 16、组内 gap 4，与聚合卡一致）；更多菜单收编辑（名称/分组/到期/标签）、轮换 token、删除主机，接入信息不再出现在菜单。
- **不兼容变更（旧 → 新）**：网络曲线与图例移除（`series` 接口字段保留）；底部文字按钮改为图标按钮；更多菜单从头部移到操作行并移除「接入信息」项；卡片高度 520/480 → 480/440。无 schema、上报协议、token 与公开链接变更。

### 2.8.1（2026-12-03）

主机接入新方式：接入信息新增一次性短命令、含 token 的 `.sh` 安装脚本与双架构离线安装包；保留原长安装命令与复制 token。

- **一次性短命令**：管理员会话生成 `https://<基地址>/i/<id>`（id 32 位 base62，约 190 bit；DB 只存 SHA-256、token 哈希、基地址与 TTL），30 分钟有效、首次 GET 原子消耗；同一主机只保留 1 个有效链接，重新生成/轮换 token/删除主机后旧链接失效。`GET /i/<id>`（含 `/deck` 前缀）返回内嵌 token/基地址/版本/探测目标的引导脚本，先 HTTPS 下载并校验 SHA-256 后安装；HEAD/其他方法 405 不消耗，失败/过期/未知统一 404 `no-store`；每 IP 30 次/分钟。
- **下载 .sh**：`GET /api/hosts/<id>/install-script` 生成 `subdeck-agent-<安全主机名>.sh`（附件、`no-store`、每 IP 20 次/分钟），文件含 token 与内联变量头，`sudo bash <文件>` 安装、`--uninstall` 本地卸载（不需要 token/网络）。
- **离线安装包**：`GET /api/hosts/<id>/offline-package` 流式生成 `subdeck-agent-<安全主机名>-<版本>.tar.gz`（附件、`no-store`、每 IP 5 次/分钟），恰好含 `install.sh`、`linux-amd64`、`linux-arm64`、`SHA256SUMS`；包内 `install.sh` 首部带显式离线包标记，按 `uname -m` 选择架构、校验脚本与二进制后安装，不请求 Subdeck 产物下载端点；离线模式不需要 curl/wget，篡改/缺架构/缺条目在写入前非零退出。
- **离线模式信任边界（审查 SR-01）**：只有离线包生成的 `install.sh` 同时带首部注释标记与 `SUBDECK_AGENT_OFFLINE_PACKAGE=1` 时才读取同目录产物；在线 `.sh` 写 `SUBDECK_AGENT_ONLINE_ONLY=1`，公开 `install.sh` 无标记，即使同目录被植入 `SHA256SUMS` 与二进制也始终从 Subdeck 下载，仅靠环境变量伪造标记无效。
- **旧产物保留（AC-12）**：新增 `HOST_AGENT_ASSET_DIR` 可选只读目录，产物下载先查镜像 `public/agent/<version>`、再回退该目录中的旧版本 `<version>/` 四件；两处都没有返回 404，旧版本长命令与卸载命令不再因新镜像只含当前版本而失效。
- **前端**：接入信息顶部新增「更短的接入方式」区块（短命令四态、两个下载三态、有效期、失效提示、复制失败手动面板），非 HTTPS 禁用三个入口；轮换/删除确认补充三种方式同时失效；短链接只存在组件内存，不写 URL/storage、不渲染 `<a>`。
- **安全**：完整 token 只出现在短链接脚本响应体、`.sh`、离线包内 `install.sh` 与管理员主动查看/复制；短链接 id 不进应用日志/审计，DB 不存完整 id/token；离线包不在服务端落临时文件；新增 `host_install_links` 表（幂等 `CREATE TABLE IF NOT EXISTS`），已用/过期记录由每小时清理任务删除（最长约 1 小时残留）；审计只记动作/主机/版本/TTL。
- **不兼容变更（旧 → 新）**：
  1. 新增公开路径 `GET /i/<id>`（根与 `/deck`）；反向代理/CDN 必须对该路径关闭访问日志并禁止缓存，否则新功能不得启用。
  2. 新增管理员下载接口 `/api/hosts/<id>/install-script` 与 `/api/hosts/<id>/offline-package`，需 HTTPS 基地址（根或 `/deck`）；HTTP 管理页禁用。
  3. 新增业务表 `host_install_links`（业务表 40 → 41）；轮换/删除语义扩展为同时使一次性链接、已下载 `.sh`/离线包失效。
  4. 原长安装命令、`/api/host/agent/<version>/*`、采集器协议/字段与主机/服务页面不变。

### 2.8.0（2026-12-03）

监控（主机管理 + 服务可用性监控）：把「接入与状态」整页替换为「监控」菜单（`/monitor`，主机 / 服务两个 tab）；家庭服务与客户端接入整体下线，数据库旧表与历史数据保留但不读写、不 DROP。

- **导航与页面**：一级导航第 4 项改为「监控」（`/monitor` → `/monitor/hosts`）；新增主机管理 tab（主机 CRUD、分组、到期、标签、状态与指标卡、接入信息）与服务 tab（HTTP/TCP/Ping 监控、心跳、可用率、证书、行内详情）。
- **主机采集器**：新增 Go 采集器（`npm run build:agent`，固定 Go 1.25.5、`CGO_ENABLED=0`、仅 linux-amd64/arm64），产物写入 `public/agent/<version>/` 且不提交 git；一键安装命令与 `hk_` token，公开 `POST /api/host/report`（Bearer、≤32 KiB、根与 `/deck` 同实现），公开下载安装脚本、`SHA256SUMS` 与二进制；安装脚本支持 Debian/Ubuntu/CentOS（systemd）、OpenWrt（procd/cron）、DSM 6/7（cron），校验 SHA-256、强制 HTTPS 证书校验并禁止重定向（curl 或 GNU wget；busybox wget/uclient-fetch 拒绝并提示）、root/sudo、卸载与重装；默认 ICMP 目标 223.5.5.5、3 包/1 秒/≤5 秒，root/CAP_NET_RAW 不足时延迟/丢包显示「—」。
- **安全加固**：服务监控目标/状态页 token 加密前用既有密文复核 `secret.key` 一致性（缺失/不匹配返回可操作 503，不静默换 key）；安装下载只接受 HTTPS、非 https/3xx 重定向失败、空文件与清单缺条目拒绝；公开产物只经 `/api/host/agent/<version>/*` 流式下载（静态 `/agent/**` 404）；状态页授权后 30 秒内部缓存（客户端仍 `no-store`）；关闭后重新启用状态页重置 slug 并轮换 token；上报端点 `HEAD` 返回 405；服务通知 eventKey 去掉时间戳，避免事件状态表无界增长。
- **服务监控**：新增 `service_monitors` / `service_heartbeats`；HTTP（GET/HEAD、期望状态码、证书）、TCP（端口连通）、Ping；间隔 60/120/300 秒、超时 1–60 秒、重试 0–5 次；最近 50 次心跳、24h/30d 可用率、响应时间曲线；暂停/恢复、按名称确认删除、最多 50 项。允许私网目标，但始终阻断元数据/回环/link-local/未指定/组播/广播，DNS 与每跳重定向复检；HTTP 最多 5 跳、不读正文、TLS 校验；Ping 能力不可用显示「环境不支持」。
- **公开状态页**：新增 `/status-page/<slug>`（默认关闭、可选 token），只显示名称/分组/状态/可用率/心跳/最近检查；关闭或 token 错误统一 404，带 CSP 与 `noindex`。旧 `/status/<slug>` 返回 404。
- **通知**：事件从 8 类增加到 10 类，新增 `service_down`（服务离线）与 `service_recovered`（服务恢复）；既有渠道不自动订阅，服务通知只在状态变化时发送、60 秒冷却、每项独立开关。
- **数据与备份**：新增 `hosts`、`host_samples`、`service_monitors`、`service_heartbeats`（共 40 张业务表）；主机 token、服务目标与状态页 token 均依赖 `secret.key`，备份必须与 `subdeck.db` 成对保存；旧 `family_services` / `family_service_checks` 与 family settings 保留但不读不写。
- **不兼容变更（旧 → 新）**：
  1. 一级导航第 4 项：接入与状态 → 监控（`/monitor`）；旧 `/services*`、`/hosts` 不注册、不做重定向，落到资源首页。
  2. 家庭服务与客户端接入：页面、API、接入向导与客户端看板移除；不会影响既有聚合/订阅/MCP/AI 公开链接。
  3. 家庭状态页 `/status/<slug>` → 服务监控状态页 `/status-page/<slug>`（默认关闭、token 可选）；旧链接 404。
  4. 安装下载：只接受 HTTPS，非 HTTPS 基地址与 HTTPS→HTTP/任意 3xx 重定向直接失败；OpenWrt 需先安装 curl 或 GNU wget（busybox wget/uclient-fetch 不再静默降级）。
  5. 公开产物：`/agent/<version>/*` 静态路径不再公开（404），统一走 `/api/host/agent/<version>/*` 流式下载。
  6. 状态页关闭后重新启用：重置 slug 并轮换 token，旧分享链接不复活。
  7. 通知事件：8 类 → 10 类；`service_down` / `service_recovered` 需在通知渠道中手动勾选。
  8. 主机凭据：新增每主机 `hk_` token（可轮换/删除失效），与 `sk-` 凭据独立。

### 2.7.4（2026-12-02）

技术债批 + 令牌格式统一：MCP Token 与聚合/订阅访问令牌的新生成值统一为 `sk-` + 48 位 base62（旧值继续有效）；通知 webhook 跟随 301/302/303 时由 POST+body 改为 GET 无 body（307/308 保持 POST+body）。其余为依赖、测试卫生与门禁整理，无新增功能、无 schema 变更、无公开 API 路径/字段变更、无新增运行时依赖。

- **令牌格式统一**：MCP Token、聚合/订阅访问令牌的新生成值统一为 `sk-` + 48 位 base62（总长 51；MCP Token 前缀保持 12 位）；前端生成、后端自动生成、迁移脚本与 publish-conversion 生成分支统一。旧 `sdk_` MCP Token 与旧 base64url 访问令牌继续有效（鉴权不解析格式）；轮换只影响被轮换的 Token 自身。
- **通知 webhook 重定向**：跟随 301/302/303 时下一跳改为 GET、无 body，并移除 body 与签名相关头；307/308 保持 POST 与 body。逐跳 SSRF 校验与跨源鉴权头剥离不变。
- **fixture 自检 flake 修复**：V1 密文整值只做密文分类（保留 `v1_total`），跳过文本与等值规则，消除随机误报；不可解密/明文非哨兵仍命中，扫描器版本不变（测试基础设施，无产品行为）。
- **技术债清理**：dev 传递依赖 `cross-spawn` 7.0.6 → 7.1.2（`npm audit` 两口径 0）；4 个测试临时目录用完即清且失败不掩盖结论；infra 运行期 `console` 统一改为注入式 logger（结构化 stdout，`banners.js` 为唯一允许清单）。
- **门禁口径（非产品行为）**：`disable-comments` 扩到 `src/` 与 `web/src/` 并保护 `jsx-a11y`，修复规则名引号/多短横理由旁路；`check-size` 将 `test/**/*.mjs` 归入 test 规模分类；`complexity`/`max-params`/`react-refresh` 归零；`docs/tech-debt.md` 漂移修正与销项登记。
- **不兼容变更（旧 → 新）**：
  1. MCP Token 新生成值：`sdk_<8hex>_<48hex>` → `sk-` + 48 位 base62（总长 51，前缀 12 位）；旧值继续有效，轮换只影响自身。
  2. 聚合/订阅访问令牌新生成值：base64url → `sk-` + 48 位 base62；旧值继续有效，重新生成/轮换后旧值仅对该聚合/订阅失效。
  3. 通知 webhook 跟随 301/302/303：POST+body → GET 无 body；307/308 保持 POST+body。
  4. 内部（非公开契约）：`web/src` 的 `jsx-a11y` 禁用注释仅允许 3 类例外（`media-has-caption`、`no-autofocus`、`no-noninteractive-tabindex`）；`test/**/*.mjs` 规模分类改为 test；infra 运行期日志由 console 改 logger（结构化 stdout，日志检索口径变化）。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.7.4；`/health` 返回 `{"status":"ok","version":"2.7.4"}`，MCP `serverInfo.version` 同步。

### 2.7.3（2026-12-02）

测试稳定性修复：消除两处测试误报，无产品行为、接口、数据与配置变更，镜像运行行为与 2.7.2 一致。

- **e2e O3 快照标题断言**：聚合页「订阅链接」对话框内容快照区的标题断言由包含匹配改为 `exact: true` 精确匹配，不再与空态标题「暂无内容快照」产生 strict 模式歧义误报（`e2e/aggregates/ac-verification.spec.ts`；用例语义不变）。
- **访问日志费用矩阵单测**：`COST_ROW_CASES` 由单用例循环展开改为 `it.each` 拆成 14 个独立用例，消除矩阵整体超时导致的一处失败连带全组误报（`web/src/pages/logs/access-logs-tab.test.tsx`；断言语义不变）。
- **不兼容变更（旧 → 新）**：无（产品行为、公开链接、管理端接口与响应字段、数据与配置均不变；仅测试代码内部调整）。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.7.3；`/health` 返回 `{"status":"ok","version":"2.7.3"}`，MCP `serverInfo.version` 同步。

### 2.7.2（2026-12-02）

AI 消耗页补聚合维度明细表：统计与日志 → AI 消耗新增「聚合明细」表（按聚合分组的请求 / 失败 / Token 合计 / 定格预估费用 / 费用状态 / 最近调用，插在「按单位用量」与「渠道与模型明细」之间），`/api/stats/traffic` 响应的 `ai` 对象新增 `aggregates` 数组与 `unattributedAggregateRequests` 数字（只加不改不删）。费用沿 AI-3 定格口径（同一 `cost_class` 判定，known 计额 / invalid+unknown_key+no_key 计未知 / unbilled 与非计费视同不存在），不回算；归一阶梯 target_id → slug → 历史名 → 未归属（slug 命中即合并进该聚合行，含停用 / 到期 / 无密钥聚合的 404 行；无法归属的行只计数不进明细）。无表结构变更、无新增运行时依赖，`package.json` 版本未改（随版本火车发布时另定）。

- **后端**：`src/modules/logs/traffic-stats/` 新增聚合维度查询（与渠道查询同窗口、同探测排除，SQL 内聚合，`json_valid` 守卫）与归一 / 费用四态组装；查询条件不加 `target_type='aggregate'` 过滤（写入侧 `kind='ai'` 只有 AI 网关一个来源）；渠道 `AI_CHANNELS_SQL` 的费用分类 CASE 抽为 `sql.js` 共享常量，语义不变。新字段随既有 10s TTL 统计缓存走，无新缓存逻辑。
- **前端**：新组件 `web/src/pages/logs/ai-aggregates-table.tsx`（7 列、`testId="ai-aggregates-table"`、费用三态 + 文字四态状态列、本地状态映射不与渠道共用、<900 移动卡片沿渠道表）；`traffic-model.ts` 解析层与夹具同步。
- **测试**：新建 `test/ai-aggregate-stats.test.js`（归一三分支 + slug 兜底合并、费用四态、探测排除、count_tokens、恒等式 sum + 未归属 = ai.requests、脏 detail 守卫）；`ai-tab.test.tsx` 扩展（表出现、7 列头、四态、空态与页脚）；新建 `e2e/logs/ai-aggregate-table.spec.ts`（真实网关写路径 + 390 视口）；特征夹具 `test/fixtures/traffic-stats-characterization.json` 按 AI-3 先例一次性重生成（差异全部落在 `ai.aggregates` / `ai.unattributedAggregateRequests`，其余字段零变化）。
- **不兼容变更（旧 → 新）**：
  1. `/api/stats/traffic` 响应 `ai` 对象：无聚合明细 → 新增 `aggregates`（恒为数组）与 `unattributedAggregateRequests`（恒为数字）；既有字段名称与类型零变化（管理端接口，不做旧 shape 回退）。
  2. AI 消耗页内容序列：按单位用量 → 渠道与模型明细 → 页尾说明 → 按单位用量 → 聚合明细（新）→ 渠道与模型明细 → 页尾说明（原文案零改动）。
  3. `test/fixtures/traffic-stats-characterization.json`：旧 stats 响应基线 → 一次性重生成（测试资产，非公开契约）。
- **回滚**：回退提交即恢复 2.7.1 行为（AI 消耗页无聚合明细表、响应无新字段）；纯代码改动，无数据迁移。

### 2.7.1（2026-12-01）

订阅删除联动清空内容快照（S-33 收口，2.7.0 已知限制）：删除代理订阅时，清空仍引用该订阅名的聚合的全部格式内容快照，避免已删除订阅的节点从旧快照持续回流。签名、冷却、回退边界、响应头与管理端契约不变；无表结构变更、无新增运行时依赖，`package.json` 版本未改（随版本火车发布时另定）。

- **联动范围**：既有联动（启停状态、访问密钥、隐藏链接聚合删除）照旧；新增收尾步骤扫描剩余 `kind='substore'` 聚合，按成员名精确同名匹配（字符串与 `{name}` 对象成员同口径、trim），对命中聚合清空全部格式快照行；TVBox/书源/规则等其它 kind 不参与；不改聚合行与 `config.subscriptions`、不递增 revision。
- **容错**：逐聚合吞错告警（含聚合 id 与错误摘要，不含快照内容/签名），部分成功保留；扫描或清空任何失败都不阻断订阅删除，管理端仍返回 200。
- **审计**：`subscription.delete` 的 detail 新增 `clearedAggregates` 数值（成功清空的聚合计数，始终写入含 0）；不含快照内容、签名、错误文本或聚合明细。
- **不兼容变更（旧 → 新）**：
  1. 删除代理订阅后，引用该订阅名的（可见）聚合内容快照：旧快照保留、源故障时持续 stale 下发已删订阅节点 → 全部格式行被清空；该聚合公开链接在用户编辑聚合（移除/替换已删成员并保存）之前按生成失败返回（典型 502，无缓存头），编辑保存后恢复 fresh。
  2. `subscription.delete` 审计 detail：无联动信息 → 新增 `clearedAggregates` 数值。
- **回滚**：回退提交即恢复 2.7.0 行为（删除后旧快照保留，回到已知限制状态）；纯代码改动，无数据迁移。
- **验证**：`npm test`、`npm run gate:dev`、`docs:check`；后端用例使用临时 `DATA_DIR` 与桩引擎，数据前缀 `scf-`。

### 2.7.0（2026-12-01）

代理订阅内容快照兜底：成功生成的内容持久化到 SQLite，上游/引擎失败且签名匹配时回退上次成功内容，公开链接不再因单个上游 404/超时持续 502。新增 `subscription_content_cache` 表与启动迁移清空；新增订阅聚合详情 `contentCache` 与「清除内容快照」管理入口；`/sub` 成功响应新增缓存头与 stale 访问日志标记。无新增运行时依赖，`package.json` 版本未改。

- **持久化与回退**：每个「聚合 × 输出格式」保留最近一次成功内容；成功即覆盖并清空失败状态；失败只更新 `last_failed_at` 与脱敏 `last_error`（≤1000，不含 URL/token/uuid/密码）。聚合删除级联、保存编辑/启停清空、发布迁移清空、管理端手动清除；普通重启不清空。
- **签名**：generator + 聚合 `id/slug/revision/accessToken` + 解析后格式 id + 三个查询参数 + 当前启用成员有序列表；不含 `publicBaseUrl`；成员启停与隐藏链接同步令牌都会使旧快照失配。
- **请求流程**：鉴权/格式校验之后先做本地成员预检（全停用 503、无成员且无 collection 502），再读快照、300 秒冷却短路，最后实时生成；生成阶段失败仅在签名匹配时回退；全停用 503 永不被冷却/快照覆盖；引擎未启动 503 可回退。
- **响应头**：`X-SubDeck-Cache: fresh|stale`；stale 额外 `X-SubDeck-Cache-Age`（整数秒，来自 `cached_at`）；304/HEAD 同头；错误响应不加缓存头。
- **管理端**：`GET /api/aggregates/:id` 订阅聚合新增 `contentCache`（`formatId/bytes/cachedAt/lastFailedAt/lastError`，不含正文/签名）；新增 `DELETE /api/aggregates/:id/content-cache`（鉴权、仅订阅聚合、幂等、审计 `aggregate.content_cache_clear`）；「订阅链接」对话框新增内容快照区与二次确认清除。
- **迁移**：独立 marker `subscription_content_cache_clear_v1` 保证即使 `publish_conversion_v1` 已存在的存量库也清空一次；有行时先备份，失败不删除、不写 marker。
- **不兼容变更（旧 → 新）**：
  1. 源故障公开链接：`502 Format Unavailable` → `200` + 上次成功内容，`X-SubDeck-Cache: stale` + `Age`；客户端可能拿到较旧节点。
  2. 正常公开链接：无缓存头 → `X-SubDeck-Cache: fresh`。
  3. 上游恢复可见时间：每次请求都触达上游 → 失败后 300 秒内不触达，源恢复后最长 300 秒仍可能 stale。
  4. 配置变更/启停后：无快照 → 清空该聚合快照；若源同时故障，下一次成功前返回 502。
  5. 升级/发布迁移后：整表清空一次；首次成功前无回退。
  6. 管理端：订阅聚合无缓存信息/清除入口 → 对话框展示缓存元数据并提供「清除内容快照」。
  7. 管理 API：`GET /api/aggregates/:id` 订阅聚合新增 `contentCache`；新增 `DELETE /api/aggregates/:id/content-cache`。
  8. 访问日志：stale 请求 `detail.cache = "stale"`；fresh/错误不变。
  9. 引擎未启动：有快照时由 503 变 200 stale；无快照维持 503 文案。
  10. 参数变体：同一聚合 × 格式只保留最后成功的一行；切换参数后旧变体在源故障时不回退。
- **回滚**：恢复上一镜像即可，旧版本不读取该表，公开链接恢复原 502 行为；表与数据保留，重新发布后继续使用；需要时管理端手动清除。发布由之后的发版任务在用户确认后执行。
- **验证**：`npm test`、`npm run test:web`、`npm run gate:dev`、`docs:check`；后端用例使用临时 `DATA_DIR` 与桩引擎，数据前缀 `scf-`。

### 2.6.8（2026-12-01）

AI-3 费用定格：改价不再改写历史。请求完成时把当次费用定格写进访问日志 `detail`，AI 消耗统计只读定格值，不按当前价格回算。2026-12-01 需求变更：本版本上线后清空全部调用记录与用量累计（保留操作日志），统计从零开始，不兼容上线前的旧记录（不回算、不标注旧记录条数、不新增 `legacyCostRequests`）。纯代码改动，无表结构、索引与数据迁移，无新增运行时依赖；公开链接、公开 API 路径与 AI 网关协议不变。统计口径、访问日志 `detail` 字段、三处界面与发布时的一次性清理有不兼容变化，见下方清单。

- **请求完成时定格费用**：计费请求在 `detail` 里带 `cost`（元，保留 6 位小数）、`cost_mode`（`usage` / `per_request` / `per_unit` / `expression`），表达式有档位再带 `cost_tier`；算不出带 `cost_unknown: true`；当时未配置计费带 `cost_unbilled: true`，三态互斥。只有最终满足计费请求口径的行才写，`count_tokens`、4xx/5xx、499、流式中途错误、`GET` / `OPTIONS` / `HEAD` 一个键都不写。写入失败不影响网关响应与计数表。
- **只算一次、只舍入一次**：计数表与访问日志用同一个 6 位小数金额。按量四项用量全 0 的成功请求记「费用未知」，不再记 0 元；按量、按次补单次费用上限（`MAX_BILLING_COST`，10 的 12 次方元/次），超限记「费用未知」。
- **统计只读定格值**：渠道行费用 = 计费行合法定格 `cost` 之和；`cost` 缺失或非法、`cost_unknown`、无键行（部署到清理之间的旧行、写入降级的行）一律按「费用未知」计入未知数与总请求数，不回算；`cost_unbilled` 行在费用统计里视同不存在；非计费行即使带费用键也不计入。有已知也有未知是 `partial`，只有未知是 `error`。不再逐条求值表达式；表达式行数 / 时长上限与六个统计侧表达式上限环境变量删除。统计接口不返回 `ai.channels[].legacyCostRequests`、`ai.legacyCostRequests`、`ai.holidayDataMissingYears`、`ai.channels[].missingYears`；`ai.holidayData` 保留。
- **界面三处**：访问日志详情 AI 区加「费用」行（`0.0123 元`，带档位 `0.0123 元 · 非高峰`；非法 `cost` 与 `cost_unknown` 显示「费用未知」；未计费与无键行不显示；五个键不再以原键回显）；模型抽屉「价格」区在启用计费时显示「修改价格只影响之后的请求，历史费用不变。」；AI 消耗页总费用说明改为「费用以请求完成时的记录为准，改价只影响之后的请求；以上游账单为准。」，渠道明细「预估费用」只保留金额与「下限」，不再有旧记录标注；节假日提示删除「缺少 N 年节假日数据」句，「节假日计费数据」保留。
- **发布时一次性清理（由发版任务执行，不在本改动内）**：切完新镜像后、由部署角色在备份后清空 `access_logs` 全部记录（AI 调用与订阅 / 公开链接访问）与 `ai_usage_counters`，保留 `audit_logs`；统计与预算 / 告警累计从 0 开始。一次性操作，不做成功能按钮。
- **不兼容变更（旧 → 新）**：
  1. AI 消耗页「渠道 + 模型」费用：查询时用当前价格回算全部计费请求 → 只把访问日志里定格的 `cost` 求和；没有合法定格金额的计费行按「定格未知」计，不回算。
  2. 改价后的表现：历史费用跟着变 → 历史费用不变，只有之后的请求按新价。
  3. 总费用（`ai.estimatedCost`、`ai.costStatus`、`ai.costPartial`）：全部按当前价格回算 → 各渠道行定格金额之和；无法定格的渠道参与状态、不提供金额。
  4. 渠道行费用字段（`estimatedCost`、`costStatus`、`costPartial`、`costUnknownRequests`、`costEvaluatedRequests`、`costTotalRequests`、`costMessage`）的语义按新口径变化；不返回 `legacyCostRequests`，删除内部重复字段 `statusReason`。
  5. 费用未知请求数（渠道行 `costUnknownRequests`）：只数非对话推理行 → 数全部计费行里没有合法定格金额、也不是未计费的行（含 `cost_unknown`、非法 `cost`、无键行）；`ai.units.costUnknownRequests` 不变。
  6. 「部分估算」的触发面：只有非对话行未知、表达式求值失败或到限才触发 → 任何计费行的定格未知都触发；有已知也有未知是 `partial`，只有未知是 `error`。
  7. 表达式渠道的统计：逐条回算 + 行数 / 时长上限 → 只按 `detail.cost` 求和；六个环境变量不再生效（代码删除）。「求值失败」「部分估算下限」不再由统计产生；请求完成时写入的 `cost_unknown` 仍显示为「费用未知」。
  8. 按量模式零用量：成功响应但四项用量全 0 时记 0 元 → 记 `cost_unknown`，不计入金额。
  9. 计数表累加的费用值：按量、按次是未舍入值 → 与访问日志相同的 6 位小数；预算卡片和告警读到的费用因此有不超过 0.0000005 元/次的差异。
  10. 按量、按次的单次费用上限：没有上限，异常值原样写入 `cost`（`NaN`、`Infinity` 会落成 `null`），计数表把非有限值归 0 → 超过上限记 `cost_unknown`、不写 `cost`；计数表 `cost_unknown +1`、`cost +0`。
  11. 「未配置计费 + 零用量」的非对话行：`detail.cost_unknown: true`（详情显示「费用未知」；计入「按单位用量」卡片的「费用未知 N 次」）→ `detail.cost_unbilled: true`（详情不显示费用行；不再计入「费用未知 N 次」）。上线前的同类行不改写，但按新口径不再回算。
  12. 访问日志 `detail`：AI 计费行没有费用键 → 带 `cost` 和 `cost_mode`（表达式有档位再带 `cost_tier`），或 `cost_unknown: true`，或 `cost_unbilled: true`，三态互斥；非计费行不变。`cost_unknown` 的写入范围从「只有非对话推理」扩到「所有计费入口在算不出费用时」。
  13. 访问日志详情面板：AI 区没有「费用」行 → 有；`cost`、`cost_mode`、`cost_tier`、`cost_unbilled`、`cost_unknown` 不再以原始键回显；`cost` 键在但值不合法的行显示「费用未知」。
  14. 模型抽屉「价格」区：没有说明 → 有「修改价格只影响之后的请求，历史费用不变」。
  15. AI 消耗页费用说明：按当前计费配置估算的兜底句 → 以请求完成时记录为准的说明；没有旧记录标注；没有金额且没有其他提示时不再显示兜底句。
  16. 统计接口字段：`ai.holidayDataMissingYears` 删除；`ai.holidayData` 保留；不返回 `ai.channels[].legacyCostRequests`、`ai.legacyCostRequests`、`ai.channels[].missingYears`。
  17. 上线前的调用记录与日志：保留并按当前价格回算 → 发版任务在切完新镜像后清空 `access_logs` 与 `ai_usage_counters`（保留 `audit_logs`），清理前备份；统计从空开始。回退代码不会恢复已清空的调用记录，以发版备份为准。
  18. 文档：`docs/usage.md` 计费估算、表达式统计上限、节假日提示、访问日志 `detail` 四处；`docs/ai-model-types.md` §4.3、§4.6。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.8；`/health` 返回 `{"status":"ok","version":"2.6.8"}`，MCP `serverInfo.version` 同步。

### 2.6.7（2026-12-01）

AI 网关日志两项合班：豁免 `/api/hello` 连接预热探测且不计入统计（AI-2-1）；AI 调用记录补全，访问日志 detail 带上游密钥标识、候选序号与上游请求次数，详情面板按调用链展示（AI-2-2）。纯代码改动，无表结构、索引与数据迁移，无新增运行时依赖；公开链接、公开 API 路径与 AI 网关协议不变。统计口径、访问日志 detail 字段与详情面板展示有不兼容变化，见下方清单。

- **网关探测豁免**：`HEAD` / `GET /cc/<slug>/api/hello`（含尾斜杠写法）不带任何凭据时跳过鉴权直接回 200（HEAD 无响应体，GET 返回 `{"ok":true}`），只代表地址可达，不代表密钥有效；带了凭据照常校验（错误 401 + `WWW-Authenticate: Bearer`，正确 200）。聚合不存在、停用、已到期、无访问密钥仍是 404；其它方法（不带密钥 401，带密钥 404）与其它路径的鉴权结果不变。探测不触达上游、不读预算、不写 AI 用量、不触发失败通知，访问日志照记。
- **统计排除探测行**：AI 消耗（总计、渠道 + 模型明细、按模型、趋势）、流量统计（总览、趋势、按类型、热门目标、按变体，含 MCP「访问日志摘要」）与「客户端接入」页的请求数、最近访问、最近状态、目标类型统一排除 `kind = 'ai' AND variant = '/api/hello'` 的行；按路径排除、不看状态，历史 401 探测行一并从统计消失。访问日志列表与 AI 助手日志诊断仍能查到探测行。
- **密钥标识进日志**：对话（messages / chat/completions / responses）、非对话（embeddings 等）与 count_tokens 三个入口在每次真正向上游发请求前记录本次密钥的 `{ id, name }`，落库取最后一次尝试。新产生的 AI 行 `detail` 带 `upstream_key_id`（`ai_upstream_keys.id`；上游「不需要鉴权」记 0）与 `upstream_key_name`（删除控制字符、去首尾空白、按码点截 60；id=0 时不写）。只记 ID 与名称，绝不记密钥内容、打码值、`key_cipher`、Authorization 或上游地址；`keyEntries` 条目补 `name`，`key` / `mask` 不进入观测回调。
- **候选与次数**：非 499 的 AI 行在至少发出过 1 次上游请求时另带 `candidate_index`（最后被发出的候选序号，1 起）与 `upstream_attempts`（实际发出的上游请求数，含换密钥与 thinking 重试），数据源是 `abort-tracker.js` 的内存状态，在 `finalizeLogContext` 落库；未触达上游的行不写。499 行落库的 `abort_*` 四键键名和值逐字节不变，不写 `candidate_index` / `upstream_attempts`，但发出过上游请求的 499 行同样带 `upstream_key_id` / `upstream_key_name`。
- **详情面板 AI 区**：按「AI 聚合 → 聚合模式 → 请求模型 → AI 模型 → 实际模型 → 命中候选 → 上游密钥」展示调用链；通用「目标」行对 AI 行原地改名「AI 聚合」；「渠道」行改为「AI 模型」（资源名 · slug，缺资源名不显示、不回退模型名）；`client_model`、`mode`、`priority`、`weight`、`target_type` 与四个 `abort_*` 键不再以原键回显；499 行以「中断阶段」「上游状态」中文行显示 `abort_stage` / `abort_upstream_status`；「首字时间」「Tokens」缺数据不显示；探测行显示「请求类型：连接预热探测」且不显示 AI 模型 / 实际模型 / 上游密钥 / 命中候选等调用链行。
- **安全与观测**：观测回调只收 `{ id, name }`；回调抛错由 tracker 吸收，三个入口都不影响网关响应与状态码；网关请求不写操作日志（审计增量 0）；访问日志 detail 与 AI 报错通知 0 命中假密钥、打码值、密文、Authorization 与上游 URL，通知不带新字段。资源配置审计按既有口径记录脱敏后的 `baseUrl`（仅管理员可见），不属于本任务新增。
- **顺带小项**：探测 200 响应补 `Cache-Control: no-store`（与同路径 404 分支对齐）；`docs/architecture.md` 端点摘要写 `/cc/<slug>/api/hello`；`AGENTS.md` 代码规范版本号订正为 `docs/coding-standards.md` 的实际版本 v3.3；「探测前后预算已用额度不变」补正式测试断言。
- **文档与测试**：`docs/usage.md` 的 `/cc/` 鉴权说明写明连接预热探测例外（200 不代表密钥有效），并补 4 个新键、「最后一次尝试」口径、不记密钥内容与 499 排障说明；`docs/ai-model-types.md` 同步 AI 网关日志字段；新增探测豁免集成测试（`test/ai-gateway-probe.test.js`）与统计特征测试（`test/access-log-probe-stats.test.js`），以及密钥日志集成测试、落库收尾单测、生产抽样脱敏夹具、详情面板 5 种情形与观测回调抛错测试。
- **不兼容变更（旧 → 新）**：
  1. `HEAD` / `GET /cc/<slug>/api/hello` 不带凭据（含尾斜杠写法）：401 → 200。
  2. 同一路径带正确的聚合访问密钥：404 → 200，响应相同。
  3. AI 消耗和流量统计（含 MCP「访问日志摘要」）包含探测行、历史 401 计入调用数和失败数 → 不包含，历史数字相应变小；访问日志原样保留。
  4. 「客户端接入」页的请求数、最近访问、最近状态、目标类型和合计包含探测行 → 不包含；只发过探测、没有业务请求的客户端不再出现在列表。
  5. 文档写「所有 `/cc/` 端点都需要有效的聚合访问密钥」 → 写明探活例外，并说明 200 不代表密钥有效。
  6. AI 访问日志 detail 没有密钥标识、候选序号、上游请求次数 → 触达上游的新行（含 499）带 `upstream_key_id`、`upstream_key_name`（id>0 且名称非空时）；非 499 行另带 `candidate_index`、`upstream_attempts`；499 行落库的 `abort_*` 四键不变。
  7. 详情面板上游资源叫「渠道」，不带 slug；缺资源名时回退显示模型名 → 叫「AI 模型」，显示「资源名 · slug」；缺资源名时不显示该行，不回退。
  8. `client_model`、`mode`、`priority`、`weight`、`target_type` 以英文原键显示 → 归入「请求模型」「聚合模式」「命中候选」；`target_type` 不再显示；旧的非 499 行没有候选序号时 `priority` / `weight` 也不再单独显示；detail 里的 `key_cipher`、`key_prefix`、`mask`、`upstream_key` 及其余 `upstream_key_*` 变体不再以原键或值回显（后端不写这些键，属防御兜底；`upstream_key_id` / `upstream_key_name` 不受影响，正常显示）。
  9. 详情面板没有「聚合模式」「请求模型」「命中候选」「上游密钥」行 → 有，按数据条件显示；499 行用 `abort_candidate_index` / `abort_upstream_attempts` 回退显示「命中候选」，带 `upstream_key_*` 的 499 行显示「上游密钥」；「上游密钥」行只在 `upstream_key_id` 为非负 JSON 整数时显示（`0` 显示「不需要鉴权」），`null` / 空串 / 缺失时不显示。
  10. 499 行的 `abort_candidate_index` / `abort_upstream_attempts` 以原键显示 → 归入「命中候选」行，不再以原键显示。
  11. 499 行的 `abort_stage` / `abort_upstream_status` 以原键回显 → 以中文行「中断阶段」「上游状态」显示，不再以原键显示；两行是 499 行的附加行，不计入 7 行，位置在「上游请求 ID」之后、「用量来源」之前。
  12. 「首字时间」「Tokens」行无条件显示，缺数据显示 `—` → 在 AI 区内缺数据不显示；有数据照常显示；通用行的 `—` 不变。
  13. 探测行没有标注 → 「请求类型：连接预热探测」；不显示 AI 模型 / 实际模型 / 上游密钥。
  14. AI 行的通用「目标」行标签 → 改为「AI 聚合」：通用「目标」行对 AI 行原地改名，内容、位置、`—` 兜底不变；非 AI 行仍是「目标」。
  15. 探测 200 响应没有 `Cache-Control` → 带 `Cache-Control: no-store`。
  16. `AGENTS.md` 代码规范版本号写 v3.1；`docs/architecture.md` 端点摘要写 `/api/hello` → 版本号与 `docs/coding-standards.md` 实际版本一致（当前 v3.3）；端点摘要写 `/cc/<slug>/api/hello`。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.7；`/health` 返回 `{"status":"ok","version":"2.6.7"}`，MCP `serverInfo.version` 同步。

### 2.6.6 补记（2026-11-30）

发布后记录订正，不改变 2.6.6 的行为与已发布内容；以下两项为发布说明的补充标注。

- **测试环境阻塞（AC-10）**：AI 上游密钥「测试」的真实上游链路未验证——真实上游 Key 未获批，属环境阻塞，不属实现缺陷；本地桩与接口边界测试已覆盖（通过/失败/只发一次/只清目标密钥冷却）。2.6.6 测试结论（AC-01～AC-28）为 27 通过 / 1 环境阻塞 / 0 失败 / 0 跳过，不得表述为真实链路通过。
- **不兼容变更（补充第 11 条）**：库内 `expires_at` 为空串/0 等异常值时（仅直接写库可达、非远程可达）：管理接口由显示「永久」→ 原样返回异常值（`''`/空白），前端按已到期展示；公开入口由按永久放行 → 首次请求即拒绝（普通聚合 404、MCP 聚合 403 `endpoint_disabled`，与停用一致）；PATCH 启用被拒、PATCH 停用保留原值，兜底任务自动停用。管理员完整保存（PUT/编辑器保存）会把异常值归一为永久并强制停用，需再显式改期与启用（两次人工操作）。

### 2.6.6（2026-11-30）

功能批（用户 13 条界面反馈中的第 2、3、8、9、12 条 + 3 条遗留项）：聚合有效期与到期自动停用、AI 上游密钥逐把测试与冷却状态、设置页去说明与改密确认、通知渠道默认放行内网、聚合卡「缓存」指标替换、一次性链接保存留在编辑页、「全部」页地址列去参数，并补两条端到端测试。新增聚合到期可空列（普通聚合与 MCP 聚合各一列，迁移幂等、回滚到 2.6.5 镜像可启动可读写）；通知渠道 `allow_private` 列保留但代码不再读写；无新增运行时依赖；公开链接格式、公开 API 路径、AI 网关协议、MCP 客户端契约不变。

- **聚合有效期**：8 类聚合（含 MCP）编辑器新增「有效期」，默认永久，快捷 7/30/90/365 天或自定义日期（只选日期=浏览器本地时区当天结束），保存绝对到期时刻；编辑回填为「自定义+日期」，不改有效期再保存不顺延。到期等同手动停用：全部公开入口（规则/书源/TVBox/订阅/整包/文件/AI 聚合）到期后第一次请求即 404 + `Cache-Control: no-store`，带访问密钥与旧 ETag 条件请求同样 404；MCP 聚合与手动停用完全一致返回 403 `endpoint_disabled`。请求时判定，另有启动兜底与 15 秒定时兜底在 60 秒内把开关改写为关并写 `aggregate.expire` / `mcp.aggregation_expire` 审计（`detail.source='expiry'`）；续期后需手动启用，已到期聚合直接启用返回 400 `aggregate_expired` / `aggregation_expired`（「有效期已过，请先续期」）。
- **AI 上游密钥测试**：每把密钥行新增「测试」，管理员接口 `POST /api/resources/:id/ai-upstream-keys/:keyId/test` 只认路径密钥标识与可选模型行标识，上游地址/端点/请求体只取该资源已保存配置，一次点击一次最小请求；成功清该密钥冷却与失败次数、失败不改状态（401/429/500/超时/网络错误）。状态改为 `StatusChip`「启用/停用/冷却 · 剩 N 分钟/秒」，优先「停用 > 冷却 > 启用」，冷却结束不刷新自动恢复；面板说明写明 401/403 5 分钟、429 30 秒、5xx 与网络错误 15 秒；「未使用」只在从未使用且失败 0 次时显示。
- **设置与改密**：删除「设置已迁移」提示条；「主题」「登录状态」「管理员账号与密码」保留标题，去掉标题旁小字与面板说明；改密去掉「我了解…」勾选框与字段提示，保存时弹确认（取消为初始焦点），只改账号不弹；密码框占位「至少 6 个字符」，不足 6 个字符仍拦截。
- **通知渠道**：去掉「允许内网 / 本机地址」开关与说明，Webhook/ntfy/Bark/Gotify 默认放行内网/本机；官方 ntfy.sh、api.day.app 在渠道地址与每一跳重定向都强制阻断（hostname 去尾点/小写归一化），非 Webhook 跨源重定向仍直接失败、Webhook 跨源仍剥离鉴权/签名头；测试失败提示不再出现「请开启允许内网」。
- **聚合卡与统计**：代理订阅卡「订阅/格式/到期」，规则卡「资源数/规则数/到期」，TVBox 回退「源/资源/到期」，成员统计可用时仍「站点/直播/资源」；「到期」格永久显示「永久」否则显示日期；所有聚合卡状态行去掉缓存文案，启用聚合只显示「已发布 + 更新于 …」；统计第 4 项「有缓存」改「已到期」（普通 + MCP 按到期时刻判断，加载中/不可用显示「—」）。
- **遗留项**：带一次性链接的新建代理订阅保存后留在编辑页（URL 切到编辑地址，不自动回列表、不自动弹确认），复制后返回不弹、未复制返回弹「留下/离开」；「全部」页表格 AI 地址列显示主机名+路径（不带 query/fragment/userinfo），未填写显示「未填写接口地址」。
- **2.6.5 安全修复补记（提交 3d1f9bd）**：AI 模型卡与「全部」页通用卡 AI 分支的 title 由完整 `baseUrl`（可能带 `?key=`）改为 host+path；AI 模型表格地址列 title 同步收紧；AI 集群删除/创建副本时先清本地脏状态再 REPLACE 导航（不弹未保存确认），副本打开副本编辑器并带回原来路；补充对应负向单测与一次性链接返回用例。行为变化属 2.6.5 已发布内容，本段只补记，不改写 2.6.5 段落。
- **文档与测试**：`DESIGN.md` 增加第一行到期标识、密钥状态标签、改密确认框契约；`docs/usage.md` 增加有效期设置/续期、到期 404、密钥测试与冷却、通知无内网开关、改密确认；`docs/architecture.md` 公开端点摘要注明聚合到期与停用一致；`docs/ai-model-types.md` 同步密钥测试矩阵；新增聚合到期后端集成、单密钥测试接口、通知默认放行/官方域名逐跳、前端有效期/密钥/设置/通知单测，并补 `e2e/resources/subscription-one-time-link.spec.ts`、`e2e/resources/ai-cluster-editor-navigation.spec.ts` 两条端到端测试。
- **不兼容变更（旧 → 新）**：聚合无有效期、只能手动启停 → 有「有效期」，到期自动停用、公开链接与手动停用一致（普通聚合 404、MCP 403 `endpoint_disabled`），续期后需手动启用；聚合卡/统计「缓存 正常/待刷新」「暂无缓存」「有缓存」→「订阅/格式/到期」「资源数/规则数/到期」「已到期」；通知渠道「允许内网/本机地址开关且默认拦截」→「无开关、默认放行，官方域名仍拦」，渠道接口入参出参去掉 `allowPrivate`，旧渠道保存值不再使用；改密「勾选我了解后保存」→「保存时弹确认框」，密码框占位「至少 6 个字符」；设置页去掉迁移提示、面板说明与标题旁小字；密钥行小字状态灯 → `StatusChip` 状态标签 + 剩余时间，新增每行测试按钮；带一次性链接的新建订阅保存后回列表 → 留在编辑页，「全部」页表格 AI 地址列完整地址 → 主机名+路径；聚合编辑器发布开关关闭时保存按钮「保存并发布」→「保存」（开关为开仍为「保存并发布」，新建仍为「创建聚合」）。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.6；`/health` 返回 `{"status":"ok","version":"2.6.6"}`，MCP `serverInfo.version` 同步。

### 2.6.5（2026-11-30）

界面批（用户 13 条界面反馈中的第 1、4、5、6、7、10、11、13 条）：编辑类页面与列表页等宽、状态文案去「已」、去掉菜单说明、聚合搜索框定宽、卡片描述固定两行、编辑页返回回到来时页面、同步入口可见、所有列表卡统一 6 槽位骨架。纯前端加 22 条界面可见后端提示文案，无 DB/接口结构/鉴权/网关逻辑变化，无新增运行时依赖，公开链接与响应结构不变。

- **等宽**：删除编辑器专属宽度 `--layout-editor-max`（1760）与 `html[data-shell-editor]`；资源编辑器（规则/TVBox/书源/OPML/通用/AI 模型）、代理订阅新建与编辑、整包编辑器、MCP 聚合详情统一使用列表页的 `--layout-content-max`（1600）。2560 宽列表与 5 类编辑页的内容框均为 616–2216、菜单卡 left=344；1920 收起菜单时原 80px 左移消失；1440/390 不回归。
- **去「已」**：「已启用 / 已停用 / 已禁用」→「启用 / 停用 / 禁用」，覆盖徽标、状态胶囊、筛选项、统计卡标题、表格状态列、aria-label、title 与句内表述（如「全部模型停用」「内置 MCP 停用」「上游密钥停用」）。`已保存 / 已复制 / 已删除 / 已发布 / 已过期 / 已跳过` 保留。后端只改 01 §4 表内 22 条界面可见文案（聚合保存警告、整包预览警告、通知投递原因、订阅/书源体检提示、公开链接创建提示、客户端指引、家庭服务、MCP 不可用原因、AI 模型保存警告、端点类型校验、MCP 导出警告、书源体检导出状态列）；公开 API、AI 网关、AI 助手、MCP 客户端与生成配置内容不变。
- **菜单去说明**：左侧主菜单（桌面展开、收起 rail、移动底栏）每项只留名称，分组标题（资源与聚合 / AI / 运行 / 系统）保留；菜单项高 56 → 44；设置页二级菜单每项只留名称。
- **搜索框定宽**：聚合页 9 个类型页签的搜索框统一固定 `--layout-search-w`（380px），窄屏占满一行；「筛选与搜索会写入 URL」提示 9 个页签统一显示（<720 隐藏）。
- **卡片统一骨架**：资源通用卡、AI 模型卡、代理订阅卡、MCP 服务卡（外部/内置）、聚合各类型卡（含 AI 聚合、MCP 聚合）共用 `CardShell` 与 6 个固定槽位：头部 44（徽标 ≤2 + 启停 40×40）→ 标识 44（图标 40 + 标题 24 + 路径 18）→ 描述 48（固定 2 行，不足也占位）→ 数据 56（固定 1 行 × 3 等分，缺项留空轨道）→ 状态 28 → 操作 48；总高 340（<720）/356（≥720），同行等高且各槽位上下对齐。MCP 服务卡并入 `CardShell`、图标 44 → 40、启用 chip 移到状态行、内置卡补「可用/暴露/总计」数据区；AI 聚合 2×2 事实区收成一行 3 格（目标/对外名/健康），模式移到描述第 2 行，健康条改为格底 2px 进度条。
- **返回来时页面**：列表页「编辑/管理」链接写入 `state.from`；5 类编辑页返回有合法来路时 `navigate(-1)`（POP，复用 RouteEffects 的滚动缓存还原类型、筛选、搜索词、URL 与滚动位置），无来路回所属类型页（`/ai-models`、`/rules/proxy|replace|toc`、`/tvbox`、`/booksources`、`/opml`、`/generic`、`/subscriptions`、`/aggregates?kind=profile|mcp`）。来路只信应用写入的 `state.from` 并做列表路由白名单校验（`//evil`、`javascript:`、`/r/1`、`/login`、`?from=` 等一律当无来路）；返回按钮不得走 `resetLocal()`，由未保存守卫先拦截；删除后 `navigate(类型页, { replace: true })`。加载失败态新增返回控件。
- **同步入口可见**：有来源地址的资源，卡片操作栏左侧第 1 个与表格行内第 1 个为可见同步按钮（`RefreshCw`，`aria-label="同步 {资源名}"`）；编辑器工具栏左侧第 1 个为可见「同步」按钮。行为与现有同步一致（确认后同步），卡片请求体保持 `{}`、编辑器保持 `{ revision }`，不传 `url`/`sourceUrl`；同一时间只允许一个同步；无 `sourceUrl` 的自定义资源不渲染入口（不是禁用）。「⋯」菜单移除「从来源更新」，「资源设置」弹窗的「立即同步」保留。
- **「全部」页 AI 模型卡**：改用「AI 模型」页同一 `AiClusterCard` 组件，不再出现通用 `card-ai_model-*`。
- **文档与测试**：`DESIGN.md` 壳层/卡片/菜单/搜索框契约同步，`docs/usage.md`、`docs/ai-assistant-mcp.md` 状态词同步；新增 7 个 e2e（等宽、卡片槽位、返回来路、同步入口、搜索框宽度、菜单说明、状态词审计），受影响单测/e2e/视觉基线同步；`gate:dev`、`docs:check` 通过。
- **不兼容变更（旧 → 新）**：编辑页最大宽 1760 + `--layout-editor-max` + `html[data-shell-editor]` → 与列表页一致 1600，token 与属性删除；「已启用 / 已停用 / 已禁用」→「启用 / 停用 / 禁用」；主菜单与设置二级菜单显示说明小字、菜单项高 56 → 只留名称、44 高；聚合搜索框自适应（AI 页 890、其他 675）→ 固定 380px，提示 9 个页签统一；卡片描述最多 2 行 → 固定 2 行 48px；编辑页返回写死 `/`、`/ai-models`、`/subscriptions`、`/aggregates?kind=…` → 来时页面 + 滚动位置（`-1`），无来路回所属类型页，删除回类型页顶部；第三方资源同步「⋯ → 从来源更新」→ 卡片/表格可见按钮 + 编辑器工具栏「同步」，菜单项移除；「全部」页 AI 模型卡用通用 `ResourceCard` → 与 AI 页同一 `AiClusterCard`；MCP 服务卡独立外框、图标 44、启用 chip 在头部 → 并入 `CardShell` 六槽、图标 40、启用 chip 移到状态行；卡片总高由内容决定（260/280 起）→ 固定 340（<720）/356（≥720）；卡片事实区 2 项两列 / 3 项三列 → 固定 3 等分。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.5；`/health` 返回 `{"status":"ok","version":"2.6.5"}`，MCP `serverInfo.version` 同步。

### 2.6.4（2026-11-29）

AI 聚合路由语义纠正：**主备（primary_backup）忽略客户端模型名**，请求固定按目标顺序第一可用目标发起、失败才依次切换；**常规（regular）才按客户端模型名精确匹配**，命中后按 priority 分层、同层按 weight 加权随机。同步收敛两种模式的目标编辑器视图、错误文案、TTS 前置与 `count_tokens` 语义，并更新文档与测试。无 DB schema/数据迁移、无新增运行时依赖、公开链接与响应结构不变，回滚为应用镜像回滚。

- **主备路由**：`buildChatCandidates`/`buildNonChatCandidates` 在主备下不再按客户端 `model` 过滤目标行，非空/任意名称（含不在任何 mappings 的名称）都进入候选；尝试顺序严格等于 `targets[]` 顺序，`priority`/`weight` 不参与（旧实现按 priority 降序、同 priority 再按 targets 顺序）；目标内多 Key 轮换与冷却、目标禁用/无 Key/冷却/端点兼容检查、失败转移与冷却规则不变。
- **常规路由**：保持按客户端 `model` 与目标行 mappings **精确（trim、区分大小写）匹配**；未命中仍返回 404（OpenAI/Responses 带 `model_not_found`，Anthropic 不带），不请求上游；命中目标内 priority 分层、同层 weight 加权随机、一次请求内不放回。
- **全入口一致**：同一语义覆盖 `chat`（`/v1/messages`、`/v1/chat/completions`、`/v1/responses*`）、`count_tokens` 与七个非对话入口（embedding/rerank/tts/asr/image/video/moderation）；主备下 `count_tokens` 任意非空名称尝试顺序第一带 Anthropic 端点目标（失败仍回退本地估算）；主备 TTS 重存前置检查不再按名称缩小作用域（覆盖全部有效 tts 目标，另有健康目标时不 502），仅目标级 `tts_resource_needs_resave` 可跳过，请求参数类 400/413 仍立即中止。
- **错误文案与日志**：主备 503/400 改为池级文案（如「该聚合的对话模型当前均不可用」），不把客户端任意名称说成已命中模型；非对话主备「启用 Key 全部冷却」的 503 同样改为池级（不再点名单个资源）；常规保留按名称点名。访问日志与计费字段结构不变：`client_model` 为客户端原值（trim 后 120 截断），`model` 为命中目标对外名，`upstream_model` 为行 `row.model`，上游实际模型始终由目标行决定。
- **编辑器**：目标视图由模式派生、不再手动切换——主备仅有「按顺序」单视图，隐藏优先级/权重输入，保留顺序号与上移/下移；常规仅有「按对外名」分组视图，显示并可编辑 priority/weight，无上移/下移。模式切换视图自动跟随且保留搜索词与未保存值；失效/重复/健康提示与 390/900/1440 布局同步调整；主备隐藏的 priority/weight 保存时归一为 10，字段保留（切回常规立即生效）。
- **文档与测试**：`docs/ai-model-types.md`、`docs/usage.md` 同步模式、路由、`count_tokens` 与编辑器说明并删除旧「请求预览」表述；新增主备/常规路由语义套件（chat、七非对话入口、count_tokens、TTS、日志截断、保存归一），迁移旧主备断言、更新前端单测与 e2e；同步修正 e2e 证据截图输出路径；`gate:dev`、`gate:test`、`docs:check` 通过。
- **不兼容变更（旧 → 新）**：主备路由键「客户端 model 必须命中 mappings，否则 404」→「完全忽略 model，按 targets[] 顺序第一可用且端点兼容目标」；主备排序「priority 降序 + targets 顺序」→「纯 targets[] 顺序，priority/weight 不参与」；主备名称未命中「404（OpenAI/Responses 带 model_not_found）」→「正常路由，不再 404」；主备同名多目标「不同对外名可选中不同目标」→「名称不能再选第二目标，同类型只由顺序决定」；主备编辑器「双视图 + 优先级输入」→「仅按顺序单视图，隐藏优先级/权重，保留上下移动」；常规编辑器「双视图 + 上下移动」→「仅按对外名视图，无上下移动，priority/weight 可编辑」；主备 TTS 前置「按名称缩小作用域」→「覆盖全部有效 tts 目标」；主备 count_tokens「名称未命中回退本地估算」→「任意非空名称尝试首目标带 Anthropic 端点，失败仍回退」；主备 503/400 文案「可能点名客户端模型」→「池级文案」；访问日志展示「model 记录客户端名」→「结构不变，model 记录命中目标对外名」；公开链接/接口「—」→「无变化」；数据「—」→「无迁移，priority/weight 保留」。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.4；`/health` 返回 `{"status":"ok","version":"2.6.4"}`，MCP `serverInfo.version` 同步。

### 2.6.3（2026-11-29）

界面壳层版本：内容框固定为视口高、与左侧菜单卡同顶底，页面内容改为在框内唯一滚动容器中滚动，外层 `html`/`body` 不再出现滚动条；资源页统计卡在全部类型标签下等高。无后端/API/DB/公开链接/配置字段变化，但全站滚动模型与 DESIGN 契约改变，旧版整页滚动实现不保留兼容开关。

- **固定内容框**：壳根固定 `100dvh` + `overflow:hidden`，桌面顶栏 64、菜单卡、内容框、页脚 48 同处一个视口；内容框不再随内容增长，与菜单卡同顶底（1440 296–1416 × 80–836、900 104–884 × 80–736、2636 654–2254 × 80–1019，±1px），保留 1px 边框/18 圆角/玻璃底/16 内边距；框内新增唯一纵向滚动容器（`scrollbar-gutter:stable`、原生细滚动条不隐藏），短页由 flex 填满、长页在框内滚动，滚轮/触控/键盘只移动框内内容，外层页面无滚动条。
- **路由滚动与浮层**：路由切换、查询参数变化回框内顶部，浏览器前进/后退（POP）恢复该路由上次框内位置（±2px，缓存 20 条上限不变），不再调用 `window.scrollTo`/`window.scrollY`；Skip Link 聚焦 `main#main-content` 只聚焦不滚外层。子页 sticky 页头改为相对框内滚动容器 `top-0`（1440 视口 96），路由进度条、Dialog、下拉、Toast、编辑器保存条保持脱离框层叠上下文、不被裁剪；设置页 ≥1200 仅右栏滚动、<1200 框内唯一滚动。
- **移动端 <900**：固定壳 + 框内滚动；页脚改为底栏上方常驻 static 56–72，底栏 64 固定，390×844 页脚 56 时框 8–382 × 80–716；无外层纵/横向滚动条，使用 `dvh` 与 `interactive-widget=resizes-content` 处理地址栏/软键盘。
- **统计卡等高**：资源页顶部统计卡跨类型标签、有无图标/hint 统一最小高（`--stat-tile-min-h`：≥720 为 103px、<720 为 87px），1440×900/900×800 实测 103px、390×844 实测 87px，跨 9 类标签高度差 0；网格列数与统计口径不变，hint/错误态不裁剪。
- **测试与基线**：`DESIGN.md` 壳层/StatStrip 契约改为「固定框 + 内部滚动」；受影响单测/e2e 同步，新增固定框、路由滚动、浮层、设置页、移动端、统计卡等高用例；12 张像素锚点中 4 张 390 壳层基线与 4 张 AI 聚合基线按壳层/统计卡变化更新，登录页 4 张不变；`gate:dev`、`gate:test`、`docs:check` 通过；无新增运行时依赖。
- **不兼容变更（旧 → 新）**：整页滚动、内容框随内容增长 → 固定 100dvh 壳 + 内容框内唯一滚动，外层无滚动条；路由复位 `window.scrollTo`/`window.scrollY` → 框内滚动容器 `scrollTop`（切页回框顶、POP 恢复框内位置）；菜单卡/顶栏 `sticky`、桌面页脚 `lg:fixed` → 固定壳层静态行（视觉位置不变）；子页 sticky 头贴视口 64 → 相对框内滚动容器 `top-0`（1440 视口 96），`--layout-sticky-top` 删除；<900 页脚由内容末尾 → 底栏上方常驻 static 56–72；统计卡由内容自适应 → ≥720 最小高 103px、<720 87px，统计区下方内容随之下移；`DESIGN.md` 契约「框不裁剪/无内部滚动」→「固定框/内部滚动」，相关 e2e 视觉基线与滚动断言更新。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.3；`/health` 返回 `{"status":"ok","version":"2.6.3"}`，MCP `serverInfo.version` 同步。

### 2.6.2（2026-11-29）

订阅格式整改：公开订阅统一为无后缀 `/sub/<slug>`，移除旧的 `/sub/<slug>.yaml`（已分发老链接会 404，用户已确认接受）；`?target=` 对全部客户端生效，Shadowrocket 改为 Base64 URI 列表，Surge/Surfboard 跳过 vless/REALITY 的行为在文档标注；订阅链接弹窗默认 Clash.Meta (mihomo)。无 DB schema/数据迁移、无新增运行时依赖，代码回滚即可恢复旧路由。

- **公开订阅路由**：删除 `/sub/<slug>.yaml` 固定 mihomo 分支；`/sub/<slug>.yaml`（含 `.yml`、任意大小写、任意方法与 token）一律 404 `Not Found` + `no-store`，不重定向、不查库/引擎、不回显存在性；`/sub/<slug>` 无 target 仍默认 mihomo，14 种 `?target=` 全部按声明输出并带 `X-SubDeck-Format`；`/profile/<slug>.yaml`（整包配置）保留不变。
- **链接生成点统一**：聚合 `publicPath`、隐藏订阅链接、profile 成员 `proxy-providers.url`、接入说明/AI 工具文案、订阅列表「打开」、设置「对外地址」预览、slug 迁移报告与性能统计模板全部改为 `/sub/<slug>`；订阅列表「打开」仅在订阅启用、链路可用且无访问密钥时显示。
- **Shadowrocket 与 Surge/Surfboard**：`target=shadowrocket` 由 Clash YAML 改为引擎 `V2Ray` target 的 UTF-8 Base64 URI 列表（`text/plain; charset=utf-8`、`.txt`、描述「Base64 URI 列表」，节点集合与 `target=v2ray` 一致）；复核固定版本 Sub-Store 2.44.2 的 Surge/Surfboard producer 不支持 vless/REALITY，`docs/usage.md` 标注「转换会自动跳过 vless/REALITY 节点」，不改引擎。
- **弹窗与复制**：代理订阅「链接订阅」弹窗默认格式改为 Clash.Meta (mihomo)，聚合「订阅链接」弹窗把 mihomo 置顶并标「默认」，两处均保留全部 14 种格式切换；切换格式清空旧结果，失败显示中文 Alert（不含 URL/token），停用/空格式/生成中有明确状态；受保护链接复制在剪贴板不可用时直接失败提示，不再经 textarea 兜底把含 token 的完整 URL 写入 DOM。
- **文档与测试**：`docs/usage.md` 新增「客户端 ↔ URL（target）」15 行对照表并修正全文订阅示例，`README.md`、`docs/architecture.md`、AI 工具文案同步；新增 `.yaml/.yml` 404 矩阵、14 target 全通、Shadowrocket 严格 base64 解码与节点集合比对、链接生成点无后缀等测试，同步契约/characterization/性能基线；`gate:dev`、`gate:test`、`docs:check` 通过。
- **不兼容变更（旧 → 新）**：`/sub/<slug>.yaml`（含 `?target=`、带 token）「固定返回 mihomo」→「一律 404，改用 `/sub/<slug>`」，外部已分发旧链接断流（用户已裁决）；聚合 API/列表/复制链接/profile provider 的 `publicPath`「`/sub/<slug>.yaml`」→「`/sub/<slug>`」；`target=shadowrocket`「Clash YAML」→「Base64 URI 列表（text/plain、`.txt`）」；代理订阅弹窗默认「Plain JSON」→「Clash.Meta (mihomo)」，聚合弹窗 mihomo 置顶并标「默认」；订阅列表「打开」「无条件显示 `.yaml`」→「`/sub/<slug>`，受保护/停用/无链接不渲染」；访问日志/性能统计模板 `/sub/:slug.yaml` → 历史行归 `/sub/:slug`（历史日志原样保留）。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.2；`/health` 返回 `{"status":"ok","version":"2.6.2"}`，MCP `serverInfo.version` 同步。

### 2.6.1（2026-11-29）

用户可见的界面批次：壳层改为「左菜单卡 + 右内容框」整体居中并移除会话标签栏；全站启用新的 subdeck logo/favicon 与渐变字；修复 AI 聚合「添加目标」长列表无法滚动、编辑器页头与内容框不等宽、弹窗底栏按钮一大一小。无 API、公开链接、路由、数据 schema 或数据迁移变化，客户端无需改动。

- **壳层 v4**：浮动菜单卡与右侧内容作为整体水平居中（wide body-max 1920 / 收起 1736 / 编辑器 2080），菜单与内容间距 12px；移除顶部会话标签栏（`tabs-bar` 与相关状态/偏移），内容上移到顶栏下 16px，滚动不再与标签栏重叠；右侧内容新增与左菜单同语言的 `sd-shell-content-frame`（桌面 18 圆角/1px 边/表面玻璃，1440 与菜单同顶底 80–836；移动 8px 外留），页面内容内缘与内部布局不变；短页框填满、长页随内容增长，sticky 页头/保存条不被裁剪。
- **品牌换标**：以用户提供的 200×200 SVG 作为 favicon 与全站品牌图形；顶栏、移动顶栏、登录、启动静态/React、错误、登录不可用、关于、页脚统一显示新 logo；品牌名统一小写 `subdeck`，`sub` 为青蓝→蓝、`deck` 为蓝→紫渐变（深浅色分别给可读色阶）；浏览器 title/description/application-name/theme-color 同步，深色画布 `#050913` → `#0a1220`；旧 CSS 三竖条标记与旧品牌文案清除。功能类型图标（规则/TVBox/书源/AI/MCP）保持原样。
- **AI 聚合与编辑器修复**：「添加目标」弹窗长列表改为独立纵向滚动（搜索/筛选/底栏固定，短列表不出现空白拉伸），可滚到最后一行并勾选；编辑器共享页头去掉抵消 gutter 的负边距，与下方内容卡片等宽（1440 312–1400/2636 590–2318 等）；新建规则、聚合编辑器、通知渠道弹窗同排次要按钮统一为 `lg` 44px（桌面原 36、移动原 40），主按钮/文案/顺序/提交逻辑不变。
- **不兼容变更（旧 → 新）**：顶部会话标签栏「可点击切换/关闭页面标签」→「移除，改用侧栏/路由导航」，浏览器后退仍可用；品牌显示名「订阅控制台 / SUB-DECK / Sub-Deck」→「subdeck」，favicon、登录/启动/关于/页脚视觉与深色画布颜色变化，旧截图/像素锚点失效；右侧内容由「无外框」→「新增外框（内容宽度与内缘不变）」，移动端新增 8px 外留；弹窗底栏次要按钮「36/40px」→「44px」；编辑器页头「比内容卡宽 16px」→「与内容卡等宽」。
- **测试与基线**：12 张视觉锚点按新壳层/品牌/内容框重生成（8 张壳层页 + 4 张登录页；登录页因品牌换标也更新），连续多轮 sha256 零漂移；后端 `node:test`、前端 Vitest、Playwright e2e（含新增 `branding`、`content-frame` 用例）全绿；无新增运行时依赖。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.1；`/health` 返回 `{"status":"ok","version":"2.6.1"}`，MCP `serverInfo.version` 同步。

### 2.6.0（2026-11-28）

用户可见的大版本：资源发布口径收敛为「资源不再直发、统一走聚合」，旧规则/TVBox/书源/OPML/raw 直链全部停用为 404，新增 OPML/raw 文件聚合；AI 聚合支持一地址多类型，同 base URL 的 AI 资源启动时自动合并为集群并归档旧资源；全站切换 v3 壳层视觉；代理订阅改为独立编辑页、内部标识随机生成并隐藏；手动体检移除限频。首次启动自动执行发布转换与 AI 合并迁移（幂等、单事务、失败不写标记可重试），升级前必须停服备份 `data/`（含 `secret.key`）与 `substore-data/`。

- **资源发布口径与文件聚合**：资源直链全部停用（`/rules/<资源slug>`、`/tvbox/<资源slug>.json`（含 `?format=single`）、`/booksource/<资源slug>.json`、`/opml/<资源slug>.xml`、`/raw/<资源slug>.txt` 均为 404，无 301/别名/旧 token 直链）；资源 `access_token` 清空，token 只在聚合；资源 API/指南/AI 工具不再返回 `publicPath`/`accessToken`/遮蔽 URL；新增文件聚合（`file-` 新 slug，多资源合并、`ETag`/`HEAD`/`304`、部分成员不可用时 `X-SubDeck-Partial: 1`、全部不可用 502）；profile/TVBox 子资源改走聚合内路径与聚合 token。
- **生产数据转换（启动自动迁移）**：未入任何启用聚合的旧资源自动创建 `{名称} · 单资源` 聚合（沿用旧 token 后再清空资源 token），写成 `settings.publish_conversion_v1`；AI 聚合 config 由旧 `modelIds/strategy/failover/modelWeights` 转为 `mode/targets`（`first`→主备、`normal`/`weighted`→常规，旧键只读保留）；写库前自动生成 `subdeck.db.bak-publish-<时间戳>` 与配套 `secret.key` 副本并做 `integrity_check`；单资源事务、失败回滚且不写标记、下次启动重试，已转换库二次启动零变更。
- **AI 聚合与同 base URL 合并**：`/cc/<slug>` 按入站路径（Anthropic/OpenAI 等）决定模型类型，一个地址可服务多类型，未知 model 返回 404，客户端以 `/v1/models` 的对外名为准；同一规范化 base URL 的 AI 资源自动合并为 `AI 集群 · <host>`：模型行按 model+有效类型去重、mappings 并集、密钥按密文去重并保留启停/权重/冷却，旧资源写 `merged_into` 归档（不物理删除）、聚合 targets 重映射，写成 `settings.ai_base_url_merge_v1`；归档资源不出现在资源列表/AI 工具，按 id 详情仍可读。
- **全站视觉 v3 与创建流程**：侧栏 + 顶栏 + 标签页 + 面包屑新壳层，深浅色与 390/900/1440 响应式，像素锚点 12 张重新生成；通用聚合/资源页先选类型、类型页直达，聚合新建器 6 类（substore/MCP 走类型页），创建页不再有类型选择器、编辑时类型只读；「AI 网关/网关信息/网关场景」文案改为「AI 聚合/接入信息/默认筛选」，`/cc` 与 `/v1/*` 路径不变。
- **代理订阅**：编辑/新建改为独立页（`/subscriptions/new`、`/subscriptions/<内部标识>`，无 Sheet）；新建只填「名称」，内部标识由系统随机生成（`sub-` + 16 位 base64url）并隐藏，改名不影响链接/聚合引用；列表/卡片/选择器不再显示内部键，无 host 显示「本地订阅」/「远程订阅」；手动体检移除限频（连续体检不再 429，同一订阅并发仍 409）；新建订阅/聚合默认开启访问密钥。
- **不兼容变更（旧 → 新）**：资源规则/TVBox/书源/OPML/raw 直链「可访问」→「404，无 301/别名」，客户端必须改用聚合或文件聚合；资源 token/公开链接/复制入口「可设置可复制」→「清空并由聚合承载」，旧受保护资源链接失效；未入聚合资源的旧直链「自动可用」→「自动建单资源聚合（新 slug），旧链接 404」；profile/TVBox provider「资源直链 + 资源 token」→「`/profile/<slug>/rule/<key>`、`/tvbox/<聚合slug>/source/<key>.json` + 聚合 token」，需重新拉取；AI 聚合 config「`modelIds/strategy/failover/modelWeights`」→「`mode/targets`（旧键只读保留）」，无 `failover=false` 独立开关（两模式均含故障转移）；AI 选行「first/weighted 忽略客户端 model、normal 精确匹配」→「所有模式按客户端 model 选行，必须使用 `/v1/models` 对外名，未知 model 404」；AI 聚合类型「scene 参与路由/过滤」→「scene 仅编辑器默认筛选，一个 `/cc` 多类型」；新建入口「创建页带类型选择器、默认 substore」→「通用页先选类型、类型页直达、编辑类型只读」；全站布局「旧顶栏单行壳」→「侧栏+顶栏+标签页+面包屑新视觉」，URL/深链不变，旧截图与像素锚点失效；订阅「用户输入内部名称、显示两个字段」→「内部键随机隐藏、只填名称，卡片显示 host/本地/远程」，URL 仍含内部标识；版本 `2.5.14 → 2.6.0`。
- **已知限制**：旧 AI 列与旧 AI 聚合 config 键只读保留，不物理清空；`failover=false` 被忽略；模型级预算仍只保存不执行（仅聚合预算执行）；订阅编辑 URL、网络面板与审计详情仍含内部标识；合并后集群密钥池在组内可互换（原属不同账号的 key 可能被任一模型使用）；现有无 `displayName` 的订阅首次显示旧内部键作为名称，保存一次后更新；迁移后的首个 TVBox/订阅生成可能因缓存清空略慢。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.6.0；`/health` 返回 `{"status":"ok","version":"2.6.0"}`，MCP `serverInfo.version` 同步。

### 2.5.14（2026-11-25）

内部质量与安全版本：SSRF-1 两处重定向 SSRF 缺口修复（AI 助手与 searxng 网页搜索）与 S6-补漏 1-4（project-profile、role-cards、结构 lint 规则、Hooks 依赖告警清零）、S6-补漏 5（28 条 complexity/max-params 债务清零的等价重构）合班，无新功能。公开链接、路由、API 字段、鉴权/会话、MCP 工具暴露、订阅输出、数据 schema、配置项默认值与运行时依赖都没有变化，也没有数据迁移，客户端不需要改动；使用 AI 助手或网页搜索并依赖上游 3xx 跳转的配置需按下方「不兼容变更」调整。

- **安全：SSRF-1（两处重定向缺口）**：AI 助手 `postChatCompletion` 改为 `redirect: 'manual'`，任何 3xx（300–399）一律不跟随、不读取响应体，直接返回 502「AI 接口返回重定向（HTTP <状态码>），已拒绝跟随」（文案只含状态码），初始 endpoint、超时与连接失败映射不变；searxng 网页搜索改为手动逐跳，每跳 `redirect: 'manual'` 并在发请求前 `assertSafeUrl`，只跟随 301/302/303/307/308，最多 3 次跟随（初始 + 3），跨源按共享规则剥离敏感头且不恢复，跳转被拒固定文案「重定向目标属于内网或非法地址，已阻止」且不回显目标 host/IP；新增 12 个特征用例覆盖 3xx 状态矩阵、第二目标 0 请求、跳数上限、缺/非法 Location、跨源头剥离与 3xx body 不解析；不提供兼容开关。
- **内部：S6-补漏 1-4（流程资产与结构 lint）**：新增内部流水线配置与角色速查；eslint 对 `src/**/*.js` 与 `web/src/**/*.{ts,tsx}` 启用 `complexity`（warn 30）与 `max-params`（warn 6），仅提示不阻断；清零 9 条 `react-hooks/exhaustive-deps`（5 个前端文件，行为等价）；docs 同步；无新增运行时依赖。
- **内部：S6-补漏 5（结构 lint 债务清零）**：28 条 `complexity`（15）/`max-params`（13）告警逐函数等价拆分与参数对象化清零，覆盖 IP 分类/trust proxy、书源与节假日重定向、MCP 参数校验与 401、DB INSERT 绑定等高敏域；28/28 函数差异 0，3 个调用方仅调用表达式适配；无行为变化、无 schema/迁移。
- **内部：合并回归**：最终 HEAD 以 `GATE_BASE_REF=v2.5.13` 跑全量门禁，后端 `node:test`、前端 Vitest、Playwright e2e（含 axe 六页与像素锚点 8 张）全部通过；用例数与 skip 以测试报告实测登记，不在此写死；版本号文本变化使设置页 4 张像素基线按 `docs/coding-standards.md` §24.3 更新流程重生成，差异仅限 `v2.5.13 → v2.5.14` 文本区域（1280 三处、390 一处），登录页 4 张基线未动。
- **不兼容变更（旧 → 新）**：公开契约无变化（公开链接、路由、API 字段、鉴权/会话、MCP 工具暴露、订阅输出、数据 schema、配置项默认值、运行时依赖均不变，无数据迁移，无兼容开关），唯一版本可见变化为 `2.5.13 → 2.5.14`；以下工具行为与开发流程变化需知悉：AI 助手上游 3xx 由「运行时自动跟随」→「一律 502、不跟随」，依赖 302/307 跳转的 baseURL/代理需改为最终地址（直连、非 3xx 错误映射与超时不变）；searxng 搜索跳转由「初始校验后自动跟随」→「手动逐跳、最多 3 次跟随、逐跳 SSRF 校验」，超过 3 跳会失败（旧可能成功），内网/非法目标明确拒绝；eslint 告警构成变化（新增 `complexity`/`max-params` 提示，属开发流程，不阻断）；两处内部函数签名尾参对象化（MCP `sendRpcError`、书源体检 `finalizeSourceTimeoutWithDeps`，均为内部模块且调用方已同步），公开 API 与运行时行为不变。
- **残余登记**：`docs/tech-debt.md` §7 仍有 4 项待处理（含通知 webhook 重定向方法口径这一安全类）与 axe moderate 11 条（`region` 10、`heading-order` 1），本版不修。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.5.14；`/health` 返回 `{"status":"ok","version":"2.5.14"}`，MCP `serverInfo.version` 同步。

### 2.5.13（2026-11-25）

内部质量与优化版本：S6 结构整改收官（技术债四表清理、根模块门面化、长函数清零）与 S6-Opt 代码优化（依赖健康、只读性能基线、索引/缓存/启动/bundle 优化、死代码清理、门禁提速）合班。界面视觉、公开链接、路由、API 字段、鉴权/会话、MCP 工具暴露、订阅输出、数据语义和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **内部：结构组 S6-0~8（S6 技术债四表收官）**：技术债四表 0 待办并完成收官核验（内部审计报告，不随公开仓库发布）；5 个千行文件续拆——`book-source-checks` 1382→724、`versions` 1321→290、`mcp` 1082→220、`audit-detail` 998→503、`subscription-checks` 808→461 行；`lifecycle`/`shutdown` 改为依赖注入，infra→legacy 分层白名单 7→0；`aggregate-versions` 11 处 SQL 归 `src/db/` 私有子域，根门面无 SQL；前端 a11y 存量清零——jsx-a11y 106→0 并转 error、axe serious 0（`BASELINE=[]`）；`src/*.js` 30 个根模块收敛为 ≤100 行纯 re-export 门面（路由/导出形状不变）；全仓 347 个长函数清零（`src` 9 + `web` 154 + `test`/`tools` 184，阈值 ≤60 行）。
- **内部：优化组 S6-Opt（代码优化）**：20 个 devDependencies 做 minor/patch 升级（无 major）、`npm audit` 9 moderate→0，运行时依赖仍为 0；建立只读性能基线；3 个访问日志排序索引同名重建、增加末列 `id DESC`（启动时幂等迁移，本地 245,088 行首次 309.79 ms、二次 no-op），排序查询 p50 最高 −85.3%；流量统计加进程内 TTL 缓存（默认 10s，命中 p50 0.069 ms；`SUB_DECK_STATS_CACHE=0` 可关闭）；访问日志列表惰性解析；启动分段 trace（`SUB_DECK_STARTUP_TRACE=1`，默认关闭）；可用性图表与编辑器语言包改为按需加载（资源页首屏静态闭包 −26.9%）；死代码与重复清理 267 项、删 3 个死文件与 3 个未用 devDeps，净删除 783 行（含 `package-lock.json`；不含 lock −714）；`gate:test` 增加指纹复用，首跑约 9.3 分钟、复用 142 ms。
- **内部：合并回归**：合并 HEAD 以 `GATE_BASE_REF=v2.5.12` 跑全量门禁，后端 `node:test`、前端 Vitest、Playwright e2e（含 axe 六页与像素锚点 8 张）全部通过；用例数与 skip 以测试报告实测登记，不在此写死。
- **不兼容变更（旧 → 新）**：无（仅版本号 `2.5.12 → 2.5.13`）。
- **内部结构变更（不构成公开契约变化）**：访问日志 3 个排序索引同名重建、末列加 `id DESC`，首次启动自动迁移，查询兼容、旧镜像回滚后新索引残留但仍兼容；新增可选环境变量 `SUB_DECK_STATS_CACHE=0`（关闭统计缓存，默认开启）与 `SUB_DECK_STARTUP_TRACE=1`（启动分段日志，默认关闭），未设置时默认行为不变；前端图表改 `React.lazy` 懒加载、编辑器语言包按需到达（`text` 无高亮，`json`/`xml`/`yaml` 到达后注入且不覆盖已输入内容），主路径与视觉不变；3 类 `aria-label` 补充可见文本（视觉不变，屏幕阅读器更准确）；仓库内部零入边文件与零引用导出的删除/合并仅供仓库内部，无外部引用。
- **残余登记**：四表之外仍有残余，本版不修并另行跟踪——`docs/tech-debt.md` §7 六项（含 AI 助手上游重定向、searxng 逐跳两处 SSRF 遗留与通知 webhook 重定向方法口径）与 axe moderate 11 条（`region` 10、`heading-order` 1）。
- **版本**：`package.json`、`package-lock.json`、`src/modules/mcp-server/core/constants.js` 兜底、README 统一为 2.5.13；`/health` 返回 `{"status":"ok","version":"2.5.13"}`，MCP `serverInfo.version` 同步。

### 2.5.12（2026-11-24）

内部质量版本：S5 测试与门禁总包（S5-1～S5-4）与设计/动效 skills 文档合班，改动全部落在测试工具链、门禁判定与文档。界面、API 结构、公开链接、路由、鉴权、会话、MCP 工具暴露、订阅输出、数据库 schema、数据、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **内部：产物衔接检查 strict（S5-1）**：内部产物衔接检查的 `--strict` 接入 dev/test 门禁，关键缺项 FAIL 阻断、WARN 不阻断（口径见 `docs/coding-standards.md` §24.2）；只影响流水线判定，不影响运行时行为。
- **内部：e2e 按功能域重组（S5-2）**：原有 17 个 Playwright spec 按功能域归入 `e2e/` 各子目录、helper 归位 `e2e/helpers/`；重组前后按用例全名 sha256 对照零丢失（用例总数以测试报告实测为准），断言与用法不变。
- **内部：前端 a11y 机器化（S5-3）**：新增 devDependencies `eslint-plugin-jsx-a11y@6.10.2`、`@axe-core/playwright@4.14.0`（精确版本、dev-only）；`web/src/**/*.tsx` 按推荐集 34 条规则逐条 `warn`——不 `off`、不取子集、不按文件豁免、不加 `eslint-disable`，存量违规只登记在 `docs/tech-debt.md` §8；新增 `e2e/a11y/axe-smoke.spec.ts` 六页冒烟，critical/serious 走入库精确基线（7 条，只减不增），moderate/minor 只出清单。运行镜像不含前端依赖，后端运行时依赖仍为 0；jsx-a11y 与 ESLint 10 的 peer 兼容属有条件接受（靠既有 `.npmrc` 的 `legacy-peer-deps`，不升级 ESLint、不改 `.npmrc`）。
- **内部：像素锚点基线（S5-4）**：登录页与设置页 × 1280×800 / 390×844 × 浅/深色共 8 张入库基线（`e2e/visual/snapshots/`），一测一张、`maxDiffPixelRatio 0.01` 为唯一阈值且不可放宽。本次版本号文本变化使设置页 4 张基线按 §24.3 更新流程重生成：前后图人工审查差异仅落在页脚/顶栏/侧栏的 `v2.5.11 → v2.5.12` 文本区域（1280 三处、390 一处），阈值、mask、断言与登录页 4 张基线均未改动。
- **内部：设计/动效 skills 合班（S7）**：引入 apple-design、improve-animations、review-animations、find-animation-opportunities、animation-vocabulary、learn-taste 六个 skill（仅内部技能文档）；apple-design 拆分满足 200 行上限并修复 `docs:check` D008。
- **内部：合并回归**：合并 HEAD 以 `GATE_BASE_REF=v2.5.11` 跑全量门禁，后端 `node:test`、前端 Vitest、Playwright e2e（含 axe 六页与像素锚点 8 张）全部通过；用例数与 skip 以测试报告实测登记，不在此写死。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.12；`/health` 返回 `{"status":"ok","version":"2.5.12"}`，MCP `serverInfo.version` 同步。

### 2.5.11（2026-11-23）

内部重构版本：S4 整改总包收官（S4-14～S4-26 十三批纯结构搬移与门禁修正合班），legacy 根模块实现按域归位 `src/modules/`、`src/infra/`、`src/shared/` 与 `src/http/`，纯搬移、零行为变更。界面、API 结构、公开链接、路由、鉴权、会话、MCP 工具暴露、订阅输出、数据库 schema、数据、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **内部：versions diff/恢复域归位（S4-14）**：版本 diff/LCS 与恢复域归位 `src/modules/versions/`；共享 `splitLines`、脱敏、摘要、历史/快照、列表、集合统计与清理/保留策略留根门面，公共导出与调用语义不变。
- **内部：notifications 归一化/投递域归位（S4-15）**：渠道归一化与事件派发/投递归位 `src/modules/notifications/{normalize,delivery}/`；CRUD/公开投影/审计/发送记录留根门面；投递重试时序断言改单调时钟为测试侧稳定性修正，实现语义不变。
- **内部：audit-detail 五类审计域归位（S4-16）**：按资源/聚合/订阅/通知/AI 五类审计对象归位 `src/modules/audit-detail/`；构建内核、预算常量与共享清洗/掩码、设置/凭据/初始化留根门面。
- **内部：book-source-checks fetch/run 域归位（S4-17）**：单地址重定向探测内核归位 `src/modules/book-source-checks/fetch/`，探测组合与批次执行/启动/取消/单条复检归位 `run/`；SSRF/重定向/超时/取消语义零改动。
- **内部：mcp 归一化/导出域归位（S4-18）**：输入归一化域归位 `src/modules/mcp-server/normalize/`，客户端配置导出域归位 `export/`；共享项、DB 行查询与 CRUD/序列化/缓存/工具开关留根门面，归一化/导出语义零改动。
- **内部：family/auth/resources 三域归位（S4-19）**：family 归一化/探测/渲染归位 `src/modules/family/{normalize,probe,render}/`，auth 实现归位 `src/modules/auth/core/`，资源导入/同步归位 `src/modules/resources/{import,sync}/`；auth/导入/同步三根收敛纯 re-export 门面，sessions/attempts/interval 与 running/timer 单例随实现唯一，探测 SSRF 语义与渲染输出零改动。
- **内部：MCP 三件套整迁（S4-20）**：`src/mcp-upstream.js`、`src/mcp-gateway.js`、`src/mcp-tokens.js` 实现整迁 `src/modules/mcp/{upstream,gateway,token-store}/`；锁、冷却与并发计数、限流、SSE 注册表、token 哈希存储/轮换/撤销与鉴权单例、SQL 与审计语义不变。
- **内部：subscription-checks probe/run 域归位（S4-21）**：探测/错误/userinfo 归位 `src/modules/subscription-checks/probe/`，单条/批次/自动与清理归位 `run/`；active/runs/auto 六状态唯一于 `run/state.js`，DB 行映射/统计/阈值/通知构造留根门面；短预算计时竞争为测试侧修正。
- **内部：tvbox-checks fetch/run 域归位（S4-22）**：探测安全链/预览归位 `src/modules/tvbox-checks/fetch/`，run 生命周期归位 `run/`；公共导出/键序/错误文案不变。
- **内部：holidays 假日域归位与 infra 三文件整迁（S4-23）**：假日解析/拉取/窗口缓存归位 `src/modules/holidays/{parse,fetch,window}/`，`src/infra/holiday-calendar.js`、`src/infra/holiday-describe.js`、`src/infra/holidays.js` 三个非根文件整迁 `src/modules/holidays/`（`calendar.js`、`describe.js`、公共入口 `service.js`）；19 个公共常量、`refreshState`/`cacheVersion`、设置/清缓存/调度与测试钩子留根门面。
- **内部：legado parse/rules 域归位（S4-24）**：书源解析域按 6 段归位 `src/modules/legado/parse/`，规则解析/归一化域归位 `rules/`；merge/stringify 四函数与 KIND/CONTENT_TYPE 字面常量留根门面，解析/去重/ID 唯一化语义零改动。
- **内部：proxy/clients/resources 三域整迁（S4-25）**：`src/proxy-rules.js`、`src/client-guide.js`、`src/source-eval.js` 整迁 `src/modules/{proxy,clients,resources}/`（proxy 域公共入口即 `service.js`，importer 直连无门面）；`src/aggregate-versions.js` 归位经用户裁决延期（db 私有目录 + p2cd 双锁），未随本版迁移、仍留守 `src/` 根。
- **内部：十文件整迁（S4-26）**：`rule-formats`、`opml`、`tvbox-templates`、`public-url`、`http-conditional`、`substore-embedded`、`resource-audit`、`mcp-slugs`、`slug-input`、`family-status-slug` 十个根模块整迁各归位层（rule-formats/slug 新建域且公共入口即 `service.js`，opml 归 `src/shared/`，public-url/substore-embedded 归 `src/infra/`，http-conditional 归 `src/http/`，其余归位对应域）；importer 直连无门面。

**十三批行数前后对照**（30 个 legacy 根模块，一文件一行；迁移前 = `v2.5.10` 检出版 `wc -l` 实测，迁移后 = 2.5.11 发版提交 `wc -l` 实测；整迁无门面填「—（根路径移除）」，归位去向附新路径实测行数）：

| 文件（迁移前路径） | 批次 | 迁移前行数 | 迁移后行数 | 归位去向 | 属性 |
| --- | --- | ---: | ---: | --- | --- |
| `src/versions.js` | S4-14 | 1740 | 1321 | `src/modules/versions/` | 门面收敛 |
| `src/notifications.js` | S4-15 | 1730 | 695 | `src/modules/notifications/{normalize,delivery}/` | 门面收敛 |
| `src/audit-detail.js` | S4-16 | 2617 | 998 | `src/modules/audit-detail/` | 门面收敛 |
| `src/book-source-checks.js` | S4-17 | 2556 | 1382 | `src/modules/book-source-checks/{fetch,run}/` | 门面收敛 |
| `src/mcp.js` | S4-18 | 1629 | 1082 | `src/modules/mcp-server/{normalize,export}/` | 门面收敛 |
| `src/family.js` | S4-19 | 990 | 676 | `src/modules/family/{normalize,probe,render}/` | 门面收敛 |
| `src/auth.js` | S4-19 | 223 | 30 | `src/modules/auth/core/` | 纯 re-export |
| `src/resource-import.js` | S4-19 | 221 | 15 | `src/modules/resources/import/` | 纯 re-export |
| `src/resource-sync.js` | S4-19 | 190 | 14 | `src/modules/resources/sync/` | 纯 re-export |
| `src/mcp-upstream.js` | S4-20 | 1354 | 49 | `src/modules/mcp/upstream/` | 门面收敛 |
| `src/mcp-gateway.js` | S4-20 | 1101 | 22 | `src/modules/mcp/gateway/` | 纯 re-export |
| `src/mcp-tokens.js` | S4-20 | 302 | 31 | `src/modules/mcp/token-store/` | 纯 re-export |
| `src/subscription-checks.js` | S4-21 | 1510 | 808 | `src/modules/subscription-checks/{probe,run}/` | 门面收敛 |
| `src/tvbox-checks.js` | S4-22 | 1917 | 400 | `src/modules/tvbox-checks/{fetch,run}/` | 门面收敛 |
| `src/holiday-fetch.js` | S4-23 | 1196 | 276 | `src/modules/holidays/{parse,fetch,window}/` | 门面收敛 |
| `src/legado.js` | S4-24 | 377 | 88 | `src/modules/legado/parse/` | 门面收敛 |
| `src/legado-rules.js` | S4-24 | 363 | 114 | `src/modules/legado/rules/` | 门面收敛 |
| `src/proxy-rules.js` | S4-25 | 577 | —（根路径移除） | `src/modules/proxy/service.js`（577 行） | 整迁无门面 |
| `src/client-guide.js` | S4-25 | 514 | —（根路径移除） | `src/modules/clients/client-guide.js`（514 行） | 整迁无门面 |
| `src/source-eval.js` | S4-25 | 535 | —（根路径移除） | `src/modules/resources/source-eval.js`（535 行） | 整迁无门面 |
| `src/rule-formats.js` | S4-26 | 391 | —（根路径移除） | `src/modules/rule-formats/service.js`（391 行） | 整迁无门面 |
| `src/opml.js` | S4-26 | 327 | —（根路径移除） | `src/shared/opml.js`（327 行） | 整迁无门面 |
| `src/tvbox-templates.js` | S4-26 | 207 | —（根路径移除） | `src/modules/tvbox/service.js`（207 行） | 整迁无门面 |
| `src/public-url.js` | S4-26 | 173 | —（根路径移除） | `src/infra/public-url.js`（173 行） | 整迁无门面 |
| `src/slug-input.js` | S4-26 | 158 | —（根路径移除） | `src/modules/slug/service.js`（158 行） | 整迁无门面 |
| `src/http-conditional.js` | S4-26 | 128 | —（根路径移除） | `src/http/http-conditional.js`（128 行） | 整迁无门面 |
| `src/substore-embedded.js` | S4-26 | 262 | —（根路径移除） | `src/infra/substore-embedded.js`（262 行） | 整迁无门面 |
| `src/resource-audit.js` | S4-26 | 69 | —（根路径移除） | `src/modules/resources/resource-audit.js`（69 行） | 整迁无门面 |
| `src/mcp-slugs.js` | S4-26 | 66 | —（根路径移除） | `src/modules/mcp/mcp-slugs.js`（66 行） | 整迁无门面 |
| `src/family-status-slug.js` | S4-26 | 19 | —（根路径移除） | `src/modules/family/family-status-slug.js`（19 行） | 整迁无门面 |

注：S4-23 的三个非根文件（`src/infra/holiday-calendar.js` 107 行 → `src/modules/holidays/calendar.js`、`src/infra/holiday-describe.js` 295 行 → `src/modules/holidays/describe.js`、`src/infra/holidays.js` 85 行 → `src/modules/holidays/service.js`，行数不变）非 legacy 根模块，不入上表，整迁事实见 S4-23 条目；`src/aggregate-versions.js`（446 行）按用户裁决延期未迁移，不入上表（见 S4-25 条目）。

- **内部：门禁与架构修正**：变更集 rename 归属改按存量判定（`--find-renames=90%` 显式阈值 + R 分数 ≥90 二次校验，纯搬移 diff 不再误判为新文件严判）；infra→legacy 分层白名单 14→9→7（S4-23 删五条 holiday 边、S4-26 删两条 substore-embedded 边，只减不增）；size/format 豁免台账随各批拆分与整迁清理或按新路径 re-key。
- **内部：助理会话卫生规则**：内部助理上下文补充会话卫生规则（docs 类提交，不涉及代码）。
- **内部：测试**：十三批拆分前均已补特征测试先行，搬移前后同一份测试都通过；各批字面量/导出契约双向求差为空；合并 HEAD 以 `GATE_BASE_REF=v2.5.10` 全量门禁复跑通过。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.11；`/health` 返回 `{"status":"ok","version":"2.5.11"}`，MCP `serverInfo.version` 同步。

### 2.5.10（2026-11-21）

内部重构版本：MCP profile/偏好、Sub-Store 隐藏链接、settings 更新三域实现拆分为独立模块，`src/mcp-server.js`（384 行）、`src/substore.js`（752 行）、`src/settings.js`（325 行）收敛为统一门面，纯搬移、行为不变。界面、API 结构、公开链接、路由、鉴权、会话、MCP 工具暴露、订阅输出、数据库 schema、数据、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **内部：MCP profile/偏好域拆分（S4-12）**：Profile 定义、工具偏好与风险标注归位 `src/modules/mcp-server/profiles/`；工具集合、Profile 默认开关、scope 收窄、鉴权与 list/call 判定链不变。
- **内部：Sub-Store 隐藏链接域拆分（S4-13）**：隐藏链接查询、token 同步与聚合清理归位 `src/modules/substore/hidden-links/`；token 选择/回退、掩码边界、改名/删除顺序不变。
- **内部：settings 更新域拆分（S4-13）**：设置字段更新归位 `src/modules/settings/update/`；字段写入顺序、部分写入、AI Key 加密/清除与返回掩码不变。
- **内部：测试**：三域拆分前均已补特征测试，搬移前后同一份测试都通过；字面量与导出契约双向求差为空。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.10；`/health` 返回 `{"status":"ok","version":"2.5.10"}`，MCP `serverInfo.version` 同步。

### 2.5.9（2026-11-20）

内部重构版本：聚合配置生成与统计、日志查询过滤、TVBox 归一化与多仓合并三域实现拆分为独立模块，`src/aggregates.js`（402 行）、`src/logs.js`（365 行）、`src/tvbox.js`（503 行）收敛为统一门面，行为不变。界面、API 结构、数据库 schema、鉴权、会话、MCP 工具暴露、公开链接、订阅输出、路由、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **内部：聚合配置生成与统计拆分（S4-10）**：聚合配置生成域与统计/行映射归位 `src/modules/aggregates/config-build/` 与 `src/modules/aggregates/stats/`；既有导出契约、参数化 SQL、token 编码与错误文案不变。
- **内部：日志查询过滤拆分（S4-11）**：访问/审计/可用性日志查询与过滤构造归位 `src/modules/logs/queries/`；where 固定子句拼接、用户输入全走 params、LIKE 与 ESCAPE 成对、写入域与 sanitizeAccessPath 脱敏链留守门面不变。
- **内部：TVBox 归一化与合并拆分（S4-11）**：TVBox 规格归一化、警告、多仓与 URL 还原归位 `src/modules/tvbox/normalize/`，站点与顶层合并归位 `src/modules/tvbox/merge/`；SSRF 安全链七函数与 MAX_REDIRECTS 继续留守 `src/tvbox.js`，公开订阅输出不变。
- **内部：测试**：三域拆分前均已补特征测试（配置生成/统计/CRUD、查询过滤、归一化/合并快照），搬移前后同一份测试都通过；字面量与导出契约双向求差为空。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.9；`/health` 返回 `{"status":"ok","version":"2.5.9"}`，MCP `serverInfo.version` 同步。

### 2.5.8（2026-11-20）

内部重构版本：加密模块（secret.key 读取/生成/缓存、AES-GCM 加解密、口令哈希与比较）从 `src/crypto.js` 归位 `src/infra/crypto.js`，行为不变；S4 计划承诺批次至此全部完成。界面、API 结构、数据库 schema、鉴权、会话、MCP 工具暴露、公开链接、订阅输出、路由、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **内部：加密模块归位基础设施层**：`src/crypto.js` 迁至 `src/infra/crypto.js`（git 历史保留，不留转发文件），仅内部 import 路径变化；secret.key 读/写/缓存语义、AES-256-GCM 参数与密文格式、口令哈希与比较语义不变。
- **内部：测试**：搬移前补齐密钥文件与加解密的语义特征测试（复用不重写、非「文件不存在」的读错误原样抛出、同进程缓存、往返与非法输入），搬移前后同一份测试都通过。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.8；`/health` 返回 `{"status":"ok","version":"2.5.8"}`，MCP `serverInfo.version` 同步。

### 2.5.7（2026-11-20）

内部重构版本：数据库连接、建表、设置、迁移与查询实现拆分为独立模块，`src/db.js` 收敛为统一门面，行为不变。界面、API 结构、数据库 schema、鉴权、会话、MCP 工具暴露、公开链接、订阅输出、路由、配置项和运行时依赖都没有变化，客户端不需要改动。

- **内部：数据库模块拆分**：数据库启动链路与查询实现迁至 `src/db/`，既有导出契约、SQL 与调用顺序不变。
- **内部：测试**：拆分前后补充并运行启动、迁移与查询回归测试，验证既有行为保持一致。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.7；`/health` 返回 `{"status":"ok","version":"2.5.7"}`，MCP `serverInfo.version` 同步。

### 2.5.6（2026-11-19）

内部重构版本：资源 AI 配置归一化、资源输入归一化、路径与客户端 IP 识别、TVBox 配置与索引生成四处拆分为独立模块，行为不变。界面、API 结构、数据库 schema、鉴权、会话、MCP 工具暴露、公开链接、订阅输出、路由、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **内部：资源 AI 配置归一化拆分**：AI 模型资源的配置归一化拆为独立模块，校验规则、默认值与输出不变。
- **内部：资源输入归一化拆分**：资源创建、更新时的输入校验与归一化拆为独立模块，校验规则、错误与警告文案、返回结构不变。
- **内部：路径与客户端 IP 识别迁移**：运行目录（数据目录、静态目录）解析与客户端 IP 识别迁至基础设施层，数据目录位置、静态资源访问与访问日志中的 IP 识别结果不变。
- **内部：TVBox 生成拆分**：TVBox 配置与多仓索引生成拆为独立模块，公开订阅输出不变。
- **内部：测试**：拆分前先补特征测试与路径语义测试锁定原有行为，拆分前后同一份测试都通过。
- **不兼容变更（旧 → 新）**：无。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.6；`/health` 返回 `{"status":"ok","version":"2.5.6"}`，MCP `serverInfo.version` 同步。

### 2.5.5（2026-11-18）

修复 + 内部重构版本：流量统计在历史日志含非法数据时不再报错；流量统计、Profile 生成、聚合输入归一化三处大函数拆分为独立模块，行为不变。界面、API 结构、数据库 schema、鉴权、会话、MCP 工具暴露、公开链接、订阅输出、路由、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。

- **修复：流量统计遇历史非法日志不再 500**：访问日志中如果有 AI 请求的 detail 字段不是合法 JSON（只可能来自历史数据，当前写入路径不会产生），流量统计接口原来会直接返回 500，统计页无法打开。现在接口返回 200，这类日志按“缺少字段”统计：计入 AI 请求总数，归入“未记录渠道”，与 detail 为空对象时的结果完全一致。合法日志的统计结果逐字段不变。不清洗历史数据。
- **内部：流量统计拆分**：流量统计的时间窗口、SQL 片段、费用计算、AI 渠道汇总拆为独立模块。统计口径、SQL 文本与绑定参数、返回结构与字段顺序都不变。
- **内部：Profile 拆分**：Profile 配置校验与配置文件生成拆为独立模块。校验规则、错误文案、上限、YAML 输出、隐藏订阅链接都不变。
- **内部：聚合输入归一化拆分**：六类聚合（订阅、规则、TVBox、AI、书源、Profile）在创建、更新时的输入校验与归一化拆为独立模块。校验规则、错误与警告文案、slug 与访问密钥规则、返回结构都不变。
- **内部：测试**：上述三处拆分前先补特征测试锁定原有行为，拆分前后同一份测试都通过；公开订阅与管理接口输出经逐字节比对一致。
- **不兼容变更（旧 → 新）**：
  - `GET /api/stats/traffic`：库中存在 detail 为非法 JSON 的 AI 访问日志时，返回 500 → 返回 200（该行按缺字段统计，归入“未记录渠道”）。响应结构与字段不变。
  - 其余均为内部结构调整，API、字段、URL、公开链接、订阅输出、配置、数据结构都没有变化，不需要迁移。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.5；`/health` 返回 `{"status":"ok","version":"2.5.5"}`，MCP `serverInfo.version` 同步。

### 2.5.4（2026-11-16）

内部质量版本：运行期日志统一改为结构化 JSON 并脱敏；后台任务改为由启动入口显式注入；门禁新增分层检查和防绕过规则。界面、API、数据库 schema、鉴权、会话、MCP 工具暴露、公开链接、路由、配置项和运行时依赖都没有变化，也没有数据迁移，客户端不需要改动。**运行日志的格式变了，排障方式也要跟着调整，见下方不兼容变更。**

- **改进：运行日志结构化**：资源同步、订阅/书源/影视仓体检、访问与操作日志、通知、假日刷新、聚合版本、家庭探测、数据库迁移、转换核心、MCP 网关、AI 网关告警、HTTP 未处理错误等模块，运行期日志从 `console` 纯文本改为单行 JSON，统一写到 stdout。字段为 `level`/`time`/`module`/`message`/`context`。日志级别与原来一一对应，没有升级也没有降级。
- **改进：日志脱敏**：写日志前，错误文本中的 URL 一律替换为 `[url]`，再截断到 200 字（转换核心子进程原文截断到 500 字）。context 里只放 id、计数、方法名和错误摘要，不记录请求头、请求体、token、Key、Cookie、slug 或上游地址。HTTP 未处理错误只记录 `name` 和截断后的 message，不再记录整个错误对象和 stack。脱敏逻辑统一收在 logger 里。
- **内部：后台任务显式注入**：11 个后台任务（资源同步、版本保留、聚合版本保留、订阅体检、书源体检、影视仓体检、家庭探测、MCP 巡检、假日配置读取与刷新、日志保留）改为由启动入口注入。只要缺一个，容器就会在监听端口之前报错退出，不会静默跳过。MCP 巡检由可选改为必需。任务的调度顺序、间隔和开关都不变。
- **内部：门禁增强**：gate:dev 新增以下检查：
  - 全量 lint 0 error，并取消 lint 基线；
  - `src/**` 禁止 `console`（no-console），禁止一行多条语句（max-statements-per-line）；
  - 分层依赖检查（存量例外登记在白名单里，只能减少不能增加）；
  - 禁止用注释关闭上述关键规则；
  - size-exempt 豁免只减不增。新增或放大的豁免必须带当前任务短码，无法确定 base 时直接失败。
- **不兼容变更（旧 → 新）**：
  - 运行日志：纯文本 `console`（stderr 和 stdout 混用，带 `[模块]` 前缀）→ 结构化 JSON 单行，全部写 stdout。按 stderr 过滤或按 `[模块]` 前缀 grep 的排障方式要改为按 `level`、`module` 字段过滤。
  - 日志定位键：资源同步日志由 slug 改为 `resourceId` 加 `kind`；数据库迁移日志里的计数从拼在文本中改为放进 context。
  - HTTP 500 日志：整个错误对象（含 stack）→ `name` 加截断后的 message。
  - 后台任务：内部隐式加载、MCP 巡检可选 → 由启动入口显式注入 11 个任务、全部必需，缺失即启动失败。
  - 门禁：新增 no-console、max-statements-per-line、全量 lint 0、分层检查、禁用注释拦截、size-exempt 防放大；lint 基线及相关脚本已删除。
  - API、字段、URL、公开链接、配置、数据结构、HTTP 响应体都没有变化，不需要迁移。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.4；`/health` 返回 `{"status":"ok","version":"2.5.4"}`，MCP `serverInfo.version` 同步。

### 2.5.3（2026-11-15）

安全修复版本（SEC P2-7）：MCP 上游遇到跨源重定向时不再把上游凭据、会话 ID 和自定义请求头带给第三方源。只影响网关到 MCP 上游（HTTP / SSE 传输）的出站请求；不改 MCP 对外契约、API、数据库 schema、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **安全修复：跨源重定向剥离凭据**：MCP 上游（Streamable HTTP 请求，SSE 传输的消息 POST 与通知 POST）遇到重定向时，跨源（协议、主机、端口任一不同；`ws:`/`wss:` 按 `http:`/`https:` 比较）后只保留 `accept`、`content-type`（仅保留 body 时）、`mcp-protocol-version` 的系统默认值；`Authorization`、`Proxy-Authorization`、`Cookie`、`mcp-session-id`、`last-event-id` 与资源里配置的全部自定义头一律不再发送，即使自定义头与上述白名单同名也只发系统默认值。一旦剥离，后续跳（包括跳回原源）也不恢复。同源重定向行为不变。
- **安全修复：重定向方法改写**：按 fetch 规范，303，以及 301/302 遇到 POST 时改为 GET 并丢弃 body 与请求体相关头；307/308 保留方法与 body（跨源时仍剥离凭据）。只跟随 301/302/303/307/308。
- **安全修复：SSE 消息/通知 POST 逐跳校验**：原先由运行时自动跟随重定向（跨源时自定义头仍会被带走，且不做逐跳安全校验），现在与 HTTP 传输共用同一套手动跟随：每一跳发出前做地址安全复检，被拒绝的一跳不发出；通知 POST 补充超时上限。SSE `endpoint` 事件给出的消息地址与上游不同源时，同样不带凭据与自定义头。
- **安全修复：不采纳他源会话 ID**：重定向链离开过原上游的源时，最终响应下发的 `mcp-session-id` 不再被采纳，避免第三方指定后续发往原上游的会话。
- **内部：口径统一**：跨源判定、头剥离与方法改写抽为共享纯函数（`src/shared/redirect-headers.js`），MCP 上游、TVBox/资源导入的远程拉取（`fetchRemoteText`）与 AI 工具注入的拉取共用；远程拉取原有的跨源丢头行为不变。MCP 上游 HTTP 出站基础件迁到 `src/modules/mcp/upstream-http.js`。SSE 事件流请求失败后关闭会话不再产生未处理的 Promise 拒绝。
- **不兼容变更（旧 → 新）**：
  - 跨源重定向请求头：携带全部原请求头（凭据、会话 ID、自定义头）→ 只带白名单头的系统默认值；依赖“跨源跳转后仍需鉴权”的上游会鉴权失败（预期的安全收紧）。
  - 301/302（POST）/303：原样以 POST + body 转发 → 改为 GET 且无 body；依赖 POST 被 301/302/303 转发的上游调用会失败。
  - 跟随范围：任意带 `Location` 的 3xx（含 300/304）→ 只跟随 301/302/303/307/308，其余按非 2xx 报错。
  - 跳数语义（上限值仍为 3）：第 3 次重定向后的响应一律报“上游重定向次数过多” → 最多跟随 3 次重定向，第 3 次之后的响应可以成功；第 4 次重定向在发出前即报“上游重定向次数过多”（文案与错误码不变）。
  - SSE 消息/通知 POST：运行时自动跟随、无逐跳校验 → 手动逐跳校验 + 同一剥离规则；SSE `endpoint` 指向他源时：带凭据 → 不带凭据与自定义头。
  - 跨源后又回到原源：未约定（MCP 侧会重新带上凭据）→ 剥离后不恢复。
  - API、字段、URL、公开链接、配置、数据结构无变化，无需迁移。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.3；`/health` 返回 `{"status":"ok","version":"2.5.3"}`，MCP `serverInfo.version` 同步。

### 2.5.2（2026-11-15）

修复与内部质量版本：修复 390 宽下日志页展开数据表时整页横向溢出，以及两处开关热区重叠；版本写入/清理失败日志改走 logger；src/ 全目录 lint 清零。不改 API、数据库 schema、鉴权、会话、输入校验结果、MCP 工具暴露、公开链接、路由、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **修复：日志页数据表横向溢出**：390 宽下展开日志图表「数据表」后，页面不再被撑宽横滑；表格只在自身容器内横向滚动。所有图表面板（日志流量/AI 用量、可用性弹窗）同样受益，≥900 宽外观不变。
- **修复：开关热区重叠**：390 宽下，通知渠道编辑弹窗里「启用该渠道」与「允许内网」两个开关、MCP 服务卡「直连」开关与下方按钮行的可点击区域不再重叠，相邻控件不会误触；开关命中区仍为 40×40。代价是 <900 宽有两处细微间距变化：渠道弹窗两行开关之间多 12px，MCP 卡底栏按钮行下移 2px；≥900 宽不变。
- **改进：版本失败日志走 logger**：资源版本的写入、清理、恢复失败日志由 `console.warn` 纯文本改为 logger warn 级结构化 JSON（`module=versions`，上下文仅含资源 id、动作和错误类型），文案不变，不记录内容、SQL 错误详情或 stack。失败仍被吞掉，资源保存结果不变。
- **内部：src/ lint 清零**：versions、mcp、auth、mcp-upstream 等 src/ 下 20 个文件的 lint 存量全部清零，基线只减不增；控制字符与 BOM 校验的判定集合不变，由新增的全码点/等价样例测试证明。鉴权、会话、MCP 工具注册与对外行为不变。
- **内部：布局自检增强**：`npm run ui:check` 新增展开态（日志数据表展开、渠道编辑弹窗）检查和 390 宽热区重叠检查，违规会定位到页面、状态和控件。
- **不兼容变更（旧 → 新）**：
  - 版本失败日志：`console.warn` 纯文本（stderr）→ logger warn 级 JSON 行（stdout）；按文案 grep 仍可用，但要改为检索 stdout，或按 `module=versions` 字段检索。
  - src/ lint：存在存量基线 → src/ 全目录 0 error，新增任何 lint 违规都会让门禁失败。
  - `ui:check`：只查默认态溢出/热区尺寸 → 追加交互展开态与 390 宽热区重叠检查，登记的状态缺失时按工具失败处理。
  - 窄屏间距：<900 宽渠道弹窗开关行距 +12px、MCP 卡底栏 +2px。
  - API、字段、URL、公开链接、配置、数据结构无变化，无需迁移。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.2；`/health` 返回 `{"status":"ok","version":"2.5.2"}`，MCP `serverInfo.version` 同步。

### 2.5.1（2026-11-15）

修复与内部质量版本：窄屏下 5 类控件的点击热区扩到 ≥40×40（外观不变）；TVBox/书源体检通知与订阅阈值提醒的派发失败日志改为结构化 JSON；门禁、lint 与发版工具整顿。不改 API、数据库 schema、鉴权、公开链接、路由、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **修复：窄屏触控热区**：390 宽下顶栏 logo、开关（内置 MCP 启用 / MCP 服务启用 / 直连）、MCP 服务卡删除按钮、日志图表「数据表」切换、聚合页文字按钮的可点击区域扩到 ≥40×40；视觉、布局、文案不变，<900 时键盘焦点环画在内层视觉本体上，900/1440 尺寸与焦点环不变。
- **改进：失败日志结构化**：TVBox 体检通知派发失败、书源体检通知派发失败、订阅阈值提醒派发失败三处由 `console.warn` 纯文本改为 logger warn 级 JSON，带批次 id 或订阅名；错误信息中的 URL 替换为 `[url]`，不记录源地址、webhook 或 token。异常仍被吞掉，体检结果与写库行为不变。
- **内部：模块与 lint**：主机/IP 拦截判定（`isBlockedHostname` / `isPrivateIp`）迁到共享网络判定模块，原导出名保留，tvbox 订阅/模板输出不变；tvbox 与体检域 4 个文件 lint 存量清零，基线只减不增。
- **内部：门禁与工具**：lint 新增全图导入环检查（任何环即失败）；新增布局自检 `npm run ui:check`，改了 `web/` 时 gate:dev 追加执行（0 违规）；gate:test 在指纹一致时复用 gate:dev 结果；`npm test` 未设 `DATA_DIR` 时使用临时目录；新增 `scripts/release.mjs` 同步版本位点（默认 dry-run）；lint/format 基线按当前规则重建；流水线工具与角色文档更新。
- **不兼容变更（旧 → 新）**：
  - 窄屏控件热区：390 宽下 5 类控件可点击盒子 <40×40 → ≥40×40（外观不变，900/1440 不变）。
  - 失败日志：3 处 `console.warn` 纯文本（`[tvbox-check]` / `[book-source-check]` / `[subscription-check]` 前缀）→ logger warn 级结构化 JSON；按旧文本 grep 的排障方式改为按字段检索。
  - `npm run lint` / `gate:dev`：不查导入环 → 全图导入环检查，有环即失败。
  - `gate:dev`：改 `web/` 时不跑布局自检 → 追加 ui:check，须 0 违规，需本机 Playwright Chromium。
  - `gate:test`：总是完整跑 gate:dev → 指纹一致时复用 gate:dev 结果（`.tmp-gate-dev.json`）。
  - `npm test` 未设 `DATA_DIR`：使用默认数据目录 → 使用系统临时目录。
  - 发版改版本位点：手工修改 → `scripts/release.mjs`（默认 dry-run）。
  - API、字段、URL、公开链接、配置、数据结构无变化，无需迁移。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.1；`/health` 返回 `{"status":"ok","version":"2.5.1"}`，MCP `serverInfo.version` 同步。

### 2.5.0（2026-11-14）

MCP 网关可观测与工具治理版本：外部 Token 改为工具范围授权，5 分钟巡检记录检查状态并派发失败/工具变更通知，工具弹窗支持前缀分组与只读预设，新增管理员工具试调用 API 与审计。公开 MCP 路径、Bearer 鉴权、内置 Profile 行为与 AI 助手工具注册表不变。

- **外部 Token 工具范围**：资源服务器（`id>0`）与聚合 Token 创建支持 `toolScope`（缺省/`[]` 为全部已启用工具）；非空范围逐项校验已发现且已启用，未知/未启用返回 400（`unknown_tool` / `tool_disabled`，字段 `toolScope`）。外部端点不再展示 Profile / Scope；内置 `id=0` 保持原行为。
- **巡检与告警**：复用现有 5 分钟 `startMcpBackgroundRefresh()`，记录 `last_check_status` / `last_check_at` / `last_error` / 新增 `last_error_code`；失败派发 `mcp_check_failed`，恢复清理去重状态；新增 `mcp_tools_changed`。通知正文只含对象名、错误类别、工具数量与截断工具名。
- **工具变更检测**：手动 check、成员 check 与批量 check 响应新增 `diff: { added, removed, toolCount }`（顶层与 `result.diff`）；只有完整工具列表时替换缓存并清理已删除工具开关，`warn`/`bad` 保留旧缓存与开关、不返回 added/removed。
- **分组与只读预设**：外部工具按名称首个 `__` 前缀分组，「其他」最后；组级开关作用于整组已知工具；只读预设优先 `annotations.readOnlyHint === true`，显式 `false` 权威，缺失时按名称分段推断并标注「推断·需复核」。
- **工具试调用**：新增 `POST /api/mcp/servers/:id/test-call`（管理员 session），仅资源服务器已保存启用的工具；非只读需 `confirm: true`；请求体 ≤256KB、`timeoutMs` 仅接受 JSON number 整数并夹到 1000–300000ms（字符串/布尔等返回 400）；结果默认截断 20,000 字符，`fetch_url` / `fetch_raw` 为 64,000 字符；审计 `mcp.test_call` 只记录参数键名；结果不持久化、不写通知、不计 Token 使用/限流。
- **通知设置**：`NOTIFICATION_EVENTS` 由 6 类增为 8 类（顺序为 TVBox 之后、AI 预算之前）；已有渠道不自动勾选新事件，新渠道默认全选；MCP 页新增「去设置」轻提示。
- **不兼容变更（旧 → 新）**：旧「外部 Token 展示 Profile + Scope（均不生效）」→ 新「工具范围（全部已启用 / N 个工具）」；旧「外部工具单一分组」→ 新「前缀分组 + 其他」；旧「6 类通知事件」→ 新「8 类」。已有 Token 的 `toolScope` 与既有通知渠道勾选不变，无数据迁移。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.5.0；`/health` 返回 `{"status":"ok","version":"2.5.0"}`，MCP `serverInfo.version` 同步。

### 2.4.4（2026-11-13）

聚合页统计去重版本：聚合配置页页头不再展示统计胶囊，统计信息只保留页头下方控制台带内的四项统计条；页头继续保留标题、说明、刷新与新建聚合按钮。不改统计口径、数据来源、API、数据库 schema、鉴权、MCP handler、公开链接、路由、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **移除页头胶囊**：`AggregateToolbar` 不再向 `SceneHeader` 传 `pill`，并删除仅服务胶囊的 `pillReady` 判断；页头 meta 行不再渲染「N 条 · N 已发布 · N 受保护」，也消除了数据就绪后 meta 行的内部微位移。`SceneHeader`/`PageHeader`/`scene.css` 未改动，资源页与 MCP 类型子视图页头胶囊保持不变。
- **保留统计条**：聚合总数 / 已发布 / 受保护 / 有缓存四项、固定解释文案、加载中/不可用/部分失败提示与 `role="status"` 行为均与 2.4.3 一致；MCP 未就绪不计入、有缓存只统计普通聚合、MCP 有效 Token 计入受保护的口径不变。
- **测试**：聚合页组件测试改为断言工具栏内不存在 `.sd-scene-pill`；页面测试改为在 `page-aggregates` 容器内反向断言胶囊数量为 0，保留 4/2/2/1 统计口径与 MCP Token 用例。
- **不兼容变更（旧 → 新，仅聚合配置页可见文案位置）**：旧「页头胶囊 N 条 · N 已发布 · N 受保护 + 下方统计条」→ 新「仅下方统计条（四项 + 解释 + 状态提示）」；<720 视口原本由 CSS 隐藏胶囊，移除后仅 DOM/测试可见差异，视觉无变化。API、字段、URL、公开链接、配置无变化，无需迁移。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.4.4；`/health` 返回 `{"status":"ok","version":"2.4.4"}`，MCP `serverInfo.version` 同步。

### 2.4.3（2026-11-13）

MCP 页签并入资源配置页壳层版本：`#/mcp` 不再渲染独立的「MCP 服务」页，而是成为资源配置页内的 MCP 类型子视图，与 `/rules`、`/ai-models` 等共用同一套页头、9 个类型标签与工具栏；修复点击 MCP 后类型标签数量全部消失、页面观感像跳转到另一个页面的问题。不改后端 API、数据库 schema、鉴权、计费、MCP handler/Token/工具注册、公开端点、路由路径、配置项与运行时依赖，无数据迁移，客户端公开地址无需改动。

- **MCP 并入资源配置页壳层**：路由 `#/mcp` 直接渲染 `ResourcesPage`，删除独立 `McpPage` 及其测试；全页唯一 h1 为「资源配置」，不再显示「返回资源」链接与独立「MCP 服务」标题。MCP 数据、卡片、编辑器、启停/直连/检查/工具/Token/导出/删除行为不变。
- **9 个类型标签恢复数量**：全部 / 规则 / TVBox / 书源 / 订阅清单 / AI 模型 / 代理订阅 / 通用 / MCP 在数据加载后均显示数量；MCP 数量 = 内置（存在时 1）+ 外部，与可见卡片同源（复用同一 `mcpServers` 查询，不新增请求）；「全部」= 资源 + 订阅、不含 MCP；某段未就绪或失败时只把对应标签置 `—`，不阻塞其它计数。
- **页头与工具栏统一**：MCP 激活时页头主按钮为「新建 MCP」（打开 MCP 编辑器），隐藏不适用的「AI 生成」「新建资源」；页头状态胶囊为 `N 个 MCP · M 个外部`（数据未就绪时不显示）；工具栏使用资源页同一搜索/结果统计槽位，占位「搜索 MCP 名称或标识」，结果文案为「加载中…」/「共 N 个 MCP（含内置）」并追加「筛选出 M 个」；MCP 仅支持卡片视图，不显示卡片/表格切换（`?view=table` 仍渲染卡片）。
- **保留能力**：内置 subdeck 卡固定置顶且只读、外部 MCP 卡、公网地址 warning、加载骨架、空态、错误重试、搜索过滤（`q` 保留在 URL）、Token/工具/导出/删除全部保持修复前行为；不渲染资源格式校验 banner。
- **不兼容变更（旧 → 新）**：旧独立「MCP 服务」页头（自有 h1、返回资源链接、列表区自带搜索/统计）→ 新「资源配置 → MCP」集成视图（共用页头/类型标签/工具栏）；组件导出 `McpPage`（删除）→ `McpResourcesView`（新增），`ServerListSection` 不再包含工具栏、不再接收 `total`；搜索空态文案由「slug」改为「标识」。路由仍为 `#/mcp`，旧 `#/services/mcp` 不恢复、不重定向；MCP 公开端点与 `/api/mcp/*` 不变。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.4.3；`/health` 返回 `{"status":"ok","version":"2.4.3"}`，MCP `serverInfo.version` 同步。

### 2.4.2（2026-11-13）

AI 网关 499 访问日志排障上下文版本：客户端在响应写完前断开时，`kind=ai` 的 499 行在既有 `access_logs.detail` JSON 中追加固定阶段与上游尝试信息，便于区分“等上游响应头 / 上游已响应 / 流式传输中 / 写响应中 / 未触达上游”。不改 499 判定、客户端可见响应、超时、重试、计费、鉴权、路由、数据库 schema 与运行时依赖，无数据迁移。

- **新增 detail 键（仅 AI 网关 499 行，恰好 4 个）**：`abort_stage`（6 值固定枚举）、`abort_upstream_status`（最后一次上游 HTTP 状态，0–999）、`abort_candidate_index`（最后一次实际发起请求的候选序号，0–999）、`abort_upstream_attempts`（实际上游 HTTP 尝试次数，0–999）；序列化合计 ≤512 字节，`detail` 仍受既有 8000 字符上限保护。
- **复用既有字段**：`duration_ms`、`bytes`、`is_stream`、`first_byte_ms`、`model`、`upstream_model` 与 `detail.request_id`/`client_model`/资源归属；`first_byte_ms` 保留上游首帧/完整响应体的真实毫秒，不受 `abort_*` 的 999 上限约束。
- **不兼容变更（旧 → 新，仅日志/统计口径）**：`is_stream`、`model`、`first_byte_ms` 在 AI 网关请求体解析/候选选定/观测到上游首数据时即写入，失败与断开行也可能有值；历史 499 行不回填 `abort_*`，读取端按未知处理。499 仍不计费、不计入可用性分母、不触发失败通知。
- **脱敏**：新增字段只有枚举与整数，不记录请求/响应体、prompt、messages、工具参数、Authorization、Cookie、API Key、token、完整 IP、真实 slug/公开链接或上游 URL/host；生命周期状态仅存内存。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.4.2；`/health` 返回 `{"status":"ok","version":"2.4.2"}`，MCP `serverInfo.version` 同步。

### 2.4.1（2026-11-13）

UI 修复补丁：修复 danger 实底按钮文字对比度（WCAG AA）、表格视图加载骨架、空态粒子可见性与动效生命周期；不改 API、数据库 schema、鉴权、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **danger 对比度（P0）**：修复 `tailwind-merge` 把自定义字号 `text-label` 误判为颜色类、以及 `globals.css` 未分层 `button { color: inherit }` 覆盖 `text-on-danger` 的两层问题；danger 按钮真实浏览器四组对比度浅色默认/hover 8.739/6.540、深色 6.127/6.782，均 ≥4.5:1。
- **列表加载与空态**：资源表格视图 loading 按视图渲染表格骨架（不再先网格后表格）；资源/聚合/MCP 空态粒子宿主提升到页面层，面板 640px 居中、实底可读；MCP 搜索空态不挂粒子。
- **动效生命周期**：聚光选择器只命中卡片，pointermove 只记坐标、每帧至多一次 `getBoundingClientRect()`；`ResizeObserver` 只调整 backing store，不重建粒子；页面隐藏真正暂停 rAF，卸载复位 `data-sd-motion`/`data-sd-spotlight`。
- **随修 P2**：`--tap-min` 命中区、Switch 全局串行 pending、骨架 `role=status`、空路径 `title`、CopyButton 读屏名称、左右安全区、左操作组不收缩。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.4.1；`/health` 返回 `{"status":"ok","version":"2.4.1"}`，MCP `serverInfo.version` 同步。

### 2.4.0（2026-11-13）

卡片尺寸统一与 MCP 并入聚合列表版本：列表页场景头不再被固定控制台带遮挡，资源 / 聚合 / MCP 卡片统一固定外框与三槽位操作区，MCP 聚合从独立列表页并入 `#/aggregates` 同一网格。不改公开链接、API、数据库 schema、鉴权、MCP handler、Token scope、AI 工具注册、配置项与运行时依赖，无数据迁移，客户端公开地址无需改动。

- **场景头**：列表页场景头底部按 `--sd-band-overlap`（<720 16px、≥720 24px）预留 `overlap + 8px`，操作按钮不再被固定控制台带叠压遮挡；场景头状态胶囊移入 meta 行，与标题和操作按钮同一行对齐。
- **卡片外框**：资源、聚合与 MCP 卡片统一固定外框高度（<720 232px、≥720 240px）与内边距（<720 p12、≥720 p16），不再由内容驱动高度；固定三槽位：顶部右侧启停开关、底部左侧内容操作（复制 / 接入等）、底部右侧删除 + 编辑。关键操作不再收进「更多」菜单。
- **MCP 并入聚合列表**：删除 `#/aggregates/mcp` 独立列表页与筛选栏「独立页」标签；MCP 聚合与六种通用聚合在 `#/aggregates` 同一网格展示，筛选栏显示真实数量，统计与搜索覆盖 MCP；在「新建聚合」类型选择器中就地创建 MCP 聚合，详情页为 `#/aggregates/mcp/<id>`，返回 `#/aggregates?kind=mcp`。
- **不兼容变更（旧 → 新）**：`#/aggregates/mcp` 独立列表页 → `#/aggregates?kind=mcp`（旧地址不做重定向，按未知路由落到 `/`）；「独立页」标签 → 真实数量；资源卡「更多」菜单中的启停 / 删除 → 顶部启停开关 / 底部删除 + 编辑；聚合卡内容驱动高度 → 固定 232px / 240px 外框。公开链接、API、数据库 schema、鉴权、MCP handler、Token scope、AI 工具、配置项与依赖均不变。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.4.0；`/health` 返回 `{"status":"ok","version":"2.4.0"}`，MCP `serverInfo.version` 同步。

### 2.3.2（2026-11-12）

聚合页视觉修复版本：聚合列表卡片统一尺寸与形态，并把 MCP 筛选标签从裸 `—` 改为明确的「独立页」入口。沿用 2.3.1 资源卡片基线。不改 API、数据库 schema、鉴权、路由、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **聚合卡片**：删除 12 栅 5/4/3 斜向节奏、按索引 compact 卡与「更多」菜单；改为 <720 1 列、720–1199 2 列、≥1200 3 列等宽网格，同断点同宽、同排等高。所有卡片统一背景/边框/圆角/内边距/标签行/元信息/状态/操作区，复制受保护链接、接入、类型操作、删除、编辑与启停开关全部直接可见；名称与公开路径单行截断并保留 `title`，元信息最多 2 行并保留全文 `title`；加载骨架统一为 6 个同列同高下限占位。
- **MCP 标签**：聚合页筛选栏不再显示裸 `MCP —`，改为「MCP 聚合」+「独立页」徽标与箭头；`title`/`aria-label` 说明「MCP 聚合在独立页面管理」，点击仍进入 `?kind=mcp` 并显示独立页入口面板。本页聚合计数不再包含 `mcp` 键。
- **不兼容变更（旧 → 新）**：聚合网格 `xl` 12 栅 5/4/3 + `items-start` → 1/2/3 列等宽 + `items-stretch`；第 3/4/9/10 张 compact 卡 → 全部统一标准卡；compact 卡「更多」菜单（`action-more-aggregate-*`）→ 操作全部直出；公开路径 `break-all` 多行 → 单行截断 + `title`；元信息逐项 `span` 换行 → 单串 `line-clamp-2` + `title`；MCP 标签 `MCP —` → 「MCP 聚合 / 独立页」；计数契约 `counts.mcp = null` → 删除该键。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权与 MCP/AI 工具注册均不变。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.3.2；`/health` 返回 `{"status":"ok","version":"2.3.2"}`，MCP `serverInfo.version` 同步。

### 2.3.1（2026-11-12）

布局修复版本：统一资源卡片形态、把页脚固定到浏览器底部、设置页在桌面改为左菜单固定 + 右栏独立滚动。不改 API、数据库 schema、鉴权、路由、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **资源卡片**：资源列表删除 12 栅 5/4/3 斜向节奏与按索引 compact 卡，改为 <720 1 列、720–1199 2 列、≥1200 3 列等宽网格；同断点同宽、同排等高，全部卡片统一背景/边框/圆角/内边距/操作区；名称与路径单行截断并保留 `title`，描述最多 2 行；加载骨架统一为 6 个同形态占位。
- **固定页脚**：登录后页脚固定于视口底部；≥900 单行 40px 贴底并让出侧栏，<900 两行 56px 位于底部导航上方；内容区、编辑器/整包保存条、AI 输入条、Toast 按页脚高度预留；层级低于底部导航、侧栏、顶栏与浮层。新增 `--layout-footer-mobile`、`--z-footer`、`--toast-offset` 几何/层级 token。
- **设置页双栏滚动**：≥1024 左菜单固定、右栏独立滚动，body 不再产生设置页整页滚动；切换分区只把右栏回顶，URL `?section=` 不变；<1024 单列整页滚动、分区菜单 sticky 在顶栏下。
- **不兼容变更（旧 → 新）**：资源网格 5/4/3 + compact → 1/2/3 列等宽标准卡；首屏密度“1440×900 ≥7 卡” → 1440×900 完整 6 张（第 2 行距页脚 ≥8px，第 7 张露头为 P1）；设置页整页滚动 + `lg:sticky` 菜单 → 桌面右栏独立滚动；分区切换 `window.scrollTo` → 右栏 `scrollTop=0`。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权与 MCP/AI 工具注册均不变。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.3.1；`/health` 返回 `{"status":"ok","version":"2.3.1"}`，MCP `serverInfo.version` 同步。

### 2.3.0（2026-11-12）

本版本把浅色主题从 2.2.0 的暖纸/沙色整体纠正为「钢蓝冷雾」，并入未发布的 2.2.1 两项 390px 修复；深色主题、布局与业务功能不变。不改 API、数据库 schema、鉴权、路由、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **浅色主题**：页面底 `#dfeaf6`、卡片面 `#e9f1f9`、浮层 `#eef4fb`、下沉面 `#d4e2ef`，强调色改为深天蓝 `#1f5c96`；文字改冷墨、边框改蓝灰、阴影改藏青；场景头冷天光、控制台带冷蓝、卡片 sheen 冷白、聚光与粒子改蓝色，去除暖纸/沙色/木色/铜色带来的书架感。首帧 `theme-color`、启动背景与 `theme.ts` 同步为 `#dfeaf6`，刷新不闪暖色或纯白。
- **深色主题**：既有 59 个 `--color-*` token 与登录卡边框 `#717b86` 零变化，仅沿用 2.2.0 的布局与动效。
- **响应式修复并入**：2.2.1 的 AI 页 390 场景头（h1 单行、完整在 88px 内）与资源卡长 endpoint 徽标限宽截断一并进入 2.3.0。
- **不兼容变更（旧 → 新）**：浅色色板整体替换（`#efe7da` / `#f7f1e6` / `#faf4ea` / `#e9dfd0` → `#dfeaf6` / `#e9f1f9` / `#eef4fb` / `#d4e2ef`；铜色 `#9c4a20` → 深天蓝 `#1f5c96`），不提供暖色兼容层。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权、MCP/AI 工具注册与主题存储 `subdeck:theme` 均不变；客户端无需修改。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.3.0；`/health` 返回 `{"status":"ok","version":"2.3.0"}`，MCP `serverInfo.version` 同步。

### 2.2.1（2026-11-12）

本补丁修复 2.2.0 在生产既有数据下暴露的两处 390px 响应式缺陷；不改 API、数据库 schema、鉴权、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **AI 页场景头（390）**：compact 场景头在「AI 已配置 + 状态灯 + 两个文字按钮」时不再把标题压成竖排或越界；<720 隐藏状态灯的长模型名 detail（保留状态灯与状态文字，完整信息仍在 `title`），「清空对话」「AI 设置」在 <720 收为图标按钮并保留可访问名称与 `title`；≥720 文案、状态 detail 与布局不变；compact AI 仍固定 88px，不缩字号/行高。
- **资源卡 endpoint 徽标（390）**：compact 与标准卡的 AI 端点徽标限制在卡片内并截断长文案，完整内容保留在 `title`，修复既有长 endpoint 数据导致的页面横向溢出（生产 2.2.0 实测 `scrollWidth-clientWidth` 为 +77；本地 390 修复后为 0，2.2.1 发布后需生产复测）；卡片信息架构、标题/编辑/菜单操作与字号行高不变。
- **回归底线**：场景头 full 144/152/144/128、compact 96/112/88 不变；1440 首屏 ≥7 张资源卡；深色 59 个 `--color-*` token 零变化；粒子与 reduced-motion 降级不变。
- **不兼容变更（旧 → 新）**：无。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/opml/*`、`/raw/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权、MCP/AI 工具注册与主题存储 `subdeck:theme` 均不变；客户端无需修改。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.2.1；`/health` 返回 `{"status":"ok","version":"2.2.1"}`，MCP `serverInfo.version` 同步。

### 2.2.0（2026-11-12）

本版本重做浅色主题与页面布局，方向为「沉浸式暖光」（B）；深色主题配色保持 2.1.0 不变。不改 API、数据库 schema、鉴权、MCP 工具注册、公开链接与运行时依赖，无数据迁移，客户端无需改动。

- **浅色主题**：浅色改为暖纸/暖沙底色（页面 `#efe7da`、卡片面 `#f7f1e6`、浮层 `#faf4ea`），移除大面积纯白与冷灰；边框、强调色与状态色同步暖化，49 组文字/控件对比度达到 WCAG AA；首帧 `theme-color`、启动背景与 `theme.ts` 同步，不闪白。
- **卡片与控件**：统一圆角层级（卡片 14px、弹窗 18px、菜单/Toast 12px、输入/按钮 8px、Badge 6px），卡片改为暖色表面 + 柔和阴影 + 细边框；表格行高、编辑器字号与列宽保持 2.1.0 一致。
- **5/4/3 卡片布局**：资源与聚合列表改为 12 栅不等宽网格（首行 5:4:3、次行 3:5:4 交替），大小卡混排；1440×900 首屏可见 7 张资源卡，与 2.1.0 密度基线一致，不缩字号。
- **场景头**：资源/聚合/MCP 为 full、设置/AI/日志为 compact，固定高度不随内容撑高：full 1440 为 144px、900–1199 为 152px、720–899 为 144px、<720 为 128px；compact ≥720 为 96px（AI 112px）、<720 为 88px。390px 下 MCP「返回资源」改为页头内联链接，不独占一行。
- **动效与降级**：浅色新增暖光漂移、指针聚光、章节号视差与登录/空态 canvas 粒子；仅在浅色且 ≥900px 开启，深色、`prefers-reduced-motion`、移动端/低端设备与省流量模式全部静态降级；粒子 ≤48、DPR≤2、30fps 上限、页面隐藏暂停，不拦截滚动/键盘/触控，无滚动劫持与 body 锁定。
- **深色主题**：既有 59 个 `--color-*` token 与 51 个 computed 颜色键逐条零变化（含登录卡边框 `#717b86`）；仅共享圆角/阴影几何与场景头/控制台带结构随版本更新。
- **不兼容变更（旧 → 新）**：无。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权、MCP/AI 工具注册与主题存储 `subdeck:theme` 均不变；客户端无需修改。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.2.0；`/health` 返回 `{"status":"ok","version":"2.2.0"}`，MCP `serverInfo.version` 同步。

### 2.1.0（2026-11-11）

本版本聚焦界面主题、动效、MCP 导航与中文品牌；不改 API、数据库 schema、slug、公开链接与 AI 工具契约（网页助手 26 / MCP 暴露 22 / 只读 12 不变）。

- **主题（不兼容）**：删除霓虹主题，主题只剩「跟随系统 / 浅色 / 深色」；深色为 Graphite & Copper（石墨黑 + 铜色），浅色为暖纸白。已保存的 `subdeck:theme=neon` 与旧键 `configdeck:theme=neon` 在首帧直接回落深色并改写为 `dark`，不报错、不白屏；旧值 `neon` 不再被识别。
- **动效**：统一时长/缓动令牌；页面切换 200ms、按压 100ms、弹窗 200/160ms、列表 24ms 依次入场（最多 6 项）、Toast、路由进度、登录入场与骨架屏；只动 `transform`/`opacity`，`prefers-reduced-motion: reduce` 全关，页面隐藏暂停循环动画，移动端与低性能设备降级。
- **MCP 导航**：`#/mcp` 改为「资源配置」子视图，保留资源类型筛选条并高亮 MCP，页头提供「返回资源」；桌面、移动端、浏览器前进/后退、深链 `#/mcp`、键盘、加载与错误态均可用；公开 MCP 地址与 API 不变。
- **中文品牌**：界面品牌统一为「订阅控制台」；`Sub-Deck` 仅保留为技术名（仓库名、镜像名、环境变量、slug、API、日志、UA、生成配置注释与飞书关键词）。文件标题、登录页、侧栏、移动顶栏、页脚、关于页、错误页、家庭状态页与通知模板均已更新；README 标题同步。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.1.0；`/health` 返回 `{"status":"ok","version":"2.1.0"}`，MCP `serverInfo.version` 同步。

### 2.0.0（2026-11-11）

本版本是一次 **major 发布**：前端切换为 `web/` 的 React 19 + Vite 全量重写（P8-R1），并在同一发布窗口执行 P8-R3 既有 slug 全量重随机迁移。**版本号 2.0.0 与生产回滚点 `docker.example.com/subdeck:1.34.1` 分开，不复用/覆盖旧 tag。** 数据库 schema、AI Key 存储与加密、AI 工具注册表、MCP 工具清单、运行时 npm 依赖均未改变；AI 模型配置、AI 助手 Key、额外密钥池、`ai_base_url`/`ai_model` 与 `data/secret.key` 随同一份 `data/subdeck.db` 原样保留，不轮换、不重置、不从测试环境复制。

- **前端与运行镜像**：`/deck` 改为 Vite 构建产物（`/deck/assets/*`），旧 `/deck/js/*`、`/deck/css/app.css`、`app.js`、`stats.js` 一律 404；主题键 `configdeck:theme` → `subdeck:theme`；编辑器草稿与 AI 历史不再持久化。运行镜像仍为多阶段构建、零运行时 npm 依赖，只新增迁移 CLI 文件（见下）。
- **前端技术栈（发布时点）**：Vite 8.3.7、React 19.3.1、TypeScript 7.0.2、Tailwind CSS 4.3.5、shadcn/ui / Radix、React Router 7.18.5、TanStack Query 5.107.1、React Hook Form 7.91.0、Zod 4.6.7、TanStack Table 9.3.1、Zustand 5.1.0、Recharts 3.10.1、CodeMirror 6；均为 `devDependencies`。
- **构建与测试迁移**：源码在 `web/`，`npm run build:web` 输出到 `public/`（构建产物，不再是被跟踪的源码）；旧前端 UI 测试与 `test:ui` → Vitest + React Testing Library（`test:web`）与 Playwright（`e2e`）；管理端 URL、路由 hash、筛选与日志不再携带访问密钥，公开链接继续使用既有 `?token=` 契约。
- **不兼容变更（旧 → 新）**：
  - 资源公开链接：`/rules/proxy/<旧>.list|.sing-box.json|.adguard.txt`、`/rules/replacerule/<旧>.json`、`/rules/tocrule/<旧>.json`、`/tvbox/<旧>.json`、`/booksource/<旧>.json`、`/opml/<旧>.xml`、`/raw/<旧>.txt` → 同类型 `<新 slug>` 路径；旧地址 404。
  - 聚合公开链接：`/sub/<旧>.yaml`、`/sub/<旧>`、`/profile/<旧>.yaml`、规则/TVBox/书源聚合、`/cc/<旧>` 及 `/cc/<旧>/v1/*` → 新 slug 路径；旧地址 404。
  - MCP：`/mcp/s/<旧>`、`/mcp/g/<旧>` → 新 slug；工具名前缀 `<旧成员 slug>__` → `<新成员 slug>__`；客户端必须重新拉取 `tools/list`；Token 凭据不变，仅聚合 Token 的 `tool_scope` 前缀同步重写（非轮换）。
  - 家庭状态页：`/status/<旧>` → `/status/<新>`。
  - 不提供 301/302、别名或双 slug；客户端必须按迁移报告逐条替换地址。
- **运行镜像内迁移 CLI**：`Dockerfile` 运行阶段新增 `scripts/migrate-slug-rerandom.js` 及其 import 闭包（`scripts/lib/` 中 18 个文件），镜像内可直接执行 `node scripts/migrate-slug-rerandom.js --help`（`WORKDIR /app`、`DATA_DIR=/data`）。不复制依赖 devDependencies 的门禁/格式化脚本。
- **生产迁移顺序**（部署角色执行，禁止并发 `--report`/`--apply`）：只读预检并记录 AI 基线 → 构建/推送 2.0.0 镜像 → 用户确认窗口 → 停服并完整备份 `data/`（含 `subdeck.db`、`secret.key`）与 `substore-data/` → `PRAGMA wal_checkpoint(TRUNCATE)` → 新镜像内 `--report` 生成 0600 旧→新清单与 `plan_sha256` → 再次 checkpoint 并确认无 `-wal`/`-shm`、无 0 字节占位/`data/.slug-rerandom-*.tmp-*` 残留 → **用户逐条审阅清单并确认 `plan_sha256`** → `--apply --plan <report.json> --plan-sha256 <sha> --db-kind prod --require-quiet --confirm-production`（另需 `SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1`）→ 启动 2.0.0 → 冒烟与发布后回归。apply 前先用 `--report`/`--dry-run` 核对 `database.kind=prod`（`kind=` 在 apply 完成后才输出），不得把生产库标成 `--db-kind copy` 绕过门禁。
- **AI 配置与密钥**：迁移前后与发布前后比对 `resources.ai_key`、`ai_upstream_keys.key_cipher`、`settings.ai_api_key` 的非空计数/密文哈希/解密成功数，以及 `ai_base_url`/`ai_model` 哈希和 `secret.key` 的 32 字节 SHA256；发布后确认 AI 助手 Key 掩码一致且至少一个生产模型真实上游测试通过。任一项不一致立即停止并按回滚流程处理。
- **回滚**：镜像回滚把 compose `image:` 改回 `docker.example.com/subdeck:1.34.1` 并 `docker compose up -d --wait`；数据回滚必须整库恢复备份的 `data/`（`subdeck.db` + `secret.key` 必须成对）与 `substore-data/`，会丢失备份后写入，需用户单独确认。若迁移已提交，旧版本仍能读取新 slug；若已整库恢复（marker 消失），必须重新 `--report`、重新审阅后才能再次 `--apply`。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 与文档统一为 2.0.0；`/health` 返回 `{"status":"ok","version":"2.0.0"}`，MCP `serverInfo.version` 同步。R3 迁移算法与冻结计划/`plan_sha256` 门禁沿用 P8-R3 最终实现，本版本未改动。

### 1.34.1（2026-11-09）

本版本修复**非对话模型编辑器打开即报 `draft is not defined`** 的前端运行时缺陷：`旧前端脚本 app.js` 的 `renderTypeConfig()` 原先只在 `modelType === 'tts'` 分支内声明 `const draft`，ASR（含生产 `fun-asr`）、embedding、rerank、image、video、moderation 走到函数末尾 `draft[field.key]` 时变量未声明，抛 `ReferenceError`，类型配置区为空、编辑器不可用。1.34.1 只在 chat 早退后按当前 `modelType` 声明一次 `draft`，TTS 分支复用同一变量。**纯前端作用域修复：无 API / 数据库 / 计费 / 迁移 / 公开链接变化，无新增运行时依赖**；TTS 与对话编辑器行为不变。

- **影响范围**：ASR、embedding、rerank、image、video、moderation 六类非对话编辑器；chat 与 TTS 不受影响。
- **回归**：新增真实 Chrome 用例 `test/ai-editor-draft.test.js`（ASR 四字段回显/保存回读/连接测试、其余非对话类型打开与字段渲染、embedding 保存回读与 390px 深浅色、TTS/chat 不回归），并补 `renderTypeConfig` 单一声明静态契约。
- **版本与回滚**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.34.1，`/health` 返回 `{"status":"ok","version":"1.34.1"}`。本版本无数据库 schema/数据变更，回滚只需镜像回 1.34.0。

### 1.34.0（2026-11-09）

本版本把 TTS 资源升级为 **按 New API 模式组织的多 provider 适配层**：一个 TTS 资源在 `typeConfig.provider` 中选择 `openai` / `azure` / `volcengine-v1` / `volcengine-v3` / `minimax`，客户端仍使用 OpenAI 兼容的 `POST /cc/<slug>/v1/audio/speech`。**不新增数据库列、不改公开链接、不新增运行时依赖**。1.34.0 起五 provider 全部走同一条适配链路，不再保留旧 OpenAI 透传、4096 上限、302 音频 URL、旧字段读取或 `volc-tts` 归一分支。

- **统一端点**：TTS 端点类型始终为 `audio-speech`；provider 决定上游路径，客户端入口不变。旧 `volc-tts` 端点类型已停用：保存返回字段级错误，未迁移资源读取时标记「需重新保存」，公开请求返回 502 `tts_resource_needs_resave`，不再归一为 v3。
- **provider 映射**：
  - `openai`：`POST {baseUrl}/v1/audio/speech`，`Authorization: Bearer`；请求体保留客户端字段并补齐 `model`、`voice`、`response_format`。响应必须为音频字节，200 JSON 不再透传。
  - `azure`：`POST {baseUrl}/openai/deployments/{model}/audio/speech?api-version=...`，`api-key` 头（不发 `Authorization`），请求体去掉 `model`；响应同样只接受音频字节。
  - `volcengine-v1`：`POST /api/v1/tts`，Key 为 `appid|access_token`，发送 `Authorization: Bearer;{access_token}`；请求体为 `app` / `user` / `audio{voice_type,encoding,rate}` / `request{text,operation,reqid}`，`opus` 映射 `ogg_opus`，`aac`/`flac` 上游回落 `mp3`。
  - `volcengine-v3`：`POST /api/v3/tts/unidirectional`。`new-console` 只接受单个 Key 并发送 `X-Api-Key`（两段 Key 会 502 配置错误，必须显式切 `legacy`）；`legacy` 发送 `X-Api-App-Id` + `X-Api-Access-Key`。另发 `X-Api-Resource-Id`（默认 `seed-tts-2.0`）与每次请求新生成的 `X-Api-Request-Id`。NDJSON 逐行 base64 解码并按序拼成完整音频，出现结束码 `20000000` 且音频非空才成功。
  - `minimax`：`POST /v1/t2a_v2`，`Authorization: Bearer`，`voice`/`defaultVoice`→`voice_setting.voice_id`，格式/采样率→`audio_setting.format` / `sample_rate`；响应 `data.audio` 只接受 hex 并解码为二进制，返回 http(s) URL 时统一 502（不再 302），且 0 计费。
- **格式矩阵**：openai 支持 `mp3/opus/aac/flac/wav/pcm`；azure 同 openai；火山 v1 支持 `mp3/opus/wav/pcm/aac/flac`（未知回落 mp3）；火山 v3 接受 `mp3/pcm/opus`（`opus` 上游转 `ogg_opus`，`wav/flac/aac` 返回 400）；MiniMax 支持 `mp3/pcm/flac/wav`（`opus/aac` 返回 400）。
- **音色与资源字段**：请求 `voice` 优先，空白时回退 `typeConfig.defaultVoice`；不拉取音色列表、未知音色透传。v3 默认音色为小何 2.0 `zh_female_xiaohe_uranus_bigtts`；2.0 资源下六个 OpenAI 别名回落到默认音色，默认音色明显属于 1.0 时返回 502 且 0 次上游。`sampleRate` 默认 24000，`resourceId` / `authMode` / `protocol` / `cluster` / `apiVersion` 放在高级参数。
- **限额与错误**：所有 provider 统一最多 300 个 Unicode 码点；空/纯空白或 301 码点以上返回 400，且 0 次上游调用。上游超时 120 秒（504）；音频 32MB / 原始响应 48MB / NDJSON 单行 8MB（502）；任何失败都不返回半截音频。失败响应统一为网关 OpenAI 风格 JSON；openai/azure 的 4xx 保留状态码但响应体由网关生成，适配型 provider 的 401/403/404/405/415 映射 502、413/422 映射 400。错误响应不包含 Key、`Authorization`、上游原文或完整地址。
- **计费**：五 provider 均按 `characters` 计费，且只在完整音频成功产出后计费一次；openai/azure 也必须完整缓冲后才计费。失败、超时、空音频、解析失败、配置错误、迁移未完成、客户端提前断开均 0 计费。MiniMax 优先使用 `extra_info.usage_characters`（异常放大按 300 夹取）。预算硬限额仍返回 429。
- **启动迁移**：进程启动时对旧 TTS 资源做一次性、幂等迁移：缺失 `provider` 回填 `openai`；`voices[0]` 非空时写入 `defaultVoice`；删除 `voices/formats/sampleRates/strictVoices/speaker`。迁移只改 `typeConfig`，不新增列；写前用 `VACUUM INTO` 备份 `subdeck.db` 并复制 `secret.key`，备份或完整性校验失败则零写入中止。缺少 Key/地址、`provider` 非法、类型配置损坏、旧 `volc-tts` 端点或含 `speaker` 的资源保留原值并计入 failed，编辑页提示「需重新保存」，公开请求 502 `tts_resource_needs_resave`；非 TTS 资源不受影响。
- **连接测试与试听**：TTS 使用固定短句「你好，这是 Subdeck TTS 试听」（20 个 Unicode 码点）和资源默认音色（请求 `voice` 优先，未保存的表单值也会使用），成功结果显示 HTTP 状态、耗时与音频字节数。管理员测试接口 `POST /api/ai/models/test` 会复用本次上游响应返回 `result.audio`（标准 Base64，无 `data:` 前缀/换行）、`result.audioContentType` 与 `result.audioBytes`；解码后超过 2MiB 仍返回 200 和 `result.audioError.code=tts_test_audio_too_large`（不返回半截 Base64），空音频/解码失败返回 502 + `tts_test_audio_empty` / `tts_test_audio_invalid`。前端「试听」在点击时才解码并创建 Blob URL 播放器，不自动播放、不下载/保存/转存，重测、关闭编辑器、路由离开、`pagehide` 与卸载时移除播放器并 revoke URL。测试与试听不重新合成、不计费，不写用量/审计/版本，不记录音频或 Key。
- **UI**：新建与编辑 TTS 资源显示 provider 五选一、动态字段、默认值与高级折叠；切换 provider 保留手填值，仅替换自动默认值；Key 输入框不回显已保存值且隐藏小眼睛。旧 OpenAI 专用控件（`voices/formats/sampleRates/strictVoices/speaker`、兼容开关）已删除；需重存资源显示固定原因列表与徽标，原值仍可编辑。
- **不兼容变更（旧 → 新）**：无 provider 的旧资源不再按 OpenAI 透传，而是迁移回填 `openai`；OpenAI 301–4096 码点不再放行，统一 300；openai 的 200 JSON 不再透传，非音频一律 502；MiniMax 音频 URL 不再 302，改为 502；客户端断开不再先计费；`volc-tts` 端点不再读取归一；`speaker` 不再作为音色来源；`strictVoices` 与旧音色/格式列表不再读取。
- **配置示例（不含真实 Key）**：
  ```bash
  curl https://<站点>/cc/<slug>/v1/audio/speech \
    -H "authorization: Bearer $SUBDECK_KEY" \
    -H "content-type: application/json" \
    -d '{"model":"seed-tts-2.0","input":"你好","voice":"zh_female_xiaohe_uranus_bigtts","response_format":"mp3"}'
  ```
  火山 v3 资源侧填写接口地址 `https://openspeech.bytedance.com`、API Key、默认音色与高级参数；Key 只加密保存在数据库中，页面仅显示是否已配置。
- **版本与回滚**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.34.0，`/health` 返回 `{"status":"ok","version":"1.34.0"}`。升级会执行一次幂等 TTS `typeConfig` 迁移；迁移前自动生成 `subdeck.db.bak-tts-*` 与对应 `secret.key` 备份。回滚到 1.33.1 镜像时，如需恢复旧字段应使用该备份；仅回滚镜像不保证旧 UI 能继续编辑已迁移资源。`subdeck.db` 与 `secret.key` 仍需一起备份，升级后请**强制刷新页面**。

### 1.33.1（2026-11-09）

本版本修复**新建 AI 模型只能配置单个端点**的问题：新建对话（`chat`）模型时，端点改为与编辑器一致的动态列表，可添加/删除多个端点、逐行校验并一并保存，创建后进入编辑器完整回显。**纯前端修复：无数据库迁移、无 API / 公开链接契约变化、Nginx 不变、无新增运行时依赖**；非对话类型仍固定 1 个端点，已有多端点模型与编辑器行为不变。

- **新建多端点**：新建弹窗新增端点列表 `#new-ai-endpoint-list` 与添加菜单，复用编辑器的端点草稿、重复类型判断、JSON/语义校验与提示口径；提交仍走原 `POST /api/resources`，请求体与编辑器保存一致。
- **校验**：重复类型、非 JSON、path 带协议/缺失、非法类型字符、非对话提交多个端点均由前端行级提示或后端 400 拒绝；仅剩 1 行时删除按钮禁用，上限 16 个端点。
- **测试**：新增真实 HTTP 创建/读取/删除与真实 Chrome 交互用例（`test/ai-endpoints-multi-http.test.js`、`test/ai-model-type-scene-browser.test.js`），并补静态选择器契约。
- **版本**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.33.1，`/health` 返回 `{"status":"ok","version":"1.33.1"}`。升级后请**强制刷新页面**，否则浏览器/CDN 可能继续使用 1.33.0 的旧 `app.js`。回滚到 1.33.0 镜像即可；数据形状未变，回滚不影响已有多端点资源，仅失去新建多端点入口。

### 1.33.0（2026-11-08）

本版本把 AI 网关从「只支持对话模型」扩展为 **8 类模型、7 个网关场景、7 个新入口、6 种计费单位**，并交付按单位计量、预算与报表。**只增列、不回填业务数据、幂等迁移**；旧资源、旧聚合、旧对话入口、旧计费与旧快照保持兼容，旧 chat 资源的计费返回形状不变。

- **模型类型与能力（P0）**：新增 `chat` / `embedding` / `rerank` / `tts` / `asr` / `image` / `video` / `moderation` 与 13 项能力；类型决定端点、默认端点、类型专属配置、计费单位与可加入的聚合场景。资源表增量列 `ai_model_type`、`ai_capabilities`、`ai_type_config`、`ai_limits`，启动时幂等回填 1.32.2 旧资源为 chat / 空能力，失败不阻塞启动。`/v1/models` 与网关信息新增 `model_type`、`capabilities`；聚合新增 `scene`（对话 / 向量 / 重排 / 语音 / 图像 / 视频 / 审核），旧聚合默认 chat。
- **全类型网关（P1）**：新增 `/v1/embeddings`、`/v1/rerank`、`/v1/audio/speech`、`/v1/audio/transcriptions`、`/v1/images/generations`、`/v1/videos`、`/v1/moderations`。非对话入口统一 `POST` + `Authorization: Bearer`，直通上游并保留状态码与响应体；ASR 透传 multipart 原始字节与 boundary，上限 25MB（413 / 415 前置拒绝且不触达上游）；TTS 原样返回二进制与 `content-type` / `content-length`。视频采用三段式：创建成功返回不透明 HMAC ID `sdv1.<payload>.<sig>`，查询与内容下载只接受该 ID，`GET` only（`HEAD` 405 + `Allow: GET, OPTIONS`），单次下载上限 512MB，不建任务表、不落盘媒体；创建成功计费一次，查询/下载不计费，后续失败不退款。跨聚合、被篡改、格式错误、资源移除或停用一律 404。复用既有 401/404/429、SSRF、Key 策略与预算检查；日志、审计、快照不记录媒体字节、声纹或上游 Key。
- **按单位计量与计费（P2）**：新增 `per_unit` 模式（仅非对话），单位 `tokens` / `characters` / `audio_seconds` / `images` / `video_seconds` / `requests`；费用 =（用量 ÷ `unitSize`）× `unitPrice` × 倍率，统一 6 位小数。资源表增量列 `ai_billing_unit` / `ai_billing_unit_size` / `ai_billing_unit_price`，计数表增量列 `characters` / `audio_seconds` / `images` / `video_seconds` / `estimated_requests`。WAV 精确读时长、CBR MP3 按码率估算并标记 `estimated`；无法取得用量时标记 `costUnknown`，未知费用显示「未知」、不计入费用预算，绝不按 0 或猜测值入账；`requests` 单位永远可算。token 预算只对 tokens 计费语义生效，非 token 类型在预算编辑器中隐藏 token 输入但保留已保存限额。表达式新增 `chars`、`audioSeconds`、`images`、`videoSeconds`、`units`、`requests`，旧变量与历史结果不变。统计页新增独立「按单位用量（非对话模型）」四卡与 10 列明细表，原有 Token 表保持 10 列不变。
- **UI**：新建/编辑器支持类型单选、能力多选、类型专属表单、兼容端点过滤与切换确认；非对话计费增加「按单位」面板（单位选择、单位数量、单价、倍率、示例、字段级错误），chat 仍严格保留按量 / 按次 / 表达式三种模式；类型切换时端点、能力、单位随之变化，不兼容项显式提示。资源卡片显示类型徽标，列表支持按类型筛选；聚合按场景过滤模型。覆盖 1440 / 1024 / 721 / 390，721–900 头部规则未改。
- **迁移与回滚**：所有 schema 变更为 `ensureColumn` 增量列，幂等；不修改既有列、不重建表、不迁移业务数据。回滚到 1.32.2 镜像时新列保留但不读取，旧对话网关、计费与公开链接继续可用；非对话入口与按单位计费在旧版本不可用。
- **版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.33.0，`/health` 返回 `{"status":"ok","version":"1.33.0"}`。详细契约见 `docs/ai-model-types.md`。无新增运行时依赖。

### 1.32.2（2026-11-08）

本版本修复 AI 助手页在 **721–900 CSS px**（平板 / 桌面分屏）下的头部断点盲区，**纯 CSS 布局修复：无数据库迁移、无 API / 公开链接契约变化、Nginx 不变、无新增运行时依赖**。

- **AI 助手页 721–900px 头部**：全局 `@media (max-width:900px)` 会把操作区设为整行宽，而纵向头部只在 ≤720px 生效；此前该区间没有 AI 助手页专用规则，标题与说明被压到中文 min-content（逐字竖排）、页面横向溢出，聊天工作区被挤扁。现在在该区间内：标题保底 320px 且单行、说明正常横向换行、三个操作元素按自然宽度右对齐并可在空间不足时整体换行、头部不溢出。规则全部限定在 `.ai-page-head` / `.ai-page-actions` 作用域，全局 900/720 断点与其他页面未改；390px 竖屏与 ≥901px 桌面布局不变。新增 `test/ai-page-head-layout.test.js` 静态契约 + 真实 Chrome 几何回归（721/768/820/900 与 390/1440 对照、删除新增规则可复现缺陷）。
- **升级提示**：请**强制刷新页面**（或清缓存），否则浏览器/CDN 可能继续使用 1.32.1 的旧 `app.css`，仍显示竖排头部。
- **截图中的「网络连接失败」气泡不在本次修复范围**：它是旧页面/发布会话期 `fetch` 失败后持久化在浏览器 localStorage 的会话历史，1.32.1 生产未复现为代码缺陷；重开页面或清空对话即可移除。
- **版本**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、页面版本徽标、`/health` 与 `src/mcp-server.js` 兜底版本统一为 1.32.2。如发布后布局异常，回滚到 1.32.1 镜像即可；无 DB 迁移，数据不受影响。

### 1.32.1（2026-11-08）

本版本是 1.32.0 发布后回归的修复补丁：管理页部署在子路径（生产为 `/deck/`）时，MCP 公开地址被错误拼入管理页挂载前缀，复制后实际 404。**无数据库迁移、无 API/公开链接契约变化、Nginx 不变、无新增运行时依赖。**

- **MCP 公开地址修复**：内置 subdeck 卡的直连地址固定为 `<origin>/mcp/s/subdeck`、别名为 `<origin>/mcp`；外部资源卡为 `<origin>/mcp/s/<slug>`；MCP 聚合卡与详情为 `<origin>/mcp/g/<slug>`；导出弹窗端点地址、编辑器 slug 预览与复制按钮使用同一规则。公开地址一律为「站点根路径 + 公开路径」，**不再包含管理页挂载前缀 `/deck`**；管理页内部路由与 `/deck/api` 仍按原挂载方式工作。`/` 与 `/deck/` 两种管理页挂载结果一致。升级后请**强制刷新页面**，否则浏览器可能继续使用 1.32.0 的旧脚本。
- **回归矩阵口径修正（不改代码）**：停用代理订阅后，公开订阅链接返回 **503** 且正文包含 `All Subscriptions Disabled`（README 已文档化、现有实现一致）；1.32.0 回归矩阵误写为 404，现统一修正为 503。停用后复制链接仍为 400，重新启用后公开链接恢复 200，删除后公开/隐藏链接仍为 404。
- **R3-8 澄清**：资源编辑器是独立路由页 `#/r/<id>`，不是弹窗；「弹窗关闭后焦点回触发按钮」的要求不适用，R3-8 记为 N/A，本版本不新增 Esc 关闭或焦点行为。
- **版本**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、页面版本徽标与 `/health` 统一为 1.32.1。回滚到 1.32.0 镜像即可；无 DB 迁移，数据不受影响，但回滚后 MCP 卡片地址缺陷会重新出现。

### 1.32.0（2026-11-08）

本版本把 MCP 从配置中心升级为「资源层直连 + 聚合层」两级网关，重构 Token、公开地址与工具开关。**1.32.0 重建 MCP 表，旧 MCP 配置与 Token 不迁移**：升级时一次性、幂等地 DROP 并重建 9 张 MCP 表（`mcp_servers`、`mcp_profiles`、`mcp_profile_tools`、`mcp_tool_prefs`、`mcp_tokens`、`mcp_aggregations`、`mcp_aggregation_servers`、`mcp_aggregation_tools`、`mcp_tool_cache`），不读取、不迁移旧 MCP 配置或 Token；非 MCP 表与既有公开链接不受影响。回滚需恢复升级前数据库备份；旧版本不会读取新 MCP 结构。

- **两级端点**：资源层 `/mcp/s/<slug>` 直连单个 MCP；聚合层 `/mcp/g/<slug>` 合并多个成员并以前缀 `<成员slug>__<工具名>` 暴露；`/mcp` 等价于 `/mcp/s/subdeck`。支持 `initialize`、`ping`、`tools/list`、`tools/call`，`tools/list` 每页 100，空聚合返回 `[]`，工具不存在返回 `tool_not_found`，端点停用返回 `endpoint_disabled`，工具开关变更广播 `notifications/tools/list_changed`。内置 `subdeck` 为虚拟 `id=0`，固定锁定、slug 固定、直连固定开启。
- **四传输**：Streamable HTTP、HTTP+SSE、WebSocket（Node 26 原生 `WebSocket`）与 stdio（`spawn`、`shell:false`、newline JSON-RPC、环境变量白名单、`DATA_DIR/mcp-work` 工作目录、超时/输出上限/并发/进程组杀死）。上游 URL 统一 SSRF 校验，重定向逐跳复检；私网地址必须显式 `allowPrivate`。外部资源直连默认关闭。
- **Token 与安全**：Token 绑定端点，使用 SHA-256 哈希、12 位前缀、明文仅创建/轮换时返回一次，支持过期、撤销、轮换；四维限流（IP 120/分钟、端点 300/分钟、Token 默认 60 可配 1–600、网络工具 30/分钟），超限返回 429 + `Retry-After`。工具开关按端点生效；审计记录端点/Token/MCP/工具/参数摘要/结果/耗时，不写 Token、哈希、env/header 值或完整参数。
- **公开地址**：新增 `src/public-url.js`，按「手动配置 → 受信代理 `X-Forwarded-Proto/Host/Prefix` → 请求 Host/TLS → 相对路径」推导；严格校验 Host（含 IPv6 方括号），伪造 `X-Forwarded-Host` 在非受信代理下无效。API 返回 `baseUrl` / `urlSource` / `publicUrlAvailable` / `warning`，数据库不写入绝对地址；设置页标签改为「对外地址（可选）」，未配置不再报 `public_base_url_missing`。
- **API 与兼容**：保留 `/api/mcp/*` 既有能力与别名，新增资源工具/Token、聚合 CRUD/成员/工具/Token/检查、`/api/mcp/public-url` 与按目标导出；旧 `/mcp` JSON-RPC 与 SSE 行为保持，SSE 响应带 `X-Accel-Buffering: no`。
- **UI**：资源层 MCP 移入「资源配置 → MCP」页签，内置 subdeck 固定首张跨整行（只可启停），外部 MCP 以卡片展示直连地址、工具 / Token、健康与启停；MCP 聚合在聚合页的独立 MCP 页签中管理，卡片与详情（`#/aggregates/mcp/<id>`）管理成员、工具、Token 与导出。旧 `#/services/mcp`、`#/services/mcp-aggregations[/<id>]` 不做兼容，按未知路由落到资源配置「全部」；「接入与状态」只保留家庭服务与客户端接入。覆盖加载/空/错误、删除与 slug 变更确认、复制回退、390px 与深色主题；不引入前端框架或运行时依赖。
- **1.31.1 修复合并**：`validate_resource` 未知 kind 返回 `unsupported_kind`；统一 `tool_disabled`；内置工具统计为只读 12 / 可暴露 22 / 当前可用 21。
- **AI 聚合常规策略**：新增 `normal` 切换策略，按客户端请求的 `model` 在聚合内精确匹配同名模型资源（去首尾空白、区分大小写），不跨模型回退；未命中返回协议对应的 404，同名模型存在但当前不可用返回 503，`model` 缺失返回 400。故障转移只在同名模型资源之间进行，`failover=false` 只尝试第一个可用同名资源；`count_tokens` 无可用同名上游时仍返回 200 本地估算。常规策略忽略权重但保留配置，旧编辑器缓存保存会把 `normal` 写回 `weighted`，升级后请强制刷新页面。无数据库迁移；回滚 1.31.x 时未知策略按 `weighted` 运行，配置中的 `normal` 保留。
- **资源配置卡片统一**：规则、AI 模型、订阅清单、通用文件、代理订阅、书源、MCP 外部卡与内置卡套用同一外壳（类型 chip → 标题/公开路径 → 描述 → meta → 类型扩展区 → footer），footer 左侧放启停主状态、右侧依次为类型操作、来源/发布徽标与编辑入口。所有资源页签与「全部」统一 `auto-fill, minmax(290px, 1fr)` 栅格，移除订阅/书源固定高度与固定列数；桌面 3 列、约 900–1199px 2 列、720px 及以下 1 列。列表页冷启动先渲染同尺寸骨架再异步填充数据（「全部」为 6 张资源骨架 + 2 张订阅骨架，书源页为汇总骨架 + 3 张卡片骨架），慢接口不再整页空白。代理订阅的启停与发布状态拆成两个维度：footer 主状态只反映 `enabled`，发布徽标只读地反映独立链接/启用的订阅聚合引用，不再用停用覆盖发布文案。MCP 仍不进入「全部」，侧栏与页签计数不变；TVBox 体检面板仍在卡片外，仅统一视觉。无数据库迁移、无 API/公开链接变化，版本保持 1.32.0；升级后请强制刷新页面以加载新样式。`docs/screenshots/resources.png`、`mobile.png` 已按新卡片外壳重拍。
- **已知限制**：Token 工具范围（P1）未开放；WebSocket 与 stdio 上游兼容性受第三方实现影响；SSE 长连接需生产 Nginx 关闭缓冲并放宽读超时；聚合/资源复制、OPML/raw/CMS 增强仍在 backlog。

### 1.31.0（2026-11-08）

本版本交付 P0：把 Sub-Deck 自身做成内置只读 MCP Server，统一 Tool Registry，新增 7 个通用工具与 TVBox / Legado 领域包，并给网页 AI 增加任务型循环预算。P1/P2（自定义 Profile、异步任务、搜索 Provider 配置页、更多领域包等）不在本版本承诺。

- **D1 Tool Registry**：26 个工具（原 19 + 新 7）由同一份记录驱动 OpenAI schema、MCP schema、处理器、中文名、调用描述与结果摘要；原 `AI_TOOL_SPECS` / `HANDLERS` / `describeToolCall` / `toolLabel` / `summarizeToolResult` 导出签名不变。新增 `src/tool-registry.js`，分类固定 `resource/content/check/subscription/ai/system/admin`，风险固定 `read/network/write`，Scope 固定 `read/write`。
- **D2 内置 MCP（`/mcp`）**：虚拟服务器 `id=0`、固定名称 `subdeck`、固定置顶，不可删除 / 改名 / 改 URL / 改传输方式，只能启停；`settings.mcp_builtin_enabled` 默认开启。`POST /mcp` 原生 JSON-RPC 2.0，支持 `initialize`、`notifications/initialized`、`tools/list`（cursor 分页）、`tools/call`、`ping`，协议版本 `2025-06-18`；`GET /mcp` 为 SSE，工具开关保存后发送 `notifications/tools/list_changed`。单次调用默认 60s、硬上限 180s，超时返回 `timeout`；结果按工具声明截断（默认 20k，`fetch_raw` 64k）。业务错误码：`unauthorized` / `server_disabled` / `tool_disabled` / `tool_not_found` / `invalid_arguments` / `rate_limited` / `invalid_cursor`，HTTP 401/403/429 对应标准 JSON-RPC error。内置端点不提供公开写能力，`propose_*` 与管理写工具永不进入 `tools/list`。
- **D3 Token 与 Profile**：Token 明文形如 `sdk_<8hex>_<48hex>`，只保存 SHA-256 哈希与 12 位前缀，明文仅在创建 / 轮换响应出现一次；默认 90 天，可选永久，支持轮换与撤销。Profile 固定 `readonly` / `builder` / `full` / `admin`（P0 均无写能力，`readonly` 只读本地）；Scope P0 固定 `read`，接口拒绝其他值。鉴权只接受 `Authorization: Bearer`，拒绝 Cookie / 查询参数；限流为每 Token 每分钟（默认 60，可配 1–600）、每 IP 120/分钟、网络工具 30/分钟，超限返回 429 + `Retry-After`。审计记录 `mcp.*`，不写 Token 明文、哈希、Authorization 或工具结果原文。
- **D4 七个通用工具**：`fetch_raw`（SSRF 校验、逐跳重定向、私网拦截、二进制识别、字节截断）、`inspect_page_structure`（轻量 HTML 结构 / 选择器 / 脚本 / API 线索提取）、`web_search`（可插拔 Provider，P0 无内置真实搜索；未配置 Provider 时工具隐藏并返回 `search_unconfigured`）、`read_resource_content`、`validate_resource`、`test_tvbox_site`（type 0 实测、type 1 `unsupported_type`、type 3 `unsupported_spider`）、`test_legado_book_source`（CSS / JSON / 简单正则 / `{{}}`；`@js:` 与 XPath 返回 `unsupported_rule`）。所有联网工具复用 `assertSafeUrl`，错误与响应统一脱敏。
- **D5 领域包**：TVBox 与 Legado 注册为领域包，`validate_resource` 按 kind 分派；未支持类型返回 `unsupported_*`。仓库测试用最小领域包证明“只注册即可扩展”，不改变运行时代码路径。
- **D6 AI 任务预算**：`POST /api/ai/chat` 新增 `task`：`chat`（6 轮 / 12 次 / 170s）、`diagnose`（10 / 20 / 240s）、`generate_source`（16 / 30 / 300s）。未确认代理/前端超时 ≥300s 前，同步请求时间上限统一压到 180s（`generate_source` 仍保留 16 轮 / 30 次）；部署确认后可设置 `ai_proxy_timeout_confirmed=1` 或环境变量 `SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED=1` 放开 300s。工具结果上限按任务为 12k / 20k / 32k，`fetch_raw` 固定 64k。达到轮次、调用或时间上限时返回「已完成 / 未完成 / 建议下一步」，响应新增 `task` 与 `budget`，`steps[]` 新增 `label` / `truncated` / `errorCode`；不假装完成，不做异步任务或轮询。旧模型不支持 tools 时仍回退旧 JSON 协议。
- **D7 MCP 页面**：内置卡片永远置顶，显示名称、内置 / HTTP 徽标、只读 URL、有效工具数、Token 概览与三态状态；支持启停（停用二次确认、Token 保留）、工具配置（7 分类 × 26 工具两级三态、搜索、仅显示已启用、全选 / 全不选 / 恢复默认）、Token 管理（创建 / 轮换 / 撤销、一次性明文、可见工具预览）、导出（Claude Code / CC Switch，内置项第一，`${SUBDECK_MCP_TOKEN}` 占位，未配置 `public_base_url` 时省略内置并 warning，明文导出二次确认）。样式复用现有 CSS 变量，390px 不横向溢出。
- **D8 AI 页面与审计**：AI 助手页新增「问答 / 诊断 / 生成源」任务选择器，发送时携带 `task`；时间线优先显示 Registry 中文名并标记截断 / 失败 / 限流 / 不支持，达到上限显示预算块（已完成 / 未完成 / 建议下一步）。操作日志新增 `mcp.builtin_toggle`、`mcp.tools_update`、`mcp.token_create`、`mcp.token_rotate`、`mcp.token_revoke`、`mcp.call`、`mcp.denied`、`mcp.rate_limited` 中文名与字段映射；Token 只展示名称 / 前缀，不展示明文或哈希。
- **评测基线（AC-37~39）**：新增 `eval/dataset-1.31.0.json`，20 条候选站点（10 视频 + 10 小说），覆盖标准 CMS / 自定义 API / JS 渲染 / 反爬 / 移动端标签，全部标记 `candidate`、基线 `unknown`。`npm run eval:offline` 用进程内 fixture 跑 2 个视频 + 2 个小说链路，不访问外网；`npm run eval:live` 默认不执行，需显式 `--allow-live`，未提供接口的条目标记 `skipped`、不可达标 `unreachable`，均不计入成功率分母。首个基线报告见 `eval/baseline-1.31.0.md`，明确写「首个基线，对比 N/A」；当前 live 未跑、模型级评测 `not_run`、token 为 `n/a`。
- **D9 数据与回滚**：只新增 `mcp_profiles`、`mcp_profile_tools`、`mcp_tool_prefs`、`mcp_tokens` 四张表与 `mcp_builtin_enabled` 设置，全部幂等；不 ALTER 既有表，不写 `mcp_servers` 物理行。既有公开链接、旧 19 工具、外部 MCP 配置与检查 / 导出行为不变。回滚到 1.30.1：`/mcp` 与 `/api/mcp/tools|tokens|profiles|preview` 不再存在，新表与新设置保留但不读取，外部 MCP 与既有公开链接继续可用。
- **V 版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）与 README 统一为 1.31.0，`/health` 返回 `{"status":"ok","version":"1.31.0"}`；需求输入见 `docs/product-mcp-and-ai-tools-1.31.md`（v1.1 需求输入；P0 以 01 为准；P1/P2 不承诺）。
- **已知限制**：`web_search` P0 只有可插拔接口与测试 Mock，未接入真实搜索服务；`fetch_raw` / 领域包只做有限探测，不代表站点长期可用；Legado 轻量规则引擎不支持 `@js:` 与 XPath；SSE 与 300s 长任务依赖部署阶段确认 nginx 代理超时 / 缓冲；公开地址缺失时内置 MCP 不可导出，需在系统设置填写 `public_base_url`；评测集 20 条均为候选（`baseline=unknown`），离线 fixture 只覆盖 4 条合成链路，live 未跑、模型级评测 `not_run`、token 为 `n/a`，缺口详见 `eval/baseline-1.31.0.md`。

### 1.30.1（2026-11-07）

本版本是 1.30.0 发布后回归的收尾补丁：公开状态页新增不可逆的 token 清除、修复 gzip 场景下弱 ETag 条件请求失效，并把设置页与统计页的常驻说明收进统一「?」弹层。

- **A 公开状态页 token 清除**：管理端新增 `POST /api/family/status-page/clear`，原子停用状态页并删除 `family_status_page_token_cipher` 设置；路径 slug、家庭服务、检查历史和其他公开链接不变。清除后旧 `/status/<slug>` 立即 404；重新启用必须生成新 token，旧 token 不会恢复。入口只在已有 token 时出现，二次确认列出 5 条后果并默认聚焦「取消」；提交中锁定弹层，成功 / 失败提示均不展示 token 明文、密文或掩码。仅实际删除 token 时写一条 `family.status_page.clear` 审计（含清理前 slug / enabled / hadToken，不含任何 token 值）；重复清除幂等且不新增审计，密文损坏时仍可清除。已知限制：清除只删除应用数据库中的设置行，SQLite WAL / freelist 与**数据库备份中的旧密文不会随本次清除删除**，需要时请按备份保留策略另行轮换或销毁备份。
- **B 弱 ETag 条件请求**：服务端 `If-None-Match` 改为 RFC 9110 弱比较，接受强 / 弱 `W/"..."`、逗号分隔多值与 `*`；内容变化、鉴权失败、资源停用、错误 token 与未知路径仍优先返回 200 / 404，不会被 304 掩盖。304 保留 ETag、`Cache-Control: no-cache`、CORS 与安全头且无正文，HEAD 同 GET；资源与状态页公开路径均生效。修复位于应用层，不改变 gzip、`/api/*` 与 AI 网关缓存语义，也不需要修改生产 Nginx；若生产 Nginx 移除 ETag 或未开启 `gzip_vary`，仍需单独评估（部署需复核 gzip 仍生效、`Vary: Accept-Encoding` 存在）。回滚 1.30.0 后弱 ETag 条件请求会恢复为 200，公开内容仍可正常读取。
- **C 说明收纳**：新增统一「?」按钮 + 说明弹层（原生 button、`aria-haspopup/expanded/controls`、Esc / 遮罩 / 关闭按钮 / 再次点击可关、焦点进入并返回触发按钮、390px 底部抽屉、深浅色）。设置页「订阅引擎」「公开地址」「版本历史」「备案信息」「中国法定节假日」的常驻描述移入说明层；订阅引擎同时修复进入设置页后一直停在「检查中」的问题，现在会读取 overview 并更新已就绪 / 未就绪 / 未配置 / 连接失败状态，保留重新检查与管理订阅入口。统计页 AI 消耗的公式与 6 条口径移入「Token 口径说明」，五张卡片数值、单位、时间范围与「5 项合计 = Token 总量」继续常驻。状态、错误、安全警告、字段约束与空态引导一律不收纳；资源列表页已有的可展开说明保持原样。
- **V 版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）与 README 统一为 1.30.1，`/health` 返回 `{"status":"ok","version":"1.30.1"}`；无 schema 变更、无新增运行时依赖。

### 1.30.0（2026-11-07）

本版本一次交付 15 组能力，并追加 1 组「AI 消耗 token 分类统计」：节假日接口化（H）、资源列表加载失败（L1）、统计与日志页 901–1100px 头部（L2）、书源体检 CSV 导出（D3）、TVBox / 直播源体检与 EPG / 台标模板（D4）、ntfy / Bark / Gotify 通知渠道（D5）、设备接入向导与客户端状态（D7）、AI 网关预算 / 限额 / 上游多 key（D8）、MCP 服务器配置中心（D9）、RSS / 播客 OPML（D10）、家庭服务入口与只读状态页（D11）、规则格式多生态输出（D12）、整包 mihomo / Nikki 配置（D1）、真实设备复测（L3，测试项）、版本、README、迁移与回滚（V）。全部新能力默认不改变 1.29.1 的既有公开链接、响应字段与计费行为。

- **H 节假日接口化（用户点名项）**：表达式计费的 `holiday` / `workday` 不再只依赖内置表。主源为 holiday-cn 静态 JSON（jsDelivr，失败回退 `raw.githubusercontent.com`），备用源 timor.tech；仅 HTTPS、固定 host 白名单、10 秒超时、1 MB 上限、最多 3 次重定向并逐跳 SSRF 校验。按年写入新增的 `holiday_cache`，`holiday_fetch_state` 记录来源、最近成功 / 失败、错误码与重试时间；默认 24 小时内不重复拉取（可在设置页调为 6–168 小时），支持手动刷新（60 秒内第二次 429、并发 409）与清除缓存。优先级为「手动 JSON 覆盖 → 远程缓存（新鲜或过期）→ 内置 2026–2027 → 周一至周五」；跨年冲突年份整体作废。求值、保存、预览、统计与 AI 请求只读本地缓存，外部接口故障不会导致请求失败；错误只记录错误码与 host，不写响应原文。默认开启远程拉取；关闭后行为与 1.29.1 完全一致。启动后 5 秒做首次检查、之后每 60 秒 tick；`SUB_DECK_HOLIDAY_SCHEDULER=0` 可关闭定时刷新（手动刷新仍可用）。
- **L1 资源列表加载失败**：资源、设置、聚合三个分区独立加载，任一失败只在对应分区显示错误条与「重试」，不清空已成功数据、不再显示误导性的空态；401 统一跳登录。仅失败路径变化，正常加载行为与 1.29.1 一致。
- **L2 统计与日志 901–1100px**：仅新增该区间的日志页头部覆盖样式，标题不换行、操作区不溢出、标签可换行；900px 与 1101px 既有布局不变。
- **D3 书源体检 CSV 导出**：体检详情弹窗新增导出，`GET /api/book-source-checks/runs/:id/export` 按当前状态 / 合集 / 搜索筛选生成 CSV；UTF-8 BOM、RFC 4180 转义、`= + - @` 前缀防公式注入；只含合集、书源名、host、三态、原因码、HTTP 状态、耗时与最近检查时间，不含完整 URL、query、Cookie、Authorization 或请求头；空结果 409 `export_empty`，批次不存在 404 `run_not_found`，响应 `no-store`。已知限制：导出只是网络层结果，需人工确认后再清理书源。
- **D4 TVBox / 直播源体检 + EPG / 台标模板**：手动发起体检，解析 M3U / TXT 直播列表并受限探测 TVBox 源与直播地址，记录可用性、失败类别与耗时；结果、频道缓存与历史写入新增的 `tvbox_check_runs`、`tvbox_checks`、`tvbox_live_channels`。自动体检默认关闭，频道抽检默认关闭；单次最多 50 个资源、5 分钟预算、并发 4、同域 1 次/秒、单请求 10 秒 / 2 MB / 5 跳，可取消。资源新增 `tvbox_epg_template` / `tvbox_logo_template` 两个模板列，只补全空的 `epg` / `logo`；未配置模板时 `/tvbox/<slug>.json` 与 1.29.1 逐字节一致。已知限制：只做有限探测，不代理视频流、不自动删除失效源；多仓索引不应用模板、不递归体检子仓；直播源生命周期短，结果仅代表检查时点。
- **D5 ntfy / Bark / Gotify**：在既有飞书 / PushPlus / Webhook 之外新增三种渠道，复用 AES-256-GCM 加密、掩码、事件订阅、10 分钟去重、1s / 4s 重试与 SSRF 防护。ntfy 使用 `POST {server}/{topic}` + Bearer，Bark 使用 `POST {server}/{key}` + JSON，Gotify 使用 `POST {server}/message?token=` + JSON；自建地址默认阻断本机 / 内网，只有显式允许才放行。未配置即不生效，旧三渠道行为不变。已知限制：未向真实 Bark / Gotify 服务端验证差异；自动化测试使用本地假服务器，不产生真实推送。
- **D8 AI 网关预算 / 限额 / 上游多 key**：按聚合或模型配置日 / 月预算、软阈值（默认 80%）与硬限额动作（`reject` 默认 / `warn`），日 / 月窗口固定 Asia/Shanghai；达到硬限额返回 429 并带 `Retry-After`（≤86400）与 `resetAt`，不先请求上游。全部预算默认关闭，只有显式配置后才生效；设置页「AI 预算执行」全局开关默认开启，仅控制已配置预算是否拦截。每模型可配置 1–10 个上游 key（原 `ai_key` 为默认 key），支持轮换 / 首个生效、401/403 冷却 300 秒、429 冷却 30 秒、5xx / 超时冷却 15 秒；key 加密保存，列表只返回掩码。新增 `ai_upstream_keys`、`ai_usage_counters` 表与 `resources.ai_budget` / `ai_key_strategy` 列。未配置预算或额外 key 时无 429、无新响应头，行为与 1.29.1 一致。已知限制：费用为按当前计费模式的估算，不做上游账单对账；并发下允许少量超出，崩溃可能丢失最后数秒计数；默认 key 冷却保存在进程内存，重启后重置；入站鉴权与访问密钥完全不变。
- **D1 整包 mihomo / Nikki 配置**：聚合新增第六种类型「整包配置」，把代理订阅、规则集与策略组组合为完整 YAML，发布为 `/profile/<slug>.yaml`，强制访问密钥（缺失 / 错误 / 停用一律 404），支持 ETag / 304、CORS、HEAD；全部成员不可用时返回 409 `profile_no_members`，不会生成空配置。默认模板 `PROXY(select) / AUTO(url-test) / DIRECT / REJECT`；只输出白名单设置（mixed-port、allow-lan、mode、log-level、ipv6、unified-delay、tcp-concurrent），不输出 external-controller / dns / tun / script；组引用做 DFS 环检测。新增 `aggregate_versions` 表记录整包配置版本，支持列表、diff 与恢复，恢复保留 slug / 名称 / 访问密钥 / 启停状态。既有 `/rules/...`、`/sub/...` 等路径与旧聚合完全不变。已知限制：订阅名称不存在时按「已停用」跳过；版本 diff 只比较配置快照，不比较生成后的 YAML 字节；预览使用掩码，复制 / 下载使用已保存内容。
- **D12 规则多生态输出**：在 mihomo / Clash 规则基础上新增公开 `GET/HEAD /rules/proxy/<slug>.sing-box.json` 与 `/rules/proxy/<slug>.adguard.txt`，资源与规则聚合均可使用，沿用原访问密钥、ETag / 304、CORS 与 `Cache-Control: no-cache`；旧 `.list` 文本 / YAML 输出逐字节不变。转换矩阵：sing-box 支持 domain / suffix / keyword / regex / ip_cidr / source_ip_cidr / port / source_port，AdGuard 只输出 DOMAIN / DOMAIN-SUFFIX 域名规则（默认 REJECT）；GEOIP、GEOSITE、RULE-SET、MATCH、PROCESS-*、逻辑规则等显式跳过并在登录态预览中给出原因。`GET /api/rule-formats/preview` 提供转换 / 跳过统计。已知限制：语义不完全等价，跳过项不会猜测转换；mihomo YAML 只提供预览 / 复制 / 下载，不单独提供公开链接。
- **D11 家庭服务入口与只读状态页**：管理 NAS、路由、PVE 等服务入口并做只读 HTTP 探测；URL 加密保存，接口只返回 host。探测固定 GET、5 秒截止、不发送 Cookie / Authorization / 自定义头、不自动跟随重定向（最多 3 跳且逐跳复检）、响应体最多 64 KB；默认阻断本机 / RFC1918 / link-local / CGNAT，云元数据地址即使开启「允许内网」也始终阻断。新增 `family_services` 与 `family_service_checks` 表；全局探测开关默认开启，每服务 60–3600 秒（默认 300 秒），历史保留 100 条 / 30 天。公开状态页默认关闭，开启后强制 token，`/status/<slug>` 为服务端渲染 HTML，只含名称、分组、状态、最近检查与耗时，不含 URL / host / IP / HTTP 状态码 / 脚本，并带 CSP、`no-referrer`、`noindex`。已知限制：允许内网的服务由用户显式选择；DNS 预校验与 fetch 解析之间仍有理论上的 rebinding 窗口；状态页不自动刷新。
- **D7 设备接入向导与客户端状态**：资源与聚合卡新增「接入」入口，按 mihomo / sing-box / TVBox / Legado / Claude Code / OPML 展示接入步骤、公开路径与掩码片段；复制完整链接 / token / 片段走一次性 `POST /api/clients/guide/copy`（`no-store`），完整值不进入页面 DOM、`data-*`、前端存储或 console。客户端状态只读既有访问日志，按 UA 家族汇总 7 / 30 天的请求数、最近时间与最近状态，不输出 IP、完整 UA 或 target 名称；显示名保存在 `client_labels` 设置，最多 20 条。已知限制：UA 识别是启发式规则；401/403 也显示为「最近拉取失败」；同一 UA 家族的多台设备合并展示；复制依赖浏览器剪贴板权限与 HTTPS。
- **D9 MCP 服务器配置中心**：管理 MCP server（stdio / http / sse / ws）的名称、命令 / URL、env 与 header，整体加密保存，列表只返回键名与数量；健康检查仅支持 http / sse / ws，5 秒总超时、64 KB、最多 3 跳、默认阻断内网、无自定义 header，stdio 直接 400 且不启动进程。导出支持 Claude Code / CC Switch 两种格式，默认输出 `${SUB_DECK_MCP_<SERVER>_<KEY>}` 占位符与变量清单，明文导出必须显式 `confirm=1` 且响应 `no-store`。新增 `mcp_servers` 表与 `/api/mcp/*` 接口；无公开端点。已知限制：健康检查为手动触发；`ws` 只用 HTTP GET 探测，不等价于完整 WebSocket 握手；明文复制到系统剪贴板后的去向无法由应用控制。
- **D10 RSS / 播客 OPML**：新增资源类型「订阅清单」（`opml`），结构化维护标题、feed、分类与 `xmlUrl` / `htmlUrl`，发布为 `/opml/<slug>.xml`（OPML 2.0，可选访问密钥，ETag / 304、HEAD、CORS）。标题 1–100、最多 500 个 feed、按 `xmlUrl` 去重并给出 warning；XML 转义并剔除非法控制字符。新建允许空清单，已有清单保存为空返回 400，避免公开永久空地址。资源创建 / 保存 / 恢复纳入版本历史。已知限制：不抓取 feed、不代理音频、不做每日摘要；客户端能否读取由用户自行验证；损坏内容公开为合法空 OPML。
- **L3 真实设备复测（测试项，无新界面）**：测试阶段需在 iPhone Safari（390px）、iPad Safari（820px）与 macOS Safari（1440px）对照 Android Chrome / 桌面 Chrome，覆盖新增页面与弹窗的主路径、空 / 错误态、深 / 浅色、复制 / 下载与 390px ≥44px；无法获得真实设备时必须如实标注「未覆盖真实 iOS/iPad/Safari」及模拟范围，不得声称通过。研发阶段仅完成静态契约与 API 测试，真机结论由测试角色给出。
- **V 版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）与 README 统一为 1.30.0，`/health` 返回 `{"status":"ok","version":"1.30.0"}`；本小节逐项说明能力、默认值、风险与回滚。
- **界面与入口变化**：侧栏由 5 项变为 6 项，新增「接入与状态」（`#/services`，含家庭服务 / MCP / 客户端接入三个 tab）；资源主筛选由 7 个变为 8 个（新增「订阅清单」），聚合类型由 5 种变为 6 种（新增「整包配置」，独立编辑器 `#/profile/<id>`）；设置页新增节假日数据与 AI 预算执行面板，统计页 AI tab 新增预算用量卡片与节假日数据行；TVBox 筛选页新增体检面板，书源体检详情新增 CSV 导出；通知渠道新增三种类型；规则编辑器新增「更多格式」入口。既有页面、快捷键与 390px 布局不变。
- **数据和升级**：新增表 `holiday_cache`、`holiday_fetch_state`、`tvbox_check_runs`、`tvbox_checks`、`tvbox_live_channels`、`ai_upstream_keys`、`ai_usage_counters`、`aggregate_versions`、`family_services`、`family_service_checks`、`mcp_servers`，均为 `CREATE TABLE IF NOT EXISTS`；`resources` 通过幂等 `ALTER TABLE` 新增 `ai_budget`、`ai_key_strategy`、`tvbox_epg_template`、`tvbox_logo_template`，资源类型新增 `opml`（无列变更）。空库初始化与 1.29.1 旧库升级都会自动创建，重复启动无副作用；旧行按默认值补齐（预算未配置、模板为空、key 策略 rotate），既有资源、聚合、通知渠道、体检记录与访问密钥不需要重新填写。升级前请备份 `data/`（含 `secret.key`）与 `substore-data/`：家庭服务 URL、MCP 配置与 AI 上游 key 都依赖 `secret.key`。
- **回滚到 1.29.1**：重新部署 `docker.example.com/subdeck:1.29.1` 即可，新表 / 新列保留但旧代码不读取，不删除任何数据。回滚后失效项：`/profile/*`、`/opml/*`、`/status/*`、`/rules/proxy/*.sing-box.json`、`/rules/proxy/*.adguard.txt` 返回 404；D8 预算 / 限额不执行（已配置预算与计数保留）；节假日回退为内置 2026–2027 + 手动覆盖；D4 体检结果与 EPG / 台标模板不读取，TVBox 公开输出恢复旧行为；D5 新渠道显示为「旧类型（已下线）」，可删除，历史发送记录保留；profile / OPML / MCP / family 数据保留但不读取。既有公开链接、旧聚合、旧通知渠道与旧 AI 请求继续可用。
- **已知限制（汇总）**：所有探测（D4 / D11 / D9 / 书源 / 订阅体检）都只代表检查时点，不代表客户端实际可用；外部站点限流、CDN 变化与 DNS rebinding 窗口仍可能导致误判；D3 导出与 D4 结果都只含网络层信息，需人工确认；D8 费用是估算且并发允许少量超出；D1 版本 diff 不比较生成后的 YAML；D7 UA 识别为启发式；D9 明文导出依赖剪贴板；D10 不抓取 feed；L3 真机结论由测试角色补充；统计页 Token 总量是规模统计，不代表费用，不同 token 类型单价不同，费用以总预估费用为准；本轮未更新 `docs/screenshots/` 中的界面截图。

- **旧 hash 地址彻底废弃**：`#/subscriptions/checks`、`#/substore`、`#/collections`、`#/booksources/checks` 不再兼容、不再提示、不再重定向。直接打开、刷新、站内切换或浏览器后退回到这些地址时，按未知路由兜底落到 `#/`（全部资源），不出现 toast、弹窗、滚动定位、焦点跳转或 console 提示。请统一使用规范地址：代理订阅 `#/subscriptions`，书源 `#/booksources`。
- **影响范围**：仅调整前端路由、相关测试与文档。公开资源链接（`/sub/...`、`/booksource/...`、`/tvbox/...`、`/rules/...` 等）、API、数据库、schema 与既有数据均不变，无需迁移。旧书签会落到全部资源列表，这是预期变化。
- **回滚**：本版本无数据与公开链接变更；如需回滚，重新部署 `docker.example.com/subdeck:1.29.0` 即可，无数据恢复动作。

### 1.29.0（2026-11-07）

- **AI 模型鉴权方式收敛**：AI 模型编辑器只保留「自动」与「上游不需要鉴权」两种鉴权方式；旧值 `x-api-key` / `bearer`、空值和未知值在保存、读取与版本恢复时静默归一为「自动」，`none` 保持，历史审计与版本记录仍按原值展示。网关出站按实际端点协议发送鉴权头：Anthropic 端点用 `x-api-key`，OpenAI 系端点用 `Authorization: Bearer`；选择「上游不需要鉴权」时不发送任何鉴权头。无 schema 变更、无数据迁移；过去依赖显式 `bearer` / `x-api-key` 覆盖协议默认行为的特殊上游归一后可能 401，公开网关的入站鉴权方式不变。
- **统计与日志页 721–900px 头部布局**：721 / 768 / 820 / 900px 下标题单行完整显示、说明正常横向换行，日志设置与刷新按钮保持自然宽度，5 个标签不溢出；≤720px（含 390px）保持纵向头部且两按钮等宽；深 / 浅色一致。仅调整本页 721–900px 区间，901–1100px 与其他页面的头部行为不变。
- **资源配置筛选返回与筛选链接**：10 个筛选态各有唯一 URL（`#/`、`#/rules`、`#/rules/proxy|replace|toc`、`#/tvbox`、`#/booksources`、`#/ai-models`、`#/subscriptions`、`#/generic`）；从筛选列表进入编辑器后，页面内返回回到进入前的筛选；刷新、直接打开与浏览器后退行为一致；旧 hash 归一化在 1.29.0 保留（已于 1.29.1 移除，旧地址不再兼容），搜索词不进入 URL。编辑器来源仅保存在当前页面内存，刷新或直接打开编辑器时按资源类型兜底；401 登录后不恢复原筛选；资源列表加载失败仍只显示空态、无错误提示与重试（既有缺口，未随本次修复）。
- **书源体检详情弹窗摘要条**：820px 平板宽度下四个状态摘要紧凑显示（约 34px 高），概览卡不再占满弹窗，列表首行打开即可见；390px 摘要为 2×2；加载、空、首次错误与刷新失败四态布局正常；深 / 浅色一致。480–639px 仅抽查，未在真实 iPad / Safari 复测（以 Chrome 820×1180 模拟），「全部合集」范围使用同一弹窗模板。
- **AI 模型三种计费方式**：AI 模型计费支持「按量 / 按次 / 表达式」三选一，新增 `ai.pricing.mode`（`usage` / `per_request` / `expression`，默认 `usage`）与 `ai.pricing.expression`（默认空，trim 后最多 2,000 个 Unicode 字符）。按量沿用 1.27 公式，并按 `max(0, input_tokens - cache_read_tokens)` 修正 OpenAI / Responses 的计费输入（Anthropic 保持原始输入，缓存读取只计一次）；按次为 `计费请求数 × 每次请求价格`，不叠加 token 费、不加请求附加费、不乘倍率；表达式按每条请求的 token、北京时间与节假日数据求值，结果单位元/次，逐条相加，不再叠加其他费用。切换模式只改显隐，四类价格、请求价、倍率与表达式均保留；保存只提交当前模式字段，未提交字段由服务端保留。表达式使用手写词法/语法分析器和白名单求值，不支持属性访问、下标、函数定义、赋值、注释、反引号、转义、科学计数法或任意代码执行；非法表达式返回 400，并带字段、中文消息、`index` / `length`。新增 `POST /api/ai/pricing/preview` 供编辑器试算，使用与保存、统计相同的解析与求值逻辑，不保存、不影响统计、不写审计。设置页新增「AI 计费 → 中国法定节假日」，内置 2026–2027 年放假与调休表，可按年份用 64 KB 以内 JSON 覆盖 2000–2100 年；`holiday` / `workday` 固定按 Asia/Shanghai（UTC+8）判定，未知年份按非节假日、周一至周五处理。AI 消耗总计增加 `costStatus` / `costPartial` / `holidayDataMissingYears`，渠道行返回 `billingMode`、`billableInputTokens`、`cacheReadTokens`、`cacheWriteTokens`、`costStatus`、`costEvaluatedRequests`、`costTotalRequests`、`expressionErrorRequests`；表达式费用最多逐渠道求值最近 50,000 条或 1,500 ms（可由环境变量调整），超限返回部分估算并提示。资源列表徽标改为「按量计费 / 按次计费 / 表达式计费」，版本 diff 与审计新增「计费方式」「计费表达式」，旧版本恢复时提示表达式计费不可用。
- **AI 消耗 token 分类统计（追加）**：AI 消耗页把 token 拆为「Token 总量 / 输入（非缓存）/ 输出 / 缓存读取 / 缓存写入」五张卡片；总量 = 四项之和；Anthropic 的 input 不含缓存，OpenAI 原始输入含缓存命中、展示时已扣除；历史未采集缓存按 0；趋势与渠道·模型明细同口径；仅展示，不改变计费与 D8 预算计数。
- **数据和升级**：`resources` 表通过幂等 `ALTER TABLE` 新增 `ai_billing_mode`（`TEXT NOT NULL DEFAULT 'usage'`）与 `ai_billing_expression`（`TEXT NOT NULL DEFAULT ''`），旧资源计费方式按量、表达式为空，计费状态与原有 token 价格不变，不要求重新填写。节假日覆盖数据保存在既有 settings 表，无需新增表。回滚旧版本时新列与覆盖数据保留但不读取，旧代码统一按原按量公式回算，按次与表达式模式不生效（重新升级即可恢复）。本次无新增运行时依赖、前端框架或常驻服务。
- **已知限制**：三种 AI 计费方式都是按当前配置回算的预估，不写回访问日志，也不代表上游账单，历史请求会随当前价格、倍率、模式与表达式变化而重算；内置法定节假日仅覆盖 2026–2027 年，后续年份需管理员在设置页通过 JSON 覆盖，程序不会自动更新国务院办公厅通知；表达式计费单渠道最多逐条求值最近 50,000 条 / 1,500 ms，超限标「部分估算」，金额只是已求值部分的下限；OpenAI / Responses 的缓存计费修正会使历史费用估算下降；统计与日志页未调整 901–1100px；资源配置列表加载失败仍只显示空态（无错误提示 / 重试）；体检详情弹窗与 AI 编辑器、统计页未在真实 iOS / Android 或 iPad / Safari 复测，平板宽度以 Chrome 模拟验收。

### 1.27.0（2026-11-06）

- **AI 聚合权重策略与模型配置界面**：切换策略只保留「权重」（`weighted`）与「首个生效」（`first`），删除「随机切换」「轮询」入口；旧数据读取时静默归一化为权重，旧审计记录仍按原文显示旧枚举。升级后不再维护跨请求轮询游标，`round_robin` 不再严格轮流分配，而是按等权概率抽样。每个已选模型可设置 1–100 的整数权重（默认 10，不必合计 100），运行时在候选池内按权重归一化并做不放回抽样；停用 / 缺密钥模型不进入候选池，冷却池在可用池耗尽后按权重接管；列表顺序只决定展示与「首个生效」起点，不改变权重概率。写入接受旧枚举与未知值并归一化为权重且返回 warning，不再以 400 拒绝；`config.modelWeights` 只为已选模型保留，非法 / 越界值按 10 处理。重命名且不传 config 时保留原有模型、策略、故障转移与权重。`/cc/<slug>` 信息与预览增加每个模型的有效权重，`/v1/models` 结构不变；`count_tokens` 独立抽样，不保证与消息请求命中同一上游。管理端编辑器改为「下拉添加 + 已选列表」，列表同时承载顺序、协议、状态、权重与移除，390px 可用；操作审计按模型名记录权重变化。回滚旧版本后旧代码会把 `weighted` 当未知策略回退为随机并忽略 `modelWeights`，聚合仍可访问，但旧代码再次保存会丢失权重。本次无表结构变更、无新增运行时依赖。
- **配置版本历史**：规则、TVBox 源、书源合集、AI 模型与通用文件五类资源编辑器新增「历史」入口，可查看版本列表（分页 / 加载更多、来源、操作者、大小、摘要、当前标记）、任意两个版本的旧 → 新 diff、以及一键恢复。聚合配置、代理订阅、设置与通知渠道不记录版本，也没有入口。
- **触发口径**：创建资源生成 v1；手动保存、AI 面板直接保存、来源同步（含手动「更新来源」）内容实际变化时生成新版本；仅修改名称、slug、描述、启停、访问密钥、来源链接、自动更新设置、interval 或仅更换 AI Key 不生成版本。恢复会写回目标版本内容并生成 `source=restore` 的新版本，不修改名称、启停、访问密钥、来源链接与当前 AI Key。
- **安全与脱敏**：版本 payload 只包含内容与 AI 连接配置，整体使用 `data/secret.key` 的 AES-256-GCM 加密落库；资源级 AI Key、访问密钥与来源链接（`sourceUrl`）不进入 payload。书源内容中的 `header` / `headers`、`authorization`、`cookie`、`token`、`api_key`、`source_url` 等敏感值可在加密 payload 中保存以便完整恢复，但列表、摘要、diff、恢复响应、错误与日志只返回键名与 `••••`，不返回明文或密文。恢复响应只含 `resourceId`、`revision`、`updatedAt`、版本元数据与 `warnings[]`，编辑器通过现有资源接口刷新。
- **保留策略**：默认每个资源保留 50 个版本 / 180 天，可在「设置 → 版本历史」调整为 10–200 个、30–365 天；数量或天数先到者从最旧删除，每个资源始终保留最新 1 个。非法值返回 400 `invalid_retention` 且不改变原设置。版本创建后、启动时、每 24 小时以及保存保留设置后自动清理，每批最多 500 条；清理不修改当前内容、公开链接或访问密钥。删除资源会级联删除其版本历史。
- **AI 网关批量报错通知**：新增 `ai_gateway_error_burst` 事件（页面显示「AI 网关批量报错」），复用飞书 / PushPlus / Webhook 渠道与通知记录。按「聚合 + 客户端请求模型」滑动窗口统计最近 10 分钟的最终失败请求，达到 5 次触发；成功请求不会清零，窗口内后续失败继续累计。每个分组的事件级冷却为 30 分钟（显式传给既有事件状态表），渠道级 10 分钟去重继续生效。只统计最终失败的客户端请求：最终 ≥500、429、上游 400/422（`detail.error`）、流式开始后的中途错误，以及被映射为 502 的上游 401/403/404；不含本地 4xx（400/401/403/404/405/413）、499、未取得状态码（0）、`count_tokens` 本地回退、故障转移或重试后成功的请求、`GET /v1/models`、聚合信息页与 OPTIONS。正文固定为聚合名、模型名、窗口、失败次数、错误类别计数、最近客户端 / 上游状态码与可选的网关请求 ID；不含异常详情、上游 URL / host、请求体、提示词、token、上游原始响应、IP 或 UA。聚合名与模型名会去除控制字符、把换行折叠为空格、压缩空白并截断（名称 60 字、标题 100 字、正文 1000 字）。计数只保存在进程内存并有上限，重启后清零；30 分钟冷却持久化，重启后仍生效；没有渠道订阅时既不发送也不占用冷却。v1 不发送恢复通知，失败口径不会写回访问日志或 AI 计费。新事件不会自动追加到已有渠道，需在通知渠道编辑页手动勾选；新建渠道或不传 `events` 的 API 调用默认订阅全部四个事件，已有渠道的 `events` 原样保留。
- **书源合集与体检合并、代理订阅紧凑网格**：资源配置 → 书源改为单入口单视图，书源合集以 3 / 2 / 1 列卡片展示，单条书源不再单独成卡；汇总条提供全部体检、体检详情、历史与设置，体检明细在 1080px 弹窗内按「本合集 / 全部合集」范围、状态筛选、搜索与分页查看，单条 HTTP / 耗时 / 最近 10 次用表格行内展开，历史与设置是同一弹窗的同层视图。`#/booksources/checks` 会归一为 `#/booksources` 并提示一次（该归一与提示已于 1.29.1 移除），通知设置里的「书源体检设置」直接打开设置视图；体检算法、API 路径与字段、schema、限频、公开链接和既有数据均不变。代理订阅列表恢复 3 / 2 / 1 列紧凑网格，卡面保留健康结论、host、TTFB / HTTP、流量、到期、阈值、失败类别与配置变更提示，完整建议、最近 10 次、阈值原因以及删除 / 编辑 / 链接 / 立即体检进入详情抽屉；空态、骨架与错误条跨满整行，390px 下主操作不小于 44px。
- **代理订阅按客户端格式复制**：代理订阅卡片的链接按钮恢复「先选客户端格式，再复制对应链接」。格式列表复用 `GET /api/aggregates` 的 `formats`（13 种客户端目标 + 「通用订阅」，顺序不变），mihomo 标注「默认」，每行只有「复制链接」，不恢复预览。打开弹窗不请求 `/link`，点击某个格式时才调用 `POST /api/substore/subscriptions/:name/link`，可带可选 `target` 与 `includeUnsupportedProxy`、`prettyYaml`、`noFlow`；服务端用现有格式白名单与别名解析并输出规范 id，mihomo 使用 `/sub/<slug>.yaml`，其他格式使用 `/sub/<slug>?target=<规范 id>`，选项按固定顺序追加。访问密钥由服务端 `encodeURIComponent` 后追加，完整链接只在登录态响应返回并写入系统剪贴板，不进入页面 DOM / `title` / `data-*` / console / 前端存储 / 审计日志 / 访问日志；未识别 `target` 返回 400 且不创建或修改隐藏链接。无 body 的旧调用继续返回默认 mihomo 链接，公开 `/sub` 路由、ETag / 304 与访问密钥校验行为不变。
- **AI 模型按请求计费**：AI 模型计费新增「每次请求价格」（元 / 次），与输入、输出、缓存写入、缓存读取四项 token 价格及统一倍率并存，默认 0；API 主入参 `ai.pricing.requestPrice`，兼容 `ai.pricing.request` 与平铺 `ai.requestPrice` / `ai.request`，读回 `ai.pricing.request`，更新未提交时保留旧值、显式空白按 0，非法值返回带字段名的 400。预估费用改为 `((输入 tokens × 输入价格 + 输出 tokens × 输出价格 + 缓存写入 tokens × 缓存写入价格 + 缓存读取 tokens × 缓存读取价格) / 1000000 + 计费请求数 × 每次请求价格) × 倍率`。计费请求只统计 `POST` 且最终 2xx 的 `/v1/messages`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`，排除 `count_tokens`、流式中途错误、499、非 2xx 与 `GET` 信息接口；统计接口返回总计与渠道级 `billableRequests`，未配置价格、未归属渠道与已删除资源的原口径不变。版本 payload、资源复制与操作审计同步包含请求价格，审计标签为「每次请求价格」；历史请求仍按当前价格回算，估算不是账单，公开响应不泄露价格字段。
- **操作日志字段级变更明细**：资源、聚合、代理订阅与通知渠道的创建 / 更新 / 删除 / 启停 / 复制 / 导入 / 恢复 / 同步，以及设置、账号、凭据等配置写操作，统一记录结构化为 `{v:1, summary, snapshot?, changes, content?, truncated, omitted?}` 的安全明细；登录、AI 聊天、体检、通知测试、订阅链接生成等动作仍记录原有状态摘要，详情列展示摘要，整行可点击或用 Enter / Space 打开右侧抽屉，逐字段展示旧值 → 新值、成员增删、密钥状态与正文摘要；旧版 `detailText` 日志继续按原摘要展示。资源更新对比真实旧值与新值，创建 / 删除 / 复制 / 导入 / 恢复 / 同步记录快照与版本号，正文只记字节数、哈希、版本与变更字段；AI Key 只记「已设置 / 已更新 / 已清除」，书源 header 只记键名与是否变化；聚合只记白名单配置与成员数量 / 名称；代理订阅来源只记 host，UA、订阅信息与访问密钥只记状态；通知目标只记协议、host 与 `/****`，请求头 / 签名密钥只记状态；设置记录安全字段旧值，URL 去除 userinfo、查询串与片段，疑似 token 路径段打码；账号只记用户名变化，密码只记「已更新」。明细含密钥、密码、完整 URL、请求头、正文原文时不会写入日志；超过 8000 字符时按安全字段优先级裁剪并保证 JSON 合法，`truncated` / `omitted` 说明裁剪情况。操作日志搜索可直接命中新明细中的安全字段，不新增索引；审计写入失败不影响业务保存。本次无表结构变更、无新增运行时依赖或前端框架。
- **数据和升级**：新增 `resource_versions` 表与索引（`CREATE TABLE IF NOT EXISTS`，幂等），旧库启动自动创建；升级不会为已有资源补齐历史，旧资源第一次保存后从 v1 开始。回滚旧版本时新表保留但不读取，现有公开路径、响应格式、ETag / 304、Last-Modified 与访问密钥行为不变。AI 网关批量报错事件只扩展通知事件白名单与发送记录，不新增表、列或迁移；升级后已有渠道保持原有订阅，不会自动开启新事件，新建渠道默认订阅四个事件。`resources` 表通过幂等 `ALTER TABLE` 新增 `ai_price_request`（`REAL NOT NULL DEFAULT 0`），旧资源请求价格默认 0、计费状态与原有 token 价格不变，不要求重新填写；回滚旧版本时新列保留但不读取，原有 AI 请求、公开链接、历史日志与统计口径不受影响。资源导出只导出当前内容，不包含版本历史；备份 `data/` 时必须同时备份 `secret.key`，否则已加密的版本 payload 无法解密。本次无新增运行时依赖、前端框架或常驻服务。

### 1.26.0（2026-11-05）

- **移动端首页头部压缩**：宽度 ≤1100px 时，资源配置页头部改为「标题 / 操作」单行、说明默认收起，≤720px 再堆叠；说明可用 32 / 40px 的按钮展开，标签、搜索、规则子筛选与新建按钮始终可见，空列表、搜索与展开状态不会出现横向滚动。
- **体检设置弹窗**：订阅体检设置移到「资源配置 → 代理订阅」的弹窗，书源体检设置移到书源体检看板弹窗；设置页不再保留两张体检表单。原有开关、间隔与阈值字段、`/api/settings` 读写行为和自动体检逻辑不变，保存后页面摘要即时刷新。
- **Webhook 签名**：通用 Webhook 可设置 16–256 位签名密钥（随机生成、掩码显示、留空保持、显式清除需确认）。发送时增加 `X-SubDeck-Timestamp`（十进制秒）与 `X-SubDeck-Signature: sha256=<hex>`，签名串为 `<timestamp>.<原始 JSON body>`；重试重新生成时间戳与签名；跨源重定向丢弃签名、时间戳与自定义鉴权头，同源保留；未配置密钥时与 1.25.0 完全一致。飞书与 PushPlus 不使用该签名，签名密钥加密保存且不写入日志。
- **代理订阅独立访问密钥**：单条代理订阅可设置 6–128 位访问密钥。公开 `/sub/<slug>` 与 `/sub/<slug>.yaml` 按 `?token=`、`x-access-token` 或 `x-token` 校验，错误或缺失返回 404，未设置密钥时保持公开；清理密钥后恢复公开。读取接口只返回 `hasAccessToken` 与掩码，不返回明文或完整链接；复制链接改为登录后的接口，首次复制才懒创建独立链接，返回一次性的完整链接（`Cache-Control: no-store`），密钥跟随重命名、删除订阅后失效。普通聚合的访问密钥不受影响。编辑已有访问密钥的订阅时，「启用访问密钥」默认勾选、状态显示「已启用访问密钥」，留空保存保持原密钥；新建或尚未设置密钥的订阅默认关闭，不自动生成密钥。
- **统计与日志五标签**：统计与日志拆为「流量统计 / AI 消耗 / 访问日志 / 操作日志 / 通知记录」，各标签独立加载、空态、错误与重试。流量统计不再重复展示 AI token 区块；AI 消耗按「渠道 + 模型」展示调用数、输入 / 输出 token、计费请求数、失败数、平均首字、流式占比、token 趋势、总预估费用与明细预估费用列，费用含 token 费与请求费并按倍率折算，同模型多渠道路径分行；无法归属渠道的「未记录渠道」不出现在 AI 消耗明细与筛选项中，但调用数、token 总量与趋势仍包含全部 AI 请求，明细合计可能小于总量。访问日志仍保留全部原始记录、渠道筛选（含「未记录渠道 · 模型」）与详情渠道名，归属优先级为 `resource_id` → `resource_slug` → 历史名称。组合超过 12 组时只展示前 12 组并提示总数，已选组合不在前 12 组时仍保留。
- **AI 模型计费与预估费用**：AI 模型资源编辑页新增「计费」区块，可配置输入价格、输出价格、缓存写入价格、缓存读取价格与统一倍率，单位「元 / 百万 tokens」；默认关闭、价格 0、倍率 1，需显式开启「启用计费估算」才视为已配置，开启且四项价格全为 0 视为免费，与「未配置」严格区分；旧资源默认未配置，复制模型会连同计费配置一起复制。AI 消耗按当前模型价格回算预估费用：`(输入 tokens × 输入价格 + 输出 tokens × 输出价格 + 缓存写入 tokens × 缓存写入价格 + 缓存读取 tokens × 缓存读取价格) / 1000000 × 倍率`，缓存 token 取访问日志的缓存明细、缺失按 0；未配置价格的渠道显示「未配置」且不计入总费用，文案标注「按当前价格估算」。价格与倍率只对已登录管理员可见，不出现在 AI 聚合公开信息、`/v1/models`、`/cc/...` 等公开响应；费用只用于展示估算，不写回访问日志。
- **设置页排版与迁移**：设置页改为双列独立卡片，宽卡片自动跨列。移除「订阅体检」「书源体检」「AI 助手」「日志与数据」四张可编辑表单，改为顶部可关闭的迁移提示（`sessionStorage`）：AI 设置迁到 `#/ai`，日志保留迁到 `#/logs` 的「日志设置」弹窗，体检设置迁到订阅页 / 书源体检页。旧链接仍可访问；公开地址、备案信息、订阅引擎、资源格式校验、通知策略与渠道、外观、登录与管理员账号等设置保持不变。
- **数据和升级**：新增 `subscription_access_tokens` 表（`CREATE TABLE IF NOT EXISTS`），保存订阅访问密钥的加密值；`resources` 表通过幂等 `ALTER TABLE` 新增 `ai_price_input`、`ai_price_output`、`ai_price_cache_write`、`ai_price_cache_read`、`ai_multiplier`、`ai_pricing_configured` 六列，旧资源默认价格 0、倍率 1、计费关闭（未配置），不要求重新填写；Webhook 签名密钥继续写入既有通知渠道加密配置列，无破坏性迁移。回滚旧版本时新表与新列保留但不读取，AI 请求、公开链接与历史日志不受影响；如已使用订阅访问密钥，回滚前请确认公开链接的访问方式。升级前建议按下方「数据、备份与恢复」备份整个 `data/`（包含 `data/secret.key`）。

### 1.25.0（2026-11-05）

- **订阅列表与体检看板合并**：资源配置 → 代理订阅现在是一个合并页。顶部紧凑汇总显示总数 / 正常 / 失败 / 流量预警 / 即将到期 / 未体检，可直接点选筛选，并保留最近体检时间、自动体检状态、本地与配置变更计数；下方单列订阅卡片同时显示订阅信息、体检状态、TTFB、HTTP、流量、到期与阈值提示，卡片内可体检、查看详情、编辑、复制订阅链接、启停与删除。详情抽屉保留最近 10 次记录、中位数、阈值与单条体检；体检设置入口跳到现有设置区。旧的 `#/subscriptions/checks` 会归一为 `#/subscriptions` 并滚动到顶部汇总，`#/substore`、`#/collections` 同样兼容；`#/booksources/checks` 不变（以上旧地址兼容均已于 1.29.1 移除）。
- **体检错误分类可持久化**：新增只存白名单底层错误码的 `error_code` 字段（如 `ECONNREFUSED`、`ECONNRESET`、`ETIMEDOUT`、`UND_ERR_CONNECT_TIMEOUT`、`ENOTFOUND`、`CERT_HAS_EXPIRED`、`DEPTH_ZERO_SELF_SIGNED_CERT`），旧记录默认空；不保存原始异常全文、订阅 URL、路径、查询串或 token。页面按 TLS 证书、连接拒绝/重置、连接超时、DNS、HTTP 4xx/5xx、重定向、安全策略、订阅引擎未就绪等类别给出中文静态建议；`HTTP 401/403/404/429` 仍显示原始状态码。未知原因统一显示「失败」，不会显示为正常。
- **体检边界修正**：连接阶段超时与整体 TTFB 超时分开归类（`ETIMEDOUT` / `UND_ERR_CONNECT_TIMEOUT` 归为连接超时，10 秒预算耗尽归为体检超时）；TLS 握手/证书错误优先归为 TLS。未新增重试风暴，仍为单次 GET、手动 5 分钟限频，不全局关闭 TLS 校验、不放宽 SSRF 防护、不自动更换 UA/IP。`errorKind`、`errorLabel`、`httpStatus`、TTFB、历史记录与既有 API 字段保持兼容。
- **数据和升级**：`subscription_checks` 通过幂等 `ALTER TABLE` 增加 `error_code`，旧数据不受影响；回滚旧版本时新列保留但不读取。代理订阅 A/B 的配置和数据不改动，公开链接、通知事件与发送记录不变。

### 1.24.0（2026-11-05）

- **书源可达性体检**：资源配置 → 书源新增「书源体检」视图，对书源合集内每条 `bookSourceUrl`（以及可构造的 `searchUrl`）做受限 GET 探测，给出「通过 / 疑似失效 / 未知」三态、稳定原因码、批次进度与取消、单条复检、批次历史；手动批次 5 分钟限频，单批最多 200 条 / 800 次请求 / 5 分钟，单请求 10 秒、单书源 30 秒，并发 4、同域 1 次/秒。只做网络层判断，不执行书源 JS，不解析搜索 / 目录 / 正文规则，不自动删除或停用书源。
- **网络可达书源订阅**：书源订阅（原有 `book_source` 聚合）新增可选健康过滤 `healthFilter=all|reachable`；`reachable` 只排除最近 30 天内最新结果为「疑似失效」的书源，未知 / 未体检 / 结果过期 / 已停用条目保留。公开路径、JSON 结构、Content-Type、ETag/304 与访问密钥行为保持不变，旧聚合默认 `all`，健康字段不会写入公开响应。
- **书源失效通知**：新增 `book_source_check_failed` 事件，复用飞书 / PushPlus / Webhook 渠道与发送记录；同一事件 24 小时内去重、正文不含完整 URL，通知失败不影响体检。
- **数据和升级**：新增 `book_source_checks`、`book_source_check_runs` 两张 SQLite 表，使用 `CREATE TABLE IF NOT EXISTS` 幂等创建，旧数据不受影响。升级前建议按下方「数据、备份与恢复」备份整个 `data/`；回滚旧版本时新表会被保留但不读取，旧公开链接行为不变。

### 1.23.0（2026-11-05）

- **通知渠道收敛**：通知渠道统一为飞书群机器人、PushPlus 与通用 Webhook 三种；旧版本中已下线的通知类型会显示为「旧类型（已下线）」，可以删除，也可以编辑后转换为上述三种类型之一。
- **发送记录迁移**：发送记录从设置页移到「统计与日志 → 通知记录」，保留 30 天 / 最近 200 条，页面最多展示 100 条；删除渠道不会删除历史记录。
- **升级说明**：本次无数据库 schema 变更、无数据迁移，现有公开链接（`/rules/...`、`/tvbox/...`、`/booksource/...`、`/sub/...`、`/cc/...`）保持不变。升级前建议备份 `data/` 与 `substore-data/`，且备份必须包含 `data/secret.key`，否则已保存的加密配置无法解密。
