---
status: current
owner: dev
updated: 2026-11-13
canonical_for: ["ai-model-types"]
supersedes: []
---

# AI 模型类型与全类型网关

本文档描述 Sub-Deck 的模型类型、端点兼容矩阵、公开网关入口、视频 HMAC ID、多 provider TTS / ASR 透传、按单位计量计费、预算与报表口径，以及旧版本兼容与回滚边界。版本以 `package.json` 为准。

适用范围：AI 模型资源配置、AI 聚合网关、AI 计费表达式、统计与日志页。既有对话网关（Anthropic Messages / OpenAI Chat Completions / OpenAI Responses / Responses Compact）、既有计费、预算与网关入口路径不变；既有 slug 由 P8-R3 一次性全量重随机迁移统一改写（旧链接 404，无兼容），详见 `docs/usage.md` 的「既有 slug 全量重随机迁移（P8-R3）」。

## 1. 两个正交维度

- **模型类型 `modelType`**：这个模型「做什么任务」。固定 8 类，创建后不可修改：
  `chat`、`embedding`、`rerank`、`tts`、`asr`、`image`、`video`、`moderation`。
- **端点类型 `endpoints[].type`**：这个上游「说什么协议」。非对话类型只允许 1 条兼容端点；chat 保留 4 种对话端点并允许自定义路径。
- 类型决定：端点候选、留空时的默认端点、`typeConfig` 表单、`capabilities` 白名单、默认计费单位、可加入的聚合场景。

### 1.1 类型、能力与默认单位

| 类型 | 中文 | 允许能力（摘要） | 默认计费单位 | 聚合场景 |
|---|---|---|---|---|
| `chat` | 对话 / LLM | 13 项全部能力 | `tokens` | 对话 |
| `embedding` | 向量 / Embedding | `text` | `tokens` | 向量 |
| `rerank` | 重排 / Rerank | `text` | `tokens` | 重排 |
| `tts` | 语音合成 | `text`、`audio_out`、`voice_clone` | `characters` | 语音 |
| `asr` | 语音识别 | `audio_in`、`text` | `audio_seconds` | 语音 |
| `image` | 图像生成 | `text`、`image_out` | `images` | 图像 |
| `video` | 视频生成 | `text`、`image_out`、`video_out` | `video_seconds` | 视频 |
| `moderation` | 内容审核 | `text` | `tokens` | 审核 |

能力共 13 项：`text`、`vision`、`audio_in`、`video_in`、`audio_out`、`image_out`、`video_out`、`tool_call`、`json`、`stream`、`reasoning`、`search`、`voice_clone`。「多模态」是根据输入/输出模态计算出的展示标签，不是持久化字段。能力只用于展示、回显、审计与聚合筛选，不参与路由或请求改写。

### 1.2 端点兼容矩阵

| 类型 | 默认端点 | 允许端点 |
|---|---|---|
| `chat` | `anthropic` | `openai`、`openai-response`、`openai-response-compact`、`anthropic` |
| `embedding` | `embeddings` | `embeddings` |
| `rerank` | `jina-rerank` | `jina-rerank` |
| `tts` | `audio-speech` | `audio-speech` |
| `asr` | `audio-transcription` | `audio-transcription` |
| `image` | `image-generation` | `image-generation` |
| `video` | `openai-video` | `openai-video` |
| `moderation` | `moderation` | `moderation` |

非对话类型出现第二条端点、端点类型不兼容、能力不属于该类型，保存时拒绝并指向具体字段；不会静默过滤后保存成功。

## 2. 聚合场景

聚合配置新增 `scene`，固定 7 个：`chat`（对话）、`embedding`（向量）、`rerank`（重排）、`speech`（语音）、`image`（图像）、`video`（视频）、`moderation`（审核）。

- 旧聚合读取为 `chat`；新聚合默认 `chat`。
- 场景只接受兼容类型的模型：对话 = chat，向量 = embedding，重排 = rerank，语音 = tts + asr，图像 / 视频 / 审核各自对应。
- UI 过滤模型选择器并置灰不兼容项；绕过 UI 提交会被服务端拒绝。
- 语音场景同时接受 tts 与 asr：`/v1/audio/speech` 只命中 tts，`/v1/audio/transcriptions` 只命中 asr。
- 场景内没有兼容模型时显示空态，不显示空白下拉。

## 3. 公开网关入口

