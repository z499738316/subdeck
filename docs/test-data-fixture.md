---
status: current
owner: dev
updated: 2027-01-02
canonical_for: ["test-data-fixture"]
supersedes: []
---

# 生产真实数据脱敏夹具（`.testdata/`）

> 本文件属于 P2-D 重构前置能力：把单文件一致快照脱敏成可提交到测试环境的夹具，供 P2-C/D、P3–P5、P9 的测试使用。工具不连接生产、不改业务代码，也不把任何真实值写入仓库。

## 1. 产物与目录

默认输出目录 `.testdata/`（已 gitignore）：

| 文件 | 权限 | 内容 |
|---|---|---|
| `subdeck.db` | 600 | 迁移全链 72 张业务表（`src/platform/migrations/sql/001..023` 重放，含 `schema_migrations`）的脱敏副本，行数/ID/FK/索引/触发器与源快照一致 |
| `secret.key` | 600 | `crypto.randomBytes(32)` 新生成的夹具 AES-256-GCM key；不复用生产 key |
| `manifest.json` | 600 | 源/输出 SHA256、逐表行数、完整性检查、脱敏统计、扫描计数。只含表名/列名/计数，不含任何值 |

目录本身必须是 700。manifest 的 `tool.name`/`tool.version`/`masking_rules_version` 是测试断言的版本依据。

## 1.1 当前状态（实况，不宣称已验证）

- 仓库内 `.testdata/` 仍是 **2026-12-05 生成的 2.10.2 结构夹具**：DB 为 **41 表**、**无 `schema_migrations`**，manifest 的 `tool.version=1.6.0`、`masking_rules_version=2026-12-03.1`；当前工具常量为 `TOOL_VERSION=1.7.0` / `MASKING_RULES_VERSION=2026-12-28.1` / `SCAN_PATTERNS_VERSION=2026-11-10.7`，全链 **72 表（001–024）**。两者**不匹配**。
- 因此 `test/helpers/fixture-instance.ts` 的版本校验会拒绝该夹具；仓库内唯一读取 `.testdata/` 的用例（`test/fixture-instance.test.ts`）走的是「2.10.2 夹具被默认入口 fail-fast」的**负向分支**。仓库内**没有**使用真实分布夹具的正向用例，真实分布正向验证当前**无夹具可用、不宣称已验证**。
- 未重生成的原因：本机没有任何 72 表 / 23 迁移的 3.0 源库，唯一可用源是生产实例的一致快照，属生产侧操作，需用户明确授权；**禁止**用合成库 / 空库 / `test/helpers/fixture-source.ts` 的合成源冒充真实分布（§9 红线、§8 引用口径）。
- 归属：待生产只读快照源；获用户授权后可在发布窗口由部署角色利用发布前在线备份顺路执行，标准步骤与判定见 §2.1。

## 2. 生成

先决条件：P0 备份或生产侧导出的**单文件一致快照** `subdeck.db`。有非空 `-wal`/`-shm`/`-journal` 时工具会拒绝，请先：

```bash
sqlite3 /path/to/live.db "VACUUM INTO '/tmp/subdeck-snapshot.db'"
```

### 2.1 生产快照 → 重生成（标准步骤与判定）

仅在用户明确授权且由部署角色执行时使用；全部动作对生产只读，且不把任何真实值带入仓库：

1. **前置**：用户明确授权生产只读快照；由部署角色执行；在**运行中的容器内**以 `node` 用户生成在线 bundle（不把数据目录挂进一次性容器、不改文件权限）。
2. 用 `db-backup-verify` 校验该 bundle，退出 0，且 `migrations=<末位>` 与发布记录一致（当前为 `migrations=23 last_version=023`）。
3. **只取回** bundle 内的 `subdeck.db`（单文件一致快照，无 `-wal`/`-shm`）到仓库外 `0600` 临时文件；`secret.key` 留在生产主机，**不复制、不读取**。
4. 通过环境变量 `SUBDECK_FIXTURE_DENY_DOMAINS` 注入生产域名 denylist（逗号分隔，不写仓库）；日志只输出计数，不输出域名值。
5. **生成到新目录**：`node tools/fixture-snapshot.ts --source <快照> --out <新目录>`；预期退出 0、输出 `tables=72 scan_hits=0 equality_hits=0`。precheck 拒绝（表集合不等于 72 / 缺列 / 非空 sidecar）出现即停止，**不得改造源库**去迁就工具。
6. 复核：`node tools/fixture-audit.ts --db <新目录>/subdeck.db --manifest <新目录>/manifest.json` 退出 0 且 `ok=true`。
7. 核对 manifest 的 `tool.version` / `masking_rules_version` / `patterns_version` 等于 `tools/fixture/constants.ts` 当前常量后，再替换 `.testdata`；`test/fixture-instance.test.ts` 应走正向分支并通过。
8. 清理仓库外快照与临时文件；确认 `.testdata` 仍被 gitignore、`git status --short` 不出现夹具文件；任务产物只记 bundle 时间戳与计数，不记任何值。

判定：以上任一步不满足（未获授权、校验非 0、`scan_hits`/`equality_hits` 非 0、audit 非 0、版本常量不符）→ **不替换 `.testdata`**，保持现状并在当前任务产物登记原因与阻塞点，仍不宣称已验证。


生成命令：

```bash
node tools/fixture-snapshot.ts \
  --source /tmp/subdeck-snapshot.db \
  --out .testdata
```

可选参数：

- `--manifest <path>`：额外写一份 manifest；必须是 `--out` 目录内的**直接文件**（不能是源库、`subdeck.db`、`secret.key` 或更深层路径）。
- `--force`：输出目录已存在时重建；只允许覆盖带本工具 manifest（`tool.name` + marker + 当前 `masking_rules_version`）的目录，含用户混合文件一律拒绝且不删除。
- `--quiet`：只输出一行汇总，仍打印 `scan_hits=0 equality_hits=0`。
- `--help`：用法。

退出码：`0` 成功；`1` 参数/源库/路径安全错误；`2` 输出目录已存在或不可安全覆盖；`3` 生成后自检失败（此时代码目录不会出现半成品，见第 6 节）。

