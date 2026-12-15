---
status: current
owner: dev
updated: 2026-12-16
canonical_for: ["usage"]
supersedes: []
---

# 使用指南

本文由 README 的使用说明迁出，覆盖部署、初始化、资源/聚合/MCP/AI 聚合、反向代理、数据备份与安全建议。快速开始与项目简介见根 `README.md`。

## 界面预览

P8-R1 起管理端为 React 界面：左侧导航分为资源、聚合、AI 助手、监控、统计与日志、设置；资源与聚合以卡片展示公开路径、启停、类型、密钥与缓存状态，编辑器和弹窗支持深浅色与 390px 移动端。所有资源列表共用同一卡片栅格（390 单列 / 720–1199 两列 / ≥1200 三列，卡片尺寸、间距与槽位一致）；所有资源编辑器共用同一标签式外壳（页头、分区、消息、保存与未保存守卫位置一致），类型差异只在内容区。

![资源列表](screenshots/resources.png)

![聚合列表](screenshots/aggregates.png)

![资源编辑器](screenshots/editor.png)

![设置](screenshots/settings.png)

![AI 助手](screenshots/ai.png)

![移动端资源列表（390px）](screenshots/mobile.png)

截图来自自动化临时实例，使用测试对象名，访问密钥与密码均已掩码或未展示。

## 功能

- **多类型资源**：规则（代理规则、书源净化规则、书源目录规则）、TVBox 源、书源合集（Legado / 阅读，单条书源或书源数组）、订阅清单（OPML）、AI 模型、通用文件，发布为对应的公开聚合（4.1 起公开路径无后缀）；AI 模型只作为网关上游，不单独发布。规则资源在列表里统一归入「规则」，再按三个子类型筛选。
- **AI 模型资源**：一个资源 = 一个上游连接 + 多个模型（模型=上游模型、映射=对外名）；模型行保存上游模型名、原始模型（映射）列表、类型、端点（名称 + 单行 JSON）与可选价格/预算，`capabilities` 与行级 `typeConfig` 已冻结移除（仅 TTS 资源级「TTS 上游配置」可读写，见 4.5）。端点每行两列「名称 + 单行 JSON」：JSON 只含 `path`/`method`/可选 `type`，内置类型只做预设（Chat / Responses / Responses Compact / Anthropic / Embeddings / Rerank / Speech / Transcriptions / Images / Video / Moderation 全量 11 种，不兼容项禁用），无预览、无独立 type 输入；`type` 解析顺序为显式 > path 后缀推导 > 要求补 type，路径必须是安全 `/...`（不要求标准后缀）。端点可选：留空保存后按模型类型+资源协议自动使用默认端点；非空时非对话最多 1 条、chat ≤16 条。鉴权头按端点协议自动选择（Anthropic 用 `x-api-key`，OpenAI 系用 `Authorization: Bearer`）；可选择「上游不需要鉴权」，本地 Ollama / LM Studio 默认允许访问（AI 上游恒允许本机/局域网）。编辑页为三 Tab（基础信息 / 模型 / 模型映射，与其他资源编辑器共用同一外壳），模型以卡片网格展示、抽屉编辑；映射在独立 Tab 用扁平两列表格 `原始模型 → 替换模型` 维护；每张模型卡可直接「测试连接」（当前草稿、该行端点、第一个启用密钥，结果弹窗）。模型 Tab 提供「从上游获取模型」（`GET {baseUrl}/v1/models`，只读），勾选后只新增名称，类型默认 chat、端点留空（按类型默认，可手动补）。密钥为单一有序列表（含原默认密钥），第一个启用优先，可启停/排序/增删改，最后启用保护；保存后不回显，只显示掩码。每张 AI 模型卡片带「可用性」按钮：打开后可查看最近 1 小时的当前可用率与延迟、所选窗口（24 小时 / 7 天 / 30 天）的可用率与首字延迟折线趋势（无请求的时段断线，不按 0 补齐），5xx、429、上游拒绝与流式中途错误计为失败，本地校验错误与客户端断开不计入；统计按资源归属，同名模型的多个资源不会混算。
- **启用 / 停用**：资源列表可直接切换发布状态；停用的资源不对外提供，也不会参与任何聚合，即使之前已在聚合中勾选。聚合卡片同样可以直接切换启用 / 停用，停用后公开链接返回 404，配置本身保留。代理订阅卡片可以单独停用，停用后不参与任何订阅聚合。
- **第三方链接导入与自动更新**：新建规则、TVBox 源、书源合集或通用文件时，可以手写内容，也可以填写第三方订阅 / 配置链接；TVBox 支持明文、2423 加密与 Base64 JSON，代理规则支持逐行文本与 YAML `payload:`，书源净化 / 目录规则支持 Legado 规则数组、单条规则对象或常见包装字段，书源合集支持 Legado 书源数组、单条书源对象或常见包装字段。GitHub 的 `blob` / `raw` 页面链接会自动转换为 `raw.githubusercontent.com` 地址后再导入。来源链接会随资源保存，默认每 6 小时自动拉取一次最新内容，间隔和开关都可以在「资源设置」中修改；也可以随时点击编辑器顶部工具栏的「同步」或「资源设置」中的「立即同步」直接重新拉取并生成新版本（立即生效）。
- **资源来源标记**：资源卡片会标出「自定义」或「第三方链接」，自动更新失败时显示「更新失败」及原因。
- **在线编辑**：行号、草稿自动保存、版本冲突保护、导入 / 导出、复制资源、版本历史与一键恢复。常用操作（资源设置、同步、创建副本、删除资源）直接放在编辑器操作区，不需要展开二级菜单。所有资源编辑器（规则 / TVBox / 书源 / OPML / 通用 / AI / 代理订阅）共用同一标签式外壳：页头（返回 / 标题 / 类型与状态 / 启用 / 复制链接 / 保存 / 更多）、错误与草稿横幅、分区标签、单一保存入口；TVBox 与书源体检改为「体检」分区，默认打开「内容」，访问过的分区保持挂载；单分区类型不显示多余标签。列表统一为 1 / 2 / 3 列轻卡，桌面表格视图仅在 ≥900 显示，更窄视口固定卡片。
- **代理订阅发布**：保存即生效，支持 ETag / 304 与 CORS；资源、规则聚合和 TVBox 聚合还会返回 Last-Modified，Nikki 定时拉取更省流量。
- **统计与日志**：侧栏独立页面分为「流量统计 / AI 消耗 / AI 采样 / 访问日志 / 操作日志 / 通知记录」六个标签，按 24 小时 / 7 天 / 30 天查看公开代理订阅、规则（代理 / 净化 / 目录）、TVBox、书源、通用文件与 AI 网关的请求量、响应流量、失败数和热门目标；AI 请求仍计入流量统计的总请求数，但 token 详情只在「AI 消耗」展示。Claude Code 等客户端进程启动时的连接预热探测（`/api/hello`）只在访问日志里可查，不计入流量统计、AI 消耗与任何客户端统计，历史探测记录同样不计入。访问日志可按类型、状态、关键词与访问密钥筛选（密钥维度只记 id/名称，不记明文或掩码），AI 网关日志还可按渠道、模型与「只看流式」过滤，记录命中的聚合 / 资源、输出格式、来源 IP 与状态码，不记录查询参数和 token。AI 网关的每条日志（含失败请求与 token 计数）额外记录模型名、上游实际模型、输入 / 输出 token 数、缓存用量、流式标记、首字耗时与失败原因分类，点击日志行可打开详情抽屉查看完整信息；「AI 消耗」标签展示 Token 总量 / 输入（非缓存）/ 输出 / 缓存读取 / 缓存写入五卡、调用数、计费请求数、失败数、token 消耗趋势图、按「聚合」明细、按「渠道 + 模型」明细、总预估费用与明细预估费用列、流式占比与平均首字耗时，预估费用 = 计费请求完成时写入 `detail.cost` 的定格金额之和（改价不影响历史，无法定格的计费行按「费用未知」计、不按当前价回算），请求列可含失败与 token 计数请求、费用只计成功推理请求，同模型不同渠道分行；按「聚合」明细按请求数降序展示全部聚合（请求 / 失败 / Token 合计 / 定格预估费用 / 最近调用，费用沿同一定格口径），停用、到期或无密钥聚合的 404 请求仍并入该聚合行，无法归属聚合的请求不进聚合明细、调用数仍包含；无法归属渠道的历史请求不出现在 AI 消耗明细与筛选项，但调用数、token 总量与趋势仍包含它们，访问日志仍保留原始记录与「未记录渠道」筛选；模型可用性则在各 AI 模型卡片的「可用性」按钮中按资源查看。token 消耗趋势图按与上方图表相同的时区分桶，柱高为输入（非缓存）+ 输出 + 缓存读取 + 缓存写入四项之和，悬停和数据表可拆分四项，同样不含 token 计数请求。token 总量口径说明：input_tokens 随上游协议计数——OpenAI 的 prompt_tokens 含缓存命中部分，Anthropic 的 input_tokens 不含 cache_read / cache_creation（缓存量单独记录在日志的 cache 明细中）；统计页展示时 OpenAI 输入已扣除缓存读取，缓存读取 / 写入单列，不重复计入输入；历史记录未采集缓存明细时按 0 展示；token 计数请求（count_tokens）免费且高频，其 token 不计入总量，只计入调用数。后台操作（登录、资源 / 聚合 / 代理订阅 / 通知渠道的增删改与启停、设置变更、账号密码更新、AI 密钥查看与网关调用）写入操作日志；写操作记录字段级安全明细，详情列显示摘要，整行可点击或用 Enter / Space 打开右侧抽屉查看旧值 → 新值、成员增删、正文版本摘要与密钥状态，密码、密钥、完整 URL、请求头与正文原文不会保存，超过 8000 字符按优先级裁剪且保持 JSON 合法，旧版日志仍按原摘要展示。访问日志在请求结束时同步逐条写入 SQLite（复用预编译语句、不用有界队列或异步丢弃，启用 SQLite WAL 持久化），超长 detail 会降级为合法摘要；写入失败只记脱敏告警（name/code），不影响请求响应。访问日志默认保留 90 天，可在「统计与日志 → 日志设置」弹窗调整为 7-365 天（留空恢复默认 90 天）；查询范围固定提供 24 小时 / 7 天 / 30 天 / 90 天，当前保留期达到 180 天时追加 180 天、达到 365 天时追加 365 天；请求超过当前保留期的范围会返回 422 `invalid_range`，调小保留期后超出范围自动收窄。操作日志保留 365 天，启动与每 6 小时自动清理；支持按当前时间范围与搜索词导出 CSV（最多 10,000 条，每 IP 每分钟 6 次，导出动作写入 `audit.export` 审计，不记录搜索词）。「通知记录」按事件标签展示推送结果与失败原因，事件包括来源同步失败、订阅阈值、订阅节点骤降、书源大面积失效、AI 网关批量报错、TVBox 体检失败、MCP 巡检失败、MCP 工具变更、AI 预算告警、服务离线、服务恢复、主机离线、主机恢复、主机资源告警、服务证书即将到期、聚合即将到期、聚合到期、备份成功、备份失败与资源内容变更（共 20 类，其中 4.5.0 新增 6 类、4.8.0 新增 2 类备份事件、4.9.0 新增订阅节点骤降、4.10.0 新增资源内容变更）。
- **AI 用量导出与预测（4.11.0）**：「AI 消耗」页「预算与限额」「渠道与模型明细」两张表标题栏各新增「导出 CSV」，按当前筛选（预算：聚合/模型 + 日/月；渠道：24 小时/7 天/30 天 + 可选渠道·模型）导出全部行，不受页面分页与「前 12 组」限制。文件为 UTF-8 BOM + CRLF，含逗号/引号/换行/公式前缀的单元格按 RFC 4180 转义并前置单引号；响应头带 `X-Export-Rows`/`X-Export-Truncated`，超过 20,000 行只保留前 20,000 行；导出按行流式生成、不落临时文件，每 IP 每分钟 6 次，成功写入 `ai_usage.export` 审计（只含 section/scope/period/range/rows/truncated）。导出需管理员会话或读写 PAT，只读 PAT 403、匿名 401。预算表新增「预测」列：按北京时间当前周期已过时间线性外推期末 Token/费用、预测使用率与预计达到限额时间，只展示、不写库、不告警、不影响 429/warn；周期已过不足 5% 显示「预测不可用（周期刚开始）」，零额度或已超限显示「已耗尽」，无限额/非 token 计费不参与。进度条增加 50% 提示、软阈值与 100% 硬限额三档刻度；50% 仅视觉提示，不改变状态、不发通知，告警仍按软阈值与 100% 硬限额各一次。
- **AI 请求采样（4.11.0）**：「统计与日志」第 3 个标签「AI 采样」提供默认关闭的请求摘要采样，用于排查上游协议兼容问题。开启后按比例（1–100%，默认 10%）与每小时上限（1–1000，默认 100，按北京时间自然小时）记录脱敏摘要，保留 1–72 小时（默认 24），总量上限 20,000 条、超限最旧优先删除，清理任务启动即执行一次并每小时运行；列表、分页、汇总、最早时间与筛选项（聚合/模型）都只统计当前保留期内的样本，调小保留期立即生效，过期样本详情不可见。只采样鉴权通过的 `/ai` 推理请求（messages / chat / responses / embeddings / rerank / moderations / tts / asr / image / video POST），不采样 `/api/hello`、`/v1/models`、`/info`、OPTIONS、鉴权失败与视频查询/下载。样本只含请求 ID、聚合/资源名称与 id、客户端/上游 model、协议/端点/传输方式、候选/尝试、上游/客户端状态、响应类型、用量来源、首字节/总耗时、四个 token 数、消息数/是否带 system/工具数量/max_tokens、stop_reason 与错误类别；不存 prompt、响应正文、SSE 帧、工具名/参数、媒体字节、Authorization/Cookie、访问密钥或上游 key、IP、User-Agent、上游 URL/host/query。写入在响应结束后经独立连接完成，失败或超限直接丢样本，不影响响应、SSE、访问日志、用量与预算；关闭时不查询也不写入。配置、列表、详情与清空仅管理员会话可用（只读/读写 PAT 均 403，匿名 401，写操作走 CSRF/同源），采样键不进入通用 `/api/v1/settings` 的读写范围；修改写 `ai_sampling.update`，清空写 `ai_sampling.clear`（只记配置值或删除行数）。样本随 `subdeck.db` 与 WebDAV 备份保留，保留期只作用于活库。
- **访问密钥**：只为聚合开启 token 保护（资源不再有访问密钥），通过 `?token=` 或 `x-access-token` / `x-token` 请求头校验。代理订阅还可单独设置访问密钥：公开订阅链接按同一套参数校验，访问密钥长度为 16–128 个字符；读取接口只返回是否已设置密钥，不回显密钥或掩码；页面保存后仅显示掩码，请在保存前复制保存，丢失只能重新生成并保存。复制链接时先选择客户端格式（mihomo / sing-box / Stash 等，mihomo 为默认），完整链接只在登录后生成链接的操作中返回并写入剪贴板，页面仅显示掩码、不进入 DOM / 日志；清除密钥后链接恢复公开。订阅密钥只影响该订阅的独立公开链接，不改动引用它的普通聚合 token。受保护链接统一复制完整 URL（含 `?token=`）；订阅聚合的访问密钥链接先选择输出格式与格式选项（mihomo 默认），其他聚合复制前二次确认「链接包含访问密钥，请勿公开分享」；已保存明文 token 不回显、不进入 DOM / URL / 存储 / 日志 / 截图，Toast 只提示「已复制」。AI 网关已存密钥区只提供「轮换」「复制」两个独立动作（不再有「轮换并复制」）；聚合编辑器已存密钥提供「复制受保护链接」。任何入口拿不到生效 token 时最多 refetch 一次，仍失败就阻止复制并说明原因，绝不静默复制无 token 链接。
- **聚合配置（七种类型）**：
  - **订阅**：直接勾选资源配置里的代理订阅，发布为固定公开链接，支持多种客户端格式透传。
  - **规则**：合并本机同子类型的规则资源。代理规则按 behavior 校验并精确去重，输出一条规则集；书源净化规则与书源目录规则按规则内容去重、重新分配唯一 ID，输出 Legado 可直接导入的 JSON 数组。
  - **TVBox**：勾选本机 TVBox 源，发布为 TVBox 多仓索引（`urls`）；多仓型资源会展开其中的单资源，单配置资源使用自身的公开链接，不合并线路。
  - **书源订阅**：默认自动合并本机全部启用中的书源合集，也可以改为手动勾选指定合集；按 `bookSourceUrl` 去重后合并为纯 JSON 数组，发布为 Legado / 阅读可直接导入的书源订阅。新增合集后自动模式立即生效，无需再编辑订阅。可选健康过滤「全部书源」或「网络可达」；后者只排除最近 30 天内最新结果为疑似失效的书源，未体检 / 未知 / 结果过期仍保留。
  - **AI 聚合**：目标到模型行（`resourceId + 上游 model + type`），一个 `/ai/<slug>` 可同时服务对话/向量/重排/语音/图像/视频/审核；主备忽略客户端模型名、按 targets 顺序（顺序第一为主，失败依次切换），常规按客户端模型名精确匹配、组内 priority 分层 + 同层权重；priority 数字越大越先，故障转移、上游冷却、SSE 流式、工具调用、`/v1/models`、`count_tokens` 与预算继续可用。可为聚合配置日 / 月预算与软 / 硬限额（资源级预算已停止配置/执行、旧值只读保留且保存不清空，模型预算只保存不执行），每个模型可配置最多 10 个有序上游密钥。
  - **整包配置**：把代理订阅、规则集、策略组与白名单设置组合成完整 mihomo / Nikki YAML，发布为 `/profile/<slug>`，强制访问密钥；YAML 内的 rule-provider 使用 profile 自身路径 `/profile/<slug>/rule/<key>` 与 profile token，不再引用资源直链；支持预览、复制、下载、版本历史与一键恢复。
  - **文件聚合**：把 1 个或多个同格式的 OPML/raw 资源发布成一个公开文件，路径为 `/opml/<file-slug>` 或 `/raw/<file-slug>`，访问密钥可选；单资源也可以发布。
- **Claude Code / CC Switch 接入**：把客户端 Base URL 指向 `/ai/<slug>`，访问密钥填聚合 token；上游切换完全由 Sub-Deck 完成，客户端无需感知。
- **AI 助手**：兼容 OpenAI Chat Completions 协议，支持 DeepSeek、OpenAI、Moonshot、中转站等；可通过工具抓取网页、探测采集接口、读取和校验已有配置，并诊断资源、聚合、TVBox 站点、规则、AI 端点和访问日志；写入操作先生成提案，确认后才保存。AI 助手使用「AI 助手 → AI 设置」弹窗中单独保存的对话接口，与资源配置里的 AI 模型互不影响。AI 助手不走 MCP transport/client，也不持有 MCP Token；它与内置 MCP 仅共用工具注册表 / 执行器，功能等价但不走 MCP（详见 [`docs/ai-assistant-mcp.md`](ai-assistant-mcp.md)）。
- **代理订阅**：在「资源配置 → 代理订阅」中直接管理单条代理订阅，支持远程 URL、本地内容、来源合并、请求 UA、标签、缓存与流量开关。订阅列表使用统一的资源卡片外框与操作槽；编辑/新建为独立页面，聚合管理里的订阅编辑器仍用 Sheet，二者分「基本 / 来源 / 高级」三个分区（访问密钥在基本、预览解析在来源、标签与处理流程在高级），字段、校验与保存行为不变。新建时只需填写「名称」；内部标识由系统自动生成并在界面隐藏，链接与聚合引用使用内部标识并保持稳定。聚合配置可以直接引用这些代理订阅，成员变化后公开链接保持不变。转换使用容器内的官方 Sub-Store 后端，不再运行独立的 Sub-Store 容器或前端。
- **书源体检**：资源配置 → 书源合集与体检在同一个页面；顶部汇总条和每张合集卡片显示体检结论，点「体检详情」在宽弹窗内查看单条书源明细，历史与设置也在同一弹窗内切换，并可按当前筛选导出 CSV（只含 host 与网络层结果，需人工确认后再清理）。对启用中的书源合集做网络层体检。L1 探测 `bookSourceUrl`，L2 在 `searchUrl` 可构造时把 `{{key}}` 替换为「测试」、`{{page}}` 替换为 1 后再探测；只发送显式 UA（取书源 `header` 中合法的 `User-Agent`，否则使用 `Sub-Deck-HealthCheck/1.0`），不发送 Cookie / Authorization / Referer，不执行 `@js` / `<js>`。通过只代表站点与搜索地址返回了非空 2xx 内容，不代表内容可用。默认关闭自动体检，可在书源体检看板的设置弹窗中选择 24 / 72 / 168 小时；手动批次和单条复检均 5 分钟限频，同一时间只允许一个批次。看板支持状态 / 合集筛选、每页 50 条、详情抽屉、最近 10 次历史、进度与取消；取消 / 超时未开始的条目不写入结果，不会覆盖上一次结论。
- **订阅体检**：代理订阅页顶部是订阅卡片（显示显示名、host、体检状态、流量、到期日期、响应与最近成功），并使用与其他资源页一致的统一页头 / 列表壳；页头「新建代理订阅」进入独立新建页 `/subscriptions/new`，卡片编辑进入 `/subscriptions/<内部标识>` 编辑页，保存后回到列表，取消或离开时按未保存修改确认；编辑与新建复用同一个订阅编辑器，跨页、保存回列表。页面不再渲染独立的「代理订阅体检」面板，汇总与逐条体检信息收进卡片与顶部统计；页头刷新按钮（`aria-label`「刷新」）重新读取订阅体检数据；空列表时页面内显示「暂无代理订阅」与前往聚合配置入口，不重复放新建按钮。卡片上可直接启停、体检、编辑与删除。体检对远程订阅做只读探测：GET 首个地址，收到响应头即取消正文，记录 HTTP 状态、TTFB、最近 10 次中位数与 `subscription-userinfo` 中的流量 / 到期信息，不下载订阅内容，也不检测节点是否可用。默认每 6 小时自动体检一次（可关闭，可选 6 / 12 / 24 小时，入口在代理订阅页的体检设置弹窗），手动体检（单条与全部）不限频，同一订阅同时只允许一次体检；自动体检按设定周期独立执行、不受手动触发影响；全部体检后台并发 3、总预算 90 秒，未完成的项不会记为失败。流量已用 ≥ 80% 或剩余 ≤ 7 天（两项阈值均可调）时标出，并可推送通知；订阅地址或 UA 变更后旧结果标记「配置已变更」，不参与阈值判断。失败按 DNS、TLS 证书、连接拒绝/重置、连接超时、体检超时、HTTP 4xx/5xx、重定向、安全策略等类别给出中文建议，并持久化白名单底层错误码（如 `ECONNREFUSED`、`UND_ERR_CONNECT_TIMEOUT`、`CERT_HAS_EXPIRED`）；不保存原始异常全文或 token。UA 仍按代理订阅自身的 UA 字段使用，没有「忽略证书错误」开关；不自动更换 UA/IP，不新增自动重试。只保存 host、状态、TTFB、流量字段与配置摘要，不保存完整订阅 URL。历史保留最近 100 条 / 90 天；删除订阅会清理体检记录，重命名会迁移历史。
- **TVBox / 直播源体检与 EPG / 台标模板**：资源配置 → TVBox 筛选项顶部提供体检面板，可手动体检 TVBox 源与 M3U / TXT 直播列表，记录可用性、失败类别、HTTP 状态与耗时；支持进度、取消、详情筛选与历史。自动体检与频道抽检默认关闭；单次最多 50 个资源、5 分钟预算、并发 4、同域 1 次/秒、单请求 10 秒 / 2 MB / 5 跳。TVBox 资源可设置 EPG 与台标 URL 模板（支持 `{name}` / `{id}` / `{date}`），只补全空的 `epg` / `logo`；未配置模板时公开 JSON 与 1.29.1 逐字节一致。不代理视频流，不自动删除失效源，多仓索引不应用模板。
- **规则多生态输出**：代理规则聚合在 `/rules/proxy/<slug>` 之外，还提供 `/rules/proxy/<slug>.sing-box.json` 与 `/rules/proxy/<slug>.adguard.txt`；登录态「更多格式」弹窗提供 mihomo / sing-box / AdGuard 预览、转换与跳过统计、复制与下载。资源本身不再直接发布，旧资源直链返回 404；无法等价转换的规则显式跳过并给出原因。
- **监控**：侧栏「监控」页面包含「主机」与「服务」两个 tab。主机 tab 维护名称、分组、到期与标签，展示在线状态、CPU/内存/磁盘/负载/网络/延迟丢包与采集器版本；每台主机有独立 `hk_` token，可复制 root/sudo 一键安装命令、查看/轮换 token、下载采集器产物并核对 SHA-256；编辑主机可开启「资源告警」（默认关闭）。服务 tab 以 HTTP / TCP / Ping 探测目标，展示最近 50 次心跳、24h/30d 可用率、响应时间与 HTTPS 证书剩余天数；HTTP 可选响应断言（关键字、JSON、响应头、响应时间）；支持暂停/恢复、按名称确认删除与每项通知开关；维护窗口与状态页事件从服务工具栏「事件与维护」维护。公开状态页 `/status/<slug>` 默认关闭、可选 token，4.10.0 起展示维护与事件。家庭服务与客户端接入已下线，旧数据保留但不展示；详见下文「8. 监控」。
- **通知渠道**：只支持通用 Webhook 与邮件（SMTP），最多 10 个渠道，可分别订阅来源同步失败、订阅阈值、订阅节点骤降、书源大面积失效、AI 网关批量报错、TVBox 体检失败、MCP 巡检失败、MCP 工具变更、AI 预算告警、服务离线、服务恢复、主机离线、主机恢复、主机资源告警、服务证书即将到期、聚合即将到期、聚合到期、备份成功、备份失败与资源内容变更（共 20 类事件，按来源与订阅 / AI、MCP 与 TVBox / 服务、主机与到期 / 备份四组展示）、单独启停并发送测试通知（保存前也可测试草稿）。新建渠道默认只勾选 4.5.0 之前的 10 类事件，节点骤降、主机、证书、聚合、备份与资源内容变更事件必须手动勾选；资源变更摘要的冷却在「设置 → 通知 → 通知策略」配置（1–168 小时，默认 6 小时，按资源生效）；已有渠道的订阅不会被自动追加。通用 Webhook 可选配置 16–256 位签名密钥：发送时带 `X-SubDeck-Timestamp`（十进制秒）与 `X-SubDeck-Signature: sha256=<hex>`，签名内容为 `<timestamp>.<原始 JSON body>`，接收端可据此重算并拒绝被篡改或重放的请求；重试会生成新的时间戳与签名，未配置密钥时不发送这两个头。Webhook 请求体支持三种格式：标准 JSON（`event` / `object` / `title` / `message` / `timestamp`）、飞书文本（`msg_type=text`，可直接对接飞书群机器人）与自定义 JSON 模板；模板占位符只允许 `{{event}}`、`{{object}}`、`{{title}}`、`{{message}}`、`{{timestamp}}`，必须放在 JSON 字符串内，最长 8192 字符，保存时校验 JSON 合法性与占位符白名单。邮件渠道填写 SMTP 服务器、端口、发件人与收件人（最多 10 个），可选用户名与密码；端口 465 可勾选隐式 TLS，未勾选时自动尝试 STARTTLS，服务器不支持 STARTTLS 且已填密码时默认拒绝发送，只有显式勾选「允许明文认证」才继续。SMTP 密码与其它渠道凭据一样加密保存，接口只返回 `host:port` 掩码、是否已设置密码以及服务器/端口/TLS/用户名/发件人/收件人等非敏感连接信息；密码不回显。发送失败只显示固定分类，不回传服务器响应原文或密码。配置中的 Webhook URL、鉴权头值与 SMTP 密码整体 AES-256-GCM 加密，接口与页面只返回固定掩码（`协议 + host/****`、`host:port`）；编辑时密钥留空表示保持不变，也可显式清除。Webhook 默认放行本机与内网地址（不再有「允许内网/本机」开关），每次重定向都会重新校验，跨源重定向会丢弃自定义鉴权头、签名与时间戳，同源重定向保留。发送异步排队（并发上限 4、等待队列上限 100），不阻塞来源同步和订阅体检；单次最长 10 秒、响应体最多读取 64 KB。测试通知只尝试 1 次（最长 10 秒）、不重试；正式通知可重试错误（Webhook 超时/DNS/连接/TLS/5xx；SMTP 连接/超时/临时 4xx）最多 3 次总尝试（间隔 1s / 4s），每次重试重新生成正文时间戳与 `X-SubDeck-Timestamp`/`X-SubDeck-Signature` 并按本次时间戳与原始 body 重算签名；4xx（含 408/429）、重定向超限、响应过大、地址无效、安全阻断、凭据不可用与 SMTP 认证失败/5xx 永久拒绝均只尝试 1 次；投递为至少一次语义，超时后可能重复到达。同一渠道同一次事件只写 1 条发送记录，记录实际尝试次数与耗时（含重试等待，整数毫秒）；测试通知每次只写 1 条 `test` 记录。队列满时超出渠道不发起请求，写 `result='skipped'`、原因「队列已满」、尝试 0 次；服务关闭时停止接收新派发，队列中未开始任务写 `result='skipped'`、原因「服务关闭」、尝试 0 次，在途任务在通知关闭预算（500ms 与总关闭剩余预算取小）内尽量完成，超时主动中止并写「服务关闭」与已实际尝试次数。去重窗口在「设置 → 通知 → 通知策略」配置（1–60 分钟，默认 10 分钟，保存后立即生效），作用于通用事件（MCP 巡检失败/工具变更、书源/TVBox 体检失败等），按「事件类型 + 事件对象 + 渠道」独立计算，窗口内同键同渠道不重复投递也不新增记录，失败/队列满/关闭跳过不记成功状态、后续仍可投递，恢复/成功清理会清除该事件对象下全部渠道状态（升级后旧去重状态不迁移，窗口内最多多提醒一次）；专用口径不随该设置变化：来源同步失败每资源 24 小时、订阅阈值每订阅 24 小时、AI 聚合批量报错每聚合/模型 30 分钟（10 分钟内失败 ≥5 次触发，成功不清零）、订阅节点骤降按冷却小时，服务/主机/证书/聚合到期/资源变更/备份/AI 预算/维护补发保持各自状态机规则。发送记录状态统一为 `sent`/`failed`/`skipped`（旧数据 `success` 兼容读取），「统计与日志 → 通知记录」保留 30 天 / 最近 200 条，页面最多展示 100 条，结果列显示中文（成功/失败/跳过/未知）与耗时（`N ms` / `N.N s` / `—`）及尝试次数；删除渠道不删除历史记录。Webhook 编辑支持 `clearUrl` 显式清空已保存地址（渠道保留但清空后不可发送，测试/派发返回可读的地址无效结果，重新填写合法地址后恢复）与 `clearHeaderName` 清空已保存鉴权头名称并联动清空鉴权头值（`clearHeaderName` 同时提供新名称+新值以新值为准）；省略字段保持旧值，新建仍必须填写合法 URL，鉴权头值拒绝 CR/LF/控制字符，保留头与非法字符校验不变。旧版本已下线的通知类型（飞书群机器人、PushPlus、ntfy、Bark、Gotify）会显示为「旧类型（已下线）」，派发与可用渠道判断都会过滤它们，不再发送、不解密其配置，也不产生新的发送记录，可删除或编辑转换为 Webhook/邮件。
- **芋道式后台界面**：自动 / 浅色 / 深色三态主题（内部值 `auto` / `light` / `dark`，默认 `auto`，存储键 `subdeck:theme`；深色为 Graphite Cyan，浅色为 Steel Cyan，支持 `prefers-reduced-motion` 动效降级）。≥900 使用浮动菜单卡（260 可收起 / 76 rail）与内容整体居中、顶栏/页脚同框架、无会话标签条；右内容列包一层与菜单卡同语言的玻璃内容框（桌面同顶底、移动 8px 外留，内容内边距不变）；<900 使用顶栏 + 底部导航，页脚改为内容末尾静态块。设置页 ≥1200 双列、<1200 单列横向分区；内容卡片自动高度、同行等高。主题切换与账号菜单在顶栏，侧栏底部显示版本；页面底部备案栏可在「设置 → 备案信息」填写 ICP 备案号与公安备案号，两者留空时只保留最小高度，登录页与初始化页同步展示。
- **Docker 部署**：单镜像运行，数据保存在挂载目录，升级不丢配置；订阅引擎随主镜像一起发布，不占用额外端口。

