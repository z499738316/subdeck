---
status: current
owner: dev
updated: 2026-12-26
canonical_for: ["ai-workbench-mcp"]
supersedes: ["ai-assistant-mcp"]
---

# AI 工作台与内置 MCP：能力、边界与下线记录

本文档是 AI 工作台（管理台内唯一的 AI 入口）与内置 MCP server 的事实来源。结论先行：

> **AI 工作台与内置 MCP 是两个独立入口。** AI 工作台经管理 API 面向管理员（登录会话），
> 走进程内只读工具 + 写提案审批；内置 MCP（`/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`）
> 面向外部 MCP 客户端（Bearer Token），只暴露非写工具。两者共用同一份工具注册表与执行器
> （`src/modules/ai-tools/`），但入口协议、鉴权与边界完全不同，**不是功能等价的同一件事**。
>
> 旧版 AI 助手已于 4.35.0 起全量下线（见 §3 下线记录）。

- 适用范围：AI 工作台（`/api/v1/ai-workbench/*`）、AI 模型配置（`/api/v1/ai-workbench/config`）、内置 MCP server。
- 文档基线：当前代码与 `package.json` 版本；工具数量与名称契约以 `AI_TOOL_REGISTRY`、AI 工作台能力注册表与对应守卫测试为准。

## 1. 内置 MCP（承继旧文档）

### 1.1 工具注册表与执行

- `src/modules/ai-tools/registry.ts` 用 `AI_TOOL_SPEC_DEFINITIONS` + `TOOL_META` + `HANDLERS` 构造 `AI_TOOL_REGISTRY`。
- 每条注册记录同时声明：OpenAI schema、MCP schema（`toMcpTool`）、处理器、中文名、分类、风险、Scope、是否对 MCP 暴露、默认开关。
- 内置 MCP（`src/modules/b5b/mcp/builtin-config.ts` 与 `profiles.ts`）使用 `AI_TOOL_REGISTRY`，用 `getEffectiveTools`、Profile、工具开关与依赖状态生成 `tools/list`。
- MCP 网关（`src/modules/b5b/mcp/gateway/tools-call.ts`）在鉴权、Profile、工具开关、参数与限流校验通过后调用 `executeAiTool(name, args, createAiToolContext({ data }))`。
- 工具数据适配在 MCP 一侧：`src/modules/b5b/mcp/tool-data.ts`（批次 5 迁入），由组合根直接构建，缺失即启动失败（无静默回退）。

### 1.2 工具数量（代码口径）

`AI_TOOL_REGISTRY` 共 25 条记录；MCP 对外暴露 **21** 个非写工具（`mcpExposed && risk !== 'write'`），
其中 `readonly` Profile 可用 **12** 个本地只读工具；4 个 `propose_*` 写提案工具不进 `tools/list` 也不可调用。

`getEffectiveTools` 过滤链（全部条件同时成立才进入 `tools/list`）：

1. `tool.mcpExposed` 为真且 `tool.risk !== 'write'`；
2. Profile 允许：`profileAllows(profile, tool)`，`readonly` 只允许 `risk === 'read'`；`builder` / `full` / `admin` 允许全部非写工具；
3. 分类与单工具开关：`isToolEnabled(tool, prefs, categories)`；
4. 依赖可用：`toolDependencyStatus(tool)`；
5. Token 的 `toolScope`：非空时只允许列出的工具名。

四个 Profile（`readonly` / `builder` / `full` / `admin`）均不含写工具。

### 1.3 鉴权、权限与限流

| 维度 | 内置 MCP |
| --- | --- |
| 入口 | `POST/GET /mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` |
| 认证 | 仅 `Authorization: Bearer sk-…`；拒绝 Cookie / 查询参数（`src/modules/b5b/mcp/token-service.ts`） |
| 凭据形态 | `sk-` + 48 位 base62（共 51 字符），只存 SHA-256 哈希 + 12 位前缀，明文仅在创建 / 轮换响应出现一次 |
| 绑定 | Token 的 `endpoint_type + endpoint_id` 生命周期内不可变；不匹配返回 403 `token_endpoint_mismatch` |
| Scope / Profile | Scope 创建时固定 `'read'`；Profile `readonly` / `builder` / `full` / `admin` 均无写能力；`toolScope` 可进一步限定工具名单 |
| 限流 | `tools/call` 四维限流：每 IP 120/分钟、每端点 300/分钟、每 Token 默认 60/分钟（可配 1–600）、普通工具 60/分钟、联网工具 30/分钟；GET SSE 并发流上限每 Token 5、每端点 50、每实例 200；均带 `Retry-After` 并写 `mcp.rate_limited` 审计 |
| 审计 | `mcp.call` / `mcp.denied` / `mcp.rate_limited` 等，记录端点、Token、工具、参数摘要、结果、耗时；不写 Token 明文 / 哈希 / 完整参数 |

Subdeck 生成的 `sk-` 令牌用于访问 Subdeck 自身（MCP 端点 / 公开链接），不是上游模型服务商 API Key，不要混用。

### 1.4 计费口径

- MCP 工具调用不计入 AI 网关计费 / 预算：执行路径没有 `recordAiUsage`、不写 `ai_usage_counters`，不出现在「统计与日志 → AI 消耗」。
- 联网工具访问第三方服务时，第三方可能按其自身规则计费，但不属于 Sub-Deck 的 AI 网关计费口径。