非对话入口统一使用 `POST` + `Authorization: Bearer $SUBDECK_KEY`，直通上游并保留上游状态码与响应体（JSON 或二进制）；客户端 `model` 在 `normal` 策略下按名称匹配，`first` / `weighted` 忽略。错误方法返回 405 + `Allow: POST, OPTIONS`；`OPTIONS` 204；未知路径 JSON 404。

| 入口 | 类型 | 说明 |
|---|---|---|
| `/v1/embeddings` | embedding | `input` 数组原样透传，响应向量与 `usage.prompt_tokens` 入账 |
| `/v1/rerank` | rerank | `query` / `documents` 原样透传；上游缺字段仍透传 |
| `/v1/audio/speech` | tts | 二进制音频原样返回，保留 `content-type` / `content-length`；上游 200 但返回 JSON 时按 JSON 透传 |
| `/v1/audio/transcriptions` | asr | multipart 原字节与 boundary 透传；上限 25MB |
| `/v1/images/generations` | image | JSON 原样透传；`data.length` 优先于请求 `n` |
| `/v1/videos` | video | 创建任务；响应中的 `url` / `content_url` / `video_url` 改写为 Sub-Deck 下载地址 |
| `/v1/moderations` | moderation | JSON 原样透传；`usage.prompt_tokens` 入账 |

鉴权、停用、预算与 SSRF 检查在触达上游前完成：未鉴权 401 + `WWW-Authenticate`；模型未启用 / 无可用上游 404；预算硬限额 429 + `ai_budget_exceeded` + `Retry-After`。上游 3xx 不跟随，映射 502；私网地址需显式开启「允许访问本机与局域网」。

### 3.1 视频三段式与 HMAC ID

- 创建：`POST /v1/videos` 成功后返回 `id = sdv1.<base64url(payload)>.<base64url(sig)>`。`payload` 含资源 ID `r`、上游任务 ID `u`、签发时间 `t`；签名密钥由 `secret.key` 派生并截断，使用 HMAC-SHA256。
- 查询：`GET /v1/videos/{id}`；下载：`GET /v1/videos/{id}/content`。
- 只接受 `GET`；`HEAD` 返回 405 + `Allow: GET, OPTIONS`；不支持 `Range`。
- 下载流式转发，不缓存、不落盘，单次上限 512MB；保留上游 `content-type`。
- 跨聚合、被篡改、格式错误、缺字段、资源移除 / 停用、旧前缀 ID 一律 404；除上游任务过期外不触达上游。
- 不建任务表；创建成功计费一次，查询与下载不计费；后续失败不退款。

### 3.2 ASR 与 TTS

