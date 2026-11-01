# ConfigDeck · 配置工作台

自托管的配置管理与发布面板。在网页里编写 Nikki / mihomo 规则集、影视仓 / TVBox 源和任意文本配置，保存后立即生成可供客户端读取的订阅链接；内置 AI 助手，可通过聊天生成或修改配置，并在应用前查看差异。

同时集成 **Sub-Store**：在受登录保护的嵌入页里维护机场订阅与组合订阅，再把组合订阅的节点与 ConfigDeck 规则集合并成一份可直接导入 mihomo / Nikki 的完整配置。

运行时零依赖：Node.js 原生 HTTP 服务 + SQLite（`node:sqlite`）+ 原生前端，无需安装 npm 包。Sub-Store 扩展前端只在构建 Docker 镜像时编译，并打包进 `configdeck` 镜像。

![资源列表](docs/screenshots/resources.png)

## 功能

- **多类型资源**：Nikki / mihomo 规则集、影视仓 / TVBox JSON、通用文本，分别发布为 `.list`、`.json`、`.txt`。
- **在线编辑**：行号、草稿自动保存、版本冲突保护、导入 / 导出、复制资源。
- **订阅发布**：保存即生效，支持 ETag / 304、Last-Modified、CORS，Nikki 定时拉取更省流量。
- **访问密钥**：可为单个资源开启 token 保护，通过查询参数或请求头校验。
- **AI 助手**：兼容 OpenAI Chat Completions 协议，支持 DeepSeek、OpenAI、Moonshot、中转站等；给出完整新内容并展示行级差异，确认后才写入编辑器。
- **影视仓源**：编辑时校验 JSON 结构，统计站点与直播数量。
- **Sub-Store 集成**：登录后直接进入 Sub-Store 原生界面，扩展在其侧栏追加「工作台」分组（资源列表、聚合配置、AI 助手、设置、退出登录），选中后 ConfigDeck 在内容区打开，侧栏与移动端 tabbar 保持不动；手机端另有底部「工作台」入口。「AI 助手」会在工作台内容区打开全屏对话界面。由 ConfigDeck 登录保护，Sub-Store 的 3000 / 3001 端口不对外暴露；主题自动跟随 Sub-Store。扩展层不修改上游源码，升级 Sub-Store 不产生合并冲突。
- **订阅聚合**：把 Sub-Store 组合订阅的节点与所选 Nikki 规则集合并成完整 mihomo 配置，发布为 `/sub/<slug>.yaml`，支持访问密钥、ETag 与缓存回退。
- **精致界面**：深 / 浅色主题、响应式布局，手机浏览器也能编辑。
- **Docker 部署**：Compose 双服务运行，数据保存在挂载目录，升级不丢配置；Sub-Store 后端仍使用官方镜像，可独立更新。

| 编辑器 | AI 差异确认 |
| --- | --- |
| ![编辑器](docs/screenshots/editor.png) | ![AI 差异](docs/screenshots/ai-diff.png) |

| 设置 | 移动端 |
| --- | --- |
| ![设置](docs/screenshots/settings.png) | ![移动端](docs/screenshots/mobile.png) |

## 快速开始

### 方式一：Docker（推荐）

要求已安装 Docker 与 Docker Compose。

```bash
docker compose up -d --build
docker compose logs -f configdeck
```

Compose 会同时启动两个服务：

| 服务 | 作用 | 对外端口 |
| --- | --- | --- |
| `configdeck` | 工作台、公开订阅、登录保护、嵌入代理、带扩展的 Sub-Store 前端 | `8787`、`8788` |
| `substore` | 官方 `xream/sub-store` 镜像，仅提供后端 API，仅内部网络 | 不暴露 |

首次构建会从 GitHub 拉取固定提交的 Sub-Store-Front-End，安装依赖并注入 ConfigDeck 扩展，因此需要能访问 GitHub 与 npm 源。首次启动会生成随机管理员密码，日志中会打印一行：

```
  首次启动，已生成管理员密码：
  xxxxxxxxxxxx
```

