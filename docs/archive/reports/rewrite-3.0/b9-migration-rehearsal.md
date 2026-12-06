---
status: archived
owner: dev
updated: 2026-12-06
canonical_for: []
supersedes: []
---

# 3.0-B9 迁移/备份/恢复/回滚演练（B9-AC-03）

- 基线：`91be1b7`（`feat/fastify-3.0`），应用版本以 `package.json` 为准（`3.0.0`）。
- 范围：2.10.2 → 3.0 一次性迁移、冷备份、`secret.key` 放回与 `db-migrate` 幂等、只读校验、恢复/回滚、六类失败矩阵；两轮输入（合成夹具、`.testdata` 副本）。
- 非范围：启动 2.10.2/3.0 服务做登录/公开链接/MCP/AI/监控冒烟；生产数据；全量门禁；代码修改。

## 0. 结论摘要

演练通过，未发现产品缺陷，未修改任何产品源码/夹具。

1. 合成夹具（41 表）迁移退出 0：22 张复制表（21 张显式复制表 + `settings`）逐表行数一致，17 张派生/历史表目标 0 行，`audit_logs` 2=2，`settings` 复制 6 键、跳过 4 个旧 marker，`family_*` 不迁移；目标 42 张表（41 张 baseline 业务表 + `schema_migrations`），`integrity_check=ok`、`foreign_key_check` 0 行。
2. 9 个集合（slug / MCP member / Token 哈希 / 密文 / 订阅名 / 监控目标）逐项 SHA256 一致；11 个密文位置的密文集合逐项一致（共 12 条样例，不重加密）；3 组时间戳集合一致。
3. `app_meta` 为 `schema_origin=migrated-2.10.2`、`baseline_version=001`、`source_sha256` 与源文件一致、`migrated_at` 为 ISO 时间；迁移器不写目标 `secret.key`（放回原 key 后 SHA256 与源 key 一致）。
4. 同源重复迁移退出 0、`status=already_migrated`、目标 DB SHA256 不变；不同源指向已迁移目标退出 1、不覆盖。
5. 恢复/回滚：`db-restore --force` 退出 0，目标回到 2.10.2 结构（41 表、含 `family_*`、无 `schema_migrations`），计数与备份 manifest 一致、key 与备份严格配对、12 条密文样例全部可解密；生成 1 个 `pre-restore-*` 备份（700）。非空目标不带 `--force` 退出 2 且不覆盖。
6. 失败矩阵 6/6 符合预期：每类退出 1、目标不发布或保持原样、源主库 SHA256 不变；每类失败后用同一冷备份对新临时目标恢复退出 0、41 表可恢复。
7. `.testdata` 副本轮次同样完成备份/迁移/幂等/校验/恢复；与合成夹具的差异仅为 `host_install_links` 行数 1 vs 0（总行数 54 vs 53），manifest 工具版本为 `1.6.0`。该夹具只读自检退出 2：结构/manifest/权限/临时目录/密文/原始内容/JSON/settings/AI endpoints 均通过，未通过项为内容白名单类（`preserved_columns` 14、`key_names` 4、`fixture_shapes` 2）以及副本不在 git 仓库时的 `git_unavailable`，详见 §6。
8. 临时目录已全部删除，系统临时目录下无本任务残留；`.testdata` 三个原件 SHA256 与演练前一致；未访问生产、未使用 `--allow-data-root`。

## 1. 输入与边界

| 输入 | 内容 | 说明 |
| --- | --- | --- |
| 合成夹具（主） | `test/fixtures/2.10.2/seed.mjs` 的 `createFixture({dir})`，schema 来自 `test/fixtures/2.10.2/schema.sql` | 41 表、54 行、`journal_mode=DELETE`；key 每次随机 32 字节（0600）；全部值为哨兵/`example.test`/`TEST-NET` |
| `.testdata` 副本（追加） | `.testdata/subdeck.db` + `secret.key` + `manifest.json` 的副本 | 2.10.2 脱敏/合成夹具（fixture-snapshot `1.6.0`），41 表、53 行、507904 字节；不是生产分布，只用于验证同结构夹具的可迁移性 |
| 备份 | `scripts/db-backup.mjs` 对两轮输入分别生成 | 冷备份；VACUUM INTO 快照 + `manifest.json` + `SHA256SUMS` + key 副本 |
| 目标 | 每步独立 `mktemp -d` 临时目录（700） | 不指向根、`/data`、仓库 `data/`；不使用 `--allow-data-root` |

