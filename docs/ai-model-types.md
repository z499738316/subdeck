---
status: current
owner: dev
updated: 2026-12-20
canonical_for: ["ai-model-types"]
supersedes: []
---

# AI 模型类型与全类型网关

本文档描述 Sub-Deck 的模型类型、端点兼容矩阵、公开网关入口、视频签名 ID、多 provider TTS / ASR 透传、按单位计量计费、预算与报表口径，以及旧版本兼容与回滚边界。版本以 `package.json` 为准。

适用范围：AI 模型资源配置、AI 聚合网关、AI 计费表达式、统计与日志页。对话网关（Anthropic Messages / OpenAI Chat Completions / OpenAI Responses / Responses Compact）、计费、预算与网关入口路径以当前版本为准；slug 生成与链接稳定性见 `docs/usage.md`。

## 1. 两个正交维度

- **模型类型 `modelType`**：这个模型「做什么任务」。固定 8 类，创建后不可修改：
  `chat`、`embedding`、`rerank`、`tts`、`asr`、`image`、`video`、`moderation`。
- **端点 `endpoints[]`**：这个上游「说什么协议」。端点属于模型行（`resources.ai_models[i].endpoints`），存储为 `{name, type, path, method}`；编辑器每行两列「名称 + 单行 JSON」，JSON 只含 `path`/`method`/可选 `type`，无预览/无独立 type 输入；内置预设自带 `type`（全量 11 种，按模型类型禁用不兼容项）。端点可选：留空表示未配置、按有效类型+协议自动使用默认端点；非空时非对话最多 1 条、chat ≤16 条。资源级 `ai_endpoints` 仅保留为旧数据读取回退与保存镜像（首启用行有效端点），界面不再单独配置。
- 类型只决定：端点兼容矩阵、默认端点与默认计费单位；除 TTS 资源的资源级供应商/专属配置外，`capabilities`、资源级预算与行级 `typeConfig` 仍冻结移除，旧字段停止读取并在启动时清理，不展示/不写新值。

### 1.1 类型与默认单位

| 类型 | 中文 | 默认计费单位 |
|---|---|---|
| `chat` | 对话 / LLM | `tokens` |
| `embedding` | 向量 / Embedding | `tokens` |
| `rerank` | 重排 / Rerank | `tokens` |
| `tts` | 语音合成 | `characters` |
| `asr` | 语音识别 | `audio_seconds` |
| `image` | 图像生成 | `images` |
| `video` | 视频生成 | `video_seconds` |
| `moderation` | 内容审核 | `tokens` |

模型行只保留 `type`（8 类之一）；旧 `capabilities`/行 `typeConfig` 不再读写、不参与路由/端点/聚合/计费（TTS 资源级 `typeConfig` 白名单字段除外，见 §3.2）。公开 `/v1/models`、`/info` 的 `capabilities` 字段保留但恒为 `[]`，避免旧客户端解析失败。

### 1.2 端点兼容矩阵

| 类型 | 默认端点（`name` 取内置短名） | 允许端点 |
|---|---|---|
| `chat` | `anthropic` | `openai`、`openai-response`、`openai-response-compact`、`anthropic` |
| `embedding` | `embeddings` | `embeddings` |
| `rerank` | `jina-rerank` | `jina-rerank` |
| `tts` | `audio-speech` | `audio-speech` |
| `asr` | `audio-transcription` | `audio-transcription` |
| `image` | `image-generation` | `image-generation` |
| `video` | `openai-video` | `openai-video` |
| `moderation` | `moderation` | `moderation` |

端点可选：空数组=未配置，网关/测试连接/卡片摘要按该模型有效类型与资源 protocol 自动使用上表默认端点（与 new-api 常规渠道一致）；非空时 chat ≤16 条、非对话恰好 1 条；`name` 必填且模型内唯一（区分大小写）；`path` 必须是安全 `/...` 路径（以 `/` 开头，禁止协议/主机/userinfo/空白/控制字符/`..`/查询串，不要求标准后缀）；`method` 只允许 GET/POST（缺省 POST）；`type` 解析顺序为 **JSON 显式 type > path 后缀推导 > 拒绝并要求补 type**，显式/推导 type 必须合法且与模型类型兼容、模型内唯一（不区分大小写）。非法输入保存时拒绝并指向具体字段（`ai.models.<i>.endpoints.<j>.<field>`）；同一资源内不同行允许相同端点类型/路径。旧端点缺 `name` 时读取/迁移按内置类型短名补齐；path 可推导时保存以推导值为准，无法推导时需在 JSON 补 `type`。

旧单模型资源升级时启动迁移把资源级 `ai_endpoints` 复制到首模型行（幂等、不覆盖已有行端点、不阻塞启动）；网关按命中模型行自己的端点选择；行端点为空的模型统一回退：旧数据先取资源级兼容子集，再回退该类型默认端点（新数据空端点同样适用，空数组原样保存/读取）。旧代码仍可读取 `ai_model` / `ai_endpoints` 镜像回滚。

## 2. AI 聚合目标

AI 聚合 `config = { mode, targets[], budget? }`：

- `mode`：`primary_backup`（主备）或 `regular`（常规）；创建后可在编辑器中切换，切换保留 targets。
- `targets[] = { resourceId, model, type, mapping, priority, weight }`：指向具体模型行并绑定一个对外名；`model` 是上游模型名，`type` 是 8 类之一，`mapping` 是对外名（客户端请求用的 model 名）。目标身份 `resourceId + model + type + mapping` 在聚合内唯一，必须唯一定位模型行且 `mapping` 逐字、区分大小写命中该行 `mappings` 之一；同一模型行的不同对外名各自一条目标、可并存。
- `mapping` 失效：定位不到模型行，或资源侧删除/改名了该对外名（`mapping` 不在其 `mappings` 中），目标即失效——不参与路由与公开清单、编辑器标失效并阻断保存；不自动改写成该行其它对外名、不自动删除；资源侧恢复该对外名后目标自动恢复可用。
- `priority` / `weight` 为 1–100 整数，默认 10；只在**常规**模式生效：`priority` 数字越大越先，同 `priority` 层按 `weight` 比例不放回抽样。**主备**模式两者都不参与路由（编辑器隐藏输入、值保留，切到常规立即生效；隐藏字段的非法值不阻断保存，按默认 10 保存）。
- 目标池覆盖全部模型类型；一个聚合地址按入站接口选行，不再有「类型/默认筛选」。旧配置中的 `scene` 只兼容读取（缺失或任意值等价 all，不参与校验/路由/公开输出），新保存不写 `scene`。保存时 `mapping` 缺失、空白或不在该模型行内返回 422 并指明目标序号与原因（不自动补全/展开）；四元组重复返回 422「同一目标不能重复添加」。没有 `targets` 的旧配置首次保存时按旧键派生，结果同样每个对外名一条、`priority`/`weight` 同值。

