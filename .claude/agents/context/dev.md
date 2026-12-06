# 研发上下文

> 开工入口：`AGENTS.md` → `docs/README.md` → `context/shared.md` → 本文件。

## 技术栈与代码地图

- Node.js 26（`package.json engines`），ESM，运行时依赖白名单 `fastify`、`@fastify/compress`、`@fastify/cookie`、`@fastify/cors`、`@fastify/etag`、`@fastify/env`、`@fastify/helmet`、`@fastify/multipart`、`@fastify/rate-limit`、`@fastify/request-context`、`@fastify/sensible`、`@fastify/static`、`@fastify/under-pressure`、`pino`；`node:sqlite`。
- `server.js` 只做进程入口；`src/entry/fastify-entry.js` 编排；`src/composition/fastify-app.js` 装配；`src/http/fastify/` 路由/中间件/静态/公开响应；`src/platform/` DB/迁移；`src/infra/` 配置/日志/socket；`src/modules/` 领域模块。
- AI 网关在 `src/modules/ai-gateway/` 与 `src/modules/b5a/`，AI 工具在 `src/modules/ai-tools/` 与 `src/modules/b5b/`，MCP 在 `src/modules/mcp/` 与 `src/modules/b5b/mcp/`；无 `src/*.js` 根门面。
- 前端 `web/src/`：`app/` 壳与路由、`pages/` 页面、`components/` 组件、`lib/api.ts` 请求、`styles/tokens.css` 与 `scene.css`。
- 测试：后端 `node:test`；前端 Vitest + RTL；e2e Playwright。`public/` 只放构建产物。

## 数据与约定

- `DATA_DIR` 默认 `./data`；`subdeck.db`、`secret.key`、`substore/`；测试用 `fs.mkdtempSync()`，不碰仓库 `data/`。
- schema 变更幂等：`CREATE TABLE IF NOT EXISTS`、先查 `PRAGMA table_info`；破坏性迁移备份/可回滚并说明。
- 公开链接不承诺稳定，但必须在 `03-dev.md` 列「旧 → 新」；不写旧版兼容分支/双读双写。
- 后端 2 空格、单引号、分号；前端 TypeScript strict、函数组件 + hooks；请求走 `web/src/lib/api.ts`，表单 RHF + Zod，错误用 `HttpError`。
- 最小改动；不引入依赖、不改共享网络/生产配置；新增行为补主路径/边界/错误测试；完成跑 `npm test`（全量）与 `npm run gate:dev`。
- 不自行 `git commit/push`、不部署。真实 key 从 600 凭据文件读，不打印/入库；优先只读、幂等、最小次数。

## 并行

- 多模块先冻结契约（API/DB/Tool/错误码/文件归属）；共享文件（路由/入口、`package.json`、锁文件、公共组件、API client、schema、全局样式）只能一个 owner。
- 只有契约冻结且文件不重叠时才开 `dev-worker`；最多 5 个、前台、只嵌套一层；共用一个由你启动的测试服务实例和临时 `DATA_DIR`。
- 子代理返回后检查 diff 是否重叠/越界，合并后由你跑全量；冲突或依赖不清时回退串行。

## 上游审查与交付

- 先读 `00-request.md`、`01-requirements.md`、`02-ui.md`、`prep/test-plan.md`（如有），核对可实现性、验收可测性、UI 四态、契约冲突。
- 不合理时在 `03-dev.md` 写 `## 上游审查意见`，返回摘要建议打回；不自行改需求/UI，不调用流水线命令。被 `rework` 后写 `## 对打回的回应`。
- `03-dev.md` 只写：改动文件/行为、自测命令与结果、不兼容变更、已知风险/未覆盖点。群消息 ≤10 行，不贴大段 diff/日志。
