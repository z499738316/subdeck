---
status: archived
owner: dev
updated: 2026-12-05
canonical_for: []
supersedes: []
---

# 3.0-B5a AI 网关与 AI 助手迁移报告

- 基线：`90acb8a`（B0–B4 已提交），分支 `feat/fastify-3.0`；应用版本以 `package.json` 为准。
- 范围：`/cc` 22 条外部协议路由 + `POST /api/v1/ai/chat`（根与 `/deck` 双挂载）+ 26 个 ai-tools 的 3.0 数据 seam。
- 非范围：MCP（B5b）、公开订阅输出、前端页面（B6）、生产入口切换/部署（B7）、通知派发接线（B7）。

## 1. 结论

`/cc` 全部 22 条路由以根路径逐方法显式注册（7 方法 × `/cc` + `/cc/*`），`onRequest` 在 body 解析前
`reply.hijack()`，由 `src/modules/b5a/gateway/dispatch.js` 自行完成严格前缀识别、鉴权、CORS、request-id、
探测、错误协议、SSE/二进制/ASR/JSON 大小上限、abort/499 与访问日志。`/cc` 不在 `/deck` 下、不进
OpenAPI/前端类型；`/deck/cc/*` 保持非网关。

AI 助手保持一次性 JSON，改到 `/api/v1/ai/chat`，使用 B1 会话 guard、默认 CSRF、鉴权后 10 次/分钟/IP
限流；26 个工具名称/schema/风险/提案语义不变，数据访问改由 `ctx.data` 注入的 3.0 适配器提供。

3.0 网关 runtime 使用 `initDb()` 连接、平台 crypto、注入 fetch/clock、每 app 实例内存状态；
B5a 可达模块静态 import 图 0 命中旧 `src/db.js`、`src/infra/crypto.js`、`src/settings.js`、`src/logs.js`、
`src/notifications.js`、旧 `public/dispatch.js` 单例与旧网关门面（测试断言）。

契约 registry 恰 96 路径 / 120 操作（新增 `POST /api/v1/ai/chat`），两次生成逐字节一致；`/cc` 0 命中。

## 2. `/cc` 协议冻结清单（摘要，逐条测试见 03/04）

- 全局：CORS 五头逐字；`request-id`/`x-request-id` 同值 UUID 且不采信入站值；OPTIONS 一律 204，
  不鉴权/不查聚合/不读 body/不记日志；聚合 404 先于鉴权；401 带 `WWW-Authenticate: Bearer`；
  四种凭据（`x-api-key`、`Authorization: Bearer`、`x-access-token`、`?token=`）任意匹配，空值不算。
- 路由：`/cc/<slug>`（GET/HEAD 信息、405 `Allow: GET, HEAD`、尾斜杠归一）；`/v1/models`、
  `/v1/models/<model>`（GET/HEAD、no-store、未知 404、非法百分号 400）；`/api/hello` 探测
  （聚合检查后、无凭据 GET/HEAD 200 `{ok:true}`、带凭据照常校验、其他方法不豁免、统计排除）。
- 对话：messages/count_tokens（Anthropic 信封）、chat/completions、responses、responses/compact
  （OpenAI 信封）；JSON 32MB、任意/缺失 Content-Type 仍按 JSON、空 body `{}`、非法 JSON 400、
  超限 413；上游状态映射 400/422→400 停止、401/403/404→502、429→429（保留单行 `Retry-After`）、
  408/504→504、其余 5xx→502；错误体不带上游正文/Key/URL。
- count_tokens：优先上游计数；404/405/501/超时/非法 JSON 回退本地估算并带
  `x-subdeck-token-estimate: 1`；不计费、不发失败通知、不写流式意图；10s 超时；负缓存每实例。
- 非对话：embeddings/rerank/moderations JSON 透传；4xx 保留（408→504）、5xx→502、429 保留
  `Retry-After`；32MB 请求/响应上限。
- 音频：TTS 完整缓冲后返回二进制，`Content-Length` 精确、`no-store`、`input` ≤300 Unicode 码点；
  ASR 只接受 multipart/form-data，boundary 严格解析，预算/并发准入先于读取，25MB/60s，
  并发 2/在途 64MB → 503 + `Retry-After: 2` + `error.code=asr_capacity_exceeded`；
  multipart model 原位改写为命中上游名，文件字节/boundary 不变。