路径安全：`--source`、`--out`、`--manifest` 及其所有已存在父目录逐段 `lstat`，出现任何符号链接直接拒绝；源库不能位于输出目录内。

生成过程：

1. 只读打开源库（`readOnly: true` + `PRAGMA query_only=ON`），记录源 SHA256；
2. 预检 `integrity_check=ok`、恰好全链 72 张业务表、逐表列名与当前 schema/矩阵一致（源库缺列直接拒绝）；表集合与清单严格相等，2.10.2 旧库与中间版本库一律拒绝；
3. 在 `os.tmpdir()` 创建 `subdeck-fixture-staging-<pid>-*` 700 暂存目录（带 `.fixture-snapshot.json` marker），复制 DB（600）；
4. 按 `tools/fixture/constants.ts` 的全链 72 表矩阵逐行脱敏，写全新 `secret.key`；源库存在但矩阵未声明的列一律 fail-closed 清空并计数；
5. 自检通过后，在 `--out` 同文件系统旁的临时目录组装脱敏文件并 rename 发布；旧目录先移动到 `os.tmpdir()` 的 `subdeck-fixture-backup-*`（700，带 marker），成功后删除，失败回滚；
6. 失败/中断删除暂存与备份目录，源库 SHA 不变；进程被 SIGKILL 后的残留可由启动清理或部署排查命令发现（见第 6 节）。

## 3. 脱敏与扫描口径

