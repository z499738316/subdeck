# Sub-Deck · 配置工作台

自托管的配置管理与发布面板。在网页里编写 Nikki / mihomo 代理规则、TVBox 源和任意文本配置，也可以直接从第三方链接导入内容；保存后立即生成可供客户端读取的固定链接。内置 AI 助手，可通过聊天生成或修改配置，并在应用前查看差异。

聚合配置分为三种类型：**订阅** 直接选择资源配置里的多条订阅并发布为公开订阅链接，**代理规则**把本机多条规则集合并成一条规则集，**TVBox** 把本机多个 TVBox 源合并成一份多线路配置。三种聚合都有独立的固定公开地址，后台随时更换内容而客户端地址不变。TVBox 源本身可以手写，也可以在创建时从第三方链接导入，导入后默认每 6 小时自动检查更新。

订阅转换由内置的 **Sub-Store 转换核心**完成：官方后端 bundle 作为 Sub-Deck 容器内的子进程运行，只监听 `127.0.0.1`，不再需要第二个容器或独立服务。订阅和订阅聚合都在 Sub-Deck 自己的界面中管理，登录、工作台与订阅转换共用一个入口。运行时零依赖：Node.js 原生 HTTP 服务 + SQLite（`node:sqlite`）+ 原生前端；转换核心使用上游发布的后端 bundle，构建镜像时下载并校验 SHA-256。

当前版本：**1.9.12**。

## 界面预览

以下截图用于演示界面，演示数据均为虚构示例。

| 资源配置 | 聚合配置 |
| --- | --- |
| ![资源配置：规则、TVBox、通用资源与订阅统一管理](docs/screenshots/resources.png) | ![聚合配置：订阅、代理规则和 TVBox 三种聚合](docs/screenshots/aggregates.png) |

| 在线编辑 | AI 助手 |
| --- | --- |
| ![在线编辑：行号、草稿自动保存与保存发布](docs/screenshots/editor.png) | ![AI 助手：生成配置，确认后创建资源](docs/screenshots/ai.png) |

![设置：AI 助手、公开地址与订阅引擎](docs/screenshots/settings.png)

<p align="center">
  <img src="docs/screenshots/mobile.png" alt="手机端资源配置页面" width="320">
</p>

## 功能

- **多类型资源**：代理规则（Nikki / mihomo rule-provider）、TVBox 源、通用文件，分别发布为 `.list`、`.json`、`.txt`。
- **启用 / 停用**：资源列表可直接切换发布状态；停用的资源不对外提供，也不会参与任何聚合，即使之前已在聚合中勾选。聚合卡片同样可以直接切换启用 / 停用，停用后公开链接返回 404，配置本身保留。订阅卡片可以单独停用，停用后不参与任何订阅聚合。
- **第三方链接导入与自动更新**：新建代理规则、TVBox 源或通用文件时，可以手写内容，也可以填写第三方订阅 / 配置链接；TVBox 支持明文、2423 加密与 Base64 JSON，规则集支持逐行文本与 YAML `payload:`。来源链接会随资源保存，默认每 6 小时自动拉取一次最新内容，间隔和开关都可以在「资源设置」中修改；也可以随时点击编辑器顶部的「更新来源」立即拉取。
- **资源来源标记**：资源卡片会标出「自定义」或「第三方链接」，自动更新失败时显示「更新失败」及原因。
- **在线编辑**：行号、草稿自动保存、版本冲突保护、导入 / 导出、复制资源。常用操作（资源设置、更新来源、创建副本、删除资源）直接放在编辑器操作区，不需要展开二级菜单。
- **订阅发布**：保存即生效，支持 ETag / 304 与 CORS；资源、代理规则聚合和 TVBox 聚合还会返回 Last-Modified，Nikki 定时拉取更省流量。
- **访问密钥**：可为单个资源或聚合开启 token 保护，通过查询参数或请求头校验。
- **聚合配置（三种类型）**：
  - **订阅**：直接勾选资源配置里的订阅，发布为固定公开链接，支持多种客户端格式透传。
  - **代理规则**：合并本机多个代理规则资源，按 behavior 校验并精确去重，输出一条规则集。
  - **TVBox**：勾选本机多个 TVBox 源，自动合并多线路、解决 key 冲突并补齐 jar。