路由按入站路径决定类型：`/v1/messages`、`/v1/chat/completions`、`/v1/responses*`、`count_tokens` = chat；`embeddings` = embedding；`rerank` = rerank；`audio/speech` = tts；`audio/transcriptions` = asr；`images/generations` = image；`videos*` = video；`moderations` = moderation。一个 `/ai/<slug>` 可同时包含多类目标。

两种模式的选行语义（2026-11-29 冻结；2026-12-22 起 按 `target.mapping` 匹配）：

- **主备（`primary_backup`）**：完全忽略客户端 `model`（空、任意值、命中某目标对外名结果相同），从 `targets[]` 下标 0 开始取第一个可用且端点兼容的同类型目标；每个对外名目标各占一跳（同一模型行的多个对外名各尝试一次）；`priority` / `weight` 不参与。名称未命中不再 404；该类型在 `targets[]` 中没有任何目标才返回 404；有目标但全部失效/停用/无密钥/冷却返回 503，有可尝试目标但端点全不兼容返回 400，503/400 使用池级文案（不点名客户端模型）。chat 入口缺 `model` 仍由协议校验返回 400。
- **常规（`regular`）**：客户端 `model` trim 后与 `target.mapping` 精确匹配、区分大小写，只保留命中目标，未命中 404（OpenAI/Responses 带 `error.code=model_not_found`，Anthropic 不带）；命中目标内按 `priority` 降序分层、同层按 `weight` 比例不放回抽样。不带 `model` 的入站（协议允许时）使用该类型全部兼容目标。只有添加为目标的对外名才可路由；资源侧新增对外名不会自动加入聚合，需在聚合里添加该目标。

两种模式都会排除资源停用、行停用、无可用密钥、冷却中或端点不兼容的目标；失败切换与多 Key 轮换规则一致。

## 3. 公开网关入口

非对话入口统一使用 `POST` + `Authorization: Bearer $SUBDECK_KEY`，直通上游并保留上游状态码与响应体（JSON 或二进制）；客户端 `model` 在**常规**模式按 `target.mapping` 精确匹配、未命中返回 404，**主备**模式忽略名称并按该类型 `targets[]` 顺序选择；不带 `model` 时使用该类型全部兼容目标（主备即顺序第一）。错误方法返回 405 + `Allow: POST, OPTIONS`；`OPTIONS` 204；未知路径 JSON 404。

| 入口 | 类型 | 说明 |
|---|---|---|
| `/v1/embeddings` | embedding | `input` 数组原样透传，响应向量与 `usage.prompt_tokens` 入账 |
| `/v1/rerank` | rerank | `query` / `documents` 原样透传；上游缺字段仍透传 |
| `/v1/audio/speech` | tts | 二进制音频原样返回，保留 `content-type` / `content-length`；上游 200 但返回 JSON 时按 JSON 透传 |
| `/v1/audio/transcriptions` | asr | 解析后重建 multipart 转发；累计原始请求体上限 25MB、读取 deadline 60s |
| `/v1/images/generations` | image | JSON 原样透传；`data.length` 优先于请求 `n` |
| `/v1/videos` | video | 创建任务；响应中的 `url` / `content_url` / `video_url` 改写为 Sub-Deck 下载地址 |
| `/v1/moderations` | moderation | JSON 原样透传；`usage.prompt_tokens` 入账 |

鉴权、停用、聚合预算与上游 URL 检查在触达上游前完成：至少一枚启用访问密钥时，缺失/错误/已停用凭据统一 401「无效的网关访问密钥」+ `WWW-Authenticate: Bearer`；存在密钥但全部停用时非探活路径返回与错误密钥逐字节一致的 401（不视为匿名可访问、不触达上游、不记密钥 ID），零密钥（从未设置或删除最后一枚）时全部 `/ai/<slug>/*` 含探活统一 404；聚合停用/到期/不存在 404；模型未启用 / 无可用上游 404；预算硬限额 429 + `ai_budget_exceeded` + `Retry-After`。例外：非零密钥且至少到达鉴权阶段时，不带任何凭据的 `HEAD` / `GET /ai/<slug>/api/hello` 是客户端连接预热探测，跳过鉴权与预算检查直接回 200，只代表地址可达，不代表密钥有效，也不触达上游；带了任意凭据照常校验（错误或全部停用 401，正确 200）；零密钥时探活同样 404。上游 3xx 不跟随，映射 502；AI 上游目标地址恒允许本机/局域网（`allowPrivate` 恒 true，UI 不提供开关，2026-11-26 用户口径），仍只接受 http/https 且禁止 userinfo。

### 3.1 视频三段式与签名 ID

