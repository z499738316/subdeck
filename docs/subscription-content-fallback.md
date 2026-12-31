---
status: current
owner: dev
updated: 2026-12-06
canonical_for: ["subscription-content-fallback"]
supersedes: []
---

# 代理订阅内容快照兜底（Subscription Content Snapshot）

> 状态：current，2.7.0 起实现；4.0.3 起增加无快照时的容错重试。签名、回退边界、冷却、响应头、管理端与迁移以本文为准；实现入口 `src/modules/b6a/public/cache.ts`（快照读写直接走 3.0 连接）、`src/modules/b6a/public/content.ts`（生成与回退）与 `src/modules/b3b/aggregates/repository-data.ts` 的查询/清理 SQL。

## 背景

2026-12-01 生产事故：聚合订阅的唯一成员源上游返回 404，内置 Sub-Store 引擎在缓存过期后重新下载失败，公开链接持续返回 `502 Format Unavailable`，重启也无法恢复。

现有能力对比：

| 类型 | 数据来源 | 失败兜底 |
| --- | --- | --- |
| 书源聚合 | 直接从 SQLite `resources` 表构建 | 天然本地，无远程依赖 |
| TVBox 聚合 | 内存 + SQLite `aggregate_tvbox_cache` | 成功写库；失败按签名回退上次成功结果；重启仍可用 |
| 代理订阅聚合 | 实时调用内置 Sub-Store 引擎抓上游 | 2.7.0 起：SQLite `subscription_content_cache` + 签名回退 |

## 目标与非目标

目标：

1. 代理订阅每次成功生成的内容持久化到 SQLite；
2. 上游/引擎失败时优先返回签名匹配的快照，公开链接不中断；
3. 快照跨进程重启、容器重建仍有效；
4. 上游恢复后下一次请求自动刷新并覆盖；
5. 失败后 300 秒冷却，避免重复等待上游超时；
6. 4.0.3 起：没有快照且单个远端子订阅失效时，忽略失效成员发布其余成员，而不是整个聚合 502。

非目标：不改变内置 Sub-Store 引擎的缓存/TTL；不改 TVBox/书源兜底；不做跨聚合/跨格式共享；不引入外部存储；不加密快照（与 `resources`、`aggregate_tvbox_cache` 同级的本地明文策略）。

> AI 工作台可在进程内合成沙箱演练本快照回退机制（`drill_subscription_fallback`），只读聚合的成员计数、快照存在性与最近失败时间，不读写本表、不改本机制行为；演练使用的是沙箱内存库中的合成快照，不代表当前聚合的快照内容。

## 数据表

```sql
CREATE TABLE IF NOT EXISTS subscription_content_cache (
  aggregate_id   INTEGER NOT NULL,
  format_id      TEXT    NOT NULL,
  signature      TEXT    NOT NULL,
  content        TEXT    NOT NULL,
  cached_at      TEXT    NOT NULL,
  last_error     TEXT,
  last_failed_at TEXT,
  PRIMARY KEY (aggregate_id, format_id),
  FOREIGN KEY(aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);
```

- 每个「聚合 × 输出格式」一行；成功即覆盖内容/签名/`cached_at` 并清空失败字段；失败只更新 `last_failed_at` 与脱敏 `last_error`，不改内容/签名/`cached_at`。
- `last_error` 只存固定类别摘要（如「订阅引擎返回 404」「订阅引擎请求超时」「订阅引擎尚未启动」「订阅引擎返回异常」「内容生成失败」），≤1000 字符，不含 URL、查询串、token、uuid 或密码。
- 聚合删除级联清理；聚合保存编辑/启停清空该聚合快照；删除订阅联动清空引用该订阅名的聚合快照；订阅内容相关字段更新联动清空引用该订阅（含隐藏链接聚合）的聚合快照；发布/升级迁移清空整表一次；管理端可手动清除；普通进程重启不清空。

## 签名

`signature = sha1(JSON({ generator, aggregate: { id, slug, revision, accessToken }, format, options: { includeUnsupportedProxy, prettyYaml, noFlow }, members }))`

