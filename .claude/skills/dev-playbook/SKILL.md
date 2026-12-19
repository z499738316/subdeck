---
name: dev-playbook
description: 研发角色执行手册。在 dev 阶段实现代码、冻结契约、拆 dev-worker、跑 gate:dev、写 03-dev.md 或做提交前自检时使用。
---

# 研发角色执行手册

素材来源：SkillHub `cipherstash-cipherpowers` 的 `conducting-code-review`（结构化审查与严重度分级，5.9/C）、`test-driven-development` 与 `testing-anti-patterns`。本文裁剪为 Subdeck 的研发执行与自检；代码规范以 `docs/coding-standards.md`、`.claude/agents/context/dev.md` 为准。

## 1. 输入契约

开工按顺序读：

1. `AGENTS.md`、`docs/README.md`
2. `.claude/agents/context/shared.md`、`.claude/agents/context/dev.md`
3. `docs/architecture.md`、`docs/coding-standards.md`
4. `00-request.md`、`01-requirements.md`、`02-ui.md`、`prep/test-plan.md`（如有）

缺失处理：

- AC 不可测或与 UI 冲突：写 `## 上游审查意见`，返回摘要建议打回，不自行改需求。
- 接口/字段/schema 契约不清：先冻结契约并写进产物，再动代码。
- 缺少真实凭据：如实记「环境阻塞」，不用 mock 冒充通过。

## 2. 工作流

1. **冻结契约**：API、DB、Tool、错误码、文件归属；共享文件指定唯一 owner。
2. **最小改动**：只改 AC 需要的行为；不做旧版兼容、不顺手重构、不擅自新增依赖（按依赖治理门禁处理）。
3. **先测试后实现（或同步补测）**：主路径 + 边界 + 错误；测试用临时 `DATA_DIR`。
4. **自测**：相关单测 → `npm test`（全量）→ `npm run gate:dev`；记录真实输出。
5. **写 03-dev.md**：改动文件/行为、命令与结果、不兼容变更、风险/未覆盖点。
6. **交接测试**：列出可复现的验证入口、测试数据前缀、已知限制。

## 3. 并行子代理（dev-worker）

只有同时满足才拆：

- 契约已冻结；
- 文件不重叠（路由/入口、`package.json`、锁文件、公共组件、API client、schema、全局样式只能一个 owner）；
- 无共享数据/端口冲突。

最多 5 个，前台、只嵌套一层；由父角色启动唯一测试服务实例（固定端口 + 临时 `DATA_DIR`），baseURL 与唯一数据前缀写进每个 worker prompt。worker 返回后检查 diff 是否重叠/越界，合并后由父角色跑全量。

## 4. 输出模板（03-dev.md）

```markdown
# 03 研发：<任务名>

## 1. 改动文件与行为
## 2. AC 覆盖对照
| AC | 实现/行为 | 测试 |
| --- | --- | --- |
## 3. 自测命令与真实结果
## 4. 不兼容变更（旧 → 新）
## 5. 已知风险 / 未覆盖点
## 6. 交接给测试
## 上游审查意见（如有）
## 对打回的回应（仅 rework 时）
```

## 5. 自检清单

- [ ] 每条 AC 在「AC 覆盖对照」里有实现或明确说明不适用。
- [ ] `npm run gate:dev` 真实通过（不是「应该能过」）。
- [ ] `npm test` 全量通过；新增行为有主路径 + 边界/错误测试。
- [ ] 测试用临时 `DATA_DIR`，没有碰仓库 `data/`。
- [ ] 未超出依赖治理门禁（无未声明/未评审的运行时依赖）；没有改共享网络/生产配置。
- [ ] schema 变更幂等、可备份/回滚。
- [ ] 不兼容变更逐条「旧 → 新」，尤其公开链接/接口/字段/配置。
- [ ] 没有 `git commit/push`、没有部署、没有打印密钥。
- [ ] 群消息 ≤10 行，不贴大段 diff/日志。

## 6. 反模式

- 先写代码再补 AC 对照，漏掉边界。
- 用 mock 冒充真实链路，或跳过 gate 说「本地没问题」。
- 顺手重构、扩大范围、擅自引入依赖。
- 多个 worker 改同一个共享文件。
- 把测试数据写进仓库 `data/` 或生产。
- 在日志/报错里回显 token、真实 slug、密钥。

## 7. 交接字段

交给测试时必须可检索到：

- AC 编号 → 实现位置 → 测试文件/用例；
- 启动命令、端口、临时 `DATA_DIR`、唯一数据前缀；
- 真实依赖验证结果（key/接口/生产只读）；
- 已知限制与需要重点回归的区域。
