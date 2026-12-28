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

- **能力注册表**：只读能力 20 项 + 写 / 删除提案能力 19 项（`src/modules/ai-workbench/tools/schemas.ts` / `write-schemas.ts`；其中触发器四件 `create_trigger` / `update_trigger` / `delete_trigger` / `toggle_trigger` 与值班总结 `create_digest_trigger` 为非路由来源 `tool`，无独立写端点，只经提案执行链调用服务层；只读 `list_triggers` 为批次 3 非路由只读特例，投影不含提示词模板与投递配置、无人值守运行不可调用）；能力表由路由声明与非路由集中常量扫描落库（`ai_workbench_capabilities`，`source` 取 `route` 或 `tool`），门禁要求两侧声明逐字段相等（`test/ai-workbench-declarations.test.ts`）。4.35.0 起新增 `analyze_mihomo_rules`（规则审计，源端点 `GET /api/v1/resources/rules-audit`，入参只收资源编号，出参不含规则原文、来源地址与公开路径）。四个触发器工具与 `create_digest_trigger` 默认停用、无角色可达，管理员在能力面板显式启用并指定角色后可用；`list_triggers` 亦默认停用 + 指定角色（批次 3 特例，暴露面不自动扩大）。
- **只读与写能力**：只读工具直调本地数据面（不出站）；写 / 删除能力只生成待审批提案，审批与执行只认管理员执行端点（T11-01）。
- **触发器（只读接口）**：`GET /api/v1/ai-workbench/triggers`（列表，全部行、编号倒序、不含正文）与 `GET /api/v1/ai-workbench/triggers/:id`（详情，含提示词模板与投递 / 去重 / 过滤配置）；响应不回传 `webhook_token`。**触发器已接调度执行**（Phase 2 批 2）：后台任务 `startAiTriggerScheduler` 周期评估（30 秒）+ 七类事件即时接入；启用状态的触发器按调度 / 事件产生无人值守运行（`ai_workbench_runs.source='trigger'`），`webhook_token` 列恒空（Webhook 类型不开放创建，仅支持定时 cron 与事件 event）。
- **触发器调度语义**：游标评估（「上次评估时刻」单调不减；窗口 `(上次评估, 本次]` 内首触发点恰一次）；停机错过的触发点不补跑；时钟回拨不倒退游标、再次前进合计只触发一次；先校验再求值（非法表达式不触发、告警一次）；条件更新仲裁（`last_fired_at` 乐观锁）防重复；全局限制——任意两次触发最小间隔 30 秒、每日上限 200 次、运行并发独立名额池 2、未决提案配额 20（库派生，重启不绕过）；总开关 `ai_trigger_scheduler_enabled`（settings，缺省关；管理员显式置 `1` 才开启；环境变量 `SUB_DECK_TRIGGER_SCHEDULER=0` 强制关——e2e / 夹具实例），关闭期间错过的触发不补跑。
- **触发器存量处置（T5-02，一次性）**：调度器首次启动先于调度与事件监听，把全部存量启用触发器停用 + 汇总审计 `ai.trigger.bootstrap_disabled` 恰 1 条（settings 标记幂等；管理员重新启用不被二次停用）。
- **事件接入（7 键）**：`service_down` / `source_sync_failed` / `book_source_check_failed` / `ai_gateway_error_burst` / `mcp_check_failed` / `host_offline` / `status_event_resolved`；产生点只调用 `publishTriggerEvent`（同步、零抛出、不依赖通知渠道订阅）；馈线做有界队列（200）+ 限速（120/分钟）+ 同键同对象节拍窗口去重；`filter` 只允许事件目录声明的可过滤字段与 `eq/ne/gt/lt`（严格比较，不解释正则与表达式）。
- **无人值守降权（T6-01~02）**：触发器来源运行（`source='trigger'`）不可调用删除类与非路由写工具及触发器管理四件（分发层强制，先于 allowlist）；诊断模型输出按不可信处理（占位符白名单渲染 + 不可信块包裹 + 单值 2000 字截断）；`ai.trigger.fired` 审计（AC-03）detail 全标量白名单。
- **通知投递（T-N）**：运行终态按触发器 `delivery.channelIds` 定向投递（事件类型 `ai_trigger_diagnostic`，独立于既有渠道事件订阅）；正文分段脱敏（剥控制字符）+ lark_md 元字符转义 + 2000 字截断 + 可选站点深链（`public_base_url` 未配置时不拼 URL）；投递记录独立表 `ai_trigger_delivery_records`（含运行 / 触发器 / 渠道 / 结果 / 尝试次数，不含标题正文与提示词）；失败类 5 分钟聚合窗口内不逐运行重发。
- **触发器时间表达式（schedule）语法清单**：标准 5 段 cron（分 时 日 月 周，空白分隔）——支持 `*`、数字、范围 `a-b`、步进 `a/n` 与 `a-b/n`、逗号列表、`?`（占位符，与 `*` 同义）；周 0 或 7 为周日；**不支持秒位与年位、英文月 / 周名别名、`@` 宏与 `L` `W` `#` 字符**（受控校验在 croner 解析前拒绝，防止每秒级触发器在本批被创建）；**日与周同时受限 = OR 语义**（cron 标准语义：`0 0 1 * 1` 表示「1 日或周一」，任一匹配即触发）；按服务器进程本地时间解释（与备份计划一致）。解析与触发时间计算以 `src/modules/ai-workbench/triggers/cron-schedule.ts` 为单一事实来源（调度器直接消费；`nextFireTime` 内部先过受控校验，fail-closed）。
- **提案审批**：提案落库（`ai_workbench_proposals`）、二次确认、版本号乐观锁、快照脱敏；前端入口「AI 工作台」（`#/ai`）。
- **触发器前端与深链（批次 3）**：右栏触发器列表（紧凑 3 条 / 查看全部每批 20 / 空·骨架·失败三态 / 未开启提示）、只读详情抽屉（提示词纯文本 200 字截断可展开，投递显示渠道名，最近运行 10 行，「在对话中修改」只预填）、运行视图宽档抽屉（运行卡片 + 结果 + 提案可审批 + 投递汇总；触发器来源失败块无重试带下次触发）；深链最终格式：`#/ai?trigger=<触发器编号>&run=<运行编号>`（诊断）与 `#/ai?proposal=<提案主键>`（提案，数字主键），未登录往返仅保留 `/ai` 的 conversation / run / trigger / proposal 四键（正整数，重新序列化）；触发器运行角色来源如实显示（配置固定角色 → 指定，系统回落 → 自动）；运行列表接口支持按 `triggerId` 筛选，运行视图含可空 `triggerId` / `triggerType` / `delivery` 汇总，提案行视图含可空 `conversationId`。
- **值班总结（批次 3）**：值班总结 = 带预设标记的普通触发器（`preset_key` 专列 `daily` / `weekly`，迁移 021 部分唯一索引保证同周期至多一个，不预置）；经写提案工具 `create_digest_trigger`（参数 `period` + 可选 `schedule` / `delivery` / `dedupe`）创建并启用后生效；内置总结模板固定不可修改（`update_trigger` 改模板被拒，dryRun 与 execute 共用闸门），发起时校验库内模板与常量逐字相等；运行零工具只读聚合（无工具定义、不产出提案），聚合只含计数与触发器名称；通知为专用四段结构（标题与计数由代码渲染、模型只写 ≤3 条 ≤80 字要点、含数字的要点行剔除、深链末置）、与通用「AI 自动值班」通知互斥。
- **自动运行总开关与单触发器日上限（批次 3）**：设置页「AI 工作台」→「自动运行」面板；写入走 Cookie-only 独立端点 `PUT /api/v1/settings/automation`（body 仅 `aiTriggerSchedulerEnabled` 布尔与 `aiTriggerDailyRunLimit` 1–200 整数；越界 422；读写 PAT 403）；两项变更写入 `settings.update` 审计（`SETTINGS_FIELDS` 登记）；调度两侧（cron / event）经同一解析函数读取设置值（默认 10、硬顶全局日上限 200，非法回落 10）。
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
