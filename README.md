---
status: current
owner: dev
updated: 2026-12-17
canonical_for: ["readme"]
supersedes: []
---

# 订阅控制台（Sub-Deck）

Sub-Deck 是自托管的订阅聚合与 AI 聚合管理台：集中管理规则、TVBox 源、Legado 书源、代理订阅和 AI 模型，在聚合中创建固定公开地址；客户端按最新聚合地址接入 Nikki/mihomo、TVBox、Legado/阅读、Claude Code/CC Switch。

当前版本：**4.25.0**（以 `package.json` 为准）

- 单实例、单镜像、SQLite；运行时依赖以 `package.json` 的 `dependencies` 为准并受依赖治理门禁约束（锁文件一致、运行时 import 仅可解析到已声明依赖或 `node:` 内置、许可证/通知/SBOM/`npm audit`/公开树与生产镜像检查），逐项选型与重评条件见 `docs/dependency-decisions.md`。
- 前端 React 19 + Vite + Tailwind CSS v4，深色/浅色主题，390px 移动端可用。
- 内置 MCP server 与 AI 聚合（Anthropic Messages / OpenAI Chat Completions / OpenAI Responses）。

## 快速开始

### Docker（推荐）

```bash
docker run -d --name subdeck \
  -p 8787:8787 \
  -e ADMIN_PASSWORD='<强口令>' \
  -v "$PWD/data:/data" \
  -v "$PWD/substore-data:/data/substore" \
  z499738316/subdeck:latest
```

公开镜像支持 `linux/amd64` 与 `linux/arm64`。

打开 `http://127.0.0.1:8787`：若设置了 `ADMIN_PASSWORD`，用该密码登录（账号 `admin`），每次启动都会把管理员密码同步为该值，可用于找回密码，确认后从环境变量中移除；未设置时首次访问由初始化页面创建管理员账号与密码。首次启动只初始化数据库，不会自动生成 `data/secret.key`：空库/无密文可不带 key 运行；管理员首次保存需要加密的数据（AI 助手 Key、AI 模型上游 Key、通知渠道配置、资源版本 payload、聚合访问密钥、订阅访问令牌、MCP 配置、主机 token、服务监控目标/摘要、状态页 token、TOTP 密钥与恢复码/登录挑战 HMAC、自动备份异地副本 WebDAV 凭据等）时若缺少与数据库配对的 `secret.key` 会失败关闭，不会静默生成新 key；已有密文的库只能从备份恢复配对的 `secret.key`（新实例可在首次保存前于 `DATA_DIR` 预置 32 字节、权限 `0600` 的 `secret.key`）。聚合与 MCP 聚合版本快照为脱敏明文（共享结构化递归脱敏 + 对已检出残余失败关闭，DB 持久化内部占位 `⟦••••⟧` 非敏感值，展示/哈希映射 `••••`；覆盖已知结构化形态——URL userinfo/敏感参数及未编码分隔符、嵌套编码、多行/截断/转义 JSON、空格分隔 CLI 参数等，不声称覆盖一切混淆形态），不依赖 `secret.key`；单版本入库上限 1 MiB，边界见 `docs/usage.md`。`data/` 与 `substore-data/` 必须一起备份，丢失 `secret.key` 将无法解密已保存的密钥与配置。`ADMIN_PASSWORD` 必须替换为强口令，不要把示例占位用于可从网络访问的实例；对外部署前先按 [`docs/usage.md`](docs/usage.md) 配置反向代理与 HTTPS。

从源码构建镜像分两条路径：

- **开发/测试构建（自动升级不可用，不用于生产发布）**：仓库外生成临时 Ed25519 key，用 BuildKit secret 传入，并打开 `AGENT_TEST_BUILD=1`；采集器内置测试公钥。