密码同时写入 `./data/admin-password.txt`。浏览器访问 `http://服务器IP:8787`，使用账号 `admin` 和该密码登录。登录成功后浏览器会直接进入带扩展的 Sub-Store 界面，不再停留在 ConfigDeck 外壳：原有订阅、文件、同步、归档、我的菜单保持不变，侧栏下方新增「工作台」分组，点开资源列表、聚合配置、AI 助手或设置时 ConfigDeck 会在内容区打开，不会离开 Sub-Store。管理员账号和密码都可以在「设置 → 管理员账号与密码」中修改。手机端使用底部 tabbar 的「工作台」入口。Sub-Store 首次启动需要拉取镜像，若嵌入页提示未连接，稍等片刻刷新即可。

已登录时再次访问 `8787` 会自动跳转到 Sub-Store；未登录直接访问 `8788` 会回到 `8787/#/login`，登录始终由 ConfigDeck 处理。

也可以复制 `.env.example` 为 `.env`，取消注释并设置 `ADMIN_PASSWORD` 来指定初始密码：

```bash
cp .env.example .env
# 编辑 .env，设置 ADMIN_PASSWORD=你的密码
docker compose up -d
```

> `ADMIN_PASSWORD` 会在**每次容器启动时**把管理员密码同步为该值，适合找回密码；日常使用建议在设置好密码后从 `.env` 中移除。

停止与升级：

```bash
docker compose down          # 停止并移除容器（数据仍保留在 ./data 与 ./substore-data）
docker compose up -d --build # 重新构建并启动 ConfigDeck

# 只更新 Sub-Store 后端（不影响 ConfigDeck 数据与配置）
docker compose pull substore
docker compose up -d substore

# 更新带扩展的 Sub-Store 前端：修改 .env 中的 SUBSTORE_FRONTEND_REF 后重建 ConfigDeck
docker compose build configdeck
docker compose up -d configdeck
```

> `xream/sub-store` 使用 `latest` 标签，方便跟随官方更新。若希望锁定版本，可将 `docker-compose.yml` 中的镜像改为具体标签。
>
> Sub-Store 前端固定到经过验证的上游提交，避免自动更新后扩展失效。升级前端时在 `.env` 中设置新的 `SUBSTORE_FRONTEND_REF`（提交哈希），再执行 `docker compose build configdeck`。后端升级后如果界面出现兼容问题，也应同步更新前端提交。

### 方式二：本地运行

需要 Node.js **22.20 或更高版本**（使用了内置 `node:sqlite`）。

```bash
npm start
```

访问 `http://localhost:8787`，使用账号 `admin` 登录（首次密码见终端输出或 `data/admin-password.txt`）。登录后直接进入带扩展的 Sub-Store 界面。

开发时可使用 `npm run dev`，修改后端代码后自动重启。

本地使用 Sub-Store 嵌入与聚合时，需要另外运行 Sub-Store。两种方式：

```bash
# 方式 A：使用构建好的、带 ConfigDeck 扩展的前端（推荐）
SUBSTORE_API_URL=http://127.0.0.1:3000 \
SUBSTORE_FRONTEND_DIST=/path/to/Sub-Store-Front-End/dist \
EMBED_PORT=8788 \
npm start

# 方式 B：直接使用官方前端（只有 Sub-Store 原生功能，没有「工作台」菜单）
SUBSTORE_API_URL=http://127.0.0.1:3000 \
SUBSTORE_FRONTEND_URL=http://127.0.0.1:3001 \
EMBED_PORT=8788 \
npm start
```

构建带扩展的前端见 [`substore-frontend/README.md`](substore-frontend/README.md)。`SUBSTORE_FRONTEND_DIST` 会让 ConfigDeck 在 `127.0.0.1` 上启动内置静态服务，浏览器仍然只能通过受登录保护的 `EMBED_PORT` 访问。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 主服务监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | 项目下的 `data/` | 数据目录（Docker 中为 `/data`） |
| `ADMIN_PASSWORD` | 空 | 设置后每次启动同步管理员密码；为空则沿用数据库中的密码 |
| `EMBED_PORT` | `8788` | Sub-Store 认证嵌入端口，需在 Compose / 防火墙上放行 |
| `SUBSTORE_API_URL` | 空 | Sub-Store 后端地址，如 `http://substore:3000` |
| `SUBSTORE_FRONTEND_URL` | 空 | 未设置 `SUBSTORE_FRONTEND_DIST` 时使用的 Sub-Store 前端地址，如 `http://substore:3001` |
| `SUBSTORE_FRONTEND_DIST` | 空 | 构建后的 Sub-Store 前端目录；设置后由内置静态服务在 `127.0.0.1` 托管，优先于 `SUBSTORE_FRONTEND_URL` |
| `SUBSTORE_FRONTEND_PROXY_PORT` | `3101` | 内置前端服务的回环端口，仅在 `SUBSTORE_FRONTEND_DIST` 启用时使用 |
| `COOKIE_DOMAIN` | 空 | 跨子域名共享登录 Cookie 时设置，如 `.example.com` |
| `EMBED_PUBLIC_URL` | 空 | 嵌入页完整对外地址；留空则为「当前域名 + EMBED_PORT」 |
| `TZ` | 系统时区 | 容器时区，Compose 默认 `Asia/Shanghai` |

