---
status: archived
owner: dev
updated: 2026-12-05
canonical_for: []
supersedes: []
---

# 3.0-B4 监控域迁移报告（主机 / 服务 / 状态页 / 短链 / 采集器产物）

- 基线：`2870e99`（B0/B1/B2/B3a/B3b/B3c 已提交），分支 `feat/fastify-3.0`；应用版本以 `package.json` 为准（`3.0.0-alpha.1`），采集器版本 `AGENT_VERSION=3.0.0`。
- 范围：hosts 12 操作、monitors 8 操作、status-pages 5 操作，共 18 路径 / 25 操作落在 `/api/v1`；外部面 `POST /api/host/report`、`GET|HEAD /api/host/agent/<x.y.z>/*`、`GET /i/<id>`、`GET|HEAD /status-page/<slug>`、`/health`、`/deck` 冻结。
- 非范围：AI 网关 `/cc`、MCP、`/ai/chat`、公开订阅输出（B5）；前端页面（B6）；探测调度/通知派发/采样与短链清理接线（B7）；不改旧 HTTP/`server.js`/`web/src/pages`、不切换生产入口、不部署。

## 1. 结论

监控域管理面全部迁到 3.0 Fastify `/api/v1`，使用 `initDb()` 注入的 3.0 baseline 连接与平台
crypto；旧 HTTP 面（`server.js`/`src/app.js`/`src/http/server.js|router.js|routes/**|static.js|body.js|response.js|middleware/**`）、
`src/db`、`src/infra/crypto.js`、`src/infra/paths.js`、`src/platform`、`web/src/pages`、`public`、
`package.json`/锁文件相对 `2870e99` 零 diff。

外部面按协议逐字节实现，逐方法显式注册并标记 `config.external:true`：`request-guards` 的
invalid_query/415 与 `errors.js` 的 404/405 不再改写 report/agent/`/i`/status-page；report 在
路由级 `onRequest` 于 body 解析前 hijack，保证 IP 限流→Bearer→Content-Type→32KiB→字段→409→
15s 429→事务写的顺序。非 POST report 405 JSON、`/i` 非 GET 405 文本、状态页非 GET/HEAD 404 HTML、
agent 非法路径 404 纯文本均保持。

安审打回（2026-12-05）后补齐框架级出口：`FST_ERR_BAD_URL`/`FST_ERR_MAX_PARAM_LENGTH` 在路由
匹配前发生、不经过 `onRequest/onSend`，由 `src/http/fastify/external-framework.js` 按原始 URL 的
严格字面前缀（含 `/deck`，禁止 `/api/*` 通配）识别外部面并返回旧协议原生响应（status-page
404 HTML、`/i` 404/405 文本、report 404 JSON、agent 404 文本/JSON），同时补全局安全头；
内部 `/api/v1` 仍走 3.0 统一错误体。

管理契约由 `src/http/fastify/contracts/index.js` 单一 registry 生成：OpenAPI 3.1 恰 95 路径 /
119 操作（B3a 19 + B3b 58 + B3c 17 + B4 25），无 `/deck` 重复、无外部路径、无旧内部路径；
前端类型 `web/src/lib/contracts/generated.ts` 由生成器重写，两次生成逐字节一致。

## 2. 路由清单