```bash
KEY_DIR=$(mktemp -d)
openssl genpkey -algorithm ed25519 -out "$KEY_DIR/agent.key"
chmod 600 "$KEY_DIR/agent.key"
PUB=$(openssl pkey -in "$KEY_DIR/agent.key" -pubout -outform DER | tail -c 32 | base64 -w0)
docker build --build-arg VERSION="$(node -p "require('./package.json').version")" \
  --build-arg REVISION="$(git rev-parse --short HEAD)" \
  --build-arg AGENT_TEST_BUILD=1 --build-arg AGENT_TEST_PUBLIC_KEY_B64="$PUB" \
  --secret id=agent_signing_key,src="$KEY_DIR/agent.key" -t sub-deck:dev-test .
rm -rf "$KEY_DIR"
```

- **官方签名构建（仅维护者）**：使用仓库外 600 权限的生产 Ed25519 key，不传 `AGENT_TEST_BUILD`，key 必须与 `agent/upgrade_trust.go` 内置公钥一致；私钥不进仓库/构建上下文/镜像/日志。公开镜像为 Docker Hub `z499738316/subdeck`（`4.25.0` / `latest`）。详见 `Dockerfile` 头部注释与 [`docs/en/deployment.md`](docs/en/deployment.md)。

`docker-compose.yml` 默认使用本地镜像 `sub-deck:latest`（`SUB_DECK_IMAGE` 可覆盖），不包含 `build:`/生产 key；把上面的 `-t sub-deck:dev-test` 改为 `-t sub-deck:latest` 后再 `docker compose up -d`，或设置 `SUB_DECK_IMAGE=sub-deck:dev-test` 使用测试 tag。

镜像内置 VictoriaMetrics（固定版本，仅容器内 `127.0.0.1:8428`，数据在 `data/victoriametrics/`），默认开启；不需要时设 `VM_ENABLED=0` 即可关闭并回到单进程行为。2.10.0 起主机与服务长期指标在 SQLite 提交成功后异步写入 VM，主机卡/服务详情提供 1h/24h/7d/30d「历史」对话框；VM 关闭或不可用不影响现有页面。详见 [`docs/usage.md`](docs/usage.md)。

### 本地运行

要求 Node.js 26（`engines >=26.13.0`）。

```bash
npm ci
npm run build:web       # 前端产物 public/
npm run build:backend   # tsc -> dist（生产入口）
DATA_DIR=/tmp/subdeck-data ADMIN_PASSWORD='<强口令>' npm start
# 开发模式（先构建 backend，再运行 dist；无源码直跑）
DATA_DIR=/tmp/subdeck-data npm run dev
npm run dev:web
```

3.0 的 `initDb` 拒绝仓库内 `data/`，本地运行必须用仓库外目录（上例 `/tmp/subdeck-data`）；容器内使用挂载的 `/data`。生产启动运行 `dist/server.js`（开发用 `npm run dev`，会先构建再运行 dist），运行镜像只包含构建产物（`dist/` + `public/`）、生产 `node_modules` 与运行期资产，不含源码；默认入口仍是 Fastify（源码 `server.ts` → `src/entry/fastify-entry.ts`），无旧 HTTP 回退；2.10.2 数据需先经 `npm run db:migrate:2.10.2` 迁移到 3.0（未迁移库由入口 fail-fast）。

### 环境变量（常用）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | HTTP 端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | 仓库 `./data`（运行时会拒绝） | 数据目录（DB、`secret.key`、订阅缓存）；运行时必须显式指向非仓库目录，容器内为 `/data` |
| `ADMIN_PASSWORD` | 无 | 可选；设置后每次启动同步管理员密码，留空则使用初始化页面 |
| `PROXY_SOCKET` | 无 | 反向代理 Unix socket（可选） |
| `TRUST_PROXY` | 无 | 可信代理 IP/CIDR，用于取真实客户端 IP |
| `VM_ENABLED` | `1` | 镜像内置 VictoriaMetrics 开关；`0` 关闭（仅 Docker 生效） |
| `VM_LATENCY_OFFSET` | `10s` | 指标延迟可见窗口（1–300 秒，整数 + `s`/`m`/`h`；非法值回退 `10s`） |
| `VM_URL` | `http://127.0.0.1:8428` | 指标写入/查询地址（仅 `http` + loopback；空值或非 loopback=禁用集成） |
| `VM_QUEUE_MAX` | `2000` | VM 异步写入队列上限（行） |