修改对外端口时，编辑 `.env` 中的 `PORT` / `EMBED_PORT`；Compose 会同时调整容器监听与端口映射。若只改映射而内外端口不同，需要额外设置 `EMBED_PUBLIC_URL`。

不配置 Sub-Store（`SUBSTORE_API_URL` 与前端）时，ConfigDeck 的规则集、影视仓与 AI 功能仍然可用，只是 Sub-Store 嵌入和订阅聚合会提示未接入。

## 使用指南

### 1. 新建与编辑资源

在资源列表点击「新建资源」，选择类型：

- **Nikki 规则集**：每行一条规则，`#` 开头为注释。
- **影视仓源**：完整 JSON 对象，保存时会校验 `sites` / `lives` 结构。
- **通用文件**：任意文本，例如覆写片段、说明文件。

编辑器支持 `Ctrl / Cmd + S` 保存、`Tab` 插入缩进、草稿自动恢复。保存后卡片上的订阅链接立即生效。

资源的名称、标识（slug）、发布开关、访问密钥等，在编辑器右上角「⋯ → 资源设置」中修改。**标识决定公开链接路径**，修改后旧链接立即失效。

### 2. 接入 Nikki / mihomo

在规则集编辑器中点击「配置片段」，会生成类似下面的 `rule-providers` 片段：

```yaml
rule-providers:
  private_proxy_rules:
    type: http
    behavior: classical
    format: text
    url: "https://config.example.com/rules/private_proxy_rules.list"
    interval: 86400
```

把它合入 mihomo 配置，并在 `rules` 中引用：

```yaml
rules:
  - RULE-SET,private_proxy_rules,PROXY
  - RULE-SET,private_direct_rules,DIRECT
  - MATCH,DIRECT
```

需要理解的三个选项：

| 选项 | 可选值 | 说明 |
| --- | --- | --- |
| `behavior` | `classical` / `domain` / `ipcidr` | 规则类型：完整规则 / 仅域名 / 仅 IP 段 |
| `format` | `text` / `yaml` | `text` 原样输出每行；`yaml` 输出 `payload:` 列表 |
| `interval` | 60 ～ 2592000 秒 | 客户端拉取间隔 |

- classical 规则示例：`DOMAIN-SUFFIX,google.com,PROXY`、`IP-CIDR,192.168.0.0/16,DIRECT,no-resolve`。
- 如果选择 `domain` 或 `ipcidr`，内容只写域名 / IP 段即可。
- 规则末尾的策略名必须与你自己的策略组一致；AI 生成时通常使用 `PROXY` / `DIRECT`，请按需调整。

**访问密钥**：开启后，订阅链接需要附加 `?token=xxx`：

```yaml
    url: "https://config.example.com/rules/private_proxy_rules.list?token=xxxxxxxx"
```

也可以使用请求头，避免 token 出现在访问日志中：

```yaml
    url: "https://config.example.com/rules/private_proxy_rules.list"
    header:
      X-Access-Token: "xxxxxxxx"
```

在「资源设置」中可一键生成随机 token。

### 3. Sub-Store 与订阅聚合

登录后 Sub-Store 就是主界面，不需要再点击额外入口：

