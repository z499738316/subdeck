---
name: ai-gateway-audit
description: Sub-Deck AI 网关「测试→决策→修复→复核」闭环，仅在研发/测试阶段内部由对应角色显式调用。当任务要求测试、验收、审查或修复 AI 模型资源/AI 聚合网关（/cc 路由、Anthropic/OpenAI 协议转换、thinking、count_tokens、错误映射、鉴权/CORS、故障转移），或改动 src/modules/ai-gateway/**、src/modules/ai-tools/**、src/modules/b5a/gateway/**、test/fastify-b5a-*.test.js 时使用。只改代码和测试，不提交、不推送、不部署，不绕过流水线门禁。
---

# AI 网关测试-决策-修复-复核

本 skill 把仓库里已有的三个 agent 串成闭环：

- `ai-gateway-tester`：只读测试，复现问题；
- `ai-gateway-judge`：独立决策，区分真实 bug、上游限制、测试误报和增强项；
- `ai-gateway-fixer`：只修批准项，补测试，不提交。

复核阶段使用全新的 `ai-gateway-judge` 实例，从不同视角对抗性验证修复，避免修复者自审。

## 调用范围

本 skill 不自动启用、不监听文件保存。只有研发/测试角色在对应阶段内、且任务确实涉及 AI 网关时才显式调用；它不创建或推进流水线阶段，不替代 `feishu-pipeline` 门禁，不能因“修复完成”自行进入测试或部署。典型场景：

- 用户要求测试/验收/审查/修复 AI 网关；
- 改动 `src/modules/ai-gateway/**`、`src/modules/ai-tools/**`、`src/modules/b5a/gateway/**`、`test/fastify-b5a-*.test.js` 后需要验收；
- 发布前检查 AI 网关回归（仍由测试/部署阶段执行门禁）。

只有以下操作需要用户明确授权：提交、推送、打 tag、部署、访问生产、重置管理员密码、删除数据。概念性问题直接回答，不启动闭环。

## 不可违反的边界

- 不提交、不推送、不打 tag、不部署，除非用户明确要求。
- 不连接生产（生产地址见 `.claude/agents/context/deploy.md`），不修改生产配置；测试只用 `127.0.0.1`、独立端口、独立 `DATA_DIR`。
- 不打印、不回显、不写入仓库：API Key、Bearer token、管理员密码、上游订阅 token。测试输出中的敏感值必须脱敏。
- `tmp/` 只读，不删除、不改写；临时脚本和临时数据放在 `.tmp-ai-test/`（gitignored）。
- 测试 agent 和决策 agent 只读，不允许修改产品代码；只有 fixer 能改。
- 不允许为了让测试通过而放宽校验、改断言或删测试。修复与已知决策冲突时停止并报告。
- 每个上游请求仍要经过 SSRF 校验；错误详情不得返回给网关客户端。

## 闭环流程

### 0. 基线

1. `git status --short`、`git diff --stat`，记录本次改动范围。
2. 如果 diff 里混有非 AI 网关改动（UI、统计、日志等），把审计范围限定到 AI 网关文件，不要顺手改无关代码。
3. 阅读 `docs/architecture.md`、`docs/usage.md` 的 AI 网关章节、`tmp/relay-test-report.html`（若存在）和本 skill 的“已知决策”。
4. 运行 `npm test` 作为基线。基线失败先报告，不要把它当成新 bug 修掉。
5. 本 skill 的修复权限仅限当前研发阶段已批准的范围；不得借此跳过产品/测试/部署门禁。

### 1. 测试

启动 `ai-gateway-tester`，要求它返回结构化结果：ID、严重度、区域、最小复现、实际结果、期望结果、是否回归。测试必须包含：

- `npm test`；
- `node --test test/fastify-b5a-cc-external.test.js`（真实 `server.js` + mock 上游的路由级测试）；
- `node --test test/auth-login-guard.test.js`（登录限流占位与并发边界）；
- `node --test test/ai-protocol.test.js test/ai-tools*.test.js`（协议转换与工具定义）；
- `.tmp-ai-test/run-live-suite.mjs`（若存在，且用户允许访问真实测试上游）；
- 若以上实时套件都不存在，在 `.tmp-ai-test/` 下创建最小 mock 上游 E2E，启动真实 `server.js`，至少覆盖“测试矩阵”中的 HTTP 用例；
- 读取代码补充未覆盖路径，区分产品 bug、上游限制和测试脚本问题。

测试 agent 不得修改 `src/`、`web/`、`public/`、`test/`、`README.md`。

### 2. 决策

把测试结果交给 `ai-gateway-judge`。对每条 finding 必须给出：

- `real_bug`：会导致 Claude Code / CC-Switch 兼容失败、安全问题或明确违反协议；批准修复，并给出文件、函数、期望行为、回归测试、风险。
- `upstream_limitation`：上游能力限制，Sub-Deck 不应假装修复；最多补文档。
- `test_artifact`：测试脚本假设错误、超时或模型随机性；拒绝修复。
- `enhancement`：非兼容性必需，低风险且有明确收益；默认不修，除非用户明确要求。

只有 `real_bug` 进入修复清单。批准清单为空时，跳到第 4 步做一次只读复核（如果本轮已有代码改动），否则直接进入第 5 步。

### 3. 修复

把批准清单交给 `ai-gateway-fixer`。要求：

- 最小改动，保持现有中文文案、ESM 结构和代码风格；
- 每个产品修复补单元测试；
- 运行 `npm test`；必要时运行实时套件；
- 不扩大范围，不改版本号、README、部署配置；
- 报告修改文件、关键变化、新增测试、测试结果和未解决风险。

### 4. 复核

修复完成后，启动新的审查 agent，不要复用 fixer 或 judge 的会话上下文。建议并行 2–3 个 `ai-gateway-judge` 实例，分别从以下视角审查：

- 正确性：路由、故障转移、thinking、count_tokens、状态码映射；
- 安全：鉴权绕过、token 泄漏、CORS、SSRF、错误脱敏；
- 协议/回归：Anthropic/OpenAI 兼容、流式、模型列表/详情、README 与测试一致性。

每个审查 agent 必须：

1. 阅读 `git diff` 和相关调用链；
2. 运行 `npm test` 和针对性 E2E；
3. 尝试反驳每条修复，默认怀疑它是错的；
4. 返回 `confirmed` / `refuted` / `uncertain` 及理由。

去重后：

- 没有 `confirmed`：进入第 5 步；
- 有 `confirmed`：把这些 finding 交回第 2 步决策，再修复、再复核，开始下一轮；
- 同一问题连续两轮修复后仍被 `confirmed`：判定为阻塞项，停止自动修改，保留现场并报告，不得通过改测试或放宽校验来“通过”。

循环只发生在当前阶段的修复轮次内，没有固定轮次上限，直到完整一轮没有 `confirmed` 问题或触发阻塞条件为止；不得因循环未结束而阻塞或绕过阶段门禁。若用户或阶段负责人中途叫停，报告当前轮次、已修项、未决项和运行过的测试。

### 5. 验收与报告

最终必须重新运行：

- `npm test`；
- 实时套件（若存在）；
- mock 上游 E2E；
- `git diff` 检查是否混入密钥、临时文件、无关改动；
- 检查 `docs/usage.md` / `docs/architecture.md` 是否与行为变化一致。若需要更新文档，由主 agent 在验收阶段做最小修改并在报告中列出；fixer 不改文档。

报告使用下面的模板，明确写出“未提交、未推送、未部署”。发布仍走部署阶段并由用户确认，本 skill 不打 tag、不推送。

## 测试矩阵

| 区域 | 必测用例 |
| --- | --- |
| 认证 | `x-api-key`、`Authorization: Bearer`、`x-access-token`、`?token=` 任一匹配；错误 token 401；`?token=` 不出现在访问日志 |
| request-id | 所有 `/cc` 响应（含 401、404、405、OPTIONS）带 `request-id` 和 `x-request-id`；CORS 暴露这两个头 |
| 模型 | `/v1/models` 列表；`/v1/models/<id>` 详情；未知模型 404；非法百分号编码 400；HEAD；停用/无 Key 资源被过滤 |
| 入站校验 | Anthropic 缺 `max_tokens` 400；非法 `max_tokens` 400；空 `messages` 400；role 只允许 user/assistant/system（对话中段 system 消息透传）；thinking 结构/旧式预算/`enabled` 与 tool_choice 冲突 400；`adaptive`/`between_tools` 透传 |
| thinking | 优先级：全局 DB 紧急覆盖（settings `ai_thinking_override`：always/never/none，运行时可翻、立即生效、无缓存）> per-resource `ai.thinkingPolicy`（always/never/auto，落库列 `ai_thinking_policy`，读写路径不丢）> 设置页的模式/阈值（settings `ai_thinking_mode`：off/passthrough，`ai_thinking_min_max_tokens`：非负整数；空串=未设置跟随 env，非法值按未设置处理，同样运行时可翻、立即生效、无缓存）> env（passthrough / 阈值）> 默认（off / 1024）；任何一级都不覆盖客户端显式 `thinking`，OpenAI 上游永不注入。auto：未显式提供且 `max_tokens` 低于生效阈值（设置页 > env > 默认 1024）或强制工具选择（`tool_choice` 为 `any`/`tool`）时补 `{type:"disabled"}`；预算足够且非强制工具选择时不注入；显式 enabled/disabled/adaptive/between_tools 原样保留；补的 disabled 被上游 400 拒绝时去掉重试一次；模式 passthrough（设置页或 `AI_THINKING_MODE`）或阈值 0（设置页或 `AI_THINKING_MIN_MAX_TOKENS`）都不注入（阈值 0 对消息与 count_tokens 两条路径都生效）；override=always 压过 env passthrough/阈值 0 与 per-resource never，override=never 压过 per-resource always；count_tokens 删掉 `max_tokens` 后除阈值 0 / never / override=never 外仍注入，且同样遵守 override 与 per-resource 策略；注入返回新对象、不注入返回原对象（引用相等驱动去字段重试） |
| count_tokens | 转发 Anthropic 上游；去掉 `max_tokens`/`stream`/`temperature`/`top_p`/`top_k`；响应头 10s、响应体读取另设 10s 上限；`input_tokens` 只接受非负整数（null/''/true/[]/字符串/小数/负数回退估算）；404/405/501/504/解析失败负缓存；补的 disabled 被 400 拒绝时去掉重试；OpenAI 上游或失败回退本地估算；不推进轮询游标；`failover=false` 时只取本次 count_tokens 候选顺序的第一个，`random` 不保证与消息请求一致 |
| 错误映射 | 上游 400/422 → 400 且不切换、不冷却；401/403/404 → 502 可切换；429 → 429；408/504 → 504；其余 5xx → 502；HTTP 200 但响应体是 `{type:"error"}`、`{object:"error"}`、`{error:...}`（含 `error.message` 为非空对象/数组）或占位 `error` + 顶层 `message` 且没有 `choices` → 502；客户端响应不含密钥/上游地址 |
| 故障转移 | `first` 按勾选顺序从第 1 个可用模型开始；`failover=false` 只试第一个候选，`failover=true` 时按顺序切换下一个；冷却中的上游在其他策略下排到最后，`first` 保持第 1 个位置；全部失败返回最后错误 |
| 协议 | Anthropic 入站 + OpenAI 上游、OpenAI 入站 + Anthropic 上游的文本/工具调用；SSE 事件序列与 `stop_reason`；`anthropic-beta`/`anthropic-version` 透传 |
| 用量日志（1.13.0） | 成功与失败请求都写 access_logs：`model`（资源配置名）/`upstream_model`（上游实际模型名，必须在协议转换前采集，转换会覆写 model 字段）/`input_tokens`/`output_tokens`（Anthropic 取 message_delta 最后一帧，last-wins；OpenAI 按 usage 的 prompt/completion_tokens 映射，流式 usage 可能在末帧或倒数第二帧，逐帧 last-wins 覆盖都兼容）/`is_stream`/`first_byte_ms`；count_tokens 成功转发记上游计数进 input_tokens，本地估算回退不写列、只标 `detail.no_usage_from_upstream=true`；detail 记 request_type（messages/chat_completions/count_tokens）、cache（仅非零）、upstream_request_id、upstream_resource、error 三件套（type：upstream_error/http_error/internal_error，code=上游原始状态码（拿不到为 0），status_code=网关回给客户端的状态）；日志任何字段不得含 API Key、请求体、提示词、带鉴权参数的上游 URL；保留期 settings `log_retention_days`（7-365 整数，空/非法=默认 90，白名单外静默忽略） |
| 安全 | `allowPrivate=false` 阻止本地地址；`allowPrivate=true` 放行；客户端断开中止上游；日志不含 API Key、请求体、提示词；SSE 错误对象按 `type`/`code`/`message` 白名单重建，未知字段（`token`、`upstream` 等）和数组结构降级为通用文案；`event: error`（事件名大小写不敏感）帧即使 data 里没有 `error`/`type` 字段（如 `{"message":...}`）也按错误处理并脱敏；非 JSON 或空 data 的 `event: error` 帧在四条流式路径（Anthropic 透传、OpenAI 上游→Anthropic 客户端转换、Anthropic→OpenAI 转换、OpenAI 透传）都输出通用错误，不会被当成正常结束；`event: error` + `data: [DONE]` 同样按错误处理；SSE 行终止符兼容 LF、CRLF、CR（含跨 chunk 的 CRLF 切分），CR-only 错误帧同样必须脱敏；无 `event` 行且不是合法 Anthropic 事件（对象且带字符串 `type`）的标量/数组/无 type data 在 Anthropic 透传和 Anthropic→OpenAI 转换两条流式路径降级为通用错误，但纯文本心跳（`ping`、`pong`、`keep-alive`、`keepalive`、`heartbeat`、`noop`，大小写不敏感）与注释心跳等价，跳过或原样转发，不会截断正常流；`event: error` 下的同名 data 仍按错误处理；OpenAI 透传对无 `event` 行的 JSON data-only 帧保持纯中继（见 F-02），但具名事件下的数组、标量或非 JSON data 一律降级为通用错误（纯文本心跳除外）；任何非 `error` 事件名下的 `[DONE]`（包括具名事件、尾部事件缺少结尾空行）在四条流式路径都按正常结束处理，仅 `event: error` + `[DONE]` 的矛盾帧按错误处理；`event:` 行只接受裸事件名；非裸 `event:` 行会被丢弃并脱敏，块内仍有合法 data 时保留该 data（降级为 data-only），否则整块降级为通用错误；无 data 行的块只透传注释与 `event`/`id`/`retry` 字段并脱敏，未知文本（代理错误页、误标 `text/event-stream` 的 JSON 错误体）在 Anthropic 透传路径降级为通用错误，OpenAI 三条流式路径在整条流没有任何事件行时补发通用错误；正常事件中夹带的注释/`id`/`retry` 行脱敏、未知行丢弃；data-only `{"error":{...}}`（无 `event` 行、无 `type`）也识别为错误；正常 `error:null/false/0/""/{}`、`[]`、`{code:0}`、`{code:"0"}` 占位不误判为错误（未知字段为 `0`/`false`/`null`/空容器的占位对象同样不误判），非标准但含义明确的 `error:true` 按真实错误处理并脱敏；占位 `error` 同时带顶层 `message` 且无 `choices` 时，即使带 `type` 或非 error 事件名，流式也按错误脱敏；非流式 HTTP 200 的 `error:null` + 顶层 `message` 只在没有成功 `type`（`message`/`completion`/`chat.completion`）且没有 `choices` 时按 502；OpenAI 兼容 chunk 的 `error:null/false/""` 若同时没有 `choices` 且顶层带 `message` 也按错误脱敏；OpenAI 入站→OpenAI 上游的透传路径与 Anthropic 入站→OpenAI 上游的转换路径都要覆盖；默认不信任 XFF，`TRUST_PROXY` 只信任直连代理并从右向左取客户端地址；回归：`data: ping` 等纯文本心跳穿插在正常帧之间不截断后续内容，尾部具名事件 + `data: [DONE]` 缺少结尾空行按正常结束处理 |
| 登录限流 | 密码校验前同步占位，同一 IP 最多 6 个进行中的校验；并发错误密码不能在首次失败写入前一起进入 scrypt；校验异常只释放占位，不计为密码错误 |

## 已知决策

这些是已经确认的产品决策，不要重复报为 bug：

- **纯中继**：网关不拥有 `temperature`、`top_p`、`top_k` 等采样参数，客户端传什么就转发什么；网关只负责中继、校验、鉴权、路由/故障转移和兼容。
- **Anthropic 入站 `max_tokens`**：缺失或非法返回 400，不编造默认值。OpenAI 入站仍默认 4096。
- **thinking 按五级优先级注入（1.12.0）**：**全局 DB 紧急覆盖 > per-resource 策略 > 设置页的模式/阈值 > env（passthrough / 阈值）> 代码默认（off / 1024）**，任何一级都不覆盖客户端显式提供的 `thinking`，OpenAI 上游永不注入。① 全局紧急覆盖存 settings 表（key `ai_thinking_override`：`none` 不覆盖 / `always` 一律注入 / `never` 一律不注入），设置页可翻、直读 DB 无缓存、保存后对下一个请求立即生效——生产的 docker-compose 是定制变体，`AI_THINKING_MODE`/`AI_THINKING_MIN_MAX_TOKENS` 这两个 env 逃生开关在生产够不着（改 compose + 重建容器 = 中断服务），所以保底机制必须存 DB。② 每个 AI 模型资源有 `ai.thinkingPolicy`（`auto` 跟随全局阈值，默认 / `always` 总是注入 disabled / `never` 从不注入），落库列 `ai_thinking_policy`；`never` 针对以 400 拒绝 `thinking:{type:"disabled"}` 的上游（实测 glm-5.3，`The value of the enable_thinking parameter is restricted to True.`），省掉每次「注入被拒 → 去字段重试」的白付往返；`always` 针对开思考后单次非流式最长 34.9s 的慢模型（实测 glm-5.2）。②′ 模式与阈值也可存 settings 表（key `ai_thinking_mode`：`off`/`passthrough`；`ai_thinking_min_max_tokens`：非负整数，`0` 合法=从不注入），同样设置页可翻、直读 DB 无缓存、立即生效；空串=未设置跟随 env，非法值按未设置处理（`updateSettings` 白名单外静默忽略、不写坏 DB），让生产在够不着 env 时也能改模式/阈值。③ auto 的阈值语义：Anthropic 上游在客户端未显式提供 `thinking` 时，只在「思考可能有害」的情况下补 `{type:"disabled"}`——`max_tokens` 低于生效阈值（设置页 > env `AI_THINKING_MIN_MAX_TOKENS` > 默认 1024；阈值定标实测：4 个上游模型在 512–8192 各档不传 thinking 全部 200/end_turn/正文非空，故默认值不动；思考会把预算耗光，只剩被截断的 thinking 块、没有正文和 tool_use）或强制工具选择（`tool_choice` 为 `any`/`tool`，部分思考模型不接受与 thinking 并存）。预算足够大且是 `auto`/未指定工具选择时不注入，保留上游默认行为，客户端才能看到思考流；阈值 `0`（设置页或 env）表示**消息与 count_tokens 两条路径都从不注入**（等价于 passthrough 的效果，但只作用于 auto 资源），非法值回落默认 1024、解析失败倒向「更保守地注入」。`count_tokens` 转发前删掉 `max_tokens`（拿不到整数预算），除阈值 0 / override=never / per-resource never 外仍按原行为注入，override=always 与 per-resource always 对它同样生效——「从不注入」类开关必须覆盖这条路径，否则对拒绝 `thinking.disabled` 的上游（Claude 5.x 等）每次 count_tokens 都白付一次 400 + 静默重试往返，而 count_tokens 的 400 不进负缓存（只认 404/405/501/超时），Claude Code 又高频调用它；若上游 400 文案不含 "thinking"，重试还不触发，会永远静默回退本地估算。若上游因这个由网关补的字段返回 400（Claude 5.x 不接受 `disabled`），去掉该字段重试一次——调用点用 `upstreamBody !== bodyBeforeThinking` 的**引用相等**判定，注入必须返回新对象、不注入返回原对象；`between_tools` 上游普遍不支持（400/422），网关只原样透传。管理端「测试连接」保持纯中继，不注入 thinking，避免只支持 thinking 的模型被误判。
- **AI 用量日志（1.13.0）**：网关对每个 AI 请求（含失败与 count_tokens）记录消耗指标进 access_logs 新列与 detail JSON，测试矩阵「用量日志」行是行为清单。有意取舍不要报为 bug：① count_tokens 本地估算回退不把估算值写进 `input_tokens` 列（避免虚增统计 token 总量），只标 `no_usage_from_upstream=true`；② OpenAI 入站的 request_type 用 `chat_completions`（路径尾段 completions 单独看有歧义）；③ `first_byte_ms` 是发起上游请求到首个上游数据帧的耗时（非流式为收到完整响应体时点），快速本地场景可能为 0，统计的平均首字只对 >0 的行求均值；④ 流式透传路径的采集是轻量嗅探（只对含 message_start/message_delta 关键字的块尝试一次 JSON.parse，失败静默跳过），绝不影响转发；⑤ Anthropic 入站 → OpenAI 上游的**流式转换路径**主动给上游请求体注入 `stream_options.include_usage`（已有则合并）——Anthropic 客户端协议要求 message_delta 带 usage，而 OpenAI 上游默认流式不回 usage 帧，不注入就永远采不到 token 指标；usage 帧（`choices:[]`）被转换器内部消化，不泄漏 OpenAI 形状给客户端。OpenAI→OpenAI **透传路径不注入**：纯中继，include_usage 只由客户端驱动，网关不替客户端做决定（协议审查 minor-1）；⑥ 统计口径：`getTrafficStats` 的 ai token 总量与按模型明细的 SUM(input/output_tokens) 排除 count_tokens 行（`path NOT LIKE '%/count\_tokens' ESCAPE '\'`）——免费高频请求并入会虚增总量；requests 与 count_requests 计数照常包含（协议审查 minor-2）。input_tokens 口径随上游协议：OpenAI prompt_tokens 含缓存命中，Anthropic input_tokens 不含 cache_read/creation；⑦ 观测字段（协议审查 minor-3 修订版）：detail 记 `client_model`（客户端入站 body.model 原文，trim + 截断 120，空则不写键；在 server.js 入站 body 解析成功后、调 handler 前写入——reportUsage 只在成功终点触发，挂 metrics 会在 throw / 中断 / handler 内 400 直接返回等失败路径丢字段，而分类器观测恰需失败路径覆盖；messages/chat_completions/count_tokens 三路径都写，列 model 是映射后模型，靠它定位分类器回退流量）、`has_safeguards`（入站 body 含非空 safeguards 字段时写 true，缺键即无；只记布尔，内容可能含工具描述/计划摘要，属敏感正文绝不落库）、`stream_error`（四条流式路径识别到中途 error 帧时打 true，经 metrics → detail 合并；流式中途错误不 throw、recordGatewayError 不触发，只走 detail 布尔通道，错误报文原文不落库）。
- **错误映射**：400/422 → 400 且 `retryable=false`；401/403/404 → 502 且可切换；429 → 429；408/504 → 504；其余 5xx → 502；HTTP 200 但响应体是错误对象也按 502 处理，包括 `{type:"error"}`、`{object:"error"}`、真实 `error` 字段（含 `error.message` 为非空对象/数组），以及 `error:null/false/0/""` + 顶层 `message` 且无 `choices`/成功 `type` 的兼容形状。非流式错误只返回通用文案；流式 SSE `error` 事件（含只有 `event: error`、data 无 `error`/`type` 字段的兼容上游，事件名大小写不敏感，以及非 JSON 或空 data 的 `event: error` 帧，或 `event: error` + `data: [DONE]`）先清理密钥与上游地址再转发，错误对象只保留 `type`/`code`/`message`，未知字段和数组不转发；无 `event` 行且不是合法 Anthropic 事件（对象且带字符串 `type`）的 data 在 Anthropic 透传和 Anthropic→OpenAI 转换两条路径降级为通用错误，但纯文本心跳（`ping`、`pong`、`keep-alive`、`keepalive`、`heartbeat`、`noop`，大小写不敏感）与注释心跳等价，跳过或原样转发，`event: error` 下的同名 data 仍按错误处理；OpenAI 透传对无 `event` 行的 JSON data-only 帧按 F-02 纯中继，但具名事件下的数组/标量/非 JSON data 降级为通用错误（纯文本心跳除外）；任何非 `error` 事件名下的 `[DONE]`（包括具名事件、尾部事件缺少结尾空行）在四条流式路径都按正常结束处理，仅 `event: error` + `[DONE]` 的矛盾帧按错误处理；`event:` 行只接受裸事件名，非裸行丢弃并脱敏，块内仍有合法 data 时保留该 data（降级为 data-only），否则整块降级；无 data 行的块只透传注释与 `event`/`id`/`retry` 字段并脱敏，未知文本降级为通用错误，OpenAI 三条流式路径在整条流没有任何事件行时补发通用错误（只有 `[DONE]` 或纯文本心跳的空流仍按正常结束处理），正常事件中夹带的注释/`id`/`retry` 行脱敏、未知行丢弃；只有 data `{"error":{...}}`、没有 `event` 行和 `type` 时也按错误处理；正常 `error:null/false/0/""/{}`、`[]`、`{code:0}`、`{code:"0"}` 占位不误判（未知字段为 `0`/`false`/`null`/空容器的占位对象同样不误判），不会中断正常流；非标准但含义明确的 `error:true` 按真实错误处理，未知字段同样丢弃；流式块中占位 `error` 同时带顶层 `message` 且无 `choices` 时，即使带 `type` 或非 error 事件名也按错误脱敏；非流式 200 先判真实 `error`/`type:"error"` 再判成功 `type` 豁免，同一占位形状只在没有成功 `type`（`message`/`completion`/`chat.completion`）且没有 `choices` 时按错误处理。管理端“测试连接”才显示脱敏详情。
- **count_tokens**：优先转发 Anthropic 官方接口，转发前去掉 `max_tokens`/`stream`/`temperature`/`top_p`/`top_k`，响应头 10s 超时、响应体读取另设 10s 上限；只接受非负整数 `input_tokens`；补的 `thinking.disabled` 被 400 拒绝时去掉重试；不支持的上游短暂负缓存；OpenAI 上游或全部失败回退本地估算。count_tokens 不推进共享轮询游标；`failover=false` 时只在本次调用自己的候选顺序里取第一个，若它不是 Anthropic 上游则直接本地估算，不跳到后续 Anthropic 模型；`random` 策略每次独立打乱，不保证与消息请求命中同一上游。
- **客户端 IP**：默认不信任 `X-Forwarded-For`；只有直连 socket 命中 `TRUST_PROXY`（IP/CIDR）时才从右向左解析，取第一个未受信任地址。支持 XFF 中的 `ip:port`/`[ipv6]:port`；从右向左扫描时遇到第一个无法解析的条目立即失败关闭，返回直连代理地址而不是左侧可伪造值（更左侧的坏条目因右侧已确定客户端而不会被用到）。登录限流、审计日志和访问日志共用该逻辑。Docker 部署时容器看到的直连地址通常是网桥网关，`TRUST_PROXY` 要填实际代理地址/网段。
- **登录限流**：同一 IP 在密码校验前占位，最多 6 个进行中的校验；失败 6 次锁定 1 分钟。占位在 `await` 之前同步写入，避免并发请求绕过锁定。
- **策略语义**：`first`（UI 名称「首个生效」）按勾选顺序从第 1 个可用模型开始，冷却期间也不把其他模型提到它前面；`failover=false` 只尝试第一个候选，`failover=true` 时失败后按勾选顺序切换下一个。随机/轮询决定本轮从哪个模型开始，故障转移始终按本轮候选顺序继续。
- **不做**：计费、配额、多租户、模型参数 UI、把上游错误详情透传给客户端。
- **明确不修**：
  - F06 assistant 预填充：Anthropic 上游忽略 prefill，网关没有通用模拟方式；不要全局加厂商私有参数。
  - F07 thinking.signature 使用 message id：伪造“真签名”更糟，还会破坏 thinking 回放；显式开启 thinking 时保留现状。
  - F09 任意模型名被接受、响应 model 固定：模型名覆盖是 AI 网关的核心设计，加白名单会破坏 Claude Code 主用途。
  - F13 特殊 token 偶尔泄漏：属于上游模型输出行为，通用过滤有误伤风险，先观察。
  - F14 `/cc/<slug>` 根路径返回 401：有意的鉴权设计；探活使用 `/deck/api/auth/me`，不要放开网关根路径。
  - F15 `anthropic-version` 不校验：缺失或格式错误会归一化到默认值，合法但不受支持的版本交给上游判断；硬编码白名单会误伤新版本。
  - R3-04 无 event 行且无字符串 `type` 的 data-only 帧（Anthropic 透传、Anthropic→OpenAI 转换）：无法确认语义，可能夹带上游密钥或地址，统一降级为通用错误是有意的安全取舍；Anthropic 官方 SSE 总带 `event` 行和 `type`，正常客户端不受影响。纯文本心跳（`ping`、`pong`、`keep-alive`、`keepalive`、`heartbeat`、`noop`）是明确的已知安全值，与注释心跳等价，不降级。
  - F-02 OpenAI 透传中没有任何错误标记的 data-only 帧（如 `{"message":...}`、标量、大写 `Event:` 字段）：SSE 字段名大小写敏感，这些不是协议层错误事件；且兼容上游可能用无 `choices` 的扩展帧传用量等信息，统一降级会破坏正常流。因此对无 `event` 行的 JSON data-only 帧按纯中继原样转发；带 `event` 行的具名事件必须按事件语义处理，具名非 error 事件下的数组/标量/非 JSON data 降级为通用错误，避免上游把密钥或地址塞进事件数据；纯文本心跳（`data: ping` 等）与注释心跳等价，不在此列，跳过或原样转发。
  - R5-SEC-B3 同协议透传中「正常形状 chunk + 额外敏感字段」（例如带 `choices` 的正常 chunk 同时附带 `error:null`、`message`、`token`）：需要上游主动在成功响应里塞入密钥/地址；逐块清洗正常响应会破坏纯中继和厂商扩展字段，跨协议转换已会丢弃未知字段。作为纵深防御缺口记录，不阻塞发布。
  - R6-SEC-ACCEPT 具名事件 + 普通对象 data（没有字符串 `type`）在同协议 Anthropic 透传中保持原样：兼容上游可能用自定义事件传扩展数据，纯中继优先；该形状可被上游用于携带敏感字段，与 R5-SEC-B3 同类，记录为纵深防御缺口。
  - R9-SEC-ACCEPT / R10-INFO-01 主机名边界脱敏使用 `(?<![A-Za-z0-9-])host(?![A-Za-z0-9-])`，把上游主机名与字母/连字符拼接（如 `x-10.9.9.9`）时不会被替换；影响所有经 `sanitizeUpstreamError` 的文本通道（event 名、错误 message、注释/id/retry 行），不仅 event 名。与 R6-SEC-ACCEPT 同类（普通对象 data 下同样原样透传），作为非阻塞纵深防御缺口记录。前导空格的 `event:` 行按 SSE 规范不是有效字段，不按错误事件处理。
  - R9-INFO-01 同一块内出现多个 `event:` 行时，`readSseEvents` 按 SSE 规范取最后一行，`sanitizeSseErrorBlock` 则任一 `event: error` 行即判错（更保守）。这是畸形上游输入下的解析差异，两条解析器服务不同路径且都偏安全，保持现状。
  - R10-OBS-01 流式与非流式的“占位 `error` + 顶层 `message`”判定用 `Array.isArray(choices)` 表示“有 choices”，因此 `choices: []` 与带 `choices` 一样不会被判定为错误。保留该取舍：部分兼容上游会在 usage-only 成功帧（`choices: []`）同时附带 `error:null` 和状态 `message`，按长度收紧会把正常流误判为错误；泄漏场景需要上游主动在成功形状里塞入敏感字段，与 R5-SEC-B3 同类，不阻塞。
  - R10-OBS-02 当上游是单标签主机名且恰好等于标准事件名 token（如 `http://message:4567` 与 `event: message_start`）时，event 名会被主机名脱敏规则改写（`[redacted-upstream]_start`）。仅影响 Anthropic 原始透传，需要单标签主机名与事件 token 重合，真实域名/IP 不受影响；属于事件名脱敏的既有安全取舍，不阻塞。
  - B-3 只有注释（`: ping`）或空 `data:` 行、没有任何事件行的空流：三条 OpenAI 解析路径会补发通用错误（HEAD 1.10.7 为空成功）。这类流没有完成信号，与误标为 SSE 的 JSON 错误体同样按异常处理；只有 `[DONE]` 或纯文本心跳的空流按正常结束。保持现状。
  - R5-COR-B1 / R4-02 跨 chunk CRLF 的个别切分点可能让 Anthropic 原始透传块多一个前导空行：SSE 客户端忽略空行，事件语义不变，不做字节级修复。
  - R5-COR-B2 thinking 注入重试只在 400 详情包含 "thinking" 时触发：不按任意 400 重试，避免把客户端真实参数错误误判为注入字段问题；这是有意的保守启发式。
- **F11 只修 request-id 部分**，其余保持不动。

完整背景见 `tmp/relay-test-report.html` 和 `tmp/relay-triage-report.html`（只读）。

## 输出模板

```text
结论: PASS / FIXED / BLOCKED
基线: npm test ...
测试: npm test X/Y；实时套件 ...；mock E2E ...
发现: F-01 ...（严重度、复现）
决策: real_bug ... / upstream_limitation ... / test_artifact ...
修复: file:line ...；新增测试 ...
复核: 3 个视角，confirmed 0 条 / ... 
残留风险: ...
Git: 未提交、未推送、未部署
```

没有发现真实问题时，明确写“PASS”，并列出已覆盖的路径和因上游限制无法验证的路径，不能只写“没问题”。

## 调用示例

```text
Agent({ subagent_type: 'ai-gateway-tester', description: 'AI 网关独立测试', prompt: '...' })
Agent({ subagent_type: 'ai-gateway-judge', description: 'AI 网关问题决策', prompt: '...' })
Agent({ subagent_type: 'ai-gateway-fixer', description: 'AI 网关批准项修复', prompt: '...' })
```

如果自定义 agent 类型不可用，由阶段角色把对应 agent 文件的职责和边界原样放进 prompt，不要改用可继续嵌套的 `general-purpose`。修复阶段只允许一个 fixer 串行执行，避免并发改同一文件；测试和复核可以并行，但都不得绕过阶段门禁。
