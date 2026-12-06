---
status: archived
owner: dev
updated: 2026-12-06
canonical_for: []
supersedes: []
---

# 3.0-B9 3.0.0 发布准备报告（研发）

- 任务：`20261205223045-3-0-b9-3-0-0-发布准备`
- 基线：`feat/fastify-3.0` / `91be1b7`；应用版本 `3.0.0`；采集器 `AGENT_VERSION=3.0.0`
- 边界：**未执行生产部署/迁移/重启/配置变更；未推送镜像；未公开仓库；未重写 git 历史；未创建/推送 tag；未公告。** 生产发布必须由用户确认后交部署角色执行。
- 证据：命令与结果见 `03-dev.md`、`b9-release-checklist.md`、`b9-migration-rehearsal.md`；敏感值只写类型/计数，不写值。

## 1. 结论

B9 本地准备完成：版本与契约位点一致、发布文档与迁移指南完整、2.10.2 迁移/备份/恢复/回滚演练通过、发布手册草稿与 05 指针就绪、本地测试签名镜像 `sub-deck:3.0.0` 构建并验证、B8 低风险 6 项关闭或登记、门禁与公开/许可证/审计/SBOM 通过。停在待发布。

## 2. 版本与文档

- `scripts/release.mjs 3.0.0 --strict --dry-run`（写盘前）确认 6 位点各 1 处；随后 `--write --date 2026-12-06` 写盘，未手工改版本。
- 6 位点：`package.json`、`package-lock.json` 根与 `packages[""]`、`README.md`、`README.en.md`、`src/modules/mcp-server/core/constants.js` 兜底，全部 `3.0.0`。
- `npm run contract:generate` 后 `contracts/openapi.json` `info.version=3.0.0`，120 路径 / 157 操作；再次 generate 零 diff。
- `CHANGELOG.md` 3.0.0 段：概述、变更要点、13 条旧→新不兼容、迁移、回滚、已知限制、公开链接「默认不变」、版本位点；无「待补/TODO/TBD」。
- `docs/migrations/3.0-upgrade.md`：10 节（前提/升级步骤/校验/回滚/故障恢复/命令退出码/已知限制）；删除 `B3`；明确 `db-backup --out` 必须不存在、迁移后先放回成对 `secret.key` 0600 再 `db-migrate`/启动。
- `docs/migrations/3.0-deploy.md`：`status: draft` + 首行「草稿，B9 未执行任何生产命令」，十节齐全、全占位、无真实值、无「已执行」。
- 任务目录 `05-deploy.md`：极简指针草稿（`status: draft`），含跳过原因、回滚、不兼容变更、备份/冒烟/digest N/A；实质手册见 `docs/migrations/3.0-deploy.md`。
- `docs/README.md` 草稿区登记发布手册；`docs/schema-3.0.md`、`docs/tech-debt.md`、`CHANGELOG.md` 的 `docs/reports/**` 引用已通用化为「内部审计报告（不随公开仓库发布）」。

## 3. 迁移演练摘要（B9-AC-03）

详见 `docs/reports/rewrite-3.0/b9-migration-rehearsal.md`。

- 两轮输入：`test/fixtures/2.10.2` 合成夹具（41 表 / 54 行）为主；`.testdata` 2.10.2 脱敏/合成夹具副本（41 表 / 53 行，manifest 工具 `1.6.0`）追加。两轮都不是生产分布。
- 迁移：`status=migrated`、`copy_tables=22`、`set_digests=9`；源 SHA 不变；目标 42 表（41 baseline 业务表 + `schema_migrations`）、`integrity=ok`、`foreign_key_check` 0 行。
- 校验：22 复制表计数 0 不一致；17 派生/历史表 0 行；`audit_logs` 2=2；`settings` 复制 6 键、跳过 4 旧 marker；`family_*` 不迁移；9 集合、11 密文位置（12 条）、3 时间戳 SHA256 一致；`app_meta` 四项元数据正确；迁移器不写 key，放回后与源 key 一致。
- 幂等/失败：同源重复 `already_migrated`、目标 SHA 不变；不同源退出 1 不覆盖；六类失败（key 缺失/长度/不匹配、WAL、资产 JSON、目标不同源）均退出 1、目标不发布、源不变，失败后备份恢复 6/6。
- 恢复/回滚：`db-restore --force` 回到 2.10.2 结构（41 表、无 `schema_migrations`），计数/key 配对，`pre-restore-*` 生成；非空无 `--force` 退出 2。
- 清理：全部 `mktemp -d` 已删除；`.testdata` 三件原件 SHA256 不变；未访问生产、未使用 `--allow-data-root`。
- 未覆盖：真实 2.10.2/3.0 服务端到端冒烟、生产规模/并发写、hot WAL 回放、`pre-restore-*` 二次恢复；属 04/部署阶段。