- **AI 助手**：兼容 OpenAI Chat Completions 协议，支持 DeepSeek、OpenAI、Moonshot、中转站等；侧栏进入独立对话页面，给出完整新内容并展示行级差异，确认后才写入编辑器。
- **订阅**：在「资源配置 → 订阅」中直接管理单条订阅，支持远程 URL、本地内容、来源合并、请求 UA、标签、缓存与流量开关。聚合配置可以直接引用这些订阅，成员变化后公开链接保持不变。转换使用容器内的官方 Sub-Store 后端，不再运行独立的 Sub-Store 容器或前端。
- **精致界面**：深 / 浅色主题（可跟随系统）、响应式布局，手机浏览器也能编辑；主题切换、退出登录与订阅引擎状态都收在设置页。
- **Docker 部署**：单镜像运行，数据保存在挂载目录，升级不丢配置；订阅引擎随主镜像一起发布，不占用额外端口。

## 快速开始

### 方式一：Docker（推荐）

要求已安装 Docker 与 Docker Compose。

```bash
docker compose up -d --build
docker compose logs -f sub-deck
```

Compose 只启动一个 `sub-deck` 服务：

| 服务 | 作用 | 对外端口 |
| --- | --- | --- |
| `sub-deck` | Sub-Deck：登录保护、工作台、订阅、公开资源与聚合 | `8787` |

首次构建会从 GitHub 下载固定版本的 Sub-Store 转换核心并校验 SHA-256，不需要克隆前端仓库或安装 npm 依赖。首次启动不会生成随机密码：浏览器访问 `http://服务器IP:8787` 会显示初始化页面，由您自行设置管理员账号和密码。设置完成后登录进入工作台，侧栏只有「资源配置」「聚合配置」「AI 助手」「设置」四个入口：代理规则、TVBox、通用文件和订阅都在「资源配置」页面的标签中维护，「聚合配置」用于直接勾选这些订阅或资源并发布固定链接。管理员账号和密码都可以在「设置 → 管理员账号与密码」中修改。转换核心在容器内启动需要几秒钟，可以在「设置 → 订阅引擎」查看当前状态；若显示未就绪，稍等片刻后重新检查即可。

> 初始化页面只在尚未设置管理员时出现。请在第一台设备上完成初始化，不要让未初始化的实例长期暴露在公网。

只有一个入口 `8787`，没有跳转：未登录时在您访问的地址显示登录页，登录成功后原地进入工作台。

也可以复制 `.env.example` 为 `.env`，取消注释并设置 `ADMIN_PASSWORD`，直接指定初始密码并跳过初始化页面（此时账号默认为 `admin`）：

```bash
cp .env.example .env
# 编辑 .env，设置 ADMIN_PASSWORD=你的密码
docker compose up -d
```

> `ADMIN_PASSWORD` 会在**每次容器启动时**把管理员密码同步为该值，适合找回密码；日常使用建议在设置好密码后从 `.env` 中移除。

停止与升级：

```bash
docker compose down          # 停止并移除容器（数据仍保留在 ./data 与 ./substore-data）
docker compose up -d --build # 重新构建并启动 Sub-Deck
```

> 从旧版 ConfigDeck 升级时，容器名由 `configdeck` 变为 `sub-deck`。请先执行 `docker rm -f configdeck`（或使用旧版 compose 执行 `docker compose down`）再启动，避免旧容器继续占用 8787 端口。首次启动会自动把 `configdeck.db` 迁移为 `subdeck.db`，订阅数据目录不受影响。

内置转换核心固定在上游发布版本，升级时修改 `Dockerfile` / `docker-compose.yml` 中的 `SUBSTORE_VERSION` 和 `SUBSTORE_BUNDLE_SHA256`，再执行 `docker compose build sub-deck && docker compose up -d sub-deck`。构建阶段会校验 bundle 哈希，避免使用被替换的文件。

### 方式二：本地运行

需要 Node.js **22.20 或更高版本**（使用了内置 `node:sqlite`）。

```bash
npm start
```

访问 `http://localhost:8787`，首次打开会进入初始化页面，设置管理员账号和密码后即可登录工作台。

开发时可使用 `npm run dev`，修改后端代码后自动重启。运行自动化测试：

```bash
npm test
```

本地运行订阅功能需要一个转换核心 bundle。下载官方发布文件后改名为 `.cjs`（上游 bundle 是 CommonJS，而本项目使用 ESM）：

```bash
mkdir -p substore
curl -fL -o substore/sub-store.bundle.cjs \
  https://github.com/sub-store-org/Sub-Store/releases/download/2.44.2/sub-store.bundle.js
npm start
```