- **进入方式**：在 `8787` 使用管理员账号 + 密码登录，浏览器直接进入 `8788` 的 Sub-Store 界面。访问 8788 端口时先校验 ConfigDeck 登录会话，再代理到内部 Sub-Store；Sub-Store 自带的 `/api` 没有鉴权，因此 3000 / 3001 端口只在 Compose 内部网络开放，不要发布到公网。未登录访问 8788 会跳回登录页，已登录访问 8787 会自动进入 Sub-Store。
- **工作台菜单**：Sub-Store 原有「订阅 / 文件 / 同步 / 归档 / 我的」菜单不变；扩展在侧栏追加「工作台」分组，点击资源列表、聚合配置、AI 助手或设置时，ConfigDeck 以内容模式嵌入同一页面的内容区，Sub-Store 侧栏与移动端 tabbar 始终保留。手机端从底部「工作台」入口打开菜单。
- **主题与退出**：Sub-Store 切换明暗主题时，面板会同步跟随；退出登录由 ConfigDeck 处理，完成后回到登录页。直接打开 8788 端口时，扩展会从 `localStorage` 恢复上次的 ConfigDeck 地址。
- **聚合配置**：创建聚合时选择「Sub-Store 组合订阅」作为节点来源，勾选要合并的 Nikki 规则集，并为每条规则集选择命中策略。

> 前端基于 [Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End) 构建，通过独立扩展文件注入菜单，没有修改上游源码；后端仍使用官方 `xream/sub-store` 镜像。升级方式见「快速开始 → 停止与升级」，扩展结构与构建方法见 [`substore-frontend/README.md`](substore-frontend/README.md)。

创建的聚合会发布为：

```
https://config.example.com/sub/<slug>.yaml
```

把这个地址填进 mihomo / Nikki 的订阅即可。生成的配置包含：

- `proxies`：组合订阅中的全部节点；自动清理 Sub-Store 内部字段，节点重名时自动改名。
- `proxy-groups`：`🚀 节点选择`、`♻️ 自动选择`、`🎯 全球直连`、`🐟 漏网之鱼`。
- `rule-providers` / `rules`：所选规则集，按配置的策略生成 `RULE-SET`，最后以 `MATCH,🐟 漏网之鱼` 兜底。
- 高级选项可调整混合端口、DNS 模式（fake-ip / system）、IPv6 与局域网连接。

保存后 ConfigDeck 会实时从 Sub-Store 读取节点并生成配置，结果缓存 30 秒；Sub-Store 暂时不可用时回退到最近一次成功的缓存，并通过 `X-ConfigDeck-Cache: stale` 标出。公开端点支持 ETag / 304 与 CORS。

注意：

- Sub-Store 页面里生成的分享 / 订阅链接指向 Sub-Store 自身，没有对外鉴权，不要直接发给客户端；客户端订阅请使用 ConfigDeck 的聚合链接。
- 聚合配置支持独立的访问密钥（`?token=`），复制链接时会自动带上。
- 修改组合订阅的节点后，无需重新保存聚合；下一次请求（30 秒缓存过期后）会自动同步。

### 4. 接入影视仓 / TVBox

创建「影视仓源」资源后，复制卡片上的地址：

```
https://config.example.com/tvbox/tvbox_main.json
```

在影视仓 / TVBox 类客户端的「配置地址 / 订阅」中填入该地址即可。配置为标准 JSON 对象：

```json
{
  "sites": [
    {
      "key": "example",
      "name": "示例站点",
      "type": 3,
      "api": "https://example.com/api.php/provide/vod",
      "searchable": 1,
      "quickSearch": 1,
      "filterable": 1
    }
  ],
  "lives": [],
  "spider": "",
  "wallpaper": ""
}
```

保存时会检查 JSON 语法与 `sites` / `lives` 是否为数组，并对缺少 `key` / `name` / `api` 的站点给出提示。

### 5. AI 助手

先进入「设置 → AI 助手」填写接口信息。配置完成后可以从三处使用：

- Sub-Store 工作台侧栏的「AI 助手」菜单：在工作台内容区打开全屏 AI 界面，不遮挡 Sub-Store 侧栏与移动端 tabbar。
- 资源列表右上角的「AI 生成」按钮。
- 资源编辑器工具栏的「AI」按钮：结合当前资源内容对话修改。

填写：

| 项目 | 说明 |
| --- | --- |
| 接口地址 baseURL | 一般以 `/v1` 结尾；系统会请求 `{baseURL}/chat/completions` |
| 模型 | 服务商提供的模型名称 |
| API Key | 加密后保存在数据目录，接口只返回掩码 |