## 快速开始

### 方式一：Docker（推荐）

要求已安装 Docker 与 Docker Compose。

```bash
# 推荐：直接使用已发布镜像
SUB_DECK_IMAGE=z499738316/subdeck:latest docker compose up -d
# 公开镜像支持 linux/amd64 与 linux/arm64
# 或按 README 的 Docker 构建步骤生成本地镜像后：
# docker compose up -d
docker compose logs -f sub-deck
```

Compose 只启动一个 `sub-deck` 服务：

| 服务 | 作用 | 对外端口 |
| --- | --- | --- |
| `sub-deck` | Sub-Deck：登录保护、工作台、代理订阅、公开资源与聚合 | `8787` |

首次构建会从 GitHub 下载固定版本的 Sub-Store 转换核心并校验 SHA-256，不需要克隆前端仓库或安装 npm 依赖。首次启动不会生成随机密码：浏览器访问 `http://<服务器IP>:8787` 会显示初始化页面，由您自行设置管理员账号和密码。设置完成后登录进入工作台，侧栏有「资源」「聚合」「AI 助手」「监控」「统计与日志」「设置」六个入口：规则、TVBox、书源、OPML、AI 模型、通用文件和代理订阅都在「资源」页面的标签中维护，「聚合」用于直接勾选这些代理订阅、资源或模型并发布固定链接（MCP 聚合也在其中），「监控」用于管理主机与服务可用性监控；MCP 服务在「资源配置 → MCP」页签维护。管理员账号和密码都可以在「设置 → 管理员账号与密码」中修改；同一区域还提供 TOTP 两步验证：启用时显示一次性密钥与 otpauth 链接，用验证器生成 6 位验证码确认后生成 10 个一次性恢复码（只显示一次，16 位）；启用后登录先校验密码，再要求验证码或恢复码，关闭需要当前密码与验证码。两步验证密钥用 `secret.key` 加密保存，恢复码用 `secret.key` 做 HMAC-SHA256；缺少 `secret.key` 时无法启用，已启用但密钥不可解密时登录 fail closed（503），不会退化为只凭密码。同一挑战连续失败 5 次即作废，两步验证失败使用独立限流计数（6 次/60 秒），密码阶段成功不会清零。`/settings/2fa/setup` 只在未启用或密钥损坏时可用；已启用时换绑必须先关闭两步验证。转换核心在容器内启动需要几秒钟，可以在「设置 → 订阅引擎」查看当前状态；若显示未就绪，稍等片刻后重新检查即可。

> 初始化页面只在尚未设置管理员时出现。请在第一台设备上完成初始化，不要让未初始化的实例长期暴露在公网。

只有一个入口 `8787`，没有跳转：未登录时在您访问的地址显示登录页，登录成功后原地进入工作台。

也可以复制 `.env.example` 为 `.env`，取消注释并设置 `ADMIN_PASSWORD`，直接指定初始密码并跳过初始化页面（此时账号默认为 `admin`）：

```bash
cp .env.example .env
# 编辑 .env，设置 ADMIN_PASSWORD=你的密码
docker compose up -d
```

> `ADMIN_PASSWORD` 会在**每次容器启动时**把管理员密码同步为该值，适合找回密码；日常使用建议在设置好密码后从 `.env` 中移除。

停止与升级（升级前先备份，失败可回滚）：

```bash
# 1. 备份（冷备份 DB、secret.key、Sub-Store 与 VictoriaMetrics 数据；详见「数据、备份与恢复」）
docker compose stop
STAMP=$(date +%F-%H%M%S)
mkdir -p backups
cp -a data "backups/subdeck-$STAMP"
cp -a substore-data "backups/substore-$STAMP"

# 2. 升级：重新构建/拉取镜像后启动
docker compose up -d

# 3. 冒烟：/health、登录、公开链接、AI 网关、监控页
curl -fsS http://127.0.0.1:8787/health

# 4. 回滚（升级失败时）：停容器，用重命名保留旧目录后恢复备份，再启动上一版镜像
docker compose stop
mv data "data.bak-$STAMP"
mv substore-data "substore-data.bak-$STAMP"
cp -a "backups/subdeck-$STAMP" data
cp -a "backups/substore-$STAMP" substore-data
docker compose up -d
```

> 含 schema 迁移的版本不能只靠旧镜像降级：必须同时恢复与旧镜像匹配的 DB 与 `secret.key`。命令行恢复方式与路径限制见 [`docs/migrations/3.0-upgrade.md`](migrations/3.0-upgrade.md) 与 `dist/scripts/db-restore.js`。

内置转换核心固定在上游发布版本，升级时修改 `Dockerfile`（build args）中的 `SUBSTORE_VERSION` 和 `SUBSTORE_BUNDLE_SHA256`，重新构建镜像后再启动 `docker compose up -d`。构建阶段会校验 bundle 哈希，避免使用被替换的文件。

### 方式二：本地运行

需要 Node.js **26.13.0 或更高版本**（使用了内置 `node:sqlite`）。生产入口是构建产物，先构建再启动；运行时必须把 `DATA_DIR` 指向仓库外目录：

```bash
npm run build:web
npm run build:backend
DATA_DIR=/tmp/subdeck-data npm start
```

访问 `http://localhost:8787`，首次打开会进入初始化页面，设置管理员账号和密码后即可登录工作台。

开发时先用 `npm run build:backend` 构建，再运行 `npm run dev`（构建后运行 `dist/server.js`，无源码直跑）；前端开发使用 `npm run dev:web`（Vite 开发服务器，代理 `/api` 到本地后端）。运行自动化测试：

```bash
npm test          # 后端：Node 内置测试，使用临时 DATA_DIR
npm run test:web  # 前端：Vitest + React Testing Library
npm run e2e       # 端到端：Playwright 真实 Chromium，自动构建前端并使用临时 DATA_DIR/端口
```

本地运行订阅功能需要一个转换核心 bundle。下载官方发布文件后改名为 `.cjs`（上游 bundle 是 CommonJS，而本项目使用 ESM）：

```bash
mkdir -p substore
curl -fL -o substore/sub-store.bundle.cjs \
  https://github.com/sub-store-org/Sub-Store/releases/download/2.44.2/sub-store.bundle.js
DATA_DIR=/tmp/subdeck-data SUBSTORE_BUNDLE_PATH="$PWD/substore/sub-store.bundle.cjs" npm start
```

也可以设置 `SUBSTORE_BUNDLE_PATH` 指向任意位置的 bundle（默认路径在源码运行时为 `substore/sub-store.bundle.cjs`，构建产物运行时为 `dist/substore/sub-store.bundle.cjs`）。调试时可以设置 `SUBSTORE_EMBEDDED_VERBOSE=1` 查看转换核心日志。

如果已有独立运行的 Sub-Store 后端，可关闭内置引擎并连接它：

```bash
DATA_DIR=/tmp/subdeck-data \
SUBSTORE_EMBEDDED=false \
SUBSTORE_API_URL=http://127.0.0.1:3000 \
npm start
```

未提供 bundle 且未配置外部引擎时，规则、TVBox、资源导入、AI 助手与 AI 网关仍可用，但代理订阅与订阅聚合会提示引擎未启动。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 单一入口端口（登录页、工作台与代理订阅管理共用） |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | 项目下的 `data/`（运行时拒绝，必须显式指向仓库外目录） | 数据目录（Docker 中为 `/data`） |
| `HOST_AGENT_ASSET_DIR` | 空 | 额外的采集器产物只读目录，用于按 `<version>/` 子目录保留旧版本产物（如 `/data/agent-assets`）；查找顺序为先 `public/agent/<version>` 再该目录，仅接受 `install.sh`、`SHA256SUMS`、`linux-amd64`、`linux-arm64`。生产建议把两版四件放入挂载目录并只读挂载 |
| `ADMIN_PASSWORD` | 空 | 设置后每次启动同步管理员密码；为空则沿用数据库中的密码 |
| `SUBSTORE_EMBEDDED` | `true` | 是否在容器内启动 Sub-Store 转换核心；设为 `false` 时使用 `SUBSTORE_API_URL` |
| `SUBSTORE_EMBED_PORT` | `3100` | 内置转换核心的回环端口，只监听 `127.0.0.1` |
| `SUBSTORE_BUNDLE_PATH` | `dist/substore/sub-store.bundle.cjs` | 转换核心文件路径 |
| `SUBSTORE_DATA_DIR` | `<DATA_DIR>/substore` | 订阅引擎数据目录 |
| `SUBSTORE_EMBEDDED_VERBOSE` | 空 | 设为 `1` 时把转换核心日志输出到容器日志 |
| `SUBSTORE_API_URL` | 空 | 外部 Sub-Store 后端地址；仅在关闭内置引擎时使用 |
| `AI_THINKING_MODE` | `off` | Anthropic 上游未显式收到 `thinking` 时按 `max_tokens` 阈值补 `disabled`；设为 `passthrough` 完全不注入，保留上游默认行为。只对 thinking 策略为「跟随全局阈值」（`auto`，默认）的模型资源生效；设置页的「紧急覆盖」、单个资源的策略与设置页保存的模式优先级更高（设置页留空时才回落到本 env） |
| `AI_THINKING_MIN_MAX_TOKENS` | `1024` | `max_tokens` 达到该值且不是强制工具选择时不注入 `thinking`；设为 `0` 表示两条路径都从不注入（等价于 `passthrough` 的效果），非法值回落默认。同样只作用于 `auto` 策略的资源；设置页保存的阈值优先于本 env |
| `SUB_DECK_SQLITE_JOURNAL_MODE` | `wal` | SQLite 日志模式：`wal`（默认，配合 `synchronous=FULL`）或 `delete`（回退到 DELETE + FULL）；其他值启动失败。数据目录必须位于本地文件系统/本地卷，WAL 不支持 NFS/SMB/CIFS |
| `SUB_DECK_HOLIDAY_SCHEDULER` | 空（启用） | 设为 `0` 时关闭节假日远程定时刷新（启动后首次检查与 60 秒 tick 均不执行）；设置页手动刷新仍可用，求值继续使用已有缓存 / 内置表。`npm test` 默认设置该值为 `0`。D8 的预算执行开关不是环境变量，位于「设置 → AI 计费 → AI 预算执行」，默认开启 |
| `TRUST_PROXY` | 空 | 可信反向代理（逗号分隔的 IP、CIDR 或主机名，如 `nginx,router.example.com`）。默认不信任 `X-Forwarded-For`；主机名会定期重新解析 |
| `PROXY_SOCKET` | 空 | 反向代理专用 Unix socket 路径。只有该 socket 上的连接才解析 `X-Forwarded-For`；TCP 直连（包括 nginx 自身）一律记录 socket 对端地址。Docker 入口只允许 `/run/subdeck-proxy/` 下的文件名 |
| `SUB_DECK_DATA_ROOTS` | `/data` | 仅 Docker 入口：允许的 `DATA_DIR` 根（冒号分隔的绝对路径）。`DATA_DIR` 必须等于某个根或位于其下，入口只对这些路径做 `mkdir/chown`；自定义挂载点需显式覆盖 |
| `SUB_DECK_PROXY_SOCKET_DIRS` | `/run/subdeck-proxy` | 仅 Docker 入口：允许的 `PROXY_SOCKET` 目录（冒号分隔的绝对路径）；socket 必须是该目录下的普通文件名，且不能位于 `DATA_DIR` 内 |
| `PROXY_SECRET` | 空 | 反向代理共享密钥。请求头 `X-Subdeck-Proxy-Token` 与之匹配时才解析 `X-Forwarded-For`；适合 nginx 与 Sub-Deck 不共享目录的部署。密钥不会写入日志，也不会转发给 AI 上游 |
| `COOKIE_DOMAIN` | 空 | 跨子域名共享登录 Cookie 时设置，如 `.example.com` |
| `BACKUP_PASSPHRASE` | 空 | 自动备份加密口令（12–128 字符，至少一个非空白、不含控制字符）。只读环境变量，不写入数据库、设置、备份包、日志、审计或通知；未配置时不阻止未加密备份，但开启加密后缺失/过弱会让当次备份失败（失败关闭，绝不降级为未加密） |
| `TZ` | 系统时区 | 容器时区，Compose 默认 `Asia/Shanghai` |
| `VM_ENABLED` | `1` | 仅 Docker：是否启动内置 VictoriaMetrics。先去除两端 ASCII 空白（空格/制表符/换行/回车/垂直制表/换页）后仅 `1`/`0` 有效：`0`（含 `" 0 "`）关闭并在创建目录/日志前直接执行主进程；未设置默认启用且不告警；空串/纯空白/其他值（含 `false`、`2` 与非 ASCII 空白）按默认启用并只记类别日志，不打印原始值 |
| `VM_RETENTION_PERIOD` | `90d` | 仅 Docker：VM 数据保留期，支持 `30d`、`180d` 等 VM 格式 |
| `VM_MEMORY_LIMIT` | `256MB` | 仅 Docker：VM 缓存预算（`-memory.allowedBytes`），不是容器内存硬上限 |
| `VM_LATENCY_OFFSET` | `10s` | 仅 Docker：指标延迟可见窗口（VM `-search.latencyOffset`）；先去除两端 ASCII 空白（空格/制表符/换行/回车/垂直制表/换页）再校验，整数 + `s`/`m`/`h`，换算后 1–300 秒；纯空白按未设置取 `10s`；含 NBSP、全角空格、BOM 等非 ASCII 空白按非法处理；非法值回退 `10s` 并只记类别日志 |
| `VM_STORAGE_PATH` | `${DATA_DIR}/victoriametrics` | 仅 Docker：VM 数据目录；必须绝对路径，默认跟随 `DATA_DIR` |
| `VM_LISTEN_ADDR` | `127.0.0.1:8428` | 仅 Docker：VM 监听地址；只接受 loopback，不要改成 `0.0.0.0` |
| `VM_URL` | `http://127.0.0.1:8428`（仅 Docker 默认注入） | Node 侧写入/查询地址；只接受 `http` + loopback 主机（`127.0.0.1`、`localhost`、`[::1]`），无 userinfo/query/hash。非 loopback 地址会被拒绝并禁用集成（只记类别日志），不支持远程 VictoriaMetrics。Docker 未设置时用默认 loopback；显式空值（`.env` 中写 `VM_URL=`）禁用集成。本地 `npm start` 未设置或空值=禁用（不会自动连本机 8428） |
| `VM_QUEUE_MAX` | `2000` | 异步写入队列上限（行）；非法值回落 2000，上限钳制 100000 |

修改对外端口时，编辑 `.env` 中的 `PORT` 即可；Compose 会同步调整容器监听与端口映射。

启动期 `@fastify/env` 只校验 `PORT`、`HOST`、`COOKIE_DOMAIN`、`PROXY_SOCKET`、`DATA_DIR`、`TRUST_PROXY`、`VM_ENABLED`、`VM_URL` 八个变量（类型/范围/默认值），并且只校验、不消费——运行时仍直接读取 `process.env`。`HOST_AGENT_ASSET_DIR`、`PROXY_SECRET`、`VM_LATENCY_OFFSET`、`SUB_DECK_*` 等不在启动 schema：它们按运行时或启动早期各自处理，填错不会导致启动校验失败，但仍按各自说明生效。非法 `PORT`（非数字/越界/0）会在启动阶段直接失败。

内置引擎依赖镜像内的 `substore/sub-store.bundle.cjs`。如果该文件缺失或启动失败，代理订阅与订阅聚合会提示引擎未就绪；规则、TVBox、资源导入、AI 助手与 AI 网关不受影响。

### 内置 VictoriaMetrics（仅 Docker）

Docker 镜像内置固定版本 VictoriaMetrics（`v1.158.0`，Apache-2.0），容器入口默认把它作为第二个进程启动，只监听容器内 `127.0.0.1:8428`。不新增容器、不新增宿主机端口映射，`docker port` 仍只看到 `8787/tcp`；本地 `npm start` / `npm run dev` 不启动 VM。

- **数据目录**：默认 `/data/victoriametrics`（跟随 `DATA_DIR`），与 `subdeck.db`、`secret.key` 同在 `/data` 卷；不要指向 `/data` 根、`substore/`、`mcp-work/` 等已有数据目录，启动脚本会拒绝并回退默认目录。
- **保留期与磁盘**：默认保留 `90d`（`VM_RETENTION_PERIOD` 可改）；2.10.0 起写入主机与服务长期指标，磁盘占用随指标量和保留期增长，估算见下文「长期指标」。
- **内存**：`VM_MEMORY_LIMIT` 是 VM 的缓存预算，不是容器 cgroup 硬上限，不能理解为“最多只占 256MB”。512MB 内存的 VPS 建议设 `VM_MEMORY_LIMIT=128MB` 或 `VM_ENABLED=0`，并同时给容器设置内存限制。
- **延迟窗口**：VM 用 `-search.latencyOffset` 控制“多新的样本算可见”；2.10.1 起默认 `VM_LATENCY_OFFSET=10s`（原 VM 默认约 30 秒）。允许整数 + `s`/`m`/`h`（如 `5s`、`30s`、`1m`），换算后 1–300 秒。2.10.2 起启动脚本与应用侧都先去除两端 ASCII 空白（空格、制表符、换行、回车、垂直制表、换页）再校验：`" 30s"`、`"1m "` 等按 trim 后的值生效；纯空白按未设置取 `10s` 且不告警；内部空白（如 `30 s`）按非法处理；NBSP、全角空格、BOM 等其他 Unicode 空白不 trim，按非法处理并回退 `10s`。非法值日志只记「延迟参数非法」类别，不打印原始值；启动脚本与应用侧使用同一解析规则，历史查询响应返回生效整数秒。
- **关闭与回滚**：在 `.env` 或 Compose 中设 `VM_ENABLED=0` 后重建容器（`docker compose up -d`）即可完全回到单进程行为；已有的 `victoriametrics/` 目录保留不删除，回退旧镜像时也不会被读取或清理。
- **健康与排障**：容器 `HEALTHCHECK` 仍只检查 Subdeck `/health`；VM 健康不是容器 healthy 的硬条件。容器内可用 `docker exec <容器> wget -qO- http://127.0.0.1:8428/health` 检查；启动日志 `[vm-start]` 会打印 VM 版本与监听地址，VM 启动失败或超时不会阻塞 Subdeck 启动，也不会自动重启。
- **监听地址**：只接受 `127.0.0.1:<端口>` 或 `[::1]:<端口>`；空值、`0.0.0.0`、`::`、多地址或主机名会回退默认 loopback 并记录日志。端口与 `PORT`、`SUBSTORE_EMBED_PORT` 冲突时会跳过 VM，避免主服务起不来。
- **host 网络**：不推荐 `network_mode: host`；该模式下容器 loopback 就是宿主 loopback，`8428` 会出现在宿主机上，VM API 没有鉴权，可能被本机其他进程访问。不要把 `8428` 映射到宿主机或公网。应用侧只接受 loopback `VM_URL`；写成 `0.0.0.0`、`127.0.0.2`、内网 IP 或域名时集成直接禁用并只记类别日志，不支持远程 VM。

备份与恢复见下文「数据、备份与恢复」：在线直接 `tar`/复制 `/data` 可能拿到不一致的 VM 文件，最稳的方式是先停容器再整体复制。

### 长期指标（主机 + 服务，2.10.0 起）

主机每次成功上报、服务每次实际探测在 **SQLite 提交成功后**异步追加写入内置 VictoriaMetrics；SQLite 仍是业务事实源，现有 24h 卡片、服务 24h 响应图与 24h/30d 可用率数字不改数据源。VM 关闭、不可达、队列满或写入失败只降级，不影响上报响应、服务心跳、通知与现有页面。

- **写入指标**（固定集合，无高基数标签）：
  - 主机 14 个：`subdeck_host_cpu_percent`、`load1/5/15`、`memory_used/total_bytes`、`disk_used/total_bytes`、`network_receive/transmit_bytes_total`（累计值）、`uptime_seconds`、`latency_ms`（缺失不写）、`packet_loss_percent`（缺失不写）、`up`（每次成功上报恒为 1）。
  - 服务 4 个：`subdeck_service_up`（1/0）、`latency_ms`（仅成功）、`http_status`（仅 HTTP 类型且收到实际状态码）、`cert_expires_timestamp_seconds`（仅 HTTPS 读到证书）。
  - 标签只有 `host_id/host_name/group`、`monitor_id/name/group`；不写 token、目标 URL、错误原文、响应正文。名称/分组中的 `\`、`"`、换行按 Prometheus 规则转义。
- **查询 API**（管理员会话，仅 GET，不接受任意 PromQL、起止时间）：
  - `GET /api/v1/hosts/:id/metrics?range=1h|24h|7d|30d&step=30..86400`
  - `GET /api/v1/monitors/:id/metrics?range=1h|24h|7d|30d&step=30..86400`
  - 返回 `{enabled, range, step, latencyOffsetSeconds, series:[{metric, points:[[ts,value]]}]}`；`latencyOffsetSeconds` 是当前生效的延迟窗口整数秒（默认 10，`VM_LATENCY_OFFSET=1m` 时为 60），前端历史对话框按该值显示「最新点可能延迟约 N 秒」；每条序列 ≤1001 点，超限自动提升 step 并回显实际值；成功结果缓存 10 秒。主机网络返回 `_bytes_per_second` 派生速率，不返回累计值。
  - 查询层对每次 VM `query_range` 请求带 `nocache=1`，绕过 VictoriaMetrics 结果缓存。VM 默认缓存会按缓存网格对齐求值时间，新写入样本在 24h/7d/30d 等长范围可能返回空；只对这几条固定查询禁用缓存，不改 VM 全局启动参数（不影响其它查询的缓存性能）。
  - VM 未启用（`VM_ENABLED=0`、空/非法 `VM_URL` 或非 loopback `VM_URL`）返回 200 `enabled:false`（仍带生效延迟秒数）；已启用但不可达/超时返回 503 `vm_unavailable`（固定文案，不回显 VM 地址或上游响应）。
- **页面入口**：主机卡底部「历史」图标、服务详情「历史」按钮；对话框支持 1h/24h/7d/30d（默认 24h）。VM 未启用显示「长期历史未启用」，不可用显示「长期历史暂不可用」+ 重试，均不遮挡现有卡片/详情。
- **写入队列**：有界队列默认 2000 行 + 单飞 flush；单次写入超时 2 秒，失败丢弃该批并退避约 5 秒；队列满丢弃并计数。成功 / 失败日志只含计数与类别，不含名称、token 或目标。
- **可见延迟**：2.10.1 起默认 `VM_LATENCY_OFFSET=10s`（可调 1–300 秒），1h 图末端仍可能有约 10 秒滞后；历史对话框提示按查询响应里的 `latencyOffsetSeconds` 显示，不再写死 30 秒。
- **AI 工具豁免（coding-standards §26）**：2.10.1 决定不注册 AI/MCP 指标查询工具。理由：长期历史属于主机/服务运维元数据，交给 AI 助手或 MCP Token 读取会扩大暴露面；影响：AI 助手不能查询长期指标；替代：管理员历史对话框与 `GET /api/v1/hosts/:id/metrics`、`GET /api/v1/monitors/:id/metrics` 两个查询 API 已满足页面与脚本需求。该豁免由工具注册表契约测试确认，工具数量不变。
- **容量估算**：8 台现状约 112 样本/分钟；100 台主机 + 100 个服务约 1800 样本/分钟（30 行/秒、2.59M/天、约 233M 样本/90d），按压缩后 1–2 字节/样本估算约 0.23–0.47 GB/90d，另加索引与缓存；8 台约 16 万样本/天。队列 2000 行约覆盖 100+100 峰值 66 秒。小磁盘/小内存机器可缩短 `VM_RETENTION_PERIOD` 或 `VM_ENABLED=0`。
- **关闭与回滚**：`VM_ENABLED=0` 或显式空 `VM_URL`（`.env` 中写 `VM_URL=`，不要删掉整行）后重建容器即停止写入与查询，行为回到 2.9.2；Compose 对 `VM_URL` 使用“仅未设置时取默认”的单横线写法，显式空值会传入容器并禁用集成。`victoriametrics/` 保留不删除，重新启用从新点继续。不回填 SQLite 中的历史数据。
- **安全边界**：VM 只在容器内 `127.0.0.1:8428`，无鉴权（没有 HTTP 认证/加密层），作为残余风险接受；信任边界是「仅 loopback + 同容器进程」，任何能进入容器或使用 host 网络的进程都能读取这些指标。不要映射 8428、不要使用 host 网络；应用侧非 loopback `VM_URL` 会被拒绝并禁用集成（不是仅告警），不支持远程 VM。变更前评估主机名/分组的暴露范围。
- **备份**：冷备份 `/data`（含 `victoriametrics/`、`subdeck.db`、`secret.key`）可恢复旧点；在线直接复制 VM 目录不保证一致，最稳是停容器后备份。删除主机/监控后 VM 序列保留到保留期，查询 API 对已删除对象返回 404。