| 域 | 路径/操作 | 说明 |
| --- | --- | --- |
| hosts | `GET|POST /api/v1/hosts`；`GET|PUT|DELETE /{id}`；`POST /{id}/actions/rotate-token`；`POST /{id}/secrets/token/reveal`；`POST /{id}/actions/install-command`；`POST /{id}/actions/install-link`；`GET|HEAD /{id}/install-script`；`GET|HEAD /{id}/offline-package`；`GET /{id}/metrics` | 12 操作；分页 50/200；201+Location；删除 204 + `confirmName` query |
| monitors | `GET|POST /api/v1/monitors`；`GET|PUT|DELETE /{id}`；`PUT /{id}/enabled`；`POST /{id}/secrets/target/reveal`；`GET /{id}/metrics` | 8 操作；严格布尔启用；目标变更需确认并清心跳 |
| status-pages | `GET|PUT /api/v1/status-pages/current`；`POST .../secrets/token/reveal`；`POST .../actions/rotate-token`；`POST .../actions/reset-slug` | 5 操作；两字段必填；重新启用重置 slug/轮换 token |
| 外部 | `POST /api/host/report`（7 方法显式）、`/api/host/agent/:version/:file`（7 方法）、`/i`、`/i/:id`、`/status-page`、`/status-page/:slug` 及通配兜底 | 根与 `/deck` 同实现；不进 OpenAPI/前端类型 |

## 3. 外部契约冻结清单（摘要）

必须不变且由真实端口测试覆盖：

- **report**：路径/方法；Bearer `hk_`；32KiB；严格 `application/json`；15s 同 token；per-IP 120/min；
  401 同体；409 先于 429；401/429/413/415/405 不读 body；429 整数 `Retry-After`；503 旧固定文案；
  200 `{ok:true}` 或带 `upgrade`（不满足不出现键）；`no-store`/nosniff/Content-Length；
  成功单事务写 `host_samples` + `hosts.last_*`；失败不写。
- **agent**：版本 `^\d+\.\d+\.\d+$`；四文件白名单；`.sig` 不公开；预发布 404；主根优先、
  `HOST_AGENT_ASSET_DIR` 只读回退；GET 流式、HEAD 同头空 body；Content-Type/Cache-Control/
  Content-Length 精确；404 纯文本；静态 `/agent/**` 不公开；父目录符号链接拒绝。
  offline-package 的 HEAD 只 stat 三个产物文件，不生成脚本、不读取/哈希二进制；GET 仍先
  流式哈希两个二进制再流式 tar（首块优化登记为残余）。
- **`/i`**：30 分钟一次性；`BEGIN IMMEDIATE` 原子消费；HEAD/其他方法 405 + `Allow: GET` 不消耗；
  per-IP 30/min；失败统一 404 纯文本；成功 `text/x-shellscript; charset=utf-8` + no-store + nosniff；
  审计只 `{result}`，`not_found` 不写；`success` 只在链接消费且脚本生成成功后写入；
  根与 `/deck` 共享同一实现。
- **status-page**：默认关闭；slug/token 常量时间比较；query token 优先、`X-Access-Token` 次之；
  关闭/错 slug/错 token/轮换/重置统一 404 HTML 同体；200/404 同套 CSP、`Referrer-Policy:
  no-referrer`、`X-Robots-Tag: noindex, nofollow`、nosniff、no-store、Content-Length；
  只输出名称/分组/状态/可用率/心跳/最近检查；30 秒服务端缓存（key 含 slug/tokenRequired/
  tokenCipher，每实例），HEAD 同头空 body；URL 解析兜底也经同一包装层补全局安全头。
- **框架级错误**：非法百分号/超长参数在路由匹配前按外部字面前缀输出旧协议响应（不落 3.0 JSON），
  非外部路径（含 `/api/host/reportx`）仍走统一 400/414 出口。
- **`/health`、`/deck`**：沿用 B0；`/deck/api/v1/*` 管理面、`/deck/api/host/*`、`/deck/i/*`、
  `/deck/status-page/*` 与根同实现；`/deck/agent/**` 不公开。

明确允许的新增：`x-request-id`、B0/B1 全局安全头（nosniff/referrer/x-frame/permissions/HSTS）。
未新增 CORS、重定向、`Content-Disposition`（短链）、307/308 或 3.0 JSON 错误体。

## 4. 数据与版本

- 3.0 baseline 42 表；B4 不新增表/列。`hosts`/`service_monitors`/状态页 settings 保留；
  `host_samples`/`host_install_links`/`service_heartbeats` 按 B2 reset。