常见配置：

| 服务商 | baseURL | 模型示例 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Moonshot | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| 中转站 | 按其文档填写 | 按其支持的模型填写 |

保存后可点击「保存并测试」验证连通性。使用方式：

- 在编辑器右侧打开「AI」，对话会带上当前编辑内容；AI 返回完整的新内容和行级差异，点击「应用到编辑器」后再手动保存。
- 在资源列表点击「AI 生成」，可直接描述需求，AI 会给出新资源建议，确认后创建并进入编辑器。
- AI 不会直接保存或发布任何内容，所有改动都需要你确认。

> 建议使用支持稳定 JSON 输出的模型。超长配置会截断后发送给 AI（约 6 万字符），修改大文件时请分段进行。

## 反向代理

生产环境建议放在 Nginx / Caddy 之后并启用 HTTPS。应用本身只监听 HTTP。

Nginx 示例：

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name config.example.com;

    ssl_certificate     /etc/letsencrypt/live/config.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/config.example.com/privkey.pem;

    # 导入大文件时使用；应用自身限制为 8 MB 请求体
    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

嵌入页有两种 HTTPS 接入方式，任选其一：

**方式 A：同一域名 + 独立端口**（Cookie 天然共享，无需 `COOKIE_DOMAIN`）

给 8788 端口单独配置一个 TLS server：

```nginx
server {
    listen 8788 ssl;
    http2 on;
    server_name config.example.com;

    ssl_certificate     /etc/letsencrypt/live/config.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/config.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8788;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

然后使用 `https://config.example.com:8788` 打开嵌入页；也可以不配置 `EMBED_PUBLIC_URL`，应用会自动拼出该地址。

<details>
<summary>方式 B：独立子域名（如 sub.example.com，使用 443 端口）</summary>

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name sub.example.com;

    ssl_certificate     /etc/letsencrypt/live/sub.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/sub.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8788;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

子域名之间需要共享登录 Cookie，在 `.env` 中设置：

```bash
COOKIE_DOMAIN=.example.com
EMBED_PUBLIC_URL=https://sub.example.com
```

同时到「设置 → 公开地址」填写 `https://config.example.com`。主站与嵌入站必须使用同一协议（都启用 HTTPS），否则会话 Cookie 不会被发送。

</details>

- `X-Forwarded-Proto: https` 会让登录 Cookie 自动带上 `Secure`。
- 应用信任 `X-Forwarded-For` 用于登录限速，请确保 8787 / 8788 端口只对反向代理开放，不要直接暴露到公网。
- 部署后到「设置 → 公开地址」填写 `https://config.example.com`，生成的订阅片段、聚合配置中的规则集地址和复制链接都会使用该域名。
- 应用假设部署在域名根路径；暂不支持子路径反向代理。Sub-Store 嵌入同样按根路径代理。

## 数据、备份与恢复

所有数据都在数据目录（Docker 为挂载的 `./data`）：

| 文件 | 内容 |
| --- | --- |
| `configdeck.db` | 资源、聚合配置、设置、密码哈希、加密后的 AI Key |
| `secret.key` | 用于解密 AI Key 的密钥 |
| `admin-password.txt` | 首次生成的密码，修改密码后自动删除 |

Sub-Store 的数据（订阅、组合订阅、脚本等）保存在另一个挂载目录 `./substore-data`，与 ConfigDeck 数据库相互独立。

备份（建议先停止容器，保证 SQLite 文件一致）：

```bash
docker compose stop
cp -a data backups/configdeck-$(date +%F)
cp -a substore-data backups/substore-$(date +%F)
docker compose start
```

恢复时把备份目录内容放回 `./data` / `./substore-data` 再启动即可。`secret.key` 必须与数据库一起备份，否则已保存的 AI Key 无法解密（可在设置中重新填写）。

## 密码找回

如果忘记密码，在 `.env` 或 `docker-compose.yml` 中设置 `ADMIN_PASSWORD`，重启容器：

```bash
docker compose up -d
```

使用该密码登录，到「设置 → 管理员账号与密码」改成新密码，然后从 `.env` 中移除 `ADMIN_PASSWORD` 并再次 `docker compose up -d`。移除后重启不会覆盖新密码。管理员账号默认是 `admin`，也可以在同一面板中修改。