也可以设置 `SUBSTORE_BUNDLE_PATH` 指向任意位置的 bundle。调试时可以设置 `SUBSTORE_EMBEDDED_VERBOSE=1` 查看转换核心日志。

如果已有独立运行的 Sub-Store 后端，可关闭内置引擎并连接它：

```bash
SUBSTORE_EMBEDDED=false \
SUBSTORE_API_URL=http://127.0.0.1:3000 \
npm start
```

未提供 bundle 且未配置外部引擎时，规则、TVBox、资源导入与 AI 仍可用，但订阅与订阅聚合会提示引擎未启动。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 单一入口端口（登录页、工作台与订阅管理共用） |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | 项目下的 `data/` | 数据目录（Docker 中为 `/data`） |
| `ADMIN_PASSWORD` | 空 | 设置后每次启动同步管理员密码；为空则沿用数据库中的密码 |
| `SUBSTORE_EMBEDDED` | `true` | 是否在容器内启动 Sub-Store 转换核心；设为 `false` 时使用 `SUBSTORE_API_URL` |
| `SUBSTORE_EMBED_PORT` | `3100` | 内置转换核心的回环端口，只监听 `127.0.0.1` |
| `SUBSTORE_BUNDLE_PATH` | `substore/sub-store.bundle.cjs` | 转换核心文件路径 |
| `SUBSTORE_DATA_DIR` | `<DATA_DIR>/substore` | 订阅引擎数据目录 |
| `SUBSTORE_EMBEDDED_VERBOSE` | 空 | 设为 `1` 时把转换核心日志输出到容器日志 |
| `SUBSTORE_API_URL` | 空 | 外部 Sub-Store 后端地址；仅在关闭内置引擎时使用 |
| `COOKIE_DOMAIN` | 空 | 跨子域名共享登录 Cookie 时设置，如 `.example.com` |
| `TZ` | 系统时区 | 容器时区，Compose 默认 `Asia/Shanghai` |

修改对外端口时，编辑 `.env` 中的 `PORT` 即可；Compose 会同步调整容器监听与端口映射。

内置引擎依赖镜像内的 `substore/sub-store.bundle.cjs`。如果该文件缺失或启动失败，订阅与订阅聚合会提示引擎未就绪；代理规则、TVBox、资源导入与 AI 不受影响。

## 使用指南

### 1. 资源列表与启用 / 停用

资源列表按「全部 / 代理规则 / TVBox / 通用 / 订阅」分标签，「全部」会混合展示所有资源与订阅；右上角可以直接搜索名称、备注或订阅标签。

每张卡片底部的状态按钮可以切换启用状态：

- **已发布**：资源可以公开访问，也会参与已勾选它的聚合。
- **已停用**：公开链接返回 404；即使之前已在聚合中勾选，聚合也会跳过它。规则聚合会在输出头部注明跳过原因。

停用不会删除内容，重新启用后立即恢复原链接。

卡片底部会标出内容来源：「自定义」表示在本机手写，「第三方链接」表示从外部地址导入。开启自动更新时会显示检查频率，最近一次同步失败则显示「更新失败」及原因。

### 2. 新建资源与第三方链接

在资源列表点击「新建资源」，选择类型：

- **代理规则**：每行一条规则，`#` 开头为注释。
- **TVBox 源**：完整 JSON 对象，保存时会校验 `sites` / `lives` 结构。
- **通用文件**：任意文本，例如覆写片段、说明文件。
- **订阅**：远程订阅 URL 或本地节点内容，由内置订阅引擎管理；选择后点击「下一步」进入订阅编辑器，填写地址、UA、标签和缓存选项。

新建时只需要填写名称，公开链接会自动生成：ASCII 名称按名称转写，中文等无法转写的名称使用 `res` / `agg` 前缀加随机串；如果自动生成的路径已被占用，会再追加随机后缀。链接生成后保持固定，界面无需填写或维护链接路径。

新建弹窗中的「第三方链接」字段适用于前三种本地资源类型：

- **留空**：创建后进入编辑器手动编写，使用该类型的空白模板。
- **填写链接**：创建时由服务端拉取链接内容，直接以该内容创建资源（默认已发布），随后进入编辑器。

导入行为按资源类型区分：

| 资源类型 | 支持的链接内容 |
| --- | --- |
| 代理规则 | 逐行规则文本，或 rule-provider 的 YAML `payload:` 列表（会自动转换为逐行内容） |
| TVBox 源 | 明文 JSON、2423 AES 加密、Base64 JSON；导入后统一保存为标准 JSON |
| 通用文件 | UTF-8 文本；如果返回的是网页会拒绝导入 |