- 创建：`POST /v1/videos` 成功后返回 `id` 为 jose compact JWS（HS256）：`<base64url(header)>.<base64url(payload)>.<base64url(signature)>`，header 固定 `{"alg":"HS256"}`。`payload` 固定字段顺序（v2）：版本 `v=2`、签发聚合 ID `a` 与 slug `s`、资源 ID `r`、上游任务 ID `u`、签发时间 `t`、命中模型行索引 `m`、该行上游模型名 `w`、创建时的对外名 `n`（即命中目标的 `mapping`）；签名密钥由 `secret.key` 经 HMAC-SHA256 派生（32 字节，域分隔）。验签算法固定 HS256，必须同时匹配当前聚合 ID/slug、资源、启用且可服务的同一视频行、对外名，且聚合中仍存在该对外名的 video 目标（四元组归属；模型行属于聚合但该对外名目标已被移除时一律 404）；查询/下载从签名取对外名写日志，上游名不变。访问日志中新旧两种签名 ID 形状（JWS 与旧 `sdv1.` 三段自写格式）均替换为 `[signed]`。签名 payload 携带 `exp`（签发时间 + 24 小时，常量 `VIDEO_ID_TTL_SECONDS` 可调），过期 ID 验签拒绝并按「视频任务不存在」返回 `404`；客户端需在 24 小时内完成取回，过期后重新发起视频生成。
- 查询：`GET /v1/videos/{id}`；下载：`GET /v1/videos/{id}/content`。
- 只接受 `GET`；`HEAD` 返回 405 + `Allow: GET, OPTIONS`；不支持 `Range`。聚合密钥鉴权先于方法检查：无有效聚合凭据时 HEAD/GET 均先经 401/404，405 适用于已通过聚合鉴权的请求。
- 下载流式转发，不缓存、不落盘，单次上限 512MB；保留上游 `content-type`。
- 跨聚合、被篡改、格式错误、缺字段、旧版未绑定聚合的签名、旧 `sdv1.` 三段自写格式、资源移除 / 停用、行停用/变更/删除、聚合不再包含该资源或行、行不匹配签发行一律 404，不回落其他行、不触达上游；升级前已签发的视频任务 ID 升级后统一失效（不迁移）。
- 不建任务表；创建成功计费一次，查询与下载不计费；后续失败不退款。

### 3.2 ASR 与 TTS

- ASR：只接受 `multipart/form-data`（否则 415）；累计读取原始请求体超过 25MB（无论是否声明 Content-Length）立即中止并返回 413「请求体过大」；从开始读取 multipart 起超过 60 秒未读完立即中止并返回 408「ASR 上传超时」（`error.code=asr_upload_timeout`）；两种情况均使用 OpenAI 错误信封、不触达上游并释放并发与在途内存。缺文件/多文件/重复 `model` 保持 400。网关解析后重建 multipart 转发：其他字段名/值、唯一音频文件字节/文件名/MIME 保持语义一致，`model` 改写为命中行上游模型名（缺则补，重复 400），boundary 与 part 顺序由网关重建，不保证原字节/boundary 透传。响应 JSON 原样返回；日志不写音频内容、转写文本或 `speakers[].speaker_id`。
- 上游超时与流式 idle：按类型既有超时从请求开始计算，覆盖响应头与响应体读取；到期立即中止上游、不输出半截 JSON，返回协议对应固定脱敏 504（文案不泄漏上游 URL/host/key/正文），不误计费或计单位用量。流式响应（SSE 与视频内容二进制流）收到响应头后不设总时长上限，但任意连续 120 秒无新数据即中止上游：SSE 输出协议对应脱敏错误帧（Anthropic `event: error` / OpenAI 错误帧 / Responses `event: error`），访问日志 `detail.stream_error=true`、采样错误类别 `stream_mid_error`，流开始后不故障转移、不计费/不写费用键/不计单位用量；二进制流关闭连接且不作为成功完成。`count_tokens` 整次上游请求（含响应体）受 10 秒总 deadline 约束，超时回退本地估算 200（带 `x-subdeck-token-estimate: 1`）并记录负缓存/冷却。
- TTS：端点类型固定 `audio-speech`，由资源级 `typeConfig.provider` 选择 `openai` / `azure` / `volcengine-v1` / `volcengine-v3` / `minimax`。仅当资源类型为 `tts` 或至少一行模型的有效类型为 `tts` 时，编辑器在「基础信息」显示资源级「TTS 上游配置」并可读写白名单字段；非 TTS 资源不显示、不写 `typeConfig` 并保留旧值。`provider` 必选且五选一；可选字段 `defaultVoice`、`format`、`sampleRate`、`authMode`、`resourceId`、`protocol`、`cluster`、`apiVersion` 按 provider 生效（字段范围与默认值：`format` openai/azure/volcengine-v1 支持 `mp3/opus/aac/flac/wav/pcm`，volcengine-v3 支持 `mp3/pcm/opus/ogg_opus`，minimax 支持 `mp3/pcm/flac/wav`；`sampleRate` 8000/16000/22050/24000/32000/44100/48000；`authMode` new-console/legacy；`resourceId` 默认 `seed-tts-2.0`；`cluster` 默认 `volcano_tts`；`apiVersion` 默认 `2024-02-15-preview`；`defaultVoice` ≤128 字符且无控制字符）。`protocol` 仅支持 `http-chunked`，不支持 `sse`：不提供 `sse` 可选项，提交 `sse` 保存时拒绝并给出字段错误；升级启动整理会把合法 provider 的旧 `sse` 自动改为 `http-chunked`。五 provider 全部走同一条适配链路：网关负责路径、鉴权、请求字段与响应二进制化；完整音频缓冲成功后才返回，不返回半截音频、不落盘、不转码。成功响应只包含音频字节，没有 JSON 包装/base64 文本/302。
- TTS provider 摘要：OpenAI 用 Bearer 与 `/v1/audio/speech`；Azure 用 `api-key` 与 deployment URL；火山 v1 用 `appid|access_token` 与 `/api/v1/tts`；火山 v3 用 `X-Api-Key`（new-console 仅单 Key）或 `X-Api-App-Id`+`X-Api-Access-Key`（legacy）、`X-Api-Resource-Id` 与 NDJSON 结束码 `20000000`；MiniMax 用 `voice_setting` / `audio_setting`，响应 hex 音频解码，http(s) URL 统一返回 502 且 0 计费。
- TTS 限额：所有 provider 统一 `input` ≤300 个 Unicode 码点；空/纯空白或超限返回 400，均不触达上游。超时 120 秒（504）、音频 32MB / 原始响应 48MB / NDJSON 单行 8MB（502）。缺少/未知 `provider` 与 provider 专属字段非法按常规 TTS 配置错误显式 502（0 上游、0 计费），不静默降级；旧 `tts_resource_needs_resave` 错误码已移除。
- TTS 计费：按 `characters` 计费；MiniMax 优先 `extra_info.usage_characters`（异常放大按 300 夹取）。五 provider 都只在完整音频成功产出后计费一次；失败、空音频、超时、解析失败、配置错误、迁移未完成与客户端断开均 0 计费。openai/azure 也必须完整缓冲后才计费。
- openai/azure 的 4xx 保留上游状态码，但响应体由网关生成统一 OpenAI 风格 JSON，不再透传上游 JSON；适配型 provider 的 401/403/404/405/415 映射 502、413/422 映射 400。200 非音频响应（JSON/HTML/文本）一律 502 且不计费。
- TTS 音色：请求 `voice` 优先，空白回退 `typeConfig.defaultVoice`；不拉取音色列表，未知音色透传。v3 2.0 资源下 OpenAI 别名回落到默认音色（小何 2.0），默认音色明显为 1.0 时返回 502 且不触达上游。
- 管理员连接测试：TTS 固定用「你好，这是 Subdeck TTS 试听」（20 码点）与资源 `defaultVoice` 发起一次上游请求；成功时 `POST /api/v1/ai/models/actions/test` 复用该响应返回 `result.audio`（标准 Base64，无 `data:` 前缀/换行）、`result.audioContentType` 与 `result.audioBytes`，不二次合成。解码后音频 ≤2MiB 才返回 Base64；超限仍 HTTP 200 并返回 `audioBytes` 与 `result.audioError.code=tts_test_audio_too_large`，不返回半截音频；空音频/解码失败返回 502 `tts_test_audio_empty` / `tts_test_audio_invalid`。测试响应 `cache-control: no-store`，不写用量/审计/版本，不记录音频、Base64、Key 或 `Authorization`，也不计费。
- 管理页试听：仅 TTS 连接测试成功且带 `result.audio` 时显示「试听」；点击后才在浏览器内 Base64→Blob 并挂 `<audio controls>`，不自动播放、不下载/保存/转存，不走 `localStorage`/`sessionStorage`/页面 URL。重测、关闭编辑器、路由离开、`pagehide`/`unload` 时移除播放器、清 `src` 并 `URL.revokeObjectURL`。超过 2MiB 禁用试听并提示，空/非法/播放失败显示可读提示；管理页 CSP 以 `media-src 'self' blob:` 允许本地 Blob 音频。公开 `/ai/<slug>/v1/audio/speech` 的二进制契约、32MB 上限、计费与失败切换不变。
- 旧 `volc-tts` 端点类型不再接受；`voices/formats/sampleRates/strictVoices/speaker` 废弃字段不再读取、渲染或写回。TTS 保存为整对象替换：只写本次提交的白名单字段，省略或留空的可选字段清空/回默认，不合并沿用旧值；未知/废弃旧键在启动整理时清除、保存不写回。升级启动时一次性幂等整理：合法 provider + `protocol=sse` 自动改为 `http-chunked` 并清除废弃/不适用键（含旧单厂商废弃键 `speaker`，清理后保持启用）；缺/非法 `provider`、无法解析配置或含旧 `volc-tts` 端点的资源保留数据但 `enabled=0` 并标「需重新配置 provider」，在编辑器补选 `provider` 并保存后资源保持停用，需手动启用并保存；不会自动猜测/回填 `provider`。
- 视频内容、音频内容、声纹、上游 Key / 管理员凭据不写入日志、数据库、审计、版本快照或导出。
- AI 网关访问日志：每次真正向上游发请求前记录本次密钥的 ID 与名称（落库取最后一次尝试），`detail.upstream_key_id` 为 `ai_upstream_keys.id`（上游「不需要鉴权」记 0），`detail.upstream_key_name` 为清洗后的名称（≤60 码点，id=0 时不写）；非 499 行另记 `detail.candidate_index`（最后被发出的候选序号，1 起）与 `detail.upstream_attempts`（实际发出的上游请求数，含换密钥与 thinking 重试）。499 行只写 `upstream_key_*`，候选与次数看 `abort_candidate_index` / `abort_upstream_attempts`，`abort_*` 四键不变。未触达上游的行不写这 4 个键。只记 ID 与名称，不记密钥内容、打码值或上游地址；详情面板以「AI 模型 / 实际模型 / 命中候选 / 上游密钥」等中文行展示，`target_type` 不单独显示。