临时目录纪律：全部位于 `mktemp -d` 创建的 `$BASE` 下（700）；`$FIXTURE`/`$TESTDATA` 的 DB/key 为 600；只读打开源；不读写生产 `subdeck.db`/`secret.key`；不把夹具复制进仓库；报告只写计数/表列名/键名/SHA256/退出码。

变量约定：`$BASE` 临时根，`$FIXTURE` 合成夹具，`$BACKUP_PARENT`/`$BUNDLE` 合成冷备份父目录/备份目录，`$TARGET` 合成迁移目标，`$TESTDATA` `.testdata` 副本目录，`$AUDIT_REPO` 隔离审计用临时 git 仓库，`$TT` `.testdata` 迁移目标。

## 2. 命令与退出码

### 2.1 第一轮：合成夹具

| # | 命令（变量形式） | 退出码 | 关键输出 |
| --- | --- | --- | --- |
| 1 | `node --input-type=module -e "createFixture({dir:\$FIXTURE})"` | 0 | 41 表；`integrity=ok`；源 DB SHA256 前缀 `fa59ce79cea80303` |
| 2 | `node scripts/db-backup.mjs --data-dir "$FIXTURE" --out "$BACKUP_PARENT/bundle"` | 0 | `backup=bundle tables=41 db_bytes=507904 db_sha256=6feac65753d75939… warnings=0` |
| 3 | `node scripts/migrate-2.10.2-to-3.0.mjs --source-db "$FIXTURE/subdeck.db" --key-file "$FIXTURE/secret.key" --data-dir "$TARGET" --report "$TARGET/migration-report.json"` | 0 | `status=migrated`；`copy_tables=22`；`set_digests=9`；`report=migration-report.json` |
| 3a | `sha256sum -c "$BASE/source.sha256"` | 0 | 源 DB `OK` |
| 4 | `cp "$FIXTURE/secret.key" "$TARGET/secret.key"; chmod 600 …` 后 `node scripts/db-migrate.mjs apply --data-dir "$TARGET"` | 0 | `skipped 001_baseline_3_0`、`applied=0 skipped=1` |
| 5a | 同源重复迁移（报告写到 `$BASE/idempotent-report.json`） | 0 | `status=already_migrated`；目标 DB SHA256 前缀 `cd72282ea4cb79bb` 前后不变 |
| 5b | 不同源（第二份合成夹具）指向已迁移目标 | 1 | `目标库已由另一个源库迁移而来，拒绝重复写入`；目标 DB SHA256 不变 |
| 6 | 只读校验脚本（`node:sqlite`，临时脚本在 `$BASE`） | 0 | 见 §3 |
| 7 | `node scripts/db-restore.mjs --backup "$BUNDLE" --data-dir "$TARGET" --force` | 0 | `restored=true integrity=ok`；`pre_restore=pre-restore-20261205T224450551Z`；`tables=41` |
| 7a | `node scripts/db-restore.mjs --backup "$BUNDLE" --data-dir "$TARGET"`（非空、无 `--force`） | 2 | `目标目录已有数据；如确认覆盖请使用 --force`；目标 DB SHA256 不变 |
| 8 | 六类失败注入（见 §4） | 各 1 | 目标不发布/保持原样，源 SHA256 不变 |
| 8a | 每类失败后 `db-restore --force` 到新临时目标 | 各 0 | 6/6 `tables=41` |

### 2.2 第二轮：`.testdata` 副本