- 图像/视频：`n` 1–10、上游 `data.length` 优先；视频创建返回 `sdv1.<payload>.<sig>` 并改写
  `url/content_url/video_url` 为 `/cc/<slug>/v1/videos/<id>/content`；查询/下载 GET-only（405 `Allow: GET, OPTIONS`）；
  跨聚合/篡改/资源停用 404；下载流式、不落盘、不支持 Range、512MB 上限、保留上游 Content-Type/Length。
- SSE：头 `text/event-stream; charset=utf-8`、`cache-control: no-cache, no-transform`、
  `connection: keep-alive`、`x-accel-buffering: no`；帧顺序/结束事件（`message_stop` / `data: [DONE]`）
  与旧一致；客户端断开停写并取消上游；首帧写出即更新 499 阶段为 `streaming`；
  单事件缓冲上限 8MiB（`MAX_SSE_EVENT_BYTES`，超限按上游流中断处理，不整段缓冲）。
- abort/499：每请求一个 tracker；日志只追加 `abort_stage/abort_upstream_status/
  abort_candidate_index/abort_upstream_attempts` 与 `upstream_key_id/name`，不写普通
  `candidate_index/upstream_attempts`；`first_byte_ms` 真实值不截断；不写请求体/工具参数/完整 IP/
  上游 URL/路径/密钥；客户端断开后不写 `ai_usage_counters`。
- 探测/拒绝/OPTIONS 不写 `ai_usage_counters`、不发通知；`candidate_index` 为候选列表 1 起位置序号
  （未真正发出的候选不写该键），`upstream_attempts` 只计实际发出的上游请求；单请求最多 3 key；
  401/403 冷却 300s、429 30s、5xx/网络 15s，成功清除、不自动禁用；目标冷却读取使用注入 clock。
- `secret.key` 缺失：视频签名 fail-closed（不生成新 key，创建返回固定 503）；旧实现签发的 `sdv1` ID
  用同一公式可验。

## 3. 数据、注入与安全

- runtime：`src/modules/b5a/gateway/runtime.js` 绑定 3.0 `resources`/`aggregates`/`ai_upstream_keys`/
  `ai_usage_counters`/`access_logs`；密钥只从 `ai_upstream_keys` 解密；资源视图复用 B3b 纯映射。
- 每实例状态：冷却、ASR 并发/在途字节、count_tokens 负缓存、权重抽样随机源均在
  `createGatewayState()`（目标冷却读取使用注入 clock）；双 DATA_DIR 双实例互不影响（测试断言）。
- 预算/计数/费用：`createBudgetModule` + `createUsageCounters` 注入 3.0 db/settings/clock；
  节假日表达式计费由 B3a `holidaysService` 注入；通知 seam 默认 no-op，B7 接线。
- 访问日志：B5a writer 同步写 `access_logs`，字段与旧口径一致；路径先去 query/fragment，
  解码一次后再次剥离解码出的 `?`/`#`（覆盖 `%3F`/`%23`），再去尾斜杠、视频签名 `[signed]`；
  `variant` 按旧 writer 截断到 80 字符，并同样剥离编码后的 query/fragment、控制字符与
  `sdv1` 签名 ID（替换 `[signed]`）；探测 `variant='/api/hello'`。
- AI 助手：`src/modules/b5a/ai-chat/service.js` 注入 `settingsService.readAiConfig`、fetch、clock、signal；
  26 个工具的 `ctx.data` 由 3.0 适配器提供（资源/聚合/设置/访问日志/密钥测试/订阅概览），联网工具与
  chat client 共用注入 fetch/signal，不使用全局 fetch；chat client 把客户端断开 signal 与超时 signal
  合并后传给上游 fetch，断开即中止在途请求且不再发起后续轮次；成功才写 `ai.chat` 审计（targetName 走
  `auditName`、用户名取管理员）；不写 `ai_usage_counters`；断开不写成功审计。

## 4. 旧 → 新不兼容（内部管理）

| 旧 | 新 | 说明 |
| --- | --- | --- |
| `POST /api/ai/chat` | `POST /api/v1/ai/chat`（根与 `/deck`） | 新应用旧路径 404，无别名；B6 同版改前端 |
| 错误体 `{error:{message}}`/上游原文 | `{error:{code,message,fieldErrors,requestId}}` | 上游失败固定 `upstream_error`/`timeout` |
| 无 CSRF | 非 GET/HEAD 同源校验，跨站 403 | 同源前端无感 |
| 无路由级限流 | 10 次/分钟/IP，429 + `Retry-After` | 被限流不触达上游 |
| 未知 body 字段忽略 | 422 `validation_failed` | 内部 API 统一 |
| 成功响应顶层字段 | 保持顶层字段（不套 `{data}`） | 明确例外 |