## 操作指南

### 1. 资源列表与启用 / 停用

资源列表按「全部 / 规则 / TVBox / 书源 / OPML / AI 模型 / 代理订阅 / 通用 / MCP」分标签；数据加载后 9 个类型标签均显示数量，其中 MCP 数量含内置与外部，任一段未加载时显示 `—`。切到「规则」后，下方还可以按「全部规则 / 代理规则 / 书源净化规则 / 书源目录规则」筛选子类型。「全部」混合展示所有资源、代理订阅与 MCP 卡片（内置 + 外部）；代理订阅卡片来自订阅体检结果，显示显示名、host、体检状态、流量、到期日期、响应与最近成功，MCP 与代理订阅都计入「全部」数量与工具栏结果数，同一搜索词同时过滤代理订阅、外部 MCP 与资源，搜索时内置 MCP 不出现；工具栏可以直接搜索名称、备注或订阅标签。每个列表页恰好一个新建入口：「全部」打开资源类型选择（规则 / TVBox / 书源 / OPML / 通用 / AI 模型 / MCP / 代理订阅，共 8 项），选后进入对应创建；各类型页直接打开本类型创建（规则 / TVBox / 书源 / OPML / 通用为固定类型的资源弹窗，不再出现资源类型选择器；AI 打开新建 AI 模型，MCP 打开 MCP 编辑器，代理订阅进入 `/subscriptions/new` 新建页）；空态不再重复放新建按钮。规则类型仍可选代理规则 / 书源净化 / 书源目录子类型，并可在创建时选择行为（classical/domain/ipcidr）与输出格式（text/yaml）。页头只保留标题/说明/操作，不再显示「N 条 · M 个结果」摘要，结果数统一在工具栏。资源列表与 AI 模型列表使用同一页头 / 筛选带 / 卡片栅格：390 单列、720–1199 两列、≥1200 三列，卡片尺寸、间距、标题 / 描述 / 元信息 / 操作槽一致，类型差异只在内容区；视图切换只在 ≥900 显示，更窄视口固定卡片。资源 / AI / MCP / 代理订阅卡底部操作槽统一为图标按钮：左侧内容操作（复制 / 可用性 / 接入 / 工具 / Token / 导出 / 体检等），右侧删除（danger）与编辑 / 管理，均带 `aria-label` 与 `title`，390 命中区 ≥40px；列表工具栏、表格行与页头中的次要操作优先使用图标按钮，保存 / 新建 / 确认等主操作保留文字。MCP 与其它类型共用同一页头、类型标签、搜索统计与卡片栅格：切到「MCP」后按名称或标识过滤外部 MCP，内置 subdeck 与外部 MCP 使用同一卡片外框与尺寸：内置项固定置顶、不可删除/改名/改 slug/改传输，直连固定开启，可启停并管理工具 / Token / 导出；外部项可新建、编辑、启停、开启直连、检查健康、配置工具、管理 Token、导出与删除。

每张卡片底部的状态按钮可以切换启用状态：

- **启用**：资源参与已勾选它的聚合；资源本身没有公开链接。
- **停用**：即使之前已在聚合中勾选，聚合也会跳过它。代理规则聚合会在输出头部注明跳过原因，书源订阅与 Legado/文件聚合会在响应头或预览中提示。

资源的公开链接与访问密钥已整体下线：资源卡不再提供发布入口，资源编辑器、设置与选择器只提供「去聚合发布」入口，不显示资源地址 / token。停用不会删除内容，重新启用后立即恢复参与聚合。

卡片底部会标出内容来源：「自定义」表示在本机手写，「第三方链接」表示从外部地址导入。开启自动更新时会显示检查频率，最近一次同步失败则显示「更新失败」及原因。

### 2. 新建资源与第三方链接

在「全部」页点击「新建」先选类型，或进入对应类型页（规则 / TVBox / 书源 / OPML / AI 模型 / 代理订阅 / 通用 / MCP）点击页头唯一的新建按钮直接打开本类型创建。规则页仍可选择规则子类型，并对代理规则选择行为与输出格式：

- **规则**：先选择子类型，创建后不可变更。
  - **代理规则**：Nikki / mihomo rule-provider，每行一条规则，`#` 开头为注释。资源不直接发布，需创建「规则」聚合后使用 `/rules/proxy/<aggregate-slug>`。
  - **书源净化规则**：Legado `ReplaceRule` JSON，用于书源正文替换净化。可以粘贴单条规则或规则数组，必填 `pattern`；缺少名称、内容重复会在保存时提示，ID 会自动补齐并保证唯一。通过「规则」聚合发布为 `/rules/replacerule/<aggregate-slug>`。
  - **书源目录规则**：Legado `TxtTocRule` JSON，用于识别本地 TXT 的章节。可以粘贴单条规则或规则数组，必填 `rule`（新版 Legado 使用 `chapterRule`，导入时两者都接受）；`volumeRule` 会原样保留。通过「规则」聚合发布为 `/rules/tocrule/<aggregate-slug>`。
- **TVBox 源**：单仓完整 JSON 对象，或 `{"urls":[...]}` 多仓索引。单仓保存时会校验 `sites` / `lives` 结构；多仓索引会校验并规范化每个子项的 `name` / `url`，聚合时展开为多仓输出。
- **书源合集**：Legado / 阅读 3.x 书源 JSON。可以粘贴单条书源对象或书源数组，保存时统一整理为标准 JSON 数组；单条书源就是只有 1 条的书源合集，多个书源就是书源合集。每条书源必须有 `bookSourceUrl`，重复地址会按首次出现去重，缺少 `bookSourceUrl` 会拒绝保存并指出第几条。资源不直接发布；创建「书源」聚合后，聚合编辑器与卡片提供 `/booksource/<aggregate-slug>`、`legado://import/bookSource?src=...` 与旧版 `yuedu://` 导入链接。Sub-Deck 只解析和合并 JSON，不会执行书源里的任何 JS 规则。
- **AI 模型**：一个上游连接 + 多个模型；创建时只填写集群名称、接口地址与密钥（鉴权可选「上游不需要鉴权」），创建后进入专用编辑器，以 0 模型空态开始，再添加模型/映射/端点行/行价格/行预算与有序密钥，或在模型卡上测试连接。鉴权头由端点协议自动决定，本地模型可选择「上游不需要鉴权」；AI 上游恒允许访问本机/局域网。
- **通用文件**：任意文本，例如覆写片段、说明文件。
- **代理订阅**：远程订阅 URL 或本地节点内容，由内置订阅引擎管理；在「代理订阅」页点击「新建代理订阅」进入 `/subscriptions/new` 独立新建页，填写地址、UA、标签和缓存选项。

新建资源时只需要填写名称；资源仍生成内部 slug（`<前缀>-<8位小写 base36>`，用于版本/审计/文件名），但**不再生成或展示公开链接**。公开链接只在聚合创建时生成，规则同样是 `<前缀>-<8位小写 base36>`；创建后保持固定，改名与成员调整不改链接。

- **资源前缀（内部标识）**：规则 `rules` / `rules-replace` / `rules-toc`、TVBox 源 `tvbox`、书源合集 `booksrc`、订阅清单 `opml`、通用文件 `raw`、AI 模型 `ai`。
- **聚合前缀（公开链接）**：订阅聚合 `sub`、规则聚合沿用规则前缀、TVBox 聚合 `tvbox-agg`、书源聚合 `booksrc-agg`、文件聚合 `file`、整包配置 `profile`、AI 网关聚合 `cc`；隐藏单订阅链接使用 `sub`。
- **冲突**：随机候选在资源 / 聚合共享命名空间内查重，有限次重试后仍冲突返回 409 `SLUG_COLLISION_EXHAUSTED`；显式通过 API 提交 slug 仍按提交值校验，冲突直接 409，不再追加 `-2…-999`。资源 / 聚合前端不提供 slug 输入，新建弹窗只展示前缀模式与「创建后生成」。
- **既有对象**：既有对象沿用创建时生成的 slug 与公开链接；链接固定，不做 301/302、别名或任何兼容。
- **MCP / 历史家庭状态页**：MCP 成员 slug 进入工具名前缀 `<成员slug>__<工具名>`；家庭状态页已下线，3.0 baseline 不迁入 family 表与相关设置。
- **关联方式**：聚合的资源成员继续按数据库自增数值 id 关联（`ruleIds` / AI `targets[].resourceId` / `resourceIds` / `customResourceIds`），公开 slug 与成员选择无关；Sub-Store 订阅按内部标识关联（界面隐藏），修改名称不影响聚合引用。

新建弹窗中的「第三方链接」字段适用于规则、TVBox 源、书源合集和通用文件：

- **留空**：创建后进入编辑器手动编写，使用该子类型的空白模板。
- **填写链接**：创建时由服务端拉取链接内容，直接以该内容创建资源（默认已发布），随后进入编辑器。

导入行为按资源类型区分：

| 资源类型 | 支持的链接内容 |
| --- | --- |
| 代理规则 | 逐行规则文本，或 rule-provider 的 YAML `payload:` / `rules:` 列表、纯 `- value` 列表（导入与保存时都会自动转换为逐行内容） |
| 书源净化规则 | Legado `ReplaceRule` JSON 数组、单条规则对象，或 `replaceRules` / `replaceRule` / `rules` / `data` / `items` 包装的数组；按规则内容去重并补齐唯一 ID |
| 书源目录规则 | Legado `TxtTocRule` JSON 数组、单条规则对象，或 `txtTocRules` / `txtTocRule` / `tocRules` / `rules` / `data` / `items` 包装的数组；章节表达式兼容旧版 `rule` 与新版 `chapterRule`，`volumeRule` 原样保留；按章节表达式去重并补齐唯一 ID |
| TVBox 源 | 单仓明文 JSON、2423 AES 加密、Base64 JSON，或 `{"urls":[...]}` 多仓索引；导入后统一保存为标准 JSON，字符串内未转义的换行、制表符等控制字符会自动转义，多仓中的相对子地址按最终响应地址解析 |
| 书源合集 | Legado 书源 JSON 数组、单条书源对象，或 `bookSources` / `sources` / `data` / `items` 包装的数组；导入时校验 `bookSourceUrl` 并按首次出现去重；GitHub `blob` / `raw` 页面链接会自动转换为 raw 地址，返回网页而不是 JSON 时拒绝导入 |
| 通用文件 | UTF-8 文本；如果返回的是网页会拒绝导入 |

来源链接会保存在资源设置中。编辑器顶部工具栏的「同步」与「资源设置」中的「立即同步」会立即重新从来源拉取：直接写入已保存内容、生成新版本并立即生效（不会沿用编辑器中的未保存修改）；同步前会二次确认，同步覆盖的内容可从版本历史恢复。

资源默认开启定时更新：后台每 6 小时检查一次来源，内容有变化时直接更新已保存内容；已检查但内容没变不会产生新版本。检查间隔可在「资源设置」中修改（最短 5 分钟，最长 30 天），也可以关闭自动更新。同步失败时保留旧内容，卡片显示「更新失败」及原因；如果同步期间手动保存了资源，以手动内容为准，本轮同步跳过。4.10.0 起可在通知渠道勾选「资源内容变更」：自动同步成功且内容变化时发送摘要（只含资源名、类型、行/条目计数与时间，不含正文、URL 或凭据），默认不勾选，冷却 1–168 小时、默认 6 小时。

安全限制：导入接口需要登录；只允许 http / https；每次重定向都会重新校验目标地址，阻止本机与内网地址；跨源重定向会丢弃自定义请求头；单个链接最大 10 MB，拉取超时 25 秒。