- 哨兵只由表名、主键/稳定行号、列名、规则版本派生，不把真实值作为哈希输入；只读取长度/空值/格式。唯一例外是 MCP 工具名：为保证同一原始工具名跨 `profile/prefs/aggregation/tool_scope/缓存` 映射一致、且同一 profile 内不同工具名不碰撞，工具名哨兵由原始工具名的 SHA-256 单向派生（`tool-<10hex>`）；10 位 hash 碰撞时再按原始工具名追加确定性 12 位后缀（`tool-<10hex>-<12hex>`），不保留、不输出明文。
- 允许出现的网络标识：RFC 2606 保留的 `example.test` 本身及其子域 `*.example.test`、TEST-NET-1/2/3（`192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`）、`2001:db8::/32`、`127.0.0.1`/`::1`。URL 解析失败时兜底为 `https://example.test/fx-<8hex>`；扫描器只放行该形状（以及 `p<8hex>`/`q<8hex>` 等既有路径段），其他裸域名仍按真实 URL 计数。URL 识别（扫描与文本脱敏）大小写不敏感，`HTTP://`/`Https://`/`hTtP://` 与 `https://` 同等处理。
- 生产域名 denylist 不写入仓库：输出自检通过环境变量 `SUBDECK_FIXTURE_DENY_DOMAINS`（逗号分隔）注入，按 host/后缀匹配、大小写不敏感，命中计入 `production_domain`；未设置时按空 denylist 处理。日志只输出计数，不输出域名值。
- `settings.password_hash` 清空为 `''`；`admin_username` 固定 `admin`；所有生产 `v1.*` 密文都不保留，改用夹具 key 重加密合成明文。`client_labels` 解析 JSON 后保留 `family`/`confirmed` 与条目数，`label` 走跨表名称映射；`ai_model` 仅保留精确公开模型名（`PUBLIC_MODEL_NAMES`，trim + 小写后完全相等），否则名称哨兵；其余 settings 键只保留严格哨兵、公开枚举、允许 host 的 URL、固定安全标量与空值，未知自由文本整值映射（R7/R8）。
- 主机与服务监控表按同一矩阵脱敏：`hosts` 的 `token_cipher` 按 E、`token_hash` 按 S、`token_hint`/`tags`/`last_sample_json` 按 M/S，`host_samples.ip` 按 S；`host_install_links` 的 `id_hash`/`token_hash`/`base_url` 按 S，`host_id`/时间戳保留；`service_monitors` 的 `target_cipher`/`target_summary_cipher` 按 E、名称/分组按 M；`service_heartbeats` 只保留状态/时延/尝试次数/枚举错误码/HTTP 状态/证书时间/时间戳。3.0 已删除的 `family_services`/`family_service_checks`/`tvbox_cache` 不在矩阵内，含它们的旧库会被表集合校验拒绝。
- Phase 4 批 7 迁移 023（当前链 001–024 / 72 表；新增 `ai_workbench_external_mcp_grants`，工具名与双指纹按 M 敏感列映射、created_by 映射、agent_id/server_id/created_at 保留）：夹具迁移清单与表数更新为 001–024 / 72 表；AI 工作台十二表。
- 3.x 新增表逐表声明动作（详见 `tools/fixture/preserve-columns.ts` 与 `masker.ts`）：`app_meta` 键值逐行重写（固定产品键重写、订阅名派生键按映射后的名称重派生、未知键 fail-closed）；`auth_sessions` 按凭据口径（id/username 映射、token_hash 重算）；`schema_migrations` 迁移簿记保留（审计按迁移目录逐行核对）；六张告警/提醒去重状态表与订阅统计状态表最小动作；`aggregate_access_keys`/`pat_tokens` 凭据摘要按 R/E；插件三表（`host_plugins`/`host_plugin_versions`/`host_plugin_configs`）的清单/来源/哈希脱敏或重算、快照引用与错误文案清空；AI 工作台十二表的正文/标题/提示词/工具名/双指纹映射、JSON 投影 fail-closed 最小化；`request_id` 在 `access_logs`/`audit_logs`/`ai_request_samples` 三表同一映射。
- 公开模型名判定（R8/RP-12b）：`settings.ai_model`、`resources.ai_model`、JSON `model` 键、访问日志模型名与等值豁免共用 `tools/fixture/deterministic.ts` 的 `PUBLIC_MODEL_NAMES` 精确白名单（当前 `claude-sonnet-5`、`claude-sonnet-5-5`、`deepseek-chat`、`gpt-4.1`、`gpt-4o`、`gpt-image-1`、`moonshot-v1-8k`、`qwen3-tts-flash`）；只做 trim + 小写归一，不做 `provider/` 前缀或 `:` 版本分隔推导。未列出的公开模型、自定义模型、公开前缀 + 私有后缀（如 `gpt-Alice-private`）一律按私有名称映射；新增公开模型必须同时更新代码清单、测试与版本号。
- 逐表规则由本文与 `tools/fixture/masker.ts` 的 `MASKERS` 共同定义；实现入口是 `MASKERS`，缺任何一张表会直接报错。
- `access_logs.variant` 按 `S` 处理：命中 UA 签名替换为 `SubDeckFixture/...`；JSON 走 `sanitizeJsonText`（未知/普通键自由文本整值映射，不再做 URL/邮箱片段替换；失败按形状兜底并记 `allowed_clears`）；`SAFE_ENUM_VALUES` 中的公开枚举与严格哨兵保留；其余自由文本映射为名称哨兵。`holiday_cache.papers_json` 按 `S` 处理，逐叶脱敏 URL/名称，解析失败按 `[]`/`{}` 兜底。
- `resources.content` 按 kind 做节点感知清洗：JSON 逐字段、OPML 的 `title/text/xmlUrl/htmlUrl`、YAML/规则/代理 URI（ss/ssr/vmess/vless/trojan/hysteria2/tuic）按 key 处理 host/port/password/uuid/obfs/sni/ws-path/userinfo；多行 UA 逐行替换。`#` 行注释/行内注释与 OPML `<!-- -->` 注释体一律替换为 `# fixture-comment` / `<!-- fixture-comment -->` 哨兵并计入 `resources.content.comment`；未闭合的 OPML 注释直接 fail-closed。无法可靠解析时 fail-closed（raw 清空、OPML 写最小空目录），并经 `scanFragmentHits` 复核，同时在 manifest `allowed_clears` 计数。
- `resources.content`/`aggregates.config`/`aggregate_versions.config_json`/`mcp_tool_cache.tools_json`/`book_source_check_runs.scope_names`/`resources.ai_limits`/`holiday_cache.papers_json`/`access_logs.detail`/`audit_logs.detail` 等 JSON 列解析失败时统一替换为最小结构（`{}`/`[]`/0）并记 `allowed_clears`，不保留原文；`holiday_cache.papers_json` 按原值形状选择 `[]` 或 `{}` 兜底。
- 通用 JSON 键策略：键名按 `lower + 去 -/_/空白` 归一化后判定敏感键（集合与 `src/modules/b3b/resources/versions/redact.ts` 的 `SENSITIVE_JSON_KEYS`/`SENSITIVE_URL_PARAMS` 同步，另含 `key`/`auth`/`session`/`header*`/`*token*`/`*secret*` 等变体），命中即替换为凭据哨兵；未命中且不在显式保留键/固定枚举白名单里的字符串值一律 fail-closed 映射为名称哨兵，并计入 `json.unknown_key` + `allowed_clears['json.unknown_key']`。数值、布尔、`null` 原样保留。`header`/`headers` 文本按 `Name: value` 逐行处理：Cookie/Authorization/X-Api-Key 等敏感头、UA 与其它头值都替换为固定哨兵（`fixture-header-<16hex>` 或 `SubDeckFixture/...`），只保留头名；裸 Cookie 串（`a=b; c=d`）整串替换；`header`/`headers` 对象继续逐值递归映射。扫描侧对 `header`/`headers` 的 JSON 字符串做同样的窄口径递归（头名必须 RFC 7230 token，叶值只允许严格哨兵/固定 UA/空串/`null`/布尔/元数据短数字），任一不安全叶值或解析失败计 `structured_secret`。
- `resources.ai_endpoints` 按业务形状白名单重建为 `{type,path,method}`：`type` 仅允许短枚举形状（否则名称哨兵），`method` 统一大写（非法值回落 `POST`），`path` 继续按 URL 路径脱敏；headers/key/authorization 等额外字段与非法项直接丢弃，记 `allowed_clears['resources.ai_endpoints']` 及 `endpoint_extra_field`/`endpoint_dropped` 计数；整个值不是数组时写 `[]`。
- manifest/自检会统计 `v1_total`、`v1_undecryptable_with_fixture_key`、`v1_decrypted_non_sentinel`、`scrypt`、`bearer`、`token`、`uuid`、`comment_body`、`url_outside_allowlist`、`ip_outside_allowlist`、`ipv6_outside_allowlist`、`real_user_agent`、`production_domain`、`email`、`phone`、`proxy_uri_unsanitized`、`structured_secret`、`structured_private_name`、`hits`；`hits` 必须为 0。带连字符 UUID 与非哨兵注释体都会使 `hits` 增大。
- 精确残留检查覆盖源库敏感列 + 敏感 `settings` key 的文本值（JSON 值只遍历叶值，不把键名/结构片段当源敏感值），并扫描输出库文本列，按 `{table, column, count}` 报告命中；token 抽取覆盖短凭据、带连字符 UUID、注释体与私名上下文。等值检查口径（`sensitive-equality.ts` 与 `output-scan.ts` 共用）：
  - 输出侧只比较**叶子值**：JSON 解析后只取字符串/数字叶子，不扫描键名与结构（`header`/`headers` 字符串继续下钻，只取头值，不取头名）；OPML 只取属性值与文本节点；纯 URL 只取 host/path/query 值，不取 scheme/query 键；文本 header 只取冒号后的值；解析失败或非结构化列退回整值（fail-closed）。
  - 命中区间必须**完整落在**公开跨度（严格哨兵、公开 MIME/charset、公开模型名、UA 签名、公开枚举、公开路由、http/https scheme）内才跳过；跨公开跨度的命中（`textAlice`/`Alicehttps`）仍算残留。源 token 只排除与公开结构词**精确相等**的词；私有 token、长 hex、域名不受影响。URL query 键名默认映射为 `qk<8hex>`（`PUBLIC_QUERY_KEYS` 白名单除外），值仍为 `q<8hex>`，键名不参与等值比较。
  - 公开枚举列（`settings.key`、`resources.kind`、`aggregates.kind`、`notification_channels.events`、`book_source_checks.reason_code`、`tvbox_checks.reason_code`、`audit_logs.action`/`target_type`、`access_logs.kind`/`target_type`）不参与等值比较；原始敏感扫描仍照常执行。`subscription_checks.content_type` 已移出公开枚举，按敏感列参与等值；规范 MIME 整值与片段都不进入源 token。
  - `E`（密文）与 `R`（重算哈希/签名）动作列（`*_cipher`、`*_encrypted`、`*_hash`、`*_signature`、`key_prefix` 等）不参与等值比较；v1 密文可解性检查独立保留。
  - 非纯字母子串 token 最短 4 字符；整值精确命中仍保留 3 字符下限。JSON 键名不再进入 token 集合。
  - 节假日抓取的固定公开 host（`cdn.jsdelivr.net` 等）视为公开值，不进入等值 token；私有 host 仍由 `sanitizeHost` 映射。
  - 命中数同时写入 `manifest.scan.sensitive_equality_hits` 与 `manifest.masking.sensitive_equality_hits`；非 0 时生成失败（退出码 3），错误信息只含表/列/计数，不打印原值。测试输入里的 `example.test`/`*.example.test`、TEST-NET、`2001:db8::/32` 是合成标记，不是真实主机。
