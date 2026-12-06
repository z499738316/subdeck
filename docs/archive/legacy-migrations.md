---
status: archived
owner: dev
updated: 2026-12-06
canonical_for: []
supersedes: []
---

# 历史迁移说明（已过期）

> 归档：以下内容来自 4.1 之前的当前文档，仅用于追溯历史升级路径；不再作为当前操作规范。

## 早期版本升级提示

> 从 1.7.x 升级时，旧的「影视仓聚合」资源会在首次启动时自动迁移为 `kind='tvbox'` 的聚合配置，保留名称、访问密钥、发布状态、公开 slug 与 TVBox 聚合缓存；旧资源记录随后删除。启动日志会打印迁移数量，迁移前建议备份数据目录。

> 从 1.18.x 升级到 1.19.x 时，旧的「代理规则」资源会在首次启动时自动并入「规则」大类并标记为代理规则子类型；代理规则链接使用 `/rules/proxy/<slug>`，旧的 `/rules/<slug>.list` 不再提供，已有客户端需改用新地址。旧的规则聚合按代理规则处理。书源净化规则与书源目录规则是新增子类型，分别发布在 `/rules/replacerule/<slug>.json` 与 `/rules/tocrule/<slug>.json`。

## 资源发布口径升级与数据转换（2.7.0 一次性）

### 资源发布口径升级与数据转换

本版本起资源不再直接发布，升级会在**备份完成后**自动执行一次性数据转换（设置标记 `publish_conversion_v1`，重复启动不会重复执行）：

- **旧资源直链**：`/rules/...`、`/tvbox/<资源slug>.json`、`/booksource/<资源slug>.json`、`/opml/<资源slug>.xml`、`/raw/<资源slug>.txt` 全部 404，不做 301/302、别名或旧 token 直链。
- **未接入聚合的资源**：自动创建单资源聚合并沿用旧访问密钥（名称 `{资源名} · 单资源`），资源 `access_token` 随后清空；已有启用聚合覆盖的资源只清空 token、不新建。旧 token 逐字节拷贝到新聚合；AI 资源没有旧 token 时生成 `sk-` + 48 位字母数字的访问密钥（51 字符）。新生成的访问密钥均为该格式，旧聚合 / 订阅 token 继续有效。
- **旧 AI 数据**：上一版本已把旧单模型/旧端点/旧价格/旧密钥转换为新模型行与有序密钥；本版本只对仍为空的模型列表兜底，不覆盖已有有效 `ai_models`。旧列保留供回滚读取，界面与 API 不再展示/使用。
- **同 base URL 的 AI 资源合并**：发布转换之后执行一次性合并（设置标记 `ai_base_url_merge_v1`）。按规范化 base URL（trim、去末尾 `/`、host 小写）分组，只有组内多于 1 个 `ai_model` 资源才合并；单资源与无效 URL 不动。新资源名为 `AI 集群 · <host>`，模型行按 `model + 有效类型` 去重（映射并集、同名映射按资源内唯一保留首处、端点/价格取首条、启用任一），组内密钥按旧顺序去重后成为有序池；旧资源只写 `merged_into` 归档、不删除，资源列表/计数与 AI 工具不再显示，按 id 的详情与版本历史仍可读。所有 AI 聚合的目标自动改指新资源并按 `(资源, 模型, 类型)` 去重（保留较高优先级/权重）；聚合公开链接、模式、预算与旧配置键不变。整个合并单事务执行，失败回滚且不写标记；重复启动结果一致。备份沿用发布转换在同一次启动生成的备份。
- **缓存**：清空 `aggregate_tvbox_cache`，避免升级后继续下发含资源直链/旧 token 的旧 body；`aggregates.cached_content` 只用于展示缓存字节数、不对外输出。2.7.0 起另有独立一次性迁移（标记 `subscription_content_cache_clear_v1`）清空 `subscription_content_cache`：即使存量库已有 `publish_conversion_v1` 也会执行一次；有行时先备份，失败不删除、下次启动重试；普通重启不清空。清空后首次成功公开请求重新写入快照。
- **备份**：转换前在 `DATA_DIR` 生成 `subdeck.db.bak-publish-<时间戳>` 与配套 `secret.key`（0600，`integrity_check=ok`）；备份失败则零写入、不写标记、下次启动重试。迁移不删除资源/聚合/设置/管理员/密钥。
- **客户端动作**：把旧资源直链改为对应聚合链接；整包中的 `rule-providers` 会自动变为 `/profile/<slug>/rule/<key>`，重新拉取 profile 即可；TVBox 多仓中的本机单配置子地址会变为 `/tvbox/<聚合slug>/source/<key>.json`，重新拉取索引即可。同 base URL 的 AI 资源合并后，AI 聚合公开地址不变，AI 客户端无需改链接；管理端 AI 模型列表只保留合并后的集群，旧资源仅归档保留。
- **回滚**：转换成功后资源 token 已清空，单独回滚旧镜像会让旧直链失去 token 保护，因此默认只前滚；确需回滚必须同时恢复迁移前数据备份并经用户确认（会丢失备份后的写入）。转换失败时停止新版本并按部署回滚预案处理。


