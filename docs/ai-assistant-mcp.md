---
status: current
owner: dev
updated: 2026-12-18
canonical_for: ["ai-assistant-mcp"]
supersedes: []
---

# AI 助手与 MCP：现状与边界

本文档回答「AI 助手有没有接入 Sub-Deck 自己的 MCP 去调试」这一现状问题，并固化可核对的代码事实。结论先行：

> **部分成立（仅共用工具注册表 / 执行器）；按 MCP 协议口径不成立；本轮未实现 MCP client。**
> AI 助手**没有** MCP transport/client，也不会调用 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`。
> 它与内置 MCP server 共用同一套工具注册表与执行器，因此能力来源相同、**功能等价但不走 MCP**。

- 适用范围：网页 AI 助手（`/api/v1/ai/chat`）、内置 MCP server（`/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`）。
- 文档基线：当前代码与 `package.json` 版本；工具数量与名称契约以 `AI_TOOL_REGISTRY` 与对应契约测试为准。
- 本项（#4）性质：只做现状说明与文档固化；不改 MCP、鉴权、计费、路由或工具代码。

## 1. AI 助手的实际调用链

网页 AI 助手走的是进程内 function calling，不是 MCP：

1. 浏览器调用管理 API `POST /api/v1/ai/chat`。
2. 路由在 `src/http/fastify/routes/b5a-ai-chat-routes.ts` 由 surface 插件统一注册，契约在 `src/http/fastify/contracts/b3c-contracts.ts`；默认 `auth: true`，先经过会话 guard。
3. `src/http/fastify/routes/b5a-ai-chat-routes.ts` 的 `handleChat` 通过 `src/modules/b5a/ai-chat/service.ts` 调用 `runAiChat`。
4. `src/modules/ai-assistant/chat.ts` 的 `runAiChat` → `requestAgentResponse` 把 `AI_TOOL_SPECS` 作为 OpenAI `tools` 发给助手配置的上游模型；模型返回 `tool_calls` 后，循环调用 `executeAiTool(name, arguments, ctx)`。
5. `src/modules/ai-tools/executor.ts` 的 `executeAiTool` 直接在同进程内调用 `HANDLERS[name]`，把结果作为 `role: "tool"` 消息回填给模型。

这条链路上没有 MCP 客户端、没有 JSON-RPC 传输、没有对 `/mcp*` 的 HTTP 调用：

- `src/modules/ai-assistant/` 与 `src/modules/ai-tools/` 中没有 `mcp-gateway`、`mcp-server`、`mcp-tokens` 的导入；出现的 `mcpExposed` 只是工具注册表的暴露标记，`Sub-Deck-MCP/1.0` 只是部分工具请求上游时使用的 User-Agent 字符串。
- 助手能访问外部网络的工具（`fetch_url`、`fetch_raw` 等）使用 `src/modules/ai-tools/io.ts` 注入的 `assertSafeUrl`（实现来自 `src/modules/tvbox/core/index.ts`），默认拦截本机 / 内网地址，不携带浏览器 Cookie 或管理端会话。
- 上游模型不支持 function calling 时，`chat.ts` 会回退到 `runLegacyAiChat` 的单次 JSON 协议；这仍然不是 MCP。

## 2. 与内置 MCP 的共用关系

两条入口共用同一份工具定义与同一套执行函数：

- `src/modules/ai-tools/registry.ts` 用 `AI_TOOL_SPEC_DEFINITIONS` + `TOOL_META` + `HANDLERS` 构造 `AI_TOOL_REGISTRY`，再由 `toOpenAiSpec` 派生 `AI_TOOL_SPECS`。
- 每条注册记录同时声明：OpenAI schema、MCP schema（`toMcpTool`）、处理器、中文名、调用描述、结果摘要、分类、风险、Scope、是否对 MCP 暴露、默认开关。
- 内置 MCP（`src/modules/b5b/mcp/builtin-config.ts` 与 `profiles.ts`）使用 `AI_TOOL_REGISTRY`，用 `getEffectiveTools`、Profile、工具开关与依赖状态生成 `tools/list`。
- MCP 网关（`src/modules/b5b/mcp/gateway/tools-call.ts`）的 `executeBuiltinCall` 在鉴权、Profile、工具开关、参数与限流校验通过后，调用同一个 `executeAiTool(name, args, createAiToolContext({ data }))`。

因此：

- **共用**：工具注册表（`AI_TOOL_REGISTRY`）、执行器（`executeAiTool` / `HANDLERS`）、参数 schema、结果截断与错误结构。
- **不共用**：入口协议与边界。AI 助手是登录后的管理 API + 进程内 function calling；MCP 是对外的 JSON-RPC over HTTP/SSE 端点 + Bearer Token + Profile / 端点 / 工具开关 / 限流 / 审计。
- MCP 只是在同一批工具之上增加了一层协议与访问控制适配，不是 AI 助手的运行时依赖。

内置 MCP 页面自身的提示也明确写着：`MCP 只暴露非写工具；propose_* 与管理写工具不会出现在 tools/list。网页 AI 不受此开关影响。`（`src/modules/b5b/mcp/builtin-config.ts` 的 `getMcpToolConfigForClient` notice。）

- 新增 AI 工具的注册规范见 `docs/coding-standards.md` 第 26 节：新功能默认同时暴露给 AI 助手与内置 MCP；写操作只做提案，MCP 不暴露写工具。

## 3. 工具数量与差异

### 3.1 AI 助手：25 个工具

`AI_TOOL_REGISTRY` 共 25 条记录，`AI_TOOL_SPECS` 会把这 25 条全部作为 function calling 声明提供给助手（是否成功执行还受任务预算与上游能力限制）：

| 类别 | 数量 | 工具 | 风险 |
| --- | --- | --- | --- |
| 本地只读 | 12 | `list_tvbox_resources`、`get_tvbox_resource`、`validate_tvbox_config`、`list_resources`、`list_aggregates`、`get_aggregate`、`list_subscriptions`、`analyze_mihomo_rules`、`get_recent_issues`、`get_app_help`、`read_resource_content`、`validate_resource` | `read` |
| 联网只读 | 9 | `fetch_url`、`inspect_site`、`probe_tvbox_api`、`test_ai_model`、`inspect_tvbox_resource`、`fetch_raw`、`inspect_page_structure`、`test_tvbox_site`、`test_legado_book_source` | `network` |
| 写提案 | 4 | `propose_create_resource`、`propose_update_resource`、`propose_merge_tvbox_sites`、`propose_remove_tvbox_sites` | `write` |

合计：**12 本地只读 + 9 联网只读 + 4 写提案 = 25**。

写提案的行为：

- 4 个 `propose_*` 在注册表中标记 `mcpExposed: false`、`defaultEnabled: false`、`risk: "write"`。
- 它们只把待确认动作放进 `ctx.actions`，由 `finalizeAgentResult` 返回 `actions` / `proposal` / `newResource`；真正的创建、保存、删除仍由用户在网页确认后走普通资源 API。
- 助手不会直接写库、不会绕过资源校验，也不会调用 MCP 的写工具（当前没有暴露写工具；写能力目标见 §3.3）。

### 3.2 内置 MCP：暴露 21 个只读工具，默认可用 21 个

`src/modules/b5b/mcp/profiles.ts` 的 `builtinToolStats()` 给出代码口径：

- `total = 25`：注册表全部工具。
- `exposed = 21`：`mcpExposed && risk !== "write"`，即 25 − 4 个写提案。
- `readonly = 12`：`mcpExposed && risk === "read"`，对应 `readonly` Profile 可用的本地只读工具。
- `available = getEffectiveTools({ profile: "full" }).length`：再叠加工具开关与依赖过滤后的实际可用数；默认全部非写工具可用，为 **21**。

`getEffectiveTools` 的过滤链（全部条件同时成立才进入 `tools/list`）：

1. `tool.mcpExposed` 为真且 `tool.risk !== "write"`；
2. Profile 允许：`profileAllows(profile, tool)`，`readonly` 只允许 `risk === "read"`；`builder` / `full` / `admin` 允许全部非写工具；
3. 分类与单工具开关：`isToolEnabled(tool, prefs, categories)`；
4. 依赖可用：`toolDependencyStatus(tool)`（当前内置工具均无额外外部依赖，全部可用）；
5. Token 的 `toolScope`：非空时只允许列出的工具名。

四个 Profile（`readonly` / `builder` / `full` / `admin`）在 `MCP_PROFILE_DEFS` 中全部标记 `readonly: true`；`admin` 也不获得 `propose_*` 或任何写工具。

### 3.3 写能力目标（未实现）

当前代码没有 MCP 写工具；以下为产品要求，落地前不得声称已支持：

- Token 增加显式 `write` scope，默认仍为 `read`；只有创建 / 轮换时明确勾选“允许写入”的 Token 才会在 `tools/list` 看到写工具。
- `create_*` / `update_*` 在 `write` scope 下可调用；删除、批量覆盖、修改设置 / Token 等破坏性操作额外要求 `admin` scope 与二次确认参数（如 `confirm` 传对象 slug / 名称）。
- 写工具复用资源 / 聚合等模块 service、校验与事务，不重写业务；每次写调用写 `mcp.write` 审计（参数摘要、before / after、结果）。
- 只读 Token 不出现写工具；现有 Token 保持只读，不做自动升级。

详见 `docs/coding-standards.md` 第 26 节。

## 4. 鉴权、权限与限流差异

| 维度 | 网页 AI 助手 | 内置 MCP |
| --- | --- | --- |
| 入口 | `POST /api/v1/ai/chat`（管理 API） | `POST/GET /mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` |
| 认证 | 登录 session：`cd_session` Cookie（`HttpOnly` / `SameSite=Lax`，`src/modules/auth/core/service.ts`） | 仅 `Authorization: Bearer sk-…`；拒绝 Cookie / 查询参数（`src/modules/b5b/mcp/token-service.ts` 的 `authenticateMcpRequest`） |
| 凭据形态 | 管理员登录会话，不暴露给模型 | `sk-` + 48 位 base62（共 51 字符），只存 SHA-256 哈希 + 12 位前缀，明文仅在创建 / 轮换响应出现一次；旧 `sdk_<8hex>_<48hex>` Token 继续有效 |
| 绑定 | 无端点绑定；一次登录可访问全部管理 API | Token 的 `endpoint_type + endpoint_id` 在生命周期内不可变，必须与 `/mcp/s/<slug>`（resource）或 `/mcp/g/<slug>`（aggregation）匹配，否则 403 `token_endpoint_mismatch` |
| Scope / Profile | 管理员权限，由路由与 handler 自行限制 | 当前 scope 创建时固定写入 `'read'`；Profile 固定 `readonly` / `builder` / `full` / `admin`，均无写能力；`toolScope` 可进一步限定工具名单。目标（§3.3）：增加显式 `write` scope 与可写 Profile，默认仍只读 |
| 限流 | 由管理 API 自身的登录 / 请求策略约束，不按 MCP Token 计 | `tools/call` 四维限流：每 IP 120/分钟、每端点 300/分钟、每 Token **默认 60/分钟，可配 1–600**、普通工具 60/分钟、联网工具 30/分钟；GET SSE 并发流上限每 Token 5、每端点 50、每实例 200（429 `stream_limit_exceeded`），新建连接限流每 IP 60/分钟、每 Token 30/分钟（429 `rate_limited`）；均带 `Retry-After` 并写 `mcp.rate_limited` 审计 |
| 审计 | `ai.chat` 记录任务类型、目标资源等摘要 | `mcp.call` / `mcp.denied` / `mcp.rate_limited` 等，记录端点、Token、工具、参数摘要、结果、耗时；不写 Token 明文 / 哈希 / 完整参数 |

Subdeck 生成的 `sk-` 令牌用于访问 Subdeck 自身（MCP 端点 / 公开链接），不是上游模型服务商 API Key，不要混用。

限流常量与校验：

- `src/modules/b5b/mcp/constants.ts`/`token-service.ts`：`MCP_TOKEN_RATE_DEFAULT = 60`、`MCP_TOKEN_RATE_MIN = 1`、`MCP_TOKEN_RATE_MAX = 600`，`normalizeMcpRateLimit` 对越界值返回 400 `invalid_rate_limit`。
- `src/modules/b5b/mcp/gateway/state-rate-limit.ts` 与 `constants.ts`：`MCP_IP_RATE_PER_MINUTE = 120`、`MCP_ENDPOINT_RATE_PER_MINUTE = 300`、`MCP_TOOL_RATE_PER_MINUTE = 60`、`MCP_NETWORK_TOOL_RATE_PER_MINUTE = 30`；Token 桶使用 `Math.min(600, Math.max(1, Number(token.rate_limit) || 60))`。

## 5. 计费口径

### 5.1 AI 助手不计入 AI 网关计费 / 预算

- 助手使用「AI 助手 → AI 设置」中单独保存的上游配置（`src/modules/b5a/ai-chat/service.ts` 注入的 `readAiConfig`，请求构造在 `src/modules/ai-assistant/chat-client.ts`），与「资源配置 → AI 模型」和 `/ai/<slug>` 网关是两套配置。
- 助手调用不经过 AI 网关（`src/modules/ai-gateway/`），不会写入 `ai_usage_counters`（计费 / 预算计数由 `src/modules/ai-gateway/usage/counters-factory.ts` 的 `recordAiUsage` 负责），也不受聚合 / 模型日 / 月预算拦截。
- 助手只有任务级预算：`src/modules/ai-assistant/budgets.ts` 的 `AI_TASK_BUDGETS`：
  - `chat`：6 轮 / 12 次工具调用 / 170s；
  - `diagnose`：10 轮 / 20 次 / 240s；
  - `generate_source`：16 轮 / 30 次 / 300s（未确认代理超时前压到同步上限 180s）。
- 助手响应中的 `usage` 只是本次上游返回的用量摘要，不进入 Sub-Deck 的 AI 消耗报表与计费预估。实际费用由助手上游服务商按其账单结算。

### 5.2 MCP 工具调用不计费

- `src/modules/b5b/mcp/gateway/tools-call.ts` 的执行路径没有引入 AI 计费/预算，也没有 `recordAiUsage`、`ai_usage_counters` 或费用计算。
- MCP 侧只记录限流与审计（`mcp.call`、`mcp.rate_limited`、`mcp.denied`），不写 AI 计费 / 预算数据，不出现在「统计与日志 → AI 消耗」。
- 联网工具访问第三方服务时，第三方可能按其自身规则计费（例如第三方 API），但这不属于 Sub-Deck 的 AI 网关计费口径。

## 6. 安全边界

1. **AI 助手拿不到 MCP Token。**
   - 助手的工具集中没有 MCP Token 工具；`src/modules/ai-tools/` 与 `src/modules/ai-assistant/` 没有引用 MCP Token 模块（`src/modules/b5b/mcp/token-service.ts` 等）。
   - MCP Token 管理 API（`/api/v1/mcp/tokens` 等，`src/http/fastify/routes/b5b-mcp-tokens-routes.ts`）全部 `auth: true`，只接受管理员 session；Token 明文只在创建 / 轮换响应出现一次，列表只返回前缀。
   - 即使模型要求抓取管理 API，助手可用的 `fetch_url` / `fetch_raw` 走 `assertSafeUrl`，默认阻断本机 / 内网，且不带 `cd_session` Cookie 或 `Authorization`，无法完成 session 鉴权。
2. **写操作只能生成提案。**
   - 4 个 `propose_*` 工具只把动作写入 `ctx.actions`；用户必须在网页确认后才走普通资源 API 落库。
   - MCP 侧 `profileAllows` 与 `getEffectiveTools` 双重排除 `risk === "write"` / `mcpExposed === false` 的工具；即使 Token 的 `toolScope` 写了 `propose_*`，`getBuiltinToolState` 也会按 `profile` / 端点开关返回 `tool_disabled`。
3. **工具开关互不影响。**
   - MCP 的 Profile / 分类 / 单工具开关只影响 `/mcp*` 的 `tools/list` 与 `tools/call`；网页 AI 助手始终按 `AI_TOOL_SPECS` 使用 25 个工具（受任务预算约束）。
4. **密钥不进入模型与前端。**
   - MCP Token、AI 上游 Key、聚合访问密钥均不出现在工具参数 schema（`additionalProperties: false`）或工具结果中；资源不再有访问密钥与公开路径，资源工具只返回内部 slug/摘要；审计只写摘要。

## 6.1 MCP 工具治理（2.5.0）

- **传输、超时与流控**：`ws`/`wss` 上游连接固定安全校验阶段解析并放行的 IP（每连接独立 undici dispatcher；自定义 lookup 仅返回已校验地址、族不匹配/空集合 fail-closed；`wss` 保留原域名 Host/SNI 与证书校验；`allowPrivate=true` 仍可连回环/私网但不豁免协议/userinfo/rebinding 边界）。上游 SSE 支持 LF/CRLF/CR、跨块分隔、多行 `data` 与 EOF 尾块刷新，事件 `id` 拒绝控制字符/超长值；成员 `timeout`（1–300 秒）对工具列表刷新、巡检与工具调用生效，连接/初始化/请求/分页共享统一 deadline 且逐页递减，重复 cursor 立即截断并标记 `truncated`（保留 100 页/1000 工具上限）。内置工具 `tools/call` 支持控制参数 `timeout_ms`（1–300 秒夹取，默认 60 秒；不参与未知参数校验、不透传给未声明该参数的工具有效参数），超时与客户端断开均通过 AbortController 中止底层工具/fetch，返回既有超时形状并审计一次。GET SSE 心跳周期重新读取持久化 Token/端点状态，过期/撤销/轮换/停用/到期时发送最终 `notifications/tools/list_changed`（`reason`: `token_expired` / `token_revoked` / `token_rotated` / `endpoint_disabled`）后关流并释放并发槽位与定时器。MCP 聚合到期扫描只按端点关闭到期聚合的流，不调用全局 `closeAll`。
- **外部 Token 工具范围**：资源服务器（`id>0`）与聚合 Token 创建时由 `toolScope`（工具名数组）决定可调用工具；缺省或 `[]` 表示“全部启用的工具”，非空时必须逐个匹配已发现且已启用的工具，未知/未启用返回 400（`unknown_tool` / `tool_disabled`，字段 `toolScope`）。内置 `subdeck`（`id=0`）仍使用 Profile；外部端点的 `profile` 不参与工具过滤，UI 不提供 Profile 选择控件（保留一行说明：外部端点不使用 Profile）。
- **巡检与告警**：现有 5 分钟 `startMcpBackgroundRefresh()`（`src/modules/b6a/tasks.ts`）通过 `src/modules/b5b/mcp/check-service.ts` 的 `checkResource` / `checkMember` 同时记录资源与聚合成员的 `last_check_status` / `last_check_at` / `last_error` / `last_error_code`，失败派发 `mcp_check_failed`；恢复后清理该对象的事件去重状态，不发恢复通知。`last_error` 先脱敏再落库/返回，最多 200 字符；`last_error_code` 单独保存稳定类别，不受截断影响。单项失败只记录并继续，不影响进程与其他后台任务。
- **工具变更**：手动检查与巡检只在完整工具列表（`on`、无冲突、未截断、工具数 > 0）时替换缓存并比较工具名集合，响应提供 `diff: { added, removed, toolCount }`（顶层与 `result.diff` 同时存在）；新增工具默认关闭，已删除工具清理对应 `mcp_tool_prefs` / `mcp_aggregation_tools` 开关，不再可调用；变化派发 `mcp_tools_changed`。`warn`/`bad` 保留旧缓存与旧开关，不返回 added/removed。后台巡检（`runMcpPatrolCycle`，由 `startMcpBackgroundRefresh` 调用）在完整成功且确有工具新增/删除时，还向受影响端点的已连接 SSE 流各广播一次标准 `notifications/tools/list_changed`（仅资源端点自身或包含该成员的聚合端点；无关/内置流不收到；无变化、检查失败、结果因配置变化被丢弃或端点停用不广播；载荷不含工具名/URL/slug/token）。
- **分组与只读预设**：外部工具按名称首个 `__` 前缀分组，无前缀归入“其他”；组级开关作用于整组已知工具。只读判定优先 `annotations.readOnlyHint === true`；显式 `false` 是权威（不进入预设），仅注解缺失时按名称分段推断并标注“推断·需复核”。预设只改前端草稿，保存仍走既有 `PUT .../tools`，调用侧继续按 `prefs` + `toolScope` 校验。
- **工具试调用**：`POST /api/v1/mcp/servers/:id/actions/test-call`（管理员 session），body `{ tool, arguments, timeoutMs, confirm }`；仅资源服务器 `id>0` 且工具已保存启用；非 `readOnlyHint === true` 必须 `confirm: true`。请求体 ≤256KB；`timeoutMs` 仅接受 JSON number 整数（字符串、布尔、对象、数组、小数等返回 400 `invalid_params`），夹到 1000–300000，缺省/`null` 默认 60000；结果默认截断到 20,000 字符，`fetch_url` / `fetch_raw`（`name` 或 `originalName`）截断到 64,000 字符，响应返回 `truncated` / `resultChars` / `durationMs`。错误码：`tool_not_found`、`tool_disabled`、`confirmation_required`、`invalid_params`，上游失败以 HTTP 200 `{ ok:false, errorCode }` 返回（`network` / `timeout` / `response_too_large` / `upstream_error` / `unknown`）。结果不持久化、不写通知、不更新 Token 使用时间或限流。
- **权限与脱敏**：巡检/通知正文只含对象名、稳定错误类别、工具数量与截断后的工具名；试调用审计 `mcp.test_call` 每次尝试记录服务器 id/名称、工具名（解析到时）、耗时、状态（`ok` / `error` / `timeout` / `denied`）、错误码、截断标记与参数键名（最多 12 个、每个 ≤64 字符）。已通过管理员会话鉴权且已定位到有效资源服务器的请求，即使被参数/确认/工具校验拒绝也写 `denied`：`errorCode` 依次取业务错误码（`invalid_params` / `tool_not_found` / `tool_disabled` / `confirmation_required` 等）、413 `payload_too_large`、400 `invalid_json`、兜底 `denied`；401、内置 `id=0` 与未知服务器 404 不写审计。审计只记录键名，不记录参数值、body、URL、Token、header。所有新请求继续走既有 SSRF 校验与上游凭据边界（`assertSafeTarget`、`assertSafeUrl`），不输出上游 URL / host / Authorization / Token / 参数值。
- **通知事件**：`NOTIFICATION_EVENTS` 由 6 类增为 8 类（`mcp_check_failed`、`mcp_tools_changed`，排在 TVBox 之后、AI 预算之前）；已有渠道保持原勾选，不自动补新事件，新渠道默认全选。

## 6.2 插件管理不暴露给 AI 助手 / MCP（豁免登记）

L1 受限转换插件的管理接口（`/api/v1/plugins*` 的列表、详情、官方示例、安装、更新、绑定、启停、卸载、试运行）**不注册**为 AI 助手工具，也不暴露到内置 MCP 工具面；`AI_TOOL_REGISTRY` 工具数量保持 25（AI 助手）/ 21（MCP 暴露且默认可用）不变。

- **理由**：插件管理会读取不可信插件源码、安装并执行第三方代码、改变公开规则输出，属于高风险管理员操作；AI 助手与 MCP 只读工具面不应触达触发代码执行或改写公开输出的能力，避免模型建议或间接调用绕过管理员显式风险确认。
- **影响**：AI 助手与 MCP 调用方不能查看、安装、试运行、绑定或启停插件；既有工具清单、schema、鉴权与限流不变，`GET/POST/PUT/DELETE /api/v1/plugins*` 仅管理员 Cookie 会话 + CSRF 可用（PAT 一律 403）。
- **替代**：管理员在「设置 → 插件」界面操作；插件文档见 `docs/plugins.md`，API 摘要见 `docs/api-reference.md`。

## 7. 后续建议（本轮不实现）

若要让 AI 助手用 Sub-Deck 自己的 MCP 做调试，必须**单独立项**并升级为风险「**极高**」。最小范围建议：

- 只做 `tools/list` + `tools/call` 的只读调用，不做 `initialize` 之外的上游编排；内置端点优先（`/mcp/s/subdeck`），不接外部 MCP。
- Token 获取、保存与轮换必须明确：建议使用独立的短期、端点绑定 Token，只注入服务端内存，不进入模型上下文、前端缓存、日志或截图；需定义 Token 由谁签发、何时撤销、轮换后旧值失效策略。
- 该调试场景固定 `read` scope，并用 `toolScope` 限定工具；写工具不注入助手。MCP 对外写能力另按 `write` scope 设计（见 §3.3）。
- 仅允许 loopback / 白名单地址，防止借 MCP 客户端绕过 SSRF 边界；复用现有 `assertSafeUrl` 与端点校验。
- 受助手任务预算（轮次 / 工具次数 / 时间）与 MCP 四维限流双重约束，避免“助手 → MCP → 助手工具”放大调用。
- 补 MCP 专项安全审查：Token 生命周期、端点绑定、审计可追溯、错误脱敏、恶意工具结果注入、Prompt Injection 与工具结果截断。
- 先决定计费口径：是否把 MCP 调用计入 AI 网关预算 / 用量，或明确“不计费、只审计”。

本轮明确不做上述任何改动：不包含 MCP / 鉴权 / 计费代码改动，只有文档与契约测试白名单同步。

## 8. 代码证据索引

| 事实 | 代码位置 / 符号 |
| --- | --- |
| AI 工具定义与注册表 | `src/modules/ai-tools/registry.ts`：`AI_TOOL_REGISTRY`、`AI_TOOL_SPECS`、`HANDLERS` |
| AI 助手 function calling | `src/modules/ai-assistant/chat.ts`：`AI_TOOL_SPECS`、`executeAiTool`、`requestAgentResponse`、`runAgentLoop`、`runLegacyAiChat` |
| 工具执行器 | `src/modules/ai-tools/executor.ts`：`executeAiTool`、`createAiToolContext` |
| 注册表 / MCP schema | `src/shared/tool-registry.ts`：`createToolRegistry`、`toOpenAiSpec`、`toMcpTool` |
| 内置 MCP 工具过滤 | `src/modules/b5b/mcp/builtin-config.ts`/`profiles.ts`：`getEffectiveTools`、`profileAllows`、`isToolEnabled`、`toolDependencyStatus`、`builtinToolStats`、`getMcpToolConfigForClient` |
| MCP 端点与调用 | `src/modules/b5b/mcp/gateway/**`：`parseMcpPath`、`handleMcpEndpoint`、`listBuiltinTools`、`executeBuiltinCall`（调用 `executeAiTool`） |
| MCP Token | `src/modules/b5b/mcp/token-service.ts`：`generateToken`、`authenticateMcpRequest`、`normalizeMcpRateLimit`、`normalizeToolScope`、`MCP_TOKEN_RATE_*` |
| MCP 巡检 / 工具 diff | `src/modules/b5b/mcp/check-service.ts`：`createCheckService`、`sanitizeCheckError`、`computeToolDiff` |
| MCP 后台巡检 | `src/modules/b6a/tasks.ts`：`startMcpBackgroundRefresh`（首跑 30 秒、复用 5 分钟定时器）；`src/modules/b5b/mcp/check-service.ts`：`checkResource`、`checkMember` |
| 工具试调用 | `src/modules/b5b/mcp/test-call-service.ts`：`handleTestCallMcpServer`；路由 `src/http/fastify/routes/b5b-mcp-servers-routes.ts` |
| AI 聊天路由与会话 | `src/http/fastify/routes/b5a-ai-chat-routes.ts`、`src/modules/b5a/gateway/**`、`src/modules/auth/core/service.ts`（`SESSION_COOKIE = 'cd_session'`） |
| AI 助手任务预算 | `src/modules/ai-assistant/budgets.ts`：`AI_TASK_BUDGETS`、`getAiTaskBudget` |
| 联网工具 SSRF | `src/modules/ai-tools/io.ts`（`assertSafeUrl` 来自 `src/modules/tvbox/core/index.ts`） |
| AI 网关计费 | `src/modules/ai-gateway/usage/counters-factory.ts`：`recordAiUsage`（MCP 网关与 AI 助手均未调用） |

## 9. 文档口径变化（旧 → 新）

| # | 旧 | 新 | 影响 |
| --- | --- | --- | --- |
| 1 | “AI 助手是否接入 MCP”没有明确文档，容易被理解为独立 MCP 客户端 | 明确“未走 MCP transport/client；与内置 MCP 共用工具注册表 / 执行器；功能等价但不走 MCP” | 无 API / 行为变化；仅答复口径变化 |
| 2 | 工具数量未按入口区分 | AI 助手 25 个（12 本地只读 + 9 联网只读 + 4 写提案）；MCP 暴露 21 个非写工具，默认可用 21 | 当前版本下线网页搜索工具，数量与清单按当前注册表 |
| 3 | 鉴权 / 计费差异未集中说明 | session vs Bearer、端点绑定、只读 scope、限流 60/min（1–600）、助手不进入网关计费、MCP 不计费 | 无行为变化 |
| 4 | 后续实现路径未说明 | 若实现需单独立项、风险“极高”，并明确 Token / scope / 端点 / 限流 / 审计 / 写工具边界 | 本轮不实现 |
| 5 | 外部 Token 只展示不生效的 Profile / Scope | 外部 Token 改为工具范围（全部启用 / 自定义），`toolScope` 缺失或 `[]` 明确表示全部启用 | 外部 Token 创建 payload 不再需要 `profile`；已有 Token 范围不变 |
| 6 | 巡检只刷新工具缓存，无状态/告警 | 巡检记录检查状态与错误码，失败/工具变化派发两个新通知事件 | 已有通知渠道不自动勾选新事件 |
| 7 | 手动 check 无工具 diff | 完整列表时返回 `diff` 并清理已删除工具开关 | 响应新增 `diff` 字段，旧客户端可忽略 |
| 8 | 无工具试调用入口 | 新增管理员 `test-call` API 与 UI；真实执行、二次确认、审计脱敏 | 仅资源服务器 `id>0`；内置/聚合不支持 |

**2.5.0 起外部 Token 的工具范围、巡检告警、工具 diff、分组/只读预设与管理员试调用见 §6.1；MCP 公开路径、Bearer 鉴权与内置 Profile 行为不变。**
