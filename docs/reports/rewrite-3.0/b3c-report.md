---
status: archived
owner: dev
updated: 2026-12-05
canonical_for: []
supersedes: []
---

# 3.0-B3c 体检作业与 AI 管理迁移报告（check-runs / 三域查询 / AI 管理）

- 基线：`536d56d`（B0 工程基线 + B1 契约横切 + B2 数据 3.0 + B3a 基础域 + B3b 核心域），分支 `feat/fastify-3.0`。
- 范围：check-runs 5 操作、订阅体检 2、书源体检 6、TVBox 2、AI 管理 3，共 16 路径 / 17 操作；同一插件双挂根与 `/deck`。
- 非范围：monitor（B4）、AI 网关 `/cc`、MCP、`/ai/chat`、公开订阅输出（B5）；前端页面、旧 HTTP、生产入口（B6/B7）。

## 1. 结论

体检三域统一为 `check-runs` 作业资源：创建 202+Location、查询/列表统一 `CheckRunView`、取消幂等、书源 CSV 按
`run_id` 导出。订阅作业沿用进程内状态（TTL 10 分钟/重启 404），书源/TVBox 作业落各自 run/check 派生表；
新增 `src/modules/b3c/**` 纯服务层与 `src/composition/b3c-services.js` 装配根，只使用 `initDb()` 注入的
3.0 baseline 连接、平台 crypto、注入 fetch/DNS/clock seam，不 import 旧 `src/db.js`、`infra/crypto`、
`infra/paths`、旧体检/AI 根门面。旧 HTTP 面、`web/src/pages`、`package.json` 与 `src/platform` 相对
`536d56d` 零 diff；不新增表/列，baseline 仍 42 表。

契约由 `contracts/index.js` 单一 registry 生成：OpenAPI 3.1 恰 77 路径 / 94 操作（B3a 19 + B3b 58 + B3c 17），
无 `/deck` 重复与旧路径；前端类型 `web/src/lib/contracts/generated.ts` 由生成器重写，两次生成逐字节一致。
B3c 定向测试 7 个文件 35 通过 / 0 失败。

## 2. 路由清单

| 域 | 路径/操作 | 说明 |
| --- | --- | --- |
| check-runs | `POST/GET /api/v1/check-runs`、`GET /{id}`、`POST /{id}/actions/cancel`、`GET /{id}/export?format=csv` | 5 操作；创建 202+Location；列表剥离逐目标明细；取消仅首次审计 |
| 订阅 | `GET /subscription-checks/overview`、`GET /subscription-checks/{id}` | `sub_`+43 ID；引擎不可用按历史回退 |
| 书源 | `GET /book-source-checks`、`/estimate`、`/aggregate-preview`、`/{hash}`、`POST /{hash}/actions/check` | 分页上限 200；`limit`→`limitedTo`；单条复检同步 |
| TVBox | `GET /tvbox-checks/summary`、`POST /tvbox/preview` | `pass`→`passed`；预览 URL 查询串掩码、无外呼 |
| AI | `GET /ai/usage`、`POST /ai/models/actions/test`、`POST /ai/models/actions/fetch` | usage 分页且 GET 只读；test/fetch 固定 502/504、无 key/URL/正文 |

`POST /api/v1/ai/pricing/preview` 仍为 B3a 注册且恰一条，本批未改语义。

## 3. 数据适配与状态映射

- 订阅作业：`src/modules/b3c/subscription/run.js` 进程内 Map，按服务实例持有；ID `sub-<base36>-<hex>`，TTL 10 分钟；
  占位在任何 `await` 之前完成，并发同类型恰一个 202/一个 409；取消在返回前冻结 `cancelledAt/finishedAt`，worker 不再累计。
  `completeStart` 的 `queued→running` 是 CAS：等待 Sub-Store 列表期间被取消时终态闩锁生效，创建请求以 `cancelled`
  视图返回，绝不复活为 `running`（回归：`test/fastify-b3c-check-runs.test.js` 取消竞态用例）。
- 书源/TVBox：写入 `book_source_check_runs`、`book_source_checks`、`tvbox_check_runs`、`tvbox_checks`、
  `tvbox_live_channels`。ID 分别 `bs-`/`tv-` 前缀，保证三类型全局唯一；列表/详情/取消按前缀先定类型。
- DB 行没有 `cancelled_at/error/status` 列：终态只读派生——`cancelled=1`→cancelled；`timed_out=1`→failed
  `check_run_timeout`；`interrupted=1` 或重启后未完成行→failed `check_run_interrupted`；GET 不写业务表。
- `progress` 为 `{total,checked,remaining,percent}`（0–100 整数）；`partial` 只对 finished 且 `not_started>0`。
- 书源/TVBox 逐目标明细不进入统一视图；订阅 `summary.items` 仅在详情返回，列表按 06-02 裁决剥离为 `[]`。
- 订阅概览/详情读取 3.0 `subscription_states` 与 `subscription_checks`；`sub_` ID 由 B3b 确定性派生函数解析，
  名称永不作路由身份；引擎不可用时按历史最新行回退。