- `mcp_tokens.token_prefix` 只保留 `sdk_<8hex>` 掩码形式（夹具生成值，与真实令牌格式解耦）；扫描同时识别新格式 `sk-` + 48 位字母数字的真实值和旧格式完整 `sdk_<8hex>_<16+hex>`；仅精确哨兵 `sk-fixture-token-<16hex>` 不误报，完整真实值仍命中。`holiday_cache.etag`、`mcp_tokens.token_prefix` 不走 32+ hex 判定，其余 hash 列按 `HASH_COLUMNS` 豁免。
- 真值精确相等检查按源敏感 token 集合比对；`settings` 按 key 处理，节假日抓取失败 host 的固定公开白名单（`cdn.jsdelivr.net` 等）允许保留且不作为源 token。
- 大版本 payload 超过 2 MiB 时无法等长构造，按 `C` 清空并在 manifest `allowed_clears` 计数；这是唯一允许的清理类别之一，行数永远不删。

同源两次生成到不同目录，行数、脱敏统计、解密后哨兵应完全一致；DB 文件 SHA256 可因 AES-GCM 随机 IV 不同而不同，manifest 的 `notes` 已注明。

## 3.1 C1 算法化审计（部署前必跑）

`tools/fixture-audit.ts` 对**已脱敏**的 `.testdata/subdeck.db` 做只读算法化复核，不需要原始源库或生产备份。manifest 是审计的必填证据：缺省时读 `<out>/manifest.json`；找不到时报告 `manifest.present=false` 并以 `ciphertext.skipped=true / reason=manifest_missing` fail-closed，退出码 2，不会静默跳过 v1 密文检查。

```bash
# 仓库根目录执行；部署阶段 C1 标准命令
node tools/fixture-audit.ts --db .testdata/subdeck.db --manifest .testdata/manifest.json
```

- 退出码：`0` 通过；`1` 参数/读取错误（缺 `--db`、库不存在或不可读、**显式传入**的 manifest 不存在/不可读）；`2` 审计发现违规（含 manifest 缺失、DB/key 绑定不一致、符号链接、权限不符、证据缺失）。
- manifest 绑定（P3/P4）：审计启动时用 `manifest.output.db.{sha256,bytes}` 校验实际 `subdeck.db`，用 `manifest.output.secret_key.{file,sha256,bytes}` 校验 `secret.key` 存在、SHA256 一致、恰好 32 字节、权限 600；key 文件名必须是夹具目录内的直接 basename，不能是源库/DB/manifest 别名。任何一项不通过即 `checkManifestBinding` 失败，且**不会**用不可信的 key 做 v1 解密，直接 `ciphertext.skipped=true` + exit 2。manifest 的 `tool.version`、`tool.masking_rules_version`、`scan.patterns_version` 还必须分别等于 `tools/fixture/constants.ts` 的 `TOOL_VERSION`/`MASKING_RULES_VERSION`/`SCAN_PATTERNS_VERSION`，旧版本夹具不得冒充当前规则。
- 路径约束：`--manifest` 默认必须与 `--db` 同目录；确实要审计目录外 manifest 时显式加 `--allow-manifest-outside`（仅排障用，不得用于部署门禁）。`--db` 或 manifest 为符号链接一律 `db_symlink`/`manifest_symlink` + exit 2；manifest 指向源库/key 别名由 `source_not_output`/`secret_key_distinct` 拒绝。
- stdout 只有一行 JSON；`ok`、`exit_code`、`db.file/bytes`、`violations`、`unknown_keys`、`checks.{structure,manifest,permissions,gitignore,tmp_dirs,ciphertext,raw_content,json_columns,preserved_columns,settings_values,ai_endpoints,key_names,fixture_shapes}`。
- 输出只含表/列/id/键名/长度/计数/布尔，键名另给 `hash_prefix`（sha256 前 8 位）；**任何情况下不输出字段值、URL、token 或原库内容**。
- 主要违规类别：`raw_residual_token`（raw/YAML 逐行/逐词残留）、`json_sensitive_value`、`json_model_name`（非公开模型名）、`json_fixture_substring`、`json_preserved_value`（已知非敏感键/保留键出现自由文本、非白名单 URL/IP/UA/邮箱/短 token）、`json_unknown_value`、`json_query_not_empty`、`json_modelids_invalid`、`json_modelweights_invalid`、`json_unknown_number`、`setting_model_name`/`setting_labels_invalid`/`setting_labels_field`/`setting_labels_family`/`setting_labels_label`/`setting_labels_confirmed`（`settings.client_labels`/`ai_model` 值审计）、`ai_endpoints_keys`（键集合必须恰为 `method,path,type`）、`fixture_shapes`（含 `fixture/sdtest_/SubDeckFixture` 子串但非严格哨兵）、`undeclared_columns`、`manifest`、`ciphertext`、`preserved_columns`、`settings_values`、`permissions`、`gitignore`、`tmp_dirs`。
- `preserved_columns` 对 `tools/fixture/preserve-columns.ts` 中仍原样保留的列做值级审计：只允许 null/数字/布尔/空串、严格哨兵、显式安全枚举、固定数字/ISO 日期（字符串 ≤64）、受控 HTTP 缓存/ETag、固定 action code、计费表达式（≤2000 字符且标识符必须在产品白名单）、产品固定 MCP profile/settings key，以及递归校验的受控 JSON 结构；自由文本、英文/拼音词、真实 URL/IP/UA/邮箱、短 token 一律计数并 exit 2。`settings.key` 只允许 `src` 中固定读取/写入的产品键。
- `key_names`/`unknown_keys` 非空表示出现白名单外的 JSON/YAML 键名。白名单已覆盖 Legado 3.x 书源（`bookSourceUrl`/`ruleSearch`/`ruleToc` 等）与 TVBox（`sites`/`lives`/`parses`/`flags`/`spider` 等）常见公开结构；真实形状内容应能通过，未知键仍 fail-closed 计数。先在 `src` 找到写入该列的业务字段：确属公开结构就补 `tools/fixture/audit-whitelist.ts`，属于敏感/私有信息则修脱敏规则；不要直接放行或手工改夹具库。
- 运行目录须在 git 仓库内（检查 `.testdata` 被忽略、`git status` 无夹具文件）；建议把 `TMPDIR` 指向空目录，确保无暂存残留。
- 部署角色在构建/发布前执行上述命令，`exit != 0` 或 stdout 出现未知键时停止发布，交回研发处理。