| # | 命令（变量形式） | 退出码 | 关键输出 |
| --- | --- | --- | --- |
| 9a | `node tools/fixture-audit.mjs --db "$TESTDATA/subdeck.db" --manifest "$TESTDATA/manifest.json"` | 2 | 结构/manifest/权限/临时目录/密文/内容类多数通过；未通过项见 §6 |
| 9b | `node tools/db-backup.mjs --data-dir "$TESTDATA" --out "$BACKUP_TD/bundle"` | 0 | `tables=41 db_bytes=507904 db_sha256=3ae6f249c8ef02d6… warnings=0` |
| 9c | 同 §2.1#3 参数（源/目标换成 `$TESTDATA`/`$TT`） | 0 | `status=migrated`；`copy_tables=22`；`set_digests=9`；源 SHA256 不变 |
| 9d | 放回 key 后 `node scripts/db-migrate.mjs apply --data-dir "$TT"` | 0 | `applied=0 skipped=1` |
| 9e | 同 §2.1#6 的只读校验 | 0 | 22 表计数、9 集合、11 密文位置、3 时间戳全部一致 |
| 9f | `node scripts/db-restore.mjs --backup "$BACKUP_TD/bundle" --data-dir "$TT" --force` | 0 | `restored=true integrity=ok`；`tables=41`；计数/key 与备份一致 |
| 9g | 原件 SHA256 复核 | 0 | 三个原件与演练前一致（见 §7） |

## 3. 校验结果（合成夹具）

### 3.1 表与行

| 指标 | 源 | 目标 | 结论 |
| --- | --- | --- | --- |
| 表总数（不含 `sqlite_*`） | 41 | 42（41 张 baseline 业务表 + `schema_migrations`） | 符合预期；任务口径的“41 表”指 baseline 业务表 |
| `integrity_check` | ok | ok | 通过 |
| `foreign_key_check` | — | 0 行 | 通过 |
| 复制表逐表行数 | 22 张（21 张显式复制表 + `settings`） | 22 张 | 0 不一致 |
| 17 张派生/历史表 | 有源行 | 0 行（17/17） | 通过 |
| `audit_logs` | 2 | 2 | 通过 |
| `settings` | 10 行 | 6 行 | 复制 6，跳过 4 个旧 marker（`publish_conversion_v1`、`subscription_content_cache_clear_v1`、`ai_base_url_merge_v1`、`mcp_schema_version`） |
| `family_services`/`family_service_checks` | 各 1 行 | 不存在 | 跳过 |
| 目标伴随文件 | — | 无 `-wal`/`-shm`/`-journal` | 通过 |

### 3.2 集合 SHA256（排序后集合，前缀 16 位）

| 集合 | 条数 | SHA256 前缀 | 一致 |
| --- | --- | --- | --- |
| `resource_slugs` | 2 | `7043a4aebea008d3` | 是 |
| `aggregate_slugs` | 2 | `ada6943270a3cb7d` | 是 |
| `mcp_server_slugs` | 1 | `6f45d1e2a695d86d` | 是 |
| `mcp_aggregation_slugs` | 1 | `bef972b4960b10a4` | 是 |
| `mcp_member_keys` | 1 | `9ac8e816390cd9db` | 是 |
| `token_hashes`（hosts + mcp_tokens） | 2 | `41bd6623467c07dc` | 是 |
| `ciphertexts`（全部密文列与 settings 密文键） | 12 | `566ec03f1e1dc6d3` | 是 |
| `subscription_names` | 2 | `04408061c269e89b` | 是 |
| `monitor_targets`（target + summary） | 2 | `18be384d372b23ec` | 是 |

### 3.3 密文列逐位置（值不打印，只摘要）

| 表.列 | 条数 | SHA256 前缀 | 一致 |
| --- | --- | --- | --- |
| `resource_versions.payload_encrypted` | 2 | `a73a0113942b52cb` | 是 |
| `ai_upstream_keys.key_cipher` | 1 | `c9abb92d98be474e` | 是 |
| `subscription_access_tokens.secret_encrypted` | 1 | `298c506e644ca03f` | 是 |
| `notification_channels.config_encrypted` | 1 | `82682f0eb488e4a8` | 是 |
| `mcp_servers.config_cipher` | 1 | `285c3ec16859bd79` | 是 |
| `mcp_aggregation_servers.config_cipher` | 1 | `ef97a34cdd080f48` | 是 |
| `hosts.token_cipher` | 1 | `76619a63f53a65e0` | 是 |
| `service_monitors.target_cipher` | 1 | `395918ffbfa3c6c2` | 是 |
| `service_monitors.target_summary_cipher` | 1 | `297976d249dd7235` | 是 |
| `settings.ai_api_key` | 1 | `f3a5bab3209bbd38` | 是 |
| `settings.monitor_status_page_token_cipher` | 1 | `db855fd7dc1a2495` | 是 |