- ASR：只接受 `multipart/form-data`（否则 415）；请求体上限 25MB，超限 413；两种情况都不触达上游。原始字节、boundary 与字段值原样转发。响应 JSON 原样返回；日志不写音频内容、转写文本或 `speakers[].speaker_id`。
- TTS：端点类型固定 `audio-speech`，由 `typeConfig.provider` 选择 `openai` / `azure` / `volcengine-v1` / `volcengine-v3` / `minimax`。五 provider 全部走同一条适配链路：网关负责路径、鉴权、请求字段与响应二进制化；完整音频缓冲成功后才返回，不返回半截音频、不落盘、不转码。成功响应只包含音频字节，没有 JSON 包装/base64 文本/302。
- TTS provider 摘要：OpenAI 用 Bearer 与 `/v1/audio/speech`；Azure 用 `api-key` 与 deployment URL；火山 v1 用 `appid|access_token` 与 `/api/v1/tts`；火山 v3 用 `X-Api-Key`（new-console 仅单 Key）或 `X-Api-App-Id`+`X-Api-Access-Key`（legacy）、`X-Api-Resource-Id` 与 NDJSON 结束码 `20000000`；MiniMax 用 `voice_setting` / `audio_setting`，响应 hex 音频解码，http(s) URL 统一返回 502 且 0 计费。
- TTS 限额：所有 provider 统一 `input` ≤300 个 Unicode 码点；空/纯空白或超限返回 400，均不触达上游。超时 120 秒（504）、音频 32MB / 原始响应 48MB / NDJSON 单行 8MB（502）。缺少/未知 `provider`、迁移未完成与 provider 专属字段非法均显式 4xx/502（重存场景固定 `error.code=tts_resource_needs_resave`），不静默降级。
- TTS 计费：按 `characters` 计费；MiniMax 优先 `extra_info.usage_characters`（异常放大按 300 夹取）。五 provider 都只在完整音频成功产出后计费一次；失败、空音频、超时、解析失败、配置错误、迁移未完成与客户端断开均 0 计费。openai/azure 也必须完整缓冲后才计费。
- openai/azure 的 4xx 保留上游状态码，但响应体由网关生成统一 OpenAI 风格 JSON，不再透传上游 JSON；适配型 provider 的 401/403/404/405/415 映射 502、413/422 映射 400。200 非音频响应（JSON/HTML/文本）一律 502 且不计费。
- TTS 音色：请求 `voice` 优先，空白回退 `typeConfig.defaultVoice`；不拉取音色列表，未知音色透传。v3 2.0 资源下 OpenAI 别名回落到默认音色（小何 2.0），默认音色明显为 1.0 时返回 502 且不触达上游。
- 管理员连接测试：TTS 固定用「你好，这是 Subdeck TTS 试听」（20 码点）与资源 `defaultVoice` 发起一次上游请求；成功时 `POST /api/ai/models/test` 复用该响应返回 `result.audio`（标准 Base64，无 `data:` 前缀/换行）、`result.audioContentType` 与 `result.audioBytes`，不二次合成。解码后音频 ≤2MiB 才返回 Base64；超限仍 HTTP 200 并返回 `audioBytes` 与 `result.audioError.code=tts_test_audio_too_large`，不返回半截音频；空音频/解码失败返回 502 `tts_test_audio_empty` / `tts_test_audio_invalid`。测试响应 `cache-control: no-store`，不写用量/审计/版本，不记录音频、Base64、Key 或 `Authorization`，也不计费。
- 管理页试听：仅 TTS 连接测试成功且带 `result.audio` 时显示「试听」；点击后才在浏览器内 Base64→Blob 并挂 `<audio controls>`，不自动播放、不下载/保存/转存，不走 `localStorage`/`sessionStorage`/页面 URL。重测、关闭编辑器、路由离开、`pagehide`/`unload` 时移除播放器、清 `src` 并 `URL.revokeObjectURL`。超过 2MiB 禁用试听并提示，空/非法/播放失败显示可读提示；管理页 CSP 以 `media-src 'self' blob:` 允许本地 Blob 音频。公开 `/cc/<slug>/v1/audio/speech` 的二进制契约、32MB 上限、计费与失败切换不变。
- 旧 `volc-tts` 端点类型、`voices/formats/sampleRates/strictVoices/speaker` 字段不再读取或归一。启动迁移会为旧资源回填 `provider=openai`、把 `voices[0]` 转为 `defaultVoice` 并清理旧字段；不可迁移资源保留原值，编辑页显示「需重新保存」，公开请求 502。
- 视频内容、音频内容、声纹、上游 Key / 管理员凭据不写入日志、数据库、审计、版本快照或导出。

## 4. 按单位计量与计费

### 4.1 模式与单位

`per_unit` 仅对非对话类型开放；chat 继续使用 `usage` / `per_request` / `expression`，提交 `per_unit` 会被拒绝。

| 单位 | 计数列 | 默认 `unitSize` | 用量来源 |
|---|---|---|---|
| `tokens` | `tokens`（计费输入 + 输出） | 1,000,000 | 上游 `usage` |
| `characters` | `characters` | 10,000 | TTS 输入 Unicode 码点（如 `你好，世界😀` = 6） |
| `audio_seconds` | `audio_seconds` | 60 | 上游 `usage.seconds` → WAV 头精确 → CBR MP3 估算 |
| `images` | `images` | 1 | 响应 `data.length`，缺失时用请求 `n` |
| `video_seconds` | `video_seconds` | 1 | 上游任务时长 |
| `requests` | `requests` | 1 | 每个成功响应计 1 次（所有非对话类型的兜底单位） |

兼容矩阵：每个非对话类型可使用自身默认单位或 `requests`；`tokens` 仅 embedding / rerank / moderation；chat 只能 `tokens`（且不开放 `per_unit`）。

### 4.2 费用公式与精度

```
cost = (用量 ÷ unitSize) × unitPrice × multiplier
```