- 主机上报成功写 `host_samples` 与 `hosts.last_seen_at/last_seen_ms/last_ts/last_sample_json/
  last_agent_version`（同事务）；状态页 token/slug 从 settings 读取并用平台 crypto 解密。
- 删除主机显式级联 samples/links；删除监控级联 heartbeats；目标/类型变更清心跳、可用率并
  `target_version+1`。
- 采集器版本只来自 `src/shared/agent-version.js`（`3.0.0`）；应用版本读 `package.json`；
  `/health` 返回应用版本。
- B4 新文件不 import 旧 `src/db.js`、`src/infra/crypto.js`、`src/infra/paths.js`、`src/logs.js`、
  `src/auth.js`、`src/notifications.js`、旧 `src/http/*` 与旧监控单例（递归 import 图测试 0 命中）；
  公开 URL 解析/可信代理判断由组合根 `fastify-app.js` 构造 seam 注入 `b4-services`，B4 模块
  （含 `report/upgrade.js`）不 import 旧 `src/infra/public-url.js`（import 图断言 0 命中）；
  复用纯规则：`monitor-hosts/{validation,install-command,install-script,offline-package,rate-limiter}.js`、
  `monitor-services/{validation,target-guard,public-status-page,probe-ping}.js`、
  `vm-metrics/{query-range,prometheus,cache,config,client,queries}.js`。
- 旧 `public-status-page.js` 重构为纯渲染/授权规则；旧 HTTP 装配与旧测试通过
  `public-status-page-legacy.js` 注入旧 crypto 保持行为。`monitor-hosts/install-command.js`
  不再 import 旧 `token.js`，token 格式常量移到 `src/shared/host-token.js`。
- token 格式按 01 §6.1 恢复严格 `hk_` + 32 位字母数字（旧 `{32,}` 放宽不再接受）；生成器仍
  固定 32 位，公开 token 格式对正常设备零变化。
- `HOST_AGENT_ASSET_DIR` 现在显式拒绝相对路径（启动失败），绝对路径归一化后作为只读回退根。
- 主机/监控/状态页多步写使用事务或合并单条 UPDATE：host 普通字段 + autoUpdate 一条语句、
  monitor 目标替换 + 字段更新同一事务、state page 多设置同一事务、rotate token 密文+hint
  同一事务；失败整体回滚。短链兑换的成功审计移到脚本生成成功之后。

## 5. 契约与类型

- `src/http/fastify/contracts/b4-{common,hosts,monitors,status-pages}-contracts.js`：纯常量，
  运行期 schema 与 OpenAPI/TS 共用；响应 schema 注册前内联 `$ref`。
- `npm run contract:generate` → 95 路径 / 119 操作；连续两次与 committed 产物一致。
- 管理面全部 `auth:true`、无 `csrf:false`；外部路由显式 `auth:false` + `config.external:true`；
  report 未使用正则/前缀放行 `/api/*`。

## 6. 测试策略与证据位置

- 定向套件：`test/fastify-b4-*.test.js`（hosts、monitors、host-report、agent-assets、
  install-links、status-page、streaming-head、data、contracts）。
- 外部面一律真实回环端口（`app.listen({port:0})`）+ raw socket/HEAD/流式；管理面 inject 为主，
  下载与流式用真实端口。
- 旧监控回归 `test/monitor-*.test.js` 保持全绿；B1/B2/B3 契约计数同步更新为 119/95。
- 真实命令、通过计数与原始响应片段见任务 `03-dev.md` 与测试阶段 `04-test.md`。
- 0 真实外网、0 真实通知、0 生产写；全部临时 `DATA_DIR`/夹具 key/临时资产根。

## 7. 旧 → 新不兼容（摘要）

