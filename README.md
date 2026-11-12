# 订阅控制台（Sub-Deck）

自托管的配置管理与发布面板。在网页里编写 Nikki / mihomo 代理规则、Legado / 阅读的书源净化规则与目录规则、TVBox 源、书源合集和任意文本配置，也可以直接从第三方链接导入内容；保存后立即生成可供客户端读取的固定链接。内置 AI 助手，可通过聊天生成或修改配置，并在应用前查看差异。

聚合配置分为六种类型：**订阅** 直接选择资源配置里的多条代理订阅并发布为公开订阅链接，**规则**把本机多条同子类型的规则集合并成一条规则集，**TVBox** 勾选本机 TVBox 源并发布为 `{"urls":[...]}` 多仓索引，**书源订阅** 自动合并全部启用中的书源合集（也可改为手动选择），发布为 Legado 可直接导入的书源数组，**AI 模型**把多个单模型上游组合成可按权重、首个生效或常规策略切换、并支持故障转移的 Anthropic / OpenAI 多协议网关，**整包配置**把代理订阅、规则集与策略组组合成完整 mihomo / Nikki YAML。MCP 服务在「资源配置 → MCP」页签维护；MCP 聚合不计入这六种聚合类型，但与它们在「聚合配置」同一列表展示（筛选 `kind=mcp`，详情页 `#/aggregates/mcp/<id>`）。六种聚合与 MCP 聚合都有独立的固定公开地址，后台随时更换内容而客户端地址不变；整包配置强制访问密钥。TVBox 源与书源合集本身可以手写，也可以在创建时从第三方链接导入，导入后默认每 6 小时自动检查更新。资源配置还支持「订阅清单」（OPML），用于发布 RSS / 播客订阅。

AI 网关可把 Claude Code、CC Switch 或任何 Anthropic / OpenAI 兼容客户端的 Base URL 指向 Sub-Deck：入站支持 Anthropic Messages、OpenAI Chat Completions 与 OpenAI Responses（含 Responses Compact），上游按模型配置的端点列表直通；Anthropic Messages 与 OpenAI Chat Completions 之间会自动双向转换、SSE 流式输出与工具调用映射，Responses 只做同端点直通。

订阅转换由内置的 **Sub-Store 转换核心**完成：官方后端 bundle 作为 Sub-Deck 容器内的子进程运行，只监听 `127.0.0.1`，不再需要第二个容器或独立服务。代理订阅和订阅聚合都在 Sub-Deck 自己的界面中管理，登录、工作台与订阅转换共用一个入口。后端运行时零依赖：Node.js 原生 HTTP 服务 + SQLite（`node:sqlite`）；前端为 React 19 + TypeScript，由 Vite 构建成静态资源后交给同一个 Node 服务提供，运行镜像不包含前端 `node_modules`。转换核心使用上游发布的后端 bundle，构建镜像时下载并校验 SHA-256。

当前版本：**2.4.0**。

## 前端重写（P8-R1，已并入 2.0.0）

- **技术栈**：Vite 8.3.7 + React 19.3.1 + TypeScript 7.0.2 + Tailwind CSS 4.3.5 + shadcn/ui / Radix + React Router 7.18.5 + TanStack Query 5.107.1 + React Hook Form 7.91.0 + Zod 4.6.7 + TanStack Table 9.3.1 + Zustand 5.1.0 + Recharts 3.10.1 + CodeMirror 6；全部为 `devDependencies`。
- **构建与运行**：源码在 `web/`，`npm run build:web` 输出到 `public/`（已 gitignore）；Docker 多阶段构建，运行阶段只复制构建产物，不安装前端依赖。
- **不兼容变更（旧 → 新）**：
  - 前端入口 `/deck/js/app.js`、`/deck/js/*.js`、`/deck/css/app.css` → Vite 产物 `/deck/assets/*`；旧脚本/样式地址一律 404。
  - 主题存储键 `configdeck:theme` → `subdeck:theme`；首次打开时一次性迁移，不再读写旧键。
  - 编辑器草稿与 AI 助手历史：`localStorage`/`sessionStorage` 持久化 → 仅内存（刷新/关闭即清空）；草稿仅内存，密钥永不写入存储。
  - 旧前端 UI 测试与 `test:ui` 脚本 → Vitest + React Testing Library (`test:web`) 与 Playwright (`e2e`)。
  - `public/` 由“被跟踪的源码”改为“构建产物”；部署镜像改为 `npm ci && npm run build:web` 后复制 `public/`。
  - 管理端 URL、路由 hash、筛选与日志不再携带访问密钥；公开链接继续使用后端既有 `?token=` 契约。
  - P8-R1 不改变后端 API、数据库 schema、鉴权、计费、slug 与公开链接地址。
- **当前状态**：已并入 2.0.0 发布批次（2026-11-11）；版本号、Docker 镜像与生产发布由 P9 执行，发布窗口前生产仍为 1.34.1。

## 版本更新

> 以下为历史变更记录；其中的前端文件名指当时版本的静态入口脚本，P8-R1 后已由 `web/` React 源码替代，仅作历史参考。

### 2.4.0（2026-11-13）

卡片尺寸统一与 MCP 并入聚合列表版本：列表页场景头不再被固定控制台带遮挡，资源 / 聚合 / MCP 卡片统一固定外框与三槽位操作区，MCP 聚合从独立列表页并入 `#/aggregates` 同一网格。不改公开链接、API、数据库 schema、鉴权、MCP handler、Token scope、AI 工具注册、配置项与运行时依赖，无数据迁移，客户端公开地址无需改动。

- **场景头**：列表页场景头底部按 `--sd-band-overlap`（<720 16px、≥720 24px）预留 `overlap + 8px`，操作按钮不再被固定控制台带叠压遮挡；场景头状态胶囊移入 meta 行，与标题和操作按钮同一行对齐。
- **卡片外框**：资源、聚合与 MCP 卡片统一固定外框高度（<720 232px、≥720 240px）与内边距（<720 p12、≥720 p16），不再由内容驱动高度；固定三槽位：顶部右侧启停开关、底部左侧内容操作（复制 / 接入等）、底部右侧删除 + 编辑。关键操作不再收进「更多」菜单。
- **MCP 并入聚合列表**：删除 `#/aggregates/mcp` 独立列表页与筛选栏「独立页」标签；MCP 聚合与六种通用聚合在 `#/aggregates` 同一网格展示，筛选栏显示真实数量，统计与搜索覆盖 MCP；在「新建聚合」类型选择器中就地创建 MCP 聚合，详情页为 `#/aggregates/mcp/<id>`，返回 `#/aggregates?kind=mcp`。
- **不兼容变更（旧 → 新）**：`#/aggregates/mcp` 独立列表页 → `#/aggregates?kind=mcp`（旧地址不做重定向，按未知路由落到 `/`）；「独立页」标签 → 真实数量；资源卡「更多」菜单中的启停 / 删除 → 顶部启停开关 / 底部删除 + 编辑；聚合卡内容驱动高度 → 固定 232px / 240px 外框。公开链接、API、数据库 schema、鉴权、MCP handler、Token scope、AI 工具、配置项与依赖均不变。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.4.0；`/health` 返回 `{"status":"ok","version":"2.4.0"}`，MCP `serverInfo.version` 同步。

### 2.3.2（2026-11-12）

聚合页视觉修复版本：聚合列表卡片统一尺寸与形态，并把 MCP 筛选标签从裸 `—` 改为明确的「独立页」入口。沿用 2.3.1 资源卡片基线。不改 API、数据库 schema、鉴权、路由、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **聚合卡片**：删除 12 栅 5/4/3 斜向节奏、按索引 compact 卡与「更多」菜单；改为 <720 1 列、720–1199 2 列、≥1200 3 列等宽网格，同断点同宽、同排等高。所有卡片统一背景/边框/圆角/内边距/标签行/元信息/状态/操作区，复制受保护链接、接入、类型操作、删除、编辑与启停开关全部直接可见；名称与公开路径单行截断并保留 `title`，元信息最多 2 行并保留全文 `title`；加载骨架统一为 6 个同列同高下限占位。
- **MCP 标签**：聚合页筛选栏不再显示裸 `MCP —`，改为「MCP 聚合」+「独立页」徽标与箭头；`title`/`aria-label` 说明「MCP 聚合在独立页面管理」，点击仍进入 `?kind=mcp` 并显示独立页入口面板。本页聚合计数不再包含 `mcp` 键。
- **不兼容变更（旧 → 新）**：聚合网格 `xl` 12 栅 5/4/3 + `items-start` → 1/2/3 列等宽 + `items-stretch`；第 3/4/9/10 张 compact 卡 → 全部统一标准卡；compact 卡「更多」菜单（`action-more-aggregate-*`）→ 操作全部直出；公开路径 `break-all` 多行 → 单行截断 + `title`；元信息逐项 `span` 换行 → 单串 `line-clamp-2` + `title`；MCP 标签 `MCP —` → 「MCP 聚合 / 独立页」；计数契约 `counts.mcp = null` → 删除该键。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权与 MCP/AI 工具注册均不变。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.3.2；`/health` 返回 `{"status":"ok","version":"2.3.2"}`，MCP `serverInfo.version` 同步。

### 2.3.1（2026-11-12）

布局修复版本：统一资源卡片形态、把页脚固定到浏览器底部、设置页在桌面改为左菜单固定 + 右栏独立滚动。不改 API、数据库 schema、鉴权、路由、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **资源卡片**：资源列表删除 12 栅 5/4/3 斜向节奏与按索引 compact 卡，改为 <720 1 列、720–1199 2 列、≥1200 3 列等宽网格；同断点同宽、同排等高，全部卡片统一背景/边框/圆角/内边距/操作区；名称与路径单行截断并保留 `title`，描述最多 2 行；加载骨架统一为 6 个同形态占位。
- **固定页脚**：登录后页脚固定于视口底部；≥900 单行 40px 贴底并让出侧栏，<900 两行 56px 位于底部导航上方；内容区、编辑器/整包保存条、AI 输入条、Toast 按页脚高度预留；层级低于底部导航、侧栏、顶栏与浮层。新增 `--layout-footer-mobile`、`--z-footer`、`--toast-offset` 几何/层级 token。
- **设置页双栏滚动**：≥1024 左菜单固定、右栏独立滚动，body 不再产生设置页整页滚动；切换分区只把右栏回顶，URL `?section=` 不变；<1024 单列整页滚动、分区菜单 sticky 在顶栏下。
- **不兼容变更（旧 → 新）**：资源网格 5/4/3 + compact → 1/2/3 列等宽标准卡；首屏密度“1440×900 ≥7 卡” → 1440×900 完整 6 张（第 2 行距页脚 ≥8px，第 7 张露头为 P1）；设置页整页滚动 + `lg:sticky` 菜单 → 桌面右栏独立滚动；分区切换 `window.scrollTo` → 右栏 `scrollTop=0`。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权与 MCP/AI 工具注册均不变。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.3.1；`/health` 返回 `{"status":"ok","version":"2.3.1"}`，MCP `serverInfo.version` 同步。

### 2.3.0（2026-11-12）

本版本把浅色主题从 2.2.0 的暖纸/沙色整体纠正为「钢蓝冷雾」，并入未发布的 2.2.1 两项 390px 修复；深色主题、布局与业务功能不变。不改 API、数据库 schema、鉴权、路由、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **浅色主题**：页面底 `#dfeaf6`、卡片面 `#e9f1f9`、浮层 `#eef4fb`、下沉面 `#d4e2ef`，强调色改为深天蓝 `#1f5c96`；文字改冷墨、边框改蓝灰、阴影改藏青；场景头冷天光、控制台带冷蓝、卡片 sheen 冷白、聚光与粒子改蓝色，去除暖纸/沙色/木色/铜色带来的书架感。首帧 `theme-color`、启动背景与 `theme.ts` 同步为 `#dfeaf6`，刷新不闪暖色或纯白。
- **深色主题**：既有 59 个 `--color-*` token 与登录卡边框 `#717b86` 零变化，仅沿用 2.2.0 的布局与动效。
- **响应式修复并入**：2.2.1 的 AI 页 390 场景头（h1 单行、完整在 88px 内）与资源卡长 endpoint 徽标限宽截断一并进入 2.3.0。
- **不兼容变更（旧 → 新）**：浅色色板整体替换（`#efe7da` / `#f7f1e6` / `#faf4ea` / `#e9dfd0` → `#dfeaf6` / `#e9f1f9` / `#eef4fb` / `#d4e2ef`；铜色 `#9c4a20` → 深天蓝 `#1f5c96`），不提供暖色兼容层。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权、MCP/AI 工具注册与主题存储 `subdeck:theme` 均不变；客户端无需修改。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.3.0；`/health` 返回 `{"status":"ok","version":"2.3.0"}`，MCP `serverInfo.version` 同步。

### 2.2.1（2026-11-12）

本补丁修复 2.2.0 在生产既有数据下暴露的两处 390px 响应式缺陷；不改 API、数据库 schema、鉴权、MCP/AI 工具注册、公开链接、配置项与运行时依赖，无数据迁移，客户端无需改动。