## 4. 按单位计量与计费

### 4.1 模式与单位

计费只属于模型行：`ai_models[i].pricing` 可选，`configured === true` 才生效；缺省 / `{}` / `configured !== true` 视为**未计费**（仍记录请求与单位用量，不产生费用）。没有集群默认计费、没有继承；资源级 `ai_pricing_*` 仅保留旧数据/回滚读取，不参与新模型计价。计费模式、单价与计费单位都按**命中模型行**解析。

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
- **费用定格（AI-3）**：请求完成时把当次费用写进访问日志 `detail`（`cost` / `cost_mode`，表达式有档位再带 `cost_tier`；算不出 `cost_unknown`；未配置 `cost_unbilled`），三态互斥。按量四项用量全 0 的成功请求记「费用未知」，不记 0 元；按量、按次补单次费用上限（`MAX_BILLING_COST`），超限记未知；计数表与 `detail.cost` 用同一个 6 位小数金额。费用只算一次，之后统计只读这个定格值，不再按当前价格重算。
- `requests` 单位永远可算，不产生未知费用。
- 计量入账同时写入 `ai_usage_counters`：`characters`、`audio_seconds`、`images`、`video_seconds`、`estimated_requests`；旧 token / 请求 / 费用列不变。

### 4.4 表达式变量

新增 6 个变量，取值与本次请求实际单位用量一致：

| 变量 | 含义 |
|---|---|
| `chars` | 输入字符数（非对话） |
| `audioSeconds` | 音频时长秒数（非对话） |
| `images` | 图片张数（非对话） |
| `videoSeconds` | 视频时长秒数（非对话） |
| `units` | 命中行计费单位换算前用量（非对话；按命中行单位取 characters / audio_seconds / images / video_seconds / tokens / requests；tokens 优先上游 tokens 否则计费输入+输出，requests 为 1 次成功请求） |
| `requests` | 成功请求次数（非对话），通常为 1 |

旧变量（`p`、`c`、`cr`、`cc`、`len`、时间 / 节假日变量）与历史求值结果不变；未知变量仍报错。对话模型的新变量（`chars`/`audioSeconds`/`images`/`videoSeconds`/`units`/`requests`）保持 0。非对话模型表达式 `units` 取命中行计费单位换算前实际用量；缺少用量的单位按既有未知/估算规则，不把 0 当真实费用；历史日志定格不回算。表达式在服务端按白名单解析求值，不执行任意代码。

### 4.5 预算