保存、导入和自动同步都会按资源类型重新归一化并校验内容。会破坏公开文件或导入的结构问题会拒绝保存；内容语义、兼容性或质量问题会以警告提示，不影响保存。各类型的完整校验项见[资源格式校验](#7-资源格式校验)。

编辑器支持 `Ctrl / Cmd + S` 保存、`Tab` 插入缩进、草稿自动恢复。保存后聚合侧使用的内容立即生效。

资源的名称、启用状态、第三方链接与自动更新等，在编辑器头部的「设置」中修改。资源设置不再有公开地址、访问密钥、轮换或复制；需要发布时在聚合页创建链接（资源编辑器头部的「更多」保留「去聚合发布」引导）。

### 3. 规则

规则资源分为三个子类型，在新建时选择，创建后不可变更。三者都归在资源列表的「规则」标签下，可以通过子类型筛选，也可以参加同子类型的规则聚合。

#### 3.1 代理规则

代理规则资源只是规则来源，不再直接生成公开地址。把资源加入「规则」聚合后，聚合公开链接形如 `https://subdeck.example.com/rules/proxy/<aggregate-slug>`；也可以把同一资源加入「整包配置」，由整包自动生成使用 profile 自身路径与 token 的 `rule-providers`。在客户端 `rules` 中引用：

```yaml
rules:
  - RULE-SET,private_proxy_rules,PROXY
  - RULE-SET,private_direct_rules,DIRECT
  - MATCH,DIRECT
```

需要理解的三个选项：

| 选项 | 可选值 | 说明 |
| --- | --- | --- |
| `behavior` | `classical` / `domain` / `ipcidr` | 规则类型：完整规则 / 仅域名 / 仅 IP 段 |
| `format` | `text` / `yaml` | `text` 原样输出每行；`yaml` 输出 `payload:` 列表 |
| `interval` | 60 ～ 2592000 秒 | 客户端拉取间隔 |

- classical 规则示例：`DOMAIN-SUFFIX,example.com,PROXY`、`IP-CIDR,198.51.100.0/24,DIRECT,no-resolve`。
- 如果选择 `domain` 或 `ipcidr`，内容只写域名 / IP 段即可。
- 规则末尾的策略名必须与你自己的策略组一致；AI 生成时通常使用 `PROXY` / `DIRECT`，请按需调整。
- 通过第三方链接导入或直接粘贴的 YAML `payload:` / `rules:` 会转换成逐行内容，避免公开输出时重复嵌套；`format` 只控制对外发布的格式。
- 保存时会检查规则结构、规则类型、payload、策略与重复行，但只做静态校验，不会执行规则或访问网络。

#### 3.2 书源净化规则

书源净化规则对应 Legado / 阅读的 `ReplaceRule`，用于在阅读正文时做正则替换。资源内容可以是规则数组，也可以是单条规则对象；保存时会统一整理为 JSON 数组。主要字段：

| 字段 | 说明 |
| --- | --- |
| `pattern` | 必填，匹配表达式；也兼容旧字段名 `regex` |
| `replacement` | 替换内容，可以为空字符串 |
| `scope` | 生效范围，例如正文、标题 |
| `scopeTitle` / `scopeContent` | 是否作用于标题 / 正文，默认分别为 `false` / `true` |
| `excludeScope` | 排除范围 |
| `isEnabled` | 是否启用，默认 `true` |
| `isRegex` | 是否按正则处理，默认 `true` |
| `timeoutMillisecond` | 单条规则超时，限制在 0–60000 毫秒 |
| `order` | 排序值，兼容旧字段 `sortOrder` / `serialNumber` |

资源不直接发布；加入「规则」聚合（子类型：书源净化）后，公开地址为 `/rules/replacerule/<aggregate-slug>`，返回纯 JSON 数组。聚合编辑器与卡片会给出订阅地址和 Legado 一键导入链接：

```
legado://import/replaceRule?src=<URL 编码后的订阅地址>
```

保存和导入时按「表达式 + 替换内容 + 生效范围 + 正则开关」去重，保留第一次出现的规则；缺少或重复的 ID 会自动分配到 `9000000000000` 起始的保留段，避免 Legado 导入时互相覆盖。正则以未转义的 `|` 结尾会被拒绝，因为 Legado 会将其判定为无效规则。Sub-Deck 只校验和合并 JSON，不执行规则本身。

#### 3.3 书源目录规则

书源目录规则对应 Legado / 阅读的 `TxtTocRule`，用于识别本地 TXT 的章节标题。资源内容同样可以是规则数组或单条规则对象，主要字段：

| 字段 | 说明 |
| --- | --- |
| `rule` | 必填，章节匹配表达式；新版 Legado 的 `chapterRule` 等价，导入时两者都接受，输出统一写为 `rule` |
| `volumeRule` | 卷匹配表达式，新版 Legado 使用；可留空，旧版 Legado 会忽略该字段 |
| `name` | 规则名称 |
| `example` | 示例章节名 |
| `serialNumber` | 排序值，默认 `-1` |
| `enable` | 是否启用，默认 `true`，兼容 `isEnabled` |

资源不直接发布；加入「规则」聚合（子类型：书源目录）后，公开地址为 `/rules/tocrule/<aggregate-slug>`，返回纯 JSON 数组。聚合编辑器与卡片会给出订阅地址和 Legado 一键导入链接：

```
legado://import/txtTocRule?src=<URL 编码后的订阅地址>
```

保存和导入时按 `rule` + `volumeRule` 去重；ID 处理方式与书源净化规则相同。新版 Legado 的纯卷规则（`chapterRule` 为空、`volumeRule` 非空）会保留；两者都为空的停用占位符会在导入时跳过并给出提示。

#### 3.4 访问密钥

资源不再有访问密钥，资源设置中也没有生成 / 轮换 / 清除入口。访问密钥只属于聚合：在聚合编辑器开启后，公开链接需要附加 `?token=xxx`，也可以使用请求头避免 token 出现在访问日志中：

```yaml
    url: "https://subdeck.example.com/rules/proxy/<aggregate-slug>"
    header:
      X-Access-Token: "xxxxxxxx"
```

三个规则子类型都通过各自聚合的访问密钥校验。旧资源 token 在升级迁移时先拷贝到自动创建的单资源聚合，再从资源表清空；资源旧直链 404。

代理规则聚合除了 `/rules/proxy/<slug>`（text / YAML）外，还在同一路径下提供两种附加输出：`/rules/proxy/<slug>.sing-box.json`（sing-box / SFA 规则集）与 `/rules/proxy/<slug>.adguard.txt`（AdGuard DNS 过滤器）。两者沿用聚合访问密钥、ETag / 304 与 CORS；登录后可在聚合编辑器「更多格式」中预览转换结果、跳过项与原因。书源净化规则聚合与书源目录规则聚合只提供无后缀路径；旧 `.list`/其他后缀统一 404。

#### 3.5 订阅清单（OPML）

「订阅清单」是 1.30.0 新增的资源类型，用于维护 RSS / 播客订阅源并发布为 OPML 2.0：

- 结构化编辑标题、feed 名称、`xmlUrl`、可选 `htmlUrl` 与分类；支持排序、字段级校验与按 `xmlUrl` 去重。
- 资源不直接发布；加入「文件」聚合（格式 OPML）后公开地址为 `/opml/<file-slug>`，访问密钥可选，支持 ETag / 304、HEAD 与 CORS；停用后 404。
- 标题 1–100 字符、最多 500 个 feed、分类最多 50 字符；新建允许空清单，已有清单保存为空会被 400 拒绝。
- 只保存与发布清单，不抓取正文、不代理音频、不做每日摘要。
- 资源创建 / 保存 / 恢复均纳入版本历史；回滚旧版本时内容保留但旧代码不识别该类型。

### 4. 聚合配置

聚合配置与资源是两个独立概念：资源保存具体内容，聚合把多个来源组合成一个固定公开地址；**资源不直接发布，公开链接只由聚合创建**。创建聚合时在「聚合」列表页点击「新建」先选类型（6 类：规则 / TVBox / 书源 / AI 聚合 / 整包配置 / 文件），或进入 `?kind=` 类型页直接创建；代理订阅与 MCP 聚合保留类型页直达。类型创建后不可变更，避免公开路径与客户端配置发生意外变化；MCP 聚合也在同一列表与类型选择器中就地创建，与通用聚合共用 `#/aggregates` 网格、筛选、统计与搜索，详情使用独立的成员编辑器 `#/aggregates/mcp/<id>`，返回 `#/aggregates?kind=mcp`，成员数据仍走 MCP 专用 API，不进入 `/api/v1/aggregates`。

通用设置：

- **名称**：创建时只需填写名称，公开链接自动生成并保持不变。
- **访问密钥**：开启后公开链接需要 `?token=` 或 `X-Access-Token`。AI 聚合与整包配置强制启用访问密钥，创建时会自动生成。4.6.0 起每个可见聚合可管理最多 20 枚密钥（备注、启停、轮换、删除、最后使用与按密钥请求数），旧单密钥自动成为第一枚「默认密钥」；规则见 §4.9。
- **发布开关**：关闭后公开链接返回 404。
- **有效期**：默认「永久」；可选 7 / 30 / 90 / 365 天或自定义日期，从保存时刻起算并保存绝对到期时刻（只选日期时按浏览器本地时区当天结束）。**订阅聚合**到期不自动停用：卡片第一行显示「到期停止」，`/sub/<slug>` 在访问密钥校验通过后返回 HTTP 200 的占位订阅（按 `target` 格式只含一个名为「当前订阅已到期停止」的占位节点，不调用订阅引擎、不读写内容快照，响应带 `X-SubDeck-Mode: expired` 与 `X-SubDeck-Expired: 1`），续期后自动恢复真实内容；手动停用仍返回 404。**其他聚合**到期与手动停用一致：公开链接返回 404（MCP 聚合返回 403 `endpoint_disabled`），卡片第一行显示「到期停止」，开关自动变为关，续期时把有效期改成未来时间或永久并保存后还需手动打开开关。已到期聚合直接启用会被拒绝并提示「有效期已过，请先续期」。已有聚合升级后默认永久。
- **快捷启停**：聚合列表卡片左下角可以直接切换「已发布 / 停用」，无需进入编辑弹窗。
- **公开链接冲突**：只有聚合占用公开路径。规则聚合按子类型分开——代理规则使用 `/rules/proxy/`，书源净化规则使用 `/rules/replacerule/`，书源目录规则使用 `/rules/tocrule/`；TVBox 聚合使用 `/tvbox/`，书源聚合使用 `/booksource/`，文件聚合使用 `/opml/` 或 `/raw/`。资源 slug 仍与聚合共享查重命名空间，旧资源 slug 不会被新聚合复用。

#### 4.1 订阅聚合

直接勾选资源配置里的代理订阅，发布为固定公开链接：

```
https://subdeck.example.com/sub/<slug>
```

无 `target` 时默认输出 mihomo 格式，内容由内置转换核心直接生成并透传，Sub-Deck 不注入代理组或规则。需要其他客户端格式时，在链接后追加 `?target=`。客户端 ↔ URL 对照：

| 客户端/格式 | target | 链接示例 | 备注 |
| --- | --- | --- | --- |
| 默认（Clash.Meta / mihomo） | 无 | `https://subdeck.example.com/sub/<slug>` | 无参数即 mihomo，等价 `target=mihomo` |
| Plain JSON | `json` | `https://subdeck.example.com/sub/<slug>?target=json` | 节点对象数组，便于自行处理 |
| Stash | `stash` | `https://subdeck.example.com/sub/<slug>?target=stash` | Stash 配置 |
| Clash.Meta / mihomo | `mihomo` | `https://subdeck.example.com/sub/<slug>?target=mihomo` | 别名 `clash`、`meta`、`ClashMeta` |
| Surfboard | `surfboard` | `https://subdeck.example.com/sub/<slug>?target=surfboard` | 转换会自动跳过 vless/REALITY 节点 |
| Surge | `surge` | `https://subdeck.example.com/sub/<slug>?target=surge` | 转换会自动跳过 vless/REALITY 节点 |
| SurgeMac | `surgemac` | `https://subdeck.example.com/sub/<slug>?target=surgemac` | SurgeMac 配置 |
| Loon | `loon` | `https://subdeck.example.com/sub/<slug>?target=loon` | Loon 配置 |
| Egern | `egern` | `https://subdeck.example.com/sub/<slug>?target=egern` | Egern 配置 |
| Shadowrocket | `shadowrocket` | `https://subdeck.example.com/sub/<slug>?target=shadowrocket` | Base64 URI 列表，解码后为逐行节点 |
| QX（Quantumult X） | `quantumultx` | `https://subdeck.example.com/sub/<slug>?target=quantumultx` | 别名 `qx` |
| sing-box | `singbox` | `https://subdeck.example.com/sub/<slug>?target=singbox` | sing-box 配置 |
| V2Ray | `v2ray` | `https://subdeck.example.com/sub/<slug>?target=v2ray` | Base64 编码的节点 URI 列表 |
| V2Ray URI | `uri` | `https://subdeck.example.com/sub/<slug>?target=uri` | 逐行节点 URI |
| 通用订阅 | `default` | `https://subdeck.example.com/sub/<slug>?target=default` | Sub-Store 默认输出，通常为 Base64 节点列表 |

`target` 大小写不敏感，也接受 Sub-Store 的别名；未识别的 `target` 返回 400。4.1 起公开聚合只保留无后缀链接：`/sub/<slug>.yaml` 等旧后缀一律 404（不跳转），整包配置同样使用 `/profile/<slug>`；请在客户端改用上表的无后缀链接。

所有格式都会出现在「预览/复制订阅」面板中，并可勾选 `includeUnsupportedProxy`、`prettyYaml`、`noFlow` 参数。内容由转换核心生成；成功结果会写入内容快照，同一格式在 30 秒内直接复用（客户端突发拉取不会反复触达转换核心），超过 30 秒后重新生成。转换核心暂时不可用且签名匹配时回退上次成功内容（响应头 `X-SubDeck-Cache: stale`，另带 `X-SubDeck-Cache-Age` 秒数），没有可用快照才返回 502。

注意：

- 代理订阅在 Sub-Deck 的「资源配置 → 代理订阅」标签中维护，聚合配置直接勾选这些代理订阅，不需要打开额外的 Sub-Store 界面，也不需要先创建中间层。
- 订阅聚合只负责发布所选代理订阅；需要合并本机规则集时，请单独创建「规则」聚合，或直接在客户端中分别引用。
- 修改聚合所选成员并保存后立即生效；客户端继续使用同一个公开链接。

#### 4.1.1 订阅内容质量（4.9.0）

对订阅聚合**成功生成的新鲜内容**做只读解析，在「订阅链接」弹窗的「内容质量」区展示；只统计 mihomo/Clash 与 sing-box 两种格式，其他格式固定提示「该格式暂不支持解析」，不写失败状态、不覆盖已有统计。

- **统计内容**：节点数、协议分布、地区分布（内置旗帜/关键词规则，识别不出归「未知」）、重复节点（协议 + 服务器 + 端口 + 认证标识/路径/SNI 在内存中去重；仅名称不同算重复，同名不同服务器/凭据不算）、去重后数量，以及与同格式同成员序列上一点相比的总数与分项差。
- **历史与趋势**：每「聚合 × 格式」保留最近 30 个统计点；摘要相同只更新时间，变化才追加。成员增删/启停/collection 变化后开始新序列，新序列首点不比较；删除被聚合引用的代理订阅同样使序列失效并标注「成员已变更」；聚合改名、有效期、访问密钥与通知配置不重置序列。删除聚合会一并删除统计；清除内容快照不清统计。
- **隐私**：只保存计数、时间、成员序列指纹与固定状态类别，不保存节点名、服务器、端口、UUID、密码、路径、SNI、完整节点或身份哈希；统计只在管理端 API 返回，公开 `/sub/<slug>` 的正文、状态、响应头与缓存行为完全不变。
- **计算时机与失败兜底**：只在真正调用订阅引擎并成功生成新鲜内容后异步统计；30 秒快照命中、stale 回退、304/HEAD、生成失败都不统计。正文超过 5 MiB 记「内容过大」、解析超过 5 秒记「解析超时」、结构不支持记「解析失败」、写库失败记「统计暂不可用」；失败保留上次成功统计、不新增点、不发通知。同一「聚合 × 格式」同时最多 1 个任务、30 秒内最多解析一次。
- **节点骤降通知**：在聚合编辑器「节点骤降通知」开关，默认关闭；绝对阈值默认 5 个（1–10000）、相对阈值默认 20%（1–100）、冷却默认 6 小时（1–168），开启时校验。必须同时满足「减少数 ≥ 绝对阈值」与「减少比例 ≥ 相对阈值」，且上一点存在、同格式同序列、间隔不超过 30 天、当前不是部分结果才通知；事件键为聚合，冷却内最多一条。该事件默认不订阅，需在通知渠道勾选「订阅节点骤降」才会外发；正文只含聚合名、格式、上一点→当前、减少数/比例与时间。

#### 4.2 规则聚合

规则聚合把本机多条同子类型的规则资源合并成一条规则集。创建时先选择子类型（代理规则 / 书源净化规则 / 书源目录规则），创建后不可变更；成员列表只显示该子类型的资源。

**代理规则聚合**

把本机多条代理规则资源合并成一条规则集，发布为：

```
https://subdeck.example.com/rules/proxy/<slug>
```

创建时：

- 选择输出 `behavior`（classical / domain / ipcidr）与 `format`（text / yaml）。
- 勾选要合并的代理规则资源；可以点击「全选可用」。
- 停用的资源会保留勾选状态并标注，但生成时跳过。
- behavior 与聚合输出不一致的资源也会保留勾选状态，但生成时跳过并给出提示。

生成规则：

- 只包含启用中且 behavior 匹配的资源。
- 按行精确去重，完全相同的规则只输出一次。
- 输出头部注明来源、规则数量与被跳过的资源及原因。
- 至少需要一条可用规则，否则公开链接返回 502。
- `format: yaml` 输出 `payload:` 列表，`text` 输出逐行规则。

公开响应会带上 `X-SubDeck-Mode: rules-aggregate`、`X-SubDeck-Rule-Type: proxy`、规则数与跳过数，支持 ETag / 304、Last-Modified 与访问密钥。

**书源净化规则聚合**

把本机多条书源净化规则合并为 Legado 可直接导入的 JSON 数组，发布为：

```
https://subdeck.example.com/rules/replacerule/<slug>
```

**书源目录规则聚合**

把本机多条书源目录规则合并为 Legado 可直接导入的 JSON 数组，发布为：

```
https://subdeck.example.com/rules/tocrule/<slug>
```

两种 Legado 规则聚合的生成规则相同：

- 只合并同子类型、启用中的资源；类型不一致、停用或内容损坏的资源会跳过并提示。
- 资源之间按规则内容去重，保留第一次出现的规则；输出前重新分配唯一 ID。
- 至少需要一条可用规则，否则公开链接返回 502。
- 输出为纯 JSON 数组，不带注释或包装字段；复制按钮会同时给出订阅地址和对应的 `legado://import/...` 一键导入链接。
- 公开响应会带上 `X-SubDeck-Mode: replace-rules-aggregate` 或 `toc-rules-aggregate`、`X-SubDeck-Rule-Type`、规则数与跳过数，支持 ETag / 304、Last-Modified 与访问密钥。

#### 4.3 TVBox 聚合

TVBox 聚合勾选「资源配置」中的 TVBox 源，发布为 TVBox 多仓索引：

```
https://subdeck.example.com/tvbox/<slug>
```

输出固定为 `{"urls":[...]}`。影视仓、FongMi 等支持多仓索引的客户端可以直接使用该地址。

```json
{
  "urls": [
    { "name": "本机单源", "url": "https://subdeck.example.com/tvbox/<aggregate-slug>/source/<key>.json" },
    { "name": "子源 A", "url": "https://cdn.example.com/tvbox/a.json" }
  ]
}
```

创建时只需勾选 TVBox 源：

- **TVBox 源**：列表来自「资源配置 → TVBox」。停用的资源会跳过并提示。
- 编辑器直接维护远程源（每项含名称 / URL / 启用，最多 20 个，支持多仓索引或单配置 URL），远程源与下方勾选的本机 TVBox 资源并存。保存时启用中的远程源须提供合法 http/https URL 且不能包含账号密码；停用的远程源不输出，重复 URL 会跳过并提示。
- **预览多仓**：保存前查看 `urls` 条目、来源统计、警告与错误；预览不写缓存。

输出规则：

- 多仓型 TVBox 源（内容为 `{"urls":[...]}`）会展开其中的每个单资源，保留子项的 `name`，并把相对子地址按资源的来源链接解析为绝对地址。
- 输出顺序先列本机资源成员，再按配置顺序追加启用中的远程源（远程源 URL 原样作为 `urls[].url`，不展开多仓）；停用、类型不符、地址非法或与前面重复的条目会跳过并提示。
- 单配置 TVBox 源（包含 `sites` / `lives`）使用该 TVBox 聚合自身的子地址 `/tvbox/<aggregate-slug>/source/<key>.json`；需要访问密钥时自动带上该聚合的 `?token=...`。key 不透明、不使用资源 slug，子地址只服务该聚合已声明的资源，资源停用/删除后失效。
- `urls[].url` 必须指向 TVBox 单资源；多仓子项与远程源中的重复地址会去重。
- 生成多仓索引只读取本机资源，不访问远程源地址，也不会下载或合并线路；只有兼容单仓（`?format=single` 或卡片选择「兼容单仓」）才临时拉取所选资源/远程源中的子配置并合并。
- 没有任何可用条目时公开链接返回 502；部分资源停用、类型不符或地址无效时跳过并在响应头标记 `X-SubDeck-Partial: 1`。

兼容旧版客户端：

- 影视仓和新版 TVBox / FongMi 直接使用多仓 `.json` 地址。如果影视仓之前导入过旧版单仓配置，客户端可能保留旧「线路」并继续使用旧内容，表现为主链接解析失败；请先在影视仓删除同一地址的旧线路或旧配置，再重新添加多仓链接。
- 只有只识别单配置 `sites` / `lives`、不解析 `urls` 的旧客户端，才需要在聚合卡片选择「兼容单仓」，或在链接后追加 `?format=single`。
- 兼容单仓会临时拉取所选多仓资源/远程源中的子配置，只使用进程内存缓存，不写入多仓索引的 SQLite 缓存；远程拉取沿用 SSRF 逐跳校验、超时与大小上限；响应头为 `X-SubDeck-Mode: tvbox-single`。

缓存：

- 输出结果按聚合配置、所选资源的 revision / 启停状态和公开访问地址缓存，默认 300 秒。
- 资源修改、启用或停用后签名变化，下一次请求立即重建。
- 响应头 `X-SubDeck-Cache` 为 `fresh`、`memory`、`sqlite` 或 `stale`；`X-SubDeck-Mode: tvbox-multi-repo`，`X-SubDeck-Urls` 表示输出条目数。
- 公开端点同样支持访问密钥、ETag / 304、Last-Modified 与 CORS。

聚合配置 JSON 示例：

```json
{
  "version": 1,
  "sources": [],
  "customResourceIds": [1, 2],
  "options": { "cacheTtl": 300 }
}
```

| 字段 | 说明 |
| --- | --- |
| `customResourceIds[]` | 勾选的本机 TVBox 源资源 ID；停用或类型不符的资源会跳过并提示 |
| `sources[]` | 编辑器维护的远程源数组，每项 `{name, url, enabled}`（最多 20 个）；URL 须为 http/https 且不能含账号密码，与 `customResourceIds` 同时生效 |
| `cacheTtl` | 输出缓存秒数，30–86400，默认 300 |

> TVBox 多仓子地址由客户端自行拉取。Sub-Deck 只负责生成索引和解析相对地址，不会代替客户端检查子资源是否可访问；子资源站失效时，TVBox 客户端会加载失败。

**TVBox / 直播源体检与 EPG / 台标模板（1.30.0）**

「资源配置 → TVBox」筛选页顶部有体检面板，可以手动体检启用中的 TVBox 源，解析其 `lives` / M3U / TXT 直播列表并做受限探测，记录可用性、失败类别、HTTP 状态与耗时；支持进度、取消、详情筛选、历史与失败通知。自动体检默认关闭，频道抽检默认关闭；单次最多 50 个资源、5 分钟预算、并发 4、同域 1 次/秒、单请求 10 秒 / 2 MB / 5 跳，默认阻断本机 / 内网地址。体检只标记，不代理视频流，也不自动删除或停用失效源；多仓索引不应用模板、不递归体检子仓。

每个 TVBox 资源可设置两个可选模板：EPG 模板与台标模板，支持 `{name}` / `{id}` / `{date}` 占位符（`{date}` 固定按 Asia/Shanghai），只补全 `lives[]` 中为空的 `epg` / `logo`，不会覆盖已有值。模板通过 TVBox 聚合的子地址生效；资源旧直链已停用（404）。保存普通内容不会清空模板；清空模板立即恢复旧输出。

#### 4.4 书源订阅

书源订阅把「资源配置 → 书源合集」中的多个合集合并为一条 Legado / 阅读可直接导入的订阅：

```
https://subdeck.example.com/booksource/<slug>
```

成员来源有两种模式：

- **自动包含全部合集**（新建时的默认模式）：公开链接生成时动态读取全部启用的书源合集，按资源创建顺序合并。新增书源合集后自动进入订阅，无需再编辑聚合。
- **手动选择合集**：只合并勾选的合集，停用的合集不参与输出。旧版本创建的聚合适配为手动模式，行为保持不变。

输出固定为纯 JSON 数组（不带注释、不带包装字段），每个元素是一条完整的书源对象。客户端通过「网络导入」填写该地址，或使用：

```
legado://import/bookSource?src=<URL 编码后的订阅地址>
```

旧版「阅读」可使用 `yuedu://booksource/importonline?src=<URL 编码后的订阅地址>`。书源合集卡片与书源订阅卡片的复制按钮会同时生成地址和两种导入链接。

合并规则：

- 自动模式按资源创建顺序读取；手动模式按勾选顺序读取。停用的合集跳过。
- 多个合集之间按 `bookSourceUrl` 去重，保留最先出现（自动模式下即最早创建的合集）的书源。
- 单个合集内容损坏、缺少 `bookSourceUrl` 或解析失败时，整个合集跳过并在预览 / 日志中提示；公开响应头 `X-SubDeck-Skipped` 记录跳过数。
- 没有任何可用书源时公开链接返回 502。
- 公开端点支持访问密钥、ETag / 304、Last-Modified 与 CORS，响应头带 `X-SubDeck-Mode: book-source-aggregate` 与 `X-SubDeck-Book-Sources`。

Sub-Deck 只做 JSON 解析、`bookSourceUrl` 校验和合并，不执行书源中的 JS 规则。

**网络可达过滤（`healthFilter`）**：新建或编辑书源订阅时可选「全部书源」（默认，`all`）或「网络可达」（`reachable`）。`reachable` 在原有合并 / 去重之后，仅排除最近 30 天内最新结果为「疑似失效」的书源；未知、未体检、结果过期（>30 天）、停用条目全部保留，不提供「仅保留通过」。过滤后没有任何书源时仍可保存，公开链接返回 502（不会返回空数组）；切回 `all` 或等待后续体检即可恢复。旧聚合没有该字段时按 `all` 处理，既有 `/booksource/<slug>` 的路径、正文、Content-Type、ETag / 304、访问密钥和 404 / 502 行为不变。

**书源体检的边界**：只做网络可达性判断，不执行书源 JS，不展开 `@js` / `<js>`，不解析 `ruleSearch` / `ruleToc` / `ruleContent`，不判断搜索是否真的出结果、目录 / 正文是否可读。默认阻止本机、RFC1918、link-local、CGNAT 等地址，每次重定向都重新校验；单请求 10 秒（含读取 body）、读取最多 2 MB（前 64 KB 用于登录 / 验证码 / JS 挑战嗅探），超时或挑战导致拿不准时归「未知」而不是「疑似失效」。系统不会自动删除或停用任何书源。

#### 4.5 AI 聚合

AI 聚合把本机多个「AI 模型」资源组合成一个兼容 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses 及非对话入口的网关，发布为：

```
https://subdeck.example.com/ai/<slug>
```

一个聚合 = 一个 `/ai/<slug>`，可以同时包含对话、向量、重排、语音合成、语音识别、图像、视频与审核目标；入站路径决定类型。两种模式：**主备**完全忽略客户端 `model` 名称，按 targets 列表顺序取第一个可用目标（顺序第一为主，失败依次切换），priority/weight 不参与；**常规**以客户端 `model`（对外名）为路由键精确匹配目标行，命中后按 priority 降序分层，同层按 weight 比例随机，失败后在同层剩余目标继续、再进入下一层。两种模式都内含故障转移；priority 数字越大越优先（仅常规）。AI 模型资源本身没有独立公开地址，必须通过聚合使用。

**1. 准备模型资源**

在「资源配置 → AI 模型」中创建或编辑集群：一个 AI 资源 = 一个上游连接 + 多个模型（模型=上游模型、映射=原始/对外名）；模型行保存上游模型名、类型、端点（名称 + 单行 JSON）、可选价格与模型预算，旧字段兼容只在后端生效；资源级仅保留 TTS 的「TTS 上游配置」入口（见下）。编辑器只有三个 Tab：`基础信息 / 模型 / 模型映射`（默认模型）；模型以卡片网格展示，点卡片打开抽屉编辑基础、端点、价格与预算；映射在「模型映射」Tab 用扁平两列表格增删改；测试连接在每张模型卡上。

| 字段 | 说明 |
| --- | --- |
| 接口地址（基础信息） | 填服务根地址即可，例如 `https://api.deepseek.com`；完整路径写在模型端点里。网关会按端点路径拼接并自动去重 `/v1` |
| 鉴权方式（基础信息） | `自动鉴权` 按端点协议发送 `x-api-key` / `Authorization: Bearer`；`上游不需要鉴权` 不发送任何密钥 |
| 密钥（基础信息） | 单一有序列表（含原默认密钥迁移行），按列表顺序使用，第一个启用优先；可启用/禁用、上移/下移、新增/编辑/删除，即时生效；上限 10，最后一个启用密钥禁止禁用/删除；无权重/轮换策略。密钥 AES-256-GCM 加密保存，列表只显示掩码 |
| 端点（模型行） | 每行「名称 + 单行 JSON」，JSON 只含 `path`/`method`/可选 `type`；内置类型只做预设（预设自带 type，全量 11 种，不兼容项禁用/标注），无预览/格式化/独立 type 输入。端点可选：空列表=未配置，保存/网关/测试连接按模型类型+资源协议自动使用默认端点；非空时可添加多条（chat ≤16、非对话最多 1）。`path` 必须是安全 `/...`，`type` 解析为显式 > path 后缀 > 要求补 type；`name` 与有效 `type` 在模型内唯一，`type` 必须与模型类型兼容。旧端点缺 `name` 读取时补齐，无法推导 type 的旧端点把原 type 带入 JSON |
| 端点字段（JSON/预览） | 每条端点含 `name`/`type`/`path`/`method`，例如 `{"name":"Anthropic","type":"anthropic","path":"/v1/messages","method":"POST"}`；`path` 必须以 `/` 开头，`method` 支持 `POST` / `GET`。内置类型默认路径见模型编辑器的预设（如 `/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`、`/v1/messages`、`/v1/embeddings` 等） |
| 上游模型名 / 对外名（模型行） | 上游模型名是实际发给上游的模型名；对外名（映射）是客户端请求、`/v1/models` 与聚合展示使用的名字，默认与上游同名，可为一个上游模型配置多个对外名。对外名在同一资源内跨模型唯一、区分大小写；单个集群最多 50 个模型 |
| 类型（模型行） | 8 类之一（对话/向量/重排/语音合成/语音识别/图像/视频/审核）；旧行留空时回退资源级类型，保存后可固定。`capabilities` 与行级 `typeConfig` 仍冻结移除，旧字段仅后端回退；仅 TTS 资源在基础信息提供「TTS 上游配置」（见下） |
| 价格（模型行） | 抽屉内「启用计费」开关：关闭=未计费（仍记录用量）；开启时使用本行价格，单位按模型类型默认，无集群默认/继承。计费方式与单位按命中模型的类型校验 |
| 本机 / 局域网上游 | AI 上游默认允许访问本机与局域网（无开关）；仍只接受 http(s) 且禁止地址中包含账号密码 |

**TTS 上游配置（基础信息）**：仅当资源类型为 `tts` 或至少一条模型行的有效类型为 `tts` 时，「基础信息」显示资源级「TTS 上游配置」区域；不包含 TTS 模型行的资源不显示该区域，保存不写 `typeConfig` 并保留既有 `typeConfig` 原值。`provider` 必选，可选 `openai` / `azure` / `volcengine-v1` / `volcengine-v3` / `minimax`；字段按 provider 生效：`defaultVoice`（可选，≤128 字符、无控制字符，请求 `voice` 优先，空白回退该值）、`format`（openai/azure/volcengine-v1 支持 `mp3/opus/aac/flac/wav/pcm`；volcengine-v3 支持 `mp3/pcm/opus/ogg_opus`；minimax 支持 `mp3/pcm/flac/wav`）、`sampleRate`（8000/16000/22050/24000/32000/44100/48000，v1/v3/minimax）、`authMode`（v3：`new-console` / `legacy`）、`resourceId`（v3，`A-Za-z0-9._-` 1–64 字符，默认 `seed-tts-2.0`）、`protocol`（v3，仅 `http-chunked`，不支持 `sse`，提交 `sse` 保存时拒绝并给出字段错误）、`cluster`（v1，`A-Za-z0-9._-` 1–64 字符，默认 `volcano_tts`）、`apiVersion`（azure，`A-Za-z0-9._-` 1–64 字符，默认 `2024-02-15-preview`）。Azure 无默认接口地址必须填写资源域名，其余 provider 接口地址留空时按 provider 默认地址。保存只更新 TTS 白名单字段，未知旧键原样保留，废弃旧键 `voices/formats/sampleRates/strictVoices/speaker` 不读取、不渲染、不写回；旧资源已有合法 `provider` 的继续工作，缺失/非法 `provider` 的保持「需重新保存」状态（公开请求 502 `tts_resource_needs_resave`），在编辑器补选 `provider` 并保存后恢复；保存或启动时不会自动猜测/回填 `provider`。`capabilities` 与行级 `typeConfig` 仍冻结移除。

接口地址与端点路径的组合规则：根地址直接拼端点路径（`https://api.deepseek.com` + `/v1/chat/completions`）；base 以 `/v1` 结尾且端点以 `/v1/` 开头时只保留一个 `/v1`（`https://api.openai.com/v1` + `/v1/responses`）；base 已包含完整端点路径时原样使用；base 是 `/anthropic` 且端点路径是 `/v1/messages` 时得到 `/anthropic/v1/messages`。因此 DeepSeek 可以只填 `https://api.deepseek.com`，Anthropic 端点配置填 `{"path":"anthropic/v1/messages","method":"POST"}`，不必再把 base 写成 `/anthropic`。旧数据会在启动时自动迁移：base 中原有的路径前缀折进端点 `path`，base 收敛为 origin，重复执行不会再次改变。

在每张模型卡点「测试连接」：使用当前草稿（不保存）、该模型的端点与第一个启用密钥，按端点顺序逐个发送最小请求并校验响应形状；结果在弹窗中展示，可重试，关闭即中止。视频类型不支持测试（用 `/v1/videos` 创建任务验证）；端点留空时使用该模型类型的默认端点测试；缺 baseUrl/无启用密钥时按钮禁用并说明。资源停用或没有启用密钥时不会进入网关候选。

**计费估算（四种模式，按命中模型）**

没有集群默认计费：价格只在每个模型抽屉里维护，未启用的模型按未计费处理（仍记录用量），AI 消耗显示「未配置」。计费方式、单价与单位按命中模型的类型校验；chat 不允许按单位计费。旧资源级价格只在启动迁移/旧单模型保存时复制到迁移行。

| 模式 | 输入字段 | 预估费用公式 |
| --- | --- | --- |
| 按量 `usage` | 输入 / 输出 / 缓存写入 / 缓存读取价格（元 / 百万 tokens）、每次请求附加费（元 / 次）、统一倍率 | `((未命中输入 × 输入价 + 输出 × 输出价 + 缓存写入 × 缓存写入价 + 缓存读取 × 缓存读取价) / 1,000,000 + 计费请求数 × 每次请求附加费) × 倍率` |
| 按次 `per_request` | 每次请求价格（元 / 次） | `计费请求数 × 每次请求价格`；不叠加 token 费、不加附加费、不乘倍率；0 表示免费 |
| 按单位 `per_unit` | 计费单位 / 单位数量 / 单位价格 / 倍率 | `(实际单位用量 ÷ 单位数量) × 单位价格 × 倍率`；仅非对话类型 |
| 表达式 `expression` | 表达式（元 / 次） | 每条计费请求按表达式求值后逐条相加；不叠加 token 价、附加费或倍率 |

计费请求只统计 `POST` 且最终 2xx 的 `/v1/messages`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`，排除 `count_tokens`、流式中途错误、499、非 2xx 与 `GET` 信息接口。

请求完成时把当次费用定格写进访问日志 `detail`：算出费用写 `cost`（元，保留 6 位小数）与 `cost_mode`（`usage` / `per_request` / `per_unit` / `expression`），表达式有档位再写 `cost_tier`；算不出写 `cost_unknown: true`；当时未配置计费写 `cost_unbilled: true`，三态互斥。只有最终计费请求（上面的口径）才写，`count_tokens`、4xx/5xx、499、流式中途错误、`GET` / `OPTIONS` / `HEAD` 一个键都不写。按量四项用量全 0 的成功请求记「费用未知」，不记 0 元；按量、按次补单次费用上限（`MAX_BILLING_COST`，10 的 12 次方元/次），超限记未知；计数表与 `detail.cost` 用同一个 6 位小数金额。改价只影响之后的请求，已定格的费用不随当前价格变化。按量模式的计费输入会做缓存修正：OpenAI Chat 与 Responses 的 `input_tokens` 本身包含缓存命中，计算时使用 `max(0, input_tokens - cache_read_tokens)`；Anthropic 的 `input_tokens` 不含缓存读写，按原始值计。旧日志没有缓存明细时按 0；`cache_read_tokens` / `cache_creation_tokens` 只计一次。

**统计只读定格值（AI-3）**：AI 消耗页的渠道 / 模型与总费用按计费行 `detail.cost` 求和；没有合法定格金额的计费行（`cost` 缺失或非法、`cost_unknown`、无键行）按「费用未知」计入未知数，不按当前价格回算；未计费行（`cost_unbilled`）在费用统计里视同不存在。本版本上线时由发版任务清空既有 `access_logs` 与 `ai_usage_counters`（保留 `audit_logs`），统计从空开始；不兼容、不回填上线前的调用记录。

表达式语法（零依赖白名单，不使用 `eval` / `new Function` / `vm`）：

- 变量：`p` 未命中输入、`c` 输出、`cr` 缓存读取、`cc` 缓存写入（单位均为百万 token，已除以 1,000,000）；`len` 完整输入 token 整数（未命中 + 缓存读 + 缓存写）；`hour` 0–23、`minute` 0–59、`weekday` 0=周日…6=周六、`month` 1–12、`day` 1–31、`date` `YYYYMMDD`、`holiday` / `workday` 布尔值。时间与节假日统一按北京时间（Asia/Shanghai，UTC+8），与服务器 `TZ` 和浏览器时区无关。
- 函数：`tier("档位", 数值)`、`fixed(数值)`、`max(a,b)`、`min(a,b)`、`abs(x)`、`ceil(x)`、`floor(x)`；`tier` 只接受 1–32 字符字符串字面量作为标签，多次调用以最后一次为准。
- 运算符：`+ - * / %`、比较 `> >= < <= == !=`、逻辑 `&& || !`、三元 `? :`、括号。`&&` / `||` 短路求值。
- 示例：`fixed(0.01) + p * 2 + c * 8 + cr * 0.04 + cc * 2`；`len <= 32000 ? tier("short", fixed(0.01)) : tier("long", fixed(0.05))`；`weekday >= 1 && weekday <= 5 && !holiday ? tier("peak", p * 2 + c * 8) : tier("offpeak", p * 1 + c * 4)`。
- 限制：trim 后最多 2,000 个 Unicode 字符、AST 最多 500 个节点、嵌套深度最多 32、字面量不超过 `1e9`、单次求值最多 20,000 步；结果必须在 0–1,000,000 之间且为有限数字。除零、负数、`Infinity` / `NaN`、未知变量或函数、属性访问、下标、注释、反引号、转义和科学计数法都会被拒绝；错误消息带中文说明与位置，编辑器会选中对应片段。

设置页「AI 计费 → 中国法定节假日」展示远程数据来源、最近更新时间、覆盖年份与失败原因，可启用 / 关闭远程拉取、调整刷新间隔（6–168 小时，默认 24 小时）、手动刷新与清除缓存；手动 JSON 覆盖仍然保留且优先级最高。远程数据按年写入 `holiday_cache`：主源为 holiday-cn 静态 JSON（jsDelivr，失败回退 `raw.githubusercontent.com`），备用源为 timor.tech；仅 HTTPS、固定 host 白名单、10 秒超时、1 MB 上限、最多 3 次重定向并逐跳 SSRF 校验。评估、保存、预览与 AI 请求只读本地缓存，不会实时调用外部接口；外部接口失败时依次回退到上次成功缓存、内置 2026–2027 表、周一至周五规则。覆盖 JSON 顶层仍为 `{version, source, years}`，每个年份可配置 `holidays` 与 `workdays`（`YYYY-MM-DD`），覆盖年份整体替换远程 / 内置年份。未知年份按非节假日、周一至周五处理；一个日期不能同时出现在两个集合中。错误只记录错误码与 host，不写响应原文；覆盖与缓存数据只影响请求完成时的表达式计费估算，不影响统计读数、公开接口，且只对管理员可见。启动后 5 秒做首次检查、之后每 60 秒 tick；运行中在设置页开启/关闭远程刷新或修改刷新间隔无需重启即生效（`SUB_DECK_HOLIDAY_SCHEDULER=0` 可关闭定时刷新），手动刷新仍可用。

统计中的表达式费用只按计费行定格 `detail.cost` 求和，不在查询时逐条求值，也没有行数 / 时长上限；无键行与 `cost_unknown` 行按「费用未知」计入未知数、不回算。请求完成时的表达式估算仍按保存的表达式与本地节假日缓存计算一次并定格。原用于统计侧回算的六个表达式上限环境变量已随代码删除，不再生效。

**2. 创建 AI 聚合**

新建聚合时选择「AI 聚合」，在编辑器中按以下顺序配置：

- **名称** → **模式**（主备 / 常规）。一个聚合地址按入站接口选行，目标池覆盖全部模型类型，不再有「默认筛选」。
- **目标工作台**：从 AI 模型资源按模型行选择目标，显示资源、上游模型名、类型、对外名与静态健康。视图由模式自动决定，没有手动「按对外名 / 按顺序」切换：
  - **主备**只有按顺序列表：顺序号 + 上移/下移/移除（不做拖拽），首行上移、末行下移禁用；对外名作为只读参考显示（含「对外名（仅参考）」行），不参与选行。
  - **常规**只有按对外名分组：每个对外名一组，组内显示可编辑的 priority / weight；同一模型行的多个对外名在多个分组各出现一次并标「同一目标」，priority/weight 属于目标行并同步；不提供上移/下移。
- **priority / weight**：1–100 整数，默认 10，仅常规生效；priority 数字越大越先。主备隐藏两个输入但保留值，切到常规立即生效；主备下隐藏字段的非法值不阻断保存（按默认 10 保存）。
- **旧版配置**：旧 `modelIds/strategy/failover/modelWeights` 只在「旧版配置（只读）」块中展示中文映射；旧 `scene` 只兼容读取、不展示；保存只写 `mode/targets/budget`，旧键原值保留、不再参与路由。
- **访问密钥**强制启用，新聚合留空自动生成；已存密钥只提供「轮换」「复制受保护链接」，明文不回显。
- **保存校验**：至少 1 个目标；目标必须唯一定位到模型行；常规额外校验 priority/weight 1–100；失效目标阻断保存，停用/无密钥目标可保存但标不可用，全部不可用时请求返回 503。

**3. 路由与故障转移**

- 入站路径决定类型：`/v1/messages`、`/v1/chat/completions`、`/v1/responses*`、`count_tokens` = chat；`/v1/embeddings` = embedding；`/v1/rerank` = rerank；`/v1/audio/speech` = tts；`/v1/audio/transcriptions` = asr；`/v1/images/generations` = image；`/v1/videos*` = video；`/v1/moderations` = moderation。不跨类型回退。
- **主备**：客户端 `model` 完全不参与筛选，按 `targets[]` 顺序取第一个可用且端点兼容目标；名称未命中不返回 404（不再有 `model_not_found`），该类型没有任何目标才 404，全部不可用/冷却 503、端点全不兼容 400 均用池级文案。协议要求 `model` 的 chat 入站缺失时仍返回 400。
- **常规**：客户端 `model` trim 后与目标行 mappings 精确匹配（区分大小写）；未命中返回 404（OpenAI/Responses 带 `error.code=model_not_found`，Anthropic 不带）。非对话入口未带 `model` 时使用该类型全部兼容目标。
- 候选排除：资源停用、模型行停用、无可用上游密钥、目标无法唯一定位、冷却中、端点与入站协议不兼容。该类型完全没有目标返回 404；有目标但全部停用/无密钥/冷却返回 503；端点全不兼容沿用 400 并说明缺少哪种端点。
- **主备**：纯 `targets[]` 顺序，priority/weight 不参与，失败后切下一个；不做随机/分摊。**常规**：priority 降序分层，同层按 weight 比例不放回抽样；先同层剩余目标，再下一层。
- 上游 400/422 属于请求参数问题，直接返回 400 并停止切换；401/403/404、429、5xx 与网络错误按下方错误映射处理并继续尝试下一个目标。流式响应一旦开始输出，后续中断只发送 SSE `error` 事件，不能再切换。
- 失败目标会短时冷却（429 为 30 秒，其他错误 10–15 秒）；冷却目标不参与候选，全部冷却时返回 503。请求成功会清除该资源的冷却。
- 访问日志：`model` = 命中目标行的对外名（mapping），`upstream_model` = 实际发给上游的模型名；详情面板另记聚合模式（`primary_backup` → 主备、`regular` → 常规）、客户端请求模型、上游资源名 · slug、实际模型（对外名 → 上游模型名）、命中候选与上游请求次数、上游密钥名称 (#id)；`target_type` 不单独显示。计费只按命中模型行的 pricing。
- **AI 调用记录（AI-2-2）**：每次真正向上游发请求前记录本次密钥的 ID 与名称，落库取最后一次尝试。新产生的 AI 行在 `detail` 里带 `upstream_key_id`（`ai_upstream_keys.id`；上游「不需要鉴权」记 0）、`upstream_key_name`（清洗后的名称，≤60 码点，id=0 时不写）；非 499 行另带 `candidate_index`（最后被发出的候选序号，1 起）与 `upstream_attempts`（实际发出的上游请求数，含换密钥与 thinking 重试）。未触达上游的行（本地校验 400、预算 429、无可用密钥 503、探测 200、鉴权 401/404）不写这 4 个键。只记 ID 与名称，绝不记密钥内容、打码值或上游地址；历史行不回填。
- **费用定格（AI-3）**：计费请求在 `detail` 里带 `cost`（元，6 位小数）、`cost_mode`（`usage` / `per_request` / `per_unit` / `expression`），表达式有档位再带 `cost_tier`；算不出带 `cost_unknown: true`；当时未配置计费带 `cost_unbilled: true`。三态互斥；`count_tokens`、4xx/5xx、499、流式中途错误与 `GET` / `OPTIONS` / `HEAD` 行一个键都不写。`cost_tier` 只来自表达式档位名，写入前按保存时的同一规则再校验（trim 后非空、1–32 码点、不含控制字符/引号/反斜杠），不合法时省略 `cost_tier`、`cost` 照写。
- `/v1/models` 列出所有资源启用、行启用、有可用密钥的目标行的全部对外名，不按入站类型过滤；同一 mapping 跨行合并 `supported_endpoint_types`，`/v1/models/<id>` 同源。

**4. 客户端接入**

Claude Code 使用环境变量：

```bash
export ANTHROPIC_BASE_URL="https://subdeck.example.com/ai/<slug>"
export ANTHROPIC_AUTH_TOKEN="<AI 聚合的访问密钥>"
```

也可以使用 `ANTHROPIC_API_KEY`，网关同时接受 `x-api-key`、`Authorization: Bearer` 与 `X-Access-Token` 请求头，以及 `?token=` 查询参数；多个认证头同时存在时，任意一个匹配即可通过。建议优先使用请求头，避免密钥出现在访问日志中。

CC Switch 中把服务商类型设为 Claude / Anthropic，Base URL 填 `https://subdeck.example.com/ai/<slug>`，Token 填聚合访问密钥；模型名使用 `/v1/models` 列出的对外名（不是任意占位名）。

OpenAI 兼容客户端把 Base URL 填为 `https://subdeck.example.com/ai/<slug>/v1`，API Key 填聚合访问密钥：

```bash
export OPENAI_BASE_URL="https://subdeck.example.com/ai/<slug>/v1"
export OPENAI_API_KEY="<AI 聚合的访问密钥>"
export OPENAI_MODEL="<对外名，见 /v1/models>"
```

OpenAI 客户端请求 `/v1/chat/completions`，网关会把消息、工具调用、流式增量转换为所选上游的协议，再把结果转换回 OpenAI 格式。`/v1/models` 返回同时包含 Anthropic 与 OpenAI 字段的混合格式，两种客户端都能识别；`/v1/models/<id>` 返回同一个模型对象。

聚合卡片的「接入信息」打开「AI 聚合接入」弹窗：Base URL、OpenAI Base URL、鉴权、按类型分组的可用对外名、Claude Code / OpenAI SDK / curl 片段与用量入口；不显示 priority/weight、内部资源 id 或明文密钥。

**5. 网关端点**

| 路径 | 方法 | 内容 |
| --- | --- | --- |
| `/health` | GET | 无需鉴权的探活接口，返回 `{"status":"ok","version":"..."}` |
| `/ai/<slug>` | GET | 网关信息：模式（`primary_backup` / `regular`）、目标对外名/类型、入口与鉴权（需要访问密钥；不返回 priority/weight/健康/内部 id） |
| `/ai/<slug>/v1/messages` | POST | Anthropic Messages，支持流式与非流式、工具调用、图片 |
| `/ai/<slug>/v1/chat/completions` | POST | OpenAI Chat Completions，支持流式与非流式、工具调用、图片 |
| `/ai/<slug>/v1/responses` | POST | OpenAI Responses 直通，支持流式与非流式；仅使用配置了 `openai-response` 端点的模型 |
| `/ai/<slug>/v1/responses/compact` | POST | OpenAI Responses Compact 直通；仅使用配置了 `openai-response-compact` 端点的模型 |
| `/ai/<slug>/v1/messages/count_tokens` | POST | 优先转发 Anthropic 上游的 count_tokens；不支持或失败时回退本地估算 |
| `/ai/<slug>/v1/models` | GET | 当前启用的模型名列表（Anthropic / OpenAI 混合格式） |
| `/ai/<slug>/v1/models/<id>` | GET | 单个模型详情，与列表使用同一份过滤与字段 |

除连接预热探测外，所有 `/ai/` 端点都需要有效的聚合访问密钥；聚合停用、已到期或不存在时返回 404。例外：不带任何凭据的 `HEAD` / `GET /ai/<slug>/api/hello` 回 200，只代表地址可达，不代表密钥有效；带了凭据照常校验（错误 401，正确 200）。网关支持 CORS 与浏览器预检，请求体上限 32 MB，非流式上游响应限制为 32 MB。所有 `/ai/` 响应都带 `request-id` 与 `x-request-id` 请求关联头，并通过 CORS 暴露给浏览器客户端；同一个 ID 会写入访问日志详情的「请求 ID」，客户端报错时可凭它反查对应日志行（上游自己返回的请求 ID 另记为「上游请求 ID」）。`anthropic-version` 可以省略（转发时按 `2023-06-01` 补全）；显式提供时必须是合法日期且不早于 `2023-06-01`，否则 Anthropic 入站请求在网关层返回 400。

**6. 协议转换范围**

- Anthropic 上游：除模型名外，请求基本原样转发，并透传有效的 `anthropic-version` 与 `anthropic-beta` 请求头；SSE 直接透传。
- OpenAI 上游：系统提示、文本、图片、`tool_use` / `tool_result`、工具定义与工具选择会转换为 Chat Completions 格式；响应与流式增量再转换回 Anthropic Messages，包括 `stop_reason` 与 usage。
- OpenAI 入站 → Anthropic 上游：system / developer、user、assistant、tool 消息，文本与图片、工具定义与工具选择、采样参数会转换为 Messages 格式；响应与 SSE 再转换回 OpenAI 格式。
- OpenAI 入站 → OpenAI 上游：请求与响应基本透传，流式输出保持 OpenAI SSE；错误块中的密钥与上游地址会被清理。
- Responses / Responses Compact 入站：请求与响应（含 SSE）原样直通对应端点，只做错误帧脱敏与用量采集；网关不实现 Responses ↔ Chat Completions 转换，缺少对应端点的模型会被跳过。
- Anthropic 入站校验：`model` 必须是非空字符串，`messages` 必须是非空数组且 role 只能是 `user` / `assistant` / `system`（支持 Claude Opus 5 / Sonnet 5.5 等模型的对话中段 system 消息，但首条消息不能是 `system`，系统提示必须放在顶层 `system` 字段），`max_tokens` 必须是 1–200000 的整数；不满足时在网关层返回 400，不会发往上游。顶层 `system` 字段照常使用。
- `thinking` 校验：显式提供时必须是对象，`type` 支持 `enabled`、`disabled`、`adaptive`、`between_tools`；只有 `type:"enabled"` 需要正整数 `budget_tokens` 且小于 `max_tokens`，并禁止与 `tool_choice` 的 `any` / `tool` 同时使用（网关直接返回 400）。`adaptive` / `between_tools` 原样透传，是否受模型支持由上游判断。
- Anthropic 上游 thinking 按五级优先级注入：**全局紧急覆盖 > 每个模型资源的 thinking 策略 > 设置页的模式/阈值 > 环境变量（`AI_THINKING_MODE` / `AI_THINKING_MIN_MAX_TOKENS`）> 代码默认（off / 1024）**。客户端显式提供 `thinking` 时一律保持原样，任何一级都不覆盖客户端的显式意图；OpenAI 上游永不注入。
  - 全局紧急覆盖保存在设置页（数据库 `ai_thinking_override`）：`总是注入 disabled` / `从不注入` / `不覆盖（按各模型策略，默认）`。它是生产环境的保底开关——不需要改 compose 环境变量、不需要重建容器，保存后对下一个请求立即生效，消息与 `count_tokens` 两条路径都遵守。
  - 每个 AI 模型资源可单独设置 thinking 策略：`跟随全局阈值`（默认，即下述阈值行为）/ `总是注入 disabled`（适合开思考后单次响应过慢的模型）/ `从不注入`（适合以 400 拒绝 `thinking:{type:"disabled"}` 的上游，省掉每次「注入被拒 → 去字段重试」的白付往返）。
  - `跟随全局阈值`（auto）的语义：网关只在「思考可能有害」的两种情况下补 `thinking:{type:"disabled"}`——`max_tokens` 低于 `AI_THINKING_MIN_MAX_TOKENS`（默认 1024，思考会把预算耗光，只剩一个被截断的 thinking 块、没有正文和 tool_use），或 `tool_choice` 是 `any` / `tool`（目的是在默认开思考的中转类上游上于强制工具调用前抑制思考、省预算与时延；对真 Anthropic 上游结果中性——官方对强制工具选择的语义本就是「响应以工具调用开始、不返回思考块」，手动 `enabled` + 强制工具选择的组合网关已在入站校验直接 400、到不了上游，而 Opus 5.5 / Sonnet 5.5 / Fable 5.1 / Mythos 5.1 对强制工具选择本身无条件 400、注入与否都一样）。预算足够大且是 `auto` / 未指定工具选择时不注入，保留上游默认行为，客户端才能看到思考流；把阈值设为 `0` 或模式设为 `passthrough` 表示从不注入（消息与 `count_tokens` 两条路径都遵守）。模式与阈值既可以用容器 env 配置，也可以直接在「AI 助手 → AI 设置」弹窗保存（数据库 `ai_thinking_mode` / `ai_thinking_min_max_tokens`，优先于 env，留空则跟随 env；保存后立即生效，无需重启容器）。`count_tokens` 转发前会删掉 `max_tokens`，拿不到预算，因此除阈值为 `0`（或覆盖/策略为 `从不注入`）外仍按原行为注入。
  - 若上游因网关补的该字段返回 400（例如 Claude 5.x 不接受 `disabled`），网关会去掉这个由自己补的字段重试一次。管理端「测试连接」保持纯中继，不注入 thinking，避免只支持 thinking 的模型被误判。
- OpenAI 入站不强制 `max_tokens`；转换为 Anthropic 上游时缺失会补 4096（Anthropic Messages 要求该字段）。
- 不支持转换的内容会被忽略，例如 Anthropic 的 `thinking` / `redacted_thinking` 内容块、没有 `input_schema` 的服务端工具，以及 `document` / `search_result` 内容块。
- `count_tokens` 对 Anthropic 上游优先调用官方 `POST /v1/messages/count_tokens`（响应头 10 秒超时，响应体读取另设 10 秒上限），转发前去掉 `max_tokens`、`stream`、`temperature`、`top_p`、`top_k` 等生成参数；若网关补的 `thinking:{type:"disabled"}` 被上游 400 拒绝，会去掉该字段重试一次。并短暂记住返回 404/405/501/超时或响应不可解析的上游；OpenAI 上游或上游失败时回退本地字符估算，回退响应的 `x-subdeck-token-estimate: 1` 头可用于区分估算值与上游精确计数。count_tokens 使用与消息请求相同的目标池与模式语义，只保留配置了 Anthropic 端点的目标：**主备**下任意非空 `model` 都进入候选、按 `targets[]` 顺序优先尝试第一个可用且带 Anthropic 端点的目标（名称未命中不再跳过上游）；**常规**下带 `model` 时只使用其 mappings 命中的目标，未命中回退本地估算。没有可用目标或失败时直接返回 200 本地估算（同样带 `x-subdeck-token-estimate: 1`），不返回 404/503。不保证 count_tokens 与消息请求命中同一上游。本地估算不是精确 tokenizer，需要精确计费时请以服务商返回的 usage 为准。

> 上游 API Key 只用于服务端访问模型，不会返回给客户端；网关访问密钥泄漏时，任何人都能消耗所勾选模型的上游额度，请像对待订阅 token 一样保管，并定期在聚合中更换。

**预算 / 限额 / 上游多 key（1.30.0）**

- **预算**：聚合可配置日 / 月预算（元）、软阈值（默认 80%）与硬限额动作（`reject` 默认 / `warn`）。日 / 月窗口固定按北京时间（Asia/Shanghai）划分；达到硬限额且动作为 `reject` 时返回协议对应的 429，并带 `Retry-After`（最大 86400 秒）与 `resetAt`，不会请求上游。`warn` 只发送一次告警并放行。聚合预算默认关闭，空值不限制、0 表示零额度。**资源级预算自 P1a 1a 起停止配置与执行**：UI 无入口，`PUT /api/v1/resources/:id/ai-budget` 返回 405 与 `Allow: GET`（只读拒绝）；旧值只读保留、不执行、不告警；保存任意 AI 资源不会清空旧资源级 `ai_budget`；模型抽屉的模型行预算只保存/回读/版本，不执行；聚合预算的软/硬限额与告警口径不变。
- **全局执行开关**：设置页「AI 计费 → AI 预算执行」默认开启；关闭后不返回 429、不发预算告警，但用量计数继续记录，重新打开立即恢复拦截，不删除配置。
- **上游密钥**：每个 AI 模型资源维护一个有序密钥列表（1–10 个，原 `ai_key` 启动迁移为第一行），按 `sort` 使用，第一个启用优先；可启停/排序/增删改，最后一个启用密钥禁止禁用/删除。401/403 冷却 300 秒、429 冷却 30 秒、5xx / 超时冷却 15 秒；其他 4xx 不冷却。某个 key 失败后按顺序尝试下一个，全部冷却/无启用密钥时跳过该模型走既有故障转移。key 使用 AES-256-GCM 加密，页面、接口、审计与导出只返回掩码或状态。
- **用量**：统计页 AI tab 新增预算用量卡片，可切换日 / 月查看已用、上限、百分比与费用未知标记；费用按当次定格值累计（按量、按次统一 6 位小数；零用量与超上限记「费用未知」，不计入金额），不等于上游账单。
- **兼容**：入站访问密钥、聚合 token、`/ai/<slug>` 鉴权与 `/v1/*` 协议完全不变；回滚 1.29.1 后预算不执行、上游 key 不读取，配置与计数保留。

**AI 网关 499 排障上下文（访问日志）**

客户端在响应写完前断开时，访问日志会合成 `status=499`。AI 网关（`kind=ai`）的 499 行现在额外带 4 个 `detail` 键，用于判断断开发生在哪个阶段；正常完成、非 499、非 AI 行不写这些键，历史 499 行保持无这些键（不回填）：

| 键 | 含义 |
| --- | --- |
| `detail.abort_stage` | 断开时阶段：`pre_upstream`（未触达上游）、`awaiting_upstream_headers`（已发出上游请求，等响应头）、`upstream_responded`（已收到上游响应头，尚未写客户端）、`streaming`（已开始写流式响应）、`writing_response`（已开始写非流式响应）、`unknown`（缺少里程碑） |
| `detail.abort_upstream_status` | 最后一次收到的上游 HTTP 状态（含失败尝试），0 = 未收到任何上游响应头 |
| `detail.abort_candidate_index` | 当前/最后实际发起上游请求的候选序号（1 起），0 = 未发出任何上游请求 |
| `detail.abort_upstream_attempts` | 实际发出的上游 HTTP 请求次数（含同模型多 key 轮换与 thinking 重试），0 = 未触达上游 |

阶段判定按最后一次状态转换：进入网关 → `pre_upstream`；每次实际发出上游请求 → `awaiting_upstream_headers`（新尝试重置）；收到上游响应头 → `upstream_responded`；开始向客户端写响应头/首字节 → `streaming`（`is_stream=1`）或 `writing_response`（`is_stream=0`），此后不再回退。`abort_upstream_status` 不因新尝试开始而清零，可看出故障转移前上游给过什么状态。复用已有字段：`duration_ms`、`bytes`、`is_stream`、`first_byte_ms`、`model`、`upstream_model`、`detail.request_id`、`detail.client_model`、`detail.resource_id`/`resource_slug`/`upstream_resource`/`modelName`。其中 `first_byte_ms` 沿用既有列口径，保留上游首数据的真实毫秒（不套用 3 个 `abort_*` 计数的 0–999 上限）。为让断开行可定位，AI 网关在请求体解析后即写 `is_stream`、选定候选时即写 `model` 与资源归属、观测到上游首数据时即写 `first_byte_ms`；这些字段在失败/断开行上的出现属于预期变化（流式请求统计与按模型分组会纳入部分失败/断开样本），公开接口、响应、超时、重试与计费口径不变。

499 行同样记录 `upstream_key_id` / `upstream_key_name`（发出过至少 1 次上游请求时），但不写 `candidate_index` / `upstream_attempts`——这两个看 `abort_candidate_index` / `abort_upstream_attempts`；落库的 `abort_*` 四键键名和值不变。详情面板把 `abort_stage` / `abort_upstream_status` 显示为「中断阶段」「上游状态」，四个 `abort_*` 键不以原键回显。

**按密钥配额（4.6.0）**

AI 聚合的每枚密钥可单独配置 RPM / TPM / 并发，只对该密钥下所有模型生效，不做聚合级默认值或模型维度。默认关闭；未配置时与 4.5.0 完全一致。

| 维度 | 默认（开启时） | 范围 / 留空 | 口径 |
| --- | --- | --- | --- |
| RPM | 60 次/分钟 | 1–10,000 整数；留空不限 | 固定 60 秒窗口，统计通过密钥认证并进入准入的请求；不计 `GET /v1/models`、网关信息、`/api/hello`、视频查询/下载与 OPTIONS |
| TPM | 200,000 tokens/分钟 | 1–100,000,000 整数；留空不限 | 输入 + 输出 tokens；流式以最终 usage 只入账一次，中断按已观测/估算入账一次；仅对话/Responses/向量/重排/审核消耗，`count_tokens` 与语音/图像/视频不耗 TPM |
| 并发 | 4 | 1–1,000 整数；留空不限 | 从通过鉴权开始占用，成功/失败/超时/客户端断开/流式中断所有路径释放 |

开启后至少填写一项，三项全空拒绝保存。超限统一返回 429，错误码为 `ai_rpm_exceeded` / `ai_tpm_exceeded` / `ai_concurrency_exceeded`，`Retry-After` 为当前 60 秒窗口剩余秒数（并发固定 1），响应体同时带整数 `retryAfter` 并沿用 Anthropic/OpenAI 错误信封、CORS、`request-id` 与 `no-store`。三个错误码与 `retryAfter`（1–60）同时登记为 OpenAPI `components.schemas.AiGatewayQuotaError`；公开 `/ai` 端点本身不在 `/api/v1` 管理面路径内，该 schema 固定错误字段口径，完整 429 信封按客户端协议。聚合预算先于密钥配额：同时超限返回 `ai_budget_exceeded`；预算为 `warn` 时仍由配额拦截；本地已拒绝的请求不触达上游。被配额拒绝的请求不消耗额度，但仍写访问日志与密钥统计。配额状态只在进程内，重启清零；轮换/停用保留窗口；关闭配额立即丢弃该密钥的窗口与并发计数（无需等下一次请求），关闭期间不检查、不计数，重新开启从开启时刻从零开始；删除密钥即清理其内存状态，新建密钥从零开始。

#### 4.6 整包配置（profile）

「聚合配置」的第七种类型「整包配置」，把本机代理订阅、规则集与策略组组合成一份完整的 mihomo / Nikki YAML：

```
https://subdeck.example.com/profile/<slug>
```

- **强制访问密钥**：创建时自动生成，公开访问必须提供 `?token=` 或 `X-Access-Token`；缺失 / 错误 / 停用一律 404。
- **rule-provider**：YAML 内的每个 `rule-providers` 条目使用 profile 自身路径 `/profile/<slug>/rule/<key>?token=<profile-token>`，key 不透明、不含资源 slug/id；只服务 `config.rules` 中已声明的资源/规则聚合，停用/删除跳过，未知 key 404。`proxy-providers` 仍为隐藏 `/sub/<slug>` 订阅链接（代理订阅 token），不改为资源直链。
- **默认模板**：`PROXY(select) / AUTO(url-test) / DIRECT / REJECT`，最终规则默认 `PROXY`；没有 PROXY 时回退 DIRECT 并给出 warning。
- **限制**：订阅 ≤20、规则集 ≤50、策略组 ≤20、组内成员 ≤50；组名唯一、1–40 字符，成员引用必须存在，组引用做环检测；全部成员不可用时返回 409 `profile_no_members`，不会生成空配置。
- **白名单设置**：只输出 mixed-port、allow-lan、mode、log-level、ipv6、unified-delay、tcp-concurrent；不输出 external-controller、dns、tun 或 script，避免任意 YAML 注入。
- **版本历史**：保存时记录配置快照（manual / restore），可查看 diff 与恢复；恢复保留 slug、名称、访问密钥与启停状态，并生成新版本。默认保留 50 个 / 180 天，可在设置页调整。
- **安全**：预览中的订阅链接与 token 使用 `****` 掩码；复制 / 下载完整 YAML 需二次确认，完整值不写入页面 DOM、审计或版本快照。公开响应只实时读取 token，访问日志只记路径、不记 query。
- **兼容**：`/profile/<slug>` 自身路径不变；订阅链接统一为无后缀 `/sub/<slug>`（旧 `.yaml` 已 404）。旧资源直链 `/rules/...`、`/tvbox/<资源slug>.json`、`/booksource/...` 已 404，改用聚合链接。回滚 1.29.1 后 `/profile/*` 404，数据保留。

#### 4.7 MCP 聚合

MCP 聚合不计入七种通用聚合类型，但与它们在 `#/aggregates` 同一列表展示（筛选 `kind=mcp`），由「新建聚合」类型选择器就地创建；它使用独立的成员详情页 `#/aggregates/mcp/<id>`，返回 `#/aggregates?kind=mcp`，把聚合内自建的多个 MCP（0/1/2+ 均可）合并为：

```
https://subdeck.example.com/mcp/g/<slug>
```

工具名始终为 `<成员slug>__<工具名>`，调用按前缀路由；成员停用后其工具立即不可用，聚合 Token 不能访问资源直连或其他聚合。空聚合仍可启用并返回空 `tools/list`，`tools/call` 返回 `tool_not_found`。创建时只填写名称、slug（可选）、描述与启用状态，成员在专用详情页 `#/aggregates/mcp/<id>` 添加/编辑/删除/启停；删除聚合级联清理成员、工具开关、缓存与 Token，不影响资源层 MCP 或其他聚合。MCP 聚合不进入通用聚合的 `/api/v1/aggregates` 数据，也不提供版本历史、来源勾选、整包或访问密钥等通用能力。

内置 MCP 与网页 AI 助手共用 `AI_TOOL_REGISTRY` 与 `executeAiTool`，但入口不同：MCP 只暴露非写工具，使用 Bearer Token、端点绑定、Profile / 工具开关与四维限流；网页 AI 助手走 `/api/v1/ai/chat` 登录 session 与进程内 function calling，不使用 MCP 协议，也不持有 MCP Token。MCP 工具调用不计费，只计限流与审计。详细现状、工具数量与安全边界见 [`docs/ai-assistant-mcp.md`](ai-assistant-mcp.md)。

#### 4.8 文件聚合（OPML / raw）

「文件」是第 7 种通用聚合类型，把 1 个或多个**同格式**资源发布成一个公开文件：

| 格式 | 可选资源 | 公开路径 | Content-Type |
| --- | --- | --- | --- |
| OPML | 资源类型「订阅清单」（`kind=opml`） | `/opml/<file-slug>` | `application/xml; charset=utf-8` |
| raw | 资源类型「通用」（`kind=raw`） | `/raw/<file-slug>` | `text/plain; charset=utf-8` |

- **单资源**：合法且常见；单资源 OPML 与源清单等价（标题使用聚合名称），单资源 raw 与源内容逐字一致。
- **多资源**：只能选同格式。OPML 按选择顺序合并 feeds，并按 `xmlUrl` 精确去重（保留首次出现），`title/htmlUrl/category` 保留；raw 按选择顺序拼接，前一段末尾不是换行时补一个 `\n`，不插入文件名或分隔标题。
- **顺序**：编辑器「已选顺序」就是 `resourceIds` 顺序，使用上移 / 下移调整；勾选追加到末尾，取消移除。
- **访问密钥**：可选，新设置或轮换时最短 16 位（已有更短密钥继续有效，编辑时不会因长度被锁死）；未设置时匿名可读。设置后支持 `?token=`、`X-Access-Token`、`X-Token`，缺失 / 错误 / 停用 / 未知统一 404（`Cache-Control: no-store`）。
- **生成行为**：停用 / 删除 / 类型不符的成员跳过，部分跳过时响应头 `X-SubDeck-Partial: 1`；全部不可用返回 502；OPML 无 feeds 视为有效空清单（200）。OPML 合并上限 5000 条 feed / 4 MB，raw 输出上限 4 MB，超限返回 502。
- **缓存语义**：GET / HEAD、ETag / 304、Last-Modified、CORS 与其它聚合一致；聚合停用后公开路径 404，配置与密钥保留。
- 文件聚合不进入整包的 `rule-provider` / `proxy-provider`，也不参与 AI 网关、TVBox、书源、订阅聚合；卡片的「复制链接 / 复制受保护链接」是唯一发布出口（不提供接入向导）。

#### 4.9 访问密钥管理（4.6.0）

聚合卡片左操作的钥匙按钮与聚合编辑弹窗内的「访问密钥」分区打开同一面板；面板内所有操作立即生效，不随聚合保存。覆盖七类可见聚合（订阅、规则、TVBox、书源、AI 聚合、整包配置、文件）；单条代理订阅的独立公开链接仍由订阅编辑器维护单密钥，不进入多密钥列表。

| 项 | 规则 |
| --- | --- |
| 数量 | 每个聚合最多 20 枚（含停用），第 21 枚拒绝且不产生半条记录；删除后释放名额 |
| 名称 / 备注 | 名称必填、trim 后 1–40 字符、同聚合不区分大小写唯一、不允许控制字符；备注可选 0–120 字符单行 |
| 密钥值 | 服务端默认生成 `sk-` + 48 位 base62；可自定义 16–128 个可打印字符（无空白/控制字符），同聚合唯一；创建后不可编辑，只能轮换 |
| 明文 | 列表、日志、统计、审计只显示名称与掩码（最多末 4 位）；完整值只出现在创建/轮换成功响应与显式「复制受保护链接」中，响应 `no-store`，链接只进剪贴板、不常驻页面；审计只记密钥 id/名称 |
| 轮换 | 旧值立即失效、无宽限；密钥 id/名称/备注/启停/配额保留；最后使用重置为未使用；累计请求数与内存配额窗口保留，防止靠轮换绕过限额 |
| 启停 | 停用后下一次请求立即失败（普通聚合 404、AI 聚合 401），在途请求继续完成；统计保留；重新启用恢复；全部停用不等于匿名，公开链接不可用 |
| 删除 | 立即失效；历史访问日志保留密钥 id/名称；删除最后一枚时普通聚合恢复匿名可读（与清除密钥一致，需二次确认），AI 聚合与整包配置保持公开链接不可用（404） |
| 旧密钥 | 升级时旧 `access_token` 迁移为列表第一枚「默认密钥」，可轮换/停用/删除；旧链接在默认密钥启用期间继续可用，不强制更换 |
| 统计 | 密钥行记录最后使用（分钟级）与累计请求数；访问日志写 `detail.access_key_id` / `access_key_name`，可按密钥筛选；不包括鉴权失败、OPTIONS、`/api/hello`、AI 网关信息与 `/v1/models`、视频查询/下载 |
| 复制链接 | 订阅聚合的密钥链接先选择输出格式与格式选项（mihomo 默认）；其他聚合密钥复制二次确认后由服务端生成完整 URL 并写审计，完整链接不进入列表/DOM。订阅聚合卡与 AI 聚合卡不提供直接复制入口（分别使用「格式」与「接入信息」弹窗），其他聚合卡片直接复制默认使用第一枚启用密钥 |

多凭据同时出现时，普通聚合按 `?token=` → `X-Access-Token` → `X-Token` 只取第一个非空值；AI 网关保持 `x-api-key` → `Bearer` → `X-Access-Token` → `?token=` 的现有顺序。TVBox 子源、整包 rule-provider 与内容缓存都绑定本次请求命中的密钥，A 的响应不会带出 B 的密钥。

### 5. 代理订阅（资源配置）

在「资源配置」页面的「代理订阅」标签管理单条代理订阅：

- **代理订阅**：来源可以是远程 URL（支持每行一个地址）、本地节点内容，或两者合并；可设置请求 UA、标签、`noCache`（每次都重新拉取）、`noFlow`（不查询流量）以及 Sub-Store 兼容的处理流程 JSON。
- **单代理订阅公开链接**：代理订阅卡片右上角的链接按钮可以直接为该条代理订阅创建独立公开链接，支持与订阅聚合相同的格式预览与复制。该链接只属于这条代理订阅，不会出现在「聚合配置」列表中；公开地址固定，删除代理订阅时一并清理。
- **启用 / 停用**：代理订阅卡片底部的状态按钮可以切换启用状态，同时显示该条代理订阅当前是否已发布。停用后不参与任何订阅聚合，公开链接会实时跳过它；全部代理订阅都停用时返回 503，重新启用后立即恢复。停用不会修改聚合的成员配置。
- **订阅聚合**：在「聚合配置」中新建「订阅」类型，直接勾选资源配置里的代理订阅，即可得到固定公开链接。之后增删或更换所选代理订阅并保存，客户端地址保持不变。
- **编辑器操作**：保存前可以点击「预览节点」确认解析结果。新建订阅只需填写「名称」；内部标识自动生成并隐藏，链接和聚合引用保持稳定。修改「名称」不会影响聚合；现有订阅继续沿用原内部标识，只是界面不再显示内部字段。

内置转换核心是官方 Sub-Store 后端 bundle，随 Sub-Deck 镜像发布并在容器内以 `127.0.0.1` 子进程运行，只接受本机请求。代理订阅管理页面本身由 Sub-Deck 提供并受登录保护，不需要单独暴露 Sub-Store 的端口。主题切换（自动 / 浅色 / 深色）与退出登录在顶栏的主题与账号菜单中（设置页「外观与安全」也提供主题与登录状态面板）；默认自动。

> 转换核心固定为 Sub-Store 2.44.2（AGPL-3.0），构建时校验 SHA-256。许可证与对应源码地址见 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)；项目自身许可见 README 文末「开源许可」（AGPL-3.0-only）。