## 4. 测试 helper

`test/helpers/fixture-instance.ts`：

```ts
import {
  FIXTURE_GENERATE_COMMAND,
  createFixtureInstance,
  fixtureExists,
} from './helpers/fixture-instance.ts';

if (!fixtureExists()) {
  test('依赖夹具的用例', (t) => {
    t.skip(`未找到 .testdata；先生成夹具：${FIXTURE_GENERATE_COMMAND}`);
  });
} else {
  const instance = await createFixtureInstance();
  try {
    await instance.login();
    const res = await instance.request('/api/v1/resources');
    const rows = instance.queryReadOnly('SELECT COUNT(*) AS n FROM resources');
  } finally {
    await instance.dispose();
  }
}
```

契约：

- 使用前校验 manifest 的 `tool.name`/`tool.version` 与 `subdeck.db`/`secret.key` SHA256；不匹配拒绝启动。manifest 里的文件名必须是夹具目录内的直接普通文件，`..`、绝对路径、子目录、符号链接一律拒绝。
- 复制夹具到 `mkdtemp` 700 临时 `DATA_DIR`，两个文件 600；夹具原件只读，不硬链/软链。
- 随机回环端口，环境隔离：`HOST=127.0.0.1`、`DATA_DIR=<临时目录>`、`SUBSTORE_EMBEDDED=false`、`SUB_DECK_MCP_SCHEDULER=0`、`SUB_DECK_HOLIDAY_SCHEDULER=0`、`TRUST_PROXY=127.0.0.1`；清除 `PROXY_SOCKET`/`PROXY_SECRET`/`TRUSTED_PROXY_SOCKET`/`COOKIE_DOMAIN`/`SUBSTORE_*`/`FEISHU_*` 等宿主变量，避免测试实例连上宿主代理或复用飞书密钥。
- 管理员口令在进程内随机生成，用 `ADMIN_PASSWORD` 注入；不落盘、不打印。`settings.password_hash` 为空或与 `ADMIN_PASSWORD` 不一致时，服务启动会同步该口令并作废既有会话。
- `request`/`login`/`queryReadOnly`/`dispose` 与返回字段见 helper 源码；`dispose` 幂等，SIGTERM → 3s → SIGKILL，删除临时目录，**不删除 `.testdata`**。
- 写操作只允许用 `instance.prefix`（`fixture-<runId>-`）自建对象，测试 `finally` 清理；结束后关键表计数应回到 manifest 基线。
- 依赖夹具的用例必须在 `.testdata` 缺失时显式 `test.skip` 并附生成命令，保证 `npm test` 全绿（Q3）。

## 5. 哪些测试用真实分布、哪些用合成

- **必须用真实分布夹具（`.testdata`）**：AC-06 隔离实例只读矩阵（资源/聚合/设置/MCP/主机与服务监控/通知/日志接口）、公开链接状态、通知渠道与密钥掩码、真实数据下的 UNIQUE/复合主键与跨表映射回归、发布后回归；这些用例依赖真实行数、不同值基数和空值比例。
- **优先用合成数据**：工具自身正确性（`test/fixture-snapshot.test.ts`、`test/fixture-snapshot-cli.test.ts`、`test/fixture-precheck-paths.test.ts`、`test/fixture-synthetic-coverage.test.ts`），以及只需全链 schema 的单元测试。合成源库由 `test/helpers/fixture-source.ts` 在临时 `DATA_DIR` 下用 `initDb` 重放迁移 001–024（与生产同一 runner，`schema_migrations` 为真实 4 列）建库，只插入固定假哨兵；3.0 schema 以 `src/platform/migrations` 与 `docs/schema-3.0.md` 为准。表/列清单与迁移链的一致性由 `test/fixture-schema-derived.test.ts` 派生断言守卫。
- 任何测试都不得连接生产、不得真实外联；夹具 host 全在允许清单内，helper 关闭后台调度器。

## 6. 刷新、失效与删除

- 当前 `.testdata/` 的处置与重生成前置（缺生产只读快照源、待授权后随发布窗口的备份环节执行）见 §1.1 与 §2.1。
- 以下情况必须重新生成：3.0 schema（`src/platform/migrations` / `docs/schema-3.0.md`）或 2.10.2 合成夹具 schema（`test/fixtures/2.10.2/schema.sql`）变化（表数/列名）、脱敏矩阵或 `MASKING_RULES_VERSION`/`SCAN_PATTERNS_VERSION` 变化、需要新的真实分布。
- 刷新建议先生成到新目录并核对 manifest，再替换：

```bash
node tools/fixture-snapshot.ts --source /tmp/new-snapshot.db --out .testdata
# 如需覆盖旧目录：
node tools/fixture-snapshot.ts --source /tmp/new-snapshot.db --out .testdata --force
```