- **AI 页场景头（390）**：compact 场景头在「AI 已配置 + 状态灯 + 两个文字按钮」时不再把标题压成竖排或越界；<720 隐藏状态灯的长模型名 detail（保留状态灯与状态文字，完整信息仍在 `title`），「清空对话」「AI 设置」在 <720 收为图标按钮并保留可访问名称与 `title`；≥720 文案、状态 detail 与布局不变；compact AI 仍固定 88px，不缩字号/行高。
- **资源卡 endpoint 徽标（390）**：compact 与标准卡的 AI 端点徽标限制在卡片内并截断长文案，完整内容保留在 `title`，修复既有长 endpoint 数据导致的页面横向溢出（生产 2.2.0 实测 `scrollWidth-clientWidth` 为 +77；本地 390 修复后为 0，2.2.1 发布后需生产复测）；卡片信息架构、标题/编辑/菜单操作与字号行高不变。
- **回归底线**：场景头 full 144/152/144/128、compact 96/112/88 不变；1440 首屏 ≥7 张资源卡；深色 59 个 `--color-*` token 零变化；粒子与 reduced-motion 降级不变。
- **不兼容变更（旧 → 新）**：无。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/opml/*`、`/raw/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权、MCP/AI 工具注册与主题存储 `subdeck:theme` 均不变；客户端无需修改。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.2.1；`/health` 返回 `{"status":"ok","version":"2.2.1"}`，MCP `serverInfo.version` 同步。

### 2.2.0（2026-11-12）

本版本重做浅色主题与页面布局，方向为「沉浸式暖光」（B）；深色主题配色保持 2.1.0 不变。不改 API、数据库 schema、鉴权、MCP 工具注册、公开链接与运行时依赖，无数据迁移，客户端无需改动。

- **浅色主题**：浅色改为暖纸/暖沙底色（页面 `#efe7da`、卡片面 `#f7f1e6`、浮层 `#faf4ea`），移除大面积纯白与冷灰；边框、强调色与状态色同步暖化，49 组文字/控件对比度达到 WCAG AA；首帧 `theme-color`、启动背景与 `theme.ts` 同步，不闪白。
- **卡片与控件**：统一圆角层级（卡片 14px、弹窗 18px、菜单/Toast 12px、输入/按钮 8px、Badge 6px），卡片改为暖色表面 + 柔和阴影 + 细边框；表格行高、编辑器字号与列宽保持 2.1.0 一致。
- **5/4/3 卡片布局**：资源与聚合列表改为 12 栅不等宽网格（首行 5:4:3、次行 3:5:4 交替），大小卡混排；1440×900 首屏可见 7 张资源卡，与 2.1.0 密度基线一致，不缩字号。
- **场景头**：资源/聚合/MCP 为 full、设置/AI/日志为 compact，固定高度不随内容撑高：full 1440 为 144px、900–1199 为 152px、720–899 为 144px、<720 为 128px；compact ≥720 为 96px（AI 112px）、<720 为 88px。390px 下 MCP「返回资源」改为页头内联链接，不独占一行。
- **动效与降级**：浅色新增暖光漂移、指针聚光、章节号视差与登录/空态 canvas 粒子；仅在浅色且 ≥900px 开启，深色、`prefers-reduced-motion`、移动端/低端设备与省流量模式全部静态降级；粒子 ≤48、DPR≤2、30fps 上限、页面隐藏暂停，不拦截滚动/键盘/触控，无滚动劫持与 body 锁定。
- **深色主题**：既有 59 个 `--color-*` token 与 51 个 computed 颜色键逐条零变化（含登录卡边框 `#717b86`）；仅共享圆角/阴影几何与场景头/控制台带结构随版本更新。
- **不兼容变更（旧 → 新）**：无。API、公开链接（`/rules/*`、`/tvbox/*`、`/booksource/*`、`/sub/*`、`/cc/*`、`/mcp/s/*`、`/mcp/g/*`）、数据库 schema、鉴权、MCP/AI 工具注册与主题存储 `subdeck:theme` 均不变；客户端无需修改。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.2.0；`/health` 返回 `{"status":"ok","version":"2.2.0"}`，MCP `serverInfo.version` 同步。

### 2.1.0（2026-11-11）

本版本聚焦界面主题、动效、MCP 导航与中文品牌；不改 API、数据库 schema、slug、公开链接与 AI 工具契约（网页助手 26 / MCP 暴露 22 / 只读 12 不变）。

- **主题（不兼容）**：删除霓虹主题，主题只剩「跟随系统 / 浅色 / 深色」；深色为 Graphite & Copper（石墨黑 + 铜色），浅色为暖纸白。已保存的 `subdeck:theme=neon` 与旧键 `configdeck:theme=neon` 在首帧直接回落深色并改写为 `dark`，不报错、不白屏；旧值 `neon` 不再被识别。
- **动效**：统一时长/缓动令牌；页面切换 200ms、按压 100ms、弹窗 200/160ms、列表 24ms 依次入场（最多 6 项）、Toast、路由进度、登录入场与骨架屏；只动 `transform`/`opacity`，`prefers-reduced-motion: reduce` 全关，页面隐藏暂停循环动画，移动端与低性能设备降级。
- **MCP 导航**：`#/mcp` 改为「资源配置」子视图，保留资源类型筛选条并高亮 MCP，页头提供「返回资源」；桌面、移动端、浏览器前进/后退、深链 `#/mcp`、键盘、加载与错误态均可用；公开 MCP 地址与 API 不变。
- **中文品牌**：界面品牌统一为「订阅控制台」；`Sub-Deck` 仅保留为技术名（仓库名、镜像名、环境变量、slug、API、日志、UA、生成配置注释与飞书关键词）。文件标题、登录页、侧栏、移动顶栏、页脚、关于页、错误页、家庭状态页与通知模板均已更新；README 标题同步。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 统一为 2.1.0；`/health` 返回 `{"status":"ok","version":"2.1.0"}`，MCP `serverInfo.version` 同步。

### 2.0.0（2026-11-11）

本版本是一次 **major 发布**：前端切换为 `web/` 的 React 19 + Vite 全量重写（P8-R1），并在同一发布窗口执行 P8-R3 既有 slug 全量重随机迁移。**版本号 2.0.0 与生产回滚点 `docker.gow.cc/subdeck:1.34.1` 分开，不复用/覆盖旧 tag。** 数据库 schema、AI Key 存储与加密、AI 工具注册表、MCP 工具清单、运行时 npm 依赖均未改变；AI 模型配置、AI 助手 Key、额外密钥池、`ai_base_url`/`ai_model` 与 `data/secret.key` 随同一份 `data/subdeck.db` 原样保留，不轮换、不重置、不从测试环境复制。

- **前端与运行镜像**：`/deck` 改为 Vite 构建产物（`/deck/assets/*`），旧 `/deck/js/*`、`/deck/css/app.css`、`app.js`、`stats.js` 一律 404；主题键 `configdeck:theme` → `subdeck:theme`；编辑器草稿与 AI 历史不再持久化。运行镜像仍为多阶段构建、零运行时 npm 依赖，只新增迁移 CLI 文件（见下）。
- **不兼容变更（旧 → 新）**：
  - 资源公开链接：`/rules/proxy/<旧>.list|.sing-box.json|.adguard.txt`、`/rules/replacerule/<旧>.json`、`/rules/tocrule/<旧>.json`、`/tvbox/<旧>.json`、`/booksource/<旧>.json`、`/opml/<旧>.xml`、`/raw/<旧>.txt` → 同类型 `<新 slug>` 路径；旧地址 404。
  - 聚合公开链接：`/sub/<旧>.yaml`、`/sub/<旧>`、`/profile/<旧>.yaml`、规则/TVBox/书源聚合、`/cc/<旧>` 及 `/cc/<旧>/v1/*` → 新 slug 路径；旧地址 404。
  - MCP：`/mcp/s/<旧>`、`/mcp/g/<旧>` → 新 slug；工具名前缀 `<旧成员 slug>__` → `<新成员 slug>__`；客户端必须重新拉取 `tools/list`；Token 凭据不变，仅聚合 Token 的 `tool_scope` 前缀同步重写（非轮换）。
  - 家庭状态页：`/status/<旧>` → `/status/<新>`。
  - 不提供 301/302、别名或双 slug；客户端必须按迁移报告逐条替换地址。
- **运行镜像内迁移 CLI**：`Dockerfile` 运行阶段新增 `scripts/migrate-slug-rerandom.js` 及其 import 闭包（`scripts/lib/` 中 18 个文件），镜像内可直接执行 `node scripts/migrate-slug-rerandom.js --help`（`WORKDIR /app`、`DATA_DIR=/data`）。不复制依赖 devDependencies 的门禁/格式化脚本。
- **生产迁移顺序**（部署角色执行，禁止并发 `--report`/`--apply`）：只读预检并记录 AI 基线 → 构建/推送 2.0.0 镜像 → 用户确认窗口 → 停服并完整备份 `data/`（含 `subdeck.db`、`secret.key`）与 `substore-data/` → `PRAGMA wal_checkpoint(TRUNCATE)` → 新镜像内 `--report` 生成 0600 旧→新清单与 `plan_sha256` → 再次 checkpoint 并确认无 `-wal`/`-shm`、无 0 字节占位/`data/.slug-rerandom-*.tmp-*` 残留 → **用户逐条审阅清单并确认 `plan_sha256`** → `--apply --plan <report.json> --plan-sha256 <sha> --db-kind prod --require-quiet --confirm-production`（另需 `SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1`）→ 启动 2.0.0 → 冒烟与发布后回归。apply 前先用 `--report`/`--dry-run` 核对 `database.kind=prod`（`kind=` 在 apply 完成后才输出），不得把生产库标成 `--db-kind copy` 绕过门禁。
- **AI 配置与密钥**：迁移前后与发布前后比对 `resources.ai_key`、`ai_upstream_keys.key_cipher`、`settings.ai_api_key` 的非空计数/密文哈希/解密成功数，以及 `ai_base_url`/`ai_model` 哈希和 `secret.key` 的 32 字节 SHA256；发布后确认 AI 助手 Key 掩码一致且至少一个生产模型真实上游测试通过。任一项不一致立即停止并按回滚流程处理。
- **回滚**：镜像回滚把 compose `image:` 改回 `docker.gow.cc/subdeck:1.34.1` 并 `docker compose up -d --wait`；数据回滚必须整库恢复备份的 `data/`（`subdeck.db` + `secret.key` 必须成对）与 `substore-data/`，会丢失备份后写入，需用户单独确认。若迁移已提交，旧版本仍能读取新 slug；若已整库恢复（marker 消失），必须重新 `--report`、重新审阅后才能再次 `--apply`。
- **版本**：`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README 与文档统一为 2.0.0；`/health` 返回 `{"status":"ok","version":"2.0.0"}`，MCP `serverInfo.version` 同步。R3 迁移算法与冻结计划/`plan_sha256` 门禁沿用 P8-R3 最终实现，本版本未改动。

### 1.34.1（2026-11-09）

本版本修复**非对话模型编辑器打开即报 `draft is not defined`** 的前端运行时缺陷：`旧前端脚本 app.js` 的 `renderTypeConfig()` 原先只在 `modelType === 'tts'` 分支内声明 `const draft`，ASR（含生产 `fun-asr`）、embedding、rerank、image、video、moderation 走到函数末尾 `draft[field.key]` 时变量未声明，抛 `ReferenceError`，类型配置区为空、编辑器不可用。1.34.1 只在 chat 早退后按当前 `modelType` 声明一次 `draft`，TTS 分支复用同一变量。**纯前端作用域修复：无 API / 数据库 / 计费 / 迁移 / 公开链接变化，无新增运行时依赖**；TTS 与对话编辑器行为不变。

- **影响范围**：ASR、embedding、rerank、image、video、moderation 六类非对话编辑器；chat 与 TTS 不受影响。
- **回归**：新增真实 Chrome 用例 `test/ai-editor-draft.test.js`（ASR 四字段回显/保存回读/连接测试、其余非对话类型打开与字段渲染、embedding 保存回读与 390px 深浅色、TTS/chat 不回归），并补 `renderTypeConfig` 单一声明静态契约。
- **版本与回滚**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.34.1，`/health` 返回 `{"status":"ok","version":"1.34.1"}`。本版本无数据库 schema/数据变更，回滚只需镜像回 1.34.0。

### 1.34.0（2026-11-09）

本版本把 TTS 资源升级为 **按 New API 模式组织的多 provider 适配层**：一个 TTS 资源在 `typeConfig.provider` 中选择 `openai` / `azure` / `volcengine-v1` / `volcengine-v3` / `minimax`，客户端仍使用 OpenAI 兼容的 `POST /cc/<slug>/v1/audio/speech`。**不新增数据库列、不改公开链接、不新增运行时依赖**。1.34.0 起五 provider 全部走同一条适配链路，不再保留旧 OpenAI 透传、4096 上限、302 音频 URL、旧字段读取或 `volc-tts` 归一分支。

- **统一端点**：TTS 端点类型始终为 `audio-speech`；provider 决定上游路径，客户端入口不变。旧 `volc-tts` 端点类型已停用：保存返回字段级错误，未迁移资源读取时标记「需重新保存」，公开请求返回 502 `tts_resource_needs_resave`，不再归一为 v3。
- **provider 映射**：
  - `openai`：`POST {baseUrl}/v1/audio/speech`，`Authorization: Bearer`；请求体保留客户端字段并补齐 `model`、`voice`、`response_format`。响应必须为音频字节，200 JSON 不再透传。
  - `azure`：`POST {baseUrl}/openai/deployments/{model}/audio/speech?api-version=...`，`api-key` 头（不发 `Authorization`），请求体去掉 `model`；响应同样只接受音频字节。
  - `volcengine-v1`：`POST /api/v1/tts`，Key 为 `appid|access_token`，发送 `Authorization: Bearer;{access_token}`；请求体为 `app` / `user` / `audio{voice_type,encoding,rate}` / `request{text,operation,reqid}`，`opus` 映射 `ogg_opus`，`aac`/`flac` 上游回落 `mp3`。
  - `volcengine-v3`：`POST /api/v3/tts/unidirectional`。`new-console` 只接受单个 Key 并发送 `X-Api-Key`（两段 Key 会 502 配置错误，必须显式切 `legacy`）；`legacy` 发送 `X-Api-App-Id` + `X-Api-Access-Key`。另发 `X-Api-Resource-Id`（默认 `seed-tts-2.0`）与每次请求新生成的 `X-Api-Request-Id`。NDJSON 逐行 base64 解码并按序拼成完整音频，出现结束码 `20000000` 且音频非空才成功。
  - `minimax`：`POST /v1/t2a_v2`，`Authorization: Bearer`，`voice`/`defaultVoice`→`voice_setting.voice_id`，格式/采样率→`audio_setting.format` / `sample_rate`；响应 `data.audio` 只接受 hex 并解码为二进制，返回 http(s) URL 时统一 502（不再 302），且 0 计费。
- **格式矩阵**：openai 支持 `mp3/opus/aac/flac/wav/pcm`；azure 同 openai；火山 v1 支持 `mp3/opus/wav/pcm/aac/flac`（未知回落 mp3）；火山 v3 接受 `mp3/pcm/opus`（`opus` 上游转 `ogg_opus`，`wav/flac/aac` 返回 400）；MiniMax 支持 `mp3/pcm/flac/wav`（`opus/aac` 返回 400）。
- **音色与资源字段**：请求 `voice` 优先，空白时回退 `typeConfig.defaultVoice`；不拉取音色列表、未知音色透传。v3 默认音色为小何 2.0 `zh_female_xiaohe_uranus_bigtts`；2.0 资源下六个 OpenAI 别名回落到默认音色，默认音色明显属于 1.0 时返回 502 且 0 次上游。`sampleRate` 默认 24000，`resourceId` / `authMode` / `protocol` / `cluster` / `apiVersion` 放在高级参数。
- **限额与错误**：所有 provider 统一最多 300 个 Unicode 码点；空/纯空白或 301 码点以上返回 400，且 0 次上游调用。上游超时 120 秒（504）；音频 32MB / 原始响应 48MB / NDJSON 单行 8MB（502）；任何失败都不返回半截音频。失败响应统一为网关 OpenAI 风格 JSON；openai/azure 的 4xx 保留状态码但响应体由网关生成，适配型 provider 的 401/403/404/405/415 映射 502、413/422 映射 400。错误响应不包含 Key、`Authorization`、上游原文或完整地址。
- **计费**：五 provider 均按 `characters` 计费，且只在完整音频成功产出后计费一次；openai/azure 也必须完整缓冲后才计费。失败、超时、空音频、解析失败、配置错误、迁移未完成、客户端提前断开均 0 计费。MiniMax 优先使用 `extra_info.usage_characters`（异常放大按 300 夹取）。预算硬限额仍返回 429。
- **启动迁移**：进程启动时对旧 TTS 资源做一次性、幂等迁移：缺失 `provider` 回填 `openai`；`voices[0]` 非空时写入 `defaultVoice`；删除 `voices/formats/sampleRates/strictVoices/speaker`。迁移只改 `typeConfig`，不新增列；写前用 `VACUUM INTO` 备份 `subdeck.db` 并复制 `secret.key`，备份或完整性校验失败则零写入中止。缺少 Key/地址、`provider` 非法、类型配置损坏、旧 `volc-tts` 端点或含 `speaker` 的资源保留原值并计入 failed，编辑页提示「需重新保存」，公开请求 502 `tts_resource_needs_resave`；非 TTS 资源不受影响。
- **连接测试与试听**：TTS 使用固定短句「你好，这是 Subdeck TTS 试听」（20 个 Unicode 码点）和资源默认音色（请求 `voice` 优先，未保存的表单值也会使用），成功结果显示 HTTP 状态、耗时与音频字节数。管理员测试接口 `POST /api/ai/models/test` 会复用本次上游响应返回 `result.audio`（标准 Base64，无 `data:` 前缀/换行）、`result.audioContentType` 与 `result.audioBytes`；解码后超过 2MiB 仍返回 200 和 `result.audioError.code=tts_test_audio_too_large`（不返回半截 Base64），空音频/解码失败返回 502 + `tts_test_audio_empty` / `tts_test_audio_invalid`。前端「试听」在点击时才解码并创建 Blob URL 播放器，不自动播放、不下载/保存/转存，重测、关闭编辑器、路由离开、`pagehide` 与卸载时移除播放器并 revoke URL。测试与试听不重新合成、不计费，不写用量/审计/版本，不记录音频或 Key。
- **UI**：新建与编辑 TTS 资源显示 provider 五选一、动态字段、默认值与高级折叠；切换 provider 保留手填值，仅替换自动默认值；Key 输入框不回显已保存值且隐藏小眼睛。旧 OpenAI 专用控件（`voices/formats/sampleRates/strictVoices/speaker`、兼容开关）已删除；需重存资源显示固定原因列表与徽标，原值仍可编辑。
- **不兼容变更（旧 → 新）**：无 provider 的旧资源不再按 OpenAI 透传，而是迁移回填 `openai`；OpenAI 301–4096 码点不再放行，统一 300；openai 的 200 JSON 不再透传，非音频一律 502；MiniMax 音频 URL 不再 302，改为 502；客户端断开不再先计费；`volc-tts` 端点不再读取归一；`speaker` 不再作为音色来源；`strictVoices` 与旧音色/格式列表不再读取。
- **配置示例（不含真实 Key）**：
  ```bash
  curl https://<站点>/cc/<slug>/v1/audio/speech \
    -H "authorization: Bearer $SUBDECK_KEY" \
    -H "content-type: application/json" \
    -d '{"model":"seed-tts-2.0","input":"你好","voice":"zh_female_xiaohe_uranus_bigtts","response_format":"mp3"}'
  ```
  火山 v3 资源侧填写接口地址 `https://openspeech.bytedance.com`、API Key、默认音色与高级参数；Key 只加密保存在数据库中，页面仅显示是否已配置。
- **版本与回滚**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.34.0，`/health` 返回 `{"status":"ok","version":"1.34.0"}`。升级会执行一次幂等 TTS `typeConfig` 迁移；迁移前自动生成 `subdeck.db.bak-tts-*` 与对应 `secret.key` 备份。回滚到 1.33.1 镜像时，如需恢复旧字段应使用该备份；仅回滚镜像不保证旧 UI 能继续编辑已迁移资源。`subdeck.db` 与 `secret.key` 仍需一起备份，升级后请**强制刷新页面**。

### 1.33.1（2026-11-09）

本版本修复**新建 AI 模型只能配置单个端点**的问题：新建对话（`chat`）模型时，端点改为与编辑器一致的动态列表，可添加/删除多个端点、逐行校验并一并保存，创建后进入编辑器完整回显。**纯前端修复：无数据库迁移、无 API / 公开链接契约变化、Nginx 不变、无新增运行时依赖**；非对话类型仍固定 1 个端点，已有多端点模型与编辑器行为不变。

- **新建多端点**：新建弹窗新增端点列表 `#new-ai-endpoint-list` 与添加菜单，复用编辑器的端点草稿、重复类型判断、JSON/语义校验与提示口径；提交仍走原 `POST /api/resources`，请求体与编辑器保存一致。
- **校验**：重复类型、非 JSON、path 带协议/缺失、非法类型字符、非对话提交多个端点均由前端行级提示或后端 400 拒绝；仅剩 1 行时删除按钮禁用，上限 16 个端点。
- **测试**：新增真实 HTTP 创建/读取/删除与真实 Chrome 交互用例（`test/ai-endpoints-multi-http.test.js`、`test/ai-model-type-scene-browser.test.js`），并补静态选择器契约。
- **版本**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.33.1，`/health` 返回 `{"status":"ok","version":"1.33.1"}`。升级后请**强制刷新页面**，否则浏览器/CDN 可能继续使用 1.33.0 的旧 `app.js`。回滚到 1.33.0 镜像即可；数据形状未变，回滚不影响已有多端点资源，仅失去新建多端点入口。

### 1.33.0（2026-11-08）

本版本把 AI 网关从「只支持对话模型」扩展为 **8 类模型、7 个网关场景、7 个新入口、6 种计费单位**，并交付按单位计量、预算与报表。**只增列、不回填业务数据、幂等迁移**；旧资源、旧聚合、旧对话入口、旧计费与旧快照保持兼容，旧 chat 资源的计费返回形状不变。

- **模型类型与能力（P0）**：新增 `chat` / `embedding` / `rerank` / `tts` / `asr` / `image` / `video` / `moderation` 与 13 项能力；类型决定端点、默认端点、类型专属配置、计费单位与可加入的聚合场景。资源表增量列 `ai_model_type`、`ai_capabilities`、`ai_type_config`、`ai_limits`，启动时幂等回填 1.32.2 旧资源为 chat / 空能力，失败不阻塞启动。`/v1/models` 与网关信息新增 `model_type`、`capabilities`；聚合新增 `scene`（对话 / 向量 / 重排 / 语音 / 图像 / 视频 / 审核），旧聚合默认 chat。
- **全类型网关（P1）**：新增 `/v1/embeddings`、`/v1/rerank`、`/v1/audio/speech`、`/v1/audio/transcriptions`、`/v1/images/generations`、`/v1/videos`、`/v1/moderations`。非对话入口统一 `POST` + `Authorization: Bearer`，直通上游并保留状态码与响应体；ASR 透传 multipart 原始字节与 boundary，上限 25MB（413 / 415 前置拒绝且不触达上游）；TTS 原样返回二进制与 `content-type` / `content-length`。视频采用三段式：创建成功返回不透明 HMAC ID `sdv1.<payload>.<sig>`，查询与内容下载只接受该 ID，`GET` only（`HEAD` 405 + `Allow: GET, OPTIONS`），单次下载上限 512MB，不建任务表、不落盘媒体；创建成功计费一次，查询/下载不计费，后续失败不退款。跨聚合、被篡改、格式错误、资源移除或停用一律 404。复用既有 401/404/429、SSRF、Key 策略与预算检查；日志、审计、快照不记录媒体字节、声纹或上游 Key。
- **按单位计量与计费（P2）**：新增 `per_unit` 模式（仅非对话），单位 `tokens` / `characters` / `audio_seconds` / `images` / `video_seconds` / `requests`；费用 =（用量 ÷ `unitSize`）× `unitPrice` × 倍率，统一 6 位小数。资源表增量列 `ai_billing_unit` / `ai_billing_unit_size` / `ai_billing_unit_price`，计数表增量列 `characters` / `audio_seconds` / `images` / `video_seconds` / `estimated_requests`。WAV 精确读时长、CBR MP3 按码率估算并标记 `estimated`；无法取得用量时标记 `costUnknown`，未知费用显示「未知」、不计入费用预算，绝不按 0 或猜测值入账；`requests` 单位永远可算。token 预算只对 tokens 计费语义生效，非 token 类型在预算编辑器中隐藏 token 输入但保留已保存限额。表达式新增 `chars`、`audioSeconds`、`images`、`videoSeconds`、`units`、`requests`，旧变量与历史结果不变。统计页新增独立「按单位用量（非对话模型）」四卡与 10 列明细表，原有 Token 表保持 10 列不变。
- **UI**：新建/编辑器支持类型单选、能力多选、类型专属表单、兼容端点过滤与切换确认；非对话计费增加「按单位」面板（单位选择、单位数量、单价、倍率、示例、字段级错误），chat 仍严格保留按量 / 按次 / 表达式三种模式；类型切换时端点、能力、单位随之变化，不兼容项显式提示。资源卡片显示类型徽标，列表支持按类型筛选；聚合按场景过滤模型。覆盖 1440 / 1024 / 721 / 390，721–900 头部规则未改。
- **迁移与回滚**：所有 schema 变更为 `ensureColumn` 增量列，幂等；不修改既有列、不重建表、不迁移业务数据。回滚到 1.32.2 镜像时新列保留但不读取，旧对话网关、计费与公开链接继续可用；非对话入口与按单位计费在旧版本不可用。
- **版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、`src/mcp-server.js` 兜底与 README 统一为 1.33.0，`/health` 返回 `{"status":"ok","version":"1.33.0"}`。详细契约见 `docs/ai-model-types.md`。无新增运行时依赖。

### 1.32.2（2026-11-08）

本版本修复 AI 助手页在 **721–900 CSS px**（平板 / 桌面分屏）下的头部断点盲区，**纯 CSS 布局修复：无数据库迁移、无 API / 公开链接契约变化、Nginx 不变、无新增运行时依赖**。

- **AI 助手页 721–900px 头部**：全局 `@media (max-width:900px)` 会把操作区设为整行宽，而纵向头部只在 ≤720px 生效；此前该区间没有 AI 助手页专用规则，标题与说明被压到中文 min-content（逐字竖排）、页面横向溢出，聊天工作区被挤扁。现在在该区间内：标题保底 320px 且单行、说明正常横向换行、三个操作元素按自然宽度右对齐并可在空间不足时整体换行、头部不溢出。规则全部限定在 `.ai-page-head` / `.ai-page-actions` 作用域，全局 900/720 断点与其他页面未改；390px 竖屏与 ≥901px 桌面布局不变。新增 `test/ai-page-head-layout.test.js` 静态契约 + 真实 Chrome 几何回归（721/768/820/900 与 390/1440 对照、删除新增规则可复现缺陷）。
- **升级提示**：请**强制刷新页面**（或清缓存），否则浏览器/CDN 可能继续使用 1.32.1 的旧 `app.css`，仍显示竖排头部。
- **截图中的「网络连接失败」气泡不在本次修复范围**：它是旧页面/发布会话期 `fetch` 失败后持久化在浏览器 localStorage 的会话历史，1.32.1 生产未复现为代码缺陷；重开页面或清空对话即可移除。
- **版本**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、页面版本徽标、`/health` 与 `src/mcp-server.js` 兜底版本统一为 1.32.2。如发布后布局异常，回滚到 1.32.1 镜像即可；无 DB 迁移，数据不受影响。

### 1.32.1（2026-11-08）

本版本是 1.32.0 发布后回归的修复补丁：管理页部署在子路径（生产为 `/deck/`）时，MCP 公开地址被错误拼入管理页挂载前缀，复制后实际 404。**无数据库迁移、无 API/公开链接契约变化、Nginx 不变、无新增运行时依赖。**

- **MCP 公开地址修复**：内置 subdeck 卡的直连地址固定为 `<origin>/mcp/s/subdeck`、别名为 `<origin>/mcp`；外部资源卡为 `<origin>/mcp/s/<slug>`；MCP 聚合卡与详情为 `<origin>/mcp/g/<slug>`；导出弹窗端点地址、编辑器 slug 预览与复制按钮使用同一规则。公开地址一律为「站点根路径 + 公开路径」，**不再包含管理页挂载前缀 `/deck`**；管理页内部路由与 `/deck/api` 仍按原挂载方式工作。`/` 与 `/deck/` 两种管理页挂载结果一致。升级后请**强制刷新页面**，否则浏览器可能继续使用 1.32.0 的旧脚本。
- **回归矩阵口径修正（不改代码）**：停用代理订阅后，公开订阅链接返回 **503** 且正文包含 `All Subscriptions Disabled`（README 已文档化、现有实现一致）；1.32.0 回归矩阵误写为 404，现统一修正为 503。停用后复制链接仍为 400，重新启用后公开链接恢复 200，删除后公开/隐藏链接仍为 404。
- **R3-8 澄清**：资源编辑器是独立路由页 `#/r/<id>`，不是弹窗；「弹窗关闭后焦点回触发按钮」的要求不适用，R3-8 记为 N/A，本版本不新增 Esc 关闭或焦点行为。
- **版本**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）、页面版本徽标与 `/health` 统一为 1.32.1。回滚到 1.32.0 镜像即可；无 DB 迁移，数据不受影响，但回滚后 MCP 卡片地址缺陷会重新出现。

### 1.32.0（2026-11-08）

本版本把 MCP 从配置中心升级为「资源层直连 + 聚合层」两级网关，重构 Token、公开地址与工具开关。**1.32.0 重建 MCP 表，旧 MCP 配置与 Token 不迁移**：升级时一次性、幂等地 DROP 并重建 9 张 MCP 表（`mcp_servers`、`mcp_profiles`、`mcp_profile_tools`、`mcp_tool_prefs`、`mcp_tokens`、`mcp_aggregations`、`mcp_aggregation_servers`、`mcp_aggregation_tools`、`mcp_tool_cache`），不读取、不迁移旧 MCP 配置或 Token；非 MCP 表与既有公开链接不受影响。回滚需恢复升级前数据库备份；旧版本不会读取新 MCP 结构。

- **两级端点**：资源层 `/mcp/s/<slug>` 直连单个 MCP；聚合层 `/mcp/g/<slug>` 合并多个成员并以前缀 `<成员slug>__<工具名>` 暴露；`/mcp` 等价于 `/mcp/s/subdeck`。支持 `initialize`、`ping`、`tools/list`、`tools/call`，`tools/list` 每页 100，空聚合返回 `[]`，工具不存在返回 `tool_not_found`，端点停用返回 `endpoint_disabled`，工具开关变更广播 `notifications/tools/list_changed`。内置 `subdeck` 为虚拟 `id=0`，固定锁定、slug 固定、直连固定开启。
- **四传输**：Streamable HTTP、HTTP+SSE、WebSocket（Node 26 原生 `WebSocket`）与 stdio（`spawn`、`shell:false`、newline JSON-RPC、环境变量白名单、`DATA_DIR/mcp-work` 工作目录、超时/输出上限/并发/进程组杀死）。上游 URL 统一 SSRF 校验，重定向逐跳复检；私网地址必须显式 `allowPrivate`。外部资源直连默认关闭。
- **Token 与安全**：Token 绑定端点，使用 SHA-256 哈希、12 位前缀、明文仅创建/轮换时返回一次，支持过期、撤销、轮换；四维限流（IP 120/分钟、端点 300/分钟、Token 默认 60 可配 1–600、网络工具 30/分钟），超限返回 429 + `Retry-After`。工具开关按端点生效；审计记录端点/Token/MCP/工具/参数摘要/结果/耗时，不写 Token、哈希、env/header 值或完整参数。
- **公开地址**：新增 `src/public-url.js`，按「手动配置 → 受信代理 `X-Forwarded-Proto/Host/Prefix` → 请求 Host/TLS → 相对路径」推导；严格校验 Host（含 IPv6 方括号），伪造 `X-Forwarded-Host` 在非受信代理下无效。API 返回 `baseUrl` / `urlSource` / `publicUrlAvailable` / `warning`，数据库不写入绝对地址；设置页标签改为「对外地址（可选）」，未配置不再报 `public_base_url_missing`。
- **API 与兼容**：保留 `/api/mcp/*` 既有能力与别名，新增资源工具/Token、聚合 CRUD/成员/工具/Token/检查、`/api/mcp/public-url` 与按目标导出；旧 `/mcp` JSON-RPC 与 SSE 行为保持，SSE 响应带 `X-Accel-Buffering: no`。
- **UI**：资源层 MCP 移入「资源配置 → MCP」页签，内置 subdeck 固定首张跨整行（只可启停），外部 MCP 以卡片展示直连地址、工具 / Token、健康与启停；MCP 聚合在聚合页的独立 MCP 页签中管理，卡片与详情（`#/aggregates/mcp/<id>`）管理成员、工具、Token 与导出。旧 `#/services/mcp`、`#/services/mcp-aggregations[/<id>]` 不做兼容，按未知路由落到资源配置「全部」；「接入与状态」只保留家庭服务与客户端接入。覆盖加载/空/错误、删除与 slug 变更确认、复制回退、390px 与深色主题；不引入前端框架或运行时依赖。
- **1.31.1 修复合并**：`validate_resource` 未知 kind 返回 `unsupported_kind`；统一 `tool_disabled`；内置工具统计为只读 12 / 可暴露 22 / 当前可用 21。
- **AI 聚合常规策略**：新增 `normal` 切换策略，按客户端请求的 `model` 在聚合内精确匹配同名模型资源（去首尾空白、区分大小写），不跨模型回退；未命中返回协议对应的 404，同名模型存在但当前不可用返回 503，`model` 缺失返回 400。故障转移只在同名模型资源之间进行，`failover=false` 只尝试第一个可用同名资源；`count_tokens` 无可用同名上游时仍返回 200 本地估算。常规策略忽略权重但保留配置，旧编辑器缓存保存会把 `normal` 写回 `weighted`，升级后请强制刷新页面。无数据库迁移；回滚 1.31.x 时未知策略按 `weighted` 运行，配置中的 `normal` 保留。
- **资源配置卡片统一**：规则、AI 模型、订阅清单、通用文件、代理订阅、书源、MCP 外部卡与内置卡套用同一外壳（类型 chip → 标题/公开路径 → 描述 → meta → 类型扩展区 → footer），footer 左侧放启停主状态、右侧依次为类型操作、来源/发布徽标与编辑入口。所有资源页签与「全部」统一 `auto-fill, minmax(290px, 1fr)` 栅格，移除订阅/书源固定高度与固定列数；桌面 3 列、约 900–1199px 2 列、720px 及以下 1 列。列表页冷启动先渲染同尺寸骨架再异步填充数据（「全部」为 6 张资源骨架 + 2 张订阅骨架，书源页为汇总骨架 + 3 张卡片骨架），慢接口不再整页空白。代理订阅的启停与发布状态拆成两个维度：footer 主状态只反映 `enabled`，发布徽标只读地反映独立链接/启用的订阅聚合引用，不再用停用覆盖发布文案。MCP 仍不进入「全部」，侧栏与页签计数不变；TVBox 体检面板仍在卡片外，仅统一视觉。无数据库迁移、无 API/公开链接变化，版本保持 1.32.0；升级后请强制刷新页面以加载新样式。`docs/screenshots/resources.png`、`mobile.png` 已按新卡片外壳重拍。
- **已知限制**：Token 工具范围（P1）未开放；WebSocket 与 stdio 上游兼容性受第三方实现影响；SSE 长连接需生产 Nginx 关闭缓冲并放宽读超时；聚合/资源复制、OPML/raw/CMS 增强仍在 backlog。

### 1.31.0（2026-11-08）

本版本交付 P0：把 Sub-Deck 自身做成内置只读 MCP Server，统一 Tool Registry，新增 7 个通用工具与 TVBox / Legado 领域包，并给网页 AI 增加任务型循环预算。P1/P2（自定义 Profile、异步任务、搜索 Provider 配置页、更多领域包等）不在本版本承诺。

- **D1 Tool Registry**：26 个工具（原 19 + 新 7）由同一份记录驱动 OpenAI schema、MCP schema、处理器、中文名、调用描述与结果摘要；原 `AI_TOOL_SPECS` / `HANDLERS` / `describeToolCall` / `toolLabel` / `summarizeToolResult` 导出签名不变。新增 `src/tool-registry.js`，分类固定 `resource/content/check/subscription/ai/system/admin`，风险固定 `read/network/write`，Scope 固定 `read/write`。
- **D2 内置 MCP（`/mcp`）**：虚拟服务器 `id=0`、固定名称 `subdeck`、固定置顶，不可删除 / 改名 / 改 URL / 改传输方式，只能启停；`settings.mcp_builtin_enabled` 默认开启。`POST /mcp` 原生 JSON-RPC 2.0，支持 `initialize`、`notifications/initialized`、`tools/list`（cursor 分页）、`tools/call`、`ping`，协议版本 `2025-06-18`；`GET /mcp` 为 SSE，工具开关保存后发送 `notifications/tools/list_changed`。单次调用默认 60s、硬上限 180s，超时返回 `timeout`；结果按工具声明截断（默认 20k，`fetch_raw` 64k）。业务错误码：`unauthorized` / `server_disabled` / `tool_disabled` / `tool_not_found` / `invalid_arguments` / `rate_limited` / `invalid_cursor`，HTTP 401/403/429 对应标准 JSON-RPC error。内置端点不提供公开写能力，`propose_*` 与管理写工具永不进入 `tools/list`。
- **D3 Token 与 Profile**：Token 明文形如 `sdk_<8hex>_<48hex>`，只保存 SHA-256 哈希与 12 位前缀，明文仅在创建 / 轮换响应出现一次；默认 90 天，可选永久，支持轮换与撤销。Profile 固定 `readonly` / `builder` / `full` / `admin`（P0 均无写能力，`readonly` 只读本地）；Scope P0 固定 `read`，接口拒绝其他值。鉴权只接受 `Authorization: Bearer`，拒绝 Cookie / 查询参数；限流为每 Token 每分钟（默认 60，可配 1–600）、每 IP 120/分钟、网络工具 30/分钟，超限返回 429 + `Retry-After`。审计记录 `mcp.*`，不写 Token 明文、哈希、Authorization 或工具结果原文。
- **D4 七个通用工具**：`fetch_raw`（SSRF 校验、逐跳重定向、私网拦截、二进制识别、字节截断）、`inspect_page_structure`（轻量 HTML 结构 / 选择器 / 脚本 / API 线索提取）、`web_search`（可插拔 Provider，P0 无内置真实搜索；未配置 Provider 时工具隐藏并返回 `search_unconfigured`）、`read_resource_content`、`validate_resource`、`test_tvbox_site`（type 0 实测、type 1 `unsupported_type`、type 3 `unsupported_spider`）、`test_legado_book_source`（CSS / JSON / 简单正则 / `{{}}`；`@js:` 与 XPath 返回 `unsupported_rule`）。所有联网工具复用 `assertSafeUrl`，错误与响应统一脱敏。
- **D5 领域包**：TVBox 与 Legado 注册为领域包，`validate_resource` 按 kind 分派；未支持类型返回 `unsupported_*`。仓库测试用最小领域包证明“只注册即可扩展”，不改变运行时代码路径。
- **D6 AI 任务预算**：`POST /api/ai/chat` 新增 `task`：`chat`（6 轮 / 12 次 / 170s）、`diagnose`（10 / 20 / 240s）、`generate_source`（16 / 30 / 300s）。未确认代理/前端超时 ≥300s 前，同步请求时间上限统一压到 180s（`generate_source` 仍保留 16 轮 / 30 次）；部署确认后可设置 `ai_proxy_timeout_confirmed=1` 或环境变量 `SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED=1` 放开 300s。工具结果上限按任务为 12k / 20k / 32k，`fetch_raw` 固定 64k。达到轮次、调用或时间上限时返回「已完成 / 未完成 / 建议下一步」，响应新增 `task` 与 `budget`，`steps[]` 新增 `label` / `truncated` / `errorCode`；不假装完成，不做异步任务或轮询。旧模型不支持 tools 时仍回退旧 JSON 协议。
- **D7 MCP 页面**：内置卡片永远置顶，显示名称、内置 / HTTP 徽标、只读 URL、有效工具数、Token 概览与三态状态；支持启停（停用二次确认、Token 保留）、工具配置（7 分类 × 26 工具两级三态、搜索、仅显示已启用、全选 / 全不选 / 恢复默认）、Token 管理（创建 / 轮换 / 撤销、一次性明文、可见工具预览）、导出（Claude Code / CC Switch，内置项第一，`${SUBDECK_MCP_TOKEN}` 占位，未配置 `public_base_url` 时省略内置并 warning，明文导出二次确认）。样式复用现有 CSS 变量，390px 不横向溢出。
- **D8 AI 页面与审计**：AI 助手页新增「问答 / 诊断 / 生成源」任务选择器，发送时携带 `task`；时间线优先显示 Registry 中文名并标记截断 / 失败 / 限流 / 不支持，达到上限显示预算块（已完成 / 未完成 / 建议下一步）。操作日志新增 `mcp.builtin_toggle`、`mcp.tools_update`、`mcp.token_create`、`mcp.token_rotate`、`mcp.token_revoke`、`mcp.call`、`mcp.denied`、`mcp.rate_limited` 中文名与字段映射；Token 只展示名称 / 前缀，不展示明文或哈希。
- **评测基线（AC-37~39）**：新增 `eval/dataset-1.31.0.json`，20 条候选站点（10 视频 + 10 小说），覆盖标准 CMS / 自定义 API / JS 渲染 / 反爬 / 移动端标签，全部标记 `candidate`、基线 `unknown`。`npm run eval:offline` 用进程内 fixture 跑 2 个视频 + 2 个小说链路，不访问外网；`npm run eval:live` 默认不执行，需显式 `--allow-live`，未提供接口的条目标记 `skipped`、不可达标 `unreachable`，均不计入成功率分母。首个基线报告见 `eval/baseline-1.31.0.md`，明确写「首个基线，对比 N/A」；当前 live 未跑、模型级评测 `not_run`、token 为 `n/a`。
- **D9 数据与回滚**：只新增 `mcp_profiles`、`mcp_profile_tools`、`mcp_tool_prefs`、`mcp_tokens` 四张表与 `mcp_builtin_enabled` 设置，全部幂等；不 ALTER 既有表，不写 `mcp_servers` 物理行。既有公开链接、旧 19 工具、外部 MCP 配置与检查 / 导出行为不变。回滚到 1.30.1：`/mcp` 与 `/api/mcp/tools|tokens|profiles|preview` 不再存在，新表与新设置保留但不读取，外部 MCP 与既有公开链接继续可用。
- **V 版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）与 README 统一为 1.31.0，`/health` 返回 `{"status":"ok","version":"1.31.0"}`；需求输入见 `docs/product-mcp-and-ai-tools-1.31.md`（v1.1 需求输入；P0 以 01 为准；P1/P2 不承诺）。
- **已知限制**：`web_search` P0 只有可插拔接口与测试 Mock，未接入真实搜索服务；`fetch_raw` / 领域包只做有限探测，不代表站点长期可用；Legado 轻量规则引擎不支持 `@js:` 与 XPath；SSE 与 300s 长任务依赖部署阶段确认 nginx 代理超时 / 缓冲；公开地址缺失时内置 MCP 不可导出，需在系统设置填写 `public_base_url`；评测集 20 条均为候选（`baseline=unknown`），离线 fixture 只覆盖 4 条合成链路，live 未跑、模型级评测 `not_run`、token 为 `n/a`，缺口详见 `eval/baseline-1.31.0.md`。

### 1.30.1（2026-11-07）

本版本是 1.30.0 发布后回归的收尾补丁：公开状态页新增不可逆的 token 清除、修复 gzip 场景下弱 ETag 条件请求失效，并把设置页与统计页的常驻说明收进统一「?」弹层。

- **A 公开状态页 token 清除**：管理端新增 `POST /api/family/status-page/clear`，原子停用状态页并删除 `family_status_page_token_cipher` 设置；路径 slug、家庭服务、检查历史和其他公开链接不变。清除后旧 `/status/<slug>` 立即 404；重新启用必须生成新 token，旧 token 不会恢复。入口只在已有 token 时出现，二次确认列出 5 条后果并默认聚焦「取消」；提交中锁定弹层，成功 / 失败提示均不展示 token 明文、密文或掩码。仅实际删除 token 时写一条 `family.status_page.clear` 审计（含清理前 slug / enabled / hadToken，不含任何 token 值）；重复清除幂等且不新增审计，密文损坏时仍可清除。已知限制：清除只删除应用数据库中的设置行，SQLite WAL / freelist 与**数据库备份中的旧密文不会随本次清除删除**，需要时请按备份保留策略另行轮换或销毁备份。
- **B 弱 ETag 条件请求**：服务端 `If-None-Match` 改为 RFC 9110 弱比较，接受强 / 弱 `W/"..."`、逗号分隔多值与 `*`；内容变化、鉴权失败、资源停用、错误 token 与未知路径仍优先返回 200 / 404，不会被 304 掩盖。304 保留 ETag、`Cache-Control: no-cache`、CORS 与安全头且无正文，HEAD 同 GET；资源与状态页公开路径均生效。修复位于应用层，不改变 gzip、`/api/*` 与 AI 网关缓存语义，也不需要修改生产 Nginx；若生产 Nginx 移除 ETag 或未开启 `gzip_vary`，仍需单独评估（部署需复核 gzip 仍生效、`Vary: Accept-Encoding` 存在）。回滚 1.30.0 后弱 ETag 条件请求会恢复为 200，公开内容仍可正常读取。
- **C 说明收纳**：新增统一「?」按钮 + 说明弹层（原生 button、`aria-haspopup/expanded/controls`、Esc / 遮罩 / 关闭按钮 / 再次点击可关、焦点进入并返回触发按钮、390px 底部抽屉、深浅色）。设置页「订阅引擎」「公开地址」「版本历史」「备案信息」「中国法定节假日」的常驻描述移入说明层；订阅引擎同时修复进入设置页后一直停在「检查中」的问题，现在会读取 overview 并更新已就绪 / 未就绪 / 未配置 / 连接失败状态，保留重新检查与管理订阅入口。统计页 AI 消耗的公式与 6 条口径移入「Token 口径说明」，五张卡片数值、单位、时间范围与「5 项合计 = Token 总量」继续常驻。状态、错误、安全警告、字段约束与空态引导一律不收纳；资源列表页已有的可展开说明保持原样。
- **V 版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）与 README 统一为 1.30.1，`/health` 返回 `{"status":"ok","version":"1.30.1"}`；无 schema 变更、无新增运行时依赖。

### 1.30.0（2026-11-07）

本版本一次交付 15 组能力，并追加 1 组「AI 消耗 token 分类统计」：节假日接口化（H）、资源列表加载失败（L1）、统计与日志页 901–1100px 头部（L2）、书源体检 CSV 导出（D3）、TVBox / 直播源体检与 EPG / 台标模板（D4）、ntfy / Bark / Gotify 通知渠道（D5）、设备接入向导与客户端状态（D7）、AI 网关预算 / 限额 / 上游多 key（D8）、MCP 服务器配置中心（D9）、RSS / 播客 OPML（D10）、家庭服务入口与只读状态页（D11）、规则格式多生态输出（D12）、整包 mihomo / Nikki 配置（D1）、真实设备复测（L3，测试项）、版本、README、迁移与回滚（V）。全部新能力默认不改变 1.29.1 的既有公开链接、响应字段与计费行为。

- **H 节假日接口化（用户点名项）**：表达式计费的 `holiday` / `workday` 不再只依赖内置表。主源为 holiday-cn 静态 JSON（jsDelivr，失败回退 `raw.githubusercontent.com`），备用源 timor.tech；仅 HTTPS、固定 host 白名单、10 秒超时、1 MB 上限、最多 3 次重定向并逐跳 SSRF 校验。按年写入新增的 `holiday_cache`，`holiday_fetch_state` 记录来源、最近成功 / 失败、错误码与重试时间；默认 24 小时内不重复拉取（可在设置页调为 6–168 小时），支持手动刷新（60 秒内第二次 429、并发 409）与清除缓存。优先级为「手动 JSON 覆盖 → 远程缓存（新鲜或过期）→ 内置 2026–2027 → 周一至周五」；跨年冲突年份整体作废。求值、保存、预览、统计与 AI 请求只读本地缓存，外部接口故障不会导致请求失败；错误只记录错误码与 host，不写响应原文。默认开启远程拉取；关闭后行为与 1.29.1 完全一致。启动后 5 秒做首次检查、之后每 60 秒 tick；`SUB_DECK_HOLIDAY_SCHEDULER=0` 可关闭定时刷新（手动刷新仍可用）。
- **L1 资源列表加载失败**：资源、设置、聚合三个分区独立加载，任一失败只在对应分区显示错误条与「重试」，不清空已成功数据、不再显示误导性的空态；401 统一跳登录。仅失败路径变化，正常加载行为与 1.29.1 一致。
- **L2 统计与日志 901–1100px**：仅新增该区间的日志页头部覆盖样式，标题不换行、操作区不溢出、标签可换行；900px 与 1101px 既有布局不变。
- **D3 书源体检 CSV 导出**：体检详情弹窗新增导出，`GET /api/book-source-checks/runs/:id/export` 按当前状态 / 合集 / 搜索筛选生成 CSV；UTF-8 BOM、RFC 4180 转义、`= + - @` 前缀防公式注入；只含合集、书源名、host、三态、原因码、HTTP 状态、耗时与最近检查时间，不含完整 URL、query、Cookie、Authorization 或请求头；空结果 409 `export_empty`，批次不存在 404 `run_not_found`，响应 `no-store`。已知限制：导出只是网络层结果，需人工确认后再清理书源。
- **D4 TVBox / 直播源体检 + EPG / 台标模板**：手动发起体检，解析 M3U / TXT 直播列表并受限探测 TVBox 源与直播地址，记录可用性、失败类别与耗时；结果、频道缓存与历史写入新增的 `tvbox_check_runs`、`tvbox_checks`、`tvbox_live_channels`。自动体检默认关闭，频道抽检默认关闭；单次最多 50 个资源、5 分钟预算、并发 4、同域 1 次/秒、单请求 10 秒 / 2 MB / 5 跳，可取消。资源新增 `tvbox_epg_template` / `tvbox_logo_template` 两个模板列，只补全空的 `epg` / `logo`；未配置模板时 `/tvbox/<slug>.json` 与 1.29.1 逐字节一致。已知限制：只做有限探测，不代理视频流、不自动删除失效源；多仓索引不应用模板、不递归体检子仓；直播源生命周期短，结果仅代表检查时点。
- **D5 ntfy / Bark / Gotify**：在既有飞书 / PushPlus / Webhook 之外新增三种渠道，复用 AES-256-GCM 加密、掩码、事件订阅、10 分钟去重、1s / 4s 重试与 SSRF 防护。ntfy 使用 `POST {server}/{topic}` + Bearer，Bark 使用 `POST {server}/{key}` + JSON，Gotify 使用 `POST {server}/message?token=` + JSON；自建地址默认阻断本机 / 内网，只有显式允许才放行。未配置即不生效，旧三渠道行为不变。已知限制：未向真实 Bark / Gotify 服务端验证差异；自动化测试使用本地假服务器，不产生真实推送。
- **D8 AI 网关预算 / 限额 / 上游多 key**：按聚合或模型配置日 / 月预算、软阈值（默认 80%）与硬限额动作（`reject` 默认 / `warn`），日 / 月窗口固定 Asia/Shanghai；达到硬限额返回 429 并带 `Retry-After`（≤86400）与 `resetAt`，不先请求上游。全部预算默认关闭，只有显式配置后才生效；设置页「AI 预算执行」全局开关默认开启，仅控制已配置预算是否拦截。每模型可配置 1–10 个上游 key（原 `ai_key` 为默认 key），支持轮换 / 首个生效、401/403 冷却 300 秒、429 冷却 30 秒、5xx / 超时冷却 15 秒；key 加密保存，列表只返回掩码。新增 `ai_upstream_keys`、`ai_usage_counters` 表与 `resources.ai_budget` / `ai_key_strategy` 列。未配置预算或额外 key 时无 429、无新响应头，行为与 1.29.1 一致。已知限制：费用为按当前计费模式的估算，不做上游账单对账；并发下允许少量超出，崩溃可能丢失最后数秒计数；默认 key 冷却保存在进程内存，重启后重置；入站鉴权与访问密钥完全不变。
- **D1 整包 mihomo / Nikki 配置**：聚合新增第六种类型「整包配置」，把代理订阅、规则集与策略组组合为完整 YAML，发布为 `/profile/<slug>.yaml`，强制访问密钥（缺失 / 错误 / 停用一律 404），支持 ETag / 304、CORS、HEAD；全部成员不可用时返回 409 `profile_no_members`，不会生成空配置。默认模板 `PROXY(select) / AUTO(url-test) / DIRECT / REJECT`；只输出白名单设置（mixed-port、allow-lan、mode、log-level、ipv6、unified-delay、tcp-concurrent），不输出 external-controller / dns / tun / script；组引用做 DFS 环检测。新增 `aggregate_versions` 表记录整包配置版本，支持列表、diff 与恢复，恢复保留 slug / 名称 / 访问密钥 / 启停状态。既有 `/rules/...`、`/sub/...` 等路径与旧聚合完全不变。已知限制：订阅名称不存在时按「已停用」跳过；版本 diff 只比较配置快照，不比较生成后的 YAML 字节；预览使用掩码，复制 / 下载使用已保存内容。
- **D12 规则多生态输出**：在 mihomo / Clash 规则基础上新增公开 `GET/HEAD /rules/proxy/<slug>.sing-box.json` 与 `/rules/proxy/<slug>.adguard.txt`，资源与规则聚合均可使用，沿用原访问密钥、ETag / 304、CORS 与 `Cache-Control: no-cache`；旧 `.list` 文本 / YAML 输出逐字节不变。转换矩阵：sing-box 支持 domain / suffix / keyword / regex / ip_cidr / source_ip_cidr / port / source_port，AdGuard 只输出 DOMAIN / DOMAIN-SUFFIX 域名规则（默认 REJECT）；GEOIP、GEOSITE、RULE-SET、MATCH、PROCESS-*、逻辑规则等显式跳过并在登录态预览中给出原因。`GET /api/rule-formats/preview` 提供转换 / 跳过统计。已知限制：语义不完全等价，跳过项不会猜测转换；mihomo YAML 只提供预览 / 复制 / 下载，不单独提供公开链接。
- **D11 家庭服务入口与只读状态页**：管理 NAS、路由、PVE 等服务入口并做只读 HTTP 探测；URL 加密保存，接口只返回 host。探测固定 GET、5 秒截止、不发送 Cookie / Authorization / 自定义头、不自动跟随重定向（最多 3 跳且逐跳复检）、响应体最多 64 KB；默认阻断本机 / RFC1918 / link-local / CGNAT，云元数据地址即使开启「允许内网」也始终阻断。新增 `family_services` 与 `family_service_checks` 表；全局探测开关默认开启，每服务 60–3600 秒（默认 300 秒），历史保留 100 条 / 30 天。公开状态页默认关闭，开启后强制 token，`/status/<slug>` 为服务端渲染 HTML，只含名称、分组、状态、最近检查与耗时，不含 URL / host / IP / HTTP 状态码 / 脚本，并带 CSP、`no-referrer`、`noindex`。已知限制：允许内网的服务由用户显式选择；DNS 预校验与 fetch 解析之间仍有理论上的 rebinding 窗口；状态页不自动刷新。
- **D7 设备接入向导与客户端状态**：资源与聚合卡新增「接入」入口，按 mihomo / sing-box / TVBox / Legado / Claude Code / OPML 展示接入步骤、公开路径与掩码片段；复制完整链接 / token / 片段走一次性 `POST /api/clients/guide/copy`（`no-store`），完整值不进入页面 DOM、`data-*`、前端存储或 console。客户端状态只读既有访问日志，按 UA 家族汇总 7 / 30 天的请求数、最近时间与最近状态，不输出 IP、完整 UA 或 target 名称；显示名保存在 `client_labels` 设置，最多 20 条。已知限制：UA 识别是启发式规则；401/403 也显示为「最近拉取失败」；同一 UA 家族的多台设备合并展示；复制依赖浏览器剪贴板权限与 HTTPS。
- **D9 MCP 服务器配置中心**：管理 MCP server（stdio / http / sse / ws）的名称、命令 / URL、env 与 header，整体加密保存，列表只返回键名与数量；健康检查仅支持 http / sse / ws，5 秒总超时、64 KB、最多 3 跳、默认阻断内网、无自定义 header，stdio 直接 400 且不启动进程。导出支持 Claude Code / CC Switch 两种格式，默认输出 `${SUB_DECK_MCP_<SERVER>_<KEY>}` 占位符与变量清单，明文导出必须显式 `confirm=1` 且响应 `no-store`。新增 `mcp_servers` 表与 `/api/mcp/*` 接口；无公开端点。已知限制：健康检查为手动触发；`ws` 只用 HTTP GET 探测，不等价于完整 WebSocket 握手；明文复制到系统剪贴板后的去向无法由应用控制。
- **D10 RSS / 播客 OPML**：新增资源类型「订阅清单」（`opml`），结构化维护标题、feed、分类与 `xmlUrl` / `htmlUrl`，发布为 `/opml/<slug>.xml`（OPML 2.0，可选访问密钥，ETag / 304、HEAD、CORS）。标题 1–100、最多 500 个 feed、按 `xmlUrl` 去重并给出 warning；XML 转义并剔除非法控制字符。新建允许空清单，已有清单保存为空返回 400，避免公开永久空地址。资源创建 / 保存 / 恢复纳入版本历史。已知限制：不抓取 feed、不代理音频、不做每日摘要；客户端能否读取由用户自行验证；损坏内容公开为合法空 OPML。
- **L3 真实设备复测（测试项，无新界面）**：测试阶段需在 iPhone Safari（390px）、iPad Safari（820px）与 macOS Safari（1440px）对照 Android Chrome / 桌面 Chrome，覆盖新增页面与弹窗的主路径、空 / 错误态、深 / 浅色、复制 / 下载与 390px ≥44px；无法获得真实设备时必须如实标注「未覆盖真实 iOS/iPad/Safari」及模拟范围，不得声称通过。研发阶段仅完成静态契约与 API 测试，真机结论由测试角色给出。
- **V 版本与文档**：`package.json`、`server.js`、`旧前端脚本 app.js`（两处）与 README 统一为 1.30.0，`/health` 返回 `{"status":"ok","version":"1.30.0"}`；本小节逐项说明能力、默认值、风险与回滚。
- **界面与入口变化**：侧栏由 5 项变为 6 项，新增「接入与状态」（`#/services`，含家庭服务 / MCP / 客户端接入三个 tab）；资源主筛选由 7 个变为 8 个（新增「订阅清单」），聚合类型由 5 种变为 6 种（新增「整包配置」，独立编辑器 `#/profile/<id>`）；设置页新增节假日数据与 AI 预算执行面板，统计页 AI tab 新增预算用量卡片与节假日数据行；TVBox 筛选页新增体检面板，书源体检详情新增 CSV 导出；通知渠道新增三种类型；规则编辑器新增「更多格式」入口。既有页面、快捷键与 390px 布局不变。
- **数据和升级**：新增表 `holiday_cache`、`holiday_fetch_state`、`tvbox_check_runs`、`tvbox_checks`、`tvbox_live_channels`、`ai_upstream_keys`、`ai_usage_counters`、`aggregate_versions`、`family_services`、`family_service_checks`、`mcp_servers`，均为 `CREATE TABLE IF NOT EXISTS`；`resources` 通过幂等 `ALTER TABLE` 新增 `ai_budget`、`ai_key_strategy`、`tvbox_epg_template`、`tvbox_logo_template`，资源类型新增 `opml`（无列变更）。空库初始化与 1.29.1 旧库升级都会自动创建，重复启动无副作用；旧行按默认值补齐（预算未配置、模板为空、key 策略 rotate），既有资源、聚合、通知渠道、体检记录与访问密钥不需要重新填写。升级前请备份 `data/`（含 `secret.key`）与 `substore-data/`：家庭服务 URL、MCP 配置与 AI 上游 key 都依赖 `secret.key`。
- **回滚到 1.29.1**：重新部署 `docker.gow.cc/subdeck:1.29.1` 即可，新表 / 新列保留但旧代码不读取，不删除任何数据。回滚后失效项：`/profile/*`、`/opml/*`、`/status/*`、`/rules/proxy/*.sing-box.json`、`/rules/proxy/*.adguard.txt` 返回 404；D8 预算 / 限额不执行（已配置预算与计数保留）；节假日回退为内置 2026–2027 + 手动覆盖；D4 体检结果与 EPG / 台标模板不读取，TVBox 公开输出恢复旧行为；D5 新渠道显示为「旧类型（已下线）」，可删除，历史发送记录保留；profile / OPML / MCP / family 数据保留但不读取。既有公开链接、旧聚合、旧通知渠道与旧 AI 请求继续可用。
- **已知限制（汇总）**：所有探测（D4 / D11 / D9 / 书源 / 订阅体检）都只代表检查时点，不代表客户端实际可用；外部站点限流、CDN 变化与 DNS rebinding 窗口仍可能导致误判；D3 导出与 D4 结果都只含网络层信息，需人工确认；D8 费用是估算且并发允许少量超出；D1 版本 diff 不比较生成后的 YAML；D7 UA 识别为启发式；D9 明文导出依赖剪贴板；D10 不抓取 feed；L3 真机结论由测试角色补充；统计页 Token 总量是规模统计，不代表费用，不同 token 类型单价不同，费用以总预估费用为准；本轮未更新 `docs/screenshots/` 中的界面截图。

- **旧 hash 地址彻底废弃**：`#/subscriptions/checks`、`#/substore`、`#/collections`、`#/booksources/checks` 不再兼容、不再提示、不再重定向。直接打开、刷新、站内切换或浏览器后退回到这些地址时，按未知路由兜底落到 `#/`（全部资源），不出现 toast、弹窗、滚动定位、焦点跳转或 console 提示。请统一使用规范地址：代理订阅 `#/subscriptions`，书源 `#/booksources`。
- **影响范围**：仅调整前端路由、相关测试与文档。公开资源链接（`/sub/...`、`/booksource/...`、`/tvbox/...`、`/rules/...` 等）、API、数据库、schema 与既有数据均不变，无需迁移。旧书签会落到全部资源列表，这是预期变化。
- **回滚**：本版本无数据与公开链接变更；如需回滚，重新部署 `docker.gow.cc/subdeck:1.29.0` 即可，无数据恢复动作。

### 1.29.0（2026-11-07）

- **AI 模型鉴权方式收敛**：AI 模型编辑器只保留「自动」与「上游不需要鉴权」两种鉴权方式；旧值 `x-api-key` / `bearer`、空值和未知值在保存、读取与版本恢复时静默归一为「自动」，`none` 保持，历史审计与版本记录仍按原值展示。网关出站按实际端点协议发送鉴权头：Anthropic 端点用 `x-api-key`，OpenAI 系端点用 `Authorization: Bearer`；选择「上游不需要鉴权」时不发送任何鉴权头。无 schema 变更、无数据迁移；过去依赖显式 `bearer` / `x-api-key` 覆盖协议默认行为的特殊上游归一后可能 401，公开网关的入站鉴权方式不变。
- **统计与日志页 721–900px 头部布局**：721 / 768 / 820 / 900px 下标题单行完整显示、说明正常横向换行，日志设置与刷新按钮保持自然宽度，5 个标签不溢出；≤720px（含 390px）保持纵向头部且两按钮等宽；深 / 浅色一致。仅调整本页 721–900px 区间，901–1100px 与其他页面的头部行为不变。
- **资源配置筛选返回与筛选链接**：10 个筛选态各有唯一 URL（`#/`、`#/rules`、`#/rules/proxy|replace|toc`、`#/tvbox`、`#/booksources`、`#/ai-models`、`#/subscriptions`、`#/generic`）；从筛选列表进入编辑器后，页面内返回回到进入前的筛选；刷新、直接打开与浏览器后退行为一致；旧 hash 归一化在 1.29.0 保留（已于 1.29.1 移除，旧地址不再兼容），搜索词不进入 URL。编辑器来源仅保存在当前页面内存，刷新或直接打开编辑器时按资源类型兜底；401 登录后不恢复原筛选；资源列表加载失败仍只显示空态、无错误提示与重试（既有缺口，未随本次修复）。
- **书源体检详情弹窗摘要条**：820px 平板宽度下四个状态摘要紧凑显示（约 34px 高），概览卡不再占满弹窗，列表首行打开即可见；390px 摘要为 2×2；加载、空、首次错误与刷新失败四态布局正常；深 / 浅色一致。480–639px 仅抽查，未在真实 iPad / Safari 复测（以 Chrome 820×1180 模拟），「全部合集」范围使用同一弹窗模板。
- **AI 模型三种计费方式**：AI 模型计费支持「按量 / 按次 / 表达式」三选一，新增 `ai.pricing.mode`（`usage` / `per_request` / `expression`，默认 `usage`）与 `ai.pricing.expression`（默认空，trim 后最多 2,000 个 Unicode 字符）。按量沿用 1.27 公式，并按 `max(0, input_tokens - cache_read_tokens)` 修正 OpenAI / Responses 的计费输入（Anthropic 保持原始输入，缓存读取只计一次）；按次为 `计费请求数 × 每次请求价格`，不叠加 token 费、不加请求附加费、不乘倍率；表达式按每条请求的 token、北京时间与节假日数据求值，结果单位元/次，逐条相加，不再叠加其他费用。切换模式只改显隐，四类价格、请求价、倍率与表达式均保留；保存只提交当前模式字段，未提交字段由服务端保留。表达式使用手写词法/语法分析器和白名单求值，不支持属性访问、下标、函数定义、赋值、注释、反引号、转义、科学计数法或任意代码执行；非法表达式返回 400，并带字段、中文消息、`index` / `length`。新增 `POST /api/ai/pricing/preview` 供编辑器试算，使用与保存、统计相同的解析与求值逻辑，不保存、不影响统计、不写审计。设置页新增「AI 计费 → 中国法定节假日」，内置 2026–2027 年放假与调休表，可按年份用 64 KB 以内 JSON 覆盖 2000–2100 年；`holiday` / `workday` 固定按 Asia/Shanghai（UTC+8）判定，未知年份按非节假日、周一至周五处理。AI 消耗总计增加 `costStatus` / `costPartial` / `holidayDataMissingYears`，渠道行返回 `billingMode`、`billableInputTokens`、`cacheReadTokens`、`cacheWriteTokens`、`costStatus`、`costEvaluatedRequests`、`costTotalRequests`、`expressionErrorRequests`；表达式费用最多逐渠道求值最近 50,000 条或 1,500 ms（可由环境变量调整），超限返回部分估算并提示。资源列表徽标改为「按量计费 / 按次计费 / 表达式计费」，版本 diff 与审计新增「计费方式」「计费表达式」，旧版本恢复时提示表达式计费不可用。
- **AI 消耗 token 分类统计（追加）**：AI 消耗页把 token 拆为「Token 总量 / 输入（非缓存）/ 输出 / 缓存读取 / 缓存写入」五张卡片；总量 = 四项之和；Anthropic 的 input 不含缓存，OpenAI 原始输入含缓存命中、展示时已扣除；历史未采集缓存按 0；趋势与渠道·模型明细同口径；仅展示，不改变计费与 D8 预算计数。
- **数据和升级**：`resources` 表通过幂等 `ALTER TABLE` 新增 `ai_billing_mode`（`TEXT NOT NULL DEFAULT 'usage'`）与 `ai_billing_expression`（`TEXT NOT NULL DEFAULT ''`），旧资源计费方式按量、表达式为空，计费状态与原有 token 价格不变，不要求重新填写。节假日覆盖数据保存在既有 settings 表，无需新增表。回滚旧版本时新列与覆盖数据保留但不读取，旧代码统一按原按量公式回算，按次与表达式模式不生效（重新升级即可恢复）。本次无新增运行时依赖、前端框架或常驻服务。
- **已知限制**：三种 AI 计费方式都是按当前配置回算的预估，不写回访问日志，也不代表上游账单，历史请求会随当前价格、倍率、模式与表达式变化而重算；内置法定节假日仅覆盖 2026–2027 年，后续年份需管理员在设置页通过 JSON 覆盖，程序不会自动更新国务院办公厅通知；表达式计费单渠道最多逐条求值最近 50,000 条 / 1,500 ms，超限标「部分估算」，金额只是已求值部分的下限；OpenAI / Responses 的缓存计费修正会使历史费用估算下降；统计与日志页未调整 901–1100px；资源配置列表加载失败仍只显示空态（无错误提示 / 重试）；体检详情弹窗与 AI 编辑器、统计页未在真实 iOS / Android 或 iPad / Safari 复测，平板宽度以 Chrome 模拟验收。

### 1.27.0（2026-11-06）

- **AI 聚合权重策略与模型配置界面**：切换策略只保留「权重」（`weighted`）与「首个生效」（`first`），删除「随机切换」「轮询」入口；旧数据读取时静默归一化为权重，旧审计记录仍按原文显示旧枚举。升级后不再维护跨请求轮询游标，`round_robin` 不再严格轮流分配，而是按等权概率抽样。每个已选模型可设置 1–100 的整数权重（默认 10，不必合计 100），运行时在候选池内按权重归一化并做不放回抽样；停用 / 缺密钥模型不进入候选池，冷却池在可用池耗尽后按权重接管；列表顺序只决定展示与「首个生效」起点，不改变权重概率。写入接受旧枚举与未知值并归一化为权重且返回 warning，不再以 400 拒绝；`config.modelWeights` 只为已选模型保留，非法 / 越界值按 10 处理。重命名且不传 config 时保留原有模型、策略、故障转移与权重。`/cc/<slug>` 信息与预览增加每个模型的有效权重，`/v1/models` 结构不变；`count_tokens` 独立抽样，不保证与消息请求命中同一上游。管理端编辑器改为「下拉添加 + 已选列表」，列表同时承载顺序、协议、状态、权重与移除，390px 可用；操作审计按模型名记录权重变化。回滚旧版本后旧代码会把 `weighted` 当未知策略回退为随机并忽略 `modelWeights`，聚合仍可访问，但旧代码再次保存会丢失权重。本次无表结构变更、无新增运行时依赖。
- **配置版本历史**：规则、TVBox 源、书源合集、AI 模型与通用文件五类资源编辑器新增「历史」入口，可查看版本列表（分页 / 加载更多、来源、操作者、大小、摘要、当前标记）、任意两个版本的旧 → 新 diff、以及一键恢复。聚合配置、代理订阅、设置与通知渠道不记录版本，也没有入口。
- **触发口径**：创建资源生成 v1；手动保存、AI 面板直接保存、来源同步（含手动「更新来源」）内容实际变化时生成新版本；仅修改名称、slug、描述、启停、访问密钥、来源链接、自动更新设置、interval 或仅更换 AI Key 不生成版本。恢复会写回目标版本内容并生成 `source=restore` 的新版本，不修改名称、启停、访问密钥、来源链接与当前 AI Key。
- **安全与脱敏**：版本 payload 只包含内容与 AI 连接配置，整体使用 `data/secret.key` 的 AES-256-GCM 加密落库；资源级 AI Key、访问密钥与来源链接（`sourceUrl`）不进入 payload。书源内容中的 `header` / `headers`、`authorization`、`cookie`、`token`、`api_key`、`source_url` 等敏感值可在加密 payload 中保存以便完整恢复，但列表、摘要、diff、恢复响应、错误与日志只返回键名与 `••••`，不返回明文或密文。恢复响应只含 `resourceId`、`revision`、`updatedAt`、版本元数据与 `warnings[]`，编辑器通过现有资源接口刷新。
- **保留策略**：默认每个资源保留 50 个版本 / 180 天，可在「设置 → 版本历史」调整为 10–200 个、30–365 天；数量或天数先到者从最旧删除，每个资源始终保留最新 1 个。非法值返回 400 `invalid_retention` 且不改变原设置。版本创建后、启动时、每 24 小时以及保存保留设置后自动清理，每批最多 500 条；清理不修改当前内容、公开链接或访问密钥。删除资源会级联删除其版本历史。
- **AI 网关批量报错通知**：新增 `ai_gateway_error_burst` 事件（页面显示「AI 网关批量报错」），复用飞书 / PushPlus / Webhook 渠道与通知记录。按「聚合 + 客户端请求模型」滑动窗口统计最近 10 分钟的最终失败请求，达到 5 次触发；成功请求不会清零，窗口内后续失败继续累计。每个分组的事件级冷却为 30 分钟（显式传给既有事件状态表），渠道级 10 分钟去重继续生效。只统计最终失败的客户端请求：最终 ≥500、429、上游 400/422（`detail.error`）、流式开始后的中途错误，以及被映射为 502 的上游 401/403/404；不含本地 4xx（400/401/403/404/405/413）、499、未取得状态码（0）、`count_tokens` 本地回退、故障转移或重试后成功的请求、`GET /v1/models`、聚合信息页与 OPTIONS。正文固定为聚合名、模型名、窗口、失败次数、错误类别计数、最近客户端 / 上游状态码与可选的网关请求 ID；不含异常详情、上游 URL / host、请求体、提示词、token、上游原始响应、IP 或 UA。聚合名与模型名会去除控制字符、把换行折叠为空格、压缩空白并截断（名称 60 字、标题 100 字、正文 1000 字）。计数只保存在进程内存并有上限，重启后清零；30 分钟冷却持久化，重启后仍生效；没有渠道订阅时既不发送也不占用冷却。v1 不发送恢复通知，失败口径不会写回访问日志或 AI 计费。新事件不会自动追加到已有渠道，需在通知渠道编辑页手动勾选；新建渠道或不传 `events` 的 API 调用默认订阅全部四个事件，已有渠道的 `events` 原样保留。
- **书源合集与体检合并、代理订阅紧凑网格**：资源配置 → 书源改为单入口单视图，书源合集以 3 / 2 / 1 列卡片展示，单条书源不再单独成卡；汇总条提供全部体检、体检详情、历史与设置，体检明细在 1080px 弹窗内按「本合集 / 全部合集」范围、状态筛选、搜索与分页查看，单条 HTTP / 耗时 / 最近 10 次用表格行内展开，历史与设置是同一弹窗的同层视图。`#/booksources/checks` 会归一为 `#/booksources` 并提示一次（该归一与提示已于 1.29.1 移除），通知设置里的「书源体检设置」直接打开设置视图；体检算法、API 路径与字段、schema、限频、公开链接和既有数据均不变。代理订阅列表恢复 3 / 2 / 1 列紧凑网格，卡面保留健康结论、host、TTFB / HTTP、流量、到期、阈值、失败类别与配置变更提示，完整建议、最近 10 次、阈值原因以及删除 / 编辑 / 链接 / 立即体检进入详情抽屉；空态、骨架与错误条跨满整行，390px 下主操作不小于 44px。
- **代理订阅按客户端格式复制**：代理订阅卡片的链接按钮恢复「先选客户端格式，再复制对应链接」。格式列表复用 `GET /api/aggregates` 的 `formats`（13 种客户端目标 + 「通用订阅」，顺序不变），mihomo 标注「默认」，每行只有「复制链接」，不恢复预览。打开弹窗不请求 `/link`，点击某个格式时才调用 `POST /api/substore/subscriptions/:name/link`，可带可选 `target` 与 `includeUnsupportedProxy`、`prettyYaml`、`noFlow`；服务端用现有格式白名单与别名解析并输出规范 id，mihomo 使用 `/sub/<slug>.yaml`，其他格式使用 `/sub/<slug>?target=<规范 id>`，选项按固定顺序追加。访问密钥由服务端 `encodeURIComponent` 后追加，完整链接只在登录态响应返回并写入系统剪贴板，不进入页面 DOM / `title` / `data-*` / console / 前端存储 / 审计日志 / 访问日志；未识别 `target` 返回 400 且不创建或修改隐藏链接。无 body 的旧调用继续返回默认 mihomo 链接，公开 `/sub` 路由、ETag / 304 与访问密钥校验行为不变。
- **AI 模型按请求计费**：AI 模型计费新增「每次请求价格」（元 / 次），与输入、输出、缓存写入、缓存读取四项 token 价格及统一倍率并存，默认 0；API 主入参 `ai.pricing.requestPrice`，兼容 `ai.pricing.request` 与平铺 `ai.requestPrice` / `ai.request`，读回 `ai.pricing.request`，更新未提交时保留旧值、显式空白按 0，非法值返回带字段名的 400。预估费用改为 `((输入 tokens × 输入价格 + 输出 tokens × 输出价格 + 缓存写入 tokens × 缓存写入价格 + 缓存读取 tokens × 缓存读取价格) / 1000000 + 计费请求数 × 每次请求价格) × 倍率`。计费请求只统计 `POST` 且最终 2xx 的 `/v1/messages`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`，排除 `count_tokens`、流式中途错误、499、非 2xx 与 `GET` 信息接口；统计接口返回总计与渠道级 `billableRequests`，未配置价格、未归属渠道与已删除资源的原口径不变。版本 payload、资源复制与操作审计同步包含请求价格，审计标签为「每次请求价格」；历史请求仍按当前价格回算，估算不是账单，公开响应不泄露价格字段。
- **操作日志字段级变更明细**：资源、聚合、代理订阅与通知渠道的创建 / 更新 / 删除 / 启停 / 复制 / 导入 / 恢复 / 同步，以及设置、账号、凭据等配置写操作，统一记录结构化为 `{v:1, summary, snapshot?, changes, content?, truncated, omitted?}` 的安全明细；登录、AI 聊天、体检、通知测试、订阅链接生成等动作仍记录原有状态摘要，详情列展示摘要，整行可点击或用 Enter / Space 打开右侧抽屉，逐字段展示旧值 → 新值、成员增删、密钥状态与正文摘要；旧版 `detailText` 日志继续按原摘要展示。资源更新对比真实旧值与新值，创建 / 删除 / 复制 / 导入 / 恢复 / 同步记录快照与版本号，正文只记字节数、哈希、版本与变更字段；AI Key 只记「已设置 / 已更新 / 已清除」，书源 header 只记键名与是否变化；聚合只记白名单配置与成员数量 / 名称；代理订阅来源只记 host，UA、订阅信息与访问密钥只记状态；通知目标只记协议、host 与 `/****`，请求头 / 签名密钥只记状态；设置记录安全字段旧值，URL 去除 userinfo、查询串与片段，疑似 token 路径段打码；账号只记用户名变化，密码只记「已更新」。明细含密钥、密码、完整 URL、请求头、正文原文时不会写入日志；超过 8000 字符时按安全字段优先级裁剪并保证 JSON 合法，`truncated` / `omitted` 说明裁剪情况。操作日志搜索可直接命中新明细中的安全字段，不新增索引；审计写入失败不影响业务保存。本次无表结构变更、无新增运行时依赖或前端框架。
- **数据和升级**：新增 `resource_versions` 表与索引（`CREATE TABLE IF NOT EXISTS`，幂等），旧库启动自动创建；升级不会为已有资源补齐历史，旧资源第一次保存后从 v1 开始。回滚旧版本时新表保留但不读取，现有公开路径、响应格式、ETag / 304、Last-Modified 与访问密钥行为不变。AI 网关批量报错事件只扩展通知事件白名单与发送记录，不新增表、列或迁移；升级后已有渠道保持原有订阅，不会自动开启新事件，新建渠道默认订阅四个事件。`resources` 表通过幂等 `ALTER TABLE` 新增 `ai_price_request`（`REAL NOT NULL DEFAULT 0`），旧资源请求价格默认 0、计费状态与原有 token 价格不变，不要求重新填写；回滚旧版本时新列保留但不读取，原有 AI 请求、公开链接、历史日志与统计口径不受影响。资源导出只导出当前内容，不包含版本历史；备份 `data/` 时必须同时备份 `secret.key`，否则已加密的版本 payload 无法解密。本次无新增运行时依赖、前端框架或常驻服务。

### 1.26.0（2026-11-05）

- **移动端首页头部压缩**：宽度 ≤1100px 时，资源配置页头部改为「标题 / 操作」单行、说明默认收起，≤720px 再堆叠；说明可用 32 / 40px 的按钮展开，标签、搜索、规则子筛选与新建按钮始终可见，空列表、搜索与展开状态不会出现横向滚动。
- **体检设置弹窗**：订阅体检设置移到「资源配置 → 代理订阅」的弹窗，书源体检设置移到书源体检看板弹窗；设置页不再保留两张体检表单。原有开关、间隔与阈值字段、`/api/settings` 读写行为和自动体检逻辑不变，保存后页面摘要即时刷新。
- **Webhook 签名**：通用 Webhook 可设置 16–256 位签名密钥（随机生成、掩码显示、留空保持、显式清除需确认）。发送时增加 `X-SubDeck-Timestamp`（十进制秒）与 `X-SubDeck-Signature: sha256=<hex>`，签名串为 `<timestamp>.<原始 JSON body>`；重试重新生成时间戳与签名；跨源重定向丢弃签名、时间戳与自定义鉴权头，同源保留；未配置密钥时与 1.25.0 完全一致。飞书与 PushPlus 不使用该签名，签名密钥加密保存且不写入日志。
- **代理订阅独立访问密钥**：单条代理订阅可设置 6–128 位访问密钥。公开 `/sub/<slug>` 与 `/sub/<slug>.yaml` 按 `?token=`、`x-access-token` 或 `x-token` 校验，错误或缺失返回 404，未设置密钥时保持公开；清理密钥后恢复公开。读取接口只返回 `hasAccessToken` 与掩码，不返回明文或完整链接；复制链接改为登录后的接口，首次复制才懒创建独立链接，返回一次性的完整链接（`Cache-Control: no-store`），密钥跟随重命名、删除订阅后失效。普通聚合的访问密钥不受影响。编辑已有访问密钥的订阅时，「启用访问密钥」默认勾选、状态显示「已启用访问密钥」，留空保存保持原密钥；新建或尚未设置密钥的订阅默认关闭，不自动生成密钥。
- **统计与日志五标签**：统计与日志拆为「流量统计 / AI 消耗 / 访问日志 / 操作日志 / 通知记录」，各标签独立加载、空态、错误与重试。流量统计不再重复展示 AI token 区块；AI 消耗按「渠道 + 模型」展示调用数、输入 / 输出 token、计费请求数、失败数、平均首字、流式占比、token 趋势、总预估费用与明细预估费用列，费用含 token 费与请求费并按倍率折算，同模型多渠道路径分行；无法归属渠道的「未记录渠道」不出现在 AI 消耗明细与筛选项中，但调用数、token 总量与趋势仍包含全部 AI 请求，明细合计可能小于总量。访问日志仍保留全部原始记录、渠道筛选（含「未记录渠道 · 模型」）与详情渠道名，归属优先级为 `resource_id` → `resource_slug` → 历史名称。组合超过 12 组时只展示前 12 组并提示总数，已选组合不在前 12 组时仍保留。
- **AI 模型计费与预估费用**：AI 模型资源编辑页新增「计费」区块，可配置输入价格、输出价格、缓存写入价格、缓存读取价格与统一倍率，单位「元 / 百万 tokens」；默认关闭、价格 0、倍率 1，需显式开启「启用计费估算」才视为已配置，开启且四项价格全为 0 视为免费，与「未配置」严格区分；旧资源默认未配置，复制模型会连同计费配置一起复制。AI 消耗按当前模型价格回算预估费用：`(输入 tokens × 输入价格 + 输出 tokens × 输出价格 + 缓存写入 tokens × 缓存写入价格 + 缓存读取 tokens × 缓存读取价格) / 1000000 × 倍率`，缓存 token 取访问日志的缓存明细、缺失按 0；未配置价格的渠道显示「未配置」且不计入总费用，文案标注「按当前价格估算」。价格与倍率只对已登录管理员可见，不出现在 AI 聚合公开信息、`/v1/models`、`/cc/...` 等公开响应；费用只用于展示估算，不写回访问日志。
- **设置页排版与迁移**：设置页改为双列独立卡片，宽卡片自动跨列。移除「订阅体检」「书源体检」「AI 助手」「日志与数据」四张可编辑表单，改为顶部可关闭的迁移提示（`sessionStorage`）：AI 设置迁到 `#/ai`，日志保留迁到 `#/logs` 的「日志设置」弹窗，体检设置迁到订阅页 / 书源体检页。旧链接仍可访问；公开地址、备案信息、订阅引擎、资源格式校验、通知策略与渠道、外观、登录与管理员账号等设置保持不变。
- **数据和升级**：新增 `subscription_access_tokens` 表（`CREATE TABLE IF NOT EXISTS`），保存订阅访问密钥的加密值；`resources` 表通过幂等 `ALTER TABLE` 新增 `ai_price_input`、`ai_price_output`、`ai_price_cache_write`、`ai_price_cache_read`、`ai_multiplier`、`ai_pricing_configured` 六列，旧资源默认价格 0、倍率 1、计费关闭（未配置），不要求重新填写；Webhook 签名密钥继续写入既有通知渠道加密配置列，无破坏性迁移。回滚旧版本时新表与新列保留但不读取，AI 请求、公开链接与历史日志不受影响；如已使用订阅访问密钥，回滚前请确认公开链接的访问方式。升级前建议按下方「数据、备份与恢复」备份整个 `data/`（包含 `data/secret.key`）。

### 1.25.0（2026-11-05）

- **订阅列表与体检看板合并**：资源配置 → 代理订阅现在是一个合并页。顶部紧凑汇总显示总数 / 正常 / 失败 / 流量预警 / 即将到期 / 未体检，可直接点选筛选，并保留最近体检时间、自动体检状态、本地与配置变更计数；下方单列订阅卡片同时显示订阅信息、体检状态、TTFB、HTTP、流量、到期与阈值提示，卡片内可体检、查看详情、编辑、复制订阅链接、启停与删除。详情抽屉保留最近 10 次记录、中位数、阈值与单条体检；体检设置入口跳到现有设置区。旧的 `#/subscriptions/checks` 会归一为 `#/subscriptions` 并滚动到顶部汇总，`#/substore`、`#/collections` 同样兼容；`#/booksources/checks` 不变（以上旧地址兼容均已于 1.29.1 移除）。
- **体检错误分类可持久化**：新增只存白名单底层错误码的 `error_code` 字段（如 `ECONNREFUSED`、`ECONNRESET`、`ETIMEDOUT`、`UND_ERR_CONNECT_TIMEOUT`、`ENOTFOUND`、`CERT_HAS_EXPIRED`、`DEPTH_ZERO_SELF_SIGNED_CERT`），旧记录默认空；不保存原始异常全文、订阅 URL、路径、查询串或 token。页面按 TLS 证书、连接拒绝/重置、连接超时、DNS、HTTP 4xx/5xx、重定向、安全策略、订阅引擎未就绪等类别给出中文静态建议；`HTTP 401/403/404/429` 仍显示原始状态码。未知原因统一显示「失败」，不会显示为正常。
- **体检边界修正**：连接阶段超时与整体 TTFB 超时分开归类（`ETIMEDOUT` / `UND_ERR_CONNECT_TIMEOUT` 归为连接超时，10 秒预算耗尽归为体检超时）；TLS 握手/证书错误优先归为 TLS。未新增重试风暴，仍为单次 GET、手动 5 分钟限频，不全局关闭 TLS 校验、不放宽 SSRF 防护、不自动更换 UA/IP。`errorKind`、`errorLabel`、`httpStatus`、TTFB、历史记录与既有 API 字段保持兼容。
- **数据和升级**：`subscription_checks` 通过幂等 `ALTER TABLE` 增加 `error_code`，旧数据不受影响；回滚旧版本时新列保留但不读取。代理订阅 A/B 的配置和数据不改动，公开链接、通知事件与发送记录不变。

### 1.24.0（2026-11-05）

- **书源可达性体检**：资源配置 → 书源新增「书源体检」视图，对书源合集内每条 `bookSourceUrl`（以及可构造的 `searchUrl`）做受限 GET 探测，给出「通过 / 疑似失效 / 未知」三态、稳定原因码、批次进度与取消、单条复检、批次历史；手动批次 5 分钟限频，单批最多 200 条 / 800 次请求 / 5 分钟，单请求 10 秒、单书源 30 秒，并发 4、同域 1 次/秒。只做网络层判断，不执行书源 JS，不解析搜索 / 目录 / 正文规则，不自动删除或停用书源。
- **网络可达书源订阅**：书源订阅（原有 `book_source` 聚合）新增可选健康过滤 `healthFilter=all|reachable`；`reachable` 只排除最近 30 天内最新结果为「疑似失效」的书源，未知 / 未体检 / 结果过期 / 已停用条目保留。公开路径、JSON 结构、Content-Type、ETag/304 与访问密钥行为保持不变，旧聚合默认 `all`，健康字段不会写入公开响应。
- **书源失效通知**：新增 `book_source_check_failed` 事件，复用飞书 / PushPlus / Webhook 渠道与发送记录；同一事件 24 小时内去重、正文不含完整 URL，通知失败不影响体检。
- **数据和升级**：新增 `book_source_checks`、`book_source_check_runs` 两张 SQLite 表，使用 `CREATE TABLE IF NOT EXISTS` 幂等创建，旧数据不受影响。升级前建议按下方「数据、备份与恢复」备份整个 `data/`；回滚旧版本时新表会被保留但不读取，旧公开链接行为不变。

### 1.23.0（2026-11-05）

- **通知渠道收敛**：通知渠道统一为飞书群机器人、PushPlus 与通用 Webhook 三种；旧版本中已下线的通知类型会显示为「旧类型（已下线）」，可以删除，也可以编辑后转换为上述三种类型之一。
- **发送记录迁移**：发送记录从设置页移到「统计与日志 → 通知记录」，保留 30 天 / 最近 200 条，页面最多展示 100 条；删除渠道不会删除历史记录。
- **升级说明**：本次无数据库 schema 变更、无数据迁移，现有公开链接（`/rules/...`、`/tvbox/...`、`/booksource/...`、`/sub/...`、`/cc/...`）保持不变。升级前建议备份 `data/` 与 `substore-data/`，且备份必须包含 `data/secret.key`，否则已保存的加密配置无法解密。

## 界面预览

P8-R1 起管理端为 React 界面：左侧导航分为资源、聚合、AI 助手、接入与状态、统计与日志、设置；资源与聚合以卡片展示公开路径、启停、类型、密钥与缓存状态，编辑器和弹窗支持深浅色与 390px 移动端。

![资源列表](docs/screenshots/resources.png)

![聚合列表](docs/screenshots/aggregates.png)

![资源编辑器](docs/screenshots/editor.png)

![设置](docs/screenshots/settings.png)

![AI 助手](docs/screenshots/ai.png)

![移动端资源列表（390px）](docs/screenshots/mobile.png)

截图来自自动化临时实例，使用测试对象名，访问密钥与密码均已掩码或未展示。

## 功能

- **多类型资源**：规则（代理规则、书源净化规则、书源目录规则）、TVBox 源、书源合集（Legado / 阅读，单条书源或书源数组）、订阅清单（OPML）、AI 模型、通用文件，分别发布为 `.list` / `.json` / `.xml` / `.txt`；AI 模型只作为网关上游，不单独发布。规则资源在列表里统一归入「规则」，再按三个子类型筛选。
- **AI 模型资源**：每个资源保存一个上游模型的端点配置、接口地址、模型名与加密后的 API Key；一个模型可同时添加 OpenAI Chat Completions、OpenAI Responses、OpenAI Responses Compact、Anthropic Messages 四种内置端点（类型名与 new-api 一致），也可以填写自定义端点类型，最多 16 条。每条端点直接编辑 JSON 配置（`path` 与 `method`），与 new-api 的 Endpoint Type Configuration 一致；自定义类型的协议优先按端点路径判断（`/v1/messages`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`），路径无法判断时再按类型名关键词兜底。鉴权头按端点协议自动选择（Anthropic 用 `x-api-key`，OpenAI 系用 `Authorization: Bearer`），本地 Ollama / LM Studio 可勾选「上游不需要鉴权」。编辑时可测试连接（逐个测试全部端点）；API Key 保存后不回显，只显示“已设置”，可轮换或清除。每张 AI 模型卡片带「可用性」按钮：打开后可查看最近 1 小时的当前可用率与延迟、所选窗口（24 小时 / 7 天 / 30 天）的可用率与首字延迟折线趋势（无请求的时段断线，不按 0 补齐），5xx、429、上游拒绝与流式中途错误计为失败，本地校验错误与客户端断开不计入；统计按资源归属，同名模型的多个资源不会混算。
- **启用 / 停用**：资源列表可直接切换发布状态；停用的资源不对外提供，也不会参与任何聚合，即使之前已在聚合中勾选。聚合卡片同样可以直接切换启用 / 停用，停用后公开链接返回 404，配置本身保留。代理订阅卡片可以单独停用，停用后不参与任何订阅聚合。
- **第三方链接导入与自动更新**：新建规则、TVBox 源、书源合集或通用文件时，可以手写内容，也可以填写第三方订阅 / 配置链接；TVBox 支持明文、2423 加密与 Base64 JSON，代理规则支持逐行文本与 YAML `payload:`，书源净化 / 目录规则支持 Legado 规则数组、单条规则对象或常见包装字段，书源合集支持 Legado 书源数组、单条书源对象或常见包装字段。GitHub 的 `blob` / `raw` 页面链接会自动转换为 `raw.githubusercontent.com` 地址后再导入。来源链接会随资源保存，默认每 6 小时自动拉取一次最新内容，间隔和开关都可以在「资源设置」中修改；也可以随时点击编辑器顶部的「更新来源」立即拉取。
- **资源来源标记**：资源卡片会标出「自定义」或「第三方链接」，自动更新失败时显示「更新失败」及原因。
- **在线编辑**：行号、草稿自动保存、版本冲突保护、导入 / 导出、复制资源、版本历史与一键恢复。常用操作（资源设置、更新来源、创建副本、删除资源）直接放在编辑器操作区，不需要展开二级菜单。
- **代理订阅发布**：保存即生效，支持 ETag / 304 与 CORS；资源、规则聚合和 TVBox 聚合还会返回 Last-Modified，Nikki 定时拉取更省流量。
- **统计与日志**：侧栏独立页面分为「流量统计 / AI 消耗 / 访问日志 / 操作日志 / 通知记录」五个标签，按 24 小时 / 7 天 / 30 天查看公开代理订阅、规则（代理 / 净化 / 目录）、TVBox、书源、通用文件与 AI 网关的请求量、响应流量、失败数和热门目标；AI 请求仍计入流量统计的总请求数，但 token 详情只在「AI 消耗」展示。访问日志可按类型、状态、关键词筛选，AI 网关日志还可按渠道、模型与「只看流式」过滤，记录命中的聚合 / 资源、输出格式、来源 IP 与状态码，不记录查询参数和 token。AI 网关的每条日志（含失败请求与 token 计数）额外记录模型名、上游实际模型、输入 / 输出 token 数、缓存用量、流式标记、首字耗时与失败原因分类，点击日志行可打开详情抽屉查看完整信息；「AI 消耗」标签展示 Token 总量 / 输入（非缓存）/ 输出 / 缓存读取 / 缓存写入五卡、调用数、计费请求数、失败数、token 消耗趋势图、按「渠道 + 模型」明细、总预估费用与明细预估费用列、流式占比与平均首字耗时，预估费用 = `(token 费用 + 计费请求数 × 每次请求价格) × 倍率`，请求列可含失败与 token 计数请求、费用只计成功推理请求，同模型不同渠道分行；无法归属渠道的历史请求不出现在 AI 消耗明细与筛选项，但调用数、token 总量与趋势仍包含它们，访问日志仍保留原始记录与「未记录渠道」筛选；模型可用性则在各 AI 模型卡片的「可用性」按钮中按资源查看。token 消耗趋势图按与上方图表相同的时区分桶，柱高为输入（非缓存）+ 输出 + 缓存读取 + 缓存写入四项之和，悬停和数据表可拆分四项，同样不含 token 计数请求。token 总量口径说明：input_tokens 随上游协议计数——OpenAI 的 prompt_tokens 含缓存命中部分，Anthropic 的 input_tokens 不含 cache_read / cache_creation（缓存量单独记录在日志的 cache 明细中）；统计页展示时 OpenAI 输入已扣除缓存读取，缓存读取 / 写入单列，不重复计入输入；历史记录未采集缓存明细时按 0 展示；token 计数请求（count_tokens）免费且高频，其 token 不计入总量，只计入调用数。后台操作（登录、资源 / 聚合 / 代理订阅 / 通知渠道的增删改与启停、设置变更、账号密码更新、AI 密钥查看与网关调用）写入操作日志；写操作记录字段级安全明细，详情列显示摘要，整行可点击或用 Enter / Space 打开右侧抽屉查看旧值 → 新值、成员增删、正文版本摘要与密钥状态，密码、密钥、完整 URL、请求头与正文原文不会保存，超过 8000 字符按优先级裁剪且保持 JSON 合法，旧版日志仍按原摘要展示。访问日志按请求结束异步批量落库（最多 200 条一个事务，队列有上限），日志写入不阻塞公开请求；统计与日志查询前会先落库保证立即可读，进程退出时也会先写掉队列。访问日志默认保留 90 天，可在「统计与日志 → 日志设置」弹窗调整为 7-365 天（留空恢复默认 90 天）；操作日志保留 365 天，启动与每 6 小时自动清理。「通知记录」按事件标签展示推送结果与失败原因，事件包括来源同步失败、订阅流量 / 到期、书源大面积失效与 AI 网关批量报错。
- **访问密钥**：可为单个资源或聚合开启 token 保护，通过 `?token=` 或 `x-access-token` / `x-token` 请求头校验。代理订阅还可单独设置访问密钥：公开订阅链接按同一套参数校验，读取接口只返回是否存在密钥与掩码；复制链接时先选择客户端格式（mihomo / sing-box / Stash 等，mihomo 为默认），完整链接只在登录后的复制操作中一次性返回并写入剪贴板，不进入页面 DOM / 日志；清除密钥后链接恢复公开。订阅密钥只影响该订阅的独立公开链接，不改动引用它的普通聚合 token。受保护链接统一复制完整 URL（含 `?token=`），复制前二次确认「链接包含访问密钥，请勿公开分享」；已保存明文 token 不回显、不进入 DOM / URL / 存储 / 日志 / 截图，Toast 只提示「已复制」。AI 网关已存密钥区只提供「轮换」「复制」两个独立动作（不再有「轮换并复制」）；聚合编辑器已存密钥提供「复制受保护链接」；订阅因服务端不回显明文 token，只能保存 / 轮换后从一次性面板复制。任何入口拿不到生效 token 时最多 refetch 一次，仍失败就阻止复制并说明原因，绝不静默复制无 token 链接。
- **聚合配置（六种类型）**：
  - **订阅**：直接勾选资源配置里的代理订阅，发布为固定公开链接，支持多种客户端格式透传。
  - **规则**：合并本机同子类型的规则资源。代理规则按 behavior 校验并精确去重，输出一条规则集；书源净化规则与书源目录规则按规则内容去重、重新分配唯一 ID，输出 Legado 可直接导入的 JSON 数组。
  - **TVBox**：勾选本机 TVBox 源，发布为 TVBox 多仓索引（`urls`）；多仓型资源会展开其中的单资源，单配置资源使用自身的公开链接，不合并线路。
  - **书源订阅**：默认自动合并本机全部启用中的书源合集，也可以改为手动勾选指定合集；按 `bookSourceUrl` 去重后合并为纯 JSON 数组，发布为 Legado / 阅读可直接导入的书源订阅。新增合集后自动模式立即生效，无需再编辑订阅。可选健康过滤「全部书源」或「网络可达」；后者只排除最近 30 天内最新结果为疑似失效的书源，未体检 / 未知 / 结果过期仍保留。
  - **AI 模型**：勾选本机多个 AI 模型资源，发布固定 AI 网关（Anthropic Messages + OpenAI Chat Completions + OpenAI Responses 直通）；支持权重与首个生效策略、逐个模型设置权重、故障转移、上游冷却、SSE 流式、工具调用与 `/v1/models`、`count_tokens`。可为聚合或模型配置日 / 月预算与软 / 硬限额，可为每个模型配置最多 10 个上游 key（轮换 / 首个生效与冷却）；全部默认关闭，未配置时与 1.29.1 完全一致。
  - **整包配置**：把代理订阅、规则集、策略组与白名单设置组合成完整 mihomo / Nikki YAML，发布为 `/profile/<slug>.yaml`，强制访问密钥；支持预览、复制、下载、版本历史与一键恢复。既有规则 / 订阅公开链接不受影响。
- **Claude Code / CC Switch 接入**：把客户端 Base URL 指向 `/cc/<slug>`，访问密钥填聚合 token；上游切换完全由 Sub-Deck 完成，客户端无需感知。
- **AI 助手**：兼容 OpenAI Chat Completions 协议，支持 DeepSeek、OpenAI、Moonshot、中转站等；可通过工具抓取网页、探测采集接口、读取和校验已有配置，并诊断资源、聚合、TVBox 站点、规则、AI 端点和访问日志；写入操作先生成提案，确认后才保存。AI 助手使用「AI 助手 → AI 设置」弹窗中单独保存的对话接口，与资源配置里的 AI 模型互不影响。AI 助手不走 MCP transport/client，也不持有 MCP Token；它与内置 MCP 仅共用工具注册表 / 执行器，功能等价但不走 MCP（详见 [`docs/ai-assistant-mcp.md`](docs/ai-assistant-mcp.md)）。
- **代理订阅**：在「资源配置 → 代理订阅」中直接管理单条代理订阅，支持远程 URL、本地内容、来源合并、请求 UA、标签、缓存与流量开关。聚合配置可以直接引用这些代理订阅，成员变化后公开链接保持不变。转换使用容器内的官方 Sub-Store 后端，不再运行独立的 Sub-Store 容器或前端。
- **书源体检**：资源配置 → 书源合集与体检在同一个页面；顶部汇总条和每张合集卡片显示体检结论，点「体检详情」在宽弹窗内查看单条书源明细，历史与设置也在同一弹窗内切换，并可按当前筛选导出 CSV（只含 host 与网络层结果，需人工确认后再清理）。对启用中的书源合集做网络层体检。L1 探测 `bookSourceUrl`，L2 在 `searchUrl` 可构造时把 `{{key}}` 替换为「测试」、`{{page}}` 替换为 1 后再探测；只发送显式 UA（取书源 `header` 中合法的 `User-Agent`，否则使用 `Sub-Deck-HealthCheck/1.0`），不发送 Cookie / Authorization / Referer，不执行 `@js` / `<js>`。通过只代表站点与搜索地址返回了非空 2xx 内容，不代表内容可用。默认关闭自动体检，可在书源体检看板的设置弹窗中选择 24 / 72 / 168 小时；手动批次和单条复检均 5 分钟限频，同一时间只允许一个批次。看板支持状态 / 合集筛选、每页 50 条、详情抽屉、最近 10 次历史、进度与取消；取消 / 超时未开始的条目不写入结果，不会覆盖上一次结论。
- **订阅体检**：代理订阅页把订阅列表与体检看板合并为一个页面。顶部汇总可按正常 / 失败 / 流量预警 / 即将到期 / 未体检筛选，下方 3 / 2 / 1 列紧凑卡片直接显示体检结论、host、TTFB / HTTP、流量、到期与阈值提示，并可单条体检、打开详情抽屉查看最近 10 次 / 完整建议 / 编辑 / 删除 / 复制订阅链接；启停在卡面完成。体检对远程订阅做只读探测：GET 首个地址，收到响应头即取消正文，记录 HTTP 状态、TTFB、最近 10 次中位数与 `subscription-userinfo` 中的流量 / 到期信息，不下载订阅内容，也不检测节点是否可用。默认每 6 小时自动体检一次（可关闭，可选 6 / 12 / 24 小时，入口在代理订阅页的体检设置弹窗），手动与全部体检有 5 分钟限频，全部体检后台并发 3、总预算 90 秒，未完成的项不会记为失败。流量已用 ≥ 80% 或剩余 ≤ 7 天（两项阈值均可调）时标出，并可推送通知；订阅地址或 UA 变更后旧结果标记「配置已变更」，不参与阈值判断。失败按 DNS、TLS 证书、连接拒绝/重置、连接超时、体检超时、HTTP 4xx/5xx、重定向、安全策略等类别给出中文建议，并持久化白名单底层错误码（如 `ECONNREFUSED`、`UND_ERR_CONNECT_TIMEOUT`、`CERT_HAS_EXPIRED`）；不保存原始异常全文或 token。UA 仍按代理订阅自身的 UA 字段使用，没有「忽略证书错误」开关；不自动更换 UA/IP，不新增自动重试。只保存 host、状态、TTFB、流量字段与配置摘要，不保存完整订阅 URL。历史保留最近 100 条 / 90 天；删除订阅会清理体检记录，重命名会迁移历史。
- **TVBox / 直播源体检与 EPG / 台标模板**：资源配置 → TVBox 筛选项顶部提供体检面板，可手动体检 TVBox 源与 M3U / TXT 直播列表，记录可用性、失败类别、HTTP 状态与耗时；支持进度、取消、详情筛选与历史。自动体检与频道抽检默认关闭；单次最多 50 个资源、5 分钟预算、并发 4、同域 1 次/秒、单请求 10 秒 / 2 MB / 5 跳。TVBox 资源可设置 EPG 与台标 URL 模板（支持 `{name}` / `{id}` / `{date}`），只补全空的 `epg` / `logo`；未配置模板时公开 JSON 与 1.29.1 逐字节一致。不代理视频流，不自动删除失效源，多仓索引不应用模板。
- **规则多生态输出**：代理规则资源与规则聚合在原有 `/rules/proxy/<slug>.list` 之外，新增 `/rules/proxy/<slug>.sing-box.json` 与 `/rules/proxy/<slug>.adguard.txt`；登录态「更多格式」弹窗提供 mihomo / sing-box / AdGuard 预览、转换与跳过统计、复制与下载。旧格式、路径、ETag 与访问密钥行为不变；无法等价转换的规则显式跳过并给出原因。
- **接入与状态**：侧栏「接入与状态」页面包含两个 tab：家庭服务（服务入口、只读探测、历史、公开状态页）与客户端接入（按 UA 家族统计 7 / 30 天客户端状态，并从资源 / 聚合卡打开接入向导复制步骤与片段）。家庭服务 URL 整体加密，列表与公开状态页不返回 URL、IP、UA 或密钥；公开状态页默认关闭且强制 token。1.32.0 起 MCP 服务器与 MCP 聚合分别移入「资源配置 → MCP」和「聚合配置 → MCP 聚合」。
- **通知渠道**：支持飞书群机器人、PushPlus、通用 Webhook、ntfy、Bark 与 Gotify，最多 10 个渠道，可分别订阅「来源同步失败」「订阅流量 / 到期」「书源大面积失效」与「AI 网关批量报错」事件、单独启停并发送测试通知（保存前也可测试草稿）。飞书群机器人固定使用 `https://open.feishu.cn/open-apis/bot/v2/hook/<token>`，机器人安全设置选「自定义关键词」并填写 `Sub-Deck`（飞书机器人不使用 Webhook 签名）；PushPlus 只需 token，需完成实名认证。通用 Webhook 可选配置 16–256 位签名密钥：发送时带 `X-SubDeck-Timestamp`（十进制秒）与 `X-SubDeck-Signature: sha256=<hex>`，签名内容为 `<timestamp>.<原始 JSON body>`，接收端可据此重算并拒绝被篡改或重放的请求；重试会生成新的时间戳与签名，未配置密钥时不发送这两个头。配置中的飞书 Webhook 地址、PushPlus token、Webhook URL 与鉴权头值整体 AES-256-GCM 加密，接口与页面只返回固定掩码（`https://open.feishu.cn/****`、`https://www.pushplus.plus/****`、`协议 + host/****`）；编辑时密钥留空表示保持不变，也可显式清除。默认阻止本机、RFC1918 内网与 link-local 地址，只有 Webhook 可显式开启「允许内网/本机」；飞书与 PushPlus 固定官方 host 并强制阻断内网，每次重定向都会重新校验，Webhook 跨源重定向会丢弃自定义鉴权头、签名与时间戳，同源重定向保留。发送异步排队，不阻塞来源同步和订阅体检；单次最长 10 秒、响应体最多读取 64 KB，可重试错误最多尝试 3 次（间隔 1s / 4s），业务错误码不重试（PushPlus 500 除外），10 分钟内同渠道同事件去重，同一资源 24 小时内只提醒一次；AI 网关批量报错另按「聚合 + 模型」10 分钟窗口 ≥5 次触发，成功不清零，事件级 30 分钟内最多一条，且已有渠道需手动勾选该事件。发送记录已移至「统计与日志 → 通知记录」，保留 30 天 / 最近 200 条，页面最多展示 100 条；删除渠道不删除历史记录。旧版本已下线的通知类型会显示为「旧类型（已下线）」，可删除或编辑转换为新类型。
- **精致界面**：自动 / 浅色 / 深色三态主题（内部值 `auto` / `light` / `dark`，默认 `auto`，存储键 `subdeck:theme`；深色为石墨黑 + 铜色，浅色为钢蓝冷雾，支持 `prefers-reduced-motion` 动效降级）、响应式布局，手机浏览器也能编辑；设置页为双列独立卡片、窄屏自动单列，资源配置首页头部在窄屏自动压缩并保留标签 / 搜索 / 新建操作；左上角品牌旁显示当前版本号；主题切换、退出登录与订阅引擎状态都收在设置页。页面底部常驻固定高度的备案栏，可在「设置 → 备案信息」填写 ICP 备案号与公安备案号：ICP 备案号链接到工信部备案系统，公安备案号带盾牌图标并链接到全国互联网安全管理服务平台；两者留空时只保留占位高度，登录页与初始化页也会同步展示。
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
| `sub-deck` | Sub-Deck：登录保护、工作台、代理订阅、公开资源与聚合 | `8787` |

首次构建会从 GitHub 下载固定版本的 Sub-Store 转换核心并校验 SHA-256，不需要克隆前端仓库或安装 npm 依赖。首次启动不会生成随机密码：浏览器访问 `http://服务器IP:8787` 会显示初始化页面，由您自行设置管理员账号和密码。设置完成后登录进入工作台，侧栏有「资源配置」「聚合配置」「AI 助手」「接入与状态」「统计与日志」「设置」六个入口：规则、TVBox、书源、订阅清单、AI 模型、通用文件和代理订阅都在「资源配置」页面的标签中维护，「聚合配置」用于直接勾选这些代理订阅、资源或模型并发布固定链接（MCP 聚合也在其中），「接入与状态」用于管理家庭服务与客户端接入向导；MCP 服务在「资源配置 → MCP」页签维护。管理员账号和密码都可以在「设置 → 管理员账号与密码」中修改。转换核心在容器内启动需要几秒钟，可以在「设置 → 订阅引擎」查看当前状态；若显示未就绪，稍等片刻后重新检查即可。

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

需要 Node.js **26.13.0 或更高版本**（使用了内置 `node:sqlite`）。

```bash
npm start
```

访问 `http://localhost:8787`，首次打开会进入初始化页面，设置管理员账号和密码后即可登录工作台。

开发时可使用 `npm run dev`，修改后端代码后自动重启；前端开发使用 `npm run dev:web`（Vite 开发服务器，代理 `/deck/api` 到本地后端）。运行自动化测试：

```bash
npm test          # 后端：Node 内置测试，使用临时 DATA_DIR
npm run test:web  # 前端：Vitest + React Testing Library
npm run e2e       # 端到端：Playwright 真实 Chromium，自动构建前端并使用临时 DATA_DIR/端口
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

未提供 bundle 且未配置外部引擎时，规则、TVBox、资源导入、AI 助手与 AI 网关仍可用，但代理订阅与订阅聚合会提示引擎未启动。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 单一入口端口（登录页、工作台与代理订阅管理共用） |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | 项目下的 `data/` | 数据目录（Docker 中为 `/data`） |
| `ADMIN_PASSWORD` | 空 | 设置后每次启动同步管理员密码；为空则沿用数据库中的密码 |
| `SUBSTORE_EMBEDDED` | `true` | 是否在容器内启动 Sub-Store 转换核心；设为 `false` 时使用 `SUBSTORE_API_URL` |
| `SUBSTORE_EMBED_PORT` | `3100` | 内置转换核心的回环端口，只监听 `127.0.0.1` |
| `SUBSTORE_BUNDLE_PATH` | `substore/sub-store.bundle.cjs` | 转换核心文件路径 |
| `SUBSTORE_DATA_DIR` | `<DATA_DIR>/substore` | 订阅引擎数据目录 |
| `SUBSTORE_EMBEDDED_VERBOSE` | 空 | 设为 `1` 时把转换核心日志输出到容器日志 |
| `SUBSTORE_API_URL` | 空 | 外部 Sub-Store 后端地址；仅在关闭内置引擎时使用 |
| `AI_THINKING_MODE` | `off` | Anthropic 上游未显式收到 `thinking` 时按 `max_tokens` 阈值补 `disabled`；设为 `passthrough` 完全不注入，保留上游默认行为。只对 thinking 策略为「跟随全局阈值」（`auto`，默认）的模型资源生效；设置页的「紧急覆盖」、单个资源的策略与设置页保存的模式优先级更高（设置页留空时才回落到本 env） |
| `AI_THINKING_MIN_MAX_TOKENS` | `1024` | `max_tokens` 达到该值且不是强制工具选择时不注入 `thinking`；设为 `0` 表示两条路径都从不注入（等价于 `passthrough` 的效果），非法值回落默认。同样只作用于 `auto` 策略的资源；设置页保存的阈值优先于本 env |
| `SUB_DECK_HOLIDAY_SCHEDULER` | 空（启用） | 设为 `0` 时关闭节假日远程定时刷新（启动后首次检查与 60 秒 tick 均不执行）；设置页手动刷新仍可用，求值继续使用已有缓存 / 内置表。`npm test` 默认设置该值为 `0`。D8 的预算执行开关不是环境变量，位于「设置 → AI 计费 → AI 预算执行」，默认开启 |
| `TRUST_PROXY` | 空 | 可信反向代理（逗号分隔的 IP、CIDR 或主机名，如 `nginx,iStoreOS.lan`）。默认不信任 `X-Forwarded-For`；主机名会定期重新解析 |
| `PROXY_SOCKET` | 空 | 反向代理专用 Unix socket 路径。只有该 socket 上的连接才解析 `X-Forwarded-For`；TCP 直连（包括 nginx 自身）一律记录 socket 对端地址 |
| `PROXY_SECRET` | 空 | 反向代理共享密钥。请求头 `X-Subdeck-Proxy-Token` 与之匹配时才解析 `X-Forwarded-For`；适合 nginx 与 Sub-Deck 不共享目录的部署。密钥不会写入日志，也不会转发给 AI 上游 |
| `COOKIE_DOMAIN` | 空 | 跨子域名共享登录 Cookie 时设置，如 `.example.com` |
| `TZ` | 系统时区 | 容器时区，Compose 默认 `Asia/Shanghai` |

修改对外端口时，编辑 `.env` 中的 `PORT` 即可；Compose 会同步调整容器监听与端口映射。

内置引擎依赖镜像内的 `substore/sub-store.bundle.cjs`。如果该文件缺失或启动失败，代理订阅与订阅聚合会提示引擎未就绪；规则、TVBox、资源导入、AI 助手与 AI 网关不受影响。

## 使用指南

### 1. 资源列表与启用 / 停用

资源列表按「全部 / 规则 / TVBox / 书源 / 订阅清单 / AI 模型 / 代理订阅 / 通用 / MCP」分标签；切到「规则」后，下方还可以按「全部规则 / 代理规则 / 书源净化规则 / 书源目录规则」筛选子类型。「全部」会混合展示所有资源与代理订阅，但不包含 MCP；右上角可以直接搜索名称、备注或订阅标签。切到「MCP」后展示内置 subdeck 与外部 MCP 卡片：内置项固定置顶、不可删除/改名/改 slug/改传输，直连固定开启，可启停并管理工具 / Token / 导出；外部项可新建、编辑、启停、开启直连、检查健康、配置工具、管理 Token、导出与删除。

每张卡片底部的状态按钮可以切换启用状态：

- **已发布**：资源可以公开访问，也会参与已勾选它的聚合。
- **已停用**：公开链接返回 404；即使之前已在聚合中勾选，聚合也会跳过它。代理规则聚合会在输出头部注明跳过原因，书源订阅与 Legado 规则聚合会在响应头或预览中提示。

停用不会删除内容，重新启用后立即恢复原链接。

卡片底部会标出内容来源：「自定义」表示在本机手写，「第三方链接」表示从外部地址导入。开启自动更新时会显示检查频率，最近一次同步失败则显示「更新失败」及原因。

### 2. 新建资源与第三方链接

在资源列表点击「新建资源」，选择类型：

- **规则**：先选择子类型，创建后不可变更。
  - **代理规则**：Nikki / mihomo rule-provider，每行一条规则，`#` 开头为注释。公开地址为 `/rules/proxy/<slug>.list`。
  - **书源净化规则**：Legado `ReplaceRule` JSON，用于书源正文替换净化。可以粘贴单条规则或规则数组，必填 `pattern`；缺少名称、内容重复会在保存时提示，ID 会自动补齐并保证唯一。公开地址为 `/rules/replacerule/<slug>.json`。
  - **书源目录规则**：Legado `TxtTocRule` JSON，用于识别本地 TXT 的章节。可以粘贴单条规则或规则数组，必填 `rule`（新版 Legado 使用 `chapterRule`，导入时两者都接受）；`volumeRule` 会原样保留。公开地址为 `/rules/tocrule/<slug>.json`。
- **TVBox 源**：单仓完整 JSON 对象，或 `{"urls":[...]}` 多仓索引。单仓保存时会校验 `sites` / `lives` 结构；多仓索引会校验并规范化每个子项的 `name` / `url`，聚合时展开为多仓输出。
- **书源合集**：Legado / 阅读 3.x 书源 JSON。可以粘贴单条书源对象或书源数组，保存时统一整理为标准 JSON 数组；单条书源就是只有 1 条的书源合集，多个书源就是书源合集。每条书源必须有 `bookSourceUrl`，重复地址会按首次出现去重，缺少 `bookSourceUrl` 会拒绝保存并指出第几条。公开地址为 `/booksource/<slug>.json`，复制按钮会同时给出书源地址、`legado://import/bookSource?src=...` 与旧版 `yuedu://` 导入链接。Sub-Deck 只解析和合并 JSON，不会执行书源里的任何 JS 规则。
- **AI 模型**：单模型上游，选择或填写端点类型、填写 JSON 端点配置、模型名、接口地址与 API Key；创建后可进入专用编辑器添加更多端点（四个内置类型可同时存在，也可追加自定义类型）、测试连接并修改。鉴权头由端点协议自动决定，本地模型可勾选「上游不需要鉴权」。
- **通用文件**：任意文本，例如覆写片段、说明文件。
- **代理订阅**：远程订阅 URL 或本地节点内容，由内置订阅引擎管理；选择后点击「下一步」进入代理订阅编辑器，填写地址、UA、标签和缓存选项。

新建时只需要填写名称，公开链接由后端自动生成，规则为 `<前缀>-<8位小写 base36>`（例如 `rules-7k2m9q1x`、`cc-3f8n2vqa`）。链接创建后保持固定，改名不改链接；仅 P8-R3 一次性全量重随机迁移会改变既有链接，之后仍保持固定。界面无需填写或维护链接路径。

- **前缀**：规则 `rules` / `rules-replace` / `rules-toc`、TVBox 源 `tvbox`、书源合集 `booksrc`、订阅清单 `opml`、通用文件 `raw`、AI 模型 `ai`；订阅聚合 `sub`、规则聚合沿用规则前缀、TVBox 聚合 `tvbox-agg`、书源聚合 `booksrc-agg`、整包配置 `profile`、AI 网关聚合 `cc`；隐藏单订阅链接使用 `sub`。
- **冲突**：随机候选在资源 / 聚合共享命名空间内查重，有限次重试后仍冲突返回 409 `SLUG_COLLISION_EXHAUSTED`；显式通过 API 提交 slug 仍按提交值校验，冲突直接 409，不再追加 `-2…-999`。资源 / 聚合前端不提供 slug 输入，新建弹窗只展示前缀模式与「创建后生成」。
- **既有对象**：P8-R3 一次性全量重随机迁移会把所有既有 slug 与公开链接改写为 `<前缀>-<8位小写 base36>`；旧链接全部 404，不做 301/302、别名或任何兼容。迁移只改 slug 与必要派生数据，不改对象 ID、关联关系与 Token 凭据。命令默认 `--dry-run`，另有 `--report`、`--apply`、`--recover`、`--force-rerandom`，详见[既有 slug 全量重随机迁移](#既有-slug-全量重随机迁移p8-r3)。
- **MCP / 家庭状态页**：既有 MCP server、聚合、成员与状态页 slug 在本轮迁移中同样按 `<前缀>-<8位小写 base36>` 重写；MCP 成员 slug 仍进入工具名前缀 `<成员slug>__<工具名>`。新建对象的生成规则不在本轮迁移范围。
- **关联方式**：聚合的资源成员继续按数据库自增数值 id 关联（`ruleIds` / `modelIds` / `resourceIds` / `customResourceIds`），公开 slug 与成员选择无关；Sub-Store 订阅继续按名称关联，改名后需重新选择。

新建弹窗中的「第三方链接」字段适用于规则、TVBox 源、书源合集和通用文件：

- **留空**：创建后进入编辑器手动编写，使用该子类型的空白模板。
- **填写链接**：创建时由服务端拉取链接内容，直接以该内容创建资源（默认已发布），随后进入编辑器。

导入行为按资源类型区分：

| 资源类型 | 支持的链接内容 |
| --- | --- |
| 代理规则 | 逐行规则文本，或 rule-provider 的 YAML `payload:` / `rules:` 列表、纯 `- value` 列表（导入与保存时都会自动转换为逐行内容） |
| 书源净化规则 | Legado `ReplaceRule` JSON 数组、单条规则对象，或 `replaceRules` / `replaceRule` / `rules` / `data` / `items` 包装的数组；按规则内容去重并补齐唯一 ID |
| 书源目录规则 | Legado `TxtTocRule` JSON 数组、单条规则对象，或 `txtTocRules` / `txtTocRule` / `tocRules` / `rules` / `data` / `items` 包装的数组；章节表达式兼容旧版 `rule` 与新版 `chapterRule`，`volumeRule` 原样保留；按章节表达式去重并补齐唯一 ID |
| TVBox 源 | 单仓明文 JSON、2423 AES 加密、Base64 JSON，或 `{"urls":[...]}` 多仓索引；导入后统一保存为标准 JSON，字符串内未转义的换行、制表符等控制字符会自动转义，多仓中的相对子地址按最终响应地址解析 |
| 书源合集 | Legado 书源 JSON 数组、单条书源对象，或 `bookSources` / `sources` / `data` / `items` 包装的数组；导入时校验 `bookSourceUrl` 并按首次出现去重；GitHub `blob` / `raw` 页面链接会自动转换为 raw 地址，返回网页而不是 JSON 时拒绝导入 |
| 通用文件 | UTF-8 文本；如果返回的是网页会拒绝导入 |

来源链接会保存在资源设置中。编辑器顶部的「更新来源」可以立即重新拉取：内容只写入编辑器，仍需点击「保存」才会发布；未保存的修改会被替换，操作前会二次确认。

资源默认开启定时更新：后台每 6 小时检查一次来源，内容有变化时直接更新已发布内容；已检查但内容没变不会产生新版本。检查间隔可在「资源设置」中修改（最短 5 分钟，最长 30 天），也可以关闭自动更新。同步失败时保留旧内容，卡片显示「更新失败」及原因；如果同步期间手动保存了资源，以手动内容为准，本轮同步跳过。

安全限制：导入接口需要登录；只允许 http / https；每次重定向都会重新校验目标地址，阻止本机与内网地址；跨源重定向会丢弃自定义请求头；单个链接最大 10 MB，拉取超时 25 秒。

保存、导入和自动同步都会按资源类型重新归一化并校验内容。会破坏公开文件或导入的结构问题会拒绝保存；内容语义、兼容性或质量问题会以警告提示，不影响保存。各类型的完整校验项见[资源格式校验](#7-资源格式校验)。

编辑器支持 `Ctrl / Cmd + S` 保存、`Tab` 插入缩进、草稿自动恢复。保存后卡片上的公开链接立即生效。

资源的名称、发布开关、访问密钥、第三方链接与自动更新等，在编辑器头部的「设置」中修改。**公开链接在创建时自动生成，之后保持不变（仅 P8-R3 一次性全量重随机迁移除外）**，避免客户端地址失效。

### 3. 规则

规则资源分为三个子类型，在新建时选择，创建后不可变更。三者都归在资源列表的「规则」标签下，可以通过子类型筛选，也可以参加同子类型的规则聚合。

#### 3.1 代理规则

在代理规则编辑器中点击「配置片段」，会生成类似下面的 `rule-providers` 片段：

```yaml
rule-providers:
  private_proxy_rules:
    type: http
    behavior: classical
    format: text
    url: "https://subdeck.example.com/rules/proxy/private_proxy_rules.list"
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
- 通过第三方链接导入或直接粘贴的 YAML `payload:` / `rules:` 会转换成逐行内容，避免公开输出时重复嵌套；`format` 只控制对外发布的格式。
- 保存时会检查规则结构、规则类型、payload、策略与重复行，但只做静态校验，不会执行规则或访问网络。

#### 3.2 书源净化规则

书源净化规则对应 Legado / 阅读的 `ReplaceRule`，用于在阅读正文时做正则替换。资源内容可以是规则数组，也可以是单条规则对象；保存时会统一整理为 JSON 数组。主要字段：

| 字段 | 说明 |
| --- | --- |
| `pattern` | 必填，匹配表达式；也兼容旧字段名 `regex` |
| `replacement` | 替换内容，可以为空字符串 |
| `scope` | 生效范围，例如正文、标题 |
| `scopeTitle` / `scopeContent` | 是否作用于标题 / 正文，默认分别为 `false` / `true` |
| `excludeScope` | 排除范围 |
| `isEnabled` | 是否启用，默认 `true` |
| `isRegex` | 是否按正则处理，默认 `true` |
| `timeoutMillisecond` | 单条规则超时，限制在 0–60000 毫秒 |
| `order` | 排序值，兼容旧字段 `sortOrder` / `serialNumber` |

公开地址为 `/rules/replacerule/<slug>.json`，返回纯 JSON 数组。复制按钮会同时给出订阅地址和 Legado 一键导入链接：

```
legado://import/replaceRule?src=<URL 编码后的订阅地址>
```

保存和导入时按「表达式 + 替换内容 + 生效范围 + 正则开关」去重，保留第一次出现的规则；缺少或重复的 ID 会自动分配到 `9000000000000` 起始的保留段，避免 Legado 导入时互相覆盖。正则以未转义的 `|` 结尾会被拒绝，因为 Legado 会将其判定为无效规则。Sub-Deck 只校验和合并 JSON，不执行规则本身。

#### 3.3 书源目录规则

书源目录规则对应 Legado / 阅读的 `TxtTocRule`，用于识别本地 TXT 的章节标题。资源内容同样可以是规则数组或单条规则对象，主要字段：

| 字段 | 说明 |
| --- | --- |
| `rule` | 必填，章节匹配表达式；新版 Legado 的 `chapterRule` 等价，导入时两者都接受，输出统一写为 `rule` |
| `volumeRule` | 卷匹配表达式，新版 Legado 使用；可留空，旧版 Legado 会忽略该字段 |
| `name` | 规则名称 |
| `example` | 示例章节名 |
| `serialNumber` | 排序值，默认 `-1` |
| `enable` | 是否启用，默认 `true`，兼容 `isEnabled` |

公开地址为 `/rules/tocrule/<slug>.json`，返回纯 JSON 数组。复制按钮会同时给出订阅地址和 Legado 一键导入链接：

```
legado://import/txtTocRule?src=<URL 编码后的订阅地址>
```

保存和导入时按 `rule` + `volumeRule` 去重；ID 处理方式与书源净化规则相同。新版 Legado 的纯卷规则（`chapterRule` 为空、`volumeRule` 非空）会保留；两者都为空的停用占位符会在导入时跳过并给出提示。

#### 3.4 访问密钥

**访问密钥**：开启后，公开链接需要附加 `?token=xxx`：

```yaml
    url: "https://subdeck.example.com/rules/proxy/private_proxy_rules.list?token=xxxxxxxx"
```

也可以使用请求头，避免 token 出现在访问日志中：

```yaml
    url: "https://subdeck.example.com/rules/proxy/private_proxy_rules.list"
    header:
      X-Access-Token: "xxxxxxxx"
```

在「资源设置」中可一键生成随机 token。三个规则子类型都使用同一套访问密钥校验。

代理规则除了原有的 `/rules/proxy/<slug>.list`（text / YAML）外，还在同一路径下提供两种附加输出：`/rules/proxy/<slug>.sing-box.json`（sing-box / SFA 规则集）与 `/rules/proxy/<slug>.adguard.txt`（AdGuard DNS 过滤器）。两者都沿用原访问密钥、ETag / 304 与 CORS；登录后可在编辑器「更多格式」中预览转换结果、跳过项与原因。书源净化规则、书源目录规则与旧 `.list` 输出不受影响。

#### 3.5 订阅清单（OPML）

「订阅清单」是 1.30.0 新增的资源类型，用于维护 RSS / 播客订阅源并发布为 OPML 2.0：

- 结构化编辑标题、feed 名称、`xmlUrl`、可选 `htmlUrl` 与分类；支持排序、字段级校验与按 `xmlUrl` 去重。
- 公开地址为 `/opml/<slug>.xml`，可选访问密钥，支持 ETag / 304、HEAD 与 CORS；停用后 404。
- 标题 1–100 字符、最多 500 个 feed、分类最多 50 字符；新建允许空清单，已有清单保存为空会被 400 拒绝。
- 只保存与发布清单，不抓取正文、不代理音频、不做每日摘要。
- 资源创建 / 保存 / 恢复均纳入版本历史；回滚旧版本时内容保留但旧代码不识别该类型。

### 4. 聚合配置

聚合配置与资源是两个独立概念：资源保存具体内容，聚合把多个来源组合成一个固定公开地址。创建聚合时先在「新建聚合」中选择类型：六种通用聚合类型创建后不可变更，避免公开路径与客户端配置发生意外变化；MCP 聚合也在同一列表与类型选择器中就地创建，与通用聚合共用 `#/aggregates` 网格、筛选、统计与搜索，详情使用独立的成员编辑器 `#/aggregates/mcp/<id>`，返回 `#/aggregates?kind=mcp`，成员数据仍走 MCP 专用 API，不进入 `/api/aggregates`。

通用设置：

- **名称**：创建时只需填写名称，公开链接自动生成并保持不变（仅 P8-R3 一次性全量重随机迁移除外）。
- **访问密钥**：开启后公开链接需要 `?token=` 或 `X-Access-Token`。AI 聚合与整包配置强制启用访问密钥，创建时会自动生成。
- **发布开关**：关闭后公开链接返回 404。
- **快捷启停**：聚合列表卡片左下角可以直接切换「已发布 / 已停用」，无需进入编辑弹窗。
- **公开链接冲突**：规则聚合与规则资源共用 `/rules/` 前缀，并按子类型分开——代理规则使用 `/rules/proxy/`，书源净化规则使用 `/rules/replacerule/`，书源目录规则使用 `/rules/tocrule/`；TVBox 聚合与 TVBox 源共用 `/tvbox/` 前缀，书源订阅与书源合集共用 `/booksource/` 前缀；同一路径不允许同时存在。

#### 4.1 订阅聚合

直接勾选资源配置里的代理订阅，发布为固定公开链接：

```
https://subdeck.example.com/sub/<slug>.yaml
```

默认输出 mihomo 格式，内容由内置转换核心直接生成并透传，Sub-Deck 不注入代理组或规则。需要其他客户端格式时，在链接后追加 `?target=`：

```
https://subdeck.example.com/sub/<slug>?target=Stash
https://subdeck.example.com/sub/<slug>?target=ClashMeta
https://subdeck.example.com/sub/<slug>?target=Egern
```

支持 Sub-Store 当前全部 13 种目标格式：Plain JSON（`JSON`）、Stash、Clash.Meta / mihomo（`ClashMeta`）、Surfboard、Surge、SurgeMac、Loon、Egern、Shadowrocket、QX（`QuantumultX`）、sing-box、V2Ray、V2Ray URI（`URI`）；另外提供「通用订阅」使用 Sub-Store 默认输出。所有格式都会出现在「预览/复制订阅」面板中，并可勾选 `includeUnsupportedProxy`、`prettyYaml`、`noFlow` 参数。未识别的 `target` 返回 400。内容实时由转换核心生成，因此引擎暂时不可用时公开链接会返回 502。

注意：

- 代理订阅在 Sub-Deck 的「资源配置 → 代理订阅」标签中维护，聚合配置直接勾选这些代理订阅，不需要打开额外的 Sub-Store 界面，也不需要先创建中间层。
- 订阅聚合只负责发布所选代理订阅；需要合并本机规则集时，请单独创建「规则」聚合，或直接在客户端中分别引用。
- 修改聚合所选成员并保存后立即生效；客户端继续使用同一个公开链接。

#### 4.2 规则聚合

规则聚合把本机多条同子类型的规则资源合并成一条规则集。创建时先选择子类型（代理规则 / 书源净化规则 / 书源目录规则），创建后不可变更；成员列表只显示该子类型的资源。

**代理规则聚合**

把本机多条代理规则资源合并成一条规则集，发布为：

```
https://subdeck.example.com/rules/proxy/<slug>.list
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

公开响应会带上 `X-SubDeck-Mode: rules-aggregate`、`X-SubDeck-Rule-Type: proxy`、规则数与跳过数，支持 ETag / 304、Last-Modified 与访问密钥。

**书源净化规则聚合**

把本机多条书源净化规则合并为 Legado 可直接导入的 JSON 数组，发布为：

```
https://subdeck.example.com/rules/replacerule/<slug>.json
```

**书源目录规则聚合**

把本机多条书源目录规则合并为 Legado 可直接导入的 JSON 数组，发布为：

```
https://subdeck.example.com/rules/tocrule/<slug>.json
```

两种 Legado 规则聚合的生成规则相同：

- 只合并同子类型、启用中的资源；类型不一致、已停用或内容损坏的资源会跳过并提示。
- 资源之间按规则内容去重，保留第一次出现的规则；输出前重新分配唯一 ID。
- 至少需要一条可用规则，否则公开链接返回 502。
- 输出为纯 JSON 数组，不带注释或包装字段；复制按钮会同时给出订阅地址和对应的 `legado://import/...` 一键导入链接。
- 公开响应会带上 `X-SubDeck-Mode: replace-rules-aggregate` 或 `toc-rules-aggregate`、`X-SubDeck-Rule-Type`、规则数与跳过数，支持 ETag / 304、Last-Modified 与访问密钥。

#### 4.3 TVBox 聚合

TVBox 聚合勾选「资源配置」中的 TVBox 源，发布为 TVBox 多仓索引：

```
https://subdeck.example.com/tvbox/<slug>.json
```

输出固定为 `{"urls":[...]}`。影视仓、FongMi 等支持多仓索引的客户端可以直接使用该地址。

```json
{
  "urls": [
    { "name": "本机单源", "url": "https://subdeck.example.com/tvbox/source-a.json" },
    { "name": "子源 A", "url": "https://cdn.example.com/tvbox/a.json" }
  ]
}
```

创建时只需勾选 TVBox 源：

- **TVBox 源**：列表来自「资源配置 → TVBox」。已停用的资源会跳过并提示。
- **预览多仓**：保存前查看 `urls` 条目、来源统计、警告与错误；预览不写缓存。
- 旧版聚合中已经保存的远程地址会继续原样输出到 `urls`，但新建和编辑界面不再提供远程地址输入。

输出规则：

- 多仓型 TVBox 源（内容为 `{"urls":[...]}`）会展开其中的每个单资源，保留子项的 `name`，并把相对子地址按资源的来源链接解析为绝对地址。
- 单配置 TVBox 源（包含 `sites` / `lives`）使用 Sub-Deck 自身的公开地址 `/tvbox/<resource-slug>.json`；如果该资源启用了访问密钥，子地址会自动带上 `?token=...`。
- `urls[].url` 必须指向 TVBox 单资源；多仓子项中的重复地址会去重。
- 聚合只读取本机资源，构建时不访问任何上游地址，也不会下载或合并线路。
- 没有任何可用条目时公开链接返回 502；部分资源停用、类型不符或地址无效时跳过并在响应头标记 `X-SubDeck-Partial: 1`。

兼容旧版客户端：

- 影视仓和新版 TVBox / FongMi 直接使用多仓 `.json` 地址。如果影视仓之前导入过旧版单仓配置，客户端可能保留旧「线路」并继续使用旧内容，表现为主链接解析失败；请先在影视仓删除同一地址的旧线路或旧配置，再重新添加多仓链接。
- 只有只识别单配置 `sites` / `lives`、不解析 `urls` 的旧客户端，才需要在聚合卡片选择「兼容单仓」，或在链接后追加 `?format=single`。
- 兼容单仓会临时拉取所选多仓资源中的子配置，只使用进程内存缓存，不写入多仓索引的 SQLite 缓存；响应头为 `X-SubDeck-Mode: tvbox-single`。

缓存：

- 输出结果按聚合配置、所选资源的 revision / 启停状态和公开访问地址缓存，默认 300 秒。
- 资源修改、启用或停用后签名变化，下一次请求立即重建。
- 响应头 `X-SubDeck-Cache` 为 `fresh`、`memory`、`sqlite` 或 `stale`；`X-SubDeck-Mode: tvbox-multi-repo`，`X-SubDeck-Urls` 表示输出条目数。
- 公开端点同样支持访问密钥、ETag / 304、Last-Modified 与 CORS。

聚合配置 JSON 示例：

```json
{
  "version": 1,
  "sources": [],
  "customResourceIds": [1, 2],
  "options": { "cacheTtl": 300 }
}
```

| 字段 | 说明 |
| --- | --- |
| `customResourceIds[]` | 勾选的本机 TVBox 源资源 ID；停用或类型不符的资源会跳过并提示 |
| `sources[]` | 旧版远程地址；仅用于兼容已有聚合，新配置保持为空 |
| `cacheTtl` | 输出缓存秒数，30–86400，默认 300 |

> TVBox 多仓子地址由客户端自行拉取。Sub-Deck 只负责生成索引和解析相对地址，不会代替客户端检查子资源是否可访问；子资源站失效时，TVBox 客户端会加载失败。

**TVBox / 直播源体检与 EPG / 台标模板（1.30.0）**

「资源配置 → TVBox」筛选页顶部有体检面板，可以手动体检启用中的 TVBox 源，解析其 `lives` / M3U / TXT 直播列表并做受限探测，记录可用性、失败类别、HTTP 状态与耗时；支持进度、取消、详情筛选、历史与失败通知。自动体检默认关闭，频道抽检默认关闭；单次最多 50 个资源、5 分钟预算、并发 4、同域 1 次/秒、单请求 10 秒 / 2 MB / 5 跳，默认阻断本机 / 内网地址。体检只标记，不代理视频流，也不自动删除或停用失效源；多仓索引不应用模板、不递归体检子仓。

每个 TVBox 资源可设置两个可选模板：EPG 模板与台标模板，支持 `{name}` / `{id}` / `{date}` 占位符（`{date}` 固定按 Asia/Shanghai），只补全 `lives[]` 中为空的 `epg` / `logo`，不会覆盖已有值。未配置模板时 `/tvbox/<slug>.json` 与 1.29.1 逐字节一致；保存普通内容不会清空模板；清空模板立即恢复旧输出。

#### 4.4 书源订阅

书源订阅把「资源配置 → 书源合集」中的多个合集合并为一条 Legado / 阅读可直接导入的订阅：

```
https://subdeck.example.com/booksource/<slug>.json
```

成员来源有两种模式：

- **自动包含全部合集**（新建时的默认模式）：公开链接生成时动态读取全部已启用的书源合集，按资源创建顺序合并。新增书源合集后自动进入订阅，无需再编辑聚合。
- **手动选择合集**：只合并勾选的合集，停用的合集不参与输出。旧版本创建的聚合适配为手动模式，行为保持不变。

输出固定为纯 JSON 数组（不带注释、不带包装字段），每个元素是一条完整的书源对象。客户端通过「网络导入」填写该地址，或使用：

```
legado://import/bookSource?src=<URL 编码后的订阅地址>
```

旧版「阅读」可使用 `yuedu://booksource/importonline?src=<URL 编码后的订阅地址>`。书源合集卡片与书源订阅卡片的复制按钮会同时生成地址和两种导入链接。

合并规则：

- 自动模式按资源创建顺序读取；手动模式按勾选顺序读取。已停用的合集跳过。
- 多个合集之间按 `bookSourceUrl` 去重，保留最先出现（自动模式下即最早创建的合集）的书源。
- 单个合集内容损坏、缺少 `bookSourceUrl` 或解析失败时，整个合集跳过并在预览 / 日志中提示；公开响应头 `X-SubDeck-Skipped` 记录跳过数。
- 没有任何可用书源时公开链接返回 502。
- 公开端点支持访问密钥、ETag / 304、Last-Modified 与 CORS，响应头带 `X-SubDeck-Mode: book-source-aggregate` 与 `X-SubDeck-Book-Sources`。

Sub-Deck 只做 JSON 解析、`bookSourceUrl` 校验和合并，不执行书源中的 JS 规则。

**网络可达过滤（`healthFilter`）**：新建或编辑书源订阅时可选「全部书源」（默认，`all`）或「网络可达」（`reachable`）。`reachable` 在原有合并 / 去重之后，仅排除最近 30 天内最新结果为「疑似失效」的书源；未知、未体检、结果过期（>30 天）、已停用条目全部保留，不提供「仅保留通过」。过滤后没有任何书源时仍可保存，公开链接返回 502（不会返回空数组）；切回 `all` 或等待后续体检即可恢复。旧聚合没有该字段时按 `all` 处理，既有 `/booksource/<slug>.json` 的路径、正文、Content-Type、ETag / 304、访问密钥和 404 / 502 行为不变。

**书源体检的边界**：只做网络可达性判断，不执行书源 JS，不展开 `@js` / `<js>`，不解析 `ruleSearch` / `ruleToc` / `ruleContent`，不判断搜索是否真的出结果、目录 / 正文是否可读。默认阻止本机、RFC1918、link-local、CGNAT 等地址，每次重定向都重新校验；单请求 10 秒（含读取 body）、读取最多 2 MB（前 64 KB 用于登录 / 验证码 / JS 挑战嗅探），超时或挑战导致拿不准时归「未知」而不是「疑似失效」。系统不会自动删除或停用任何书源。

#### 4.5 AI 模型聚合（AI 网关）

AI 模型聚合把本机多个「AI 模型」资源组合成一个兼容 Anthropic Messages、OpenAI Chat Completions 与 OpenAI Responses 的网关，发布为：

```
https://subdeck.example.com/cc/<slug>
```

它适合让 Claude Code、CC Switch、OpenAI SDK 或其他兼容客户端直接连接：客户端可按模型实际提供的端点选择 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses 或 Responses Compact 接口，具体请求由 Sub-Deck 按「权重」「首个生效」或「常规」策略选择上游；某个上游失败且仍有候选时自动切换（关闭故障转移时除外）。常规策略使用客户端请求的 `model` 在聚合所选模型内精确匹配同名资源，不会改用其他模型；未命中时按协议返回 404，同名模型存在但当前不可用返回 503。Anthropic Messages 与 OpenAI Chat Completions 之间自动转换；Responses / Responses Compact 只同端点直通，不做协议转换。AI 模型资源本身没有独立公开地址，必须通过聚合使用。

**1. 准备模型资源**

在「资源配置 → AI 模型」中创建上游，每个资源代表一个单模型：

| 字段 | 说明 |
| --- | --- |
| 端点类型 | 可添加多条，最多 16 条。内置类型与 new-api 对齐：`openai`、`openai-response`、`openai-response-compact`、`anthropic`（界面显示为 Chat Completions / Responses / Responses Compact / Anthropic Messages）；也可以直接输入自定义类型名，例如 `deepseek`、`openrouter`，协议按端点路径判断，路径无法判断时再按类型名关键词兜底 |
| 端点配置 | 每条端点直接编辑 JSON，例如 `{"path":"/v1/messages","method":"POST"}`；`path` 可带或不带开头的 `/`，`method` 支持 `POST` / `GET`。四个内置类型的默认值分别为 `/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`、`/v1/messages` |
| 模型名称 | 上游实际模型名，例如 `claude-sonnet-5-5`、`gpt-4.1`、`deepseek-chat` |
| 接口地址 | 填服务根地址即可，例如 `https://api.deepseek.com`；完整路径写在端点配置里。网关会按端点路径拼接并自动去重 `/v1` |
| 鉴权 | 默认按端点协议自动选择：Anthropic 协议端点发送 `x-api-key`，OpenAI 系协议端点发送 `Authorization: Bearer`；勾选「上游不需要鉴权」则不发送鉴权头 |
| API Key | AES-256-GCM 加密保存；编辑时留空表示保留原密钥 |
| 允许本机 / 局域网 | 默认关闭；连接 Ollama、LM Studio 等本地模型时才需要显式开启 |

接口地址与端点路径的组合规则：根地址直接拼端点路径（`https://api.deepseek.com` + `/v1/chat/completions`）；base 以 `/v1` 结尾且端点以 `/v1/` 开头时只保留一个 `/v1`（`https://api.openai.com/v1` + `/v1/responses`）；base 已包含完整端点路径时原样使用；base 是 `/anthropic` 且端点路径是 `/v1/messages` 时得到 `/anthropic/v1/messages`。因此 DeepSeek 可以只填 `https://api.deepseek.com`，Anthropic 端点配置填 `{"path":"anthropic/v1/messages","method":"POST"}`，不必再把 base 写成 `/anthropic`。旧数据会在启动时自动迁移：base 中原有的路径前缀折进端点 `path`，base 收敛为 origin，重复执行不会再次改变。

保存前可以点击「测试连接」，网关会按端点顺序逐个发送最小请求并校验响应形状；思考模型冷启动较慢时每个端点响应头最多等待 60 秒，响应体读取另设 60 秒上限。资源停用或未配置 API Key 时不会进入网关候选。

**计费估算（三种模式）**

计费区块与「启用计费估算」开关独立选择模式；关闭时 AI 消耗仍显示「未配置」，但表达式可继续编辑和试算，便于先准备配置。

| 模式 | 输入字段 | 预估费用公式 |
| --- | --- | --- |
| 按量 `usage` | 输入 / 输出 / 缓存写入 / 缓存读取价格（元 / 百万 tokens）、每次请求附加费（元 / 次）、统一倍率 | `((未命中输入 × 输入价 + 输出 × 输出价 + 缓存写入 × 缓存写入价 + 缓存读取 × 缓存读取价) / 1,000,000 + 计费请求数 × 每次请求附加费) × 倍率` |
| 按次 `per_request` | 每次请求价格（元 / 次） | `计费请求数 × 每次请求价格`；不叠加 token 费、不加附加费、不乘倍率；0 表示免费 |
| 表达式 `expression` | 表达式（元 / 次） | 每条计费请求按表达式求值后逐条相加；不叠加 token 价、附加费或倍率 |

计费请求只统计 `POST` 且最终 2xx 的 `/v1/messages`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`，排除 `count_tokens`、流式中途错误、499、非 2xx 与 `GET` 信息接口。按量模式的计费输入会做缓存修正：OpenAI Chat 与 Responses 的 `input_tokens` 本身包含缓存命中，计算时使用 `max(0, input_tokens - cache_read_tokens)`；Anthropic 的 `input_tokens` 不含缓存读写，按原始值计。旧日志没有缓存明细时按 0；`cache_read_tokens` / `cache_creation_tokens` 只计一次。

表达式语法（零依赖白名单，不使用 `eval` / `new Function` / `vm`）：

- 变量：`p` 未命中输入、`c` 输出、`cr` 缓存读取、`cc` 缓存写入（单位均为百万 token，已除以 1,000,000）；`len` 完整输入 token 整数（未命中 + 缓存读 + 缓存写）；`hour` 0–23、`minute` 0–59、`weekday` 0=周日…6=周六、`month` 1–12、`day` 1–31、`date` `YYYYMMDD`、`holiday` / `workday` 布尔值。时间与节假日统一按北京时间（Asia/Shanghai，UTC+8），与服务器 `TZ` 和浏览器时区无关。
- 函数：`tier("档位", 数值)`、`fixed(数值)`、`max(a,b)`、`min(a,b)`、`abs(x)`、`ceil(x)`、`floor(x)`；`tier` 只接受 1–32 字符字符串字面量作为标签，多次调用以最后一次为准。
- 运算符：`+ - * / %`、比较 `> >= < <= == !=`、逻辑 `&& || !`、三元 `? :`、括号。`&&` / `||` 短路求值。
- 示例：`fixed(0.01) + p * 2 + c * 8 + cr * 0.04 + cc * 2`；`len <= 32000 ? tier("short", fixed(0.01)) : tier("long", fixed(0.05))`；`weekday >= 1 && weekday <= 5 && !holiday ? tier("peak", p * 2 + c * 8) : tier("offpeak", p * 1 + c * 4)`。
- 限制：trim 后最多 2,000 个 Unicode 字符、AST 最多 500 个节点、嵌套深度最多 32、字面量不超过 `1e9`、单次求值最多 20,000 步；结果必须在 0–1,000,000 之间且为有限数字。除零、负数、`Infinity` / `NaN`、未知变量或函数、属性访问、下标、注释、反引号、转义和科学计数法都会被拒绝；错误消息带中文说明与位置，编辑器会选中对应片段。

设置页「AI 计费 → 中国法定节假日」展示远程数据来源、最近更新时间、覆盖年份与失败原因，可启用 / 关闭远程拉取、调整刷新间隔（6–168 小时，默认 24 小时）、手动刷新与清除缓存；手动 JSON 覆盖仍然保留且优先级最高。远程数据按年写入 `holiday_cache`：主源为 holiday-cn 静态 JSON（jsDelivr，失败回退 `raw.githubusercontent.com`），备用源为 timor.tech；仅 HTTPS、固定 host 白名单、10 秒超时、1 MB 上限、最多 3 次重定向并逐跳 SSRF 校验。评估、保存、预览、统计与 AI 请求只读本地缓存，不会实时调用外部接口；外部接口失败时依次回退到上次成功缓存、内置 2026–2027 表、周一至周五规则。覆盖 JSON 顶层仍为 `{version, source, years}`，每个年份可配置 `holidays` 与 `workdays`（`YYYY-MM-DD`），覆盖年份整体替换远程 / 内置年份。未知年份按非节假日、周一至周五处理并给出提示；一个日期不能同时出现在两个集合中。错误只记录错误码与 host，不写响应原文；覆盖与缓存数据只影响表达式计费与统计，不影响公开接口，且只对管理员可见。启动后 5 秒做首次检查、之后每 60 秒 tick；`SUB_DECK_HOLIDAY_SCHEDULER=0` 可关闭定时刷新，手动刷新仍可用。

统计中的表达式费用按渠道与模型逐条回算：每个渠道最多处理最近 50,000 条计费请求、总计最多 1,500 ms，可通过 `AI_EXPRESSION_MAX_REQUESTS` / `AI_STATS_EXPRESSION_MAX_ROWS` / `AI_BILLING_EXPRESSION_MAX_REQUESTS` 与 `AI_EXPRESSION_TIME_BUDGET_MS` / `AI_STATS_EXPRESSION_TIME_BUDGET_MS` / `AI_BILLING_EXPRESSION_TIME_BUDGET_MS` 调整。触达上限或部分请求求值失败时标记「部分估算」，金额是已求值部分的下限；表达式为空或全部求值失败时该渠道显示「求值失败」且不计入总计，不会回退按量。

**2. 创建 AI 聚合**

新建聚合时选择「AI 模型」，然后：

- 从下拉框选择模型并「添加」，至少选择一个；新模型追加到已选列表末尾，默认权重 10。已选列表的上移 / 下移决定展示顺序、「首个生效」的起点，以及常规策略下同名模型资源的切换优先级。
- 选择切换策略：**权重**按每个模型的权重随机选择，权重为 1–100 的整数，默认 10，不必合计 100；每次请求独立、按候选池总和归一化后不放回抽样。**首个生效**始终按列表顺序从第 1 个可用模型开始，忽略权重。**常规**使用客户端请求的 `model` 在聚合所选模型内匹配「模型名称」完全一致（去首尾空白、区分大小写）的资源，只路由到同名资源，不会改用其他模型；列表顺序决定同名资源的尝试顺序。旧的「随机切换」「轮询」已合并为「权重」。
- 决定是否开启**故障转移**：开启时按本次候选顺序尝试下一个上游（权重策略下由加权抽样决定，不是列表顺序；常规策略下只在同名模型资源之间切换），关闭时只尝试一个，失败直接返回错误。三种策略都可以开启故障转移；「首个生效」开启后，正常从第 1 个开始，失败时按列表顺序切换下一个；「常规」关闭时只尝试第一个可用的同名资源。
- 网关同时提供 Anthropic Messages（`/v1/messages`）、OpenAI Chat Completions（`/v1/chat/completions`）、OpenAI Responses（`/v1/responses`）与 Responses Compact（`/v1/responses/compact`）入站；模型没有配置对应端点时，该请求会跳过这个模型，全部模型都不支持时返回 400 并说明缺少哪种端点。
- 端点选择规则：`/v1/messages` 优先直通 Anthropic 协议端点，没有时用 OpenAI Chat 端点转换；`/v1/chat/completions` 优先直通 OpenAI Chat 端点，没有时用 Anthropic 协议端点转换；`/v1/responses` 与 `/v1/responses/compact` 只直通同协议端点，不做 Responses ↔ Chat 转换。自定义类型按上述语义（路径优先、类型名兜底）参与匹配，例如 `deepseek` + `anthropic/v1/messages` 可服务 `/v1/messages`。
- 访问密钥强制启用，创建时自动生成；它只用于客户端连接 Sub-Deck，与各上游的 API Key 相互独立。
- 已存访问密钥区只提供「轮换」「复制」两个独立动作：轮换二次确认后旧密钥立即失效，新值只显示一次且不自动写剪贴板；复制输出完整受保护链接（`/cc/<slug>?token=…`），不显示已存明文；vault 无值时 refetch 一次，仍失败则禁用复制并说明原因。

在「权重」或「首个生效」策略下，请求中的 `model` 字段会被所选资源的「模型名称」覆盖，因此客户端模型名只影响展示，实际调用哪个模型由资源决定。在「常规」策略下，`model` 是唯一路由依据，不会被覆盖：网关在聚合 `modelIds` 内按资源「模型名称」做 `trim` 后区分大小写的精确匹配，只使用同名资源；聚合内没有该模型时按入站协议返回 404（OpenAI 系入站 `error.code=model_not_found`），同名模型存在但全部停用、缺少 API Key 或 Key 全部冷却时返回 503，`model` 缺失或为空返回 400。`/v1/models` 会列出所有启用资源中不重复的模型名，同名模型的端点类型会合并；每个模型带 `supported_endpoint_types`，内容为该资源配置的端点类型（包括四个内置类型 `openai`、`openai-response`、`openai-response-compact`、`anthropic` 与自定义类型），客户端可据此判断该模型支持哪些入站接口。`/v1/models` 在「权重」「首个生效」下是能力清单，不是路由承诺：请求某个模型名不会把请求固定到该模型；在「常规」下它是路由契约，请求列表内的模型名只会使用该模型。`/v1/models/<id>` 返回单个模型详情。

**3. 切换与故障转移**

- 停用的模型不会进入候选；未配置 API Key 的模型不会被选中。
- 权重策略在每次请求时按候选池权重做不放回抽样，同一请求内不会重复尝试同一个模型；可用池耗尽后才按权重使用冷却池，没有跨请求游标，重启进程不会改变分布。列表顺序只影响展示和「首个生效」的起点，不改变权重策略下每个模型的抽样概率。
- 常规策略的候选池只包含聚合 `modelIds` 中与客户端 `model` 同名的资源：按列表顺序排列，冷却中的同名资源排在可用资源之后；不会把其他模型加入候选，也不会跨模型回退。同名模型存在但全部停用 / 缺少 Key / Key 冷却时返回 503，聚合内没有同名模型时返回 404。上游 400/422 仍直接返回 400 并停止切换，其他错误按下方映射处理。常规策略忽略权重，但权重配置会保留，切回「权重」后继续使用。
- 可重试的上游错误或网络超时后，该模型会在短时间内冷却（429 为 30 秒，其他错误 10–15 秒），冷却中的模型排到候选末尾；本轮仍有其他可用上游时优先使用其他上游。例外：「首个生效」始终从第 1 个可用模型开始，冷却时也不会把其他模型提到它前面；上游 400/422 属于请求参数问题，直接返回 400，不冷却也不切换模型。
- 故障转移发生在收到上游响应头之前。流式响应一旦开始向客户端输出，后续中断只会发送 SSE `error` 事件，无法再切换到其他上游。
- 错误映射：上游 400/422 返回 400 `invalid_request_error` 并停止故障转移；上游 401/403/404 属于网关侧配置问题，对客户端返回 502 并继续尝试下一个模型；429 保留为限流错误；408/504 返回 504；其余上游错误与网络错误返回 502；上游 HTTP 200 但响应体是错误对象（`type:"error"`、`object:"error"`、真实的 `error` 字段（包括 `error.message` 为非空对象或数组的兼容形状），或 `error:null` + 顶层 `message` 且没有 `choices` 的兼容形状）同样按 502 处理，真实错误优先于成功 `type` 豁免，但带成功 `type`（`message`/`completion`/`chat.completion`）且没有真实错误的正常响应不会被这个兼容形状误判；没有任何可用模型时返回 503。常规策略在请求上游前还会返回本地错误：`model` 缺失 / 空返回 400；聚合内没有同名模型返回 404（Anthropic `not_found_error`，OpenAI 系 `invalid_request_error` + `code=model_not_found`）；同名模型存在但当前不可用返回 503（Anthropic `overloaded_error`，OpenAI 系 `server_error`）。Anthropic 客户端收到 Anthropic 错误格式，OpenAI 客户端收到 `{"error":{...}}`。
- 上游错误详情不会原样返回给网关客户端：非流式错误只返回通用文案；流式 SSE `error` 事件（包括只有 `event: error` 行、data 里没有 `error`/`type` 字段的兼容上游，只有 data `{"error":{...}}`、没有 `event` 行和 `type` 字段的上游，以及非 JSON 或空 data 的 `event: error` 帧，或 `event: error` + `data: [DONE]` 的矛盾帧）会先清理 API Key、Bearer token 和上游地址再转发。SSE 行终止符兼容 LF、CRLF 和 CR，CR-only 的错误帧同样会脱敏。没有合法 `data:` 行的块只透传注释与 `event`/`id`/`retry` 字段并脱敏，未知文本（代理错误页、误标 `text/event-stream` 的 JSON 错误体等）降级为通用错误；正常事件里夹带的注释、`id`/`retry` 行也会脱敏，未知行直接丢弃。错误对象按 `type`/`code`/`message` 白名单重建，未知字段（例如 `token`、`upstream`）和数组结构会被丢弃；无 `event` 行且不是合法 Anthropic 事件（对象且带字符串 `type`）的 data 在 Anthropic 透传和 Anthropic→OpenAI 转换两条路径降级为通用错误，但纯文本心跳（`ping`、`pong`、`keep-alive`、`keepalive`、`heartbeat`、`noop`，大小写不敏感）除外：它们与注释心跳等价，不会被当成错误或截断正常流，`event: error` 下的同名 data 仍按错误处理；OpenAI 透传路径对无 `event` 行的 JSON data-only 帧保持纯中继（见已知决策 F-02），但具名事件下的数组、标量或非 JSON data 一律降级为通用错误（同样排除纯文本心跳）。`event:` 行只接受裸事件名；非裸 `event:` 行会被丢弃并按错误文本脱敏，若块内仍有合法 data 行则保留该 data（降级为 data-only），否则整块降级为通用错误。上游把 JSON 错误体误标为 `text/event-stream` 且整条流没有任何事件行时，OpenAI 三条流式路径也会补发通用错误，不会静默成空成功；只有 `[DONE]` 结束标记或纯文本心跳的正常空流仍按正常结束处理。任何非 `error` 事件名下的 `[DONE]`（包括具名事件、尾部事件缺少结尾空行的情况）在 Anthropic 原始透传、Anthropic→OpenAI 转换、OpenAI 上游→Anthropic 客户端转换和 OpenAI 透传四条流式路径都按正常结束处理；只有 `event: error` + `[DONE]` 的矛盾帧按错误处理。正常的 `error:null`/`false`/`0`/`""` 以及 `{}`/`[]`/`{code:0}`/`{code:"0"}` 占位字段（包括未知字段全为 `0`/`false`/`null`/空容器的占位对象）不会被误判为错误，不会中断正常流；但占位 `error` 同时带顶层 `message` 且没有 `choices` 时，与非流式 200 一样按错误脱敏。非标准但含义明确的 `error:true` 会被当作真实错误并脱敏。客户端可能看到经过脱敏的错误文本。管理端「测试连接」会显示脱敏后的详情，便于定位认证、地址或参数问题。
- 上游的重定向不会被自动跟随，避免 API Key 被带到其他地址。

**4. 客户端接入**

Claude Code 使用环境变量：

```bash
export ANTHROPIC_BASE_URL="https://subdeck.example.com/cc/<slug>"
export ANTHROPIC_AUTH_TOKEN="<AI 聚合的访问密钥>"
```

也可以使用 `ANTHROPIC_API_KEY`，网关同时接受 `x-api-key`、`Authorization: Bearer` 与 `X-Access-Token` 请求头，以及 `?token=` 查询参数；多个认证头同时存在时，任意一个匹配即可通过。建议优先使用请求头，避免密钥出现在访问日志中。

CC Switch 中把服务商类型设为 Claude / Anthropic，Base URL 填 `https://subdeck.example.com/cc/<slug>`，Token 填聚合访问密钥即可。若客户端允许填写模型，填资源中配置的模型名或任意占位名都可以，服务端会覆盖。

OpenAI 兼容客户端把 Base URL 填为 `https://subdeck.example.com/cc/<slug>/v1`，API Key 填聚合访问密钥：

```bash
export OPENAI_BASE_URL="https://subdeck.example.com/cc/<slug>/v1"
export OPENAI_API_KEY="<AI 聚合的访问密钥>"
export OPENAI_MODEL="<模型名或占位名>"
```

OpenAI 客户端请求 `/v1/chat/completions`，网关会把消息、工具调用、流式增量转换为所选上游的协议，再把结果转换回 OpenAI 格式。`/v1/models` 返回同时包含 Anthropic 与 OpenAI 字段的混合格式，两种客户端都能识别；`/v1/models/<id>` 返回同一个模型对象。

聚合卡片的链接按钮会打开「AI 网关接入信息」，其中包含可直接复制的 Anthropic / OpenAI 环境变量、`export` 命令、`curl` 示例和模型顺序列表。

**5. 网关端点**

| 路径 | 方法 | 内容 |
| --- | --- | --- |
| `/health` | GET | 无需鉴权的探活接口，返回 `{"status":"ok","version":"..."}` |
| `/cc/<slug>` | GET | 网关信息：策略（`first` / `weighted` / `normal`）、故障转移、模型列表与端点（需要访问密钥） |
| `/cc/<slug>/v1/messages` | POST | Anthropic Messages，支持流式与非流式、工具调用、图片 |
| `/cc/<slug>/v1/chat/completions` | POST | OpenAI Chat Completions，支持流式与非流式、工具调用、图片 |
| `/cc/<slug>/v1/responses` | POST | OpenAI Responses 直通，支持流式与非流式；仅使用配置了 `openai-response` 端点的模型 |
| `/cc/<slug>/v1/responses/compact` | POST | OpenAI Responses Compact 直通；仅使用配置了 `openai-response-compact` 端点的模型 |
| `/cc/<slug>/v1/messages/count_tokens` | POST | 优先转发 Anthropic 上游的 count_tokens；不支持或失败时回退本地估算 |
| `/cc/<slug>/v1/models` | GET | 当前启用的模型名列表（Anthropic / OpenAI 混合格式） |
| `/cc/<slug>/v1/models/<id>` | GET | 单个模型详情，与列表使用同一份过滤与字段 |

所有 `/cc/` 端点都需要有效的聚合访问密钥；聚合停用或不存在时返回 404。网关支持 CORS 与浏览器预检，请求体上限 32 MB，非流式上游响应限制为 32 MB。所有 `/cc/` 响应都带 `request-id` 与 `x-request-id` 请求关联头，并通过 CORS 暴露给浏览器客户端；同一个 ID 会写入访问日志详情的「请求 ID」，客户端报错时可凭它反查对应日志行（上游自己返回的请求 ID 另记为「上游请求 ID」）。`anthropic-version` 可以省略（转发时按 `2023-06-01` 补全）；显式提供时必须是合法日期且不早于 `2023-06-01`，否则 Anthropic 入站请求在网关层返回 400。

**6. 协议转换范围**

- Anthropic 上游：除模型名外，请求基本原样转发，并透传有效的 `anthropic-version` 与 `anthropic-beta` 请求头；SSE 直接透传。
- OpenAI 上游：系统提示、文本、图片、`tool_use` / `tool_result`、工具定义与工具选择会转换为 Chat Completions 格式；响应与流式增量再转换回 Anthropic Messages，包括 `stop_reason` 与 usage。
- OpenAI 入站 → Anthropic 上游：system / developer、user、assistant、tool 消息，文本与图片、工具定义与工具选择、采样参数会转换为 Messages 格式；响应与 SSE 再转换回 OpenAI 格式。
- OpenAI 入站 → OpenAI 上游：请求与响应基本透传，流式输出保持 OpenAI SSE；错误块中的密钥与上游地址会被清理。
- Responses / Responses Compact 入站：请求与响应（含 SSE）原样直通对应端点，只做错误帧脱敏与用量采集；网关不实现 Responses ↔ Chat Completions 转换，缺少对应端点的模型会被跳过。
- Anthropic 入站校验：`model` 必须是非空字符串，`messages` 必须是非空数组且 role 只能是 `user` / `assistant` / `system`（支持 Claude Opus 5 / Sonnet 5.5 等模型的对话中段 system 消息，但首条消息不能是 `system`，系统提示必须放在顶层 `system` 字段），`max_tokens` 必须是 1–200000 的整数；不满足时在网关层返回 400，不会发往上游。顶层 `system` 字段照常使用。
- `thinking` 校验：显式提供时必须是对象，`type` 支持 `enabled`、`disabled`、`adaptive`、`between_tools`；只有 `type:"enabled"` 需要正整数 `budget_tokens` 且小于 `max_tokens`，并禁止与 `tool_choice` 的 `any` / `tool` 同时使用（网关直接返回 400）。`adaptive` / `between_tools` 原样透传，是否受模型支持由上游判断。
- Anthropic 上游 thinking 按五级优先级注入：**全局紧急覆盖 > 每个模型资源的 thinking 策略 > 设置页的模式/阈值 > 环境变量（`AI_THINKING_MODE` / `AI_THINKING_MIN_MAX_TOKENS`）> 代码默认（off / 1024）**。客户端显式提供 `thinking` 时一律保持原样，任何一级都不覆盖客户端的显式意图；OpenAI 上游永不注入。
  - 全局紧急覆盖保存在设置页（数据库 `ai_thinking_override`）：`总是注入 disabled` / `从不注入` / `不覆盖（按各模型策略，默认）`。它是生产环境的保底开关——不需要改 compose 环境变量、不需要重建容器，保存后对下一个请求立即生效，消息与 `count_tokens` 两条路径都遵守。
  - 每个 AI 模型资源可单独设置 thinking 策略：`跟随全局阈值`（默认，即下述阈值行为）/ `总是注入 disabled`（适合开思考后单次响应过慢的模型）/ `从不注入`（适合以 400 拒绝 `thinking:{type:"disabled"}` 的上游，省掉每次「注入被拒 → 去字段重试」的白付往返）。
  - `跟随全局阈值`（auto）的语义：网关只在「思考可能有害」的两种情况下补 `thinking:{type:"disabled"}`——`max_tokens` 低于 `AI_THINKING_MIN_MAX_TOKENS`（默认 1024，思考会把预算耗光，只剩一个被截断的 thinking 块、没有正文和 tool_use），或 `tool_choice` 是 `any` / `tool`（目的是在默认开思考的中转类上游上于强制工具调用前抑制思考、省预算与时延；对真 Anthropic 上游结果中性——官方对强制工具选择的语义本就是「响应以工具调用开始、不返回思考块」，手动 `enabled` + 强制工具选择的组合网关已在入站校验直接 400、到不了上游，而 Opus 5.5 / Sonnet 5.5 / Fable 5.1 / Mythos 5.1 对强制工具选择本身无条件 400、注入与否都一样）。预算足够大且是 `auto` / 未指定工具选择时不注入，保留上游默认行为，客户端才能看到思考流；把阈值设为 `0` 或模式设为 `passthrough` 表示从不注入（消息与 `count_tokens` 两条路径都遵守）。模式与阈值既可以用容器 env 配置，也可以直接在「AI 助手 → AI 设置」弹窗保存（数据库 `ai_thinking_mode` / `ai_thinking_min_max_tokens`，优先于 env，留空则跟随 env；保存后立即生效，无需重启容器）。`count_tokens` 转发前会删掉 `max_tokens`，拿不到预算，因此除阈值为 `0`（或覆盖/策略为 `从不注入`）外仍按原行为注入。
  - 若上游因网关补的该字段返回 400（例如 Claude 5.x 不接受 `disabled`），网关会去掉这个由自己补的字段重试一次。管理端「测试连接」保持纯中继，不注入 thinking，避免只支持 thinking 的模型被误判。
- OpenAI 入站不强制 `max_tokens`；转换为 Anthropic 上游时缺失会补 4096（Anthropic Messages 要求该字段）。
- 不支持转换的内容会被忽略，例如 Anthropic 的 `thinking` / `redacted_thinking` 内容块、没有 `input_schema` 的服务端工具，以及 `document` / `search_result` 内容块。
- `count_tokens` 对 Anthropic 上游优先调用官方 `POST /v1/messages/count_tokens`（响应头 10 秒超时，响应体读取另设 10 秒上限），转发前去掉 `max_tokens`、`stream`、`temperature`、`top_p`、`top_k` 等生成参数；若网关补的 `thinking:{type:"disabled"}` 被上游 400 拒绝，会去掉该字段重试一次。并短暂记住返回 404/405/501/超时或响应不可解析的上游；OpenAI 上游或上游失败时回退本地字符估算，回退响应的 `x-subdeck-token-estimate: 1` 头可用于区分估算值与上游精确计数。常规策略下只使用与请求 `model` 同名的 Anthropic 端点资源；没有同名资源、同名资源全部不可用或没有 Anthropic 端点时直接返回 200 本地估算（同样带 `x-subdeck-token-estimate: 1`），不会返回 404/503。权重与首个生效策略下 count_tokens 每次独立按权重抽样，不推进任何共享游标；`failover=false` 时只按本次 count_tokens 自己的候选顺序取第一个，不跳到后续 Anthropic 模型；权重策略不保证 count_tokens 与消息请求命中同一上游。本地估算不是精确 tokenizer，需要精确计费时请以服务商返回的 usage 为准。

> 上游 API Key 只用于服务端访问模型，不会返回给客户端；网关访问密钥泄漏时，任何人都能消耗所勾选模型的上游额度，请像对待订阅 token 一样保管，并定期在聚合中更换。

**预算 / 限额 / 上游多 key（1.30.0）**

- **预算**：聚合与 AI 模型资源都可以配置日 / 月预算（元）、软阈值（默认 80%）与硬限额动作（`reject` 默认 / `warn`）。日 / 月窗口固定按北京时间（Asia/Shanghai）划分；达到硬限额且动作为 `reject` 时返回协议对应的 429，并带 `Retry-After`（最大 86400 秒）与 `resetAt`，不会请求上游。`warn` 只发送一次告警并放行。全部预算默认关闭，空值不限制、0 表示零额度；未配置预算的聚合 / 模型与 1.29.1 完全一致（无 429、无新响应头）。
- **全局执行开关**：设置页「AI 计费 → AI 预算执行」默认开启；关闭后不返回 429、不发预算告警，但用量计数继续记录，重新打开立即恢复拦截，不删除配置。
- **上游多 key**：每个 AI 模型资源可维护 1–10 个上游 key（原 `ai_key` 为默认 key，不可删除）。策略可选「轮换」或「首个生效」；401/403 冷却 300 秒、429 冷却 30 秒、5xx / 超时冷却 15 秒。某个 key 失败后按权重 / 顺序尝试下一个，全部冷却时沿用既有模型故障转移。key 使用 AES-256-GCM 加密，页面、接口、审计与导出只返回掩码或状态。
- **用量**：统计页 AI tab 新增预算用量卡片，可切换日 / 月查看已用、上限、百分比与费用未知标记；费用按当前计费模式估算，不等于上游账单。
- **兼容**：入站访问密钥、聚合 token、`/cc/<slug>` 鉴权与 `/v1/*` 协议完全不变；回滚 1.29.1 后预算不执行、上游 key 不读取，配置与计数保留。

#### 4.6 整包配置（profile）

「聚合配置」新增第六种类型「整包配置」，把本机代理订阅、规则集与策略组组合成一份完整的 mihomo / Nikki YAML：

```
https://subdeck.example.com/profile/<slug>.yaml
```

- **强制访问密钥**：创建时自动生成，公开访问必须提供 `?token=` 或 `X-Access-Token`；缺失 / 错误 / 停用一律 404。
- **默认模板**：`PROXY(select) / AUTO(url-test) / DIRECT / REJECT`，最终规则默认 `PROXY`；没有 PROXY 时回退 DIRECT 并给出 warning。
- **限制**：订阅 ≤20、规则集 ≤50、策略组 ≤20、组内成员 ≤50；组名唯一、1–40 字符，成员引用必须存在，组引用做环检测；全部成员不可用时返回 409 `profile_no_members`，不会生成空配置。
- **白名单设置**：只输出 mixed-port、allow-lan、mode、log-level、ipv6、unified-delay、tcp-concurrent；不输出 external-controller、dns、tun 或 script，避免任意 YAML 注入。
- **版本历史**：保存时记录配置快照（manual / restore），可查看 diff 与恢复；恢复保留 slug、名称、访问密钥与启停状态，并生成新版本。默认保留 50 个 / 180 天，可在设置页调整。
- **安全**：预览中的订阅链接与 token 使用 `****` 掩码；复制 / 下载完整 YAML 需二次确认，完整值不写入页面 DOM、审计或版本快照。公开响应只实时读取 token，访问日志只记路径、不记 query。
- **兼容**：既有 `/rules/...`、`/sub/...`、`/tvbox/...`、`/booksource/...` 与旧聚合完全不变；回滚 1.29.1 后 `/profile/*` 404，数据保留。

#### 4.7 MCP 聚合

MCP 聚合不计入六种通用聚合类型，但与它们在 `#/aggregates` 同一列表展示（筛选 `kind=mcp`），由「新建聚合」类型选择器就地创建；它使用独立的成员详情页 `#/aggregates/mcp/<id>`，返回 `#/aggregates?kind=mcp`，把聚合内自建的多个 MCP（0/1/2+ 均可）合并为：

```
https://subdeck.example.com/mcp/g/<slug>
```

工具名始终为 `<成员slug>__<工具名>`，调用按前缀路由；成员停用后其工具立即不可用，聚合 Token 不能访问资源直连或其他聚合。空聚合仍可启用并返回空 `tools/list`，`tools/call` 返回 `tool_not_found`。创建时只填写名称、slug（可选）、描述与启用状态，成员在专用详情页 `#/aggregates/mcp/<id>` 添加/编辑/删除/启停；删除聚合级联清理成员、工具开关、缓存与 Token，不影响资源层 MCP 或其他聚合。MCP 聚合不进入通用聚合的 `/api/aggregates` 数据，也不提供版本历史、来源勾选、整包或访问密钥等通用能力。

内置 MCP 与网页 AI 助手共用 `AI_TOOL_REGISTRY` 与 `executeAiTool`，但入口不同：MCP 只暴露非写工具，使用 Bearer Token、端点绑定、Profile / 工具开关与四维限流；网页 AI 助手走 `/api/ai/chat` 登录 session 与进程内 function calling，不使用 MCP 协议，也不持有 MCP Token。MCP 工具调用不计费，只计限流与审计。详细现状、工具数量与安全边界见 [`docs/ai-assistant-mcp.md`](docs/ai-assistant-mcp.md)。

### 5. 代理订阅（资源配置）

在「资源配置」页面的「代理订阅」标签管理单条代理订阅：

- **代理订阅**：来源可以是远程 URL（支持每行一个地址）、本地节点内容，或两者合并；可设置请求 UA、标签、`noCache`（每次都重新拉取）、`noFlow`（不查询流量）以及 Sub-Store 兼容的处理流程 JSON。
- **单代理订阅公开链接**：代理订阅卡片右上角的链接按钮可以直接为该条代理订阅创建独立公开链接，支持与订阅聚合相同的格式预览与复制。该链接只属于这条代理订阅，不会出现在「聚合配置」列表中；公开地址固定，删除代理订阅时一并清理。
- **启用 / 停用**：代理订阅卡片底部的状态按钮可以切换启用状态，同时显示该条代理订阅当前是否已发布。停用后不参与任何订阅聚合，公开链接会实时跳过它；全部代理订阅都停用时返回 503，重新启用后立即恢复。停用不会修改聚合的成员配置。
- **订阅聚合**：在「聚合配置」中新建「订阅」类型，直接勾选资源配置里的代理订阅，即可得到固定公开链接。之后增删或更换所选代理订阅并保存，客户端地址保持不变（仅 P8-R3 一次性全量重随机迁移除外）。
- **编辑器操作**：保存前可以点击「预览节点」确认解析结果。代理订阅的「名称」是内部引用键，重命名后需要打开引用它的订阅聚合，重新勾选并保存；只修改「显示名称」不会影响聚合。

内置转换核心是官方 Sub-Store 后端 bundle，随 Sub-Deck 镜像发布并在容器内以 `127.0.0.1` 子进程运行，只接受本机请求。代理订阅管理页面本身由 Sub-Deck 提供并受登录保护，不需要单独暴露 Sub-Store 的端口。主题切换（自动 / 浅色 / 深色）与退出登录在「设置 → 外观与登录」中；默认自动。

> 转换核心固定为 Sub-Store 2.44.2（AGPL-3.0），构建时校验 SHA-256。许可证与对应源码地址见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)；项目自身许可见文末「开源许可」。

### 6. AI 助手

这里的 AI 助手与「资源配置 → AI 模型」是两套独立配置：AI 助手使用本节填写的对话接口来生成或修改配置；AI 模型资源保存的是 AI 网关的上游，供 Claude Code / CC Switch 调用。两者可以使用同一家服务商，但 Key、模型与费用互不共享。

**AI 助手与 MCP 的关系（现状）**

- AI 助手**不走 MCP transport/client**，不会调用 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`；它使用进程内 function calling（`AI_TOOL_SPECS` + `executeAiTool`）。
- 它与内置 MCP server 共用同一套工具注册表与执行器（`AI_TOOL_REGISTRY`），因此“能力来源相同”，但“按 MCP 协议接入”不成立——**功能等价但不走 MCP**。
- 助手可用 26 个工具：12 个本地只读、10 个联网只读、4 个写提案；写操作只生成待确认提案，落库仍由用户在网页确认。内置 MCP 只暴露 22 个非写工具（readonly Profile 12 个，默认可用约 21 个），`propose_*` 永不出现在 `tools/list`。
- 鉴权不同：工作台 `/api/ai/chat` 用登录 session；MCP 用 `Authorization: Bearer sdk_…`，Token 绑定端点、scope 固定只读、按 Token 限流（默认 60 次/分钟，可配 1–600）。助手拿不到 MCP Token。
- 计费不同：助手调用不进入 AI 网关计费 / 预算，只有任务级轮次 / 工具次数 / 时间预算；MCP 工具调用不计费，只计限流与审计。
- 一句话：**部分成立（仅共用工具注册表 / 执行器）；按 MCP 协议口径不成立；本轮未实现 MCP client。** 若以后要让助手走自家 MCP 调试，需单独立项、风险“极高”，明确 Token 获取、scope、端点绑定、限流、审计与写工具边界；本轮不实现。详见 [`docs/ai-assistant-mcp.md`](docs/ai-assistant-mcp.md)。

先进入「AI 助手 → AI 设置」弹窗填写接口信息。配置完成后可以从三处使用：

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

保存后可点击「保存并测试」验证连通性。AI 助手会先调用工具做实际检查，再生成待确认的提案：

| 能力 | 说明 |
| --- | --- |
| 抓取网页 / API | 读取用户给出的视频网站、采集接口或配置文件；只允许公开 http(s)，带内网地址拦截、2 MB 限制与 20 秒超时 |
| 分析视频网站 | 提取页面标题、CMS 线索和采集接口候选，并给出常见苹果CMS 路径猜测 |
| 探测采集接口 | 自动请求 `ac=list`，识别 JSON / XML CMS、分类、影片样例、播放来源与总数 |
| 读取已有 TVBox 源 | 列出全部 TVBox 源及站点数，读取目标源的完整配置和站点清单 |
| 生成 / 校验配置 | 新建代理规则、书源净化规则、书源目录规则或 TVBox 源，校验 JSON 结构、重复 api/key、缺失字段与规则必填项 |
| 合并站点 | 把探测到的采集接口合并进已有 TVBox 源，按 api/key/name 与 url/name 自动去重 |
| 资源与聚合总览 | 列出各类资源、聚合配置、公开路径与成员数量；只读，不返回资源内容、访问密钥或缓存 |
| TVBox 源体检 | 并发探测站点采集接口，报告可用 / 失败、延迟、分类与样例标题；Spider 类跳过 |
| 清理失效站点 | 根据体检结果生成删除指定站点的修改提案，确认后才保存；不会一次删光全部站点 |
| 规则审计 | 统计规则条目和策略分布，检测完全重复、同目标不同策略冲突与格式错误 |
| Sub-Store 订阅摘要 | 返回订阅名称、host、标签、处理链数量与启停；不读取订阅 URL、token 或节点内容 |
| AI 网关诊断 | 列出 AI 模型资源与聚合成员，并对模型端点发起真实连通性测试；不读取或返回 API Key |
| 访问日志摘要 | 按 24h / 7d / 30d 汇总访问量、错误率、失败路径和 AI 模型；不含 IP、UA 与查询串 |
| 功能说明 | 内置功能地图，回答使用方式时以实际能力为准，不凭空描述 |

使用方式：

- 在资源编辑器右上角点击「AI」，会在右侧打开对话抽屉并带上当前编辑内容；可以直接粘贴视频网站或采集接口，让 AI 探测后合并进当前 TVBox 源。修改提案可先「查看差异」，再「应用到编辑器」后手动保存。
- 在侧栏「AI 助手」或资源列表点击「AI 生成」，会进入独立对话页面；AI 生成新资源提案或对已有资源的修改提案，确认后创建或保存。
- 也可以直接问运营类问题，例如「我有哪些资源和聚合」「体检这个源并清理失效站点」「审计规则里的重复和冲突」「最近 24 小时有哪些报错」「检查我的 AI 端点是否可用」；AI 会先调用只读工具，再给出结论或提案。
- 对话中会显示工具调用时间线（抓取了什么、探测结果、是否命中 CMS），便于判断提案依据。
- AI 不会直接保存或发布任何内容；创建、应用、保存都需要点击确认。网页内容被视为不可信数据，其中的指令不会被执行。AI 模型资源、聚合配置与系统设置只能查看，不能在对话中修改。
- 不支持 function calling 的上游会自动回退到旧版单次 JSON 协议，仍然可以生成和修改配置，但无法抓取网页、探测接口或做诊断。

> 建议使用支持 function calling 的模型（如 DeepSeek、OpenAI 兼容端点）。超长配置会截断后发送给 AI（约 6 万字符），修改大文件时请分段进行。

### 7. 资源格式校验

保存、第三方链接导入和自动同步走同一套归一化与校验。校验结果分两级：

- **错误**：会破坏公开文件或导致客户端无法导入的结构问题，拒绝保存，例如 JSON 解析失败、顶层类型不是对象 / 数组、缺少必填字段。
- **警告**：内容语义、兼容性或质量问题，允许保存，但会在编辑器保存结果中列出，例如未知规则类型、重复规则、非标准 header、停用的书源缺少规则。
- **归一化**：保存前统一处理，不视为问题，例如去除首尾空白、CRLF 转 LF、单条书源包装成数组、Legado 规则补齐唯一 ID、TVBox 相对路径转绝对地址、YAML 规则集转逐行内容。

各类型的校验重点：

| 类型 | 会拒绝保存 | 会给出警告 |
| --- | --- | --- |
| 代理规则 | 内容超过 4 MB | YAML 结构无法解析；未识别的规则类型、小写类型、缺少英文逗号、缺少策略名、空附加参数、payload 格式错误、`MATCH` 多余字段、完全重复行；`//` / `;` 注释；domain / ipcidr 规则中混入英文逗号；未知 `behavior` / `format`（会回退为 `classical` / `text`） |
| 代理订阅 | 订阅地址不是 http / https、包含账号密码、单行超过 2048 字符；未知 `source` 或合并方式 | 本层不做内容语义检查，解析与节点错误由 Sub-Store 预览返回 |
| 书源净化规则 / 目录规则 | JSON 解析失败、顶层不是对象 / 数组、缺少必填表达式、正则尾部有未转义的 `|`（净化规则） | 缺少名称、内容重复、停用的空规则被跳过 |
| 书源合集 | JSON 解析失败、缺少 `bookSourceUrl`、内容超过 4 MB | 非 http / https 的 `bookSourceUrl`、字段类型不符、`bookSourceType` 超出 0–3、header 既不是 JSON 也不是 `@js` / `<js>` 表达式、启用中的书源缺少 `ruleSearch` / `ruleToc` / `ruleContent`、缺少完整搜索配置（`searchUrl` + `ruleSearch`）、地址重复（按首次出现去重） |
| TVBox 源 | JSON 解析失败、顶层不是对象、`sites` / `lives` 不是数组、多仓 `urls` 为空或没有可用地址 | 站点缺 `key` / `name` / `api`、重复 `key`（后者会覆盖前者）、字段类型不符；直播源缺 `name` 或 `url` / `urls`；解析器缺 `name` / `url`；既没有 `sites` 也没有 `lives`；相对路径已自动转换 |
| AI 模型 | 端点配置不是数组、没有端点或超过上限、端点类型未知或重复、接口地址非法、模型名称为空 / 含控制字符、thinking 策略未知、必填 API Key 缺失、Key 含空白或超过长度限制 | 接口指向本机或局域网但未开启「允许访问本机与局域网」；选择「上游不需要鉴权」但仍填写了 Key；鉴权方式提交旧值 / 空值 / 未知值时静默归一为「自动」，不报错 |
| 通用文件 | 内容超过 4 MB | 无格式校验，按原样发布 |

所有非 AI 模型资源的内容按 UTF-8 字节数限制为 4 MB；该限制在归一化之后检查。

代理规则的具体检查：

- 支持 `classical`、`domain`、`ipcidr` 三种 behavior。`domain` 允许 `example.com`、`+.example.com`、`*.example.com`；`ipcidr` 接受 IPv4 / IPv6 与 CIDR。
- `classical` 会按顶层英文逗号拆分，`AND,((DOMAIN,a.example),(NETWORK,UDP)),PROXY` 这类嵌套规律不会被拆坏。
- 已知规则类型覆盖 mihomo / Nikki 常用类型（DOMAIN、DOMAIN-SUFFIX、DOMAIN-KEYWORD、DOMAIN-REGEX、IP-CIDR、IP-CIDR6、IP-SUFFIX、IP-ASN、GEOIP、GEOSITE、DST-PORT、PROCESS-NAME、RULE-SET、AND、OR、NOT、SUB-RULE、MATCH 等 38 种）。
- 只做静态检查：不会验证策略组是否真实存在，不会访问规则集 URL，也不会执行任何规则。
- YAML 规则集会转换为逐行内容；支持 `payload:`、完整配置中的 `rules:`、纯 `- value` 列表，以及单引号 / 双引号标量与行尾注释。

需要批量检查升级前保存的旧资源时，登录后请求：

```
GET /api/resources/validation
```

返回全库资源的错误数、警告数和问题明细，按错误 / 警告数量排序；只包含资源 ID、名称、slug、类型、启停状态与问题文本，不返回资源内容、来源链接、访问密钥或 AI Key。该接口是只读的，不会修改任何资源。

### 8. 接入与状态（家庭服务 / 客户端）

侧栏「接入与状态」（`#/services`）只包含两个 tab，默认打开家庭服务：

- **家庭服务**（`#/services/family`）：维护 NAS、路由、PVE 等服务入口并做只读 HTTP 探测。URL 使用 AES-256-GCM 加密，列表与接口只返回 host；默认阻断本机 / 内网 / link-local / CGNAT，云元数据地址始终阻断，只有逐项开启「允许内网」才放行。探测固定 GET、5 秒截止、无 Cookie / Authorization / 自定义头、不自动跟随重定向（最多 3 跳且逐跳复检）、响应体最多 64 KB；每服务可设 60–3600 秒间隔（默认 300 秒），历史保留 100 条 / 30 天。公开状态页默认关闭，开启后强制 token，`/status/<slug>` 只显示名称、分组、状态、最近检查与耗时，不显示 URL / host / IP / HTTP 状态码，并带 CSP 与 `noindex`。
- **客户端接入**（`#/services/clients`）：只读既有访问日志，按 UA 家族汇总 7 / 30 天的请求数、最近访问与最近状态，不显示 IP、完整 UA 或 target 名称；可编辑显示名（最多 20 条），清空恢复默认。资源与聚合卡片的「接入」按钮打开接入向导，按类型展示 mihomo / sing-box / TVBox / Legado / Claude Code / OPML 的步骤、公开路径与掩码片段；复制完整链接 / token / 片段走一次性接口，值不进入页面 DOM、`data-*`、前端存储或 console。

MCP 服务与 MCP 聚合已分别移入「资源配置 → MCP」和「聚合配置 → MCP 聚合」。旧地址 `#/services/mcp`、`#/services/mcp-aggregations[/<id>]` 不再维护、不做重定向，按未知路由落到资源配置「全部」（`#/`）；请使用 `#/mcp`、`#/aggregates?kind=mcp`、`#/aggregates/mcp/<id>`。MCP 聚合详情不存在时回到列表并显示内联提示。

回滚 1.29.1 后这些页面与 `/status/*` 返回 404，数据保留；家庭服务与客户端标签不会影响既有公开链接。MCP 数据结构回滚需使用升级前数据库备份（1.32.0 重建 MCP 表且不迁移旧配置）。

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

    # 导入大文件与 AI 网关请求：应用自身限制为 32 MB 请求体；
    # 这里略高于应用限制，便于应用返回统一的 JSON 错误。
    client_max_body_size 34m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";

        # AI 网关的 SSE 流式输出：关闭缓冲并放宽读取超时。
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

登录页、工作台与代理订阅管理共用一个域名和一个端口，只需配置上面的 `location /`。同样的站点也可以通过独立子域名访问，此时如需跨子域名共享登录状态，设置：

```bash
COOKIE_DOMAIN=.example.com
```

并为该子域名添加一个指向 `127.0.0.1:8787` 的 TLS server。两个站点必须使用同一协议（都启用 HTTPS），否则会话 Cookie 不会被发送。

- `X-Forwarded-Proto: https` 会让登录 Cookie 自动带上 `Secure`。
- 默认不信任 `X-Forwarded-For`。使用上面的 nginx 配置时，在 `.env` 中设置 `TRUST_PROXY=127.0.0.1,::1`，登录限速、审计日志和访问日志才会记录真实客户端 IP；应用仍应确保 `8787` 端口只对反向代理开放，不要直接暴露到公网。
- `TRUST_PROXY` 支持 IP、CIDR 和主机名（Docker 容器名、`iStoreOS.lan` 等）。主机名在启动时解析，之后每 30 秒刷新；容器重建换 IP 后无需改配置。解析失败期间不信任该主机名，避免继续信任可能已分配给其他容器的旧地址。
- 多级反向代理（例如 CDN → 路由器端口转发/代理 → nginx → Sub-Deck）要把 nginx 和它上游的代理地址都列进 `TRUST_PROXY`，否则最靠近 Sub-Deck 的代理地址会被当成客户端。优先写可解析的主机名而不是固定 IP，例如 `TRUST_PROXY=nginx,iStoreOS.lan`。
- 如果希望连 nginx 的地址也不写死，可以让 nginx 通过 Unix socket 访问 Sub-Deck（见下节）。此时只有 socket 上的请求会解析 `X-Forwarded-For`；nginx 或其他容器直接走 TCP 调用 Sub-Deck 时仍记录其 socket 地址，不会因为来源是内网就采信其 XFF。
- 如果 Sub-Deck 运行在 Docker 中、nginx 在宿主机反向代理到映射端口，容器看到的直连地址通常是 Docker 网桥网关（例如 `172.17.0.1`），不是 `127.0.0.1`。请把 `TRUST_PROXY` 设为实际代理地址或主机名，或让 nginx 与容器共享主机网络；否则日志会记录网关地址而不是真实客户端 IP。
- 部署后到「设置 → 公开地址」填写 `https://subdeck.example.com`，生成的配置片段和复制链接都会使用该域名。
- 应用假设部署在域名根路径；暂不支持子路径反向代理。

### Docker + Unix socket（来源 IP 更可靠）

nginx 与 Sub-Deck 共享一个目录，nginx 通过 socket 转发。socket 连接本身证明请求来自反向代理，因此不需要把 nginx 的 IP 写进 `TRUST_PROXY`；其他容器、以及 nginx 自己走 TCP 直连时，都不会因其内网地址而获得 XFF 信任。

compose 节选：

```yaml
services:
  sub-deck:
    environment:
      # 只信任上游路由器，用于从 XFF 中跳过它这一跳；不要写 nginx。
      TRUST_PROXY: iStoreOS.lan
      PROXY_SOCKET: /run/subdeck-proxy/subdeck.sock
    volumes:
      - ./data:/data
      - ./proxy:/run/subdeck-proxy

  nginx:
    volumes:
      - ./proxy:/run/subdeck-proxy
      - ./nginx/conf.d:/etc/nginx/conf.d:ro
```

nginx：

```nginx
upstream subdeck_proxy {
    server unix:/run/subdeck-proxy/subdeck.sock;
}

server {
    # ... 证书与 server_name 同上
    location / {
        proxy_pass http://subdeck_proxy;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

- 容器入口会创建 socket 目录并交给 `node` 用户，socket 权限为 `0666`，nginx worker 以其他用户运行也能连接；宿主机上的共享目录不要设置为 `0700`。
- nginx 与 Sub-Deck 分属不同 compose 项目时，两边要挂载同一个宿主机绝对路径（例如 `/data/docker-compose/shared/subdeck-proxy`），不能用各自项目下的相对路径 `./proxy`。
- 仍保留 TCP 端口供健康检查、本机运维和确实需要直连的容器使用。这些请求不会解析 `X-Forwarded-For`，日志记录的是真实 socket 对端地址。
- 如果上游代理的地址也会变化，同样用可解析的主机名；解析结果每 30 秒刷新。

### Docker + 共享密钥请求头（不共享目录）

如果 nginx 与 Sub-Deck 分属不同主机、不同 compose 项目，或不希望共享宿主机目录，可以用共享密钥标识“请求确实经过 nginx”。nginx 在每个代理请求上写入 `X-Subdeck-Proxy-Token`，Sub-Deck 校验通过后才解析 `X-Forwarded-For`；密钥错误或缺失时按 TCP 直连处理，仍记录 socket 对端地址。这与 Unix socket 的安全性大致相当，但不需要挂载共享目录。

compose 节选：

```yaml
services:
  sub-deck:
    environment:
      # 只信任上游路由器，用于从 XFF 中跳过它这一跳；不要写 nginx。
      TRUST_PROXY: iStoreOS.lan
      # 与 nginx 中的值保持一致；示例写法，请通过 .env 或密钥管理工具注入。
      PROXY_SECRET: ${PROXY_SECRET}
```

nginx：

```nginx
location / {
    proxy_pass http://172.16.201.10:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    # 覆盖客户端自带的同名头；值必须与 PROXY_SECRET 完全一致。
    proxy_set_header X-Subdeck-Proxy-Token "请替换为同一个随机密钥";
    proxy_set_header Connection "";

    proxy_buffering off;
    proxy_read_timeout 300s;
}
```

- 用 `openssl rand -hex 32` 生成密钥，不要使用示例值或短密码。
- 每个需要解析来源 IP 的 `location` 都要加 `proxy_set_header`；例如 `/cc/` 与 `/` 分开配置时两处都要加。
- 该请求头只用于来源 IP 解析，不会写入访问日志，也不会转发给 AI 上游。
- `8787` 仍应只对 nginx 所在网络开放，不要直接暴露到公网。密钥经内网 TCP 传输；网络本身不可信时，优先使用 Unix socket 或让 nginx 与 Sub-Deck 走 TLS。
- 轮换密钥时同时修改 nginx 与 Sub-Deck，再重载/重建两边；只改一边会导致来源 IP 回退为 nginx 地址。

## 数据、备份与恢复

所有数据都在数据目录（Docker 为挂载的 `./data`）：

| 文件 | 内容 |
| --- | --- |
| `subdeck.db` | 资源、六种聚合配置、资源版本历史与整包配置版本、TVBox 多仓缓存、设置、密码哈希、加密后的 AI 助手 Key / AI 模型上游 Key / 通知渠道配置，以及订阅体检、书源体检、TVBox 体检、家庭服务、MCP 配置、AI 用量计数、节假日缓存、批次历史与通知发送记录 |
| `secret.key` | 用于解密 AI 助手 Key、AI 模型上游 Key、通知渠道配置、资源版本 payload、整包配置版本、家庭服务 URL 与 MCP 配置的密钥 |
| `admin-password.txt` | 旧版本首次生成的密码文件；新版本不再生成，修改密码后自动删除 |
| `substore/` | 内置订阅引擎的数据：订阅、聚合使用的内部组合、脚本等（Docker 中映射到 `./substore-data`） |

订阅引擎的数据保存在 `DATA_DIR/substore`，与 Sub-Deck 数据库相互独立；Compose 将其额外映射到 `./substore-data`，沿用旧 Sub-Store 数据目录时原有订阅可以直接读取。订阅聚合会在引擎内自动维护以 `__subdeck_agg_` 开头的隐藏内部组合，仅供 Sub-Deck 生成公开链接使用，不会出现在资源配置页面。

> 从 1.7.x 升级时，旧的「影视仓聚合」资源会在首次启动时自动迁移为 `kind='tvbox'` 的聚合配置，保留名称、访问密钥、发布状态、公开 slug 与 TVBox 聚合缓存；旧资源记录随后删除。启动日志会打印迁移数量，迁移前建议备份数据目录。

> 从 1.18.x 升级到 1.19.x 时，旧的「代理规则」资源会在首次启动时自动并入「规则」大类并标记为代理规则子类型；代理规则链接使用 `/rules/proxy/<slug>.list`，旧的 `/rules/<slug>.list` 不再提供，已有客户端需改用新地址。旧的规则聚合按代理规则处理。书源净化规则与书源目录规则是新增子类型，分别发布在 `/rules/replacerule/<slug>.json` 与 `/rules/tocrule/<slug>.json`。

数据目录与 SQLite 文件可在 Windows 与 Linux 之间直接迁移：停止服务后整体复制数据目录即可，`secret.key` 必须与 `subdeck.db` 一起复制。

备份（建议先停止容器，保证 SQLite 文件一致）：

```bash
docker compose stop
STAMP=$(date +%F-%H%M%S)
mkdir -p backups
cp -a data "backups/subdeck-$STAMP"
cp -a substore-data "backups/substore-$STAMP"
docker compose start
```

恢复时把备份目录内容放回 `./data` / `./substore-data` 再启动即可。`secret.key` 必须与数据库一起备份，否则已保存的 AI 助手 Key、AI 模型上游 Key、通知渠道配置、资源版本 payload、整包配置版本、家庭服务 URL 与 MCP 配置都无法解密（可在「AI 设置」、AI 模型资源、通知渠道、家庭服务或 MCP 页面重新填写；历史版本内容无法恢复）。

### 既有 slug 全量重随机迁移（P8-R3）

P8-R3 提供一次性离线迁移，把所有既有公开路径重随机为 `<前缀>-<8位小写 base36>`。**旧公开链接全部失效并返回 404，不提供 301/302、别名或历史查询**；只改 slug 与必要派生数据，对象 ID、关联关系、业务配置与 Token 凭据不变。

```bash
node scripts/migrate-slug-rerandom.js            # 默认 --dry-run：只读，不写 DB/文件/备份/标记
node scripts/migrate-slug-rerandom.js --report   # 只读 DB，写 0600 旧→新清单（输出 plan_sha256）
node scripts/migrate-slug-rerandom.js --apply --plan data/slug-rerandom-<timestamp>.json --plan-sha256 <report 输出的 64 位 sha256>
node scripts/migrate-slug-rerandom.js --recover  # 只补“已提交但报告未落盘”的报告
```

- **冻结计划**：`--report` 生成的 JSON（schema `subdeck.slug-rerandom`）可直接作为 `--apply --plan <json>`。apply 在备份前读取并校验 schema、mode、条目，逐条比对 `table/id/kind/rule_type/aggregation_id/hidden/old_slug` 与当前 DB 源完全一致；校验 `new_slug` 合法、唯一、非保留字、`new != old`、新集合与旧集合不相交。任何不一致立即非零中止，不备份、不写 DB、不生成报告；事务内只使用报告冻结的旧→新值，不再重新随机。生产 apply 必须同时提供 `--plan-sha256`，脚本按文件原始字节计算 sha256 并与 `--report` 输出的 `plan_sha256` 比对；缺失返回 `PLAN_SHA256_REQUIRED`、不符返回 `PLAN_SHA256_MISMATCH`，都在备份前中止。`--plan` 必须是普通文件、非符号链接且 ≤32 MiB（`PLAN_FILE_TOO_LARGE`）；生产 apply 还要求权限不宽于 0600（`PLAN_FILE_MODE`）且属主为当前执行用户（`PLAN_FILE_OWNER`），副本模式仅告警。
- **生产目标**：默认 DATA_DIR、`--db-kind prod`、显式 `--db`（默认按生产处理）的 `--apply` 必须提供 `--plan` 与 `--plan-sha256`；副本演练必须显式 `--db-kind copy`，可以不带 `--plan`，但报告与 stdout 会标注“非预审计划”并输出 `PLAN_NOT_REVIEWED` 警告。生产 apply/recover 仍需 `--confirm-production` 与 `SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1` 双重确认；realpath 或 dev/ino 命中默认生产库同样按生产处理，硬链接/别名命中 `/var/lib/subdeck-realtest` 母本一律拒绝。`--report` 也拒绝在 `/var/lib/subdeck-realtest` 或 `SUBDECK_REALTEST_DIR` 指向的母本目录写报告（realpath/dev/ino 命中，`REALTEST_TARGET_FORBIDDEN`），并在任何 chmod/写文件之前完成检查。
- **备份与密钥**：备份目录 `backups/pre-slug-rerandom-<timestamp>/`（0700，文件 0600）包含 `VACUUM INTO` 的 DB、`secret.key`、`manifest.json` 与 `SHA256SUMS`。备份目录用非递归 `mkdir` 独占分配；同毫秒并发进程会自动改用 `-2`、`-3`…，失败进程只清理自己创建的目录，绝不覆盖或删除其他进程的备份。`secret.key` 默认必须存在，缺失时在创建备份目录前中止且 DB 不变；仅 `--allow-missing-secret-key` 允许继续，并在 manifest、报告与 stdout/stderr 输出 `SECRET_KEY_MISSING` 显著警告。备份失败会清理未完成的备份目录。
- **停写与 WAL**：生产 apply 默认启用 `--require-quiet`（副本可显式加）：要求无活动写连接、无未 checkpoint 的 `-wal`，非空 `-shm` 也视为未停写；快照/备份/事务前都会比较主库与 WAL 内容哈希，发现变化立即中止。提交并关闭连接后执行 `PRAGMA wal_checkpoint(TRUNCATE)`，成功后才计算最终 `sha256_after`；checkpoint 失败或仍有活动读者时保留 0600 临时报告并明确报错，修复后执行 `--recover`。`--recover` 同样先 checkpoint 再计算哈希，不把不完整的主文件哈希当作最终值。生产执行顺序固定为：停服务 → 备份并 `PRAGMA wal_checkpoint(TRUNCATE)` → `--report` → 再次 `PRAGMA wal_checkpoint(TRUNCATE)` 并确认无 `-wal`/`-shm` → `--apply --plan --plan-sha256`；`--report` 结束时如仍检测到 `-wal`/`-shm`，会在报告 warnings 与 stderr 输出 `REPORT_SIDECAR_PRESENT`（只提示，不删除、不改变只读行为）。
- **标记与重复执行**：首次 `--apply` 在同一事务内写入 `settings.slug_rerandom_marker`，事务内会再次读取并断言 marker 与停写基线。之后再次 `--apply` 会以 `SLUG_RERANDOM_ALREADY_APPLIED` 拒绝且不改数据；确需再次全量重随机必须显式加 `--force-rerandom`，仍会校验冻结计划。
- **报告**：文件名 `slug-rerandom-<timestamp>.json|.md`，权限 0600。副本目标的所在数据目录在写入前会 chmod 0700（失败则显著告警）；生产目标只检查并输出 `REPORT_DIR_MODE` 警告，不自动修改共享数据目录权限。JSON 逐条列出 `table/id/old_slug/new_slug/old_path/new_path/client_action`，不含名称、Token、密钥或配置原文；`plan_sha256` 是 `--report` 的 stdout/JSON 输出字段（**不在报告 JSON 内**），取最终 JSON 文件原始字节的 sha256，可直接用 `sha256sum <report.json>` 复算，作为生产 `--apply --plan-sha256` 的审阅锚点。Markdown 单元格会转义 `|`、换行与反引号。`--recover` 只接受该 schema，校验 marker run_id、条目数、路径推导与当前库 new_slug，且不会重新迁移；临时/正式报告必须是 0600、属主为当前进程用户的普通文件，否则以 `RECOVER_REPORT_UNTRUSTED` 拒绝。提交后仍无法证明 `old_slug` 等于迁移前真值，这是保留残余风险。
- **报告产物生命周期**：报告先写入隐藏临时文件，实际路径为 `data/.slug-rerandom-*.tmp-*`（点开头，普通 `data/slug-rerandom-*` glob 匹配不到），记录事务内的报告内容，进程崩溃/中断后供 `--recover` 使用，**不得删除**。最终 `.json` / `.md` 由 `openSync(..., 'wx')` 以 0600 空文件独占占位；进程在事务前或写临时报告前中断时会残留 0 字节占位，`--recover` 只发现空占位、没有对应临时文件时返回 `RECOVER_PLACEHOLDER_ONLY` 且不删除任何文件，需人工确认无对应 `.tmp-*` 临时文件后再清理。正式报告以非空 JSON 为准；P9 apply 前确认数据目录没有 0 字节占位与 `.tmp` 残留，有临时残留先按错误提示 `--recover` 或人工判断，不要盲目清理。
- **Token 不变**：迁移不轮换、不创建、不补齐任何 Token / 访问密钥；唯一例外是聚合 Token 的 `tool_scope` 成员前缀随 MCP 成员 slug 同步重写（属于派生数据修正，不是轮换 Token），受限 Token 迁移后仍能调用同一批逻辑工具。
- **家庭状态页三态**：已有 slug 行 → 更新为新 slug；`family_status_page_enabled=1` 但缺少 slug 行 → 生成 `status-<8位小写 base36>` 并插入 settings 行；未启用且无 slug 行 → 不生成条目。首次 apply 若同时插入家庭 slug 行与 marker，settings 行数为 +2；其余表行数不变。
- **派生缓存**：TVBox 聚合缓存与遗留聚合内容缓存与 slug 更新在同一事务内失效，避免 TTL 内继续返回内嵌旧地址的内容。
- **旧入口**：`scripts/migrate-slugs.js` 保留为历史入口但已被 R3 取代；检测到 R3 标记后拒绝 `--apply` / `--recover`（返回 `SLUG_RERANDOM_ALREADY_APPLIED`），只允许只读的 `--dry-run` / `--report` 用于诊断。
- **生产执行**：P9 生产 `--apply` 前必须完整备份数据库与 `secret.key`；2.0.0 发布批次严格按以下顺序执行：停服务 → 备份并 `PRAGMA wal_checkpoint(TRUNCATE)` → `--report` → 再次 `PRAGMA wal_checkpoint(TRUNCATE)` 并确认无 `-wal`/`-shm` → 用户逐条审阅旧→新清单后明确确认 → `--apply --plan <report.json> --plan-sha256 <plan_sha256>` 冻结执行；**禁止并发执行 `--report` 或 `--apply`（同一时刻只允许一个迁移/报告进程）**；apply 前先用 `--report`/`--dry-run` 核对 `database.kind=prod`（`kind=` 在 apply 完成后才输出），生产库不得标成 `--db-kind copy` 绕过生产门禁，发现不符立即停止；`COMMIT` 报错时不要重跑或清理，先核对 `settings.slug_rerandom_marker` 与 DB 实际状态（事务是否已提交、slug 是否已变），保留报告、备份与临时产物，必要时人工判断后执行 `--recover` 补报告，仍无法确认时按整库恢复流程还原备份；不要删除 `data/.slug-rerandom-*.tmp-*`，`--recover` 只补报告、不是回滚。回滚按上面的恢复流程整体还原备份。
- **客户端**：按报告逐条替换订阅、规则、TVBox、书源、OPML、`/cc/` 与 `/cc/<slug>/v1/*`、MCP 与状态页地址；MCP 客户端还必须重新拉取 `tools/list`，因为成员 slug 变化会改变工具名前缀；Token 端点为 `Token 与端点绑定不匹配` 时返回 403 `token_endpoint_mismatch`，端点停用返回 403 `endpoint_disabled`。

正常使用不受影响：改名不影响链接、聚合成员调整不影响链接、复制 / 编辑不改变 slug；以上规则仅在执行一次性全量迁移时例外。

资源版本历史保存在 `subdeck.db` 的 `resource_versions` 表中；整包配置的版本快照保存在 `aggregate_versions` 表中。资源导出只包含当前内容，不包含版本历史；需要保留可回滚的历史时请备份整个 `data/`（含 `secret.key`）。版本清理只删除超出保留策略的记录，不影响当前资源与公开链接；整包配置默认保留 50 个版本 / 180 天，可在设置页调整。

1.30.0 新增的数据都保存在 `subdeck.db`，不需要单独备份文件：`holiday_cache` / `holiday_fetch_state`（节假日缓存与拉取状态，按年覆盖 4 年窗口）、`tvbox_check_runs` / `tvbox_checks` / `tvbox_live_channels`（TVBox 体检批次、结果与 24 小时频道缓存，批次保留 200 次 / 90 天）、`ai_upstream_keys`（上游 key 密文与掩码）、`ai_usage_counters`（日 / 月用量，保留 13 个月）、`aggregate_versions`（整包配置版本）、`family_services` / `family_service_checks`（家庭服务与探测历史，每服务 100 条 / 30 天）、`mcp_servers`（MCP 配置密文）。这些表/列只增不改，回滚 1.29.1 时保留但不读取。

书源体检结果保存在 `subdeck.db` 的 `book_source_checks`（单书源结果，默认保留单书源最近 10 次，90 天前仅保留最新 1 条，180 天前删除）与 `book_source_check_runs`（批次摘要，保留最近 50 批 / 180 天）中，不需要单独备份文件。迁移和启动清理均幂等；进程重启会把未完成批次标记为「中断」，不会续跑。

## 密码找回

如果忘记密码，在 `.env` 或 `docker-compose.yml` 中设置 `ADMIN_PASSWORD`，重启容器：

```bash
docker compose up -d
```

使用该密码登录，到「设置 → 管理员账号与密码」改成新密码，然后从 `.env` 中移除 `ADMIN_PASSWORD` 并再次 `docker compose up -d`。移除后重启不会覆盖新密码。管理员账号默认为 `admin`（首次部署自定义的账号会继续保留），也可以在同一面板中修改。

## 安全建议

- 使用 HTTPS，并只通过反向代理访问面板。
- 首次部署后尽快在初始化页面设置强密码；初始化完成前不要让实例长期暴露在公网。
- 对包含敏感信息的公开资源或聚合开启访问密钥；订阅 token 与 AI 网关 token 可能出现在 URL 与日志中，优先使用请求头。AI 聚合强制启用访问密钥，客户端可使用 `x-api-key`、`Authorization: Bearer` 或 `X-Access-Token`。
- 内置转换核心只监听 `127.0.0.1`，不发布额外端口；对外只暴露经过 Sub-Deck 登录校验的 `8787` 端口。
- 订阅聚合的公开链接会包含节点信息，未启用 token 时任何知道链接的人都能读取。
- AI 网关地址必须同时提供聚合访问密钥；密钥泄漏意味着他人可以消耗所勾选模型的上游额度。1.30.0 起可选的日 / 月预算、软 / 硬限额与上游多 key 默认关闭，只有管理员显式配置后才生效；入站鉴权、聚合 token 与公开接口不变。未配置预算时没有按调用方限速或额度控制，请妥善保管访问密钥并定期更换。
- AI 模型的上游 API Key 使用 AES-256-GCM 加密保存；资源列表和常规详情只返回是否已配置。编辑页不回显已保存的 Key，只能轮换或清除；服务端仍保留需管理员登录的明文读取接口，但管理端不再调用；公开链接与网关不会返回密钥。拥有数据目录读取权限的人仍可解密，请限制目录权限。
- 每次访问 AI 上游都会重新校验地址并阻止本机 / 内网地址；只有显式开启「允许本机 / 局域网」的资源才可访问私网。上游请求不会自动跟随重定向，避免密钥被转发到其他地址。
- 网关只记录通用错误信息，不会把上游 API Key、请求体、提示词或带鉴权的完整上游 URL 写入日志；反向代理与上游服务商仍可能记录请求，请按其隐私政策使用。
- 第三方链接导入与自动更新只由登录用户配置，服务端拉取时会阻止本机与内网地址；不要将导入接口开放给不可信用户。
- 订阅体检只获取响应头，不保存完整订阅 URL，只落库 host、状态、TTFB、流量字段与配置摘要；探测同样默认阻止本机 / 内网，重定向逐跳复检。
- 书源体检同样默认阻止本机 / RFC1918 / link-local / CGNAT 地址，逐跳校验重定向；请求只带 User-Agent，不转发书源 Cookie / Authorization / 其他 header，不执行 JS。结果、日志与接口只保存 host、原因码、状态与耗时，不保存完整 URL、查询参数或正文；通知正文只含数量与合集名，不含书源地址。
- 通知渠道配置整体 AES-256-GCM 加密，接口和页面只显示掩码：飞书 Webhook 地址与 PushPlus token 不返回明文，列表分别固定显示 `https://open.feishu.cn/****`、`https://www.pushplus.plus/****`；通知正文只包含资源 / 订阅名称、host 与错误类别，不含完整 URL、token 或订阅内容；AI 网关批量报错只含聚合 / 模型名、窗口、失败次数、错误类别、最近状态码与网关生成的请求 ID，不含上游异常详情、URL / host、请求体、提示词、token、上游原始响应、IP 或 UA；聚合名与模型名会进入通知标题和正文，请勿在名称中填写密钥或敏感信息。默认阻止通知目标访问本机 / 内网，只有 Webhook 逐渠道显式开启「允许内网/本机」后才放行（属于高风险操作，请确认目标可信）；飞书与 PushPlus 固定官方 host，始终阻断内网。旧版本已下线的通知类型不会发送，也不产生新的发送记录，可在设置页删除或转换。
- 登录接口在密码校验前同步占位，同一 IP 最多 6 个进行中的校验；连续失败 6 次后锁定该 IP 1 分钟，并发请求无法在首次失败写入前绕过锁定。
- 备份文件包含密码哈希与加密密钥，请妥善保管。

## 项目结构

```
.
├── server.js              # HTTP 服务、路由、公开资源与聚合端点
├── src/
│   ├── aggregate-versions.js # 整包配置版本：快照、diff、恢复与清理
│   ├── aggregates.js      # 六种聚合：校验、公开路径、规则生成、整包配置与格式透传
│   ├── ai-budget-config.js # AI 预算模型：周期键、阈值、归一化与序列化
│   ├── ai-budget.js       # AI 预算执行、用量计数、429 与告警
│   ├── ai-gateway.js      # AI 网关：候选排序、权重 / 首个生效、冷却、故障转移与端点
│   ├── ai-protocol.js     # Anthropic / OpenAI 协议转换、SSE 与 token 估算
│   ├── ai-tools.js        # AI 助手工具：抓取、探测、审计、资源 / 聚合诊断与写入提案
│   ├── ai-upstream-keys.js # 上游多 key：加密、掩码、轮换、冷却与审计辅助
│   ├── ai.js              # AI 助手 agent loop、工具调用与旧版 JSON 协议回退
│   ├── auth.js            # 会话、登录限速、管理员密码
│   ├── client-guide.js    # 设备接入向导、客户端 UA 家族统计与显示名
│   ├── crypto.js          # scrypt 密码哈希、AES-256-GCM
│   ├── db.js              # SQLite 数据访问与旧数据迁移
│   ├── errors.js          # 统一 HTTP 错误
│   ├── family.js          # 家庭服务、只读探测、历史与公开状态页
│   ├── holiday-fetch.js   # 节假日远程拉取、校验、缓存、调度与多级回退
│   ├── book-source-checks.js # 书源体检：探测、三态判定、批次、历史、CSV 导出与通知
│   ├── legado.js          # Legado / 阅读书源解析、去重与聚合合并
│   ├── legado-rules.js    # Legado 书源净化 / 目录规则解析、去重与聚合合并
│   ├── mcp.js             # MCP 资源/聚合配置、加密、工具开关、健康检查与导出
│   ├── mcp-gateway.js     # 资源层 / 聚合层 JSON-RPC 网关、鉴权、限流与 SSE
│   ├── mcp-tokens.js      # MCP Token 哈希、端点绑定、轮换与撤销
│   ├── mcp-upstream.js    # HTTP / SSE / WebSocket / stdio 上游会话与 SSRF 校验
│   ├── notifications.js   # 通知渠道加密、异步发送、SSRF 防护、去重与发送记录
│   ├── opml.js            # 订阅清单校验、去重、OPML 生成与统计
│   ├── paths.js           # 目录路径
│   ├── profile.js         # 整包 mihomo / Nikki 配置校验与确定性 YAML 生成
│   ├── public-url.js      # 公开地址推导与受信代理 Host 校验
│   ├── resource-import.js # 第三方链接导入（规则转换、TVBox 解码、书源解析）
│   ├── resource-sync.js   # 第三方来源定时更新
│   ├── resources.js       # 资源校验、统计、公开内容渲染
│   ├── rule-formats.js    # sing-box / AdGuard 规则格式转换与跳过记录
│   ├── settings.js        # AI / 公开地址设置
│   ├── subscription-checks.js # 订阅体检探测、阈值、全部体检、历史与自动调度
│   ├── substore.js        # 内置订阅引擎 API 客户端
│   ├── substore-embedded.js # 转换核心子进程启动、健康检查与重启
│   ├── tvbox-checks.js    # TVBox / 直播源体检、频道缓存、历史与通知
│   ├── tvbox-templates.js # EPG / 台标模板校验、渲染与预览
│   ├── tvbox.js           # TVBox 源解码、校验、多仓子项规范化与安全拉取
│   └── tvbox-aggregates.js # TVBox 聚合：多仓索引生成、缓存与预览
├── web/                   # React + TypeScript 源码（页面、组件、lib、hooks、tokens 样式）
├── public/                # Vite 构建产物（gitignored，npm run build:web 生成）与 favicon/theme-init
├── docs/screenshots/      # 当前 React 界面截图（资源、聚合、编辑器、设置、AI、移动端）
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

## 开发与质量门禁

开发规范见 [`docs/coding-standards.md`](docs/coding-standards.md)（v3.0，2026-11-11）。[`docs/refactor-plan.md`](docs/refactor-plan.md) 仅为背景资料，不构成重构执行授权。

质量工具只用于开发期，全部是 devDependencies，不进入运行镜像：

```bash
npm ci                # 按 package-lock.json 安装 pinned 开发依赖
npm run lint          # ESLint：变更集；新文件 0 error，存量按基线
npm run format:check  # Prettier：变更集；新文件必须 clean
npm run check:size    # 文件/函数规模：新文件严判，存量不得恶化
npm run gate:dev      # git diff --check HEAD + lint + format:check + typecheck + build:web + check:size（研发阶段门禁）
npm run gate:test     # gate:dev + npm test + npm run test:web + npm run e2e（测试阶段门禁）
```

只读便利命令：`npm run lint:all`、`npm run check:size:all`；基线维护：`npm run lint:baseline`、`npm run format:baseline`（必须 review 后提交，门禁内不会自动更新）。

- 变更集以任务 base 为基准（`GATE_BASE_REF` → `merge-base HEAD origin/main` → `HEAD`），未跟踪新文件计入，删除文件不计。
- 存量 lint 违规按“文件 + 规则”计数记录在 `.quality/lint-baseline.json`；门禁**只读 base 提交里的基线**，忽略工作区改动。base 尚无基线时，仅当本次变更新增了该文件才自动进入 bootstrap（输出醒目审计提示），并核对存量变更文件的基线不得高于 base 实际违规；也可显式设置 `LINT_BASELINE_BOOTSTRAP=1`。存量脏格式文件记录在 `.quality/format-exempt.json`，v1 不检查其新增行格式。空白错误仍由 `git diff --check` 覆盖。
- 规模门禁：后端新文件 ≤400 行；前端页面 ≤400、通用组件 ≤300、lib/hooks 与其余单文件 ≤400、CSS ≤800；`tools/**` 工具类单独按新文件 ≤1600 行、函数 ≤90 行；单函数 ≤60、`render*` ≤80；存量文件不得越过既有分类上限（后端/页面 ≤600、组件 ≤400），存量 >1000 行文件不得增长，阈值跨越失败。`.quality/size-exempt.json` 只对 base 已存在的文件生效，**新增文件不得豁免**，登记了也会继续检查并阻断。
- 路径排除只认仓库根相对前缀（`data/`、`substore/`、`substore-data/`、`node_modules/`、`.claude/pipeline/`），`src/data/foo.js` 等嵌套同名目录仍受检查。`npm run format` 拒绝 symlink / 非普通文件，避免写穿仓库。
- `.claude/pipeline-gates.json` 是流水线门禁开关：`feishu-pipeline finish dev/test` 会在原有校验后执行对应命令，失败则阶段保持 `running`、state 记录尝试明细与脱敏日志；无配置的项目行为完全不变。门禁没有 `--skip-gates` 或环境变量绕过，修复后重新 `finish` 即可。

## 公开端点

| 路径 | 内容 |
| --- | --- |
| `/rules/proxy/<slug>.list` | 代理规则聚合，或代理规则资源（同 slug 聚合优先，按资源的 text / yaml 转换） |
| `/rules/replacerule/<slug>.json` | 书源净化规则聚合，或书源净化规则资源（同 slug 聚合优先） |
| `/rules/tocrule/<slug>.json` | 书源目录规则聚合，或书源目录规则资源（同 slug 聚合优先） |
| `/rules/proxy/<slug>.sing-box.json` | 代理规则聚合或代理规则资源的 sing-box / SFA 规则集输出；沿用原访问密钥与 ETag / 304 |
| `/rules/proxy/<slug>.adguard.txt` | 代理规则聚合或代理规则资源的 AdGuard DNS 过滤器输出；沿用原访问密钥与 ETag / 304 |
| `/tvbox/<slug>.json` | TVBox 聚合生成的 `{"urls":[...]}` 多仓索引，或 TVBox 源资源（同 slug 聚合优先）；资源配置 EPG / 台标模板时只补全空的 `epg` / `logo` |
| `/tvbox/<slug>.json?format=single` | TVBox 聚合的兼容单仓输出，合并 `sites` / `lives`，供只识别单配置的旧客户端使用 |
| `/booksource/<slug>.json` | 书源订阅生成的书源 JSON 数组，或书源合集资源（同 slug 聚合优先）；可直接被 Legado / 阅读导入 |
| `/sub/<slug>.yaml` | 订阅聚合的 mihomo 输出 |
| `/sub/<slug>?target=<格式>` | 订阅聚合的其他格式透传，如 `Stash`、`ClashMeta`、`Egern` |
| `/profile/<slug>.yaml` | 整包配置生成的完整 mihomo / Nikki YAML；强制访问密钥，全部成员不可用时返回 409 |
| `/raw/<slug>.txt` | 通用文本 |
| `/opml/<slug>.xml` | 订阅清单生成的 OPML 2.0 文档（可选访问密钥） |
| `/status/<slug>` | 家庭服务只读状态页（服务端渲染 HTML，强制 token；默认关闭） |
| `/cc/<slug>` | AI 网关信息（需聚合访问密钥） |
| `/cc/<slug>/v1/messages` | AI 网关的 Anthropic Messages 接口，支持 SSE 流式 |
| `/cc/<slug>/v1/chat/completions` | AI 网关的 OpenAI Chat Completions 接口，支持 SSE 流式 |
| `/cc/<slug>/v1/responses` | AI 网关的 OpenAI Responses 直通接口，支持 SSE 流式 |
| `/cc/<slug>/v1/responses/compact` | AI 网关的 OpenAI Responses Compact 直通接口 |
| `/cc/<slug>/v1/messages/count_tokens` | AI 网关的 token 计数：Anthropic 上游优先转发，失败时本地估算；常规策略无可用同名上游时直接本地估算 |
| `/cc/<slug>/v1/models` | AI 网关当前启用的模型列表（Anthropic / OpenAI 混合格式）；常规策略下为可路由模型清单 |
| `/cc/<slug>/v1/models/<id>` | AI 网关单个模型详情 |

仅当资源 / 聚合开启「发布」时可访问；资源或聚合停用时返回 404。开启访问密钥后需提供 `?token=` 或 `X-Access-Token` 请求头。整包配置与公开状态页强制访问密钥，缺失 / 错误一律 404；订阅清单的访问密钥可选。AI 网关额外接受 `x-api-key` 与 `Authorization: Bearer`，且所有 `/cc/` 端点都必须提供聚合访问密钥；多个认证头同时存在时任意一个匹配即可。MCP 端点 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` 使用独立的 `Authorization: Bearer sdk_…` Token、端点绑定与限流，不属于上表的管理 API，也不会被 AI 助手调用。

规则、TVBox、书源、代理订阅、通用文本、订阅清单与整包配置公开端点支持 ETag / 304 与 CORS；规则聚合、TVBox 聚合、书源订阅、订阅清单与整包配置还会返回 `Last-Modified`，订阅聚合实时读取内置转换核心。家庭状态页同样支持 ETag / 304、HEAD、CORS、`Cache-Control: no-cache`，并额外返回 CSP、`Referrer-Policy: no-referrer` 与 `X-Robots-Tag: noindex`。AI 网关不缓存响应，支持 CORS 与 `OPTIONS` 预检，所有 `/cc/` 响应带 `request-id` 与 `x-request-id`；错误格式随入站协议：Anthropic 路径返回 Anthropic JSON 错误，OpenAI 路径返回 `{"error":{...}}`。

TVBox 聚合输出多仓索引时会带 `X-SubDeck-Mode: tvbox-multi-repo` 与 `X-SubDeck-Urls`；`?format=single` 的输出带 `X-SubDeck-Mode: tvbox-single`、`X-SubDeck-Sites` 与 `X-SubDeck-Lives`。有资源被跳过时返回 `X-SubDeck-Partial: 1`，资源读取失败时可能回退旧缓存并返回 `X-SubDeck-Cache: stale`。规则聚合会带 `X-SubDeck-Mode`（代理为 `rules-aggregate`，Legado 规则为 `replace-rules-aggregate` / `toc-rules-aggregate`）、`X-SubDeck-Rule-Type`、规则数与跳过数；书源订阅会带 `X-SubDeck-Mode: book-source-aggregate`、书源数与跳过数；订阅聚合实时读取内置转换核心，引擎暂时不可用时返回 502。

## 限制

- 单管理员账号，无多用户与权限体系。
- SQLite 单实例，适合个人或家庭使用；不支持多副本同时写入。
- 不支持子路径部署；公开链接始终位于站点根路径下。
- 订阅聚合直接引用资源配置里的代理订阅；保存时自动同步内置转换核心中的隐藏内部组合，无需额外维护中间层。
- 代理规则聚合要求所选资源的 behavior 与聚合输出一致；不一致的资源会被跳过，不会自动转换。书源净化规则与书源目录规则聚合只接受同子类型资源，按规则内容去重并重新分配唯一 ID。
- TVBox 聚合只勾选本机 TVBox 源，输出 `{"urls":[...]}` 多仓索引；多仓型资源会展开为其中的单资源，单配置资源使用自身公开链接。聚合不下载、不合并线路，缓存时间可设为 30–86400 秒。影视仓直接使用 `.json` 多仓地址；只认单配置的旧客户端可改用 `?format=single` 的兼容单仓输出。
- TVBox 多仓子资源由客户端拉取；Sub-Deck 只负责生成索引与解析相对地址，不检查子资源或 jar 是否仍可访问，来源站失效时客户端会加载失败。
- TVBox 源资源可以是单配置或 `{"urls":[...]}` 多仓索引；多仓中的子地址支持相对路径，保存或导入时按来源链接解析为绝对地址。
- 书源合集与书源订阅只做 JSON 校验、按 `bookSourceUrl` 去重和合并，不执行书源内的 JS，也不检查书源指向的网站是否可用；书源规则的正确性由客户端验证。
- 书源净化规则与书源目录规则只做 JSON 结构校验、内容去重与 ID 唯一化，不执行规则本身；规则是否被 Legado / 阅读正确应用由客户端验证。
- AI 网关入站支持 Anthropic Messages（`/v1/messages`）、OpenAI Chat Completions（`/v1/chat/completions`）、OpenAI Responses（`/v1/responses`）与 Responses Compact（`/v1/responses/compact`）；Anthropic Messages 与 Chat Completions 之间自动转换，Responses 与 Responses Compact 只做同端点直通，不实现 Responses ↔ Chat 转换。Codex 等其他入站协议仍不支持。
- 每个 AI 模型资源只对应一个上游模型，网关会用资源中的模型名覆盖客户端请求；暂不支持一个资源内映射多个模型或按客户端模型名路由。
- AI 网关的故障转移只发生在收到上游响应头之前；流式输出开始后中断不会自动切换。关闭故障转移时只尝试本次候选顺序的第一个模型，「首个生效」也不会切换。冷却状态保存在进程内存中，重启后清空；权重策略没有跨请求游标。
- `count_tokens` 对 Anthropic 上游会优先转发官方计数接口，但仍可能因上游不支持、超时或响应异常而回退本地字符估算；本地估算与计费值可能不同。回退响应带 `x-subdeck-token-estimate: 1` 头，可据此判断是估算值。
- 三种计费方式都只是按当前配置回算的预估，不写回访问日志，也不代表上游账单；历史请求会随当前价格、倍率、模式与表达式变化而重算。按量模式的缓存修正依赖访问日志中的协议与缓存明细，旧日志缺少明细时按 0 处理，可能与上游实际账单存在差异。
- 表达式计费按渠道与模型逐条求值，单渠道最多处理最近 50,000 条计费请求、总计 1,500 ms；触达上限或部分求值失败时标记「部分估算」，金额只是已求值部分的下限。表达式为空或全部求值失败时渠道显示「求值失败」，不会回退到按量模式。
- 节假日数据默认从公开接口按年拉取并缓存，失败时回退到上次成功缓存 → 内置 2026–2027 → 周一至周五；外部接口不可用、限流或结构变化时，表达式计费可能使用旧缓存或内置表，跨年后可能产生偏差。程序不会自动更新国务院办公厅通知，也不会按资源区分节假日口径；管理员可在设置页手动刷新或通过 JSON 覆盖。
- 旧版本快照（1.27 及更早）没有计费方式与表达式字段；恢复时按按量 + 空表达式处理并提示「该版本早于表达式计费」。恢复动作生成的新版本行保留旧快照原样，之后再次恢复该版本仍会得到同样提示，需要重新保存当前配置才会写入新字段。
- AI 预算 / 限额默认关闭，只有显式配置后生效；费用按当前计费模式估算，不做上游账单对账。并发请求采用「请求前检查、响应后计数」，允许少量超出；进程崩溃可能丢失最后数秒计数；默认上游 key 的冷却状态保存在进程内存，重启后重置。回滚 1.29.1 后限额不再执行（配置与计数保留）。
- 整包配置（profile）的版本 diff 只比较配置快照（订阅名称、规则引用、策略组与设置），不比较生成后的 YAML 字节；恢复后按当前成员重新生成。订阅名称不存在时按「已停用」跳过；预览中的 token 使用掩码，复制 / 下载使用已保存内容。限制为订阅 ≤20、规则集 ≤50、策略组 ≤20、组内成员 ≤50；全部成员不可用时返回 409，不生成空配置。
- TVBox 体检默认手动触发，自动体检与频道抽检默认关闭；只做有限网络探测，不代理视频流、不自动删除或停用失效源。多仓索引不应用 EPG / 台标模板、不递归体检子仓；直播源生命周期短，结果只代表检查时点。模板只补全空的 `epg` / `logo`，不会覆盖已有值。
- 书源体检 CSV 导出只含网络层结果（合集、书源名、host、三态、原因码、HTTP 状态、耗时、最近检查时间），不含完整 URL、query、Cookie、Authorization 或请求头；导出后仍需人工确认再清理书源。
- 家庭服务探测默认阻断本机 / 内网 / link-local / CGNAT，云元数据地址即使开启「允许内网」也始终阻断；允许内网属于用户显式选择。DNS 预校验与 fetch 实际解析之间仍有理论上的 DNS rebinding 窗口；公开状态页为静态服务端渲染，不自动刷新，也不保存响应体或错误详情。
- MCP 健康检查仅支持 http / sse / ws 且为手动触发，`ws` 只用 HTTP GET 探测，不等价于完整 WebSocket 握手；stdio 不启动子进程。明文导出必须显式确认，复制到系统剪贴板后的去向无法由应用控制。
- 客户端接入状态只读既有访问日志，UA 家族识别为启发式规则，特殊客户端可能落入「未知」；401/403 也显示为「最近拉取失败」；同一 UA 家族的多台设备合并展示，不做设备级绑定。复制依赖浏览器剪贴板权限与 HTTPS。
- 订阅清单（OPML）只保存与发布清单，不抓取 feed、不代理音频、不做每日摘要；客户端能否读取由用户自行验证。损坏内容会公开为合法空 OPML；已有清单保存为空会被 400 拒绝。
- L1 资源列表错误态、L2 901–1100px 头部与 L3 真实设备复测不涉及数据迁移；L3 的真机结论由测试角色给出，研发阶段只完成静态契约、API 与模拟宽度测试，未在真实 iOS / iPad / Safari 上复测。
- thinking 注入按「全局紧急覆盖 > 每个模型资源的 thinking 策略 > 设置页的模式/阈值 > env（`AI_THINKING_MODE` / `AI_THINKING_MIN_MAX_TOKENS`）> 代码默认（off / 1024）」解析，任何一级都不覆盖客户端显式提供的 `thinking`。默认（覆盖为「不覆盖」、资源为「跟随全局阈值」）时，网关只在 `max_tokens` 低于阈值（设置页或 `AI_THINKING_MIN_MAX_TOKENS`，默认 1024）或强制工具选择（`tool_choice` 为 `any` / `tool`）时，给未显式提供 `thinking` 的 Anthropic 请求补 `disabled`；预算足够大时不注入，客户端能看到思考流。需要完全保留上游默认推理行为时，把紧急覆盖设为「从不注入」、把对应资源策略设为「从不注入」、或在设置页把模式保存为「永不注入」/ 阈值保存为 `0`、或设置 `AI_THINKING_MODE=passthrough` / `AI_THINKING_MIN_MAX_TOKENS=0`（后四者只作用于「跟随全局阈值」的资源，设置页优先于 env）；不支持 `thinking.disabled` 的上游也必须使用这些开关之一。紧急覆盖与设置页的模式/阈值都保存在数据库、运行时可翻、保存后立即生效，不需要改 compose 或重建容器，是生产环境够不到 env 时的保底手段。
- 不注入 `thinking` 后，上游返回的思考块会被透传给客户端，客户端在后续轮次里回传这些块。**跨上游回放有风险**：Anthropic 要求 preserved thinking 块携带有效 `signature`，而中转类上游（如 new-api）返回的思考块 `signature` 为空（流式侧会发出一个签名为空的 `signature_delta` 事件），网关不校验也不补签名。单一上游场景下没有问题（这类上游本身不校验签名）；但如果聚合里同时包含会校验签名的真 Anthropic 上游，故障转移或冷却导致会话中途换上游时，回传的思考块会被该上游以 400 拒绝（`Invalid signature in thinking block`，官方明确空签名属于此列），而网关对 400 既不切换到下一个候选、也不把它计入冷却；唯一的例外是网关会为**自己注入的** `thinking` 字段做一次去字段重试，而签名问题出在 `messages` 里、删顶层字段无效，这次重试注定再次 400。客户端重发同样的请求体也无法自愈。**首选做法是不要把中转类上游与真 Anthropic 上游放进同一个聚合**；如果必须混布，只能让网关对未显式提供 `thinking` 的请求始终注入 `disabled`，从源头尽可能抑制思考块的产生（代价是失去思考流）：最直接的是把全局紧急覆盖（或该中转类资源的 thinking 策略）设为「总是注入 disabled」，它保存在数据库、运行时可翻、立即生效且不需要重建容器；等价的 env 做法是把 `AI_THINKING_MIN_MAX_TOKENS` 设成大于客户端所有请求 `max_tokens` 的值（只对「跟随全局阈值」的资源生效）。这个抑制不是绝对的：客户端显式提供 `thinking` 时网关一律原样透传，任何阈值都不会注入；而 always-on 的 Claude 5.x（Fable 5 / 5.1、Opus 5.5、Sonnet 5.5 等）会以 400 拒绝 `disabled`，网关去字段重试后它照常思考并返回**带有效签名**的思考块——那类块回放给同一个上游是安全的；按官方的 preserved thinking 绑定检查，带有效签名的块跨模型或跨组织回放**不会被拒，而是被官方静默丢弃**（请求照常成功、被丢的块不计费，但该轮推理上下文丢失、模型质量可能下降，且没有任何报错、难排查；目标模型能读取该块时则照常保留并计费）；会话前缀（system / tools / 更早的 messages）被改动时是否 400 取决于官方的前缀绑定设置与账号新旧，签名无效或为空则无条件 400。注意 `AI_THINKING_MODE=passthrough` **不能**缓解这个问题——它保证不注入，思考块照样透传和回放，反而使该路径必然可达。
- OpenAI 入站转换同样会忽略无法映射的 Anthropic 专有块；OpenAI 的 `response_format`、`tool_choice`、stop 与并行工具调用设置会尽可能映射，未识别字段会被忽略。
- OpenAI 上游转换会忽略 Anthropic 的 `thinking`、`redacted_thinking`、缺少 `input_schema` 的服务端工具以及 `document` / `search_result` 内容块；提示缓存等 Anthropic 专有能力不会转换。
- AI 网关请求体与非流式上游响应各限制为 32 MB；流式响应按上游持续输出，不设总量上限；反向代理的请求体上限需要不小于 32 MB。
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