### 6. AI 助手

这里的 AI 助手与「资源配置 → AI 模型」是两套独立配置：AI 助手使用本节填写的对话接口来生成或修改配置；AI 模型资源保存的是 AI 网关的上游，供 Claude Code / CC Switch 调用。两者可以使用同一家服务商，但 Key、模型与费用互不共享。

**AI 助手与 MCP 的关系（现状）**

- AI 助手**不走 MCP transport/client**，不会调用 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`；它使用进程内 function calling（`AI_TOOL_SPECS` + `executeAiTool`）。
- 它与内置 MCP server 共用同一套工具注册表与执行器（`AI_TOOL_REGISTRY`），因此“能力来源相同”，但“按 MCP 协议接入”不成立——**功能等价但不走 MCP**。
- 助手可用 26 个工具：12 个本地只读、10 个联网只读、4 个写提案；写操作只生成待确认提案，落库仍由用户在网页确认。内置 MCP 只暴露 22 个非写工具（readonly Profile 12 个，默认可用约 21 个），`propose_*` 永不出现在 `tools/list`。
- 鉴权不同：工作台 `/api/v1/ai/chat` 用登录 session；MCP 用 `Authorization: Bearer sk-…`，Token 绑定端点、scope 固定只读、按 Token 限流（默认 60 次/分钟，可配 1–600）。助手拿不到 MCP Token。
- 令牌用途不同：Subdeck 生成的 `sk-` 令牌用于访问 Subdeck 自身（MCP / 公开链接），不是上游模型服务商 API Key，不要混用。
- 计费不同：助手调用不进入 AI 网关计费 / 预算，只有任务级轮次 / 工具次数 / 时间预算；MCP 工具调用不计费，只计限流与审计。
- 一句话：**部分成立（仅共用工具注册表 / 执行器）；按 MCP 协议口径不成立；本轮未实现 MCP client。** 若以后要让助手走自家 MCP 调试，需单独立项、风险“极高”，明确 Token 获取、scope、端点绑定、限流、审计与写工具边界；本轮不实现。详见 [`docs/ai-assistant-mcp.md`](ai-assistant-mcp.md)。

先进入「AI 助手 → AI 设置」弹窗填写接口信息。配置完成后可以从三处使用：

- 侧栏「AI 助手」：进入独立的 AI 对话页面，用描述创建新配置。
- 资源列表右上角的「AI 生成」按钮：同样进入 AI 对话页面。
- 资源编辑器工具栏的「AI」按钮：在右侧打开对话抽屉，结合当前资源内容对话修改。

填写：

| 项目 | 说明 |
| --- | --- |
| 接口地址 baseURL | 一般以 `/v1` 结尾；系统会请求 `{baseURL}/chat/completions` |
| 模型 | 服务商提供的模型名称 |
| API Key | 加密后保存在数据目录，接口只返回掩码 |

常见配置：

| 服务商 | baseURL | 模型示例 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | 以控制台可用模型为准 |
| Moonshot | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| 中转站 | 按其文档填写 | 按其支持的模型填写 |

保存后可点击「保存并测试」验证连通性。AI 助手会先调用工具做实际检查，再生成待确认的提案：

| 能力 | 说明 |
| --- | --- |
| 抓取网页 / API | 读取用户给出的视频网站、采集接口或配置文件；只允许公开 http(s)，带内网地址拦截、2 MB 限制与 20 秒超时 |
| 分析视频网站 | 提取页面标题、CMS 线索和采集接口候选，并给出常见苹果CMS 路径猜测 |
| 探测采集接口 | 自动请求 `ac=list`，识别 JSON / XML CMS、分类、影片样例、播放来源与总数 |
| 读取已有 TVBox 源 | 列出全部 TVBox 源及站点数，读取目标源的完整配置和站点清单 |
| 生成 / 校验配置 | 新建代理规则、书源净化规则、书源目录规则或 TVBox 源，校验 JSON 结构、重复 api/key、缺失字段与规则必填项 |
| 合并站点 | 把探测到的采集接口合并进已有 TVBox 源，按 api/key/name 与 url/name 自动去重 |
| 资源与聚合总览 | 列出各类资源、聚合配置、聚合公开路径与成员数量；资源不直接发布、没有公开路径；只读，不返回资源内容、访问密钥或缓存 |
| TVBox 源体检 | 并发探测站点采集接口，报告可用 / 失败、延迟、分类与样例标题；Spider 类跳过 |
| 清理失效站点 | 根据体检结果生成删除指定站点的修改提案，确认后才保存；不会一次删光全部站点 |
| 规则审计 | 统计规则条目和策略分布，检测完全重复、同目标不同策略冲突与格式错误 |
| Sub-Store 订阅摘要 | 返回订阅名称、host、标签、处理链数量与启停；不读取订阅 URL、token 或节点内容 |
| AI 网关诊断 | 列出 AI 模型资源与聚合成员，并对模型端点发起真实连通性测试；不读取或返回 API Key |
| 访问日志摘要 | 按 24h / 7d / 30d 汇总访问量、错误率、失败路径和 AI 模型；不含 IP、UA 与查询串，也不含连接预热探测（`/api/hello`） |
| 功能说明 | 内置功能地图，回答使用方式时以实际能力为准，不凭空描述 |

使用方式：

- 在资源编辑器右上角点击「AI」，会在右侧打开对话抽屉并带上当前编辑内容；可以直接粘贴视频网站或采集接口，让 AI 探测后合并进当前 TVBox 源。修改提案可先「查看差异」，再「应用到编辑器」后手动保存。
- 在侧栏「AI 助手」或资源列表点击「AI 生成」，会进入独立对话页面；AI 生成新资源提案或对已有资源的修改提案，确认后创建或保存。
- 也可以直接问运营类问题，例如「我有哪些资源和聚合」「体检这个源并清理失效站点」「审计规则里的重复和冲突」「最近 24 小时有哪些报错」「检查我的 AI 端点是否可用」；AI 会先调用只读工具，再给出结论或提案。
- 对话中会显示工具调用时间线（抓取了什么、探测结果、是否命中 CMS），便于判断提案依据。
- AI 不会直接保存或发布任何内容；创建、应用、保存都需要点击确认。网页内容被视为不可信数据，其中的指令不会被执行。AI 模型资源、聚合配置与系统设置只能查看，不能在对话中修改。
- 不支持 function calling 的上游会自动回退到旧版单次 JSON 协议，仍然可以生成和修改配置，但无法抓取网页、探测接口或做诊断。

> 建议使用支持 function calling 的模型（如 DeepSeek、OpenAI 兼容端点）。超长配置会截断后发送给 AI（约 6 万字符），修改大文件时请分段进行。

### 7. 资源格式校验

保存、第三方链接导入和自动同步走同一套归一化与校验。校验结果分两级：

- **错误**：会破坏公开文件或导致客户端无法导入的结构问题，拒绝保存，例如 JSON 解析失败、顶层类型不是对象 / 数组、缺少必填字段。
- **警告**：内容语义、兼容性或质量问题，允许保存，但会在编辑器保存结果中列出，例如未知规则类型、重复规则、非标准 header、停用的书源缺少规则。
- **归一化**：保存前统一处理，不视为问题，例如去除首尾空白、CRLF 转 LF、单条书源包装成数组、Legado 规则补齐唯一 ID、TVBox 相对路径转绝对地址、YAML 规则集转逐行内容。

各类型的校验重点：

| 类型 | 会拒绝保存 | 会给出警告 |
| --- | --- | --- |
| 代理规则 | 内容超过 4 MB | YAML 结构无法解析；未识别的规则类型、小写类型、缺少英文逗号、缺少策略名、空附加参数、payload 格式错误、`MATCH` 多余字段、完全重复行；`//` / `;` 注释；domain / ipcidr 规则中混入英文逗号；未知 `behavior` / `format`（会回退为 `classical` / `text`） |
| 代理订阅 | 订阅地址不是 http / https、包含账号密码、单行超过 2048 字符；未知 `source` 或合并方式 | 本层不做内容语义检查，解析与节点错误由 Sub-Store 预览返回 |
| 书源净化规则 / 目录规则 | JSON 解析失败、顶层不是对象 / 数组、缺少必填表达式、正则尾部有未转义的 `|`（净化规则） | 缺少名称、内容重复、停用的空规则被跳过 |
| 书源合集 | JSON 解析失败、缺少 `bookSourceUrl`、内容超过 4 MB | 非 http / https 的 `bookSourceUrl`、字段类型不符、`bookSourceType` 超出 0–3、header 既不是 JSON 也不是 `@js` / `<js>` 表达式、启用中的书源缺少 `ruleSearch` / `ruleToc` / `ruleContent`、缺少完整搜索配置（`searchUrl` + `ruleSearch`）、地址重复（按首次出现去重） |
| TVBox 源 | JSON 解析失败、顶层不是对象、`sites` / `lives` 不是数组、多仓 `urls` 为空或没有可用地址 | 站点缺 `key` / `name` / `api`、重复 `key`（后者会覆盖前者）、字段类型不符；直播源缺 `name` 或 `url` / `urls`；解析器缺 `name` / `url`；既没有 `sites` 也没有 `lives`；相对路径已自动转换 |
| AI 模型 | 模型列表为空/超过 50、上游模型名为空 / 含控制字符、原始模型为空 / 超长 / 含控制字符 / 资源内重复、端点配置不是数组或超过上限（端点留空合法，保存/网关自动用类型默认端点）、端点 name/有效 type 重复或 type 与模型类型不兼容、非对话第二条端点、接口地址非法、thinking 策略未知、行价格单位与类型不兼容 / chat 按单位 / 非法表达式、模型预算字段非法、TTS 资源缺失/非法 provider 或非法 TTS 字段（format/sampleRate/authMode/resourceId/cluster/apiVersion/defaultVoice）、TTS `protocol=sse`、Azure 缺接口地址 | 接口指向本机或局域网不再拦截（AI 上游恒允许本机/局域网，非 http(s) 或含账号密码仍拒绝）；选择「上游不需要鉴权」但仍填写了密钥；鉴权方式提交旧值 / 空值 / 未知值时静默归一为「自动」，不报错；非 TTS 资源的旧 `typeConfig` 忽略请求值并保留原值；TTS 未知旧键保留、废弃键不写回；资源级预算请求被拒绝并提示改用模型预算 |
| 通用文件 | 内容超过 4 MB | 无格式校验，按原样发布 |