完整变量、反向代理、数据备份、密码找回与安全建议见 [`docs/usage.md`](docs/usage.md)。

## 功能概览

- **资源**：代理规则、书源净化/目录规则、TVBox 源、书源合集（Legado/阅读）、OPML、AI 模型、通用文件；支持第三方链接导入、定时同步、在线编辑、版本历史与一键恢复。资源只作为聚合来源，不再直接发布，没有资源级公开地址或访问密钥。
- **聚合**：订阅、规则、TVBox、书源订阅、文件（OPML/raw）、AI 聚合（一地址多类型）、整包配置（profile），以及独立的 MCP 聚合；固定公开地址，支持启停、访问密钥、ETag/304。整包与 TVBox 的规则/子源 provider 使用聚合自身路径与 token。
- **AI 聚合**：`/ai/<slug>` 一个地址接入 8 类模型（对话/向量/重排/语音合成/语音识别/图像/视频/审核）；模型行端点按 11 种内置协议预设（OpenAI Chat Completions / Responses / Responses Compact / Anthropic / Embeddings / Rerank / Speech / Transcriptions / Images / Video / Moderation），详见 [`docs/ai-model-types.md`](docs/ai-model-types.md)；目标到模型行，主备/常规两种模式（priority 大优先、同层权重）、故障转移、冷却、SSE、工具调用、`/v1/models`、`count_tokens`、预算与用量日志。
- **MCP**：资源层 `/mcp/s/<slug>`、聚合层 `/mcp/g/<slug>`、内置 `subdeck`；Token 绑定端点，支持工具开关与四维限流。
- **AI 助手**：网页内置，兼容 OpenAI Chat Completions；工具可抓取、探测、诊断资源/聚合/TVBox/规则/AI 端点/日志，写入先生成提案。它不走 MCP transport，只与 MCP 共用工具注册表/执行器，详见 [`docs/ai-assistant-mcp.md`](docs/ai-assistant-mcp.md)。
- **可观测**：流量统计、AI 消耗、访问日志、操作日志、通知记录；通知支持通用 Webhook（标准 JSON / 飞书文本 / 自定义模板）与邮件（SMTP），覆盖 20 类事件。
- **监控**：主机管理与服务可用性监控两个 tab。主机用 Go 采集器一键接入（`hk_` token、公开上报、到期/标签、产物下载与 SHA-256），卡片显示采集器版本，落后于当前发布版本时提示可升级（手动升级为重新执行当前安装命令；另提供逐主机可选的自动升级，默认关闭）；卡片复制图标默认生成并复制 30 分钟一次性兼容短命令（`curl -fsSL <链接> | sh -c '<root/sudo 判断>'`：root 直接执行、非 root 有 sudo 用 sudo；接入信息另提供 root `| sh` / sudo `| sudo sh` 两版；仅能成功打开一次，勿在聊天/浏览器预览，生成后直接到终端执行，重新生成立即作废旧链接），完整命令在接入信息「高级」或「更多 → 复制完整命令」进入；接入信息已精简，token 只读并在行内提供「轮换」，另提供含 token 的 `.sh` 安装脚本与双架构离线包（`install.sh` + `linux-amd64/arm64` + `SHA256SUMS`），三种快捷方式随 token 轮换/删除失效；短链接兑换写 `host.install_link.redeem` 审计（仅结果/主机/server time，不含链接 id/token/IP/UA）。安装脚本兼容 OpenWrt 无 sudo 的 root 与群晖等 noexec 临时目录；试报 429 只提示跳过并等下一周期，采集器上报失败按 `HTTP <状态码>`/`network error` 输出分类，服务端错误信息经白名单、脱敏与截断。服务支持 HTTP/TCP/Ping 探测、心跳、24h/30d 可用率、证书、通知与可选 token 的公开状态页（默认关闭）。
- **插件（L1 受限转换 / L2 插件宿主与管理）**：L1 只开放规则聚合公开输出变换（`rules.output.transform`）一个纯数据转换扩展点；管理员在「设置 → 插件」安装/绑定/启停/试运行/卸载单文件 JSON 包（manifest + `index.mjs`），独立 Node 权限模型子进程隔离，失败 fail-open 与连续失败自动停用，官方示例插件 dogfooding，见 [`docs/plugins.md`](docs/plugins.md)。L2 提供「扩展 → 插件管理」（`/plugins`）与受控插件宿主：从 GitHub/Gitee 公开仓库或上传 zip/tar 包预览安装，以独立 Node 权限模型子进程运行，`host.v1.*` 能力按 manifest 权限开放，配置密钥加密保存，插件页面通过沙箱 iframe + 短期 token 嵌入，支持启停/配置/更新/回滚/卸载与日志；不做插件市场、不做运行时 `npm install`（依赖仅安装/升级时一次性受控 `npm ci`）、不做多租户或强沙箱，见 [`docs/plugin-host.md`](docs/plugin-host.md) 与 [`docs/plugin-system-decision.md`](docs/plugin-system-decision.md)。
- **体检**：书源、代理订阅、TVBox/直播源体检；只做网络层探测，不保存完整 URL 或敏感 header。