`/cc` 无旧→新；路径/方法/协议行为未改变。

## 5. 测试与证据

- B5a 定向：`test/fastify-b5a-*.test.js`（probe/messages/chat/nonchat/audio/video/external/ai-chat/ai-tools/isolation），
  真实回环端口 + 上游 stub + 临时 `DATA_DIR`/`secret.key`，0 真实外网；含 OpenAI 家族 404 信封、
  视频 content 背压 close、流式断开 0 用量、工具 poisoned global fetch、4 MiB 限读、`%3F` 日志 path、
  `variant` 截断/签名脱敏、chat client 断开 signal 用例。
- 旧 AI 回归：`test/ai-gateway*.test.js`、`ai-nonchat-gateway`、`ai-speech-gateway`、`ai-video-gateway`、
  `ai-protocol`、`ai-tools*`、`ai-budget*`、`ai-assistant*`、`ai-model-types`、`tool-registry` 全绿。
- 契约：`npm run contract:generate` 两次一致；OpenAPI 96 路径/120 操作；`/cc` 0 命中。
- 命令、通过计数与原始响应片段见任务 `03-dev.md` 与测试阶段 `04-test.md`。

## 6. 已知限制与残余

- 通知派发未接线（B7）；B5a 只提供注入 seam，测试为 no-op。
- Sub-Store 订阅概览工具在 3.0 组合根通过 B3b `subscriptions.overview()` 有界桥接；引擎未配置时
  工具返回未配置，其他订阅操作仍由 B6/B7 管理面提供。
- provider 适配（azure/火山/minimax）复用旧纯适配器，B5a 定向测试以 openai 路径 + ASR 为主；
  五 provider 矩阵由旧套件覆盖。
- 60s ASR 读取超时使用真实计时器，未在本批引入可注入读取超时；大 body 边界用声明长度验证。
- 真实 Claude Code/CC Switch/OpenAI SDK、TLS/HTTP2、真实 512MB 下载、生产反代缓冲不在 B5a 测试范围。
- 真实计费表达式依赖 B3a 节假日日历注入；未注入时按无节假日计算。
- AI 助手旧版回退在传入预算时保留 `budget` 字段（`stopReason=legacy_fallback`，旧行为；
  01 原“无 budget”文案已按实测修正）。
- 安全终审剩余低风险（未在本批修改，登记 B5b/B7 或书面接受）：助手工具执行后最终说明失败仍带
  固定前缀+上游异常摘要（C8）、框架级 `/v1/models/%zz` 400 先于聚合 404（C10）、框架级畸形路径不落
  访问日志/插件兜底 500 头不全（C11/C12）、`ai-tools/data.js` 动态 `require` 兜底（C17）、
  web_search 缓存全局（C18）、助手 baseUrl 仅写入时校验（C19）、请求体超限未显式 drain（C21）、
  非对话错误第二遍脱敏为空 secrets（C22）、工具输出上游 host/资源内嵌 URL 可见（C23）。
- 已关闭的返工残余：`access_logs.variant` 截断到 80 并脱敏 token/签名/query（R-01）、
  `fetch_raw` 4 MiB 超限错误码改为 `upstream_error`（R-02）、chat client 接入客户端断开 signal
  并停止后续轮次（R-04）；03-dev.md 返工记录包含对应测试。

## 7. B5b 输入

- 可复用：`createB5aGatewayRuntime`（db/crypto/fetch/clock/state/密钥/预算/计数/签名）、
  `ctx.data` 工具数据 seam、B5a 访问日志 writer、`runAiChat` 注入式核心（client/data/signal/clock）、
  `/cc` 外部框架错误出口模式。
- B5b 仍需：MCP 202/JSON-RPC/Token/限流边界、MCP 工具 Profile 与助手 `mcpExposed` 解耦、
  MCP Token 不进入助手工具上下文。

## 8. 脱敏声明

本报告、契约产物、测试与代码未包含真实 Key/token/私钥/App Secret/密文/真实公开 slug/域名/生产路径；
夹具使用 `example.test`、`127.0.0.1`、合成哨兵。