- **费用预算**：8 类模型都适用；估算费用计入；未知费用不计入。
- **token 预算**：只对「当前生效单位为 tokens」的计费语义生效：
  - chat 始终保留；
  - embedding / rerank / moderation 的 tokens 模式；
  - 非 token 类型在预算编辑器中隐藏 token 输入，已保存的 token 限额保留但不参与拦截 / 告警；
  - `per_request`、`expression`、非 tokens 的 `per_unit` 不参与 token 预算。
- 资源级预算与旧资源级能力已移除：旧 `ai_budget`/`ai_capabilities` 停止读取并在启动时清理，保存写空值；`GET/PUT /api/v1/resources/:id/ai-budget` 接口已移除并返回 404；UI 不提供资源级预算入口，网关不按资源预算拦截。
- 模型级预算 `ai_models[i].budget` 本轮只保存/回读/版本/审计，**不执行**；`ai_usage_counters` 结构不变。
- 聚合预算继续执行：硬限额 429、`warn` 只告警、全局执行开关不变。
- **密钥级费用/用量限额（D 批 3/3）**：AI 聚合的每枚访问密钥新增可选 `budget`（`enabled`、`dailyTokens`/`monthlyTokens` 0–1e12 整数、`dailyCost`/`monthlyCost` 0–1e9 最多 6 位小数、`softPercent` 50–95 默认 80、`hardAction` `reject`/`warn` 默认 `reject`）；开启时至少一项限额，0 合法；省略保持、`null`/空对象清除、`enabled=false` 保留数值但停用告警/拦截；非 AI 聚合提交 422。校验复用预算归一并严格拒绝布尔/十六进制/指数/NaN/Infinity/负值/超 6 位小数/未知字段，错误路径 `body.budget*`；变更写在 `aggregate.key_create`/`aggregate.key_update` 审计（`fields` 含 `budget`，detail 仅字段值，不含密钥值）。执行顺序为聚合预算 → 密钥级预算 → 密钥 RPM/TPM/并发配额（模型预算只保存/回读/版本、不执行）；密钥预算在触达上游前判定并覆盖所有 AI 业务请求（含 `count_tokens` 与非对话入口），`reject` 超限返回 429 `ai_budget_exceeded`（`budget.scope='key'`、`scopeId=keyId`、含 period/metric/used/limit/resetAt 与 `Retry-After`/`X-Budget-Reset-At`，中文文案含聚合名与密钥名、不含密钥值），不触达上游、不消耗配额、不增加用量计数，仍写访问日志与密钥请求统计；`warn` 继续请求并硬告警；软/硬告警每周期每级每密钥一次并复用 `ai_budget_alert`（eventKey 含 key scope/id/周期/级别）。计数落 `ai_usage_counters(scope_type='key')`，按北京时间自然日/月重置；全局执行开关关闭时不告警/不拦截但计数继续，开启立即恢复；配置/开关修改下一条请求立即生效；轮换/停用/重启保留 id 与计数，删除后新密钥从零开始；费用未知不计入费用限额；DB 读取异常 fail-open 并记非敏感告警。现有密钥无 `budget` 视为未配置、既有配额不变；启用后从后续请求累计，**不回算启用前同周期用量**（首次启用/停用或清空后重新启用均在管理端更新路径显式清空当前周期密钥计数与启用标记，删除密钥清理标记），UI 明示该口径。

### 4.6 统计与报表

- `/api/v1/stats/traffic` 的 `ai.units` 新增：`characters`、`audioSeconds`、`images`、`videoSeconds`、`requests`、`estimatedRequests`、`costUnknownRequests`。
- `ai.channels[]` 新增 `modelType` 与 `units`（含上述字段）。
- **统计只读定格费用（AI-3）**：渠道行费用 = 计费行合法定格 `cost` 之和；没有合法定格金额的计费行（`cost` 缺失或非法、`cost_unknown`、无键行）按「费用未知」计入 `costUnknownRequests` 与 `costTotalRequests`，不按当前价格回算；未计费行（`cost_unbilled`）在费用统计里视同不存在；非计费行即使带费用键也不计入。`costEvaluatedRequests` 是有合法定格金额的行数，`expressionErrorRequests` 固定 0。改价只影响之后的请求。统计接口不返回 `legacyCostRequests`、`holidayDataMissingYears` 与渠道行 `missingYears`；`holidayData` 保留。
- **按访问密钥用量与导出（D 批 3/3）**：`GET /api/v1/ai/usage/keys`（`range=24h|7d|30d`、可选 `aggregateId`/`keyId`、`page`/`pageSize` 默认 20 上限 200；非法/未知参数 422；范围受日志保留期约束）按「聚合 + 密钥 id」返回请求数、计费请求数、失败数、四类 Token、单位用量、估算请求数、费用/费用未知次数/费用状态与密钥状态（启用/停用/已删除/未归属）；`meta` 含 `since`、范围总请求数、已归属/未归属请求数且与行对账；历史无 `access_key_id` 行按聚合计为「未归属（历史）」不回填；含重试/故障转移只计 1 次请求、`count_tokens` 计请求不计 Token/费用，口径与 AI 消耗一致。导出 `GET /api/v1/ai/usage/export?section=keys`（仅允许 `range`+可选 `aggregateId/keyId`）固定 21 列（UTF-8 BOM/CRLF/公式前缀防护/20,000 行上限/`X-Export-Rows`/`X-Export-Truncated`/`no-store`/6 次每分钟限流/写 `ai_usage.export` 审计且不含密钥值；只读 PAT 403）。预算报表 `GET /api/v1/ai/usage?scope=key&period=day|month` 返回已配置限额的密钥行（聚合/密钥标识、掩码、启用状态、限额/用量/状态/预测/最近告警）；`section=budget&scope=key` 使用「聚合ID,聚合名称,密钥ID,密钥名称,密钥掩码 + 既有预算列（去除作用域/名称）」专用表头；既有 `aggregate`/`model` 响应与导出列不变。
- **用量报表导出与预测（4.11.0）**：`GET /api/v1/ai/usage` 每行追加只读 `prediction`（status/percent/projectedTokens/projectedCost/limitAt/elapsedPercent），按北京时间自然日/月已过时间线性外推；percent 允许 >100%，与现有 0–100 截断的 `percent` 分开展示；不写库、不进通知/审计、不影响 429/warn。`GET /api/v1/ai/usage/export?section=budget|channels` 分别导出「预算与限额」与「渠道与模型明细」聚合报表：预算跨分页导出全部已配置预算作用域，渠道导出全部渠道·模型组合（可选 channel+model 只导一组）；UTF-8 BOM/CRLF/公式前缀防护，上限 20,000 行，`X-Export-Rows`/`X-Export-Truncated` 标记；不导出逐请求访问日志、采样数据、通知或审计。
- **请求采样（4.11.0）**：默认关闭的管理端排障能力。只记录鉴权通过的 `/ai` 推理请求的脱敏摘要（计数、枚举、清洗后的名称与 token 数、按真实响应载荷记录的 `responseType`：SSE→`sse`、JSON 含 ASR/Image/Video 与 TTS JSON/错误→`json`、原始二进制音频→`binary`、未写出响应即断开/失败→空串，详情显示中文映射 JSON / SSE / 二进制 / —，历史样本不回填），不记录 prompt/响应正文/SSE/工具内容/密钥/IP/UA/URL；每小时上限与总量上限由数据库内事务保证，写入失败丢弃样本。采样数据不进入用量统计、预算计数、访问日志、审计或通知；详见 `docs/usage.md`。
- **上线清理**：本版本上线时由发版任务在切完新镜像后清空既有 `access_logs`（AI 调用与订阅 / 公开链接访问）与 `ai_usage_counters`，保留 `audit_logs`；清理前先备份。统计从空开始，不回填、不兼容上线前的调用记录。
- 统计页新增独立「按单位用量（非对话模型）」卡片与 10 列明细表（渠道、模型、类型、字符、音频秒、图片、视频秒、请求、估算·未知、预估费用），支持按渠道 · 模型筛选；原有 Token 表保持 10 列与旧汇总不变。
- 单位用量只统计非对话推理 `POST` 且 2xx 的记录；GET 查询 / 下载、非 2xx、`stream_error` 不计入。