## 4. 镜像（B9-AC-05）

- 测试签名路径：仓库外临时 Ed25519 key（700/600，构建后删除）+ BuildKit secret `agent_signing_key` + `AGENT_TEST_BUILD=1` + `AGENT_TEST_PUBLIC_KEY_B64` + `VERSION=3.0.0` + `REVISION=91be1b7`；构建退出 0（113s），镜像 `sub-deck:3.0.0`（242MB）。
- 验证：`/health` 精确 `{"status":"ok","version":"3.0.0"}`；`/deck/health` 一致；node/VM/Sub-Store 长驻 uid 1000；`/app/licenses` 9 文件；`/app/public/agent/3.0.0` 6 文件（含测试签名）；6 项 OCI labels；healthcheck 存在；无 `.git/data/.testdata/.claude/.quality`；`/app` 私钥 0；entrypoint 根符号链接容器负例退出 1。
- 未执行 `docker login` / `docker push`；仅本地 tag；测试签名镜像自动升级不可用，不用于生产。
- 官方签名镜像只写说明：仓库外 600 生产 Ed25519 key、BuildKit secret、不传测试开关、必须匹配 `agent/upgrade_trust.go` 内置公钥、仅维护者；B9 不构建/不推送。

## 5. B8 低风险 6 项

| # | 项 | 结论/证据 |
| --- | --- | --- |
| 1 | entrypoint 解析后为 `/` | 关闭：允许根/目标解析为 `/` 显式拒绝；新增宿主 `/data -> /`、DATA_DIR 符号链接、socket 根负例 3 类；容器负例退出 1，错误文案不含路径值 |
| 2 | 文档 `B3`/`docs/reports` | 关闭：迁移指南 `B3` 0；`docs/schema-3.0.md`/`tech-debt.md`/`CHANGELOG.md` 的 `docs/reports` 0；`docs:check` 0 error |
| 3 | `public:check` 失败输出 | 关闭：末行统一 `scanned=<n> hits=<n> export_failures=<0|1>`；新增 `formatScanSummary`/空导出树负向测试；失败退出非 0 且带 `export_failures=1` |
| 4 | `.dockerignore` | 关闭：排除 `.quality/logs`、`.quality/visual`；静态契约测试断言 |
| 5 | profile 单一来源 | 关闭/登记：`rg project-profile.json test scripts tools` 仅 `.quality`；`.claude` 副本未被消费；`b7-structure-invariants` 5 pass；已写入 `docs/open-source.md` |
| 6 | 源码裸域名盲区 | 登记：`docs/open-source.md` 写明盲区、原因与替代（完整 URL host/仓库外 denylist/人工复核）；合成 external denylist 复扫 0 命中；声明 `hits=0` 不是公开安全证明 |

## 6. 视觉与截图

- 12 张 e2e 像素锚点：同一工作区连续 3 次 `pixel-anchors` + `ai-aggregates-anchors` 全绿（12/12 × 3），基线 sha256 三次完全一致（零漂移）；登录 4 张与基线逐字节一致（footer 已 mask）。
- **基线未更新（有意）**：尝试更新设置/AI 8 张后逐像素比对发现差异不止版本号——设置页包含导航文案 `接入与状态 → 监控`，AI 聚合页还包含卡片 `受保护` 徽标移除（diff 4720 px / bbox 覆盖内容区）。这些是 B9 之前既有 UI 与旧基线之间的漂移，不是 3.0.0 版本号引起。为遵守「PNG diff 仅限版本文本、非版本区域不得变化」，已回滚这 8 张基线（`git checkout`），保留旧基线并记录；建议单独立项做一次全量视觉基线刷新（需同时接受上述既有文案/徽标变化）。阈值、mask、retries 均未改。
- `docs/screenshots/*.png` 6 张用一次性临时实例 + `b8-` 合成数据重拍（dark，1440×1200 ×5 + 390×844 ×1），版本号均为 `v3.0.0`；无真实域名/IP/slug/邮箱/凭据；相对旧图差异为版本号、列表排序（`ORDER BY updated_at DESC, id DESC`）与时间戳，无布局/组件/业务改动。
- `npm run ui:check`：36 组合、0 违规、0 豁免。

