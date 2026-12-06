# Subdeck 共享上下文

> 开工入口：`AGENTS.md` → `docs/README.md` → 本文件 → 角色 context。共享事实只在 `docs/architecture.md`，本文件只留角色共享 delta。

## 产品与约束

Subdeck 是自托管订阅聚合与 AI 网关管理台：规则、TVBox、Legado 书源、代理订阅、AI 模型集中维护并发布公开链接；内置 Sub-Store 转换、MCP 与 Anthropic/OpenAI 多协议网关。版本以 `package.json` 为准；单实例、单镜像、SQLite、后端依赖白名单 `fastify`、`@fastify/compress`、`@fastify/cookie`、`@fastify/cors`、`@fastify/etag`、`@fastify/env`、`@fastify/helmet`、`@fastify/multipart`、`@fastify/rate-limit`、`@fastify/request-context`、`@fastify/sensible`、`@fastify/static`、`@fastify/under-pressure`、`pino`。

- **不做旧版兼容**：新方式直接替换旧路由/字段/配置/行为；产物和汇报必须列「不兼容变更（旧 → 新）」，尤其是公开链接。
- **数据安全**：schema 变更幂等、可备份/回滚；`secret.key` 与 `subdeck.db` 必须一起备份；破坏性迁移发布前先确认。
- **安全**：不在群消息、仓库、日志、命令行回显、截图中出现密码/token/私钥/App Secret/真实公开 slug。凭据只从 600 权限文件或任务凭据读取，不复制进仓库。
- **界面底线**：中文、深浅色、390px 无横向溢出、键盘可达、空/加载/错误/成功四态、密钥不回显；视觉细节以 `DESIGN.md` 和 `web/src/styles/tokens.css` 为准。

## 真实依赖验证

研发/测试默认用真实 key、真实接口、生产配置做只读验证；至少跑通一次真实链路。允许：任务凭据 `/opt/feishu-claude/task-secrets/<task>.env`（600）→ `/root/.config/subdeck/deploy.env`（600）→ 助理申请。禁止：写既有生产数据、真实外发通知、改生产配置、部署/重启生产、用 mock 冒充成功。写测试只限任务授权 + 唯一前缀 + `trap/finally` 清理。缺 key/网络不通如实记“环境阻塞”。

## 并行与流水线

- 单个父代理最多 5 个子代理，只嵌套一层、前台执行；通常 2–3 个。有共享文件/数据/端口冲突、或存在先后依赖时回退串行。
- 子代理类型：只读调研 `Explore`；研发 `dev-worker`；测试 `test-worker`；部署预检 `deploy-checker`；助理 prep `test-planner`/`deploy-preflight`/`security-reviewer`（只写 `prep/`）。不要用 `general-purpose` 兜底。
- 流水线 product → ui → dev → test → deploy 是硬门禁；跨阶段只允许只读 prep 并行，不得提前写 01–05 或部署。契约冻结、集成合并、最终测试结论、生产发布、回滚决策必须串行。
- 粗测：diff 触碰 DB/认证/MCP/路由/Nginx/计费，或生产代码超过 8 文件/400 行（测试、e2e、文档不计），或出现跨模块回归，升级为完整通道并补安全审查。

## 角色与打回

| 角色 | 负责 | 不负责 |
| --- | --- | --- |
| 助理 | 接需求、调度、门禁、汇报 | 任何专业交付 |
| 产品 | 需求、范围、验收、优先级 | 技术实现、部署 |
| UI | 界面、交互、响应式、设计契约 | 业务代码、部署 |
| 研发 | 实现、自测、改动摘要 | 生产发布、共享配置 |
| 测试 | 验证、复现、部署结论 | 改代码、部署 |
| 部署 | 构建、发布、备份、回滚、冒烟 | 需求决策、改代码 |

任何下游可打回任意已完成上游；打回最早出问题的一层，同一目标最多 2 次，之后由助理/用户裁决。打回必须由助理执行 `feishu-pipeline reject` + `feishu-role --reject`，不能口头打回；子代理只在产物写 `## 上游审查意见` 并返回建议。