管理路由全部改为 `/api/v1/*`，旧 `/api/hosts*`、`/api/monitors*`、`/api/monitors/status-page*`
在新应用 404；响应统一 `{data}`/`{data,pagination,meta}`；分页 50/200；删除 `confirmName`
改 query 并返回 204；monitors 启停改 `PUT /enabled` 严格布尔；错误统一
`{error:{code,message,fieldErrors,requestId,details?}}`；未知字段/参数 422；审计动作统一为
`host.*`/`monitor.*`/`status_page.*`。详细旧→新见 `03-dev.md`。

## 8. 已知限制与 B5/B6/B7 输入

- B4 不启动服务探测调度、通知派发、主机采样/短链清理后台任务；report 的 VM 入队默认 no-op，
  B7 接线。
- 3.0.0 正式签名产物由发布流程构建；B4 用临时夹具验证协议，`.sig` 只校验形状。
- 公开状态页不新增限流（保持旧契约）；30 秒缓存吸收高频。
- 外部面默认不记访问日志（B1 L1/L2 未冻结）；启用前需先处理 `%3F` 残留。
- B5：外部面插件模式（逐方法显式注册、协议原生错误、hijack 流式/HEAD、不进 OpenAPI）可复用。
- B6：`web/src/lib/contracts/generated.ts`；hosts/monitors 分页/meta；token 只 reveal；
  monitors 用 `/enabled`；删除 query/204；旧字段/路径兜底删除。
- B7：接线探测/通知/采样与短链清理；删除旧监控模块/路由；更新 `docs/architecture.md`。

## 9. 安审返工（2026-12-05）

| 项 | 处置 | 证据 |
| --- | --- | --- |
| C1 frameworkErrors 外部面（中） | 新增 `src/http/fastify/external-framework.js`：严格字面前缀 + `/deck` + 逐方法协议原生响应；内部 `/api/v1` 语义不变 | `test/fastify-b4-framework-errors.test.js` 真实端口 `%zz`/超长/HEAD/405/近似前缀 |
| C2 offline HEAD 整读 | HEAD 改为 stat-only（安装脚本+两个二进制存在性），不读取/哈希 | `test/fastify-b4-streaming-head.test.js` 补丁计数断言 0 读取流 |
| C3 状态页 URL 兜底 | 兜底也走 `wrapStatusPageResponse`，补全局安全头 | `fastify-b4-framework-errors.test.js` 单测断言头集合 |
| C4 token 放宽 | `HOST_TOKEN_PATTERN` 恢复严格 32 位 | `test/fastify-b4-host-token.test.js` 31/33/36 负例 |
| C5 public-url import | 组合根构造 seam 注入；`upgrade.js` 零 import；`b4Env` 可按 app 注入信任模型 | import 图断言 + report 可信/不可信代理用例 |
| C6 外部 500 | 保持纯文本 500 + 安全头，不 JSON | `fastify-b4-framework-errors.test.js` 异常时钟用例 |
| C7 key 缺失 update | 已有密文时先校验 key，503 固定文案，不写设置 | `fastify-b4-status-page.test.js` key 缺失/不可解密两例 |
| C8 兑换审计顺序 | 链接消费 + 脚本生成成功后才写 `success` | `fastify-b4-install-links.test.js` 损坏密文用例 |
| C9 多步写原子性 | host 单条 UPDATE；monitor/状态页/rotate 事务；失败回滚 | host/monitor/status-page 触发器回滚用例 |
| C10 相对路径表述 | `HOST_AGENT_ASSET_DIR` 显式拒绝相对路径 | `fastify-b4-data.test.js` 绝对/相对用例 |

残余：offline GET 仍在首个 tar 块前流式哈希两个二进制（未缓存），HEAD 已无放大；首个 GET
校验/首块时间受磁盘与哈希速度影响，B5 前如需进一步优化可缓存哈希或合并读取。

## 10. 脱敏声明

本报告、契约产物、代码与测试未包含真实 token/密钥/私钥/App Secret/密文/真实公开 slug/域名/
生产路径；夹具使用 `example.test`、TEST-NET、`127.0.0.1` 与合成哨兵。