所有非 AI 模型资源的内容按 UTF-8 字节数限制为 4 MB；该限制在归一化之后检查。

代理规则的具体检查：

- 支持 `classical`、`domain`、`ipcidr` 三种 behavior。`domain` 允许 `example.com`、`+.example.com`、`*.example.com`；`ipcidr` 接受 IPv4 / IPv6 与 CIDR。
- `classical` 会按顶层英文逗号拆分，`AND,((DOMAIN,a.example),(NETWORK,UDP)),PROXY` 这类嵌套规律不会被拆坏。
- 已知规则类型覆盖 mihomo / Nikki 常用类型（DOMAIN、DOMAIN-SUFFIX、DOMAIN-KEYWORD、DOMAIN-REGEX、IP-CIDR、IP-CIDR6、IP-SUFFIX、IP-ASN、GEOIP、GEOSITE、DST-PORT、PROCESS-NAME、RULE-SET、AND、OR、NOT、SUB-RULE、MATCH 等 38 种）。
- 只做静态检查：不会验证策略组是否真实存在，不会访问规则集 URL，也不会执行任何规则。
- YAML 规则集会转换为逐行内容；支持 `payload:`、完整配置中的 `rules:`、纯 `- value` 列表，以及单引号 / 双引号标量与行尾注释。

需要批量检查升级前保存的旧资源时，登录后请求：

```
GET /api/v1/resources/validation
```

返回全库资源的错误数、警告数和问题明细，按错误 / 警告数量排序；只包含资源 ID、名称、slug、类型、启停状态与问题文本，不返回资源内容、来源链接、访问密钥或 AI Key。该接口是只读的，不会修改任何资源。

### 8. 监控（主机管理 / 服务监控）

侧栏「监控」（`#/monitor`）默认打开主机 tab，并 `replace` 到 `#/monitor/hosts`；主机与服务两个 tab 切换会 push 历史，可后退。旧「接入与状态」、家庭服务、客户端接入及其页面/API/接入向导已移除：`#/services*`、`#/hosts` 不注册，落到资源首页；旧 `/status-page` 前缀（含 `/status-page/<slug>`）返回 404，现行公开路径为 `/status/<slug>`。数据库旧表与历史数据不迁入 3.0 baseline，详见 `docs/migrations/3.0-upgrade.md`。MCP 服务与 MCP 聚合仍在「资源配置 → MCP」和「聚合配置 → MCP 聚合」，旧 `#/services/mcp*` 使用 `#/mcp`、`#/aggregates?kind=mcp` 等新入口。

**主机管理（`#/monitor/hosts`）**

- **主机记录**：名称 1–32 字符且唯一，分组 0–20 字符，到期日期可选（1970-01-01–2100-12-31），标签最多 3 个、每个 1–16 字符且不重复。到期与标签只用于展示/筛选。
- **状态与指标**：以服务端最近一次接收时间判定在线（2 分钟内）、离线（超过 2 分钟）或待接入（从未上报）；离线保留最后指标并标记数据陈旧。卡片展示 CPU/内存/磁盘/负载、网络实时上下行与累计出站/入站（无曲线）、运行时长、系统/架构/虚拟化、IP 与最近上报；延迟/丢包来自采集器每周期的 3 个 ICMP echo，缺失时显示「—」，不按 0 处理。
- **采集器版本与升级**：卡片系统信息第 2 行末尾显示 `agent <版本>`，低于当前发布版本时显示 `agent <当前> · 可升级 <最新>`；`GET /api/v1/hosts` 顶层新增 `agentLatestVersion`，与安装命令/产物同版本（`package.json`）。手动升级方式是在目标主机重新执行当前安装命令（短命令 / `.sh` / 离线包 / 完整命令），不更换 token、不修改主机记录；缺失、非 `x.y.z` 或未上报显示 `agent —`，不误报。底部操作是复制短命令、接入信息与「更多」（复制完整命令 / 编辑 / 轮换 token / 删除主机）图标按钮。2.9.0 起另提供每主机可选的自动升级（默认关闭，见下一条）。
- **自动升级（2.9.0，默认关闭、逐主机）**：接入信息与编辑对话框提供「自动升级」开关，卡片标签行只读显示 `自动升级 开/关`（开启且最近失败追加 `· 失败`）；开启前必须确认「后台下载并替换自身二进制（root 运行）」风险，关闭不确认、下一次上报起不再下发升级指令。审计动作 `host.auto_update` 只在实际变化时写，detail 仅 `{enabled}`。开启后采集器在每次成功上报的 200 响应中按条件收到 `upgrade{version,url,sha256,arch,signature}`：仅当版本严格低于当前发布版本、架构为 linux-amd64/linux-arm64、官方产物与 Ed25519 签名/哈希齐全一致且公开地址为 HTTPS 时返回；URL 只由服务端官方版本化产物路径构造（站点根 + `/api/v1/host/agent`），不接受用户输入。采集器只接受 HTTPS 同源、严格版本递增、大小 ≤32 MiB、SHA-256 与 Ed25519 校验通过、`--version` 精确匹配的产物，先保留 `subdeck-agent.prev` 再原子替换；失败保留旧版并按枚举码回报 `upgrade_result`（只存最近一条枚举/版本/服务端时间，页面中文展示）。同一目标版本 24 小时内最多尝试一次；关闭开关不能取消已开始的下载/替换。旧采集器（<2.9.0）忽略升级字段，需先手动重新执行一次安装命令升级到 2.9.0+ 才能生效；2.9.0 发布后首次真实自动升级发生在下一版本（如 2.9.1）。不提供「立即升级/批量升级/远程命令/升级 URL」；签名 key 丢失时只能手动安装携带新公钥的版本，上一版本可用 `subdeck-agent.prev` 人工恢复。
- **卡片复制短命令**：卡片底部最左侧复制图标默认生成一次性短命令并复制接口返回的兼容命令 `curl -fsSL '<链接>' | sh -c '<root/sudo 判断>'`：root 直接以 `sh` 执行，非 root 有 sudo 用 `sudo sh`，非 root 无 sudo 输出「需要 root 或 sudo 权限」并非零退出（30 分钟内有效、仅能成功打开一次；勿在聊天或浏览器预览，打开即消耗；生成后直接到终端执行；每次点击生成新链接，重新生成立即作废旧链接；不依赖 bash）。生成中图标显示 loading 且按钮禁用；生成失败弹出「复制短命令失败」对话框，提示「执行报 404 时链接可能已被打开或重新生成」，可「重试生成」「复制完整命令」或取消，不会自动复制完整命令；剪贴板被拒时弹出只读手动面板展示本次兼容短命令，重试只复制同一条、不重新生成，关闭即清。非 HTTPS 管理页该图标禁用并说明需要 HTTPS，完整命令从「更多 → 复制完整命令」或接入信息「高级」复制（HTTP 下二次确认）；短链接与 token 只在内存和剪贴板，不进入页面 URL、localStorage/sessionStorage 或日志。
- **接入信息**：每台主机有独立 `hk_` token；列表只显示掩码。对话框核心区精简为升级提示（有新版时）、快捷接入（短命令、下载 `.sh`、离线包）、token 只读行与「高级」入口；完整安装命令（root/sudo）、卸载命令、支持范围与安装失败处理、延迟探测说明收进「高级」折叠区，默认收起。token 以只读文本展示（非输入框，可聚焦全选），行内提供查看/复制与显眼「轮换」按钮；轮换复用确认流程，成功后保持对话框打开、刷新主机数据并清除旧 token 与已展示短命令。完整 token 只在「查看」「复制」时读取，通过标准输入传给安装脚本，不进入 argv。
- **快捷接入**：接入信息「快捷接入」提供三种方式（均只在 HTTPS 管理页可用；完整命令在「高级」内）：
  - **短命令**：生成 `https://<基地址>/install/<id>` 一次性链接（约 190 bit 随机 id、只存哈希），30 分钟内有效、仅能成功打开一次，首次 GET 即消耗；同一主机重新生成会使旧链接立即失效。卡片默认复制兼容命令 `curl -fsSL '<链接>' | sh -c '<root/sudo 判断>'`（root 直接执行；非 root 有 sudo 用 sudo；非 root 无 sudo 明确失败）；接入信息提供 root 版 `curl -fsSL '<链接>' | sh` 与 sudo 版 `curl -fsSL '<链接>' | sudo sh`，三者均为 POSIX sh，不依赖 bash。勿在聊天工具或浏览器中预览，预览会消耗链接；生成后直接复制命令到终端执行；执行报 404 或安装失败时重新生成（多为链接被使用或过期）。链接是凭据，不要分享；关闭对话框不会撤销链接（界面不再显示，但链接在 30 分钟内仍可被兑换）。
  - **安装脚本**：下载 `subdeck-agent-<主机名>.sh`（含 token、基地址、版本与探测目标），在目标主机 `sudo bash <文件>` 安装、`sudo bash <文件> --uninstall` 卸载；无 bash 的 OpenWrt 可用卡片默认兼容命令或 `sh <文件>`。安装时仍访问 Subdeck 下载产物。文件含 token，请保存到仅本人可读位置（如 `chmod 600`），安装后删除并清理 shell 历史。
  - **离线安装包**：下载 `subdeck-agent-<主机名>-<版本>.tar.gz`，恰好包含 `install.sh`、`linux-amd64`、`linux-arm64`、`SHA256SUMS`；解压到仅本人或 root 可写的目录后 `sudo sh install.sh`，按 `uname -m` 自动选架构，只读取包内产物与清单校验，不请求 Subdeck 产物下载端点（仍会向基地址上报）；适用于无法下载产物但能访问上报端点的主机。仅 64 位 Linux。包内含 token，安装后删除包文件与解压目录中的 `install.sh`、清单与二进制。
  - **noexec 临时目录与权限**：安装脚本在二进制通过 SHA-256 后若发现临时目录不可执行（noexec，如群晖 `/tmp`），会自动在安装目录或 `/var/tmp`、`/dev/shm` 创建 root 私有可执行目录完成版本校验与安装，退出时清理；无法自动切换时输出「临时目录不可执行（noexec）」与 `TMPDIR=/可写卷` 重试指引并非零退出，不写采集器/配置/调度。正常目录与显式 `TMPDIR` 行为不变；SHA-256、HTTPS-only、失败非零与无半安装不变。非 root 且无 sudo 会提示需要 root 或 sudo 权限并非零退出。
  - **离线模式边界**：只有离线包生成的 `install.sh` 首部带显式离线包标记时才读取同目录产物；在线 `.sh` 与公开 `install.sh` 始终从 Subdeck 下载，即使同目录存在 `SHA256SUMS` 或同名二进制也不会本地安装。临时传输文件不要放在 `/tmp` 或他人可写目录。
  - 三种方式都随 token 轮换/主机删除失效；短链接路径需在反向代理与 CDN 关闭访问日志并禁止缓存，否则不得启用该功能。下载接口按 IP 限流（短链接 30 次/分、`.sh` 20 次/分、离线包 5 次/分），响应均为 `no-store`。短链接表只存 id 哈希，已用/过期行由每小时清理任务删除，最长约 1 小时残留。每次可匹配到链接行的合法 `GET /install/<id>`（成功、已用、过期或 token 轮换）写一条 `host.install_link.redeem` 操作日志：detail 仅 `{result}`（`success`/`used`/`expired`/`token_mismatch`），成功时 target_id 为主机 id，失败不记 host_id；不记链接 id/hash/token/IP/UA，保留 365 天；查不到（`not_found`）、限流 429、405 与格式非法 id 不写审计。