## 界面与设计

管理端为 React 界面：左侧导航分为资源、聚合、AI 助手、监控、统计与日志、扩展（插件管理）、设置。聚合卡片展示公开路径、启停、类型、密钥与缓存状态；资源卡片只展示启用状态与内容来源，发布入口统一为「去聚合发布」；监控页分主机与服务两个 tab。深浅色与 390px 移动端可用。

![资源列表](docs/screenshots/resources.png)

![聚合列表](docs/screenshots/aggregates.png)

更多截图见 [`docs/usage.md`](docs/usage.md) 的「界面预览」。视觉与交互契约见 [`DESIGN.md`](DESIGN.md)。

## 项目结构（3.0）

```text
server.ts                 # 进程入口：默认 Fastify（initDb → buildApp → listen → 后台任务）与优雅退出
src/
  entry/                  # Fastify 进程入口（fastify-entry）
  composition/            # 应用装配根与 b3a/b3b/b3c/b4/b5a/b5b 服务组合
  http/fastify/           # Fastify 路由、鉴权、中间件、静态与公开响应
  platform/               # 3.0 DB/迁移/备份/恢复/密钥（initDb 注入）
  infra/                  # 配置、客户端 IP、日志、代理 socket、内嵌 Sub-Store
  modules/                # 领域模块（b3b/b3c/b4/b5a/b5b/b6a + auth/holidays/logs/...）
  shared/                 # 无副作用共享工具
web/                      # React 19 + Vite + TypeScript + Tailwind v4 源码
  src/{app,pages,components,lib,hooks,styles}
public/                   # Vite 构建产物，不手写
test/                     # node:test 后端测试
e2e/                      # Playwright
scripts/                  # 构建、门禁、检查脚本
docs/                     # 长期文档；索引 docs/README.md
（内部 AI 流水线配置不随公开仓库发布）
```

更完整的进程/端口/数据流/模块边界见 [`docs/architecture.md`](docs/architecture.md)。

## 开发与质量门禁

```bash
npm run gate:dev    # diff + docs + lint/format + contract + build（含 typecheck）+ size
npm run gate:test   # gate:dev + 后端全量测试 + 前端测试 + e2e
npm run docs:check  # 文档/规范/链接/版本/密钥检查
npm run licenses:check  # 生产依赖 + 前端打包闭包许可证覆盖
npm run public:check    # 公开树构建、docs:check 与脱敏扫描（末行 scanned=n hits=0）
```