- 删除：确认没有测试正在使用后 `rm -rf .testdata`；不要删除 P0/生产备份。`.testdata` 已 gitignore，`git check-ignore .testdata/subdeck.db` 应命中，`git status --short` 不应出现夹具文件。
- 仓库内不产生暂存/备份目录；它们位于 `os.tmpdir()`，名字以 `subdeck-fixture-staging-`/`subdeck-fixture-backup-` 开头并带 `.fixture-snapshot.json` marker。部署排查/清理：

```bash
node --input-type=module -e "import { listToolTmpDirs, cleanupStaleTmpDirs } from './tools/fixture/tmp-dirs.ts'; console.log(listToolTmpDirs()); console.log(cleanupStaleTmpDirs());"
```

  工具启动时会自动清理超过 24h、marker 匹配且原进程已退出的目录；无 marker 或非本工具前缀的目录永不触碰。
- 测试 helper 的临时实例目录由 `dispose` 清理；进程被杀后剩下的 `subdeck-fixture-run-*` 可手工删除。

## 7. 故障排查

| 现象 | 处理 |
|---|---|
| `源库存在非空 WAL/SHM/journal` | 用 `VACUUM INTO` 生成单文件一致快照，不要直接复制运行中的库 |
| `输出目录已存在`（退出码 2） | 确认旧目录可弃用后加 `--force`；非本工具目录、混合文件或 rules 版本不一致会被拒绝 |
| `路径包含符号链接，拒绝` | 源库/输出/manifest 及其父目录不能经过软链；改用真实路径 |
| `manifest 必须位于输出目录内` / `必须是输出目录内的直接文件` | `--manifest` 只能是 `--out` 的直接子文件，且不能覆盖源库/DB/key |
| `源库缺少列：<table>.<column>` | 源库 schema 落后；先用当前版本建库/迁移后再生成，工具不会猜测缺失列 |
| `--manifest` 路径报错 | 只能写 `--out` 下的直接文件；默认写到 `<out>/manifest.json`，无需额外参数 |
| 自检失败（退出码 3） | 看 stderr 的错误类别；常见为扫描命中、v1 不可解、行数/索引不一致。修复脱敏规则后重跑，不要手工改输出库 |
| `fixture-audit` 退出码 2 | 看 `violations` 的 `check`/`category`：内容类回退到脱敏规则修复后重新生成；证据/权限/git 类修目录与 manifest；不要只改审计脚本放行 |
| `fixture-audit` 报告 `manifest_missing` | 没有 manifest 即 fail-closed（exit 2）；重新生成到同一目录，不要删掉 manifest 只留 DB |
| `fixture-audit` 报告 `db_sha256` / `secret_key_sha256` | 输出 DB 或 key 被修改/替换；重新生成，禁止手改夹具库或 key |
| `fixture-audit` 报告 `secret_key_regular_file` / `secret_key_bytes` / `secret_key_mode` | key 缺失、长度不是 32 字节或权限不是 600；重新生成并保持目录 700、文件 600 |
| `fixture-audit` 报告 `manifest_in_db_dir` | manifest 不在 DB 同目录；默认拒绝，仅排障时可用 `--allow-manifest-outside`，部署门禁不得使用 |
| `fixture-audit` 报告 `db_symlink` / `manifest_symlink` | DB/manifest 是符号链接；改用普通文件，不要软链到生产或备份 |
| `fixture-audit` 报告 `preserved_columns` / `json_preserved_value` | 保留列或已知非敏感键出现自由文本/URL/IP/UA/短 token；修脱敏映射，不要把这些值加进白名单 |
| `fixture-audit` 出现 `unknown_keys` | 按业务字段判断：公开字段补白名单，私有字段修脱敏；改完重跑生成与审计 |
| helper `夹具 DB 哈希不匹配` | `.testdata` 被手工修改或生成中断；重新生成，不要绕过校验 |
| helper `文件名非法` / `不是普通文件` | manifest 被改成指向目录外、绝对路径、子目录或符号链接；重新生成 manifest，不要手工编辑路径 |
| helper `/health` 30s 未就绪 | 查看 helper 抛出的日志尾部；确认端口未被占用、Node 版本满足 `>=26.13.0` |
| 测试被 skip | 没有 `.testdata`；按提示命令生成，或让部署角色从 P0 快照只读生成 |

## 8. 与 P2-C/D、P3–P5、P9 的引用方式

- 测试文件先 `fixtureExists()`，缺失时 `t.skip(...FIXTURE_GENERATE_COMMAND)`；存在时用 `createFixtureInstance()`，不要自己拼 `DATA_DIR`/端口。
- 需要断言夹具版本时读 manifest：`tool.version`、`tool.masking_rules_version`、`scan.patterns_version`。
- P9 把“`.testdata` 已生成且 manifest 自检通过”作为硬前置；生成失败或校验失败停止后续阶段，不得用空库/合成数据冒充真实分布。
- 发布后回归使用 `.testdata` 启动隔离实例，只对测试自建对象（`fixture-<runId>-` 前缀）做写操作并在 `finally` 清理。

## 9. 安全红线

- 不在仓库、日志、manifest、测试输出中写入真实值、生产 key、App Secret、口令；工具只打印表名/行数/错误类别。
- 不读取/复制生产 `secret.key`、`substore-data` 或配置。
- 不对真实 `v1.*` 做可逆编码或保留映射文件；夹具 key 每次生成。
- 生成工具只读源库；`data/` 与 `.testdata/` 均不入库。

## 10. 不兼容变更

本次为工具内部行为收紧，不修改业务代码、路由、schema、前端或运行时依赖。当前常量以 `tools/fixture/constants.ts` 为准（`TOOL_VERSION=1.7.0`、`MASKING_RULES_VERSION=2026-12-28.1`、`SCAN_PATTERNS_VERSION=2026-11-10.7`）；1.5.0–1.6.0 的逐项变更见 git 历史，旧夹具按 §6 重新生成。