## 安全建议

- 使用 HTTPS，并只通过反向代理访问面板。
- 在「设置 → 管理员账号与密码」中修改初始密码；`admin-password.txt` 用完即删（改密后会自动删除）。
- 对包含敏感信息的公开资源开启访问密钥；订阅 token 可能出现在 URL 与日志中，优先使用 `X-Access-Token` 请求头。
- Sub-Store 的 3000 / 3001 端口没有账号密码鉴权，必须保持只在 Compose 内部网络；对外只暴露经过 ConfigDeck 登录校验的 8788 嵌入端口。
- 聚合配置同样可开启访问密钥；公开的 `/sub/<slug>.yaml` 会包含节点信息，未启用 token 时任何知道链接的人都能读取。
- 登录接口限制了每个 IP 每分钟 6 次失败尝试。
- 备份文件包含密码哈希与加密密钥，请妥善保管。
- AI Key 使用 AES-256-GCM 加密存储，但拥有数据目录读取权限的人仍可解密，请限制目录权限。

## 项目结构

```
.
├── server.js              # HTTP 服务、路由、公开订阅端点
├── src/
│   ├── aggregates.js      # 订阅聚合：校验、配置生成、缓存
│   ├── ai.js              # AI 对话、JSON 协议解析
│   ├── auth.js            # 会话、登录限速、管理员密码
│   ├── crypto.js          # scrypt 密码哈希、AES-256-GCM
│   ├── db.js              # SQLite 数据访问
│   ├── embed.js           # Sub-Store 认证嵌入与反向代理
│   ├── frontend-static.js # 托管带扩展的 Sub-Store 前端（仅回环地址）
│   ├── paths.js           # 目录路径
│   ├── resources.js       # 资源校验、统计、公开内容渲染
│   ├── settings.js        # AI / 公开地址设置
│   └── substore.js        # Sub-Store API 客户端
├── public/                # 原生前端（HTML / CSS / ES Modules）
├── substore-frontend/     # Sub-Store 前端扩展与构建脚本
│   ├── extension/         # 独立扩展 JS / CSS、构建后注入脚本
│   ├── serve.mjs          # 本地预览服务
│   └── README.md          # 扩展结构、构建与升级说明
├── data/                  # 运行时数据（不提交）
├── substore-data/         # Sub-Store 数据（不提交）
├── docs/screenshots/      # 文档截图
├── THIRD_PARTY_NOTICES.md # 第三方组件与许可证声明
├── Dockerfile
├── docker-compose.yml
└── docker-entrypoint.sh
```

## 公开端点

| 路径 | 内容 |
| --- | --- |
| `/rules/<slug>.list` | mihomo 规则集（按 text / yaml 转换） |
| `/tvbox/<slug>.json` | 影视仓 JSON |
| `/raw/<slug>.txt` | 通用文本 |
| `/sub/<slug>.yaml` | 订阅聚合生成的完整 mihomo 配置 |

仅当资源 / 聚合开启「发布」时可访问；开启访问密钥后需提供 `?token=` 或 `X-Access-Token` 请求头。`/sub` 端点还支持 ETag / 304、`Last-Modified` 与 CORS，并在 Sub-Store 暂时不可用时回退到最近一次缓存。

## 限制

- 单管理员账号，无多用户与权限体系；Sub-Store 嵌入共用这一个登录状态。
- SQLite 单实例，适合个人或家庭使用；不支持多副本同时写入。
- 不支持子路径部署；公开链接始终位于站点根路径下。
- 订阅聚合以 Sub-Store 的「组合订阅」为单位读取节点；单个订阅需要先在 Sub-Store 中组合后再聚合。
- Sub-Store 更新频繁，后端官方镜像使用 `latest` 便于跟进；前端固定到已验证的上游提交，升级后建议打开嵌入页确认扩展菜单与功能正常。
- 嵌入登录依赖同站 Cookie：同域不同端口可直接使用；不同子域名需要设置 `COOKIE_DOMAIN` 且两端使用同一协议。

## 第三方组件

Sub-Store 管理前端基于 [Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End)（GPL-3.0）构建，后端使用官方 `xream/sub-store` 镜像（AGPL-3.0）。许可证原文、固定提交与构建方式见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`substore-frontend/`](substore-frontend/)。
