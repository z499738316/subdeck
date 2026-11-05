# Sub-Deck 共享项目上下文

> 所有角色开工前先读本文件。这里只放非敏感事实；密钥、密码、私钥一律不写入本文件或仓库。

## 产品是什么

Sub-Deck 是自托管的配置管理与发布面板：在网页里维护代理规则、Legado 书源规则、TVBox 源、书源合集、代理订阅和 AI 模型，保存后发布为固定公开链接；内置 Sub-Store 订阅转换和 Anthropic / OpenAI 多协议 AI 网关。当前版本见 `package.json`（2026-11-05 为 **1.21.0**）。

- 生产站点：`https://subdeck.gow.cc/`
- 部署形态：单 Docker 镜像、单容器、端口 `8787`
- 运行时：Node.js `>=22.20.0` 原生 HTTP + `node:sqlite` + 原生前端，**零 npm 运行时依赖**
- 数据：SQLite `subdeck.db` + `secret.key`，挂载在 `./data`；Sub-Store 数据在 `./substore-data`

## 仓库结构（根目录 `/data/myProject/subdeck`）

- `server.js`：HTTP 入口、路由、静态文件、公开资源/聚合响应
- `src/`：业务模块。常用：`db.js`（SQLite/schema）、`auth.js`、`resources.js`、`aggregates.js`、`proxy-rules.js`、`legado*.js`、`tvbox*.js`、`substore*.js`、`ai-gateway.js`、`ai-protocol.js`、`ai-tools.js`、`logs.js`、`settings.js`
- `public/`：`index.html`、`css/app.css`、`js/{app,ui,api,stats,ai,theme,diff}.js`
- `test/`：20 个 `node:test` 测试文件，均使用临时 `DATA_DIR`
- `docs/screenshots/`：`resources.png`、`aggregates.png`、`editor.png`、`ai.png`、`settings.png`、`mobile.png`

## 常用命令

```bash
cd /data/myProject/subdeck
npm test                 # 全量测试（node --no-warnings --test）
npm run dev              # 本地开发，默认 8787
PORT=8788 DATA_DIR=$(mktemp -d) node --no-warnings server.js   # 隔离实例
curl -fsS http://127.0.0.1:8788/health
```

## 不能破坏的约束

- **公开链接稳定**：`/rules/proxy/<slug>.list`、`/rules/replacerule/<slug>.json`、`/rules/tocrule/<slug>.json`、`/tvbox/<slug>.json`、`/booksource/<slug>.json`、`/sub/<slug>`、`/cc/<slug>/...`。已有客户端可能长期引用，不能随意改路径或响应格式。
- **数据兼容**：schema 变更必须幂等、保留旧数据；升级前必须可备份/回滚；`secret.key` 必须和 `subdeck.db` 一起备份，否则已保存的 Key 无法解密。
- **零运行时依赖**：不要引入 npm 运行时依赖或前端框架，除非用户明确同意。
- **界面**：中文、深/浅色主题、移动端 390px 优先；新增样式优先复用 `public/css/app.css` 的 CSS 变量和 `public/js/ui.js` 的组件。
- **安全**：不在群消息、仓库、日志、命令行回显中输出任何密码、token、私钥、App Secret。生产凭据只在部署时从 `/root/.config/subdeck/deploy.env` 读取。
- **变更纪律**：研发不自行部署、不自行 `git commit/push`；部署的任何写操作先向助理/用户确认。

## 角色分工

| 角色 | 负责 | 不负责 |
|---|---|---|
| 助理 | 接需求、澄清、建任务、调度角色、群内推进、私聊汇报 | 任何专业交付（需求/UI/代码/测试/部署） |
| 产品 | 需求澄清、范围、验收标准、优先级 | 技术实现、部署 |
| UI | 界面结构、交互、响应式、视觉一致性 | 业务代码、部署 |
| 研发 | 实现、自测、改动摘要 | 生产发布、改共享配置 |
| 测试 | 按验收标准验证、复现步骤、是否可部署 | 改业务代码、部署 |
| 部署 | 构建、发布、备份、回滚、冒烟 | 需求决策、改业务代码 |

打回：任何下游角色都可打回任意已完成的上游阶段（UI→产品；研发→产品/UI；测试→产品/UI/研发；部署→产品/UI/研发/测试）；打回最早出问题的那一层即可。同一目标最多 2 次，之后由助理裁决，助理判断不了再问用户。打回必须走 `feishu-pipeline reject` + `feishu-role --reject`，不能口头打回。