来源链接会保存在资源设置中。编辑器顶部的「更新来源」可以立即重新拉取：内容只写入编辑器，仍需点击「保存」才会发布；未保存的修改会被替换，操作前会二次确认。

资源默认开启定时更新：后台每 6 小时检查一次来源，内容有变化时直接更新已发布内容；已检查但内容没变不会产生新版本。检查间隔可在「资源设置」中修改（最短 5 分钟，最长 30 天），也可以关闭自动更新。同步失败时保留旧内容，卡片显示「更新失败」及原因；如果同步期间手动保存了资源，以手动内容为准，本轮同步跳过。

安全限制：导入接口需要登录；只允许 http / https；每次重定向都会重新校验目标地址，阻止本机与内网地址；跨源重定向会丢弃自定义请求头；单个链接最大 10 MB，拉取超时 25 秒。

编辑器支持 `Ctrl / Cmd + S` 保存、`Tab` 插入缩进、草稿自动恢复。保存后卡片上的公开链接立即生效。

资源的名称、发布开关、访问密钥、第三方链接与自动更新等，在编辑器头部的「设置」中修改。**公开链接在创建时自动生成，之后保持不变**，避免客户端地址失效。

### 3. 代理规则

在代理规则编辑器中点击「配置片段」，会生成类似下面的 `rule-providers` 片段：

```yaml
rule-providers:
  private_proxy_rules:
    type: http
    behavior: classical
    format: text
    url: "https://subdeck.example.com/rules/private_proxy_rules.list"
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
- 通过第三方链接导入的 YAML `payload:` 会转换成逐行内容，避免重复嵌套。

**访问密钥**：开启后，公开链接需要附加 `?token=xxx`：

```yaml
    url: "https://subdeck.example.com/rules/private_proxy_rules.list?token=xxxxxxxx"
```

也可以使用请求头，避免 token 出现在访问日志中：

```yaml
    url: "https://subdeck.example.com/rules/private_proxy_rules.list"
    header:
      X-Access-Token: "xxxxxxxx"