## 4. 外呼与安全

- 体检外呼统一经注入 `fetchImpl` 与 `createSafeUrl({lookup})`：只 http(s)、拒绝 userinfo、默认阻止私网/回环、
  逐跳重新校验、`redirect:'manual'`、最多 5 跳、书源/TVBox 正文最多 2 MB、单请求/单源/批次预算可注入。
- AI test/fetch 复用 `test-upstream`/`internal` 安全链：`allowPrivate=true`（本机/内网 AI 上游是产品设计）、
  禁止重定向、32 MB 上限；对外的 502/504 只给固定文案，`details.reason` 仅 `auth|invalid_response|network`。
  B3c test 额外注入每端点 60s 上限与总 180s deadline（可注入 clock/上限），超时固定 504；密钥解密失败
  test/fetch 统一固定 500 `internal_error`，不发起上游请求。
- 书源名称只取 `bookSourceName`；缺失时回退小写 host（已剥协议/userinfo/端口/路径/查询串）或固定占位，
  不再回退完整 URL；API/CSV/审计/派生表均不出现 URL/查询 token。
- TVBox 批次请求预算固定 1200（不再按 `targets*2` 放宽）；目标/资源超限显式记录，截断数量进入创建审计。
- 3.0 入口注入 no-op 通知 seam，不启动体检/自动调度定时器；测试断言 0 通知、`notification_deliveries` 0 行。
- CSV：固定 11 列、BOM+CRLF、全格引号+内部引号翻倍、公式触发字符前置 `'`、host 只输出小写 hostname、
  文件名 `book-source-checks-<safeRunId>-YYYYMMDD-HHmm.csv`（UTC+8）、最多 200 行并标记截断。
- 审计只写 `check_run.create`、`check_run.cancel`、`book_source.export`、`book_source.check_single`；
  `request_id` 为 `request.id`，detail 不含 URL/token/key/scope 数组。

## 5. 测试与门禁证据

- `node --no-warnings --test test/fastify-b3c-*.test.js` → tests 43 / pass 43 / fail 0（8 个文件）。
- 返工定向：取消竞态 1 例、书源无名称 1 例、TVBox 1200/截断 3 例、AI 总 deadline 2 例、解密失败 1 例。
- 旧体检三域回归 → tests 246 / pass 246 / fail 0；旧 AI/节假日回归 → tests 69 / pass 69 / fail 0。
- `npm run lint` → 导入环 0、分层 0、禁用注释 0，变更集 0 error。
- `npm run contract:generate` → 77 路径 / 94 操作；连续两次与 committed 产物一致（本次未改契约）。
- `npm run gate:dev` → EXIT=0（9/9；ui:check 36 组合 0 违规）；`docs:check` → 0 error；`npm test` 全量结果见 03 返工记录。

## 6. 已知限制与残余

- 订阅作业为进程内状态：重启/10 分钟后查询 404，B6 需按此展示；不新增统一作业表。
- 3.0 入口不启动自动体检调度与通知派发，B7 统一接线；本批只做手动作业。
- DB 中重启后残留的未完成 run 行只在读取时派生为 failed/interrupted，不主动 UPDATE（GET 无副作用）。
- AI test 每端点 60s + 总 180s deadline；chat 端点数量多时总预算会提前截断，属资源保护口径。
- TVBox 频道抽检复用注入 fetch/SSRF 链；预览只构建本地资源，不写 `tvbox_cache`/`aggregate_tvbox_cache`。
- `src/tvbox.js` 作为共享 SSRF/解析门面被 B3c 引用，已在 03 登记；不引入旧 db/crypto 单例。
- 生成类型仅覆盖新契约；B6 需删除旧前端兜底（`limit`、`collectionId/q`、名称路由、旧作业形状）。

## 7. B5/B6 输入

- B6：作业统一轮询 `GET /api/v1/check-runs/{id}`；列表剥离 `summary.items`，详情才有；订阅只用 `sub_` ID；
  导出只传 `format=csv`+`status`；TVBox 汇总字段 `passed`；AI usage `{data,pagination,meta}` 且不再依赖 GET 清理。
- B5：`/ai/chat`、`/cc`、MCP、公开订阅输出未迁移；`/api/*` 旧路径在新应用 404，无双轨。
- B7：接线自动体检调度、通知派发、订阅作业持久化/清理策略（如需要）。

## 8. 脱敏声明

本报告、契约产物、代码与测试未包含真实 API Key/token/私钥/App Secret/密文/真实公开 slug/域名/生产路径；
夹具使用 `example.test`、TEST-NET、`127.0.0.1` 与合成哨兵。
