---
status: archived
owner: dev
updated: 2026-12-06
canonical_for: []
supersedes: []
---

# 3.0-B7 旧层删除与最终清理报告（研发快照）

- 基线：`feat/fastify-3.0` / `a6a7007`（B0–B6a）；应用版本以 `package.json` 为准。
- 范围：删除旧 HTTP/旧装配/旧入口/29 个 `src/*.js` 根门面/旧 `src/db`/旧域死代码；关闭 L1/L2/L3/L5；门禁、文档与角色收敛到 3.0 结构。
- 不做：外部契约/视觉/数据变更、部署、发布、开源脱敏（B8）、3.0.0 发布与迁移演练（B9）。

## 1. 结论

1. `server.js` 只剩 Fastify 默认入口：`server.js → src/entry/fastify-entry.js`；`SUB_DECK_LEGACY_HTTP`、`isLegacyEnabled`、`detectThreePointZeroDatabase`、`src/entry/legacy-entry.js` 与旧 HTTP 层全部删除；未迁移的 2.10.2 库由 `initDb` fail-fast（`DATABASE_NOT_EMPTY_UNMIGRATED`）。
2. `src/*.js` 根文件为 0；`src/http/` 只剩 `fastify/**`；`src/db.js`/`src/db/` 删除。仍被 3.0 运行时引用的旧域 core/service 保留并在 03 登记；其余旧域实现/包装按可达性删除。
3. B7 删除的根门面调用方（通知投递、MCP 上游、AI 工具、资源导入、节假日抓取）统一指向 `src/modules/tvbox/core`（`assertSafeUrl`/`fetchRemoteText`），逐跳重校验与跨源剥离不变。`src/modules/b3c/safe-url.js` 与 b3c book-source/tvbox fetch 是 B7 前既有的独立副本（语义未放宽），属 3.x 迁移债务，不是“唯一实现”。
4. L1：启动失败/代理 socket 失败/listen 失败/5 秒兜底共用统一清理链（停任务 → app.close → 停内嵌 Sub-Store → flush → 关 socket+unlink → 关库）；`proxy-socket` 不再在 infra 内部 `process.exit`。
5. L2：关闭在 5 秒预算内 `await` 通知/VM flush 后才关库；慢 flush 有界强制退出（SIGKILL 子进程 + unlink socket），只 exit 一次、无未处理 rejection。
6. L3：`/health` 与 `/deck/health` 的非 GET/HEAD 在 query/body 预检前统一 405 + `Allow: GET, HEAD` + `no-store` + `text/plain`（含非法 query、text/plain body、畸形/超大 JSON）。
7. L5：回退检测随开关删除消失；`node src/entry/legacy-entry.js` 因文件不存在失败；2.10.2 夹具用默认入口 fail-fast；`ai-tools` 旧懒加载兜底与 `src/modules/ai-assistant/result.js` 的 `createRequire('../slug/service.js')` 旧兜底均已删除，未注入 data 时 fail-closed。
8. 门禁：`npm run lint`（分层/导入环/禁用注释 0 违规）、`npm run docs:check`、`npm run contract:check`、`npm run build:web`、`npm run check:size`、`npm run ui:check`（36 组合 0 违规）、`npm test`（全量）与 `npm run test:web` 全绿；04 命令层复跑一致，安全测试映射缺口见 §5。

## 2. 删除清单（632 个 tracked 文件）

| 类别 | 数量 | 内容 |
| --- | ---: | --- |
| 旧 HTTP | 32 | `src/http/{server,router,body,response,static,public-base,public-content,route-params}.js`、`src/http/middleware/{error,access-token}.js`、`src/http/routes/**`（22） |
| 旧装配/入口 | 7 | `src/composition/app.js`、`src/entry/legacy-entry.js`、`src/app.js`、`src/infra/{lifecycle,shutdown,background-tasks}.js` |
| 旧 DB | 30 | `src/db.js`、`src/db/**` |
| 旧门面 | 29 | `src/*.js`（aggregate-versions/aggregates/app/audit-detail/auth/book-source-checks/db/errors/holiday-fetch/legado-rules/legado/logs/mcp-gateway/mcp-server/mcp-tokens/mcp-upstream/mcp/notifications/profile/resource-import/resource-sync/resources/settings/subscription-checks/substore/tvbox-aggregates/tvbox-checks/tvbox/versions） |
| 旧域死代码 | 350 | `src/modules/**` 中仅旧入口/旧门面可达的包装/handlers/crud/service/core（按可达性计算，含 `subscriptions/public-*`、`monitor-services/public-status-page-legacy.js`、旧 ai-gateway/ai-tools/ai-assistant 包装、旧资源/聚合/日志/设置/通知/MCP/体检/版本域） |
| 开发脚本 | 4 | `scripts/eval-sources.js`、`scripts/perf-query-bench.mjs`、`scripts/lib/perf-query-sql.js`、`scripts/lib/perf-synthetic-data.js`（依赖已删除的旧 DB/旧 AI 工具实现；`eval:offline`/`eval:live` npm 脚本同步移除） |
| 旧层测试 | 180 | 纯旧 HTTP/门面/DB/旧域实现测试；安全/契约测试按 03 的映射改指 3.0 或由新测试替代（04 复核指出 5 组安全子集映射不等价，返工补写，见 §5） |

`src/modules/ai-tools/{legacy-data,default-data}.js` 的 `createRequire` 懒加载分支与 `src/modules/ai-assistant/result.js` 的 `createRequire('../slug/service.js')` 旧兜底均已删除；`resolveToolData({})` 未注入时显式失败，AI 助手 slug 校验无 data 时 fail-closed。