```

在「资源设置」中可一键生成随机 token。

### 4. 聚合配置

聚合配置与资源是两个独立概念：资源保存具体内容，聚合把多个来源组合成一个固定公开地址。创建聚合时先选择类型，三种类型创建后不可变更，避免公开路径与客户端配置发生意外变化。

通用设置：

- **名称**：创建时只需填写名称，公开链接自动生成并保持不变。
- **访问密钥**：开启后公开链接需要 `?token=` 或 `X-Access-Token`。
- **发布开关**：关闭后公开链接返回 404。
- **快捷启停**：聚合列表卡片左下角可以直接切换「已发布 / 已停用」，无需进入编辑弹窗。
- **公开链接冲突**：代理规则聚合与代理规则资源共用 `/rules/` 前缀，TVBox 聚合与 TVBox 源共用 `/tvbox/` 前缀；同一路径不允许同时存在。

#### 4.1 订阅聚合

直接勾选资源配置里的订阅，发布为固定公开链接：

```
https://subdeck.example.com/sub/<slug>.yaml
```

默认输出 mihomo 格式，内容由内置转换核心直接生成并透传，Sub-Deck 不注入代理组或规则。需要其他客户端格式时，在链接后追加 `?target=`：

```
https://subdeck.example.com/sub/<slug>?target=Stash
https://subdeck.example.com/sub/<slug>?target=ClashMeta
https://subdeck.example.com/sub/<slug>?target=Egern
```

支持通用订阅、Stash、mihomo、Egern、Surfboard、Surge、Loon、sing-box 等目标格式；未识别的 `target` 返回 400。内容实时由转换核心生成，因此引擎暂时不可用时公开链接会返回 502。

注意：

- 订阅在 Sub-Deck 的「资源配置 → 订阅」标签中维护，聚合配置直接勾选这些订阅，不需要打开额外的 Sub-Store 界面，也不需要先创建中间层。
- 订阅聚合只负责发布所选订阅；需要合并本机规则集时，请单独创建「代理规则」聚合，或直接在客户端中分别引用。
- 修改聚合所选成员并保存后立即生效；客户端继续使用同一个公开链接。

#### 4.2 代理规则聚合

把本机多条代理规则资源合并成一条规则集，发布为：

```
https://subdeck.example.com/rules/<slug>.list
```

创建时：

- 选择输出 `behavior`（classical / domain / ipcidr）与 `format`（text / yaml）。
- 勾选要合并的代理规则资源；可以点击「全选已启用」。
- 已停用的资源会保留勾选状态并标注，但生成时跳过。
- behavior 与聚合输出不一致的资源也会保留勾选状态，但生成时跳过并给出提示。

生成规则：

- 只包含启用中且 behavior 匹配的资源。
- 按行精确去重，完全相同的规则只输出一次。
- 输出头部注明来源、规则数量与被跳过的资源及原因。
- 至少需要一条可用规则，否则公开链接返回 502。
- `format: yaml` 输出 `payload:` 列表，`text` 输出逐行规则。

公开响应会带上 `X-SubDeck-Mode: rules-aggregate`、规则数与跳过数，支持 ETag / 304、Last-Modified 与访问密钥。

#### 4.3 TVBox 聚合

TVBox 聚合把本机多个 TVBox 源合并为一份多线路配置，发布为：

```
https://subdeck.example.com/tvbox/<slug>.json
```

TVBox 源是「资源配置」中的独立资源：可以手写 JSON，也可以在新建时填写第三方链接导入。来源链接会随资源保存，默认每 6 小时自动检查更新；之后也可在编辑器顶部「更新来源」立即拉取。聚合只引用这些本机资源，不在聚合里直接填写第三方 URL。

创建时可以：

- **TVBox 源**：勾选本机已有的 TVBox 源资源；已停用或类型不符的资源不会参与合并，并会提示。
- **选项**：缓存时间（30–86400 秒，默认 300）、重复线路策略（smart / keep）、是否在线路名称后标注来源。
- **测试合并**：保存前预览线路、直播、解析、规则、DoH、重复合并、改 key、补 jar、警告和每个来源的统计。

合并逻辑：

- `sites[]` 中每一项都是一条独立线路，不同线路全部保留。
- 只有 `key + api + type + ext` 完全相同的条目才视为真重复并合并。
- 相同 `key` 但内容不同的线路会自动改名为 `<key>__<来源资源标识>` 后保留。
- 每个来源的 `spider` 会作为该来源需要 jar 的线路的默认 `jar`；通过第三方链接导入时，相对 jar 路径会按来源 JSON 的最终地址（含重定向）解析为绝对地址后保存。
- 资源支持明文 JSON、2423 AES 加密和 Base64 JSON；导入后统一保存为标准 JSON。

保存后公开地址固定，之后增删或更换源只需重新保存聚合，客户端继续拉同一个 URL。更新保存会清空旧缓存，下一次请求按新的源列表重建。

聚合配置本身是一个 JSON spec，例如：

```json
{
  "version": 1,
  "customResourceIds": [1, 2],
  "options": {
    "cacheTtl": 300,
    "dedupe": "smart",
    "tagNames": false
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `customResourceIds[]` | 引用本机 TVBox 源资源的 ID；停用或类型不符的资源会跳过并提示 |
| `cacheTtl` | 合并结果缓存秒数，30–86400，默认 300 |
| `dedupe` | `smart` 合并真重复；`keep` 全部保留并给重复 key 改名 |
| `tagNames` | 为每条线路名称追加来源名称，方便区分同名站点 |

单个 TVBox 源导入时最大 10 MB，拉取超时 25 秒。聚合直接读取本机资源，不会在公开请求时访问第三方站点；部分源资源不可用时，首次构建会返回其余可用源并在响应头标记 `X-SubDeck-Partial: 1`，已有同源列表缓存时则回退旧缓存并标记 `X-SubDeck-Cache: stale`；全部源不可用且无可用缓存时返回 502。响应头 `X-SubDeck-Cache` 的取值为 `fresh`（刚构建）、`memory` / `sqlite`（缓存命中）或 `stale`（回退旧缓存）。公开端点同样支持访问密钥、ETag / 304、Last-Modified 与 CORS。

> 从 1.8.0 及更早版本升级时，聚合里直接保存的远程源会在下一次保存该聚合时移除。请先在「资源配置」中把对应地址创建为 TVBox 源，再到聚合中勾选；停用聚合不会删除配置。

> 相对 jar 路径在导入时解析，若来源站后来删除了 jar，客户端仍会加载失败。「测试合并」的统计只能确认路径已处理，不能代替源站可用性检查。

### 5. 订阅（资源配置）

在「资源配置」页面的「订阅」标签管理单条订阅：

- **订阅**：来源可以是远程 URL（支持每行一个地址）、本地节点内容，或两者合并；可设置请求 UA、标签、`noCache`（每次都重新拉取）、`noFlow`（不查询流量）以及 Sub-Store 兼容的处理流程 JSON。
- **单订阅公开链接**：订阅卡片右上角的链接按钮可以直接为该订阅创建独立公开链接，支持与订阅聚合相同的格式预览与复制。该链接只属于这条订阅，不会出现在「聚合配置」列表中；公开地址固定，删除订阅时一并清理。
- **启用 / 停用**：订阅卡片底部的状态按钮可以切换启用状态，同时显示该订阅当前是否已发布。停用后不参与任何订阅聚合，公开链接会实时跳过它；全部订阅都停用时返回 503，重新启用后立即恢复。停用不会修改聚合的成员配置。
- **订阅聚合**：在「聚合配置」中新建「订阅」类型，直接勾选资源配置里的订阅，即可得到固定公开链接。之后增删或更换所选订阅并保存，客户端地址保持不变。
- **编辑器操作**：保存前可以点击「预览节点」确认解析结果。订阅的「名称」是内部引用键，重命名后需要打开引用它的订阅聚合，重新勾选并保存；只修改「显示名称」不会影响聚合。

内置转换核心是官方 Sub-Store 后端 bundle，随 Sub-Deck 镜像发布并在容器内以 `127.0.0.1` 子进程运行，只接受本机请求。订阅管理页面本身由 Sub-Deck 提供并受登录保护，不需要单独暴露 Sub-Store 的端口。主题切换（跟随系统 / 浅色 / 深色）与退出登录在「设置 → 外观与登录」中。

> 转换核心固定为 Sub-Store 2.44.2（AGPL-3.0），构建时校验 SHA-256。许可证与对应源码地址见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)；项目自身许可见文末「开源许可」。

### 6. AI 助手

先进入「设置 → AI 助手」填写接口信息。配置完成后可以从三处使用：

- 侧栏「AI 助手」：进入独立的 AI 对话页面，用描述创建新配置。
- 资源列表右上角的「AI 生成」按钮：同样进入 AI 对话页面。
- 资源编辑器工具栏的「AI」按钮：在右侧打开对话抽屉，结合当前资源内容对话修改。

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
| OpenAI | `https://api.openai.com/v1` | 以控制台可用模型为准 |
| Moonshot | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| 中转站 | 按其文档填写 | 按其支持的模型填写 |

保存后可点击「保存并测试」验证连通性。使用方式：

- 在资源编辑器右上角点击「AI」，会在右侧打开对话抽屉并带上当前编辑内容；AI 返回完整的新内容和行级差异，点击「应用到编辑器」后再手动保存。
- 在侧栏「AI 助手」或资源列表点击「AI 生成」，会进入独立对话页面，直接描述需求；AI 给出新资源建议，确认后创建并进入编辑器。
- AI 不会直接保存或发布任何内容，所有改动都需要你确认。

> 建议使用支持稳定 JSON 输出的模型。超长配置会截断后发送给 AI（约 6 万字符），修改大文件时请分段进行。

## 反向代理

生产环境建议放在 Nginx / Caddy 之后并启用 HTTPS。应用本身只监听 HTTP。

Nginx 示例：

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name subdeck.example.com;

    ssl_certificate     /etc/letsencrypt/live/subdeck.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/subdeck.example.com/privkey.pem;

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

登录页、工作台与订阅管理共用一个域名和一个端口，只需配置上面的 `location /`。同样的站点也可以通过独立子域名访问，此时如需跨子域名共享登录状态，设置：

```bash
COOKIE_DOMAIN=.example.com
```

并为该子域名添加一个指向 `127.0.0.1:8787` 的 TLS server。两个站点必须使用同一协议（都启用 HTTPS），否则会话 Cookie 不会被发送。

- `X-Forwarded-Proto: https` 会让登录 Cookie 自动带上 `Secure`。
- 应用信任 `X-Forwarded-For` 用于登录限速，请确保 `8787` 端口只对反向代理开放，不要直接暴露到公网。
- 部署后到「设置 → 公开地址」填写 `https://subdeck.example.com`，生成的配置片段和复制链接都会使用该域名。
- 应用假设部署在域名根路径；暂不支持子路径反向代理。

## 数据、备份与恢复

所有数据都在数据目录（Docker 为挂载的 `./data`）：

| 文件 | 内容 |
| --- | --- |
| `subdeck.db` | 资源、三种聚合配置、TVBox 合并缓存、设置、密码哈希、加密后的 AI Key |
| `secret.key` | 用于解密 AI Key 的密钥 |
| `admin-password.txt` | 旧版本首次生成的密码文件；新版本不再生成，修改密码后自动删除 |
| `substore/` | 内置订阅引擎的数据：订阅、聚合使用的内部组合、脚本等（Docker 中映射到 `./substore-data`） |

订阅引擎的数据保存在 `DATA_DIR/substore`，与 Sub-Deck 数据库相互独立；Compose 将其额外映射到 `./substore-data`，沿用旧 Sub-Store 数据目录时原有订阅可以直接读取。订阅聚合会在引擎内自动维护以 `__subdeck_agg_` 开头的隐藏内部组合，仅供 Sub-Deck 生成公开链接使用，不会出现在资源配置页面。

> 从 1.7.x 升级时，旧的「影视仓聚合」资源会在首次启动时自动迁移为 `kind='tvbox'` 的聚合配置，保留名称、访问密钥、发布状态、公开 slug 与合并缓存；旧资源记录随后删除。启动日志会打印迁移数量，迁移前建议备份数据目录。

备份（建议先停止容器，保证 SQLite 文件一致）：

```bash
docker compose stop
STAMP=$(date +%F-%H%M%S)
mkdir -p backups
cp -a data "backups/subdeck-$STAMP"
cp -a substore-data "backups/substore-$STAMP"
docker compose start
```

恢复时把备份目录内容放回 `./data` / `./substore-data` 再启动即可。`secret.key` 必须与数据库一起备份，否则已保存的 AI Key 无法解密（可在设置中重新填写）。

## 密码找回

如果忘记密码，在 `.env` 或 `docker-compose.yml` 中设置 `ADMIN_PASSWORD`，重启容器：

```bash
docker compose up -d
```

使用该密码登录，到「设置 → 管理员账号与密码」改成新密码，然后从 `.env` 中移除 `ADMIN_PASSWORD` 并再次 `docker compose up -d`。移除后重启不会覆盖新密码。管理员账号默认为 `admin`（首次部署自定义的账号会继续保留），也可以在同一面板中修改。

## 安全建议

- 使用 HTTPS，并只通过反向代理访问面板。
- 首次部署后尽快在初始化页面设置强密码；初始化完成前不要让实例长期暴露在公网。
- 对包含敏感信息的公开资源或聚合开启访问密钥；订阅 token 可能出现在 URL 与日志中，优先使用 `X-Access-Token` 请求头。
- 内置转换核心只监听 `127.0.0.1`，不发布额外端口；对外只暴露经过 Sub-Deck 登录校验的 `8787` 端口。
- 订阅聚合的公开链接会包含节点信息，未启用 token 时任何知道链接的人都能读取。
- 第三方链接导入与自动更新只由登录用户配置，服务端拉取时会阻止本机与内网地址；不要将导入接口开放给不可信用户。
- 登录接口在连续失败 6 次后锁定该 IP 1 分钟。
- 备份文件包含密码哈希与加密密钥，请妥善保管。
- AI Key 使用 AES-256-GCM 加密存储，但拥有数据目录读取权限的人仍可解密，请限制目录权限。

## 项目结构

```
.
├── server.js              # HTTP 服务、路由、公开资源与聚合端点
├── src/
│   ├── aggregates.js      # 三种聚合：校验、公开路径、规则生成与格式透传
│   ├── ai.js              # AI 对话、JSON 协议解析
│   ├── auth.js            # 会话、登录限速、管理员密码
│   ├── crypto.js          # scrypt 密码哈希、AES-256-GCM
│   ├── db.js              # SQLite 数据访问与旧数据迁移
│   ├── errors.js          # 统一 HTTP 错误
│   ├── paths.js           # 目录路径
│   ├── resource-import.js # 第三方链接导入（规则转换、TVBox 解码）
│   ├── resource-sync.js   # 第三方来源定时更新
│   ├── resources.js       # 资源校验、统计、公开内容渲染
│   ├── settings.js        # AI / 公开地址设置
│   ├── substore.js        # 内置订阅引擎 API 客户端
│   ├── substore-embedded.js # 转换核心子进程启动、健康检查与重启
│   ├── tvbox.js           # TVBox 源解码、校验、多线路合并与安全拉取
│   └── tvbox-aggregates.js # TVBox 聚合：拉取编排、缓存与预览
├── public/                # 原生前端（HTML / CSS / ES Modules）与 favicon
├── docs/screenshots/      # README 界面截图
├── substore/              # 本地运行/构建用的转换核心 bundle（不提交）
├── test/                  # Node 内置测试（npm test）
├── data/                  # 运行时数据（不提交）
├── substore-data/         # 订阅引擎数据（不提交）
├── LICENSE                # GNU AGPL-3.0 许可证原文
├── THIRD_PARTY_NOTICES.md # 第三方组件来源与许可证声明
├── README.md
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── docker-entrypoint.sh
```

## 公开端点

| 路径 | 内容 |
| --- | --- |
| `/rules/<slug>.list` | 代理规则聚合，或代理规则资源（同 slug 聚合优先，按资源的 text / yaml 转换） |
| `/tvbox/<slug>.json` | TVBox 聚合的实时合并结果，或 TVBox 源资源（同 slug 聚合优先） |
| `/sub/<slug>.yaml` | 订阅聚合的 mihomo 输出 |
| `/sub/<slug>?target=<格式>` | 订阅聚合的其他格式透传，如 `Stash`、`ClashMeta`、`Egern` |
| `/raw/<slug>.txt` | 通用文本 |

仅当资源 / 聚合开启「发布」时可访问；资源或聚合停用时返回 404。开启访问密钥后需提供 `?token=` 或 `X-Access-Token` 请求头。公开端点支持 ETag / 304 与 CORS；代理规则聚合和 TVBox 聚合还会返回 `Last-Modified`，订阅聚合实时读取内置转换核心。

TVBox 聚合在部分来源失败时可能返回 `X-SubDeck-Partial: 1`，或回退旧缓存并返回 `X-SubDeck-Cache: stale`；代理规则聚合会带 `X-SubDeck-Mode: rules-aggregate`、规则数与跳过数；订阅聚合实时读取内置转换核心，引擎暂时不可用时返回 502。

## 限制

- 单管理员账号，无多用户与权限体系。
- SQLite 单实例，适合个人或家庭使用；不支持多副本同时写入。
- 不支持子路径部署；公开链接始终位于站点根路径下。
- 订阅聚合直接引用资源配置里的订阅；保存时自动同步内置转换核心中的隐藏内部组合，无需额外维护中间层。
- 代理规则聚合要求所选资源的 behavior 与聚合输出一致；不一致的资源会被跳过，不会自动转换。
- TVBox 聚合引用本机 TVBox 源；单个源导入上限 10 MB，合并缓存时间可设为 30–86400 秒。旧版聚合中直接保存的远程源只保留兼容读取，新编辑器不再提供该入口。
- TVBox 线路依赖的 jar / spider 由来源配置决定，聚合只负责解析相对路径并补齐地址，不检查 jar 是否仍可访问；来源站失效时对应线路会在客户端加载失败。
- TVBox 不支持 `urls` 多仓嵌套；导入或聚合多仓来源时会给出错误提示。
- 第三方来源默认每 6 小时自动检查一次，最短 5 分钟、最长 30 天；后台同步只在实例运行期间执行，容器停止期间不会拉取。来源站长期不可用时保留最后一次成功内容。
- 内置订阅转换核心固定在 Sub-Store 2.44.2；升级需修改构建参数并重新构建镜像，构建时会校验 bundle 哈希。
- 登录状态依赖同站 Cookie：单入口下天然一致；通过多个子域名访问时需要设置 `COOKIE_DOMAIN` 且各站点使用同一协议。

## 开源许可

本仓库中由 Sub-Deck 项目创作的代码以 **GNU Affero General Public License v3.0 only（AGPL-3.0-only）** 发布，完整条款见 [`LICENSE`](LICENSE)。

- 你可以使用、修改和分发本项目，但分发修改版时必须保留同一许可证并提供完整的对应源码。
- 如果修改后的版本作为网络服务向他人提供，AGPL-3.0 第 13 条要求向这些用户提供对应源码。
- 本项目按「现状」提供，不附带任何明示或默示担保。
- 如需闭源商用或其他与 AGPL-3.0 不兼容的使用方式，请先联系项目作者取得单独授权。

### 第三方组件

订阅转换核心来自 [Sub-Store](https://github.com/sub-store-org/Sub-Store)（AGPL-3.0），以未修改的官方后端 bundle 形式随镜像分发；本仓库不包含 Sub-Store 前端。固定版本、bundle 哈希、许可证原文与对应源码地址见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

Sub-Store 的版权归其上游作者所有，并继续适用其自身许可证；本项目的 AGPL-3.0-only 授权不会改变该第三方组件的授权与归属。