### 3.4 时间戳与元数据

| 项 | 条数 | SHA256 前缀 | 一致 |
| --- | --- | --- | --- |
| `resources.created_at` | 2 | `967b56381d0e7cea` | 是 |
| `resources.updated_at` | 2 | `6971f3d795469595` | 是 |
| `audit_logs.created_at` | 2 | `ee24b57a45d7e1d5` | 是 |

- 目标 `app_meta` 键：`app_version`、`baseline_version`、`migrated_at`、`migrator_version`、`schema_origin`、`source_sha256`、`source_table_count`。
  - `schema_origin=migrated-2.10.2`、`baseline_version=001`、`source_table_count=41`、`migrator_version=3.0-b2`；`migrated_at` 为 ISO 时间；`source_sha256` 为 64 位十六进制且等于源文件 SHA256。
- 目标 `secret.key`：迁移后、放回前不存在；放回后 SHA256 前缀 `90cf383562acf2d7`，与源 key 相同（迁移器不重写 key）。
- 目标 `subdeck.db` 600、迁移报告 600、目标目录 700；报告 JSON 不含 `$BASE` 路径、不含哨兵明文、不含 `v1.` 密文（严格匹配 0）；仅出现旧 marker 键名中的 `_v1` 字样与 `secret.key` 说明文本。
- 迁移报告：`status=migrated`；`checks={source_sha_unchanged:true, target_integrity:ok, foreign_keys:ok, autoincrement_tables:22, published:true}`；`hashes` 18 个键（9 集合 × count/sha256）；`counts.copy` 22 表；`settings={copied:6, skipped_markers:4}`；`mapping` 41 表；`settings_keys` 6 个键名；无路径/值/密文。
- 幂等报告：`status=already_migrated`，`checks={already_migrated:true, target_integrity:ok, source_sha_unchanged:true}`；`mapping` 41。

## 4. 幂等与失败矩阵

### 4.1 幂等/不同源

| 场景 | 退出码 | 目标 DB SHA256（前缀） | 结论 |
| --- | --- | --- | --- |
| 同源重复迁移 | 0（`already_migrated`） | `cd72282ea4cb79bb` 前后一致 | 不重复写 |
| 不同源迁移到已迁移目标 | 1 | `cd72282ea4cb79bb` 前后一致 | 拒绝覆盖；源 SHA256 不变 |

### 4.2 失败矩阵（每类独立副本、独立目标）

| 类别（稳定错误码） | 注入 | 退出码 | 目标是否发布 | 源主库 SHA256 | 失败后备份恢复 |
| --- | --- | --- | --- | --- | --- |
| `SECRET_KEY_MISSING` | 副本 key 重命名为 `secret.key.bak` | 1 | 否（目标目录无 `subdeck.db`） | 不变 | 退出 0、41 表 |
| `SECRET_KEY_INVALID` | 副本 key 截断为 16 字节 | 1 | 否 | 不变 | 退出 0、41 表 |
| `SECRET_KEY_MISMATCH` | 换成随机 32 字节 key | 1 | 否 | 不变 | 退出 0、41 表 |
| `MIGRATOR_SOURCE_WAL_PRESENT` | 副本旁创建非空 `subdeck.db-wal` | 1 | 否 | 不变（sidecar 保留） | 退出 0、41 表 |
| `MIGRATOR_ASSET_JSON_INVALID` | 副本 `resources.ai_endpoints`（ID 1）改为非法 JSON | 1 | 否 | 不变 | 退出 0、41 表 |
| `MIGRATOR_TARGET_DIFFERENT_SOURCE` | 目标先由另一源迁移成功，再用本源迁移 | 1 | 目标保持原样（已有其他源 DB，未覆盖；首次迁移退出 0） | 不变 | 退出 0、41 表 |

- 资产 JSON 失败输出报告表/列/ID（`resources`、`ai_endpoints`、`ID 1`），不回显原值；其余类别错误消息不含路径/密钥/密文。
- 前 5 类失败发生在目标发布前；目标目录由演练脚本预先创建，失败后仅保留空目录，无 `subdeck.db`。
- 6 次失败后恢复均使用第一轮 `$BUNDLE` 到新的空临时目标，证明冷备份在失败路径后仍可恢复。