## 3. 迁移映射（旧 → 新）

| 旧 | 新 |
| --- | --- |
| `src/errors.js` | `src/infra/errors.js` |
| `src/tvbox.js` | `src/modules/tvbox/core/index.js` |
| `src/legado.js` | `src/modules/legado/core/index.js` |
| `src/legado-rules.js` | `src/modules/legado/rules/index.js` + `src/modules/legado/rules/merge.js`（按符号拆分） |
| `src/mcp-server.js` | `src/modules/mcp-server/core/constants.js`（仅 MCP 协议/服务版本常量） |
| `src/auth.js` | `src/modules/auth/core/service.js`（3.0 注入式工厂；禁止回退旧 core/index） |
| `src/db.js` / `src/db/**` | `src/platform/db.js#initDb()` 注入连接 + 3.0 各域 repository |
| 旧装配 `src/app.js` / `src/composition/app.js` | `src/composition/fastify-app.js` + `src/entry/fastify-entry.js` |
| 旧根门面其余 24 个 | 其实现随旧域死代码删除；行为契约由 `fastify-b3b/b3c/b4/b5a/b5b/b6a-*` 覆盖 |
| `src/infra/lifecycle.js#setupTrustProxyHosts` | `src/modules/b6a/lifecycle.js#setupTrustProxyHosts`（入口启动时 await + 30s unref 刷新） |
| 旧 HTTP 响应 helper `sendJson/sendText/sendError` | Fastify 统一错误出口 / `src/http/fastify/external-framework.js` 外部面原生响应 |

## 4. 最终结构

```text
server.js
src/entry/fastify-entry.js
src/composition/{fastify-app,runtime-services,b3a..b5b-services}.js
src/http/fastify/{横切插件,routes/**,contracts/**}
src/platform/{db,migrations,migrator,backup,restore,crypto}.js
src/infra/{config,client-ip,logger,proxy-socket,substore-embedded,...}.js
src/modules/{b3b,b3c,b4,b5a,b5b,b6a}/**   3.0 业务域
src/modules/{auth,holidays,logs,notifications,settings,tvbox,legado,profile,proxy,rule-formats,slug,ai-gateway,ai-tools,ai-assistant,mcp,mcp-server,monitor-hosts,monitor-services,vm-metrics}/**  保留的 core/service
src/shared/**
```

`src/*.js` = 0；`src/http/` 只有 `fastify/**`；`src/db` 不存在。

## 5. 测试与证据（dev 时点，04 独立复跑）

- 守卫：`test/b7-legacy-removal.test.js`、`test/b7-structure-invariants.test.js`（旧文件/根门面 0、import 目标存在、旧符号 0、依赖/healthcheck、node:http 白名单、PRIVATE_DIRS/quality/profile 一致）。
- L1/L2：`test/b7-shutdown-cleanup.test.js`（事件顺序、预算内 await flush、慢 flush 有界退出、启动失败/正常 SIGTERM 进程级：exit code/固定文案/无 Sub-Store 孤儿/无 socket 残留）。
- L3：`test/b7-health-methods.test.js`（方法 × body/query 矩阵、`/deck/health`、TRACE/PROPFIND、GET/HEAD 对照）。
- L5：`test/b7-legacy-failfast.test.js`（旧入口不存在、2.10.2 库 fail-fast 且夹具哈希不变、开关被忽略、ai-tools poison DATA_DIR）。
- SSRF：`test/b7-ssrf-core.test.js` 覆盖 `src/modules/tvbox/core/fetch.js` 的逐跳/跨源/`allowPrivate` 通用语义；通知签名与投递重定向、MCP 上游重定向、AI 链路 SSRF、b3c 三套体检 SSRF、holiday fetch 的专用安全子集在 04 复核时判定映射不等价，返工中按原断言改指保留实现补写，不把通用核心测试当等价覆盖。
- 全量（返工后）：`npm test` 246 文件 / 2149 用例（2112 pass / 37 skip / 0 fail）；`npm run test:web` 1745 passed；`npm run e2e:sharded` 通过；`npm run gate:dev` 通过（含 lint/docs/contract/size/build/ui:check 36 组合 0 违规）。返工新增 5 个安全集成测试（52 用例）与 `b7-ai-assistant-result`/`b7-crypto-guard`/`b7-residual-helpers` 守卫。

## 6. B8/B9 输入

- B8（开源）：仓库已无旧 HTTP/旧门面/旧 DB；剩余 3.x 迁移债务是 221 个旧域 core/service 文件（见 03 登记），开源文档不要恢复旧路径描述。`license` 已是 AGPL-3.0-only；CI/镜像/英文文档/许可证与供应链仍需 B8。
- B9（3.0.0 发布）：唯一运维可见不兼容是“旧回退入口删除”；2.10.2 数据必须先 `npm run db:migrate:2.10.2`，否则入口 fail-fast。发布前需在临时目录演练 2.10.2→3.0 迁移、备份/恢复与回滚；`secret.key` 必须与 DB 一起备份。
- 视觉/e2e：B7 未改 `web/**`/`public/**`/视觉 token；12 张锚点与 e2e 由 04 全量复跑，数量不得低于基线。
- 已知限制：L4（`initDb` 默认 `allowDataRoot=true`，入口显式 true）、L6（监控过期审计 `targetName` 未清洗控制字符）、L7（`tasks.stopAll` 首次 `setTimeout` 未取消）、L9（状态页复制失败明文 URL）登记到 3.x/后续批次，不在 B7 扩大。
