---
status: current
owner: dev
updated: 2026-11-13
canonical_for: ["pipeline-artifacts"]
supersedes: []
---

# 流水线任务产物治理

`.claude/pipeline/<task-id>/` 是**一次性任务产物**，用于记录单次需求从需求、UI、研发、测试到部署的决策与证据；它不是项目事实源，不进入 `docs/README.md` 的 current 索引，也不作为后续实现的规范依据。长期事实以 `AGENTS.md`、`docs/**`、`DESIGN.md` 和代码为准。

## 目录约定

```text
.claude/pipeline/<YYYYMMDDHHmmss>-<slug>/
  00-request.md       # 用户请求与边界
  01-requirements.md  # 产品需求、AC、风险分级
  02-ui.md            # UI 方案/契约（如适用）
  03-dev.md           # 研发实现、自检、AC 覆盖
  04-test.md          # 测试结论
  05-deploy.md        # 发布/跳过原因/回滚信息
  prep/               # 只读预研、草稿、视觉矩阵（默认 gitignore）
```

- 任务产物按阶段追加，不回写成“现行文档”；已发布事实迁入 `CHANGELOG.md` 或长期文档。
- 截图、manifest、临时日志放任务 `prep/`，不提交仓库；不得含生产地址、真实 slug、密钥或真实用户数据。
- `docs:check` 只校验本文件存在，不把 `.claude/pipeline/**` 与本文当作长期文档做链接/索引扫描。`docs:check` 的密钥规则只扫描 Markdown 文本（不覆盖 `.html`/`.bak`），不能替代全仓库凭据扫描。

## 保留策略

1. 进行中的任务（存在 `running.json`、缺 `05-deploy.md`）永不自动清理。
2. 已完成任务（存在非空 `05-deploy.md`，且 `state.json` 的 `stages.deploy.status` 为 `done`/`skipped`，或没有 `state.json`）默认保留最近 **30 天**；发布回归、事故复盘任务由用户点名长期保留。
3. 清理只针对 `.claude/pipeline/` 下的直接子目录，不递归跟随符号链接，不删除任务目录之外的文件。
4. 清理必须由用户明确确认后执行；默认 `--dry-run`，只打印候选，不删除。

## 清理脚本

```bash
# 默认 dry-run，只列出可清理任务
node scripts/cleanup-pipeline.mjs

# 指定保留天数 / 仓库根目录
node scripts/cleanup-pipeline.mjs --days 60 --root /data/myProject/subdeck

# 实际删除：必须同时给出 --execute 与 --yes（确认已获用户同意）
node scripts/cleanup-pipeline.mjs --execute --yes --keep 20261113005844-ai-文档规范化与只读-ui-审计
```

脚本只删除“已完成 + 超过保留天数 + 不在 `--keep` 列表”的任务目录；任何不确定情况都跳过并在输出中说明。`--help` 可查看全部参数。

## 本任务边界

本任务只新增本说明与清理脚本，**未执行清理**，未删除/移动任何既有任务目录；实际清理需另获用户确认。