## 既有 slug 全量重随机迁移（P8-R3）


P8-R3 提供一次性离线迁移，把所有既有公开路径重随机为 `<前缀>-<8位小写 base36>`。**旧公开链接全部失效并返回 404，不提供 301/302、别名或历史查询**；只改 slug 与必要派生数据，对象 ID、关联关系、业务配置与 Token 凭据不变。

```bash
node scripts/migrate-slug-rerandom.js            # 默认 --dry-run：只读，不写 DB/文件/备份/标记
node scripts/migrate-slug-rerandom.js --report   # 只读 DB，写 0600 旧→新清单（输出 plan_sha256）
node scripts/migrate-slug-rerandom.js --apply --plan data/slug-rerandom-<timestamp>.json --plan-sha256 <report 输出的 64 位 sha256>
node scripts/migrate-slug-rerandom.js --recover  # 只补“已提交但报告未落盘”的报告
```

- **冻结计划**：`--report` 生成的 JSON（schema `subdeck.slug-rerandom`）可直接作为 `--apply --plan <json>`。apply 在备份前读取并校验 schema、mode、条目，逐条比对 `table/id/kind/rule_type/aggregation_id/hidden/old_slug` 与当前 DB 源完全一致；校验 `new_slug` 合法、唯一、非保留字、`new != old`、新集合与旧集合不相交。任何不一致立即非零中止，不备份、不写 DB、不生成报告；事务内只使用报告冻结的旧→新值，不再重新随机。生产 apply 必须同时提供 `--plan-sha256`，脚本按文件原始字节计算 sha256 并与 `--report` 输出的 `plan_sha256` 比对；缺失返回 `PLAN_SHA256_REQUIRED`、不符返回 `PLAN_SHA256_MISMATCH`，都在备份前中止。`--plan` 必须是普通文件、非符号链接且 ≤32 MiB（`PLAN_FILE_TOO_LARGE`）；生产 apply 还要求权限不宽于 0600（`PLAN_FILE_MODE`）且属主为当前执行用户（`PLAN_FILE_OWNER`），副本模式仅告警。
- **生产目标**：默认 DATA_DIR、`--db-kind prod`、显式 `--db`（默认按生产处理）的 `--apply` 必须提供 `--plan` 与 `--plan-sha256`；副本演练必须显式 `--db-kind copy`，可以不带 `--plan`，但报告与 stdout 会标注“非预审计划”并输出 `PLAN_NOT_REVIEWED` 警告。生产 apply/recover 仍需 `--confirm-production` 与 `SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1` 双重确认；realpath 或 dev/ino 命中默认生产库同样按生产处理，硬链接/别名命中 `SUBDECK_REALTEST_DIR` 指向的真库母本一律拒绝。`--report` 也拒绝在该母本目录或 `SUBDECK_REALTEST_DIR` 指向的目录写报告（realpath/dev/ino 命中，`REALTEST_TARGET_FORBIDDEN`），并在任何 chmod/写文件之前完成检查。
- **备份与密钥**：备份目录 `backups/pre-slug-rerandom-<timestamp>/`（0700，文件 0600）包含 `VACUUM INTO` 的 DB、`secret.key`、`manifest.json` 与 `SHA256SUMS`。备份目录用非递归 `mkdir` 独占分配；同毫秒并发进程会自动改用 `-2`、`-3`…，失败进程只清理自己创建的目录，绝不覆盖或删除其他进程的备份。`secret.key` 默认必须存在，缺失时在创建备份目录前中止且 DB 不变；仅 `--allow-missing-secret-key` 允许继续，并在 manifest、报告与 stdout/stderr 输出 `SECRET_KEY_MISSING` 显著警告。备份失败会清理未完成的备份目录。
- **停写与 WAL**：生产 apply 默认启用 `--require-quiet`（副本可显式加）：要求无活动写连接、无未 checkpoint 的 `-wal`，非空 `-shm` 也视为未停写；快照/备份/事务前都会比较主库与 WAL 内容哈希，发现变化立即中止。提交并关闭连接后执行 `PRAGMA wal_checkpoint(TRUNCATE)`，成功后才计算最终 `sha256_after`；checkpoint 失败或仍有活动读者时保留 0600 临时报告并明确报错，修复后执行 `--recover`。`--recover` 同样先 checkpoint 再计算哈希，不把不完整的主文件哈希当作最终值。生产执行顺序固定为：停服务 → 备份并 `PRAGMA wal_checkpoint(TRUNCATE)` → `--report` → 再次 `PRAGMA wal_checkpoint(TRUNCATE)` 并确认无 `-wal`/`-shm` → `--apply --plan --plan-sha256`；`--report` 结束时如仍检测到 `-wal`/`-shm`，会在报告 warnings 与 stderr 输出 `REPORT_SIDECAR_PRESENT`（只提示，不删除、不改变只读行为）。
- **标记与重复执行**：首次 `--apply` 在同一事务内写入 `settings.slug_rerandom_marker`，事务内会再次读取并断言 marker 与停写基线。之后再次 `--apply` 会以 `SLUG_RERANDOM_ALREADY_APPLIED` 拒绝且不改数据；确需再次全量重随机必须显式加 `--force-rerandom`，仍会校验冻结计划。
- **报告**：文件名 `slug-rerandom-<timestamp>.json|.md`，权限 0600。副本目标的所在数据目录在写入前会 chmod 0700（失败则显著告警）；生产目标只检查并输出 `REPORT_DIR_MODE` 警告，不自动修改共享数据目录权限。JSON 逐条列出 `table/id/old_slug/new_slug/old_path/new_path/client_action`，不含名称、Token、密钥或配置原文；`plan_sha256` 是 `--report` 的 stdout/JSON 输出字段（**不在报告 JSON 内**），取最终 JSON 文件原始字节的 sha256，可直接用 `sha256sum <report.json>` 复算，作为生产 `--apply --plan-sha256` 的审阅锚点。Markdown 单元格会转义 `|`、换行与反引号。`--recover` 只接受该 schema，校验 marker run_id、条目数、路径推导与当前库 new_slug，且不会重新迁移；临时/正式报告必须是 0600、属主为当前进程用户的普通文件，否则以 `RECOVER_REPORT_UNTRUSTED` 拒绝。提交后仍无法证明 `old_slug` 等于迁移前真值，这是保留残余风险。
- **报告产物生命周期**：报告先写入隐藏临时文件，实际路径为 `data/.slug-rerandom-*.tmp-*`（点开头，普通 `data/slug-rerandom-*` glob 匹配不到），记录事务内的报告内容，进程崩溃/中断后供 `--recover` 使用，**不得删除**。最终 `.json` / `.md` 由 `openSync(..., 'wx')` 以 0600 空文件独占占位；进程在事务前或写临时报告前中断时会残留 0 字节占位，`--recover` 只发现空占位、没有对应临时文件时返回 `RECOVER_PLACEHOLDER_ONLY` 且不删除任何文件，需人工确认无对应 `.tmp-*` 临时文件后再清理。正式报告以非空 JSON 为准；P9 apply 前确认数据目录没有 0 字节占位与 `.tmp` 残留，有临时残留先按错误提示 `--recover` 或人工判断，不要盲目清理。
- **Token 不变**：迁移不轮换、不创建、不补齐任何 Token / 访问密钥；唯一例外是聚合 Token 的 `tool_scope` 成员前缀随 MCP 成员 slug 同步重写（属于派生数据修正，不是轮换 Token），受限 Token 迁移后仍能调用同一批逻辑工具。
- **历史家庭状态页三态（仅供追溯）**：已有 slug 行 → 更新为新 slug；`family_status_page_enabled=1` 但缺少 slug 行 → 生成 `status-<8位小写 base36>` 并插入 settings 行；未启用且无 slug 行 → 不生成条目。首次 apply 若同时插入家庭 slug 行与 marker，settings 行数为 +2；其余表行数不变。家庭服务已下线，上述行保留但不读写。
- **派生缓存**：TVBox 聚合缓存与遗留聚合内容缓存与 slug 更新在同一事务内失效，避免 TTL 内继续返回内嵌旧地址的内容。
- **旧入口**：`scripts/migrate-slugs.js` 保留为历史入口但已被 R3 取代；检测到 R3 标记后拒绝 `--apply` / `--recover`（返回 `SLUG_RERANDOM_ALREADY_APPLIED`），只允许只读的 `--dry-run` / `--report` 用于诊断。
- **生产执行**：P9 生产 `--apply` 前必须完整备份数据库与 `secret.key`；2.0.0 发布批次严格按以下顺序执行：停服务 → 备份并 `PRAGMA wal_checkpoint(TRUNCATE)` → `--report` → 再次 `PRAGMA wal_checkpoint(TRUNCATE)` 并确认无 `-wal`/`-shm` → 用户逐条审阅旧→新清单后明确确认 → `--apply --plan <report.json> --plan-sha256 <plan_sha256>` 冻结执行；**禁止并发执行 `--report` 或 `--apply`（同一时刻只允许一个迁移/报告进程）**；apply 前先用 `--report`/`--dry-run` 核对 `database.kind=prod`（`kind=` 在 apply 完成后才输出），生产库不得标成 `--db-kind copy` 绕过生产门禁，发现不符立即停止；`COMMIT` 报错时不要重跑或清理，先核对 `settings.slug_rerandom_marker` 与 DB 实际状态（事务是否已提交、slug 是否已变），保留报告、备份与临时产物，必要时人工判断后执行 `--recover` 补报告，仍无法确认时按整库恢复流程还原备份；不要删除 `data/.slug-rerandom-*.tmp-*`，`--recover` 只补报告、不是回滚。回滚按上面的恢复流程整体还原备份。
- **客户端**：按报告逐条替换订阅、规则、TVBox、书源、OPML、`/ai/` 与 `/ai/<slug>/v1/*`、MCP 与状态页地址；MCP 客户端还必须重新拉取 `tools/list`，因为成员 slug 变化会改变工具名前缀；Token 端点为 `Token 与端点绑定不匹配` 时返回 403 `token_endpoint_mismatch`，端点停用返回 403 `endpoint_disabled`。

正常使用不受影响：改名不影响链接、聚合成员调整不影响链接、复制 / 编辑不改变 slug；以上规则仅在执行一次性全量迁移时例外。

## ConfigDeck 迁移（历史）

从旧版 ConfigDeck 升级时，容器名由 `configdeck` 变为 `sub-deck`；旧版本首次启动会尝试把 configdeck 数据迁移为 Subdeck 数据。该迁移链路已不在当前代码中，2.10.2 及之后版本按 `docs/migrations/3.0-upgrade.md` 显式迁移。
