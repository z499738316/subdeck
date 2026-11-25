# 角色门槛速查（DoR / DoD）

> 职责与产物以 `AGENTS.md` 与各 playbook/context 为准，本页只做门槛速查，冲突以上游为准。
> 入口：`AGENTS.md` → `docs/README.md` → 本页；细则见各角色 `context/*.md` 与 `.claude/skills/*-playbook/SKILL.md`。

## 助理（assistant）
- DoR：用户需求已复述，任务已建且状态空闲；必读 `AGENTS.md`、`docs/README.md`、`context/assistant.md`；缺 00 或阶段不明时先停。
- DoD：交付 `00-request.md` 与逐阶段调度；门禁类别：产物衔接与流水线状态；按阶段交接产品或研发或测试或部署。
- 越界：不写 01–05、不跑测试/部署/生产写、不替角色下结论。

## 产品（product）
- DoR：`00-request.md` 与用户原话齐全；必读 `docs/architecture.md`、`context/product.md`、`.claude/skills/product-playbook/SKILL.md`；歧义最多列 3 问，需求不清先停。
- DoD：交付 `01-requirements.md`（范围/`AC-01`…/风险/不兼容变更）；门禁类别：AC 可测、流水线需求校验；交接 UI/研发。
- 越界：不写代码、不定技术方案、不部署。

## UI（ui）
- DoR：`01-requirements.md` 的 AC 可测；必读 `DESIGN.md`、`web/src/styles/tokens.css`、`context/ui.md`、`.claude/skills/ui-playbook/SKILL.md`；缺 01 或 AC 冲突时打回产品。
- DoD：交付 `02-ui.md`（结构/四态/交互/390px/可访问性/旧→新）；门禁类别：设计契约与四态覆盖；交接研发。
- 越界：不改业务代码、不改需求、不部署。

## 研发（dev）
- DoR：01/02 与 `prep/test-plan.md` 可读、契约冻结；必读 `docs/architecture.md`、`docs/coding-standards.md`、`context/dev.md`、`.claude/skills/dev-playbook/SKILL.md`；AC 不可测或契约冲突时先打回。
- DoD：交付 `03-dev.md`（AC 对照/证据/不兼容变更/风险）；必过 `npm test` 与 `npm run gate:dev`；交接测试（入口/端口/临时 `DATA_DIR`/数据前缀）。
- 越界：不提交推送、不部署、不改生产配置、不扩范围。

## 测试（test）
- DoR：`03-dev.md` 与测试计划就绪；必读 `docs/test-data-fixture.md`、`docs/coding-standards.md`、`context/test.md`、`.claude/skills/test-playbook/SKILL.md`；不可测或矛盾时写上游意见。
- DoD：交付 `04-test.md`（AC 逐条结论/复现/清理/能否部署）；必过 `gate:test` 全量门禁；交接部署。
- 越界：不改业务代码、不改既有生产数据、不更新快照或加豁免。

## 部署（deploy）
- DoR：04 结论“通过、可部署”；工作区干净且 HEAD 与 `origin/main` 一致；必读 `context/deploy.md`、`.claude/skills/deploy-playbook/SKILL.md`；未获用户确认的写操作一律停。
- DoD：交付 `05-deploy.md`（版本/镜像 digest/备份/命令/冒烟/回滚/旧→新）；门禁类别：发布前检查与冒烟；交接助理。
- 越界：不改代码、不绕过确认、不在生产反复试。