## 5. 备份与恢复/回滚

| 项 | 结果 |
| --- | --- |
| 备份命令 | `node scripts/db-backup.mjs --data-dir "$FIXTURE" --out "$BACKUP_PARENT/bundle"`，退出 0 |
| 备份内容 | `subdeck.db`、`secret.key`（32 字节）、`manifest.json`、`SHA256SUMS`；`tables=41`、`warnings=0`、`integrity=ok`、`foreign_keys=ok` |
| 备份权限 | 父目录 700、`bundle` 700；4 个文件均 600 |
| 备份快照 SHA256 | `6feac65753d75939…`（VACUUM INTO 重排页，故不等于源 DB `fa59ce79cea80303…`；行数/完整性已校验） |
| 恢复命令 | `node scripts/db-restore.mjs --backup "$BUNDLE" --data-dir "$TARGET" --force`，退出 0 |
| 恢复结果 | 41 表、无 `schema_migrations`、含 `family_*`（2 表）、`integrity=ok`、`foreign_key_check=0`、41 表计数与备份 manifest 全一致 |
| 恢复后 DB/key | DB SHA256 = 备份快照 `6feac65753d75939…`；key SHA256 与备份 manifest 一致；12 条密文样例解密失败 0；DB/key 均 600 |
| `pre-restore` | `$TARGET/backups/pre-restore-20261205T224450551Z`（700）；为 3.0 目标恢复前冷备份 |
| 非空无 `--force` | 退出 2，目标 DB SHA256 不变 |
| 回滚结论 | 3.0 目标可整体恢复为 2.10.2 DB+key；`pre-restore-*` 保留回滚点；未做原地降级 |

## 6. `.testdata` 副本轮次、差异与风险

### 6.1 与合成夹具的差异

| 项 | 合成夹具 | `.testdata` 副本 |
| --- | --- | --- |
| 表数 | 41 | 41 |
| 总行数 | 54 | 53 |
| 行数差异 | `host_install_links=1` | `host_install_links=0` |
| `audit_logs` | 2 | 2 |
| `settings` | 10 行（复制 6、跳过 4） | 10 行（复制 6、跳过 4） |
| DB 字节数 | 507904 | 507904 |
| 源 DB SHA256 前缀 | `fa59ce79cea80303` | `e88ff6ee8a57fdcf` |
| key SHA256 前缀 | `90cf383562acf2d7` | `000da18f7758c61a` |
| manifest 工具 | seed.mjs（合成） | fixture-snapshot `1.6.0`，masking_rules `2026-12-03.1`，`secret_key.generated=true` |

第二轮迁移/幂等/恢复结果与第一轮一致：`status=migrated`、`copy_tables=22`、22 表计数 0 不一致、9 集合一致、11 密文位置一致、3 时间戳一致、目标 42 表/41 业务表、`db-migrate applied=0 skipped=1`、恢复退出 0 且 41 表计数与备份一致。源 DB/key/manifest 原件 SHA256 演练前后一致。

### 6.2 `.testdata` 只读自检（fixture-audit）

- 直接对副本运行退出 2；在隔离临时 git 仓库（`.gitignore` 忽略副本）重跑仍退出 2，因此 `gitignore` 的 `git_unavailable` 只是“副本不在仓库内”的环境项。
- 通过项：`structure`（41 表、行数与 manifest 一致、`integrity=ok`、FK 0）、`manifest`（`tool_version=1.6.0`，所有字段通过）、`permissions`（目录 700；DB/manifest/key 600）、`tmp_dirs`（0）、`ciphertext`（v1 样例全部可解密且为哨兵）、`raw_content`、`json_columns`、`settings_values`、`ai_endpoints`。
- 未通过项（只列类别/表列名/键名/计数，不含值）：
  - `preserved_columns` 14 条：`aggregates.kind`、`audit_logs.target_type`、`family_service_checks.status`、`holiday_cache.source`、`holiday_fetch_state.source`、`hosts.last_agent_version`、`hosts.last_upgrade_from`、`hosts.last_upgrade_to`、`mcp_profiles.name`、`resources.ai_budget`、`resources.kind`、`service_heartbeats.status`、`service_monitors.status`、`settings.key`（4 行）。
  - `key_names` 4 个未知 JSON 键名：`aggregate_versions.config_json.expiresAt`、`aggregates.config.limitCny`、`audit_logs.detail.result`、`resources.ai_limits.maxTokens`。
  - `fixture_shapes` 2 处：`hosts.token_hint`、`hosts.tags`。