- `generator` 为内部生成器版本常量（当前 `subscription-content-v1`），生成逻辑变化时递增。
- `format` 是解析后的格式 id（`clash`/`meta`/`mihomo` 等别名归一为同一 id 共用快照）。
- `members` 是当前启用的成员订阅名，按聚合配置顺序、去重；成员启停不增聚合 `revision`，隐藏链接同步访问令牌也不增 `revision`，二者必须单独进入签名。
- **不含 `publicBaseUrl`**：公开 `/sub` 正文是 Sub-Store 透传，不注入 Sub-Deck 公开地址；不同 Host 访问同一快照。若未来正文开始依赖公开域名，递增 generator 使旧快照失效。
- 签名只用 Sub-Deck 本地已有信息（SQLite 行、聚合配置、订阅启停状态），故障路径不查询引擎。
- 签名失配时不使用旧快照，也不写失败字段；成功生成后用新签名覆盖该行。

## 请求流程与回退边界

1. 公开路由/鉴权/格式校验（现有逻辑）：不通过 → 404/400，不读快照。
2. 本地预检（只用 SQLite）：配置了成员且全部停用 → 503 `All Subscriptions Disabled`；无启用成员且无 `collection` → 502 `Format Unavailable`。预检先于快照与冷却，全停用永不被旧快照覆盖。
3. 读取 `(aggregate_id, format_id)` 快照行：行存在、内容非空且签名匹配，且 `last_failed_at` 距现在 `< 300 秒` → 直接返回快照（stale），不请求上游、不更新失败字段。
4. 否则实时生成：
   - 成功 → 覆盖快照并返回 fresh。
   - 生成阶段失败 → 行存在且签名匹配时更新 `last_failed_at`/`last_error` 并返回快照（stale）；否则（无快照/签名失配）先按 `ignoreFailedRemoteSub=true` 重试一次（仅限引擎内容错误 502），成功则覆盖快照并返回 fresh；重试仍失败则按现有错误返回（引擎未配置/不可达/未启动/超时/5xx 等统一 502 `Format Unavailable`；400/404 等路由/鉴权错误保持原语义）。
5. 快照读失败按无快照继续生成；快照写失败不改变成功响应（照常 fresh，后续请求重试）。

| 类别 | 是否回退 | 说明 |
| --- | --- | --- |
| 上游/引擎 404、超时、连接失败、非 2xx（含映射的 400/404/409/413/422）、解析失败、空内容、HTML/JSON 错误页、引擎未配置/不可达/未启动/引擎自身 503（映射为 502） | 可回退 | 前提：行存在且签名匹配；无匹配快照返回 502（不再把引擎未启动映射为 503） |
| 公开鉴权/路由 404（slug 不存在、令牌错误、聚合停用/过期、类型不匹配） | 不回退 | 路由层先返回 404，不读快照 |
| 不支持的 `target` → 400 | 不回退 | 路由层格式校验 |
| 无成员且无 collection（内部 400） | 不回退 | 公开维持 502 |
| 用户主动全部停用 → 503 | 不回退 | 本地预检先于冷却；来源标记 `aggregate_members_all_disabled` |
| 签名失配或无快照 | 不直接回退 | 先按 `ignoreFailedRemoteSub=true` 重试一次；成功则发布其余成员并写快照，仍失败按现有错误返回 |

`/sub` 是 Sub-Store 透传，无法对 14 种 target 做通用内容校验；当前只把「空/仅空白正文」「HTML 文档」「JSON 错误信封（`status: failed` 或 `error`）」判为生成失败，避免把错误页写成快照。

## 无快照容错重试（4.0.3）

- 仅当没有匹配快照且首次生成返回引擎内容错误（映射后 502）时，自动带 `ignoreFailedRemoteSub=true` 重试一次；超时、引擎未启动、鉴权/路由错误不重试。
- 重试成功视为 fresh，用其余可用成员结果覆盖快照；日志只记 slug 与状态码，不记成员名、URL 或正文。
- 有快照时不做该重试，继续优先返回上次完整内容，避免部分成员结果覆盖完整快照。
- 目的：一个远端子订阅失效且没有历史快照时，仍能发布其余成员，而不是整个聚合 502。

## 删除联动

- 删除代理订阅时，在既有联动（启停状态、访问密钥、隐藏链接聚合删除）之后，扫描剩余 `kind='substore'` 聚合，对成员名精确同名引用被删订阅的聚合清空全部格式快照行；多成员与单成员可见聚合都算引用，对象成员（`{name}`）与字符串成员同口径。
- 逐聚合吞错告警（含聚合 id 与错误摘要，不含内容/签名），部分成功保留；任何失败不阻断订阅删除。隐藏链接聚合仍按既有行为整行删除（快照随 FK 级联），不进入新联动。
- `subscription.delete` 审计 detail 新增 `clearedAggregates` 数值（成功清空的聚合计数，始终写入含 0）；不含快照内容、签名、错误文本或聚合明细。
- 清空后该聚合公开链接在下次成功生成前无快照可回退：无快照容错重试可在其余成员可用时发布部分内容；全部成员失败仍按生成失败路径返回（典型 502，无缓存头）；编辑聚合（移除/替换已删成员并保存）后恢复 fresh。

