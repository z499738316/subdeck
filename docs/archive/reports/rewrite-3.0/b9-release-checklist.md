---
status: archived
owner: dev
updated: 2026-12-06
canonical_for: []
supersedes: []
---

# 3.0-B9 发布检查清单（研发自测）

- 任务：`20261205223045-3-0-b9-3-0-0-发布准备`；基线 `91be1b7`（`feat/fastify-3.0`）。
- 口径：本清单是研发阶段证据；`04-test.md` 独立复跑，不接受本文件数字替代。P0 项无 FAIL。
- 状态：PASS / FAIL / N/A（N/A 必须写原因）；tag/公告/推镜像/公开/历史重写一律「未执行，待用户确认」。

| # | 检查项 | 命令/证据 | 结果 | 阻断 |
| --- | --- | --- | --- | --- |
| 1 | 版本 6 位点 + 应用/采集器/契约 | `release.mjs 3.0.0 --strict --dry-run`（写盘前 6 位点各 1 处 + CHANGELOG 插入）；`node -p`：package/lock 根/lock `packages[""]` 均 `3.0.0`；`rg` README/README.en/MCP 兜底 `3.0.0`；`AGENT_VERSION=3.0.0`；`contracts/openapi.json` `info.version=3.0.0`；`/health` 与 MCP 版本单测 | **PASS**：`test/w4-version.test.js`、`test/english-docs.test.js`、`test/mcp-p4-public-api.test.js` 全绿；本地实例 `/health` 经单测与镜像均返回 `3.0.0`；生产依赖仍仅 `fastify` + `@fastify/cookie`（`npm ls --omit=dev` 2 项），`dependencies` 无新增 | 否 |
| 2 | 格式/类型/构建/尺寸/文档/UI | `npm run gate:dev` | **PASS**：exit 0，10/10；lint 0 error；format 1309 文件；typecheck/build/size 通过；`ui:check` 36 组合 / 0 违规 / 0 豁免 | 否 |
| 3 | 全量测试/e2e/视觉 | `npm test`；`gate:test`（04 执行） | **N/A（研发阶段）**：`npm test` exit 0（2234 tests / 2197 pass / 0 fail / 37 skipped / 276.9s）；全量 e2e 按任务口径由 04 的 `gate:test` 执行，本阶段只跑受影响视觉/版式 spec（12+27 绿） | 否（04 覆盖） |
| 4 | 文档/链接/版本 | `npm run docs:check` | **PASS**：99 md，0 errors / 0 warnings；`CHANGELOG.md` 3.0.0 段无「待补/TODO/TBD」；迁移指南无 `B3`；current 文档无 `docs/reports` 引用 | 否 |
| 5 | 公开树/脱敏 | `SUB_DECK_PUBLIC_DENY_PATHS="$(cat <仓库外 JSON>)" npm run public:check` | **PASS**：`files=2154 scanned=2154 hits=0 export_failures=0`，末行 `scanned=2154 hits=0 export_failures=0`；denylist 为仓库外合成对照（真实生产 denylist 未提供，**hits=0 不是公开安全证明**）；源码裸域名为登记盲区 | 否 |
| 6 | 许可证 | `npm run licenses:check` | **PASS**：181 components / 181 notices / 0 errors | 否 |
| 7 | 依赖审计 | `npm audit --omit=dev --audit-level=high` | **PASS**：0 vulnerabilities | 否 |
| 8 | SBOM | `npm sbom --omit=dev --sbom-format=cyclonedx > <临时文件>` | **PASS**：`bomFormat=CycloneDX`，48 components，含 `fastify` 与 `@fastify/cookie` | 否 |
| 9 | 契约 | `npm run contract:check`；`npm run contract:generate` + 比对 | **PASS**：120 路径 / 157 操作；生成前后字节一致（零 diff）；`info.version=3.0.0` | 否 |
| 10 | 迁移演练 | 见 `docs/reports/rewrite-3.0/b9-migration-rehearsal.md` §2–§4 | **PASS**：合成夹具 + `.testdata` 副本两轮；迁移 0、源 SHA 不变；22 复制表计数一致、17 派生表 0、9 集合/11 密文位置/3 时间戳一致；同源 `already_migrated`、不同源退出 1；六类失败各 1 且不发布、源不变 | 否 |
| 11 | 备份/恢复/回滚 | 同上 §5 | **PASS**：备份 700/600、`integrity=ok`；`db-restore --force` 恢复 41 表 2.10.2 结构、计数/key 配对、`pre-restore-*` 生成；非空无 `--force` 退出 2；失败后备份仍可恢复 6/6 | 否 |
| 12 | 镜像 | 本地构建 `sub-deck:3.0.0` + 容器检查 | **PASS**：`/health` 3.0.0；node/VM/Sub-Store 长驻 uid 1000；`/app/licenses` 9 文件；`/app/public/agent/3.0.0` 6 文件（含测试签名）；6 项 OCI labels；healthcheck 存在；无 `.git/data/.testdata/.claude/.quality` 与私钥；entrypoint 根符号链接负例退出 1；仅本地 tag，无 login/push | 否 |
| 13 | 冒烟 | 本地临时实例 `/health`；受影响 e2e；完整矩阵见 05 手册 | **N/A（部分证据）**：`/health`、`/deck/health` 版本 3.0.0（单测本地实例与镜像）；受影响版式/品牌 e2e 27 pass、视觉 12 pass；公开链接/MCP/AI/监控等完整冒烟由 04 `gate:test` 覆盖 | 否（04 覆盖） |
| 14 | 工作区/历史/tag | `git status --short`；`git tag --list 'v3.0*'`；`git merge-base --is-ancestor 91be1b7 HEAD` | **PASS（提交待助理/用户流程）**：工作区仅 B9 预期改动（25 文件 + 2 报告）；无 `v3.0*` tag；`merge-base` 通过；历史未重写。研发不提交，最终提交由收尾流程完成 | 否 |
| 15 | 不可逆操作 | `03`/`04`/`05` 声明与本清单 | **PASS**：未生产部署/迁移/重启/配置变更；未 `docker login`/`docker push`；未公开仓库/重写历史/force-push；未创建/推送 tag；未公告/真实外发 | 否 |
| 16 | 待用户确认 | B9 报告「待用户确认」表 | **PASS（已列出，未执行）**：生产发布窗口/命令、镜像 registry/推送、仓库公开/历史、CLA/版权/联系方式、tag、公告、compose 绑定/HTTPS、真实 external denylist | 否 |

## 依赖与不可逆边界

- 生产依赖树：`fastify` + `@fastify/cookie` 两项；无新增运行时依赖。
- `tag`/公告/推镜像/公开仓库/历史重写：**未执行，待用户确认**；B9 停在待发布。