- 后端测试：`npm test`（`node:test`，测试文件数量以脚本发现为准）
- 前端测试：`npm run test:web`（Vitest + RTL）
- 端到端：`npm run e2e`（Playwright）
- 代码规范：[`docs/coding-standards.md`](docs/coding-standards.md) v3.4
- 文档入口：[`AGENTS.md`](AGENTS.md) → [`docs/README.md`](docs/README.md)

## 公开端点（摘要）

| 类型 | 路径 |
| --- | --- |
| 聚合 | `/rules/proxy|replacerule|tocrule/<slug>`、`/tvbox/<slug>`、`/booksource/<slug>`、`/sub/<slug>`（`?target=<格式>`）、`/profile/<slug>`、`/opml/<file-slug>`、`/raw/<file-slug>`；格式端点保留 `/rules/proxy/<slug>.sing-box.json`、`.adguard.txt` |
| 聚合内 provider | `/profile/<slug>/rule/<key>`、`/tvbox/<slug>/source/<key>.json` |
| AI 聚合 | `/ai/<slug>`、`/ai/<slug>/v1/models`、`/ai/<slug>/v1/messages`、`/ai/<slug>/v1/chat/completions`、`/ai/<slug>/v1/responses` |
| MCP | `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` |
| 监控 | `POST /api/v1/host/report`、`/api/v1/host/agent/<version>/{install.sh,SHA256SUMS,linux-amd64,linux-arm64}`、`/install/<id>`（一次性安装短链接，30 分钟/单次，兑换写审计，不含链接 id/token/IP/UA）、`/status/<slug>` |
| 健康检查 | `/health` → `{"status":"ok","version":"..."}` |

资源不直接发布：资源级旧路径返回 404；公开地址由站点根路径 + 聚合公开路径组成，是否启用、访问密钥与具体 slug 以页面为准。4.1 起公开聚合只保留无后缀路径，旧后缀与 `/deck`、`/cc`、`/i`、`/status-page`、`/api/host/*` 一律 404（不跳转）。主机上报、采集器产物、一次性安装短链接与服务状态页只提供根路径；服务状态页默认关闭、可选 token。公共链接不承诺永久稳定，变更时会在任务产物中列「旧 → 新」。

## 限制

