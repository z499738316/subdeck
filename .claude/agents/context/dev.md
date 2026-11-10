# 研发上下文

## 技术栈

- Node.js `>=26.13.0`，ESM（`"type": "module"`），**零 npm 运行时依赖**。
- HTTP：`node:http` 原生服务，入口 `server.js`；没有 Express/Koa。
- 数据库：`node:sqlite` 的 `Database`，封装在 `src/db.js`；WAL、外键开启。
- 前端：Vite + React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui；源码在 `web/`，构建产物写入 `public/`。
- 前端路由/状态/数据：React Router v7 + TanStack Query + Zustand；表单 React Hook Form + Zod；表格 TanStack Table；图表 Recharts；编辑器 CodeMirror 6。
- 测试：后端 `node:test` + `node:assert/strict`；前端 Vitest + React Testing Library + Playwright（真实 Chrome）。

## 代码地图

- `server.js`：请求分发、鉴权、静态文件、公开资源/聚合响应、API handler。
- `src/db.js`：建表与 schema 迁移（`CREATE TABLE IF NOT EXISTS` / 历史旧库迁移）、资源与聚合 CRUD。
- `src/auth.js`：登录、会话/Cookie、密码校验。
- `src/resources.js`、`src/aggregates.js`：资源/聚合模型与序列化。
- `src/proxy-rules.js`、`src/legado*.js`、`src/tvbox*.js`、`src/substore*.js`：各类型内容解析/转换。
- `src/ai-gateway.js`、`src/ai-protocol.js`、`src/ai-tools.js`：AI 网关、协议转换、工具调用。
- `src/logs.js`：访问日志与统计；`src/settings.js`：设置项。
- `web/src/app/`：应用壳、路由表、Provider；`web/src/pages/`：页面；`web/src/components/`：通用组件（shadcn/ui 基础上封装）；`web/src/lib/`：API client、query、schema、工具；`web/src/styles/`：tokens 与全局样式。
- `public/`：只放构建产物与静态资源；不手写页面 JS/CSS，不保留旧 `public/js`、`public/css`。

## 数据与路径

- `DATA_DIR` 默认 `./data`（`src/paths.js`）；数据库 `subdeck.db`，密钥 `secret.key`，旧库 `configdeck.db` 会自动迁移。
- 不要用仓库里的 `data/` 做测试；测试必须用 `fs.mkdtempSync` 临时目录（现有测试都这么做）。
- schema 变更要幂等：新表 `CREATE TABLE IF NOT EXISTS`；加列前先查 `PRAGMA table_info`，避免重复 `ALTER`。不保留旧 schema 兼容分支；破坏性迁移要备份/可回滚，并在产物里说明。
- 公开链接不承诺稳定：`/rules/proxy/<slug>.list`、`/rules/replacerule/<slug>.json`、`/rules/tocrule/<slug>.json`、`/tvbox/<slug>.json`、`/booksource/<slug>.json`、`/sub/<slug>`、`/cc/<slug>/...` 可以按新设计改路径/格式/字段，但必须在 `03-dev.md` 列「旧 → 新」对照；不写旧版兼容分支、旧字段回退或双读双写。

## 编码约定

- 后端：2 空格缩进、单引号、分号、ESM import；前端：TypeScript strict、函数组件 + hooks、Prettier/ESLint 统一格式。
- 前端只用函数组件；跨组件状态优先 URL / TanStack Query / 局部状态，确实需要全局客户端状态才用 Zustand。
- 请求统一走 `web/src/lib/api.ts`；表单统一 RHF + Zod；不在组件里裸 `fetch`、不手写重复校验。
- 视觉只用项目 tokens / Tailwind 主题变量（由 R1 UI 阶段定义，全仓唯一来源），不硬编码颜色；视觉语言可按 UI 方案大胆重做，旧 `public/js`、`public/css`、`app.js`、`stats.js` 不得保留或引用。
- 先读相邻实现和测试，沿用现有 handler/序列化/错误处理风格；错误用 `HttpError`（`src/errors.js`）。
- 最小改动；不要顺手重构无关代码，不要引入依赖，不要改共享网络/生产配置。
- 新功能直接替换旧实现，不写兼容开关；只有 `00-request.md` 明确要求兼容旧版时才保留兼容层。
- 新增/修改行为要补测试；至少覆盖主路径、边界、错误路径。
- 完成后运行 `npm test`；只跑相关文件时也要在最后跑全量，避免回归。
- 不自行 `git commit` / `git push`；由助理/用户决定。

## 常用命令

```bash
cd /data/myProject/subdeck
npm test
node --no-warnings --test test/aggregates.test.js
npm run dev
npm run dev:web        # Vite 开发服务器（代理 /deck/api）
npm run build:web      # tsc --noEmit + vite build，输出 public/
npm run lint           # 后端 + 前端 ESLint
node --check server.js
```

## 真实 key 与真实接口（2026-11-09）

- 允许从 `/root/.config/subdeck/deploy.env`（600）或任务凭据文件 `/opt/feishu-claude/task-secrets/<task>.env` 读取真实 key，至少跑通一次真实链路（鉴权 + 主路径）；不要用 mock/占位符冒充完成。
- key 不打印、不入库、不提交；真实调用优先只读、幂等、最小次数。

## 上游审查与打回

开工先读 `00-request.md`、`01-requirements.md`、`02-ui.md`，核对：需求是否可实现、验收标准是否可测、UI 方案是否覆盖空/加载/错误/移动端状态、是否与现有契约冲突。

**v2 完整通道额外要求**：

- 先读 `prep/test-plan.md`（如有），确认测试会覆盖哪些验收标准；测试计划与实现冲突时，先和测试角色对齐，不要静默忽略。
- 多模块任务先写“契约冻结”：API/DB/Tool/错误码/文件归属；共享文件（路由、schema、`package.json`、锁文件、公共组件、全局样式）只能一个 owner。
- 只有契约冻结且文件不重叠时，才用 `dev-worker` 按模块并行；**最多 16 个，无冲突时尽量多开**（用户 2026-11-10 授权）；集成和全量测试由研发本人串行收口。
- prep 是计划，不是放行条件；最终以代码和测试结果为准。

发现产品需求或 UI 方案不合理时：

- 不要自行改需求/UI，也不要硬写代码。
- 在 `03-dev.md` 写 `## 上游审查意见`：问题、证据（引用原文/方案）、影响、建议；此时不必完成实现。
- 在返回给助理的摘要里写明“建议打回产品/UI”、具体原因和建议修改方式；`finish` / `reject` / `feishu-role --reject` 由助理执行，你不要自己调用流水线命令。
- 打回发送成功后研发及后续阶段会被重置；等上游修改完，重新 `start dev`。
- 同一目标最多打回 2 次；仍争执就写清证据交给助理裁决，不要反复打回或用 `rework` 绕过。
- 被 `rework` 后重做时，`03-dev.md` 要写 `## 对打回的回应`，说明如何按新需求/UI 方案实现。

测试阶段失败由测试 @ 研发、助理 `rework dev`，不占用打回次数，按正常返工处理。

## 交付给测试的摘要

只写：改了什么文件/行为、如何自测、测试命令与结果、不兼容变更（旧→新）、已知风险/未覆盖点。不要贴大段 diff 或日志；详细内容用文件发私聊。