## 7. 门禁与检查（研发自测）

| 命令 | 结果 |
| --- | --- |
| `npm test` | exit 0：2234 tests / 2197 pass / 0 fail / 37 skipped / 276.9s |
| `npm run gate:dev` | exit 0：10/10；lint 0 error；format 1309；typecheck/build/size/docs/`ui:check` 通过 |
| `npm run docs:check` | 99 md，0 errors / 0 warnings |
| `npm run public:check`（仓库外合成 denylist） | `files=2154 scanned=2154 hits=0 export_failures=0` |
| `npm run licenses:check` | 181 components / 181 notices / 0 errors |
| `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities |
| `npm sbom --omit=dev --sbom-format=cyclonedx` | CycloneDX，48 components，含 fastify/@fastify/cookie |
| `npm run contract:check` | 120 路径 / 157 操作；`info.version=3.0.0` |
| `npm ls --omit=dev --depth=0` | 仅 `fastify`、`@fastify/cookie` |
| `git tag --list 'v3.0*'` / `merge-base` | 空 / 通过 |

完整 16 行清单见 `docs/reports/rewrite-3.0/b9-release-checklist.md`。

## 8. 待用户确认（B9 未执行）

| # | 项 | 默认建议 | 影响/不可逆性 |
| --- | --- | --- | --- |
| 1 | 生产发布窗口与命令 | 低峰维护窗口；停 2.10.2 → 冷备份 → 迁移 → 切 3.0.0 → 冒烟；由部署角色执行 | 停机窗口；回滚丢失备份后写入 |
| 2 | 镜像 registry/推送 | B9 只本地 `sub-deck:3.0.0`；推送需确认 registry/镜像名/多架构/官方签名 key 保管 | 测试签名镜像不得推送；推送后公开可见 |
| 3 | 仓库公开/历史 | 不公开、不重写；如公开需确认保留历史/清理/新历史 | 不可逆；`hits=0` 不代表历史安全 |
| 4 | CLA/版权人/联系方式 | 版权人 `Subdeck Contributors`，组织/镜像 `your-org`，邮箱占位 | 法律文本/联系方式需法务确认 |
| 5 | tag 推送 | 发布验证后再创建/推送 `v3.0.0` | 推送不可撤回 |
| 6 | 公告 | 默认只用 CHANGELOG/发布说明 | 外发不可撤回 |
| 7 | compose 默认绑定/HTTPS | 不改默认绑定，保持「反代 + HTTPS」提示 | 默认 8787 对所有接口开放 |
| 8 | 真实 external denylist | 公开发布前由用户提供仓库外真实敏感值复扫 | 未提供时 `hits=0` 不构成公开安全证明 |

## 9. 未执行声明

本任务未执行：生产 SSH/部署/迁移/重启/配置变更；生产 `subdeck.db`/`secret.key` 读取或写入；`docker login`/`docker push`；仓库公开、`filter-repo`/历史重写、force-push；创建/推送 `v3.0.0` tag；公告或真实外发通知。所有演练均在 `mktemp -d` 临时目录并已清理。

## 10. 已知风险与未覆盖

1. 迁移/备份演练使用合成与脱敏夹具，不是生产分布；生产规模、真实并发写、hot WAL、跨机恢复未覆盖。
2. 本仓库已删除 2.10.2 入口，无法在本机用旧代码启动恢复库；「恢复库 + 旧镜像启动」属部署阶段验证。
3. 首次真实 CI、registry 登录/推送、多架构镜像、官方签名未执行。
4. 视觉基线存在 B9 之前既有文案/徽标漂移，已记录未更新；需独立刷新任务。
5. `.testdata` 夹具与 `fixture-audit` 内容白名单存在漂移（14 列/4 键名/2 形状），不影响迁移/恢复；由夹具负责方决定是否更新。
6. 真实 external denylist 未提供，公开安全结论需用户确认后补扫。
7. 生产发布/回滚窗口、tag、公告全部待用户书面确认。