## 更新联动

- 保存代理订阅时，若 `source`/`mergeSources`、`url`、`content`、`ua`、`subUserInfo`、`noCache`、`noFlow`、`process` 的内容相关有效值实际变化且引擎更新成功，联动清空所有引用该订阅的 `kind='substore'` 聚合（含该订阅的隐藏链接聚合）全部格式快照；仅改显示名/备注/标签/访问密钥或提交同值不清理，引擎更新失败不清理。
- 逐聚合吞错告警（含聚合 id 与错误摘要，不含内容/签名/URL/凭据）；单聚合清理失败不阻断更新与其他聚合清理；更新响应形状与 `subscription.update` 审计字段不变。
- 清空后引擎不可用时公开请求不返回旧快照（无 stale 回退，按失败路径返回且不带缓存头），重新生成成功后恢复。

## 冷却

- 常量 300 秒，按「聚合 × 格式」独立；固定窗口，不滑动续期。
- `last_failed_at` 只在真正尝试生成并失败时写入；窗口内直接 stale 的请求不更新。
- 判定：`now - last_failed_at < 300s` 不触达上游；`>= 300s` 允许尝试。窗口过后失败刷新 300 秒窗口。
- 成功（含同内容续期只刷新 `cached_at`）清空 `last_error` 与 `last_failed_at`，响应 fresh、无 Age；后续失败仍写脱敏错误与冷却。

## 响应头

| 头 | 取值 | 出现条件 |
| --- | --- | --- |
| `X-SubDeck-Cache` | `fresh` / `stale` | 所有成功返回的 `/sub` 内容（200/304/HEAD） |
| `X-SubDeck-Cache-Age` | 整数字符串，秒 | 仅 stale；`floor(max(0, now - cached_at)/1000)`，来自 `cached_at` |

- fresh 不带 Age；stale 必须带；304/HEAD 与对应 200 同头；错误 400/404/502/503 不带缓存头并保持 `no-store`。
- 既有 `X-SubDeck-Format`、`X-SubDeck-Mode`、Content-Type、CORS、ETag、`Cache-Control: no-cache` 不变；不新增暴露上游地址、错误详情或凭据的头。

## 管理端

- `GET /api/v1/aggregates/:id`：订阅聚合额外返回 `contentCache` 数组；每项固定字段 `formatId`、`bytes`（UTF-8 字节数）、`cachedAt`（ISO）、`lastFailedAt`（ISO 或 null）、`lastError`（脱敏，无错误为空串）。无快照为 `[]`；不返回 `content`/`signature`。列表接口省略该字段。
- `DELETE /api/v1/aggregates/:id/content-cache`：清除该聚合全部格式快照；`{ ok: true, cleared: <数量> }`；未登录 401、非订阅聚合 400、聚合不存在 404；幂等，重复清除 `cleared: 0`；单条 `DELETE ... WHERE aggregate_id = ?`，不做部分清除。
- 审计：action `aggregate.content_cache_clear`、targetType `aggregate`、记录聚合 id/名称与 `cleared`；0 行也记录；不含内容、`last_error`、签名或上游信息。
- 界面：订阅聚合「格式」→「订阅链接」对话框底部「内容快照」区，展示每格式大小、缓存时间、上次失败与脱敏错误；「清除内容快照」二次确认，清全部格式。

## 隐私

- 快照内容含节点凭据（uuid、reality 公钥、协议口令等），以明文存本地 SQLite，与 `resources`、`aggregate_tvbox_cache` 同级；宿主目录权限与备份策略不变。
- 快照正文只出现在本地表与公开订阅正文（客户端本来就要拿节点）；不进入应用日志、访问日志路径/详情、公开错误体、响应头、审计记录、管理端缓存元数据。
- 公开失败日志只记录聚合名、格式 id 与状态/错误类别，不记录原始 `err.message`；错误体维持固定文案。
- stale 成功请求（200/304/HEAD）在访问日志 `detail` 增加非敏感 `cache: "stale"`；fresh 与错误响应不加；路径继续去 query/token。

## 发布迁移

