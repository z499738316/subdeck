@AGENTS.md

# Claude Code 约定

本文件只保留 Claude Code/Subdeck 桥接专属约定；项目事实、命令、硬约束、文档地图以 `AGENTS.md` 为准。

- 角色人格：`.claude/agents/<role>.md`；助理职责见 `.claude/agents/context/assistant.md`；领域知识见 `context/<role>.md`。
- 子代理：单个父代理最多 5 个，只嵌套一层，前台执行；通常 2–3 个；共享文件/端口/数据冲突时回退串行。
- 技能与规则：重复流程放 `.claude/skills/`；`.claude/rules/` 本任务不新建，避免第四套事实源（加载实验见任务 `prep/standards-audit.md`）。
- 流水线：用 `feishu-pipeline` 读写状态；同一时间只允许一个 active 任务；产物在 `.claude/pipeline/<task>/`；`prep/` 只读并行，不得提前写 01–05 或部署。
- 群消息：只有 Subdeck 会话用 `feishu-role` 发阶段结论；不发密钥、真实公开路径、大段代码/日志；需要文件用 `feishu-send` 发私聊。
- 部署：生产发布必须用户明确确认；确认前停在待发布；`05-deploy.md` 必须写命令、影响、回滚。
- 长驻命令后台运行，前台验证用 `timeout`；不要绕过 hooks。
- 文档：只读 `docs/README.md` 标记的 `current`；`docs/archive/` 不作为规范；发现漂移在当前任务修正。
