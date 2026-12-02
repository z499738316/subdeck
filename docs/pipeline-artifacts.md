---
status: current
owner: dev
updated: 2026-11-23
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

## 产物衔接检查（2026-11-23 起，strict）

```bash
node scripts/check-pipeline-artifacts.mjs [--task <task-id>] [--stage dev|test|deploy|all] [--strict] [--json]
```

- 默认任务取 `.claude/pipeline/current`；默认 `--stage all`；检查只读，不修改任何产物。
- `--strict` 只决定 FAIL 是否阻断：strict 且存在 FAIL → 退出 1；WARN 在任何模式下都不影响退出码。不带 `--strict` 时即使有 FAIL 也只报告、退出 0。
- 门禁接入：`.claude/pipeline-gates.json` 的 `dev`/`test` 命令末尾分别带 `--stage dev --strict`、`--stage test --strict`，`finish dev/test` 时关键缺项直接阻断。

### 检查范围（按 stage）

| `--stage` | 检查文件 |
| --- | --- |
| `dev` | 01、02、03 |
| `test` | 01、02、04 |
| `deploy` | 01、02、05 |
| `all` | 01、02、03、04、05 |

01 与 02 的检查对所有 stage 生效；未列出的阶段产物不参与该 stage 的判定。

### FAIL 清单（strict 下阻断）

| stage | 触发条件 | `ac` |
| --- | --- | --- |
| product | 缺 `01-requirements.md`；01 无任何 `AC-NN` 编号 | null |
| ui | `ui.status` 非 `skipped`/`pending` 且缺 `02-ui.md` | null |
| dev | 缺 `03-dev.md`；缺 `## 2. AC 覆盖对照` 章节；未提及任一 AC（逐条） | 后者为 AC 号 |
| test | 缺 `04-test.md`；未提及任一 AC（逐条） | 后者为 AC 号 |
| deploy | 缺 `05-deploy.md`（任何 deploy 状态均不豁免）；release 路径缺「回滚/备份/冒烟/不兼容变更/镜像 digest」任一项；skip 路径缺「跳过原因/回滚/不兼容变更」任一项 | null |

### 保留的 WARN（不阻断）

- `test`：04 提及某 AC，但该行没有明确结论词（通过/失败/阻塞/跳过/PASS/FAIL/BLOCKED/SKIP）。
- `deploy` skip 路径：未部署时语义不适用的「备份/冒烟/镜像 digest」缺失（建议写「不适用」清零）。

### 05-deploy.md 规则

- 所有任务关闭前必须有非空 `05-deploy.md`；缺文件在任何 deploy 状态（`done`/`running`/`pending`/`unknown`/`skipped`）下都是 FAIL。
- release 路径（`stages.deploy.status` 非显式 `skipped`）：05 必须含「回滚」「备份」「冒烟」「不兼容变更」「镜像 digest」五项内容。
- skip 路径（显式 `skipped`）：05 必须含跳过原因（匹配 `/跳过|不发布|未部署|skipped/i`）、「回滚」、「不兼容变更」；建议同时写「备份/冒烟/镜像 digest：不适用」。

### findings 与输出

- JSON 顶层：`task`、`stage`、`strict`、`fails`、`warns`、`findings`。
- 每条 finding：`level`（FAIL/WARN）、`stage`（product/ui/dev/test/deploy）、`file`、`message`、`fix`（一句话修复指引）、`ac`（AC 号为整数，否则 `null`）。`level`/`file`/`message` 语义与旧版一致，新增字段只增不改。
- 人读输出每条含 `stage`、AC 号（适用时）与「修复：」指引；末尾汇总 `N FAIL / M WARN`。
- 退出码：`0` 通过或仅 WARN；`1` `--strict` 且存在 FAIL；`2` 无效 `--stage` 或任务目录不存在。

### 历史存量缺项登记

S4-24、S4-25、S4-26 三个任务关闭时未写 `05-deploy.md`（deploy 分别为 skipped/pending/pending），手动执行 `--stage all --strict` 会报 1 条「缺少部署产物」FAIL，属预期存量。按“不动历史任务产物”原则不补齐、不改写、不重检为门禁项；脚本不按任务 id 或 deploy 状态新增任何缺 05 豁免。

## 跳过全量门禁的受控场景（2026-12-02）

`feishu-pipeline finish test` 默认执行项目配置的 `gate:test`。以下两种零代码/版本位点场景可跳过本地全量门禁，但仍执行 `check-pipeline-artifacts --stage test --strict`：

1. **发布后回归**：任务标题/任务 id 含「发布后回归」或以 `r-` 开头，且 `04-test.md` 写明「无代码改动 / 零代码改动 / 只读回归」。
   ```bash
   feishu-pipeline finish test --skip-gate --reason "只读回归，无代码改动"
   ```
2. **发版任务版本位点复用**：必须提供 `--tested-commit <sha>`，且该 commit 是 HEAD 祖先、工作区干净、`git diff --name-only <sha>..HEAD` 只含版本白名单：
   `package.json`、`package-lock.json`、`README.md`、`CHANGELOG.md`、`src/modules/mcp-server/core/constants.js`。
   ```bash
   feishu-pipeline finish test --skip-gate --tested-commit <sha> --reason "只改版本位点与 CHANGELOG"
   ```
   任何产品代码、测试、配置、文档正文改动都不在白名单内，必须全量 `gate:test`。

跳过后 state 会记录 `gate.command=skipped`、`skip_reason`、`skip_scope` 与 `gate_skips` 审计；不要用 `--skip-gate` 处理普通功能任务。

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