### 4.7 模型级计费（无集群默认）

- 行 `pricing` 只允许 `mode`、`unit`、`unitSize`、`unitPrice`、`input`、`output`、`cacheWrite`、`cacheRead`、`request`、`multiplier`、`configured`、`expression` 12 个键；未知键丢弃。
- `configured === true`：使用行内值，缺省按行有效类型补齐（`mode=usage`、单位按类型默认、价格 0、倍率 1）；`configured !== true`：未计费，行内旧值原样保留但不生效。
- 计费单位：只按行有效类型；行 `unit` 为空/不兼容时取类型默认单位（chat/embedding/rerank/moderation→tokens；tts→characters；asr→audio_seconds；image→images；video→video_seconds）。
- 保存校验按行有效类型执行：chat 不能 `per_unit`、单位必须与该行类型兼容、`unitSize` 为正整数、价格/倍率范围与表达式语法同资源级；错误路径 `ai.models.<i>.pricing.<field>`。
- 计费、日志费用定格与预算判定都使用命中行的有效 pricing；统计只读日志里的定格值。`ai_usage_counters` 仍是集群/聚合级汇总，**不新增 model 维度**，费用为各命中模型费用之和。
- 读取视图只返回存储的原始行 `pricing`（没有则不返回），不写回默认值；公开 `/v1/models`、`/info` 不暴露价格字段。
- 旧资源级 `configured=true` 的 pricing 在启动迁移与旧单模型保存时复制到迁移行（行覆盖优先），旧单模型费用与升级前一致；新 UI 不再写资源级计费。

### 4.8 上游密钥有序列表

- `ai_upstream_keys` 是唯一密钥列表（含原 `resources.ai_key` 迁移的第一行）；按 `sort ASC, id ASC` 展示与选择，**第一个启用密钥优先**；无默认密钥、无权重、无 rotate/first 策略。
- 启动迁移：`ai_key` 非空且表中无相同明文时插入第一行「密钥 1」并顺延既有 `sort`；按明文比对幂等，`ai_key` 保留供回滚读取。
- 支持启用/禁用、上移/下移（`PUT /api/v1/resources/:id/ai-upstream-keys/order`，body `{ids}` 必须覆盖全部密钥）、新增/编辑/删除；上限 10；`auth=auto` 时最后一个启用密钥禁止禁用/删除（400）。
- 失败只进入短期冷却（401/403 300s、429 30s、5xx/超时 15s），不自动禁用；单请求最多尝试 3 个；全部冷却/无启用密钥时跳过该模型。其他 4xx 不冷却密钥。
- **单密钥测试（2.6.6）**：每把已保存密钥行提供「测试」，只对对话 / 向量 / 重排 / 语音合成 / 语音识别 / 图像 / 内容审核类型显示（视频不支持）；接口 `POST /api/v1/resources/:id/ai-upstream-keys/:keyId/actions/test` 只认路径密钥标识与可选 `modelRowId`，上游地址/端点/请求体只取该资源已保存配置，一次点击只发一次最小请求。测试成功清除该密钥冷却与失败次数（启用/停用不变），失败只返回状态码/超时/网络错误，不改变密钥状态。
- 密钥状态在页面上显示为「启用 / 停用 / 冷却 · 剩 N 分钟（秒）」，优先级「停用 > 冷却 > 启用」；面板说明写明 401/403 5 分钟、429 30 秒、5xx 与网络错误 15 秒、冷却结束自动恢复。「未使用」只在从未使用且失败 0 次时显示。
- 密钥仍加密存储，列表只返回掩码；现有「测试连接」/FetchModels 仍使用第一个启用密钥。

### 4.9 FetchModels

- `POST /api/v1/ai/models/actions/fetch`（仅登录管理端）：按当前草稿 `baseUrl`/`auth` 与提交 `apiKey` 或第一个启用密钥，`GET {baseUrl}/v1/models`（base 以 `/v1` 结尾不重复）；只读，不写资源/用量/计费，不跟随重定向，`allowPrivate` 恒 true。
- 响应从 `data[].id`（兼容顶层数组）读取，去重/trim；401/403、非 JSON、网络/超时、缺 baseUrl/密钥返回可读错误。UI 勾选后只新增 `model=id,mappings=[id],type=chat,endpoints=[]`，端点/类型需手动补。

### 4.11 按密钥配额（4.6.0）