- `unitSize` 必须为正整数（默认按类型推荐值）；`unitPrice` 非负、最多 6 位小数；`multiplier` 沿用现有范围（0–100，最多 4 位小数）。
- 结果统一四舍五入到 6 位小数。示例：10,000 字符、`unitSize=10000`、`unitPrice=0.015` → `0.015`；15,000 字符 → `0.0225`；倍率 2 → `0.045`。
- 只有成功响应（2xx）计入单位用量与费用；4xx/5xx 不计入；视频只在创建成功时计一次。
- 未配置计费时仍记录请求数与单位用量，但不产生费用。

### 4.3 估算与未知

- 上游未返回精确用量时按可用信息估算，并标记 `estimated`（报表显示「估算」）。
- 完全无法取得用量时费用标记 `costUnknown`：报表显示「未知」，**不计入费用预算**，绝不显示为 0 或猜测值。
- `requests` 单位永远可算，不产生未知费用。
- 计量入账同时写入 `ai_usage_counters`：`characters`、`audio_seconds`、`images`、`video_seconds`、`estimated_requests`；旧 token / 请求 / 费用列不变。

### 4.4 表达式变量

新增 6 个变量，取值与本次请求实际单位用量一致：

| 变量 | 含义 |
|---|---|
| `chars` | 输入文本字符数 |
| `audioSeconds` | 音频时长（秒） |
| `images` | 图片张数 |
| `videoSeconds` | 视频时长（秒） |
| `units` | 本次计费单位用量（按当前单位换算前） |
| `requests` | 成功请求次数，通常为 1 |

旧变量（`p`、`c`、`cr`、`cc`、`len`、时间 / 节假日变量）与历史求值结果不变；未知变量仍报错。对话模型的新变量为 0。表达式在服务端按白名单解析求值，不执行任意代码。

### 4.5 预算

- **费用预算**：8 类模型都适用；估算费用计入；未知费用不计入。
- **token 预算**：只对「当前生效单位为 tokens」的计费语义生效：
  - chat 始终保留；
  - embedding / rerank / moderation 的 tokens 模式；
  - 非 token 类型在预算编辑器中隐藏 token 输入，已保存的 token 限额保留但不参与拦截 / 告警；
  - `per_request`、`expression`、非 tokens 的 `per_unit` 不参与 token 预算。
- 硬限额 `block` 返回 429；`warn` 只告警不拒绝；全局执行关闭后只计数不拦截。

### 4.6 统计与报表

- `/api/stats` 的 `ai.units` 新增：`characters`、`audioSeconds`、`images`、`videoSeconds`、`requests`、`estimatedRequests`、`costUnknownRequests`。
- `ai.channels[]` 新增 `modelType` 与 `units`（含上述字段）。
- 统计页新增独立「按单位用量（非对话模型）」卡片与 10 列明细表（渠道、模型、类型、字符、音频秒、图片、视频秒、请求、估算·未知、预估费用），支持按渠道 · 模型筛选；原有 Token 表保持 10 列与旧汇总不变。
- 单位用量只统计非对话推理 `POST` 且 2xx 的记录；GET 查询 / 下载、非 2xx、`stream_error` 不计入。

## 5. 资源字段与版本快照

资源增量列：`ai_model_type`、`ai_capabilities`、`ai_type_config`、`ai_limits`、`ai_billing_unit`、`ai_billing_unit_size`、`ai_billing_unit_price`。

- 1.32.2 旧资源启动时幂等回填为 `chat` / `[]` / `{}` / `{}`，旧 ID、名称、端点、Key、计费、预算与聚合不变；迁移失败不阻塞启动（损坏 JSON 按 chat / 空能力读取）。
- 版本快照包含 4 个类型字段与 `unit` / `unitSize` / `unitPrice`；恢复旧快照时缺字段按 `chat` / 空能力 / 默认单位处理，不报错。
- 审计详情使用中文字段标签，不包含 Key、媒体字节或声纹。

## 6. 兼容与回滚

- 旧公开链接、旧 6 个对话入口、`/v1/models` 旧字段、`/info`、旧计费、旧预算、旧聚合与旧快照保持兼容；chat 资源计费返回形状与 1.32.2 一致。
- 视频旧前缀 ID 未上线使用，本期直接 404，不提供迁移。
- 所有 schema 变更均为增量列、幂等；回滚到 1.32.2 时新列保留但不读取，旧对话能力继续可用；非对话入口与按单位计费在旧版本不可用。
- 无新增运行时依赖；默认自动化测试不访问真实外网或真实付费上游。
