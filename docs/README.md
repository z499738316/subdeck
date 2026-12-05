---
status: current
owner: dev
updated: 2026-12-05
canonical_for: ["docs-index"]
supersedes: []
---

# Subdeck 文档索引

本文件是仓库文档的唯一索引。先读 `AGENTS.md`，再按角色读本页列出的 `current` 文档；`draft` 只作讨论，`archived`/`deprecated` 不得作为当前规范。

## 阅读顺序

| 角色 | 顺序 |
| --- | --- |
| 所有人 | `AGENTS.md` → 本页 → 当前任务 `00-request.md` |
| 产品 | `docs/architecture.md` → 当前任务 `00-request.md` |
| UI | `DESIGN.md` → `docs/coding-standards.md` 前端章节 → `web/src/styles/tokens.css` |
| 研发 | `docs/architecture.md` → `docs/coding-standards.md` → 相关领域文档 |
| 测试 | `docs/test-data-fixture.md` → `docs/coding-standards.md` 测试章节 |
| 部署 | `.claude/agents/context/deploy.md`（生产事实唯一来源）→ `05-deploy.md` |
| AI 网关 | `docs/architecture.md` → `docs/usage.md` AI 网关章节 → `.claude/skills/ai-gateway-audit/SKILL.md` |

## 当前文档（current）

| 文档 | 主题（canonical_for） | 说明 |
| --- | --- | --- |
| `AGENTS.md` | 项目入口 | 项目事实、命令、硬约束、角色与流水线；所有 AI 工具唯一入口 |
| `CLAUDE.md` | Claude Code 约定 | 仅 Claude Code/桥接专属；首行 `@AGENTS.md` |
| `DESIGN.md` | UI 设计契约 | 视觉/交互/响应式/组件规则的唯一来源 |
| `README.md` | 项目简介 | 快速开始、功能概览、使用入口；版本历史在 `CHANGELOG.md` |
| `CHANGELOG.md` | 版本历史 | 按版本记录变更；只追加，不改写已发布版本 |
| `docs/README.md` | 文档索引 | 本页 |
| `docs/architecture.md` | runtime-architecture（运行架构） | 进程/端口/目录/数据流/仓库地图/公开端点摘要 |
| `docs/coding-standards.md` | 代码规范 | v3.3；后端/前端/测试/门禁/AI 研发约定 |
| `docs/usage.md` | 使用说明 | 部署、初始化、资源/聚合/监控/MCP/AI 网关、反代、备份等操作说明 |
| `docs/subscription-content-fallback.md` | subscription-content-fallback（代理订阅内容快照兜底） | 签名、回退边界、冷却、响应头、管理端、迁移与已知限制 |
| `docs/schema-3.0.md` | schema-3.0（3.0 baseline 数据库） | 表/列/类型/约束/索引/JSON 形状/领域分类/ER 说明；3.0 唯一 schema 契约 |
| `docs/migrations/3.0-upgrade.md` | migration-3.0-upgrade（2.10.2→3.0 升级） | 升级/备份/恢复/回滚步骤与退出码；不原地降级 |
| `docs/ai-assistant-mcp.md` | AI 助手与 MCP | 现状、调用链与边界 |
| `docs/ai-model-types.md` | AI 模型类型 | 8 类模型、端点矩阵、计费与预算口径 |
| `docs/test-data-fixture.md` | 测试夹具 | `.testdata/` 脱敏夹具的生成与校验 |
| `docs/tech-debt.md` | tech-debt（技术债） | 大文件/长函数/导入环清单与拆分顺序；B7 已删除的根门面/旧 HTTP 仅作历史追溯；前端 a11y 存量登记（§8） |
| `.claude/agents/context/role-cards.md` | 角色门槛速查 | 助理 + 5 角色的 DoR/DoD 速查；细则以各 playbook/context 为准 |

## 草稿（draft，只作讨论）

暂无。

## 时点报告（非规范）

以下报告是某一时点的只读审计记录，`status: archived`，不作为 current 规范；只列文件名，不做 Markdown 链接：

- `docs/reports/ui-audit-2026-11-13.md`
- `docs/reports/s6-closing-2026-11-25.md`
- `docs/reports/s6-opt-1-baseline-2026-11-25.md`
- `docs/reports/s6-opt-3-report-2026-11-25.md`
- `docs/reports/rewrite-3.0/b0-report.md`
- `docs/reports/rewrite-3.0/b1-report.md`
- `docs/reports/rewrite-3.0/b2-migration-report.md`
- `docs/reports/rewrite-3.0/b3a-report.md`
- `docs/reports/rewrite-3.0/b3b-report.md`
- `docs/reports/rewrite-3.0/b3c-report.md`
- `docs/reports/rewrite-3.0/b4-report.md`
- `docs/reports/rewrite-3.0/b5a-report.md`
- `docs/reports/rewrite-3.0/b5b-report.md`
- `docs/reports/rewrite-3.0/b6a-report.md`
- `docs/reports/rewrite-3.0/b7-report.md`

## 归档文档（archived，禁止作为当前规范）

以下仅为历史记录，内容可能引用已删除的路径/版本；不要在实现、评审或新文档中作为依据。归档中的历史域名/slug 仅为历史记录，不代表当前生产入口，不得复制到 current 文档、群消息或截图。

- `docs/archive/refactor-plan.md`
- `docs/archive/refactor-baseline.md`
- `docs/archive/product-mcp-and-ai-tools-1.31.md`
- `docs/archive/product-mcp-gateway-next.md`
- `docs/archive/relay-qa-review-2026-11-04.html`
- `docs/archive/CLAUDE.md.bak-20261107-134057`（本地归档备份，已被仓库级 `.gitignore` 排除，不入库）

## 文档规则

1. 一个主题只有一个 `current` 文档（`canonical_for` 唯一）；新文档先在本页登记。
2. 文档头部必须带 `status`、`owner`、`updated`、`canonical_for`；`current` 必须至少一个主题。
3. 当前文档不得链接 `docs/archive/**`；历史内容只归档、不删除。
4. 版本号只从 `package.json` 读取；测试文件数量由脚本统计，不写死。
5. 代码地图只描述当前 3.0 结构；已删除的旧路径/旧门面只在 `docs/reports/**` 与历史归档中追溯。
6. 变更后运行 `npm run docs:check`；链接、行数、过期路径/版本、疑似密钥由脚本校验。

## 维护

- 新增/移动/归档文档：同步更新本页与相关 `canonical_for`，再跑 `npm run docs:check`。
- 任务产物在 `.claude/pipeline/<task>/`，不是长期文档；完成后按 `docs/pipeline-artifacts.md` 清理。
