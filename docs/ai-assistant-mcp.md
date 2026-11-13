---
status: current
owner: dev
updated: 2026-11-13
canonical_for: ["ai-assistant-mcp"]
supersedes: []
---

# AI 助手与 MCP：现状与边界

本文档回答「AI 助手有没有接入 Sub-Deck 自己的 MCP 去调试」这一现状问题，并固化可核对的代码事实。结论先行：

> **部分成立（仅共用工具注册表 / 执行器）；按 MCP 协议口径不成立；本轮未实现 MCP client。**
> AI 助手**没有** MCP transport/client，也不会调用 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`。
> 它与内置 MCP server 共用同一套工具注册表与执行器，因此能力来源相同、**功能等价但不走 MCP**。

- 适用范围：网页 AI 助手（`/api/ai/chat`）、内置 MCP server（`/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`）。
- 文档基线：2026-11-11；当前版本以 `package.json` 为准。工具数量与名称契约与 1.34.1 相同，仅既有 MCP 成员 slug 与工具名前缀随 P8-R3 全量迁移变化。
- 本项（#4）性质：只做现状说明与文档固化；不改 MCP、鉴权、计费、路由或工具代码。

## 1. AI 助手的实际调用链

网页 AI 助手走的是进程内 function calling，不是 MCP：

1. 浏览器调用管理 API `POST /api/ai/chat`。
2. 路由在 `src/http/routes/ai-admin.js` 中以 `authRoute(...)` 注册，因此先经过登录 session 校验（`src/http/router.js` 的 `route.auth` 分支）。
3. `src/modules/ai-admin/handlers.js` 的 `handleAiChat` 调用 `runAiChat`。
4. `src/modules/ai-assistant/chat.js` 的 `runAiChat` → `requestAgentResponse` 把 `AI_TOOL_SPECS` 作为 OpenAI `tools` 发给助手配置的上游模型；模型返回 `tool_calls` 后，循环调用 `executeAiTool(name, arguments, ctx)`。
5. `src/modules/ai-tools/executor.js` 的 `executeAiTool` 直接在同进程内调用 `HANDLERS[name]`，把结果作为 `role: "tool"` 消息回填给模型。

这条链路上没有 MCP 客户端、没有 JSON-RPC 传输、没有对 `/mcp*` 的 HTTP 调用：

- `src/modules/ai-assistant/` 与 `src/modules/ai-tools/` 中没有 `mcp-gateway`、`mcp-server`、`mcp-tokens` 的导入；出现的 `mcpExposed` 只是工具注册表的暴露标记，`Sub-Deck-MCP/1.0` 只是部分工具请求上游时使用的 User-Agent 字符串。
- 助手能访问外部网络的工具（`fetch_url`、`fetch_raw`、`web_search` 等）使用 `src/modules/ai-tools/io.js` 注入的 `assertSafeUrl`（实现来自 `src/tvbox.js`），默认拦截本机 / 内网地址，不携带浏览器 Cookie 或管理端会话。
- 上游模型不支持 function calling 时，`chat.js` 会回退到 `runLegacyAiChat` 的单次 JSON 协议；这仍然不是 MCP。

## 2. 与内置 MCP 的共用关系

两条入口共用同一份工具定义与同一套执行函数：

- `src/modules/ai-tools/registry.js` 用 `AI_TOOL_SPEC_DEFINITIONS` + `TOOL_META` + `HANDLERS` 构造 `AI_TOOL_REGISTRY`，再由 `toOpenAiSpec` 派生 `AI_TOOL_SPECS`。
- 每条注册记录同时声明：OpenAI schema、MCP schema（`toMcpTool`）、处理器、中文名、调用描述、结果摘要、分类、风险、Scope、是否对 MCP 暴露、默认开关。
- 内置 MCP server（`src/mcp-server.js`）直接 `import { AI_TOOL_REGISTRY }`，用 `getEffectiveTools`、`profileAllows`、`isToolEnabled`、`toolDependencyStatus` 生成 `tools/list`。
- MCP 网关（`src/mcp-gateway.js`）的 `executeBuiltinCall` 在鉴权、Profile、工具开关、参数与限流校验通过后，调用的是同一个 `executeAiTool(name, args, createAiToolContext())`。

因此：

- **共用**：工具注册表（`AI_TOOL_REGISTRY`）、执行器（`executeAiTool` / `HANDLERS`）、参数 schema、结果截断与错误结构。
- **不共用**：入口协议与边界。AI 助手是登录后的管理 API + 进程内 function calling；MCP 是对外的 JSON-RPC over HTTP/SSE 端点 + Bearer Token + Profile / 端点 / 工具开关 / 限流 / 审计。
- MCP 只是在同一批工具之上增加了一层协议与访问控制适配，不是 AI 助手的运行时依赖。

内置 MCP 页面自身的提示也明确写着：`MCP 只暴露非写工具；propose_* 与管理写工具不会出现在 tools/list。网页 AI 不受此开关影响。`（`src/mcp-server.js` 的 `getMcpToolConfigForClient` notice。）

- 新增 AI 工具的注册规范见 `docs/coding-standards.md` 第 26 节：新功能默认同时暴露给 AI 助手与内置 MCP；写操作只做提案，MCP 不暴露写工具。

## 3. 工具数量与差异

> **P8-R3（2026-11-11）**：既有 slug 全量重随机迁移不新增或删除 AI 工具，也不改变本文的数量契约（助手 26、MCP 暴露 22、默认可用约 21，数字均不变）；只有既有 MCP 成员 slug 与聚合工具名前缀 `<成员slug>__<工具名>` 随迁移变化，MCP 客户端需重新拉取 `tools/list`。Token 凭据不变（聚合 Token 的 `toolScope` 前缀同步重写，非轮换）。生产迁移必须先 `--report` 生成清单并以 `--plan` 冻结 apply，默认要求停写并 checkpoint WAL；Token/端点不匹配返回 403 `token_endpoint_mismatch`，端点停用返回 403 `endpoint_disabled`，MCP 客户端应按错误码区分处理。

### 3.1 AI 助手：26 个工具

`AI_TOOL_REGISTRY` 共 26 条记录，`AI_TOOL_SPECS` 会把这 26 条全部作为 function calling 声明提供给助手（是否成功执行还受任务预算与上游能力限制）：

| 类别 | 数量 | 工具 | 风险 |
| --- | --- | --- | --- |
| 本地只读 | 12 | `list_tvbox_resources`、`get_tvbox_resource`、`validate_tvbox_config`、`list_resources`、`list_aggregates`、`get_aggregate`、`list_subscriptions`、`analyze_mihomo_rules`、`get_recent_issues`、`get_app_help`、`read_resource_content`、`validate_resource` | `read` |
| 联网只读 | 10 | `fetch_url`、`inspect_site`、`probe_tvbox_api`、`test_ai_model`、`inspect_tvbox_resource`、`fetch_raw`、`inspect_page_structure`、`web_search`、`test_tvbox_site`、`test_legado_book_source` | `network` |
| 写提案 | 4 | `propose_create_resource`、`propose_update_resource`、`propose_merge_tvbox_sites`、`propose_remove_tvbox_sites` | `write` |

合计：**12 本地只读 + 10 联网只读 + 4 写提案 = 26**。

写提案的行为：

- 4 个 `propose_*` 在注册表中标记 `mcpExposed: false`、`defaultEnabled: false`、`risk: "write"`。
- 它们只把待确认动作放进 `ctx.actions`，由 `finalizeAgentResult` 返回 `actions` / `proposal` / `newResource`；真正的创建、保存、删除仍由用户在网页确认后走普通资源 API。
- 助手不会直接写库、不会绕过资源校验，也不会调用 MCP 的写工具（当前没有暴露写工具；写能力目标见 §3.3）。

### 3.2 内置 MCP：暴露 22 个只读工具，当前可用约 21 个

`src/mcp-server.js` 的 `builtinToolStats()` 给出代码口径：

- `total = 26`：注册表全部工具。
- `exposed = 22`：`mcpExposed && risk !== "write"`，即 26 − 4 个写提案。
- `readonly = 12`：`mcpExposed && risk === "read"`，对应 `readonly` Profile 可用的本地只读工具。
- `available = getEffectiveTools({ profile: "full" }).length`：再叠加工具开关与依赖过滤后的实际可用数；默认未配置搜索 Provider 时为 **21**（`web_search` 因依赖不可用而隐藏），配置 Provider 后为 22。

`getEffectiveTools` 的过滤链（全部条件同时成立才进入 `tools/list`）：

1. `tool.mcpExposed` 为真且 `tool.risk !== "write"`；
2. Profile 允许：`profileAllows(profile, tool)`，`readonly` 只允许 `risk === "read"`；`builder` / `full` / `admin` 允许全部非写工具；
3. 分类与单工具开关：`isToolEnabled(tool, prefs, categories)`；
4. 依赖可用：`toolDependencyAvailable(tool)`（目前仅 `web_search` 依赖搜索 Provider）；
5. Token 的 `toolScope`：非空时只允许列出的工具名。

四个 Profile（`readonly` / `builder` / `full` / `admin`）在 `MCP_PROFILE_DEFS` 中全部标记 `readonly: true`；`admin` 也不获得 `propose_*` 或任何写工具。

### 3.3 写能力目标（P8-R3，未实现）

当前代码没有 MCP 写工具；以下为产品要求，落地前不得声称已支持：

- Token 增加显式 `write` scope，默认仍为 `read`；只有创建 / 轮换时明确勾选“允许写入”的 Token 才会在 `tools/list` 看到写工具。
- `create_*` / `update_*` 在 `write` scope 下可调用；删除、批量覆盖、修改设置 / Token 等破坏性操作额外要求 `admin` scope 与二次确认参数（如 `confirm` 传对象 slug / 名称）。
- 写工具复用资源 / 聚合等模块 service、校验与事务，不重写业务；每次写调用写 `mcp.write` 审计（参数摘要、before / after、结果）。
- 只读 Token 不出现写工具；现有 Token 保持只读，不做自动升级。

详见 `docs/coding-standards.md` 第 26 节。

## 4. 鉴权、权限与限流差异

| 维度 | 网页 AI 助手 | 内置 MCP |
| --- | --- | --- |
| 入口 | `POST /api/ai/chat`（管理 API） | `POST/GET /mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` |
| 认证 | 登录 session：`cd_session` Cookie（`HttpOnly` / `SameSite=Lax`，`src/modules/auth/session.js`） | 仅 `Authorization: Bearer sdk_…`；拒绝 Cookie / 查询参数（`src/mcp-tokens.js` 的 `authenticateMcpRequest`） |
| 凭据形态 | 管理员登录会话，不暴露给模型 | `sdk_<8hex>_<48hex>`，只存 SHA-256 哈希 + 12 位前缀，明文仅在创建 / 轮换响应出现一次 |
| 绑定 | 无端点绑定；一次登录可访问全部管理 API | Token 的 `endpoint_type + endpoint_id` 在生命周期内不可变，必须与 `/mcp/s/<slug>`（resource）或 `/mcp/g/<slug>`（aggregation）匹配，否则 403 `token_endpoint_mismatch` |
| Scope / Profile | 管理员权限，由路由与 handler 自行限制 | 当前 scope 创建时固定写入 `'read'`；Profile 固定 `readonly` / `builder` / `full` / `admin`，均无写能力；`toolScope` 可进一步限定工具名单。目标（§3.3）：增加显式 `write` scope 与可写 Profile，默认仍只读 |
| 限流 | 由管理 API 自身的登录 / 请求策略约束，不按 MCP Token 计 | 四维限流：每 IP 120/分钟、每端点 300/分钟、每 Token **默认 60/分钟，可配 1–600**、普通工具 60/分钟、联网工具 30/分钟；超限 429 + `Retry-After` |
| 审计 | `ai.chat` 记录任务类型、目标资源等摘要 | `mcp.call` / `mcp.denied` / `mcp.rate_limited` 等，记录端点、Token、工具、参数摘要、结果、耗时；不写 Token 明文 / 哈希 / 完整参数 |

限流常量与校验：

- `src/mcp-tokens.js`：`MCP_TOKEN_RATE_DEFAULT = 60`、`MCP_TOKEN_RATE_MIN = 1`、`MCP_TOKEN_RATE_MAX = 600`，`normalizeMcpRateLimit` 对越界值返回 400 `invalid_rate_limit`。
- `src/mcp-gateway.js`：`MCP_IP_RATE_PER_MINUTE = 120`、`MCP_ENDPOINT_RATE_PER_MINUTE = 300`、`MCP_TOOL_RATE_PER_MINUTE = 60`、`MCP_NETWORK_TOOL_RATE_PER_MINUTE = 30`；Token 桶使用 `Math.min(600, Math.max(1, Number(token.rate_limit) || 60))`。

## 5. 计费口径

### 5.1 AI 助手不计入 AI 网关计费 / 预算

- 助手使用「AI 助手 → AI 设置」中单独保存的上游配置（`src/modules/ai-assistant/upstream.js` 的 `readAiConfig`），与「资源配置 → AI 模型」和 `/cc/<slug>` 网关是两套配置。
- 助手调用不经过 AI 网关（`src/modules/ai-gateway/`），不会写入 `ai_usage_counters`（计费 / 预算计数由 `src/modules/ai-gateway/usage/counters.js` 的 `recordAiUsage` 负责），也不受聚合 / 模型日 / 月预算拦截。
- 助手只有任务级预算：`src/modules/ai-assistant/budgets.js` 的 `AI_TASK_BUDGETS`：
  - `chat`：6 轮 / 12 次工具调用 / 170s；
  - `diagnose`：10 轮 / 20 次 / 240s；
  - `generate_source`：16 轮 / 30 次 / 300s（未确认代理超时前压到同步上限 180s）。
- 助手响应中的 `usage` 只是本次上游返回的用量摘要，不进入 Sub-Deck 的 AI 消耗报表与计费预估。实际费用由助手上游服务商按其账单结算。

### 5.2 MCP 工具调用不计费

- `src/mcp-gateway.js` 的执行路径没有引入 `src/modules/ai-gateway/usage/`，也没有 `recordAiUsage`、`ai_usage_counters`、预算检查或费用计算。
- MCP 侧只记录限流与审计（`mcp.call`、`mcp.rate_limited`、`mcp.denied`），不写 AI 计费 / 预算数据，不出现在「统计与日志 → AI 消耗」。
- 联网工具访问第三方服务时，第三方可能按其自身规则计费（例如未来接入的搜索 Provider），但这不属于 Sub-Deck 的 AI 网关计费口径。

## 6. 安全边界

1. **AI 助手拿不到 MCP Token。**
   - 助手的工具集中没有 MCP Token 工具；`src/modules/ai-tools/` 与 `src/modules/ai-assistant/` 没有引用 `mcp-tokens.js`。
   - MCP Token 管理 API（`/api/mcp/tokens` 等，`src/http/routes/mcp.js`）全部是 `authRoute`，只接受管理员 session；Token 明文只在创建 / 轮换响应出现一次，列表只返回前缀。
   - 即使模型要求抓取管理 API，助手可用的 `fetch_url` / `fetch_raw` 走 `assertSafeUrl`，默认阻断本机 / 内网，且不带 `cd_session` Cookie 或 `Authorization`，无法完成 session 鉴权。
2. **写操作只能生成提案。**
   - 4 个 `propose_*` 工具只把动作写入 `ctx.actions`；用户必须在网页确认后才走普通资源 API 落库。
   - MCP 侧 `profileAllows` 与 `getEffectiveTools` 双重排除 `risk === "write"` / `mcpExposed === false` 的工具；即使 Token 的 `toolScope` 写了 `propose_*`，`getBuiltinToolState` 也会按 `profile` / 端点开关返回 `tool_disabled`。
3. **工具开关互不影响。**
   - MCP 的 Profile / 分类 / 单工具开关只影响 `/mcp*` 的 `tools/list` 与 `tools/call`；网页 AI 助手始终按 `AI_TOOL_SPECS` 使用 26 个工具（受任务预算约束）。
4. **密钥不进入模型与前端。**
   - MCP Token、AI 上游 Key、资源访问密钥均不出现在工具参数 schema（`additionalProperties: false`）或工具结果中；审计只写摘要。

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
| AI 工具定义与注册表 | `src/modules/ai-tools/registry.js`：`AI_TOOL_REGISTRY`、`AI_TOOL_SPECS`、`HANDLERS` |
| AI 助手 function calling | `src/modules/ai-assistant/chat.js`：`AI_TOOL_SPECS`、`executeAiTool`、`requestAgentResponse`、`runAgentLoop`、`runLegacyAiChat` |
| 工具执行器 | `src/modules/ai-tools/executor.js`：`executeAiTool`、`createAiToolContext` |
| 注册表 / MCP schema | `src/shared/tool-registry.js`：`createToolRegistry`、`toOpenAiSpec`、`toMcpTool` |
| 内置 MCP 工具过滤 | `src/mcp-server.js`：`getEffectiveTools`、`profileAllows`、`isToolEnabled`、`toolDependencyStatus`、`builtinToolStats`、`getMcpToolConfigForClient` |
| MCP 端点与调用 | `src/mcp-gateway.js`：`parseMcpPath`、`handleMcpEndpoint`、`listBuiltinTools`、`executeBuiltinCall`（调用 `executeAiTool`） |
| MCP Token | `src/mcp-tokens.js`：`generateToken`、`authenticateMcpRequest`、`normalizeMcpRateLimit`、`MCP_TOKEN_RATE_*` |
| AI 聊天路由与会话 | `src/http/routes/ai-admin.js`、`src/http/router.js`、`src/modules/auth/session.js`、`src/auth.js`（`SESSION_COOKIE = 'cd_session'`） |
| AI 助手任务预算 | `src/modules/ai-assistant/budgets.js`：`AI_TASK_BUDGETS`、`getAiTaskBudget` |
| 联网工具 SSRF | `src/modules/ai-tools/io.js`（`assertSafeUrl` 来自 `src/tvbox.js`） |
| AI 网关计费 | `src/modules/ai-gateway/usage/counters.js`：`recordAiUsage`（MCP 网关与 AI 助手均未调用） |

## 9. 文档口径变化（旧 → 新）

| # | 旧 | 新 | 影响 |
| --- | --- | --- | --- |
| 1 | “AI 助手是否接入 MCP”没有明确文档，容易被理解为独立 MCP 客户端 | 明确“未走 MCP transport/client；与内置 MCP 共用工具注册表 / 执行器；功能等价但不走 MCP” | 无 API / 行为变化；仅答复口径变化 |
| 2 | 工具数量未按入口区分 | AI 助手 26 个（12 本地只读 + 10 联网只读 + 4 写提案）；MCP 暴露 22 个非写工具，默认可用约 21 | 无行为变化 |
| 3 | 鉴权 / 计费差异未集中说明 | session vs Bearer、端点绑定、只读 scope、限流 60/min（1–600）、助手不进入网关计费、MCP 不计费 | 无行为变化 |
| 4 | 后续实现路径未说明 | 若实现需单独立项、风险“极高”，并明确 Token / scope / 端点 / 限流 / 审计 / 写工具边界 | 本轮不实现 |

**本轮没有 MCP / 鉴权 / 计费的行为变更，也没有需要客户端修改的接口变化。**
