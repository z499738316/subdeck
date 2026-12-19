---
status: current
owner: dev
updated: 2026-12-19
canonical_for: ["docs-index"]
supersedes: []
---

# Subdeck 文档索引

本文件是仓库文档的唯一索引。先读 `AGENTS.md`，再按角色读本页列出的 `current` 文档；`draft` 只作讨论，`archived`/`deprecated` 不得作为当前规范。

## 阅读顺序

| 角色 | 顺序 |
| --- | --- |
| 所有人 | `AGENTS.md` → 本页 → `README.md` |
| 产品 | `docs/architecture.md` → `README.md` |
| UI | `DESIGN.md` → `docs/coding-standards.md` 前端章节 → `web/src/styles/tokens.css` |
| 研发 | `docs/architecture.md` → `docs/coding-standards.md` → 相关领域文档 |
| 测试 | `docs/test-data-fixture.md` → `docs/coding-standards.md` 测试章节 |
| 部署 | `docs/architecture.md` → `docs/migrations/3.0-upgrade.md` → `docs/usage.md` 部署/反代/备份章节 |
| AI 网关 | `docs/architecture.md` → `docs/usage.md` AI 网关章节 → `docs/ai-assistant-mcp.md` |
| 插件 | `docs/plugins.md` → `docs/plugin-host.md` → `docs/plugin-system-decision.md` → `docs/schema-3.0.md` |

## 当前文档（current）

| 文档 | 主题（canonical_for） | 说明 |
| --- | --- | --- |
| `AGENTS.md` | 项目入口 | 项目事实、命令、硬约束、文档地图；所有 AI 工具唯一入口 |
| `CLAUDE.md` | Claude Code 约定 | Claude Code 薄入口；首行 `@AGENTS.md` |
| `DESIGN.md` | UI 设计契约 | 视觉/交互/响应式/组件规则的唯一来源 |
| `README.md` | 项目简介 | 快速开始、功能概览、使用入口；版本历史在 `CHANGELOG.md` |
| `README.en.md` | 英文项目简介 | 英文概览、快速开始、环境变量、公开端点与文档入口 |
| `CHANGELOG.md` | 版本历史 | 按版本记录变更；只追加，不改写已发布版本 |
| `docs/README.md` | 文档索引 | 本页 |
| `docs/architecture.md` | runtime-architecture（运行架构） | 进程/端口/目录/数据流/仓库地图/公开端点摘要 |
| `docs/coding-standards.md` | 代码规范 | v3.4；后端/前端/测试/门禁/AI 研发约定 |
| `docs/usage.md` | 使用说明 | 部署、初始化、资源/聚合/监控/MCP/AI 网关、反代、备份等操作说明 |
| `docs/en/deployment.md` | en-deployment（英文部署） | Docker/compose、反代、备份、升级、回滚、多架构与签名路径 |
| `docs/en/security.md` | en-security（英文安全） | 威胁模型、单管理员、HTTPS、`secret.key`、披露与已知限制 |
| `docs/open-source.md` | open-source（公开树与脱敏） | 公开集/排除集、允许占位、扫描命令、公开前确认项 |
| `docs/subscription-content-fallback.md` | subscription-content-fallback（代理订阅内容快照兜底） | 签名、回退边界、冷却、响应头、管理端、迁移与已知限制 |
| `docs/schema-3.0.md` | schema-3.0（3.0 baseline 数据库） | 表/列/类型/约束/索引/JSON 形状/领域分类/ER 说明；3.0 唯一 schema 契约 |
| `docs/migrations/3.0-upgrade.md` | migration-3.0-upgrade（2.10.2→3.0 升级） | 升级/备份/恢复/回滚步骤与退出码；不原地降级 |
| `docs/ai-assistant-mcp.md` | AI 助手与 MCP | 现状、调用链与边界 |
| `docs/ai-model-types.md` | AI 模型类型 | 8 类模型、端点矩阵、计费与预算口径 |
| `docs/test-data-fixture.md` | 测试夹具 | `.testdata/` 脱敏夹具的生成与校验 |
| `docs/tech-debt.md` | tech-debt（技术债） | 当前规模快照、门禁已知限制、a11y 与全项目审计待处理；历史台账已归档 |
| `docs/dependency-decisions.md` | dependency-decisions（依赖与工具链裁决） | A0 依赖治理政策、A1 P0 替换、A2 P1 全量替换与保留自研、A3 供应链验收逐项裁决（版本/许可证/传递依赖/理由/重评条件）与历史 W2 结论 |
| `docs/pipeline-artifacts.md` | pipeline-artifacts（任务产物治理） | 内部任务产物规则；内部流水线不随公开仓库发布 |
| `docs/api-reference.md` | api-reference（静态 API 参考） | 由 `contracts/openapi.json` 生成；认证、错误模型、操作摘要与示例 |
| `docs/i18n-policy.md` | i18n-policy（语言方向） | W4-1 采用 B 中文优先与英文最小集边界/非目标 |
| `docs/release-policy.md` | release-policy（发布策略） | 支持线/窗口、版本语义、发布顺序、签名验证、版本一致性与公开快照同步 |
| `docs/plugins.md` | plugins（L1 受限转换插件） | L1 扩展点、包/manifest、隔离/失败语义、官方示例、API 摘要与安全边界 |
| `docs/plugin-host.md` | plugin-host（L2 插件宿主与插件管理） | L2 manifest/包、host.v1 API、隔离/限额、受控出站、iframe/token、数据/日志/快照/备份、升级回滚、审计与边界 |
| `docs/plugin-system-decision.md` | plugin-system-decision（插件决策） | L0 保留、L1 受限转换插件 MVP 交付、L2 受控插件宿主 + 插件管理启动与边界 |

## 历史归档（不随公开仓库发布）

`docs/archive/**` 为历史归档，不进入公开树，不作为 current 规范。归档中的历史域名/slug 仅为历史记录，不得复制到 current 文档、群消息或截图。

## 文档规则

1. 一个主题只有一个 `current` 文档（`canonical_for` 唯一）；新文档先在本页登记。
2. `docs/**` 下的文档头部必须带 `status`、`owner`、`updated`、`canonical_for`；`current` 必须至少一个主题。根目录的 `AGENTS.md`、`README.md`、`DESIGN.md` 等由各自入口约定管理，不强制 frontmatter。
3. 当前文档不得链接 `docs/archive/**`；历史内容只归档、不删除。
4. 版本号只从 `package.json` 读取；测试文件数量由脚本统计，不写死。
5. 代码地图只描述当前结构；已删除的旧路径/旧门面只在历史归档中追溯。
6. 变更后运行 `npm run docs:check`；公开树运行 `npm run public:check`。

## 维护

- 新增/移动/归档文档：同步更新本页与相关 `canonical_for`，再跑 `npm run docs:check`。
- 内部任务产物规则见 `docs/pipeline-artifacts.md`；实际流水线配置不随公开仓库发布。