- 判定：这是 `.testdata` 合成/脱敏夹具与当前审计内容白名单（面向 3.0 枚举/键名）的漂移，不是迁移器/备份/恢复缺陷；迁移与恢复对上述列均按原文复制/恢复，集合摘要一致。`.testdata` 不是生产分布，不能据此推断生产行数/枚举。

### 6.3 风险与限制

- 合成夹具与 `.testdata` 均为 2.10.2 结构夹具，不是生产数据分布；大库、超大行数、真实并发写入未覆盖。
- 未启动真实 2.10.2 服务/镜像做端到端验证（登录、公开链接、MCP、AI 网关、监控目标、通知），本次只验证数据层 CLI 与 SQLite 结果。
- 迁移报告 `app_version` 为空（CLI 未传入）；备份 manifest 的 `app.version` 为当前仓库 `3.0.0`（备份工具版本），不表示源库是 3.0；回滚记录需以源库结构/备份 manifest 为准。
- 恢复后的 DB SHA256 等于备份快照（VACUUM INTO 重新打包），不等于源库原始 SHA256；源库 SHA256 一致性只在迁移前后校验。
- `pre-restore-*` 备份已生成但未再对它执行二次恢复演练（回滚点可用性由 manifest/key 校验覆盖）。
- 失败矩阵中的 `-wal` 为静态文件模拟；未覆盖真实 hot WAL/journal 回放场景（迁移器按设计直接拒绝）。
- 未做 `secret.key` 轮换/全量重加密，也未覆盖 key 轮换后的历史密文。

## 7. 清理记录

- 执行 `rm -rf "$BASE"` 并删除临时指针文件；`$BASE` 不存在、系统临时目录下本任务前缀目录残留 0 个。
- 未启动常驻进程/容器；无后台任务；无端口占用。
- `.testdata` 原件只读复制，演练前后 SHA256 一致：
  - `subdeck.db`：`e88ff6ee8a57fdcf9fb38005df90dc710bbb027300f13433c355170191a649a1`
  - `secret.key`：`000da18f7758c61a55144ea8ad6dfe899e4bdd73ac8deb875328e8962c4fc30b`
  - `manifest.json`：`efbc5da5efa8d563123ea62a0e3501a6c1deacb00930d688946e4777dc329c1f`
- 仓库源文件未被本任务修改；本任务只新增本报告。演练期间观察到工作区已有其他会话的 docs 改动（非本任务产生），未触碰。

## 8. 未覆盖点

1. 真实 2.10.2/3.0 服务启动与业务冒烟（管理员登录、公开 slug、MCP、AI、监控、通知）。
2. 生产规模数据、迁移耗时/锁等待、维护窗口停机时间。
3. 真实并发写入与 hot `-wal`/`-journal` checkpoint 流程。
4. 备份篡改/损坏场景（manifest/SHA/key 不匹配的恢复拒绝由单测覆盖，本演练未重复注入）。
5. `pre-restore-*` 回滚点再次恢复、跨机恢复、异地备份。
6. `.testdata` 审计内容白名单漂移的处置（应由夹具/审计负责人决定是否更新夹具或白名单；本任务未改）。
7. 负载/性能与磁盘空间边界；本次 DB 仅 507904 字节。

## 9. 产品缺陷

未发现产品缺陷。仅记录两项非阻断观察：

1. `.testdata` 夹具在 `fixture-audit` 的内容白名单项（`preserved_columns`/`key_names`/`fixture_shapes`）不通过，属夹具与审计规则漂移，不影响迁移/备份/恢复。
2. 备份 manifest 的 `app.version` 使用当前工具版本（`3.0.0`），对 2.10.2 源库的备份需要结合源库结构判断回滚版本。