- 迁移在启动时执行一次，使用独立 marker `subscription_content_cache_clear_v1`：即使存量库已有 `publish_conversion_v1`（该迁移会跳过），仍会清空快照表。
- 有行时先 `VACUUM INTO` 备份（600）并校验 `integrity_check`，失败则不删除、不写 marker，下次启动重试；空表只写 marker，不产生备份。
- marker 写入后普通重启不再清空；清空后首次成功公开请求重新写入。若源在升级时恰好故障：4.0.3 起无快照时可忽略失效成员发布其余成员，全部成员失败仍按 502 处理。

## 已知限制

- 成员订阅的源地址/内容由内置 Sub-Store 管理，Sub-Deck 侧没有 revision，签名本身不感知变化；但通过 Sub-Deck 更新订阅内容相关字段时会联动清空引用聚合快照（见「更新联动」），删除订阅同样联动清空（见「删除联动」），已删除或旧内容的节点不再从旧快照回流。引擎外部直接改动订阅（不经 Sub-Deck 更新）仍不会被签名感知。
- 改名不同步可见聚合的成员引用（既有行为）：改名后旧名失效 → 生成失败进冷却 → 旧快照（签名仍匹配）持续 stale 下发，与删除前的旧问题同机理；补救是编辑聚合改用新名并保存（保存路径清空快照并递增 revision）。
- 同一聚合 × 格式只保留最后成功的一行；切换 `includeUnsupportedProxy`/`prettyYaml`/`noFlow` 等参数变体后，其他变体在源故障时不会回退，直到该变体再次成功。
- 参数变体 churn 可绕过冷却触达上游；当前无速率限制（既有基线）。
- 快照永久保留，不设 TTL；靠删除聚合、保存编辑/启停、发布迁移和管理端清除控制行数。
- 恢复旧镜像即可回滚：旧版本不读取该表，公开链接恢复原 502 行为；表与数据保留，重新发布后继续使用。

## 不兼容变更（旧 → 新）

1. 源故障公开链接：`502 Format Unavailable` → `200` + 上次成功内容，`X-SubDeck-Cache: stale` + `X-SubDeck-Cache-Age`。
2. 正常公开链接：无缓存头 → `X-SubDeck-Cache: fresh`。
3. 上游恢复可见时间：每次请求都触达上游 → 失败后 300 秒内不触达（固定窗口）。
4. 配置变更/启停后：无快照概念 → 保存编辑/启停清空该聚合快照；若源同时故障，下一次成功生成前返回 502。
5. 升级/发布迁移后：无快照 → 整表清空一次；首次成功前无回退。
6. 管理端：订阅聚合无缓存信息/清除入口 → 对话框显示缓存元数据，并提供带审计的「清除内容快照」。
7. 管理 API：`GET /api/v1/aggregates/:id` 订阅聚合新增 `contentCache`；新增 `DELETE /api/v1/aggregates/:id/content-cache`。
8. 访问日志：stale 请求 `detail` 新增 `cache: "stale"`；fresh/错误不变。
9. 引擎未启动/不可达：有快照时由 503 → 200 stale；无快照时由 503 `All Subscriptions Disabled` 改为 502 `Format Unavailable`（全部成员停用仍固定 503 `All Subscriptions Disabled`，不读快照）。
10. 全部停用：维持 503、不使用快照。
11. 数据库：新增 `subscription_content_cache` 表；发布迁移清空一次；旧版本不读取。管理端 `bytes` 改为 UTF-8 字节数（SQL `length(CAST(content AS BLOB))`），中文/emoji 数值不再偏小。
12. 参数变体：同一聚合 × 格式只保留最后成功的一行；切换参数后旧变体不回退。
13. 删除代理订阅后，引用该订阅名的聚合快照：旧快照保留（源故障时持续 stale 下发已删订阅节点）→ 联动清空全部格式行；受影响公开链接在用户编辑聚合前按生成失败返回（典型 502）。引擎不可达时删除改为本地删除 + 待清理标记（`X-SubDeck-Engine-Sync: pending`），恢复后按待删名称对账清理引擎副本并防止同名重建被旧任务误删；删除也清理 profile 引用。
14. `subscription.delete` 审计 detail：无联动信息 → 新增 `clearedAggregates` 数值（始终写入，含 0）。
15. 4.0.3 无快照容错：无快照且首次生成 502 时 → 自动忽略失效远端子订阅重试一次；成功则 200（其余成员）并写快照，仍失败维持原错误。有快照时行为不变。
16. 订阅更新联动：更新内容相关字段成功后 → 清空引用该订阅的普通与隐藏链接聚合全部格式快照；旧快照不再 stale 下发，引擎不可用时按失败路径返回；仅改元数据或同值不清理，响应/审计形状不变。