### 1.5 安全边界

1. **写工具不经 MCP 暴露**：`profileAllows` 与 `getEffectiveTools` 双重排除 `risk === 'write'` / `mcpExposed === false` 的工具；管理面提示明确「MCP 只暴露非写工具」。
2. **密钥不进入模型与前端**：MCP Token、AI 上游 Key、聚合访问密钥均不出现在工具参数 schema（`additionalProperties: false`）或工具结果中。
3. **联网工具 SSRF 边界**：`fetch_url` / `fetch_raw` 等经 `assertSafeUrl`（`src/modules/tvbox/core/index.ts`），默认拦截本机 / 内网地址，不带管理端会话。

### 1.6 MCP 工具治理（2.5.0 起，要点）

- **传输、超时与流控**：`ws`/`wss` 上游连接固定安全校验阶段解析并放行的 IP；上游 SSE 支持 LF/CRLF/CR、跨块分隔与 EOF 尾块刷新；成员 `timeout`（1–300 秒）对工具列表刷新、巡检与工具调用生效；内置工具 `tools/call` 支持控制参数 `timeout_ms`（1–300 秒夹取，默认 60 秒）；GET SSE 心跳周期重读 Token/端点状态，失效时发送 `notifications/tools/list_changed` 后关流并释放槽位。
- **外部 Token 工具范围**：资源与聚合 Token 创建时由 `toolScope` 决定可调用工具；缺省或 `[]` 表示全部启用工具；内置 `subdeck`（`id=0`）使用 Profile；外部端点不使用 Profile。
- **巡检与告警**：5 分钟巡检记录 `last_check_status` / `last_error` / `last_error_code`，失败派发 `mcp_check_failed`；完整工具列表变化返回 `diff` 并派发 `mcp_tools_changed`，新增工具默认关闭。
- **工具试调用**：`POST /api/v1/mcp/servers/:id/actions/test-call`（管理员会话），仅资源服务器 `id>0`；非只读工具需 `confirm: true`；结果默认截断 20,000 字符（`fetch_url` / `fetch_raw` 64,000）。

## 2. AI 工作台（结论与指向）

- **能力注册表**：只读能力 19 项 + 写 / 删除提案能力 14 项（`src/modules/ai-workbench/tools/schemas.ts` / `write-schemas.ts`）；能力表由路由声明扫描落库（`ai_workbench_capabilities`），门禁要求两侧声明逐字段相等（`test/ai-workbench-declarations.test.ts`）。4.35.0 起新增 `analyze_mihomo_rules`（规则审计，源端点 `GET /api/v1/resources/rules-audit`，入参只收资源编号，出参不含规则原文、来源地址与公开路径）。
- **只读与写能力**：只读工具直调本地数据面（不出站）；写 / 删除能力只生成待审批提案，审批与执行只认管理员执行端点（T11-01）。
- **提案审批**：提案落库（`ai_workbench_proposals`）、二次确认、版本号乐观锁、快照脱敏；前端入口「AI 工作台」（`#/ai`）。
- **运行时与预算**：每运行轮次 / 工具次数 / 时间预算（`src/modules/ai-workbench/runtime/`）；上游模型调用复用 `upstream-client.ts`（受信目标绑定、3xx 拒绝、响应体上限与超时必填）。
- **用量口径**：工作台运行计入用量报表 `workbench` 维度（`GET /api/v1/ai/usage?scope=workbench`），导出同步。
- **配置入口**：`GET/PUT /api/v1/ai-workbench/config`（模型地址 / 模型 / API Key）与 `POST /api/v1/ai-workbench/config/test`（连通测试）是模型三键的**唯一**读写入口；通用 `PUT /api/v1/settings` 不再接受三键。
- 新增 AI 能力的注册规范见 `docs/coding-standards.md` 第 26 节：新功能默认须显式评估 AI 暴露；写操作只做提案，MCP 不暴露写工具。

## 3. 下线记录（旧 AI 助手，4.35.0）

1. **旧接口返回未找到**：`POST /api/v1/ai/chat`、`POST /api/v1/settings/ai/test`、`POST /api/v1/settings/secrets/ai-key/reveal` 已删除；未注册路径返回标准 404 `not_found`，无别名、无转发、无兼容开关。
2. **全局密钥不再提供明文查看**：设置级 `settings/secrets/ai-key/reveal` 下线；上游密钥遗失只能更换。持有数据目录与 `secret.key` 者仍可解密。资源级揭示 `POST /api/v1/resources/:id/secrets/ai-key/reveal`（AI 网关现行功能）**不受影响**。
3. **旧审计记录保留可查**：操作日志中 `ai.chat`（显示为「旧版 AI 对话」）与 `ai.key_reveal` 历史记录保留；新运行不再产生 `ai.chat`，`ai.key_reveal` 仅由资源级揭示产生。
4. **两个独立入口**：AI 工作台（管理 API + 登录会话）与内置 MCP（Bearer Token）相互独立；同名工具（如 `validate_resource`、`analyze_mihomo_rules`）分属两套注册表，同名不冲突。
5. **规则审计由工作台同名只读能力承接**（4.35.0，01 §4.1 #1 裁决「本版补」）：工作台侧 `analyze_mihomo_rules` 按资源编号审计已保存的代理规则集，出参只含统计、分布与问题位置；旧工具「内容直传 + 资源 id」的入参形态不在工作台能力上保留。