- 面向个人/小团队单实例，不做多租户、计费平台、复杂 RBAC。
- 不代理视频流，不自动删除失效源；体检只代表网络层可达，不代表内容可用。
- 服务监控允许私网目标，但始终阻断云元数据、回环、link-local、未指定、组播与广播地址；通知渠道的内网放行规则见 [`docs/usage.md`](docs/usage.md)。
- 默认不做旧版兼容；公开链接/接口/字段变更会明确列为不兼容变更。
- 中文优先：界面、操作/错误消息与文档以简体中文为主，英文仅保留 `README.en.md`、`docs/en/deployment.md`、`docs/en/security.md` 最小集；不做英文 UI 与翻译框架，详见 [`docs/i18n-policy.md`](docs/i18n-policy.md)。
- 插件：L0 配置化扩展继续保留；L1 受限转换插件（仅规则聚合公开输出变换）与 L2 受控插件宿主 + 插件管理已交付；L2 无插件市场、无运行时 `npm install`（依赖仅安装/升级时一次性受控安装）、无多租户、无强沙箱，已支持插件包预览安装、启停/配置/升级/回滚/卸载、插件页面 iframe + 短期 token、数据/日志/快照备份与审计；更大范围的依赖替换与插件平台扩展（公共插件路由/流式能力、订阅内容写入 API 等）作为后续任务推进。决策、已知限制与后续边界见 [`docs/plugin-system-decision.md`](docs/plugin-system-decision.md)、[`docs/plugins.md`](docs/plugins.md) 与 [`docs/plugin-host.md`](docs/plugin-host.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | 项目事实、命令、硬约束、文档地图（所有 AI 工具入口） |
| [`docs/README.md`](docs/README.md) | 文档唯一索引、阅读顺序、英文文档入口 |
| [`docs/architecture.md`](docs/architecture.md) | 进程/端口/目录/数据流/仓库地图/公开端点 |
| [`docs/usage.md`](docs/usage.md) | 部署、初始化、使用、反代、备份、安全 |
| [`README.en.md`](README.en.md) | 英文概览、快速开始、环境变量、公开端点 |
| [`docs/en/deployment.md`](docs/en/deployment.md) | 英文部署、备份、升级、回滚、签名与多架构说明 |
| [`docs/en/security.md`](docs/en/security.md) | 英文威胁模型、安全边界与披露流程 |
| [`docs/open-source.md`](docs/open-source.md) | 公开树、脱敏允许占位与公开前确认项 |
| [`docs/api-reference.md`](docs/api-reference.md) | 由 OpenAPI 契约生成的静态 API 参考（认证、错误模型、操作摘要与示例） |
| [`docs/i18n-policy.md`](docs/i18n-policy.md) | 中文优先方向与英文最小集边界 |
| [`docs/release-policy.md`](docs/release-policy.md) | 支持窗口、发布顺序、版本校验、镜像签名验证与公开快照同步 |
| [`docs/plugins.md`](docs/plugins.md) | L1 受限转换插件：扩展点、包/manifest、隔离与失败语义、官方示例、API 摘要与安全边界 |
| [`docs/plugin-host.md`](docs/plugin-host.md) | L2 插件宿主与插件管理：manifest/包、host.v1 API、隔离/限额、受控出站、iframe/token、数据/日志/快照/备份、升级回滚、审计与边界 |
| [`docs/plugin-system-decision.md`](docs/plugin-system-decision.md) | 插件系统决策（L0 保留、L1 受限转换插件、L2 受控插件宿主 + 插件管理、边界与重开条件） |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 贡献指南、CLA 与门禁命令 |
| [`SECURITY.md`](SECURITY.md) | 漏洞私密报告与支持范围 |
| [`docs/coding-standards.md`](docs/coding-standards.md) | 代码规范 v3.4 |
| [`DESIGN.md`](DESIGN.md) | UI 设计契约 |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本历史 |

## 开源许可

本仓库中由 Sub-Deck 项目创作的代码以 **GNU Affero General Public License v3.0 only（AGPL-3.0-only）** 发布，版权行 `Copyright (C) 2026 godofwar`，完整条款见 [`LICENSE`](LICENSE)。对应源码地址：<https://github.com/z499738316/subdeck>。

- 你可以使用、修改和分发本项目，但分发修改版时必须保留同一许可证并提供完整的对应源码。
- 如果修改后的版本作为网络服务向他人提供，AGPL-3.0 第 13 条要求向这些用户提供对应源码。
- 本项目按「现状」提供，不附带任何明示或默示担保。
- 如需闭源商用或其他与 AGPL-3.0 不兼容的使用方式，请先联系项目维护者取得单独授权；外部贡献按 [`CLA.md`](CLA.md) 授予项目方再许可权，详见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。
- 应用仓库不以 npm 包发布（`package.json` 保留 `private: true`）。

### 第三方组件

订阅转换核心来自 [Sub-Store](https://github.com/sub-store-org/Sub-Store)（AGPL-3.0），以未修改的官方后端 bundle 形式随镜像分发；本仓库不包含 Sub-Store 前端。固定版本、bundle 哈希、许可证原文与对应源码地址见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

Sub-Store 的版权归其上游作者所有，并继续适用其自身许可证；本项目的 AGPL-3.0-only 授权不会改变该第三方组件的授权与归属。