- **token 与删除**：token 只读展示，行内「轮换」或更多菜单「轮换 token」走同一确认流程；轮换后旧 token 立即失效，一次性短命令、已下载 `.sh` 与离线包同时失效，已安装采集器需重新执行安装命令（未重装前约 2 分钟内转为离线）。删除主机会同时删除其采样并使其 token 失效。非 HTTPS 访问时页面提示短命令与下载不可用、完整命令复制前需二次确认；安装脚本只接受 HTTPS 基地址，非 HTTPS 会显式拒绝并非零退出（不降级）。
- **采集器构建与产物**：`npm run build:agent` 固定下载并校验 Go 1.25.5，`CGO_ENABLED=0`，产出 `linux-amd64`、`linux-arm64`、`install.sh`、`SHA256SUMS` 四个公开文件与两个 `linux-amd64.sig`/`linux-arm64.sig` 签名文件（共 6 个，SHA256SUMS 仍只列 install.sh 与两个二进制），写入 `public/agent/<version>/`，不提交 git；生产镜像只从构建阶段复制，不含 Go。构建必须以仓库外 600 的 Ed25519 私钥（`AGENT_SIGNING_KEY` 文件路径 / BuildKit secret `agent_signing_key`）签名，缺少 key 或与采集器源码内置生产公钥不一致时构建失败，私钥不进镜像/日志/argv；`.sig` 只由服务端内部读取，不公开下载、不进入离线包或清单。版本化路径不可变，四件公开产物与清单可经根路径 `/api/v1/host/agent/<version>/...` 公开下载，清单使用标准 `sha256sum` 格式。可选设置 `HOST_AGENT_ASSET_DIR` 指向只读目录（如 `/data/agent-assets`），按 `<version>/` 子目录保留旧版本产物；查找顺序为先 `public/agent` 再该目录，两处都没有返回 404，旧版本长命令与卸载命令因此仍可下载；旧版本目录可只有 4 件（不参与自动升级）。
- **安装与卸载**：`sh install.sh` 安装，`sh install.sh --uninstall` 卸载；重复安装幂等（升级＝用新版本命令重装），只保留一套调度。下载的 `.sh` 直接执行安装/卸载；离线包解压后执行包内 `install.sh`，其首部带显式离线包标记，只读取包内产物与清单校验（不联网下载二进制），在线 `.sh` 与公开 `install.sh` 始终从 Subdeck 下载；共享同一卸载逻辑。系统矩阵：Debian 12/13、Ubuntu LTS、CentOS 7+/Stream（systemd timer/service）；OpenWrt 优先 procd、不可用时 cron（root 直接执行，不要求 sudo，无 bash 时用卡片默认兼容命令或 `sh` 执行 `.sh`）；群晖 DSM 7/6 使用 cron（`/tmp` 常为 noexec，由安装脚本自动改用私有可执行目录，必要时按输出用 `TMPDIR=/可写卷` 重试）。仅 64 位 Linux（x86_64 → linux-amd64、aarch64 → linux-arm64），32 位 ARM 与非 Linux 明确拒绝；需要 `sha256sum` 或 `openssl` 之一（离线模式不需要 curl/wget）；在线下载强制 HTTPS 并校验证书、禁止重定向，只支持 curl 或 GNU wget（busybox wget、uclient-fetch 能力不足时拒绝并提示安装 curl/GNU wget）；非 root 且无 sudo 时提示需要 root 或 sudo 权限并非零退出。首次试报 401（token 已轮换/主机已删除）会清理本次安装并提示重新生成；试报 400 保留调度并提示校正 NTP/系统时间；试报 429 输出「已跳过试报，定时任务将在下一周期重试」并保留调度，不再误报为网络/服务不可用；其他失败仍提示网络或服务暂不可用并保留调度。
- **采集器上报错误提示（2.9.1）**：非 2xx 输出一行 `report failed: HTTP <状态码> <分类>`，分类为 401 token 无效或已轮换、400 载荷无效或时钟偏差、409 采样时间戳重复或乱序、429 上报过于频繁（约 60 秒周期，稍后重试）、5xx 服务暂不可用、其他未预期响应；仅追加服务端 JSON 的 `error.message` → `error` → `message` 第一个字符串字段（去控制字符与零宽/方向控制字符等 Unicode Cf、压成单行、自身 token 替换为 `***`、最多 200 字符），不回显 HTML/完整响应体/URL。网络、超时、TLS、重定向统一输出 `report failed: network error`，可选细分 `：timeout`/`：connection`/`：tls`/`：redirect`，不打印 Go 原始错误。退出码保持 401→3、400→4、其余→2；请求、重试与上报周期不变。
- **采集器本地配置与清理**：手工维护 `/etc/subdeck-agent/config` 时必须是 root 所有的普通文件、权限严格 `0600`（拒绝符号链接、非 root 属主与过宽权限），`base` 仅接受 HTTPS；采集器主机 IP 优先取默认路由接口地址（虚拟网卡不作为首选），无默认路由时回退跳过常见虚拟接口前缀。卸载、安装失败或试报撤销会清理安装目录内 `subdeck-agent.prev` 与 `.prev-*` 临时文件（不跟随符号链接、不删无关文件、空目录才移除），正常自动升级成功仍保留一代 `subdeck-agent.prev` 供回退。
- **默认行为**：采集器默认每 60 秒上报一次；默认 ICMP 目标 `223.5.5.5`，每周期 3 包、单包超时 1 秒、总预算 ≤5 秒；延迟探测需要 root 或 `CAP_NET_RAW`，权限不足时延迟/丢包显示「—」，其他指标照常上报。旧采集器缺少延迟/虚拟化字段时同样显示「—」，重装后恢复。
- **上报端点**：`POST /api/v1/host/report` 只接受 `Authorization: Bearer hk_...`，请求体 ≤32 KiB；同一 token 15 秒内只接受一次，时间戳重复/乱序返回 409。端点仅写该主机的采样与最后状态，不提供远程执行。2.9.0 起请求可带可选 `upgrade_result{from,to,status,error}`（白名单/枚举/长度校验，非法整条忽略但仍 200），服务端只保留最近一条枚举/版本/服务端时间；成功响应可按主机开关附带可选 `upgrade`，既有 `ok`、状态码、鉴权、限流与 `no-store` 不变，旧采集器忽略新字段。

- **主机离线与恢复通知（4.5.0）**：曾有成功上报的主机连续超过 5 分钟没有成功上报时，向订阅「主机离线」的渠道发一次「主机离线」；恢复上报后发一次「主机恢复」。同一次离线期间只发一次；距上次离线通知不足 10 分钟再次离线视为抖动，不发离线也不发对应恢复；从未上报的待接入主机不告警；删除主机后不再产生通知并清理告警状态。卡片在线状态仍按 2 分钟窗口显示离线，通知判定窗口是 5 分钟，两者并存。正文只含名称、分组、状态、最后上报、判定窗口与本地时间，不含 token、IP 或目标地址。
- **主机资源告警（4.5.0）**：主机编辑对话框新增「资源告警」分区，开关按主机配置、默认关闭；CPU 使用率、内存使用率、磁盘使用率（1–100 整数 %，默认 90）与每核 1 分钟负载（0.1–100.0、最多 1 位小数，默认 2.0）、连续满足时长（1–60 分钟，默认 5）。开关关闭时字段不可编辑但保留上次值，保存仍会持久化这组值；开启时已超阈值从开启时刻重新计时，不追溯开启前样本。某指标连续满足时长后发一次「主机资源告警」，正文含指标、当前值、阈值、持续时间与时间；同一主机同一指标 60 分钟内最多一条；连续低于阈值静默解除、不发恢复事件；缺少 CPU 核心数时跳过负载，其余指标照常；主机离线后不再基于旧样本判定；只用最近 5 分钟成功上报样本，相邻样本缺口超过 90 秒视为不连续。

**服务监控（`#/monitor/services`）**

- **监控项**：类型三选一：HTTP（GET/HEAD、期望状态码 100–599、记录 HTTPS 证书）、TCP（只建立连接后关闭，不发送数据）、Ping（主机可达）；名称 1–32 且唯一，分组 0–20。探测间隔 60/120/300 秒，超时 1–60 秒，重试 0–5 次（一个周期 = 1 次初始 + 重试，只写一条心跳）；每项可单独开关通知与启停，最多 50 项。
- **响应断言（4.10.0）**：HTTP 类型可选配置响应体包含/不包含、JSON 路径存在/等值、响应头存在/包含与响应时间上限（100–60000 ms，须小于超时毫秒）；全部可选，留空保持旧行为（只按状态码判定、不读取正文）。保存时校验：关键字 1–200 字面量、JSON 路径只允许 `a.b[0].c` 形式（≤16 段、禁止 `__proto__`/`constructor`/`prototype`）、期望值只接受 JSON 标量、断言总长 ≤4 KiB；HEAD 不接受正文断言，类型改为 TCP/Ping 时清空断言。探测按状态码 → 响应时间 → 响应头 → 响应体 → JSON 固定顺序判定，首个失败即停；状态码不符不读正文，响应时间超限记 `slow` 且不读正文。只在配置正文断言时读取正文（请求 `Accept-Encoding: identity`），上限 256 KiB，超限立即断开并判 `body_too_large`；压缩/非 UTF-8 判 `body_undecodable`；不解压、不保存正文、通知不含断言值。断言值按普通配置明文保存，不要填写密钥或隐私内容；列表只显示断言数量，详情默认折叠显示值。
- **维护窗口（4.10.0）**：一次性窗口，范围全部服务/指定服务/分组，结束必须晚于开始且晚于当前、单窗 ≤30 天；开始含、结束不含。维护期内探测继续、心跳与可用率照常计入；抑制服务离线/恢复/证书提醒，不抑制主机、资源、聚合等其他事件。维护中进入离线只记待补发，结束后仍离线补发一次并注明「维护窗口已结束，服务仍离线」；维护中恢复静默置正常、结束后不补发恢复；维护前已发离线不重复。待补发仅在至少一个匹配渠道实际送达且无失败渠道后清除；全部失败或无可用渠道时保留待补发并记录失败/「将重试」，至少间隔 60 秒冷却后可在后续探测/对账重试；部分渠道成功时只补发失败渠道、不重复打扰已成功渠道；同一待补发在投递完成前的并发/下一 tick 不会重复派发；进入新的维护周期再次离线时，待补发重置已送达渠道与尝试时间，新周期结束对所有应通知渠道重新判定，同一维护周期内重复离线不重置冷却。多个窗口重叠时任一覆盖即处于维护，最后一个结束才解除；支持编辑、提前结束与删除（提前结束与删除均需标题确认）。维护不是暂停：暂停停止探测并从公开页隐藏，维护继续探测并显示「维护中」。编辑维护窗口/状态事件时，原关联监控已被删除的 ID 会被忽略并剔除，仍可保存其他字段；若原关联全部已删除，范围保持不可用且不自动扩大为全部服务/分组，重新选择现存监控后恢复；新提交不存在的监控 ID、新建/显式清空指定服务范围、分组不存在仍返回 422。
- **状态页事件（4.10.0）**：手动创建事件，状态调查中 → 已定位 → 监控中 → 已恢复，只允许向前与跳级，同状态可追加说明，已恢复为终态不可编辑；每事件最多 50 条更新，结束不被上限阻断。事件不发通知、不订阅渠道。公开页展示进行中事件与最近 30 天内已恢复事件（已恢复最多 20 条），标题与说明会公开并转义，不要填写地址、密钥或内部信息。
- **列表与详情**：状态为正常/离线/待检测/暂停/环境不支持；展示目标摘要（HTTP 只到 scheme+host+端口，TCP 为 host:port，Ping 为 host）、间隔、最后检查、最近 50 次心跳、24h/30d 可用率、响应时间与证书剩余天数。可用率按 `up / (up + down)` 滚动窗口计算，暂停与环境不支持不计入分母；证书 ≤30 天标警示；订阅「服务证书即将到期」后，证书剩余 ≤30/≤7/≤1 天各提醒一次（同一证书同一档不重复，续期后重新计档，首次观察已落入更紧档时只发当前档），正文只含名称、分组、类型、剩余天数、证书到期日、档位与时间。失败探测或成功但未取得证书时保留既有证书到期时间与提醒状态（不因偶发失败停摆）；探测成功取得新证书时更新；仅经确认的目标/类型变更会清空证书到期时间并清理该监控旧证书提醒状态，未确认的目标变更仍返回 409 且不改数据。行内展开显示 6 项指标、大心跳条、24 小时响应曲线（5 分钟桶）与最近心跳表，不新增独立路由。
- **暂停、编辑与删除**：暂停立即停止调度与通知并保留历史，恢复后状态回到待检测并在 5 秒内触发一次探测；删除需输入监控名称完全匹配，删除后心跳、可用率与状态页条目一并清理。
- **探测限制**：允许私网目标，但始终阻断云元数据、回环、link-local、未指定、组播与广播地址；保存、DNS 解析结果、每跳重定向与连接都复用同一判定，解析失败按阻断处理。HTTP 只允许 GET/HEAD、最多 5 跳、默认不读取响应正文（仅配置正文断言时读取，上限 256 KiB UTF-8 字节，超限立即断开并判 `body_too_large`，压缩/非 UTF-8 判 `body_undecodable`）、TLS 默认校验且不可关闭；TCP 只做 connect；Ping 使用系统 `ping`，能力检测失败时显示「环境不支持」，不判离线、不计可用率。调度约 5 秒 tick，全局在途探测周期 ≤10，每项同一时刻最多 1 个周期；慢探测不阻塞其他到期监控，超限项按到期/最近检查顺序顺延后续 tick 公平处理，停止调度后不再启动新周期，探测结果与通知语义不变。
- **通知**：新增「服务离线」「服务恢复」两类事件；只在状态变化时发送，同一状态不重复，两条通知至少间隔 60 秒，冷却结束后按最后状态补发；正文只含名称、分组、类型、状态、本地时间、响应时间或错误类型，不含目标、URL、IP、端口、header 或 token。既有渠道不会自动订阅，需在通知渠道中手动勾选；主机离线不触发服务通知（主机事件与服务事件相互独立）。证书到期提醒只使用探测已落库的证书到期时间，不新增 TLS 查询，也不发探测目标。编辑接口 `PUT /api/v1/monitors/:id` 的 `notifyEnabled` 只接受布尔 `true`/`false`（2.10.2 起）；字符串、数字、`null` 等非布尔值返回 400 且不写库，不传保持原值。`enabled` 在 `PUT`/`POST /api/v1/monitors` 同样只接受布尔 `true`/`false`（2.10.2 起）：`PUT` 非布尔 400 且不部分写入、不传保持；`POST` 非布尔 400 且不创建，缺省仍按启用。Web 表单一直发送布尔，无前端变化。
- **公开状态页**：在服务 tab 的「状态页设置」中启用、设置 token 保护与地址，可复制/打开、重置地址、轮换 token；默认关闭。关闭、slug 不存在或 token 错误统一 404 `no-store`。关闭后重新启用会重置 slug 并轮换已有 token，旧分享链接不复活。页面无应用壳、跟随系统深浅色，显示名称、分组、状态、24h/30d 可用率、最近 50 次心跳与最近检查；4.10.0 起追加进行中/已恢复事件与维护横幅、条目「维护中」标签（维护中的离线不计为异常），维护备注不公开；不显示目标、响应、HTTP 状态码、错误详情或证书；暂停/环境不支持不出现，待检测显示「检测中」。服务端对授权通过的页面缓存渲染结果 30 秒（客户端仍 `no-store`），公开页高频访问不会每次重扫 30 天心跳；事件/维护修改最多 30 秒后反映。404 正文与响应头、200 响应头与缓存语义与 4.9.0 逐字节一致。

**数据、备份与不兼容变更**

- 主机 token、服务目标/摘要、状态页 token 都加密保存；`secret.key` 缺失或与已保存密文不匹配时，列表摘要显示「无法解密」、查看完整目标/新建目标/状态页 token 写入返回 503（不静默改用新 key、不回显密文）。`subdeck.db` 与 `secret.key` 必须成对备份；主机采样只保留 24 小时，心跳保留 30 天。
- **通知开关列默认值**：`service_monitors.notify_enabled` 列仍为 `INTEGER NOT NULL DEFAULT 1`，2.10.2 决定不迁移。运行时唯一插入路径（`insertMonitorRow`）显式写 `0`/`1`：创建缺省 `false` 存 `0`，布尔 `true` 存 `1`；绕过 API 直接 `INSERT` 且省略该列会得到 `1`，当前无其他插入路径。SQLite 修改列默认值需重建表/迁移，风险大于收益，暂不接受；需要时另立 schema 任务（先备份 DB/`secret.key` 并可回滚）。
- 旧 `family_services` / `family_service_checks` 与 family settings 不迁入 3.0 baseline；历史数据仅保留在 2.10.2 备份中。
- 反向代理需放行 `POST /api/v1/host/report`、`GET/HEAD /api/v1/host/agent/<version>/*`、`GET /install/<id>`、`GET /api/v1/hosts/<id>/install-script`、`GET /api/v1/hosts/<id>/offline-package` 与 `/status/<slug>`（全部为站点根路径），并确认 `Authorization` 与 `X-Subdeck-Base` 请求头透传、请求体上限 ≥32 KiB；`/install/` 关闭访问日志，两个下载接口与 `/install/` 关闭缓存/缓冲，详见「反向代理 → 主机接入短链接与下载接口」。

### 9. 设置、改密与通知（2.6.6）

- **设置页**：不再显示「设置已迁移」提示条；「主题」「登录状态」「管理员账号与密码」保留面板标题，标题旁小字与面板说明已去掉。
- **改密**：填写新密码并保存时先弹确认框（说明修改密码后所有登录会话含当前会话立即失效），确认后才提交；取消不提交。只改管理员账号不弹确认。新密码与确认新密码的占位为「至少 6 个字符」，不足 6 个字符仍会被拦截。
- **通知渠道**：只支持 Webhook 与邮件（SMTP），Webhook 默认放行内网与本机地址；通知测试失败只显示服务端可读原因，不再提示「请开启允许内网」。「触发事件」共 20 项，按「来源与订阅」「AI、MCP 与 TVBox」「服务、主机与到期」「备份」四组展示；新建渠道默认只勾选原有 10 项，节点骤降、主机、证书、聚合、备份与资源内容变更事件需手动勾选。
- **通知策略与去重窗口**：设置 → 通知 → 通知策略的「去重窗口」为 1–60 分钟整数（默认 10 分钟），作用于通用事件（MCP 巡检失败/工具变更、书源/TVBox 体检失败等），按事件类型 + 事件对象 + 渠道分别计算，保存后对后续派发立即生效；失败/跳过不锁后续投递。专用限制不随此值变化：来源同步失败每资源 24 小时、订阅阈值每订阅 24 小时、AI 聚合批量报错每聚合/模型 30 分钟、订阅节点骤降按冷却小时，服务、主机、证书、聚合到期与资源变更等状态机保持各自规则。
- **Webhook 编辑与清除**：编辑页可显式清除已保存 URL 或鉴权头名称（确认框「清除保存的内容？」/「确认清除」，默认焦点取消）。清除 URL 后渠道保留但显示「未配置地址，无法发送」、禁用发送测试，重新填写合法 URL 保存后恢复；清空鉴权头名称时联动清空鉴权头值（头值字段禁用并提示「随鉴权头名称清除」）。保存提交 `clearUrl` / `clearHeaderName`，省略字段保持旧值。
- **通知记录页**：结果列显示中文「成功/失败/跳过/未知」（`sent` 与旧 `success` 均显示成功；空值显示跳过；未知值不显示英文原值），并展示实际耗时（`<1000ms` 为 `N ms`，`≥1000ms` 为 `N.N s`，0/空为 `—`）与尝试次数；空/加载/错误态、首屏 20 条、100 条上限与刷新语义保持不变。
- **事件与维护表单**：编辑时只展示当前现存监控、不再提交已删除监控 ID；部分缺失提示「N 个原关联监控不存在，保存时移除」，全部缺失提示「原关联监控全部不存在，范围不可用；可重选现有监控恢复，其他字段仍可保存」且不自动扩大范围；显式清空、新填不存在 ID 或分组不存在仍报错。监控列表首次加载中或失败时工具栏「事件与维护」禁用并提示原因。
- **聚合到期提醒（4.5.0）**：设置 → 通知 → 通知策略新增「聚合到期提醒」天数（1–60，默认 7 天，与去重窗口同一次保存）。启用且带到期时间的普通聚合与 MCP 聚合在剩余天数 ≤ 设置值时发一次「聚合即将到期」；到期扫描写入一次审计并发一次「聚合到期」：其他聚合自动停用，订阅聚合不自动停用并让公开链接返回到期占位节点；每条记录每个到期时间只发一次，手动停用不发；正文不含公开 slug。修改提前天数对已存在记录在下一轮扫描生效。
- **订阅访问密钥**：长度为 16–128 个字符；新建、重新生成或轮换后请先复制保存，保存后页面仅显示掩码、不回显明文；丢失只能重新生成并保存。订阅编辑页与聚合订阅 Sheet 共用同一套表单与提示；不再提供一次性订阅链接面板或未复制离开确认。
- **「全部」页地址列**：AI 模型行显示主机名加路径，不带接口地址中的查询参数；未填写地址显示「未填写接口地址」。

#### 9.1 访问令牌（4.7.0）

脚本、CLI、CI 与外部自动化可在「设置 → 访问令牌」创建个人访问令牌（PAT），用请求头 `Authorization: Bearer pat_...` 调用管理 API，不必复制浏览器 Cookie。浏览器登录、CSRF 与公开端点不受影响。

- **格式与明文**：令牌固定 `pat_` + 48 位 base62（总长 52），服务端随机生成，不接受自定义值。完整令牌只在创建成功弹窗显示一次；列表固定显示 `pat_****`，不显示末四位或任何片段。丢失或未复制只能吊销后新建。
- **权限**：只读只允许 GET/HEAD 查询（AI 成本 CSV 导出除外：只读 PAT 403，读写 PAT 与浏览器会话可用）；读写可执行常规管理写操作。只读不能下载主机安装脚本、离线包或安装链接。所有 PAT（含读写）都不能访问：数据备份导出、所有密钥查看（AI Key、资源 AI Key、主机 token、监控目标、状态页 token）、所有 Token/访问密钥的创建/轮换/删除（MCP、主机、聚合、状态页、PAT 本身）、主机安装脚本/离线包/安装链接/安装命令、整包配置明文下载、含现有访问密钥/订阅令牌的受保护链接、MCP 明文导出、订阅访问令牌写入、会携带已存凭据出站的测试/体检接口（AI/资源密钥/通知渠道/MCP check 与 test-call/书源体检）、MCP 服务器/聚合的创建、更新、删除（含成员）与 tools 开关读取/刷新、修改管理员账号或密码、两步验证与令牌管理；这些操作只能用浏览器登录。
- **有效期与上限**：创建时默认永不过期，也可设置 1–365 天；到期后请求一律 401，创建后不能修改期限。最多 50 枚未吊销令牌（含已过期），第 51 枚会被拒绝；已过期令牌仍占名额，可在列表中吊销释放。
- **名称**：必填，去掉首尾空格后 1–40 个字符，不能包含控制字符；未吊销名称不区分大小写唯一（含已过期），已吊销名称可复用。
- **吊销**：行内「吊销」二次确认后立即生效，下一次请求 401；已吊销记录保留但不可恢复；并发/重复吊销保持幂等。
- **认证口径**：受保护 `/api/v1` 只要出现 `Authorization` 头就按 PAT 认证；只接受 `Authorization: Bearer pat_...`，查询参数、Cookie、`X-API-Key` 都不作为 PAT。无效、过期、吊销或格式错误统一 401，即使同时带有效 Cookie 也不回落。PAT 请求不解析、不创建、不刷新登录会话，也不设置 Cookie。
- **CSRF/Origin**：PAT 写请求不需要 `x-csrf-token`，但仍校验 Origin/Sec-Fetch-Site；无 Origin 的 CLI/CI 可用，跨域或 `Origin: null` 的浏览器请求 403。Cookie 写请求的 CSRF/Origin 规则完全不变。
- **审计与最后使用**：创建/吊销/越权拒绝写 `pat.create`/`pat.revoke`/`pat.write_denied` 审计；拒绝审计按「令牌 + 方法 + 去 query 路径 + 原因」60 秒窗口节流只保留首条；经 PAT 的业务写保留原动作并标记「经访问令牌」、令牌名称。审计不含明文、哈希、掩码、请求体或 Authorization。最后使用按分钟粒度更新，401 与 429 不更新。读取操作不逐条写审计。
- **限流**：PAT 专属固定 60 秒窗口（进程内，重启清零）：每令牌 600 次、每 IP 1200 次、认证失败每 IP 30 次（失败次数满后同 IP 的有效 PAT 也会 429）；超限返回 429 与 `Retry-After`，Cookie 会话不受影响。与既有路由级限流叠加，谁先触发谁返回 429。
- **回退**：回退 4.6.0 必须同时恢复发布前 `subdeck.db` 与 `secret.key`；仅换镜像面对 4.7.0 已迁移库会因未知迁移版本 `MIGRATION_FILE_MISSING` 拒绝启动。回退后 PAT 表不存在，升级后创建的令牌随备份丢失，需要重建。

## 反向代理

生产环境建议放在 Nginx / Caddy 之后并启用 HTTPS。应用本身只监听 HTTP。

Nginx 示例：

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name subdeck.example.com;

    ssl_certificate     /etc/letsencrypt/live/subdeck.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/subdeck.example.com/privkey.pem;

    # 普通导入限制 8 MiB、AI 网关限制 32 MiB；这里按较大值放宽，
    # 便于应用返回统一的 JSON 错误。
    client_max_body_size 34m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";

        # AI 网关的 SSE 流式输出：关闭缓冲并放宽读取超时。
        proxy_buffering off;
        proxy_read_timeout 300s;

        # 应用本身不启用压缩；静态资源（JS/CSS/JSON）由反代压缩后再下发。
        gzip on;
        gzip_vary on;
        gzip_min_length 1024;
        gzip_types text/plain text/css application/javascript application/json application/xml image/svg+xml;
    }
}
```

登录页、工作台与代理订阅管理共用一个域名和一个端口，只需配置上面的 `location /`。同样的站点也可以通过独立子域名访问，此时如需跨子域名共享登录状态，设置：

```bash
COOKIE_DOMAIN=.example.com
```

并为该子域名添加一个指向 `127.0.0.1:8787` 的 TLS server。两个站点必须使用同一协议（都启用 HTTPS），否则会话 Cookie 不会被发送。

- `X-Forwarded-Proto: https` 会让登录 Cookie 自动带上 `Secure`。
- 应用不再内置压缩（4.1 起移除 `@fastify/compress`）。直接访问 `8787` 时静态资源以原始大小传输；生产部署请按上面的示例在反向代理开启 `gzip`（或 `gzip_static`），否则首屏 JS/CSS 会明显变慢。
- 默认不信任 `X-Forwarded-For`。使用上面的 nginx 配置时，在 `.env` 中设置 `TRUST_PROXY=127.0.0.1,::1`，登录限速、审计日志和访问日志才会记录真实客户端 IP；应用仍应确保 `8787` 端口只对反向代理开放，不要直接暴露到公网。
- `TRUST_PROXY` 支持 IP、CIDR 和主机名（Docker 容器名、`router.example.com` 等）。主机名在启动时解析，之后每 30 秒刷新；容器重建换 IP 后无需改配置。解析失败期间不信任该主机名，避免继续信任可能已分配给其他容器的旧地址。
- 多级反向代理（例如 CDN → 路由器端口转发/代理 → nginx → Sub-Deck）要把 nginx 和它上游的代理地址都列进 `TRUST_PROXY`，否则最靠近 Sub-Deck 的代理地址会被当成客户端。优先写可解析的主机名而不是固定 IP，例如 `TRUST_PROXY=nginx,router.example.com`。
- 如果希望连 nginx 的地址也不写死，可以让 nginx 通过 Unix socket 访问 Sub-Deck（见下节）。此时只有 socket 上的请求会解析 `X-Forwarded-For`；nginx 或其他容器直接走 TCP 调用 Sub-Deck 时仍记录其 socket 地址，不会因为来源是内网就采信其 XFF。
- 如果 Sub-Deck 运行在 Docker 中、nginx 在宿主机反向代理到映射端口，容器看到的直连地址通常是 Docker 网桥网关地址（以 `docker network inspect bridge` 的 Gateway 为准），不是 `127.0.0.1`。请把 `TRUST_PROXY` 设为实际代理地址或主机名，或让 nginx 与容器共享主机网络；否则日志会记录网关地址而不是真实客户端 IP。
- 部署后到「设置 → 公开地址」填写 `https://subdeck.example.com`，生成的配置片段和复制链接都会使用该域名。
- 支持子路径反向代理，但需要构建时指定前端基路径，并让反向代理剥离前缀。示例（应用仍监听 `127.0.0.1:8787` 根路径）：

  ```nginx
  location = /subdeck { return 301 /subdeck/; }
  location /subdeck/ {
      proxy_pass http://127.0.0.1:8787/;   # 末尾 /：把 /subdeck/xxx 重写为 /xxx
      proxy_set_header X-Forwarded-Prefix /subdeck;
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-Proto $scheme;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header Connection "";
      proxy_buffering off;
      proxy_read_timeout 300s;
  }
  ```

  构建前端时设置 `VITE_BASE_PATH=/subdeck/`（源码构建：`VITE_BASE_PATH=/subdeck/ npm run build:web`；Docker：`docker build --build-arg VITE_BASE_PATH=/subdeck/ ...`），否则 HTML 与静态资源仍指向根路径。`X-Forwarded-Prefix` 需来自 `TRUST_PROXY` 中的可信代理，才会用于生成带 `/subdeck` 的公开链接；也可在「设置 → 公开地址」直接填写 `https://subdeck.example.com/subdeck`。登录 Cookie 的 `Path` 固定为 `/`，同一域名下的其他应用会共享该 Cookie 名；需要隔离时请使用独立子域名。健康检查与公开链接在子路径下分别是 `/subdeck/health`、`/subdeck/sub/...`。