- **范围**：仅 AI 聚合的访问密钥；按「聚合 + 密钥」生效，对该密钥下所有模型有效；不做聚合级默认值、模型维度、按密钥计费或余额。
- **默认关闭**：新密钥与迁移的默认密钥都不启用；关闭时不检查、不计数、不改变既有 429/预算/上游行为。
- **三项**：RPM（默认 60，1–10,000）、TPM（默认 200,000，1–100,000,000）、并发（默认 4，1–1,000）；可留空表示该维度不限，但开启时至少填写一项；0、负数、小数、非数字与超范围拒绝。
- **准入顺序**：聚合预算 → 并发 → RPM → TPM，只返回第一个命中的原因；预算同时超限返回 `ai_budget_exceeded`，预算 `warn` 不拦截但配额仍拦截；本地已拒绝的请求不触达上游。
- **RPM/并发**：固定 60 秒窗口；并发从鉴权通过开始占用，成功、失败、超时、客户端断开与流式中断都释放；被拒不占槽、不增加 RPM。排除 `GET /v1/models`、网关信息、`/api/hello`、视频查询/下载与 OPTIONS。
- **TPM**：输入 + 输出；只对对话/Responses/向量/重排/审核生效；流式以最终 usage 只入账一次，中断或缺少 usage 时按已观测/估算入账一次，不中途打断已开始的响应；`count_tokens` 与语音/图像/视频不耗 TPM，但仍受 RPM/并发。
- **错误**：HTTP 429，`code` 为 `ai_rpm_exceeded` / `ai_tpm_exceeded` / `ai_concurrency_exceeded`，`Retry-After` 为窗口剩余秒数（1–60，并发固定 1），响应体同时带 `retryAfter`；沿用 Anthropic/OpenAI 错误信封、CORS、`request-id` 与 `no-store`，不包含密钥名称/id/掩码/明文。三个错误码与 `retryAfter`（1–60）登记为 OpenAPI `components.schemas.AiGatewayQuotaError`；公开 `/ai` 路径不在 `/api/v1` 管理面 OpenAPI 内，该 schema 只固定错误字段口径，完整信封按客户端协议。
- **状态**：只在进程内（窗口 + 计数器），不写数据库；重启清零；轮换/停用保留；关闭配额立即丢弃窗口与并发计数（无需等下一次请求），关闭期间不检查、不计数，重新开启从开启时刻从零开始；删除密钥即清理其内存状态，新建密钥从零开始；轮换不能绕过限额。被拒请求仍写访问日志与密钥请求统计。

### 4.10 同 base URL 资源合并（2.6.0 一次性）

- 启动迁移 `ai_base_url_merge_v1` 在发布口径转换之后执行；按规范化 base URL（trim、去末尾 `/`、host 小写，`https://<host>` 与 `https://<host>/` 同组）分组，组内 >1 才合并；单资源与无效 URL 不动。
- 新资源名称 `AI 集群 · <host>`，slug 由 host 派生并在资源/聚合命名空间内查重；`enabled` 取组内任一，`description` 记录合并资源数。
- 模型行按 `model + 有效类型` 去重：mappings 取并集、端点优先第一条非空、pricing 优先第一条已配置、enabled 为任一行；每行写显式 `type`。不同上游模型的同名 mapping（含跨类型）按资源内唯一保留第一处并记录，不改名。
- 密钥池：组内 `ai_upstream_keys` 按旧资源 id、旧 sort/id 排序，按 `key_cipher` 去重后写入新资源，`sort` 从 1 递增，保留 enabled/weight/冷却等列语义；`resources.ai_key` 镜像第一把密文。
- 旧资源写 `merged_into = 新资源 id` 归档，不物理删除；资源列表/计数与 AI 工具列表隐藏归档行，按 id 的详情/版本历史仍可读。
- 所有 `kind='ai'` 聚合的 `config.targets` 直接重映射旧 resourceId→新 id，按 `(resourceId, model, type)` 去重并保留 max priority / max weight；`mode`/`budget`/旧 `modelIds/strategy/failover/modelWeights` 原样保留。（本次迁移执行时聚合目标尚无 `mapping` 维度；后续版本目标身份为四元组，由迁移 014 把存量目标按模型行 `mappings` 展开为每对外名一条——同 base URL 合并的去重键不含 `mapping`，不会合并同行不同对外名的目标。）
- 全部写入同一事务；失败回滚且不写 marker，下次启动重试；二次启动零变化。备份沿用发布口径转换在同一次启动中生成的备份，不重复大备份。

### 4.12 Thinking 策略（资源级）

- 资源级字段 `ai.thinkingPolicy` 三值枚举：`auto`（界面「跟随全局阈值（默认）」，默认值）/ `always`（「总是注入 disabled」）/ `never`（「从不注入」）；仅对 Anthropic 上游生效。
- 新建 AI 模型弹窗与资源编辑器「基础信息」提供同一三选项控件；新建默认 `auto`，编辑回读已存值（旧资源缺失或非法值显示 `auto`）；保存任意字段都携带当前 `ai.thinkingPolicy`，不会重置或丢失；非法值提交 API 返回 422 并指向 `ai.thinkingPolicy`。
- 五级优先级：全局紧急覆盖 > 资源 `thinkingPolicy` > 设置页模式/阈值 > 环境变量 `AI_THINKING_MODE`/`AI_THINKING_MIN_MAX_TOKENS` > 代码默认（off / 1024）；客户端显式 `thinking` 始终原样透传，OpenAI 上游永不注入。
- TTS 资源级 `typeConfig.protocol` 仅支持 `http-chunked`：UI 无可选 `sse`，保存 `sse` 返回 422（指向 `body.ai.typeConfig.protocol`）；历史库遗留 `sse` 在启动整理自动改为 `http-chunked`，默认 `http-chunked`。

### 4.13 失败链路归因（D 批 3/3）