| 旧行为 | 新行为 |
|---|---|
| `TOOL_VERSION=1.6.0`、规则版本 `2026-12-03.1`；源库只接受 2.10.2 的 41 表 | `TOOL_VERSION=1.7.0`、规则版本 `2026-12-28.1`；表清单/列清单/脱敏矩阵对齐迁移全链 72 表（001–024 重放），2.10.2 旧库与中间版本库一律拒绝；旧夹具必须重新生成 |
| `family_services`/`family_service_checks`/`tvbox_cache` 属矩阵 | 三表已随 3.0 删除，从表清单/矩阵/保留清单/列清单/脱敏器注册表/结构化列清单移除 |
| 夹具工具测试用 `test/fixtures/2.10.2/schema.sql` 建合成源库 | 用 `initDb` 重放迁移 001–024 建合成源库；`test/fixtures/2.10.2/**` 冻结夹具保留，仅服务 3 个 legacy 用例与「41 表库拒绝」负向用例 |
| 无派生一致性断言 | 新增 `test/fixture-schema-derived.test.ts`：表/列/注册表与迁移重放 + 结构基线四方比对，漂移即红 |
| precheck 表集合拒绝路径无测试 | 新增 `test/fixture-precheck-paths.test.ts`：通过路径 + 7 条拒绝路径（旧库/缺表/多表/换名/缺列/损坏/非空 sidecar）逐条断言退出码与输出目录不存在 |
| 30 张 3.x 新增表不在矩阵（4.x 快照必然被拒） | 逐表显式动作：`app_meta`/`auth_sessions`/`aggregate_access_keys`/`pat_tokens`/插件三表/AI 工作台十二表/统计测速三表/维护窗口与状态页三表/AI 采样/去重状态六表/迁移簿记 |
| `settings` 未登记 4.x 新增敏感形状键 | 登记 `monitor_status_page_slug`/`monitor_status_page_token_cipher`/`monitor_status_page_token_hint`/`speedtest_target`（T1-8 部分，全量派生清单另行立项） |
| 暂存目录 `<out>.tmp-<pid>-<rand>` 在仓库内 | 暂存/备份移出仓库到 `os.tmpdir()`，带 marker 可清理 |
| `--manifest` 可在任意路径（含仓库外） | 必须是 `--out` 内直接文件，且不能覆盖源库/DB/key |
| `--force` 仅检查目录存在 | 还校验本工具 manifest/marker/rules 版本，混合用户文件拒绝且不删除 |
| 未声明列/未知 kind/损坏 JSON 可能保留原文 | 一律 fail-closed 清空或最小化，并记 `allowed_clears` |
| `mcp_profile_tools`/`mcp_tool_prefs`/`mcp_aggregation_tools` 的工具名按 profile/server seed 生成，同组多工具会映射成同一哨兵并触发 UNIQUE 冲突 | 工具名按原始名自身派生，同组多工具各自唯一；同名跨表仍一致 |
| `mcp_tokens.tool_scope` 中不带 `__` 的裸工具名按 token 行 seed 映射，与工具表不一致 | 裸工具名也走同一工具名映射（R6 跨表一致） |
| 10 位工具名哨兵 hash 碰撞无兜底 | 按原始名追加确定性 12 位后缀，保持哨兵形状且不依赖随机 |
| `MASKING_RULES_VERSION=2026-11-10.1` | `MASKING_RULES_VERSION=2026-11-10.2`（工具名规则变化，旧夹具需重新生成） |
| `TOOL_VERSION=1.4.0`、规则版本 `2026-11-10.3` | `TOOL_VERSION=1.4.1`、`MASKING_RULES_VERSION=SCAN_PATTERNS_VERSION=2026-11-10.4`；旧夹具必须重新生成 |
| `access_logs.variant` 混合文本（`Name https://...`/`Name user@...`）只做片段替换，保留英文/拼音姓名 | 除 JSON/UA/严格哨兵/`SAFE_ENUM_VALUES` 外整串 `mapName`；`v2`/`regular`/`model-tier-a`/数字串不再逐字保留（需重新生成夹具） |
| `holiday_cache.papers_json` 根数组/空键字符串只做片段替换 | 根/空键字符串整值映射；纯 URL 走 URL 脱敏，严格哨兵/公开枚举/固定日期数字保留；自由文本标题不再逐字保留 |
| `subscription_checks.content_type` 属公开枚举且原样保留 | 移出公开枚举与保留列，按 S 敏感列处理：媒体类型必须在公开白名单（`text/plain`、`text/html`、`text/yaml`、`text/xml`、`application/json`、`application/xml`、`application/yaml`、`application/x-yaml`、`application/octet-stream`），其余参数/自由文本丢弃，语法合法但未列入白名单的类型、非法/超长值一律归一到 `application/octet-stream`；规范化后与源值相同的 MIME 不再作为等值整值或片段 token，非规范值中的长 token/URL/密钥片段仍抽取比较 |
| JSON 包裹形态（variant/papers 的未知/普通键）对混合文本 `Name https://...`/`Name user@...` 只做 URL/邮箱片段替换，周边英文/拼音姓名保留 | 普通/未知键自由文本整值映射；仅纯 URL、纯 UA、严格哨兵、公开枚举与固定安全标量可保留；JSON 结构、键名与数组长度不变（R7） |
| `settings.client_labels`/`ai_model` 等 settings 自由文本原样复制；C1 只审计 `settings.key` | `client_labels` 解析 JSON 保留 `family`/`confirmed`/条目数，`label` 映射；`ai_model` 仅保留公开模型名，否则映射；其余 settings 未知自由文本整值映射；C1 新增 `settings_values` 对 `client_labels`/`ai_model` 做值审计，非哨兵/非允许形状 exit 2 且只输出 key/长度 |
| C1 只校验 manifest 版本字段存在 | `tool.version`/`masking_rules_version`/`patterns_version` 必须等于当前常量，旧版本 exit 2 |
| `TOOL_VERSION=1.4.1`、规则版本 `2026-11-10.4` | `TOOL_VERSION=1.4.2`、`MASKING_RULES_VERSION=SCAN_PATTERNS_VERSION=2026-11-10.5`；旧夹具必须重新生成 |
| `isPublicModelName` 用无边界的公开前缀正则（`gpt-`、`qwen`、`o1/o3`、`llama` 等），`gpt-Alice-private`/`qwen-Alice` 等公开前缀 + 私有后缀被当作公开名保留，脱敏/C1/等值三处一致放行 | 改为 `PUBLIC_MODEL_NAMES` 精确白名单（trim + 小写后完全相等），只含产品文档/界面展示的模型；未列出/自定义/公开前缀 + 私有后缀一律映射为名称哨兵；脱敏、C1 `setting_model_name`、等值豁免共用同一判定（RP-12b）；旧夹具必须重新生成 |
| `TOOL_VERSION=1.4.2`、规则版本 `2026-11-10.5` | `TOOL_VERSION=1.4.3`、`MASKING_RULES_VERSION=SCAN_PATTERNS_VERSION=2026-11-10.6`；旧夹具必须重新生成 |
| `TOOL_VERSION=1.4.3`、规则版本 `2026-11-10.6` | `TOOL_VERSION=1.4.4`、`MASKING_RULES_VERSION=SCAN_PATTERNS_VERSION=2026-11-10.7`；旧夹具必须重新生成 |
| `header`/`headers` 的 JSON 字符串按普通敏感标量整值判定（全哨兵也命中） | 仅这两个键在字符串以 `{`/`[` 开头时窄口径递归：头名必须是 RFC 7230 token（非 ASCII/冒号/空格等计命中），叶值只允许严格哨兵/固定 UA 哨兵/空串/`null`/布尔/元数据键上的安全短数字；畸形 JSON、非对象/数组、任一非哨兵字符串/长数字/URL/邮箱/电话/自由文本计 `structured_secret`；其它敏感键不递归 |
| 等值检查按整列原值/JSON 键名/URL scheme/query 键/文本头名参与比较 | 输出侧只扫值：JSON/OPML 叶值（`header`/`headers` 字符串继续下钻，只取头值）、URL host/path/query 值（不含 query 键）、文本 header 冒号后的值；命中区间完整落在公开跨度（严格哨兵/公开 MIME/公开模型名/UA 签名/公开枚举/公开路由/scheme）内才跳过，跨边界（`textAlice`/`Alicehttps`）仍命中 |
| 源 token 抽取把 `https:` 当 `key:value`、把 URL/结构性公开词收入 token 集 | 跳过 URL scheme 伪 pair；只排除与 URL scheme、公开 MIME 组件、公开模型名、UA/HTTP header 词、公开枚举/路由/JSON 结构键**精确相等**的 token；私有 token、长 hex、域名仍保留并参与比较 |
| URL/代理 path 的 query 键名原样保留 | 默认 fail-closed 映射为 `qk<8hex>`（同键同映射，保留参数顺序与重复键结构），仅 `PUBLIC_QUERY_KEYS` 显式白名单保留公开结构键；query 值仍映射为 `q<8hex>` 哨兵 |
| 敏感键 + 对象值（`token: {"v":"..."}`）跳过 `structured_secret` | JSON/对象容器本身不计数，递归检查叶值；嵌套秘密、`header` 头对象叶值、解析失败对象均 fail-closed 计残留 |
| 文本 header 头名按冒号前片段保留（`session=abc:def` 可能保留 `session=abc`） | 头名必须是 RFC 7230 token；裸 Cookie（含冒号）整串替换，非 ASCII/非法头名/无冒号折叠行整行或整段替换 |
| C1 根/空键字符串不检查（根数组裸字符串、`{"": "..."}`） | 新增 `json_root_string` 违规；根 URL/严格哨兵/公开枚举/固定安全标量/空串仍放行 |
| 扫描/脱敏 URL 识别大小写敏感 | `HTTP://`/`Https://`/`hTtP://` 与 `https://` 一致处理 |
| 扫描允许主机仅 `*.example.test` | 额外允许 RFC 2606 保留的 `example.test` 本身，以及 `fx-<8hex>` 兜底路径段 |
| 敏感键 + 短数字/布尔/对象值（`tokenId: 3`、`header: {}`）计 `structured_secret` | 敏感键的计数/布尔/公开枚举/空容器值不再计凭据；对象叶值与真实长 token 仍命中 |
| 等值检查按整列原值扫描、短 token 3 字符起 | 只扫结构化叶子、跳过公开枚举与 E/R 列、非纯字母子串最短 4 字符；整值 3 字符仍命中 |
| JSON 源值按原始串额外抽取键名/结构 token | JSON 源值只走 `walkJson` 叶值抽取，键名不进入 token 集合 |
| 保留列/已知非敏感键只做键名判定 | 增加值级审计：自由文本、非白名单 URL/IP/UA/邮箱/短 token 计违规并 exit 2 |
| manifest 仅作为可选证据，不校验实际文件 | manifest 必须存在并与 DB SHA/bytes、key SHA/bytes/权限/路径绑定；不一致或缺失 exit 2，且不得跳过 v1 解密 |
| `--manifest` 可在任意路径（审计时） | 默认必须与 DB 同目录；仅 `--allow-manifest-outside` 显式放行，部署门禁不得使用 |
| `aggregates` 旧 `collection` 列 | 已由迁移 024 删除；组合订阅名称按跨表一致性映射 |
| Legado/TVBox 公开结构键可能被未知键告警 | 白名单覆盖常见书源/影视仓键；真实形状可过，未知键仍 fail-closed |
| 残留检查只按敏感列正则匹配 | 按源敏感值扫描输出所有文本列，按表/列/计数报告 |
| raw 注释原样保留、OPML 注释不处理 | 注释体统一替换为哨兵并计数；未闭合 OPML 注释 fail-closed |
| JSON 未知键按长度/无空白/非中文放行 | 仅显式保留键+固定枚举白名单可保留，其余 fail-closed 并计数 |
| `ai_endpoints` 保留原对象额外字段 | 只重建 `{type,path,method}`，额外字段/非法项丢弃并计数 |
| 残留命中只出现在运行报告 | `sensitive_equality_hits` 同时写入 manifest 的 `scan`/`masking`，quiet 摘要带 `equality_hits` |
| 源库只拒绝非空 WAL/SHM | 同时拒绝非空 `-journal`；临时目录删除需 marker 双字段匹配 |
| helper 直接 `path.join(dir, manifest 文件名)` | 校验 basename/目录包含/普通文件，拒绝穿越与符号链接 |