### 主机接入短链接与下载接口（2.8.1）

一次性短链接 `/install/<id>` 的 id 与两个下载接口的响应含主机凭据，反向代理与 CDN 必须按路径关闭访问日志、禁止缓存；下载接口还必须关闭响应缓冲并放宽超时，避免含 token 的响应落反代临时文件或截断。

```nginx
# 只提供根路径；不要把 /install 改写成重定向或补尾斜杠。
location ~ ^/install(?:/|$) {
    access_log off;
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_buffering off;
}

# .sh 与离线包：no-store 由应用返回；反代不得缓存，且离线包为 chunked 流式响应。
location ~ ^/api/v1/hosts/\d+/(install-script|offline-package)$ {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;
}
```

- 站点不得启用 `proxy_cache`；外层 CDN/ESA 若无法按路径绕过缓存或日志，`/install/<id>` 与两个下载接口不得经过该 CDN。
- `X-Subdeck-Base` 必须透传（下载接口据此生成基地址），缺失或为 HTTP 时应用返回 400。
- 上线后用假 id 请求 `/install/FAKE-<随机>`，确认 access log 不出现该值；`error_log` 在上游错误时可能记录请求行，需同口径检查或接受残余风险。
- 限流按客户端 IP 计数：确认 `TRUST_PROXY`/`PROXY_SOCKET`/`PROXY_SECRET` 让应用解析真实 IP，否则所有请求共享同一个 30/20/5 次每分钟的桶。

### Docker + Unix socket（来源 IP 更可靠）

nginx 与 Sub-Deck 共享一个目录，nginx 通过 socket 转发。socket 连接本身证明请求来自反向代理，因此不需要把 nginx 的 IP 写进 `TRUST_PROXY`；其他容器、以及 nginx 自己走 TCP 直连时，都不会因其内网地址而获得 XFF 信任。

compose 节选：

```yaml
services:
  sub-deck:
    environment:
      # 只信任上游路由器，用于从 XFF 中跳过它这一跳；不要写 nginx。
      TRUST_PROXY: router.example.com
      PROXY_SOCKET: /run/subdeck-proxy/subdeck.sock
    volumes:
      - ./data:/data
      - ./proxy:/run/subdeck-proxy

  nginx:
    volumes:
      - ./proxy:/run/subdeck-proxy
      - ./nginx/conf.d:/etc/nginx/conf.d:ro
```

nginx：

```nginx
upstream subdeck_proxy {
    server unix:/run/subdeck-proxy/subdeck.sock;
}

server {
    # ... 证书与 server_name 同上
    location / {
        proxy_pass http://subdeck_proxy;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

- 容器入口会创建 socket 目录并交给 `node` 用户，socket 权限为 `0666`，nginx worker 以其他用户运行也能连接；宿主机上的共享目录不要设置为 `0700`。
- nginx 与 Sub-Deck 分属不同 compose 项目时，两边要挂载同一个宿主机绝对路径（例如 `/srv/subdeck/proxy`），不能用各自项目下的相对路径 `./proxy`。
- 仍保留 TCP 端口供健康检查、本机运维和确实需要直连的容器使用。这些请求不会解析 `X-Forwarded-For`，日志记录的是真实 socket 对端地址。
- 如果上游代理的地址也会变化，同样用可解析的主机名；解析结果每 30 秒刷新。

### Docker + 共享密钥请求头（不共享目录）

如果 nginx 与 Sub-Deck 分属不同主机、不同 compose 项目，或不希望共享宿主机目录，可以用共享密钥标识“请求确实经过 nginx”。nginx 在每个代理请求上写入 `X-Subdeck-Proxy-Token`，Sub-Deck 校验通过后才解析 `X-Forwarded-For`；密钥错误或缺失时按 TCP 直连处理，仍记录 socket 对端地址。这与 Unix socket 的安全性大致相当，但不需要挂载共享目录。

compose 节选：

```yaml
services:
  sub-deck:
    environment:
      # 只信任上游路由器，用于从 XFF 中跳过它这一跳；不要写 nginx。
      TRUST_PROXY: router.example.com
      # 与 nginx 中的值保持一致；示例写法，请通过 .env 或密钥管理工具注入。
      PROXY_SECRET: ${PROXY_SECRET}
```

nginx：

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    # 覆盖客户端自带的同名头；值必须与 PROXY_SECRET 完全一致。
    proxy_set_header X-Subdeck-Proxy-Token "请替换为同一个随机密钥";
    proxy_set_header Connection "";

    proxy_buffering off;
    proxy_read_timeout 300s;
}
```

- 用 `openssl rand -hex 32` 生成密钥，不要使用示例值或短密码。
- 每个需要解析来源 IP 的 `location` 都要加 `proxy_set_header`；例如 `/ai/` 与 `/` 分开配置时两处都要加。
- 该请求头只用于来源 IP 解析，不会写入访问日志，也不会转发给 AI 上游。
- `8787` 仍应只对 nginx 所在网络开放，不要直接暴露到公网。密钥经内网 TCP 传输；网络本身不可信时，优先使用 Unix socket 或让 nginx 与 Sub-Deck 走 TLS。
- 轮换密钥时同时修改 nginx 与 Sub-Deck，再重载/重建两边；只改一边会导致来源 IP 回退为 nginx 地址。

## 数据、备份与恢复

所有数据都在数据目录（Docker 为挂载的 `./data`）：

| 文件 | 内容 |
| --- | --- |
| `subdeck.db` | 资源、七种聚合配置、资源版本历史与整包配置版本、TVBox 多仓缓存、设置、密码哈希、加密后的 AI 助手 Key / AI 模型上游 Key / 通知渠道配置，以及订阅体检、书源体检、TVBox 体检、主机与服务监控、MCP 配置、AI 用量计数、节假日缓存、批次历史与通知发送记录 |
| `secret.key` | 用于解密 AI 助手 Key、AI 模型上游 Key、通知渠道配置、资源版本 payload、整包配置版本、主机 token、服务监控目标/摘要、服务状态页 token 与 MCP 配置的密钥 |
| `admin-password.txt` | 旧版本首次生成的密码文件；新版本不再生成，修改密码后自动删除 |
| `substore/` | 内置订阅引擎的数据：订阅、聚合使用的内部组合、脚本等（Docker 中映射到 `./substore-data`） |
| `victoriametrics/` | 内置 VictoriaMetrics 的时序数据（Docker 默认 `/data/victoriametrics`；`VM_ENABLED=0` 时不创建、不读写） |

订阅引擎的数据保存在 `DATA_DIR/substore`，与 Sub-Deck 数据库相互独立；Compose 将其额外映射到 `./substore-data`，沿用旧 Sub-Store 数据目录时原有订阅可以直接读取。订阅聚合会在引擎内自动维护以 `__subdeck_agg_` 开头的隐藏内部组合，仅供 Sub-Deck 生成公开链接使用，不会出现在资源配置页面。

数据目录与 SQLite 文件可在 Windows 与 Linux 之间直接迁移：停止服务后整体复制数据目录即可，`secret.key` 必须与 `subdeck.db` 一起复制。

#### SQLite 存储模式（WAL + FULL）

- 服务对 `subdeck.db` 使用 `journal_mode=WAL` + `synchronous=FULL`（不使用会丢失已提交事务的 `NORMAL`）；运行期数据目录会出现 `subdeck.db-wal` 与 `subdeck.db-shm`，它们与 `subdeck.db` 同属数据目录且权限收紧为 0600。停止服务（最后连接关闭）会 checkpoint 并移除伴随文件。
- 数据目录必须位于本地文件系统/本地 Docker 卷（类型与 `subdeck.db` 一致，`DATA_DIR` 0700）。**WAL 不支持 NFS、SMB/CIFS 等共享或网络文件系统**；不要放在网络挂载上运行。
- 在线备份统一使用 `db-backup`（`VACUUM INTO` 一致性快照）或自动备份，包内包含单个 `subdeck.db` 快照（不含 `-wal`/`-shm`）；不要直接复制运行中的 `subdeck.db` 作为备份。冷备份或恢复前先停止服务，恢复后不要保留旧库的 `-wal`/`-shm`/`-journal`（`db-restore.js --force` 会清理，并在失败时回滚到恢复前状态）。
- 回退到 `DELETE` 模式：停止服务后对目标库执行 checkpoint 并切换模式，确认目录下无 `-wal`/`-shm`（例如 `node --input-type=module -e "import { Database } from 'node:sqlite'; const db = new Database(process.argv[1]); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); console.log(db.prepare('PRAGMA journal_mode=DELETE').get()); db.close();" /绝对路径/DATA_DIR/subdeck.db`）；如需持续以 `DELETE` 运行，启动服务时设置环境变量 `SUB_DECK_SQLITE_JOURNAL_MODE=delete`（默认 `wal`，仍为 `synchronous=FULL`）。切换后数据、密文与 `db-backup`/`db-restore`/`db-migrate` CLI 均保持可用。

也可以在「设置 → 服务与集成 → 数据备份」下载在线快照：生成 `tar.gz`（含 `subdeck.db`、`secret.key`、`manifest.json` 与 `SHA256SUMS`），需勾选确认，每 IP 每 5 分钟最多 2 次，并写入备份下载操作日志。在线导出、自动备份与恢复说明统一提示：包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/。完整冷备与恢复步骤见部署文档「数据、备份与恢复」；恢复前先停止服务（下方「完整冷备与恢复」给出可执行步骤）。

#### 自动备份与异地副本（4.8.0）

「设置 → 服务与集成 → 自动备份与异地副本」可开启每日自动备份（默认关闭，默认 03:00，按服务器本地时区解释；容器可用 `TZ` 调整）。每次生成一个单文件包并写入本地目录（默认 `DATA_DIR/backups`，也可配置为其他绝对路径，目录按 0700 创建、包为 0600）：

- 包内包含 `subdeck.db`（`VACUUM INTO` 在线一致快照）、`secret.key`、`manifest.json` 与 `SHA256SUMS`；不含 `substore/`、`victoriametrics/`、`mcp-work/`、`mcp-home/`、备份目录自身或外部采集器产物。恢复后订阅引擎与长期指标不随之恢复，完整冷备与恢复步骤见下方「完整冷备与恢复」。
- 文件名形如 `subdeck-backup-YYYYMMDDTHHMMSSZ-<随机>.tar.gz`，使用 UTC 时间；同一秒重复执行不会覆盖已有文件。本地保留 1–30 份（默认 7），先成功发布新包再删除最旧的本功能文件；只删除匹配前缀与扩展名的普通文件，不删除目录、符号链接、`backup-*`、`web-export-*` 或其他文件。删除失败保留多余文件并在通知/最近记录中提示「清理未完成」。
- 手动「立即备份」与定时共用同一保留集合，不受自动备份开关限制；运行中再次触发返回 409，手动触发限 3 次/10 分钟。
- 加密默认关闭。开启后口令只从环境变量 `BACKUP_PASSPHRASE` 读取（页面不收集、不保存）；包为单个 `.tar.gz.enc`（AES-256-GCM + scrypt，每包新 salt/nonce）。口令丢失即无法恢复，旧包不会重新加密；关闭加密只影响之后生成的包。未加密包包含 `secret.key` 与管理员密码哈希，拿到包即可解密全部已保存凭据，请只在可信位置保存。
- 异地副本本期只支持 WebDAV（HTTPS + Basic Auth）。地址必须指向已存在的目录，不自动创建；只接受公网 HTTPS，环回、私网、链路本地、CGNAT、云元数据与 `.local/.internal/.lan` 等内部地址会被拒绝，重定向逐跳复检且不跨源。用户名/密码用 `secret.key` 加密存储，接口只返回是否已配置；没有「测试连接」按钮，保存后用「立即备份」验证。关闭异地副本或修改地址不会迁移/删除旧目录中的文件。
- 通知：新增「备份成功」「备份失败」事件，默认不订阅，需到「通知」分区手动勾选；失败通知 6 小时内只发一次。通知内容不含 URL、用户名、口令、绝对路径或响应体。
- 管理端不提供自动备份文件的浏览、下载、删除、重命名、恢复或解密；自动备份文件只能从本地/远程存储取回（上方「设置 → 服务与集成 → 数据备份」的在线快照为单次手动导出）。恢复步骤：停止服务 → 取回备份包 → 加密包用离线 CLI 解密/校验 → `dist/scripts/db-restore.js` → 启动检查。解密 CLI 口令只从 `BACKUP_PASSPHRASE` 环境变量或 TTY 终端隐藏输入读取，不接受命令行参数，失败时不留下明文：

```bash
# 口令只从当前 shell 环境读取或由 CLI 在 TTY 隐藏输入；不要把口令写进命令参数或 shell 历史
read -r -s BACKUP_PASSPHRASE; export BACKUP_PASSPHRASE
node dist/scripts/backup-decrypt.js <绝对路径/备份包.tar.gz.enc> <绝对路径/新建空目录>
node dist/scripts/db-restore.js --backup <绝对路径/新建空目录> --data-dir <绝对路径/DATA_DIR> --force
```

`backup-decrypt.js` 的输出目录须不存在，或为空目录/仅含本工具上次中断残留的临时文件；`db-restore.js` 的 `--backup` 与 `--data-dir` 必须都是绝对路径且目标数据目录须已存在，目标数据目录非空时默认拒绝（退出码 2），需显式 `--force`（先创建 `backups/pre-restore-*` 备份、清理陈旧 `-wal`/`-shm`/`-journal` 后原子替换），空目录可省略 `--force`；`/data` 与仓库内 `data/` 默认禁止；`--allow-data-root` 仅解除容器标准数据根 `/data` 的限制（仓库 `data/`、系统目录与文件系统根仍拒绝），容器内恢复 `/data` 时以 `node` 用户并加 `--allow-data-root`。解密 CLI 会先验证 GCM 认证、包结构、`SHA256SUMS`、数据库完整性与 DB/key 配对，再写出 `subdeck.db`、`secret.key`、`manifest.json`、`SHA256SUMS`（0600）。错误口令、篡改、缺文件或输出目录已存在且非上次中断残留的临时文件都会失败且不留半成品。未加密包无需解密，校验 `SHA256SUMS` 后可直接用 `db-restore.js` 恢复。换过口令的旧包必须使用当时的旧口令；丢失口令没有找回或后门。

> 回退旧版本不能只换镜像：3.0 起的数据库迁移逐版登记在 `schema_migrations`，旧镜像遇到更高的未知迁移版本会拒绝启动；回退前必须停止服务，并用同一备份点的 `subdeck.db` 与 `secret.key` 成对恢复（`db-restore.js --force`，同时恢复数据库与密钥），自动备份配置与最近结果随数据库恢复；仅替换镜像不足以回滚。

#### 完整冷备与恢复

在线导出与自动备份的包内包含 `subdeck.db`、`secret.key`、`manifest.json` 与 `SHA256SUMS`，不含 `substore/` 与 `victoriametrics/`（统一提示：包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/）。需要连同订阅引擎数据与长期监控指标一起恢复时，按以下步骤执行完整冷备/恢复：

1. **完整冷备**：停止服务后复制整个数据目录 `./data`（含 `subdeck.db`、`secret.key` 与 `victoriametrics/`）以及 `./substore-data`（含 `substore/`）；保持 `data` 目录 0700、`subdeck.db`/`secret.key` 0600，不要只复制运行中的 `subdeck.db`。

```bash
docker compose stop
STAMP=$(date +%F-%H%M%S)
mkdir -p backups
cp -a data "backups/subdeck-$STAMP"
cp -a substore-data "backups/substore-$STAMP"
docker compose start
```

> `victoriametrics/` 位于 `data/` 下、`substore/` 位于 `substore-data/` 下；备份清单必须包含 `subdeck.db`、`secret.key` 与 `victoriametrics/` 以及 `substore/`。容器运行中直接 `tar`/复制 `/data` 时，VictoriaMetrics 的 `victoriametrics/` 可能处于不一致状态，恢复后可能无法读取或丢失最近数据；最稳的是上面的停容器冷备份。旧镜像回滚时忽略该目录，不要手工删除。

2. **完整恢复**：停止服务后把备份的 `data` 内容与 `substore-data` 内容分别放回 `./data` 与 `./substore-data`（保持 `subdeck.db` 与 `secret.key` 成对、数据目录 0700、文件 0600），启动服务后检查公开链接、密钥、监控与 VM 长期历史。`secret.key` 必须与数据库一起备份，否则已保存的 AI 助手 Key、AI 模型上游 Key、通知渠道配置、资源版本 payload、整包配置版本、主机 token、服务监控目标/摘要、服务状态页 token 与 MCP 配置都无法解密（可在「AI 设置」、AI 模型资源、通知渠道、监控页或 MCP 页面重新填写；历史版本内容无法恢复）。

```bash
docker compose stop
# 先校验备份完整：关键文件齐全；若备份含 manifest.json/SHA256SUMS，先校验哈希
test -f "backups/subdeck-$STAMP/subdeck.db" && test -f "backups/subdeck-$STAMP/secret.key"
if [ -f "backups/subdeck-$STAMP/SHA256SUMS" ]; then
  (cd "backups/subdeck-$STAMP" && sha256sum -c SHA256SUMS)
fi
# 用重命名保留旧目录（不要直接 rm -rf）；确认恢复成功后再手动清理旧目录
mv data "data.bak-$STAMP"
mv substore-data "substore-data.bak-$STAMP"
cp -a "backups/subdeck-$STAMP" data
cp -a "backups/substore-$STAMP" substore-data
docker compose start
# 检查服务、公开链接、密钥与长期历史正常后，再删除 data.bak-$STAMP 与 substore-data.bak-$STAMP
```

> `SUB_DECK_SQLITE_JOURNAL_MODE` 必须与服务启动配置一致：恢复、迁移、备份 CLI 与服务使用同一值（默认 `wal`；回退 `delete` 时请同时设置 `delete`）。默认 `wal` 下对仍为 DELETE 的库执行 `db-backup` 会把源连接切到 WAL；如需保持 DELETE，服务与 CLI 都需设置 `SUB_DECK_SQLITE_JOURNAL_MODE=delete`。

在线快照/自动备份包恢复（`db-restore.js --force`）只恢复数据库与密钥，不含 `substore/` 与 `victoriametrics/`，恢复后订阅引擎与长期指标不随之恢复；需要两者时使用上面的完整冷备。

资源版本历史保存在 `subdeck.db` 的 `resource_versions` 表中；整包配置的版本快照保存在 `aggregate_versions` 表中。资源导出只包含当前内容，不包含版本历史；需要保留可回滚的历史时请备份整个 `data/`（含 `secret.key`）。版本清理只删除超出保留策略的记录，不影响当前资源与公开链接；整包配置默认保留 50 个版本 / 180 天，可在设置页调整。保存新的保留数量或天数后会立即清理一次旧版本（每个资源与聚合至少保留最新 1 个）；清理失败不影响保存生效，界面会显示告警并可「重试清理」或等下次定时清理。

数据库还保存以下数据，均不需要单独备份文件：`holiday_cache` / `holiday_fetch_state`（节假日缓存与拉取状态，按年覆盖 4 年窗口）、`tvbox_check_runs` / `tvbox_checks` / `tvbox_live_channels`（TVBox 体检批次、结果与 24 小时频道缓存，批次保留 200 次 / 90 天）、`ai_upstream_keys`（上游 key 密文与掩码）、`ai_usage_counters`（日 / 月用量，保留 13 个月）、`aggregate_versions`（整包配置版本）、`mcp_servers`（MCP 配置密文）。

书源体检结果保存在 `subdeck.db` 的 `book_source_checks`（单书源结果，默认保留单书源最近 10 次，90 天前仅保留最新 1 条，180 天前删除）与 `book_source_check_runs`（批次摘要，保留最近 50 批 / 180 天）中，不需要单独备份文件。迁移和启动清理均幂等；进程重启会把未完成批次标记为「中断」，不会续跑。

监控数据同样保存在 `subdeck.db`：`hosts` / `host_samples`（主机与原始采样，采样保留 24 小时）、`service_monitors` / `service_heartbeats`（服务监控与心跳，心跳保留 30 天）、`monitor_maintenance_windows` / `monitor_maintenance_notify_state`（维护窗口与待补发状态）、`status_page_events` / `status_page_event_updates`（状态页事件与时间线）、`resource_change_notify_state`（资源变更摘要冷却），以及 `monitor_status_page_*` 设置键与 `resource_change_cooldown_hours`。主机 token、服务目标/摘要与状态页 token 均依赖 `secret.key`，备份必须与 DB 成对；删除主机会级联删除采样，删除监控项会级联删除心跳。

## 密码找回

如果忘记密码，在 `.env` 或 `docker-compose.yml` 中设置 `ADMIN_PASSWORD`，重启容器：

```bash
docker compose up -d
```

使用该密码登录，到「设置 → 管理员账号与密码」改成新密码，然后从 `.env` 中移除 `ADMIN_PASSWORD` 并再次 `docker compose up -d`。移除后重启不会覆盖新密码。管理员账号默认为 `admin`（首次部署自定义的账号会继续保留），也可以在同一面板中修改。

## 安全建议

- 使用 HTTPS，并只通过反向代理访问面板。
- 首次部署后尽快在初始化页面设置强密码；初始化完成前不要让实例长期暴露在公网。
- 公开聚合族（`/sub`、`/profile`、`/rules`、`/tvbox`、`/booksource`、`/opml`、`/raw`）按客户端 IP 每族每分钟 120 次限流，超出返回 429 与 `Retry-After`；客户端定时拉取远低于该频率。访问密钥新设置或轮换时最短 16 位，已有更短密钥继续有效。
- 对包含敏感信息的公开资源或聚合开启访问密钥；订阅 token 与 AI 网关 token 可能出现在 URL 与日志中，优先使用请求头。AI 聚合强制启用访问密钥，客户端可使用 `x-api-key`、`Authorization: Bearer` 或 `X-Access-Token`；4.6.0 起可为每个客户端签发独立密钥并单独停用/轮换，密钥值只在创建/轮换时显示一次，之后只显示掩码。
- 内置转换核心只监听 `127.0.0.1`，不发布额外端口；对外只暴露经过 Sub-Deck 登录校验的 `8787` 端口。
- 订阅聚合的公开链接会包含节点信息，未启用 token 时任何知道链接的人都能读取。
- AI 网关地址必须同时提供聚合访问密钥；密钥泄漏意味着他人可以消耗所勾选模型的上游额度。1.30.0 起可选的日 / 月预算、软 / 硬限额与上游多 key 默认关闭，只有管理员显式配置后才生效；入站鉴权、聚合 token 与公开接口不变。未配置预算时没有按调用方限速或额度控制；4.6.0 起可另外为每枚 AI 聚合密钥配置 RPM/TPM/并发（默认关闭），两者可同时使用，预算优先。请妥善保管访问密钥并定期更换。
- AI 模型的上游密钥使用 AES-256-GCM 加密保存；资源列表和常规详情只返回是否存在启用密钥，密钥列表只返回掩码。编辑页不回显已保存的密钥，只能编辑/启停/删除/排序；服务端保留需管理员登录的 `POST /api/v1/settings/secrets/ai-key/reveal`，管理端不再调用；公开链接与网关不会返回密钥。拥有数据目录读取权限的人仍可解密，请限制目录权限。
- 每次访问 AI 上游都会重新校验地址：AI 上游恒允许本机/局域网（不再有开关），仍只接受 http(s) 且禁止地址包含账号密码。上游请求不会自动跟随重定向，避免密钥被转发到其他地址。
- 网关只记录通用错误信息，不会把上游 API Key、请求体、提示词或带鉴权的完整上游 URL 写入日志；反向代理与上游服务商仍可能记录请求，请按其隐私政策使用。
- 第三方链接导入与自动更新只由登录用户配置，服务端拉取时会阻止本机与内网地址；不要将导入接口开放给不可信用户。
- 订阅体检只获取响应头，不保存完整订阅 URL，只落库 host、状态、TTFB、流量字段与配置摘要；探测同样默认阻止本机 / 内网，重定向逐跳复检。
- 书源体检同样默认阻止本机 / RFC1918 / link-local / CGNAT 地址，逐跳校验重定向；请求只带 User-Agent，不转发书源 Cookie / Authorization / 其他 header，不执行 JS。结果、日志与接口只保存 host、原因码、状态与耗时，不保存完整 URL、查询参数或正文；通知正文只含数量与合集名，不含书源地址。
- 通知渠道配置整体 AES-256-GCM 加密，接口和页面只显示掩码：Webhook URL 与鉴权头值、SMTP 密码不返回明文；邮件用户名与收件地址按配置回显。通知正文只包含资源 / 订阅名称、host 与错误类别，不含完整 URL、token 或订阅内容；AI 网关批量报错只含聚合 / 模型名、窗口、失败次数、错误类别、最近状态码与网关生成的请求 ID，不含上游异常详情、URL / host、请求体、提示词、token、上游原始响应、IP 或 UA；聚合名与模型名会进入通知标题和正文，请勿在名称中填写密钥或敏感信息。Webhook 默认放行本机 / 内网；邮件 SMTP 服务器由管理员指定（允许内网自建）。请只配置可信的内网目标，避免把通知渠道当作内网探测通道。旧版本已下线的通知类型不会发送，也不产生新的发送记录，可在设置页删除或转换。
- 访问令牌（4.7.0）是自动化凭据：明文只在创建时显示一次，数据库只存 SHA-256；不要写进 URL、命令行历史、CI 日志或截图，优先放在 `Authorization` 请求头。令牌被怀疑泄漏时在设置页立即吊销，并轮换该令牌可访问的外部凭据。反向代理/WAF/CDN 不应记录 `Authorization` 请求头；PAT 请求会跳过 CSRF token，但仍依赖 Origin/Sec-Fetch-Site 与 TLS，不要把 PAT 放进浏览器存储或前端代码。
- 登录接口在密码校验前同步占位，同一 IP 最多 6 个进行中的校验；连续失败 6 次后锁定该 IP 1 分钟，并发请求无法在首次失败写入前绕过锁定。
- 备份文件包含密码哈希与加密密钥，请妥善保管。