- 已鉴权进入 AI 网关逻辑的业务请求（含预算/配额 429、无可用上游、上游失败、499、流式错误、`count_tokens` 与非对话入口；不含 OPTIONS、`/api/hello`、`/v1/models`、视频查询/下载、鉴权失败/404）无论采样开关均记录有界归因到访问日志 `detail.attribution`（与访问日志同 `log_retention_days` 保留期并随日志清理，不新增独立保留设置；采样表/配置/口径不变）。
- 轨迹结构：请求摘要；候选列表按实际路由/尝试顺序（主备按 `targets[]` 顺序、常规按 priority 降序并同层按 weight 抽样）且跳过项按该顺序实际位置保留（最多 50 项：资源/对外与上游模型/模型与目标类型/模式/优先级权重/是否尝试/跳过原因枚举 `no_endpoint`/`no_key`/`cooldown`/`invalid_config`/`client_abort`/`budget`/`quota`/`other`）；每次真实上游尝试（最多 20 项：序号/候选序/资源/模型/端点类型/上游线路协议/候选内密钥序号/上游密钥 id、清洗名称、仅末 4 位掩码 `****末4`（不暴露前 4+末 4）/上游状态码/错误类别/耗时 ms/`retry`/`failover`/结果/流式错误；等上游响应头/未建连接阶段 499 记为 `interrupted`/`client_abort` 并记录真实耗时）；最终结果（客户端状态、错误类别、最终候选/尝试/资源/模型/端点/上游密钥、候选与尝试真实总数、重试/切换次数、`truncated`、流式错误、中断阶段、响应类型与既有 Token/费用）。`retry=true` 表示同一候选重试，`failover=true` 表示实际尝试的候选序号增大（主备模式界面「主备切换」、常规「切换候选」）；首次尝试均 false，跳过候选不计尝试与切换。
- 错误类别固定 15 枚举（`none`、`client_abort`、`stream_mid_error`、`upstream_rate_limited`、`upstream_auth`、`upstream_rejected`、`upstream_unavailable`、`upstream_timeout`、`upstream_network`、`upstream_blocked`、`gateway_quota`、`gateway_budget`、`gateway_invalid`、`gateway_unavailable`、`gateway_internal`）；字段清洗限长，序列化前预裁剪到整条 `detail` JSON ≤8000 字符（超限截断尾部并置 `truncated=true`、保留真实总数与最终结果，不触发 `safeDetail` 整体占位），采集异常不影响网关响应/状态码/既有日志字段；既有 `candidate_index`/`upstream_attempts`/`upstream_key_id`/`upstream_key_name`/`abort_*` 键名与值保持不变；不记录/不返回正文、提示词、工具参数、请求/响应头、Authorization/Cookie、密钥明文/密文/摘要、完整 URL 或原始上游报文。
- 查询：`GET /api/v1/logs/access` 新增可选筛选 `retried=true|false`、`failover=true|false`、`errorCategory=<枚举>`（AND、非法/未知 422，历史无归因行不匹配），列表不展开轨迹并返回 `accessKeyMask`；`GET /api/v1/logs/access/:id/attribution`（不存在/超保留期 404、非 AI 422、历史 200 `{available:false, reason:'legacy', ...}`、有轨迹返回请求/候选/尝试/最终/截断；Cookie/只读/读写 PAT 可读、匿名 401、`no-store`、不写审计）；历史日志不回填。前端访问日志页提供对应筛选与归因详情区块（采样详情跳转可自动打开归因）。

## 5. 资源字段与版本快照

`ai_models` 每项：`{model(上游名), mappings(原始/对外名数组≥1，资源内唯一，默认[model]), enabled, type, endpoints:[{name,type,path,method}], pricing?, budget?}`；无 `upstream`/`capabilities`/行 `typeConfig`。资源级 `ai_type_config` 用于 TTS 资源级白名单配置（非 TTS 资源忽略请求并保留旧边界）；`ai_model_type`/`ai_limits`/`ai_pricing_*` 列保留为旧数据回退边界；`ai_capabilities`/`ai_budget` 停止读取并在启动时清理为 `[]`/空串；`ai_upstream_keys.sort` 列保留。

- 旧资源启动迁移：旧条目 `{model:逻辑名, upstream}` → `{model: upstream||逻辑名, mappings:[逻辑名], ...}`；空列用 `ai_model` 回填单行单映射；旧资源级端点复制到首行并补 `name`；旧资源级 `configured=true` 价格复制到迁移行；`ai_model` 镜像=首启用行首映射、`ai_endpoints` 镜像=首启用行端点；连续两次启动结果一致。
- 版本快照按 `docs/usage.md` §4.10 共享脱敏（结构化递归、有限轮编码检测、对已检出残余失败关闭（仅覆盖已知结构化形态）；DB 内部占位 `⟦••••⟧` 非敏感值；旧 profile 行读取/恢复投影脱敏）。
- 版本快照的 `ai.models[]` 含 `model/mappings/enabled/type/endpoints(name)/pricing?/budget?`；恢复旧快照按同一迁移规则转换并复制旧价，无 budget 补空，并剥离旧资源级 `capabilities`/`budget` 与废弃 TTS 键；恢复新快照不丢映射/行价/预算；模型改名/单行多映射变化都会出现在 diff。
- 模型预算随模型行保存/回读/版本/审计；本轮不执行，缺失/空=未配置。
- `ai_upstream_keys.sort` 只在首次加列时按 `id ASC` 回填，重启不重置；旧字段仅作数据回退读取，不再参与新写入。
- 审计详情使用中文字段标签，不包含 Key、媒体字节或声纹；模型摘要显示「上游名 → 对外名」与行端点类型、行价/未计费，不出现行能力/行 typeConfig/上游映射旧字段。

## 6. 不兼容变更与数据兼容

- 4.1 起不再保留旧 `/cc` 对话入口与旧公开路径前缀/后缀；旧地址统一 404，不提供 301/302、别名或旧字段兼容。
- 数据层仍读取并迁移旧行/旧列（如资源级端点、旧价格、旧密钥）；这些只用于升级与回退读取，不构成外部契约。
- 视频旧前缀 ID 未上线使用，直接 404，不提供迁移。
- 所有 schema 变更均为增量列、幂等；升级前备份数据目录（`subdeck.db` 与 `secret.key` 成对），回滚通过整库备份恢复，不提供跨版本原地降级。
- 4.25.0 运行时依赖 15 → 34（含 jose/zod/yaml/fast-xml-parser 等 19 项新增），全部经依赖治理门禁（licenses:check 271/0、audit 0、SBOM、生产闭包 155 目录纯 JS）验收；默认自动化测试不访问真实外网或真实付费上游。
