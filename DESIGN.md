---
version: alpha
name: Subdeck
description: Subdeck 订阅聚合与 AI 聚合管理台的设计契约；深色 Graphite Cyan 为默认，浅色 Steel Cyan 为第二主题；2.6.3 起采用固定 100dvh 壳（外层不滚动）：浮动玻璃菜单卡 + 通栏顶栏品牌胶囊 + 右侧固定内容框（唯一内部滚动），无会话标签条。
status: current
owner: ui
updated: 2026-12-03
canonical_for: ["design"]
supersedes: []
colors:
  primary: "#35e4ff"
  primary-strong: "#7defff"
  on-primary: "#04161e"
  on-danger: "#1b120c"
  bg: "#0a1220"
  surface: "#0a1524"
  surface-raised: "#0e1c2e"
  surface-sunken: "#040a12"
  text: "#eff7ff"
  text-soft: "#bdc9d9"
  muted: "#8fa3bc"
  border-soft: "#223a58"
  border-control: "#56718f"
  info: "#6cb6ff"
  success: "#63d29a"
  warn: "#efc25c"
  danger: "#f2777f"
  danger-strong: "#ff5c66"
  focus: "#7defff"
  particle: "transparent"
  spotlight: "transparent"
typography:
  body: { fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif", fontSize: 15px, fontWeight: 400, lineHeight: 1.6 }
  body-lg: { fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif", fontSize: 16px, fontWeight: 400, lineHeight: 1.55 }
  title-sm: { fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif", fontSize: 18px, fontWeight: 600, lineHeight: 1.35 }
  meta: { fontFamily: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace", fontSize: 13px, fontWeight: 400, lineHeight: 1.4 }
rounded:
  sm: 10px
  md: 12px
  lg: 18px
  xl: 20px
spacing:
  breakpoint-sm: 390px
  breakpoint-md: 720px
  breakpoint-lg: 900px
  breakpoint-xl: 1200px
  space-1: 4px
  space-2: 8px
  space-3: 12px
  space-4: 16px
  control-sm: 32px
  control-md: 36px
  control-lg: 44px
  control-mobile: 44px
  card-min-h: 260px
  card-min-h-md: 280px
  card-pad: 16px
  card-pad-md: 24px
  card-actions-h: 48px
  layout-sidebar: 260px
  layout-rail: 76px
  layout-workbench-rail: 320px
components:
  page-hero:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: "{spacing.control-lg}"
    padding: "{spacing.space-3}"
  page-header:
    typography: "{typography.title-sm}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
  card:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "{spacing.card-pad}"
  card-actions:
    height: "{spacing.card-actions-h}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    height: "{spacing.control-md}"
    padding: "{spacing.space-3}"
  input:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: "{spacing.control-md}"
    padding: "{spacing.space-3}"
  badge:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary}"
    rounded: "{rounded.md}"
    padding: 6px
  dialog:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.text}"
    rounded: "{rounded.xl}"
  empty-state:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    rounded: "{rounded.lg}"
    padding: "{spacing.space-4}"
---

# Subdeck 设计契约

## Overview

Subdeck 是给技术用户长期使用的自托管订阅与 AI 聚合控制台：信息密度高、操作明确、状态可信。2.6.1 壳层 v4 参考 FastNet Stream Console 的「浮动菜单卡 + 右侧大面板，两者整体居中」：深色蓝黑画布 + 青蓝主色，浅色浅钢蓝画布 + 近白玻璃；菜单卡、顶栏、页脚使用玻璃 chrome，内容卡用渐变 + 描边 + 阴影；无会话标签条。颜色、字体、圆角、阴影、组件全部由 Subdeck 自有 token 与 React 19 + shadcn/Radix 实现；不引入 Vue/Element/若依/Yudao 的代码、组件、CSS、类名、iframe 或运行时依赖。

界面应让人感到整齐、安静、可预期：菜单卡固定位置、内容列宽度可预期、卡片同行等高；动效只做反馈，不承载信息；窄屏优先保证可读和可点。参考优秀后台的版式与密度，不做逐像素复刻。

## Colors

- **Primary**：深色青蓝 `#35e4ff`，浅色深青 `#0a5f75`；只用于主操作、当前选中、关键强调。`primary-strong` 用于 hover/强调，`on-primary` 用于主色实底上的文字。主色实底按钮用 `accent-fill`（深 `#1fc8e6` / 浅 `#0e7490`）。
- **Info / Success / Warn / Danger**：语义状态色；`danger` 用于文字/描边，`danger-strong` 只用于实底危险按钮。`warn` 保留琥珀，只作语义警示，不得当作品牌色。状态不得只靠颜色，必须配文字或图标。
- **Surface 层级**：深色画布 `bg` 更深、卡片 `surface` 提亮、`surface-raised` 再提亮、`surface-sunken` 为凹层；浅色为浅钢蓝画布 + 近白卡片，不使用纯白大表面。
- **Border**：`border-soft`（深色=卡片细边、浅色=装饰边）用于普通分隔，`border-control` 用于输入/按钮边框；同一层级必须同 token。
- **侧栏玻璃卡**：`--color-sidebar-bg/border/text/muted/hover/active/active-text/accent` 两套主题各自定义；深色 `rgba(8,16,30,.88)`、浅色 `rgba(250,253,255,.80)`；文字/弱文字对实底 ≥4.5:1。
- **铜色禁用**：`#e2915f`/`#f3b58f`/`#9a6244`/`#fff3e8`/`rgba(226,145,95)` 不得出现在主题、组件、首帧。
- **旧特效 token**：`particle`/`spotlight` 深色与浅色均为 `transparent`，只作兼容保留；壳与页面不再消费。

### Theme Mapping

YAML `colors` 记录默认深色值；浅色覆盖如下，`docs:check` 校验与 `tokens.css` 一致。

| token | dark | light |
| --- | --- | --- |
| primary | #35e4ff | #0a5f75 |
| primary-strong | #7defff | #074c5e |
| on-primary | #04161e | #f2fdff |
| on-danger | #1b120c | #f4f9ff |
| bg | #0a1220 | #dbe8f2 |
| surface | #0a1524 | #f0f8ff |
| surface-raised | #0e1c2e | #f5faff |
| surface-sunken | #040a12 | #cfe0ee |
| text | #eff7ff | #10222f |
| text-soft | #bdc9d9 | #2a3f52 |
| muted | #8fa3bc | #435a6e |
| border-soft | #223a58 | #cfdfec |
| border-control | #56718f | #5d748b |
| info | #6cb6ff | #1d5f9e |
| success | #63d29a | #176743 |
| warn | #efc25c | #7a5200 |
| danger | #f2777f | #ae1f2d |
| danger-strong | #ff5c66 | #8d1622 |
| focus | #7defff | #0a5f75 |
| particle | transparent | transparent |
| spotlight | transparent | transparent |

## Branding

- **唯一图形源**：`web/public/favicon.svg`（200×200 卡片 + 播放缩略图，cyan→blue→purple）；`public/favicon.svg` 由 `npm run build:web` 复制，不手改。应用内一律 `<img src="import.meta.env.BASE_URL + 'favicon.svg'">` 引用同一资产，不内联、不重绘、不出现第二套图形；旧 CSS 三竖条标记（BrandMark/AuthMark/boot-mark）已移除，不保留兼容层；`BrandLogo` 只设 22% 圆角，不加边框/背景/阴影。
- **共享组件**：`BrandLogo` 五档 20/24/28/32/40（页脚 / 关于 / 顶栏·移动顶栏·错误·登录不可用 / 登录移动条·启动 / 登录桌面），固定宽高、`alt=""` + `aria-hidden`，可访问名来自链接 `subdeck 首页` 或相邻字标；`BrandWordmark` 六档 13/14/15/18/20/30，`sub`/`deck` 两段 span、无空白文本节点、可复制为 `subdeck`。
- **字标渐变**：深色 `#5ee7ff→#5c9cff` + `#5c9cff→#b49bff`；浅色 `#00566a→#1b46c8` + `#1b46c8→#5b21b6`；token `--sd-wordmark-*`，始终深底的登录品牌面用 `data-tone="dark"` 指回深色源色阶。正文级对比 ≥4.5:1（最差浅色顶栏胶囊约 5.3:1）；`::selection` 恢复实色，`forced-colors` 降级 `CanvasText`；不支持 `background-clip:text` 时降级段末实色。
- **浏览器层**：favicon 同 `favicon.svg`；窗口标题 `subdeck` / `${页面} · subdeck`（登录页 `登录 · subdeck`）；`application-name`/description 为 subdeck；`theme-color` 深 `#0a1220`、浅 `#dbe8f2`，静态 meta、首屏脚本、运行时切换三处一致。
- **品牌名**：UI 可见名统一小写 `subdeck`；包名、API、数据库、`subdeck:` 存储键、CSS 类名、header/env、公开链接与技术提示词不随品牌名改。

## Typography

系统 UI 字体优先，中文回退 PingFang SC / Microsoft YaHei / Noto Sans CJK SC；等宽只用于路径、slug、标签和元信息。字号阶梯 10–36px：正文 15px/1.6，大正文 16px，卡片标题 18px/600，分区标题 22px/600，统计数值 32px（≥1200 36px）/600，元信息 13px，弱提示 12px；菜单标题 14px/600、分组标题 11px mono；品牌字标 `subdeck` 13–30px/600、字距 -0.02em、单行。

- 字重只保留 400/500/600；数字用 600，不用 700 装饰。同一视图最多 3 种字重。
- 页面只允许一个 `h1`；列表页 `h1` 仅 sr-only，编辑器/详情用可见 `PageHeader`。不恢复大号 PageHero 标题。
- 路径、公开地址、slug 单行截断并保留 `title`；卡片描述固定 2 行（不足也占位）。

## Layout

- 应用壳（≥900）：壳根固定 `100dvh`、`overflow:hidden`、flex 列；顶栏 64、body、页脚 48 在同一视口内，`html`/`body` 不出现滚动条（登录/启动/错误页不受影响）。`sd-shell-body` 把浮动菜单卡与内容列作为一个整体水平居中，`body-max = inset×2 + 卡宽 + gap 12 + 内容最大宽`（1920 / 收起 1736 / 编辑器 2080），视口更宽时左右留白均分；顶栏 64 与页脚 48 通栏，内部 `sd-shell-frame` 与 body 同宽同 inset。
- 菜单卡：固定壳层 body 行内卡（不再依赖 sticky），top = 顶栏 + 16、高 = 100dvh − 64 − 16 − 48 − 16，宽 260（收起 76，≥1200 可收起；900–1199 恒 rail）、圆角 16；内容列顶到顶栏下 16，无会话标签条。
- ≥1200：inset 24，菜单卡 260/76，内容左 296/112；900–1199：inset 16，恒 rail 76，内容左 104；<900：无菜单卡，body 无水平 padding，顶栏 64（+安全区）、内容框、常驻页脚 56–72（static）、底栏 64（fixed）；框在顶栏下 16 与页脚上 8 之间、框内唯一滚动；390×844 页脚 56 时框 8–382 × 80–716。
- 内容列包一层同语言内容框：桌面与菜单卡同顶底（1440：296–1416 × 80–836；2636：654–2254 × 80–1019），1px 边框 + 18 圆角 + 表面玻璃 + 软阴影；内边距 16 含 1px 边框（border 1 + padding 15），内容左右内缘与顶部 96 不变；<900 横向外留 8、内边距 8（含边框），内容仍从 16 开始。框固定高度、不随内容增长：`overflow:hidden`，内部唯一纵向滚动容器（`scrollbar-gutter:stable`）；短页由 flex 填满，长页在框内滚动；外层无滚动条。滚动条用原生细样式，位于框右侧内边距内，正文右缘 = 1400 − 滚动条槽（不覆盖正文）；sticky 页头在框内吸顶（相对容器 top 0，1440 视口 top 96）。
- 内容最大宽 1600px（列表页与编辑页一致，无编辑器专属宽度），正文 820px；聚合页搜索框固定 380px（<720 满宽）；页面 gutter 与上下 padding 统一 16px（390–1440）。
- 断点固定 `390 / 720 / 900 / 1200`；1440 是宽屏验收视口，不新增断点。390 单列，720 起双列，900 起三列/rail，1200 起三列封顶（不出现第 4 列）。
- 卡片统一 6 槽位（2026-11-30）：头部 44（徽标 ≤2 + 启停 40×40）→ 标识 44（图标 40 + 标题 24 + 路径 18）→ 描述 48（固定 2 行 × 24）→ 数据 56（固定 1 行 × 3 等分，缺项留空轨道）→ 状态 28 → 操作 48；槽位间距 8；内边距 16/24；总高 340（<720）/356（≥720）。同行等高由 grid `items-stretch` + 固定槽位共同保证，骨架严格 6 槽同高。
- 控件：桌面 32/36/44px，移动 44px；40/44px 是命中区验收底线。`--tap-min: 40px` 由 Button/Switch 消费（`<900` 的 40px 命中区）；命中区必须是可点击元素自身的盒子（伪元素不算），增大部分用等量负 margin 抵消。
- 界面间距只用 8 的倍数：8/16/24/32/40/48；12 只用于控件内部（图标与文字）。唯一布局例外：菜单卡与内容列栏间距 12（`--layout-shell-gap`，2.6.1 居中双栏贴合目标）。
- `z-sticky: 10`，页脚 15，菜单卡 20，顶栏 30，弹窗 60。
- 壳层几何由 `--layout-shell-inset/-width/-gap/-body-top/-body-max/-content-left/-content-right` 驱动；`sd-shell-body` 与顶栏/页脚 `sd-shell-frame` 共用 `--layout-shell-body-max`，子页 sticky 头相对框内滚动容器 `top 0`（视口 = 框内容顶 96），整包保存条用 content-left/right 对齐内容列；不写死 76/260；编辑页与列表页共用 `--layout-content-max`（1600），无编辑器专属宽度。菜单卡开合瞬时切换，不做宽度动画。

## Elevation & Depth

用层叠表面 + 克制阴影表达层级；玻璃（backdrop blur）只用于壳层 chrome（菜单卡 18px、内容框 18px、顶栏/页脚 12px），内容卡不使用模糊。`surface-sunken` 是凹层（表头/输入/代码），壳面板 18px 用渐变 + 1px 描边 + `shadow-panel-deep`，内容卡 12px 用顶光渐变 + `shadow-card`，内嵌井 10px 用半透明底 + 细边、无阴影。卡片 hover 上浮 2px 并换 `shadow-card-hover`；下拉/气泡用 `shadow-pop`，弹窗用 `shadow-modal`。

shadow-panel: inset 0 1px 0 rgba(236, 245, 255, 0.05), 0 1px 2px rgba(0, 0, 0, 0.45)
shadow-modal: 0 32px 88px rgba(0, 0, 0, 0.7)

浅色覆盖：`shadow-panel` = `inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 1px 2px rgba(20, 55, 85, 0.06)`；`shadow-modal` = `0 32px 88px rgba(15, 32, 52, 0.22), 0 10px 28px rgba(15, 32, 52, 0.12)`。

- 菜单卡使用 `shadow-shell`；内容框用 `--sd-content-shadow`（大半径、低 alpha，弱于内容卡）；页面左上青蓝 `--sd-halo` 与右上蓝 `--sd-glow` 双径向光晕为静态背景。
- 不使用发光、彩色阴影、大面积 accent 渐变；悬停只在 `@media (hover:hover)` 生效，`prefers-reduced-motion` 关闭位移与过渡。
- 不支持 `backdrop-filter` 时菜单卡用 `--sd-shell-solid`、内容框用 `--sd-content-solid`、chrome 用 `--sd-chrome-solid`，阴影保留、模糊关闭。

## Shapes

- 控件/Badge 小圆角 8–10px（`radius-xs`/`radius-sm`），卡片/筛选卡 12px（`radius-md`），壳面板/内容框/空态 18px（`radius-lg`），弹窗 20px（`radius-xl`），浮动菜单卡 16px（`radius-shell`），内嵌井 10px。
- 同一视图最多三种圆角语义：壳卡/面板大圆角、内容卡中圆角、控件/井小圆角。

## Components

- **浮动菜单卡（ShellCard）**：固定壳层 body 行内卡（不随滚动移动）、宽/高/圆角/内边距走 token，玻璃 18 + `shadow-shell`；内含导航滚动区与 40 高版本条。品牌不在卡内。
- **菜单项（NavItem）**：44 高、10 圆角、图标方块 34、标题 14/600、计数 chip 22×18；每项只留名称（无说明小字）；激活为渐变底 + 1px 青边 + 3px 左侧青条 + 图标/文字变色；rail 只留 34 图标与计数圆点 + tooltip（tooltip 只含名称 · 计数）。
- **顶栏**：64 高通栏玻璃头 + 内部居中 `sd-shell-frame`，底部 1px 渐变淡出分隔；左侧品牌胶囊 44 高（28 `BrandLogo` + 15 单行渐变 `subdeck`，与菜单卡同左缘，`aria-label="subdeck 首页"`），随后折叠、面包屑、主题/账号（40 命中）。移动顶栏为 28 logo + 当前页名（40×40 命中区、无字标）。
- **页脚**：≥900 壳底行 48 通栏玻璃底（视觉固定、`position:static`）+ 内部 `sd-shell-frame`（20 logo + 13 渐变字标 + 版本 + 本地部署说明左、备案右，与 body 同 inset）；<900 常驻底栏上方 static 56–72，说明 `truncate`、字标不压缩。
- **ContentFrame（内容列框）**：包住右内容列的唯一壳层装饰容器；1px 边框 + 18 圆角 + 表面玻璃（`--sd-content-bg/-border/-shadow/-solid`，blur 18）+ 软阴影。桌面与菜单卡同顶底、内边距 16 含边框；<900 横向外留 8 + 内边距 8 含边框。`overflow:hidden`；内部唯一纵向滚动容器（无 landmark/焦点，不是 Tab 停靠点）；滚动条可见、不隐藏；max-w 由壳层给（列表与编辑页统一 1600），框不参与路由入场动画。
- **PageHero**：紧凑操作栏（2026-11-27 用户反馈）。不渲染 eyebrow、IconPod、大标题、描述或 `sd-hero` 背景卡；保留 sr-only `h1#page-title`，右侧放操作（新建/刷新）与可选 meta（版本 chip）。
- **PageHeader**：30/34 标题 + 一行说明 + 右侧操作；详情/编辑器用 `back` 返回链接，类型徽标与状态 chip 放 `titleAddon`。
- **CardShell**：资源/聚合/MCP 列表卡唯一外框，12 圆角 + 顶光渐变 + `shadow-card`，自动高度 + 最小高 260/280 + 同行等高；内部槽位 `CardHead` / `CardTitle` / `CardPath` / `CardDesc` / `CardFacts` / `CardMeta` / `CardActions`；图标座 28–56、状态 chip 28、事实区 2–3 项（缺项省略，每项为 10 井）。
- **StatStrip**：4 卡（390 2×2）；tile 为 10 井 + 顶部 2px tone 线 + label 13 + 数值 32/36 + hint 12；跨类型标签与有无图标/hint 统一最小高（`--stat-tile-min-h`，min-height 兜底、不裁剪内容）；`variant="plain"` 置于面板内去边去阴影。
- **PageToolbar / FilterBar**：12 卡、顶光渐变、1px 边框、16 padding，收拢搜索/筛选 chips/视图切换/刷新/结果数；聚合页搜索框固定 `--layout-search-w`（380px），9 个类型页签一致，<720 占满一行。
- **PageTabs**：路由类型页签（`nav` + `aria-current`），44 高、项 40、图标 18、计数 chip；390 横向滚动。
- **DataTable**：18 壳面板、表头 48 sunken、行 48（dense 44）、正文 15（dense 14）、单元格 12×16；<900 卡片化或横滚；`caption`/`aria-sort`。
- **SectionPanel / SectionNav**：18 壳面板（渐变 + `sd-panel-border` + 深阴影）、header 64（dense 52）用 `sd-panel-header`、标题 22、body 24（dense 16）；SectionNav ≥1200 竖排 240、项 44。
- **Button**：主按钮实底 `accent-fill` + `on-accent`；次按钮表面底 + 边框；危险操作默认红字/红边，实底危险按钮用 `danger-strong`。高度 32/36/44/44 四档。
- **Switch**：轨道 40×22；根节点 = 命中区；卡片内 `hitArea="card"` 在所有宽度为 40×40；焦点环画在轨道上。
- **Input**：凹面底、1px 边框、10 圆角；聚焦用 `focus` 色 2px 轮廓；错误态用 danger 边框 + 文字，不只变色。
- **Badge / StatusChip**：Badge 8px 方角、`text-meta`、中文类型名；StatusChip 28 高、dot 6、soft 底 + 28% 边、文本必填；单卡徽标 ≤2，单行胶囊 ≤3。
- **Dialog**：raised 面、20px 圆角、modal 阴影；sm 480 / md 640 / lg 840 / xl 1080 / full 1240；header/body/footer 72/24/72；移动端全屏 + 安全区。
- **空态**：18 面板 max 560、padding 48/32、IconPod 56 + 标题 20 + 一句说明 + 一个动作；列表空态不再放新建按钮，创建入口统一在页头。
- **例外**：MCP server 卡不复用列表卡外框；内容卡不套内容卡。

## Feature Contracts (2.6.6)

- **聚合第一行到期标识**：卡片头部仍最多 2 个徽标。类型徽标恒为第一个；有到期表现时第二个为到期徽标（未到期 `warn` 倒计时，已到期 `danger`「到期停止」），文件格式徽标让位到数据区，「受保护」压缩为类型徽标内 12px 钥匙图标 + `sr-only`「受保护」。文件聚合即使没有到期徽标（第二徽标位是格式徽标），受保护同样压缩进类型徽标（钥匙图标 + `sr-only`），不新增第三个徽标。倒计时文案 `N 天后到期` / `N 小时后到期` / `1 小时内到期`，向上取整；头部 44 与开关 40×40 不变。
- **聚合卡数据区**：代理订阅「订阅/格式/到期」、规则「资源数/规则数/到期」、TVBox 回退「源/资源/到期」；「到期」格永久显示「永久」，否则 `YYYY/MM/DD`（`font-mono` 13px、`tabular-nums`）。状态行不再出现缓存文案，启用聚合只显示「已发布 + 更新于 …」。
- **密钥状态标签**：`StatusChip` 三态「启用 / 停用 / 冷却 · 剩 N 分钟（秒）」，优先级「停用 > 冷却 > 启用」；行内「测试」结果槽 `role="status"`，只显示「测试中… / 通过 · N ms / 失败 · 状态码或固定原因」，不含密钥与上游地址。
- **改密确认框**：`AlertDialog`，标题「修改密码？」，说明所有会话（含当前）立即失效；「取消」为安全默认且初始焦点，「确认修改」使用 danger；确认必须 gate 表单提交（点击、Enter、requestSubmit 都一样），取消保留输入并把焦点还给保存按钮。
- **有效期字段**：可换行 chip 组（永久/7/30/90/365 天/自定义）+ 原生日期输入；预览 `role="status"`，错误 `role="alert"`；390 下 4+2 两行，不横向溢出。

### Monitor（监控页，02-ui §5/§6）

- **导航与路由**：6 项一级导航第 4 项为「监控」（`RadioTower`，`to=/monitor`）；`/monitor` 打开主机 tab 并 `replace` 到 `/monitor/hosts`，`/monitor/services` 为服务 tab；tab 切换 push 历史。旧 `/services*`、`/hosts` 不注册、不做兼容。
- **页面壳例外**：`PageHero` 只渲染 sr-only `h1` 与面包屑，不渲染可见操作行；两个 tab 各自独立查询、错误与空态，未激活 tab 不请求。创建入口固定在工具条最右；空数据时工具条常驻、创建可用，空态面板不放创建按钮。
- **主机汇总**：4 张单行卡（在线/平均 CPU 与内存/下行与上行/离线与待接入），固定高 56；≥900 四列、<900 2×2；不使用图标、圆点、进度或顶部色线。
- **主机卡**：固定高 480/440，六段槽位 A 40 / B 44（移动 42）/ C 108（移动 100）/ D 68（移动 60）/ E 64（移动 58）/ F 66；所有状态同高，指标 2×2，块状刻度条 8 高，网络展示实时上下行与累计出站/入站（无曲线、无图例）；系统信息第 2 行末尾显示 `agent {版本}`，低版本为 `agent {当前} · 可升级 {最新}`（warn 文本，无独立徽标），缺失/非法/待接入 `agent —`；标签行末尾只读显示 `自动升级 开/关`（开启且最近失败追加 `· 失败`，warn 600；无开关、不新增行、不改高度、不进 Tab，title 补充最近结果但不含 token/URL）；底部为复制短命令/接入/更多图标操作（32×32，<900 40×40，图标 16，组内 gap 4，与聚合卡同规格）：复制图标默认生成并复制 30 分钟一次性兼容短命令（root 直接执行、非 root 有 sudo 用 sudo，POSIX sh；生成中 spinner/禁用/`aria-busy`，成功 Check 1.6s，失败打开可重试的失败对话框，剪贴板被拒走手动面板；非 HTTPS 禁用并提示需要 HTTPS），更多菜单收复制完整命令/编辑/轮换 token/删除主机；延迟/丢包缺失显示「—」，不显示 0。主机表单 480。
- **接入信息 · 自动升级**（2.9.0，升级提示之后、快捷接入之前）：1px `border-border-soft` + 10 圆角 + `bg-surface` + p-3 面板，不套 CardShell；状态行 13/600 `text-soft`，最近结果 12 `text-muted`（失败用 warn 文本，单行省略 + title，不含 token/URL/原始错误），提示/风险 12 `text-dim`；开关为 Radix Switch 默认形态（≥900 40×22、<900 40×40），`aria-labelledby` 指向 sr-only「自动升级」，更新中 `role=status`「更新中…」，切换失败 `role=alert`；off→on 复用统一 AlertDialog（远程二进制替换 root、HTTPS 同源、SHA-256/Ed25519、失败保留旧版、Subdeck 被控风险、不提供远程命令；取消为初始焦点），on→off 立即提交；旧采集器（<2.9.0）提示先手动升级一次；非 HTTPS 只提示不禁用。编辑主机编辑态追加同样的开关行 + 一行风险，保存时 off→on 二次确认，取消整单不提交；创建态不显示。不提供「立即升级/全部升级/批量开启/升级 URL/远程命令/重试升级」，无卡片开关。
- **接入信息**：核心区只保留升级提示（有新版时）、快捷接入（短命令 root `| sh`/sudo `| sudo sh` 两版 + 兼容说明与选择说明、下载 `.sh`、离线包）、token 只读行（只读文本块 + 查看/复制 + 行内「轮换」）与「高级」入口；完整安装命令、卸载命令、支持范围与安装失败处理（含 noexec/无 sudo 两条）、延迟探测收进默认收起的「高级」；安全必需信息保留一行短句；390 单列无横向溢出，深浅色与键盘可达。
- **服务 tab**：汇总计数条桌面 44 单行、移动 64 两行；监控行固定高 88 / 96 / 128 / 256（≥1200 / 900–1199 / 720–899 / <720），行内展开不改变行高；心跳条高 22（详情 32）、最近 50 次；响应曲线 180（<720 150），无数据不插值。
- **状态页**：公开 `/status/<slug>` 无应用壳、跟随系统深浅色；只展示名称/分组/状态/可用率/心跳/最近检查，4.10.0 起追加进行中/已恢复事件与维护横幅、条目「维护中」标签；不展示目标、响应、HTTP 状态码、错误详情、证书、维护备注或管理入口。
- **事件与维护弹窗定位**：带 `event` 参数进入监控服务页时打开既有「事件与维护」弹窗并在「事件」页签顶部显示置顶定位块（既有单条 GET `statusEventsGet`，`auth:true`、`ai:false`、PAT 可读；默认展开进展记录、accent 描边；列表按 `pinnedId` 去重）；事件不存在或超保留期提示「事件不存在或超出保留期」；关闭弹窗 `replace` 清参；未登录往返不保留该参数（`return-hash` 白名单不变）。

### AI 用量导出、预测与采样（4.11.0）

- **导出按钮**：「预算与限额」「渠道与模型明细」标题栏右侧各一个 `secondary/sm` 按钮（<900 40 高），文案「导出 CSV」；加载中或报表为空禁用，空报表在面板 `meta` 追加「· 当前筛选没有可导出的数据」；导出中 `loadingLabel="导出中"`；成功后直接下载、不弹成功提示，截断时 warn toast「导出达到 20,000 行上限，文件只含前 20,000 行」；429 显示秒数。390 与 chips/下拉同容器 `flex-wrap`，不横向溢出。
- **预测列**：预算表使用率之后新增「预测」列，主值 13px mono 600、明细 12px `text-dim`；允许 >100%，仅表达风险、不改变状态 chip；不可用/已耗尽/无适用限额用固定文案，不显示猜测值。`title` 标注「线性外推，仅供参考」。
- **三档刻度**：使用率单元格保留 6px 进度条，叠加 50%、软阈值（50–95，默认 80）、100% 三个 10px 刻度与行内图例；达到档位用 accent/warn/danger 实心刻度 + 文本 tone + `sr-only`「（到达）」，不只靠颜色。软阈值 = 50 时合并为「50% 软告警 · 100% 硬限额」。刻度/图例只影响视觉，不改状态、不发通知。
- **AI 采样标签**：日志页 6 个标签，「AI 采样」位于「AI 用量」之后、访问日志之前；配置卡（开关即时保存、数值 1–100/1–1000/1–72、固定总量 20,000、清空二次确认）与列表/详情同页；关闭态只显示配置卡与「采样未开启，不会记录请求摘要」，保留期内历史样本默认折叠、可展开只读列表；列表 11 列、50/页、筛选与分页写 URL；详情右侧抽屉（<720 全屏）只展示白名单字段，不出现正文/工具/密钥/IP/UA/URL；390 卡片化无横向溢出。

### 插件显示名（02-ui 附录）

- **插件显示名**：插件卡标识槽标题行右侧放铅笔图标按钮（视觉 24×24、命中 40×40，向下/左扩、不向上/右），`aria-label`「编辑显示名 {名}」，打开「编辑显示名」对话框（sm 480；字段「显示名」占位符 = manifest 名、`maxLength` 60、无 hint；主按钮「保存」，清空已设值时变「恢复默认」）。侧栏菜单项、卡片、各对话框标题、内容框标题、面包屑末级、移动顶栏页名与窗口标题统一取 `displayName || name`（侧栏另有一级 `menu.label` 兜底）；侧栏按显示名排序、同名按 id，展开态长名省略号 + `title`；卡片与侧栏几何不变。详情「概况」首格「显示名」行带「默认 / 原名 …」弱标注与「编辑」。

### 订阅节点测速（02-ui 2026-12-24）

- **入口**：订阅聚合卡左侧操作顺序为 密钥 → 格式 → 测速 → 版本历史（订阅聚合上限 4，其余类型仍为 3）；「测速」为 `ghost / icon-sm` 的 `Gauge` 图标，`aria-label`「测速 {聚合名}」，仅订阅聚合并有管理权限时渲染；点击打开「订阅链接」弹窗，在其中的「节点测速」分区触发。不新建页面、不新建弹窗。
- **分区**：位于「订阅链接」弹窗内容质量区之后、内容快照区之前；工具行（标题「节点测速」+ 元信息 + 「测速」按钮）、限制说明行（列表含「仅 TCP」节点时出现）、节点列表。状态矩阵：不可用（按钮禁用，`title` 给原因）/ 加载（骨架 3 行）/ 读取失败（InlineError + 重试）/ 空（「暂无测速记录」+ 测速入口）/ 进行中（按钮 loading，进度「12 / 40」）/ 完成 / 单节点重测中 / 只读账号（不渲染测速与重测按钮）/ 作业丢失（回到空或完成）。
- **节点行**：展开图标 + 名称（单行截断、`title` 全文、**按纯文本渲染**）+ 协议 + 标注 + 结果（右对齐固定宽）+ 重测图标；展开后为最近记录（每行「时间 · 类型 · 结果」，从近到远最多 20 条）。标注最多两种：「仅 TCP」用 `Badge tone="neutral"`（加密隧道节点），「同名 N 个」用 `text-dim`（N ≥ 2 时显示）。
- **结果槽**：成功显示整数毫秒（`text-text`，无颜色分档）；失败只显示**固定类别文案**（`text-danger`），绝不显示原始错误、地址或端口；无记录「未测」；在途「测速中…」。
- **不可用原因文案**：「聚合还没有可解析的节点内容，生成成功一次后可测速（仅支持 mihomo 与 sing-box 格式）」/「订阅没有解析到代理节点」；文案一律不带「已」字。390 宽下节点行为两行、工具行按钮独占一行，无横向溢出；**订阅链接二维码**：订阅链接弹窗每个复制入口（格式行/完整配置行/固定链接/底部）旁加 `secondary` 图标按钮（`QrCode`，桌面 36×36、<900 44×44，可访问名与 `title` 为「显示二维码：<对象名>」），操作组 `flex-wrap items-start gap-2` 复制在左、二维码在右；受保护先确认「显示受保护链接的二维码？」（「访问密钥」字重 + warn），确认后打开 sm 480 只读弹层「订阅链接二维码」（对象说明行、受保护顶部 warn Alert「含访问密钥，请勿截图或分享」、240px 内白底黑码 SVG `role="img"` `aria-label="订阅链接二维码：<对象名>"` 含 4 模块静区、加载/失败重试/编码超长固定文案、Footer 关闭/重试），关闭/Esc/遮罩回焦触发按钮；二维码纸面与码点固定为 SVG 属性 `white`/`black`（ISO 明暗反射率要求，不随主题反转、不新增 token、不参与界面对比度体系，为本契约唯一图像常量例外）；弹层只读，不提供复制/下载，链接与 token 不进入 DOM/属性/日志/存储。

## Motion & Effects

- 壳与页面不再运行粒子、聚光、漂移、视差、canvas、rAF 循环；背景光晕与玻璃为静态。
- 保留：press 100ms、hover/fast 120ms、base 160ms、enter 200ms、exit 160ms、route-progress 320ms；只动 `transform`/`opacity`。
- 菜单 hover/激活 120–160ms 背景/边框/颜色，不做位移；侧栏展开/收起瞬时；卡片 hover 160ms；页面进入 `sd-page-enter` 200ms（<720 160ms）；弹窗/Toast 200/160ms。
- `prefers-reduced-motion: reduce`：所有过渡/动画 0ms；卡片不位移；骨架改为静态色块。

### AI 工作台（Phase 2，批次 3）

- **右栏触发器段**：段头「触发器 · N 个启用」+「＋ 新建」（只预填示例，不弹表单）；总开关关闭时首行弱提示「自动运行未开启」+「去开启」（跳 `#/settings?section=ai-workbench&panel=automation`）；条目两个并列控件（主体按钮「查看触发器「X」」+ 开关「{启用|停用}触发器「X」」——开关不翻转，点击弹「启停经提案」说明框后预填「停用/启用触发器「X」：」并带引用）；紧凑 ≤3 条、完整模式每批 20 条（启用在前）；空态 / 骨架 / 失败三态。
- **触发器详情抽屉（中宽 560）**：只读八项定义列表（触发 / 角色 / 内容 / 过滤条件 / 投递 / 去重 / 最近触发 / 创建时间）；提示词纯文本（200 字截断可展开，不经 Markdown）；底部固定区弱提示 +「在对话中修改」主按钮（只预填）；抽屉内零写入口（停止运行与审批在运行视图）。
- **运行视图抽屉（宽档 720）**：上下文条（查看触发器 / 停止运行）+ 既有运行卡片（无「重试」、带「下次触发」）+ 结果 + 提案（可审批）+ 投递汇总；进行中每 5 秒刷新。
- **启停说明弹窗**：`AlertDialog`，标题「启停经提案」，取消为初始焦点，「去对话」主色实底。
- **设置 · 自动运行面板**：总开关即时保存（无二次确认）+ 单触发器 / 单产出日上限（1–200，恢复默认 / 保存，越界就近 `role="alert"`；成功为行内 `role="status"`「日上限保存成功」）；两项变更各写一条设置审计。

### AI 工作台（Phase 3，批次 3）

- **右栏产出段**：与触发器段同构——段头「产出 · N 个启用」+「＋ 新建」（只预填示例，不弹表单）；总开关关闭时一行无按钮说明「自动运行未开启，报表与复盘不会生成；看板读数不受影响」（「去开启」全页只在触发器段出现一次）；条目两个并列控件（主体「查看产出「X」」+ 开关「{启用|停用}产出「X」」，开关不翻转，经「启停经提案」说明弹窗后预填并带 `output` 引用）；紧凑 ≤3 条、「查看全部」按「可见数 < 总数」出现并原地展开每批 20 条；启用数为 0 且总数 >0 时显示「N 个产出均停用」并保留「查看全部」；空 / 骨架 / 失败三态独立。
- **产出详情抽屉（中宽 560）**：标题按类型（看板组件 / 报表订阅 / 事故复盘）+ 状态芯片；只读定义列表（看板：指标 / 时间窗口 / 展示方式 / 单位；报表：报表种类 / 周期 / 生成计划 / 投递（只显示服务端派生渠道名与是否附深链）；复盘：关联事件三态，「关联事件存在」时「事件 #N」为行内链接（可访问名「查看状态页事件 #N」），跳 `#/monitor/services?event=<编号>`，`<900` 命中区 40 高且行高不变）；底部固定区弱提示「详情只读；修改请在对话中描述」+「在对话中修改」（只预填并带 `output` 引用）；零写入口；<1200 叠在工作台抽屉之上。
- **内容分区**：看板「读数」（图表｜数据表下划线页签；每指标一张图，高 180 / <720 150，`--color-chart-1..6`；`value:null` 断点不补零；整窗缺数据 / 部分缺数据 / 保留期不足以文字标注；数据表 = 5 列汇总表 + 每指标「时段｜数值」逐桶明细表（≤30 行；`null` →「— · 缺数据」；时段标签同图表 X 轴；整窗缺沿「缺数据」占位；`sd-scroll-x`）；停用不请求读数；`stat` 为文字块不显示切换；不提供导出 / 复制）；报表「最近报告 · 相对时间」+「导出」（未生成给空态与原因行，无导出）；复盘「正文｜取证草稿」页签（默认正文、不持久化、各自导出），草稿页签顶部 sticky 标识条「取证草稿 · 草稿由系统按取证记录生成，仅供编辑参考 · 生成于 …」。
- **正文安全渲染与导出**：经工作台唯一安全渲染出口（同助手正文），不解析原始 HTML、图片语法保留为文本且不发请求；超限整段纯文本（保留换行）+ 提示行「内容较长，以纯文本显示」；分区标题行右端 `ghost sm` + `Download` 图标「导出」，本地 Blob 下载 `.md`（原文、UTF-8、LF、≤128 KiB、文件名清洗 64 码点），零网络、不写审计；成功 toast「开始下载 {文件名}」，超限 / 失败 `role="alert"` 就地提示。
- **深链与提案内容区**：`#/ai?output=<编号>` 进入即开抽屉、刷新恢复、关闭 `replace` 清参；未登录往返白名单五键（conversation / run / trigger / proposal / output，`output` 排末尾）；`output` 优先于 `trigger` 且保留 `trigger`；产出提案「查看结果」同页 `replace` 打开目标抽屉（保留已有 `conversation`，清 `run` / `proposal` 与另一对象键，不新增历史条目；`targetId` 为空回退 `#/ai`、失败不渲染；跨页目标仍跳站内路由）；深链参数编号为不含前导零的正整数（非法值静默剔除）；提案内容区 `definition` / `delivery` 展平为点号键，多行或超 200 码点字符串值为可折叠纯文本块（默认 200 码点 +「展开全文」），不解析 Markdown；create 类待审批提案内容默认展开。

### AI 工作台（Phase 4 批 1）
- **回滚提案**：`diff.rollback` 结构成立显示「回滚」标识，差异方向行 / 计数行 / 图例 / `+` `−` + sr-only「新增/移除」/ >200 码点折叠 / 8 行每次 +20 / 字段类别 / 截断与可逆性警告与版本对比入口，影响段固定顺序计数与清单 5 个每次 +20；确认弹窗正文按资源 / 聚合分支、`currentRecorded=false` 警告；按钮统一 `Button`（触控 40、<720 44，动作区上下堆叠）；完成态 `execResult.message` + `warnings[]`（兜底「执行完成」），`validation_failed`「原因：{固定文案}」，文案不带「已」。
## Accessibility

- 正文对比度 ≥4.5:1，大字 ≥3:1；两套主题都测。深色实底 danger 按钮用 `--color-on-danger`。
- 所有图标按钮有 `aria-label`（含对象名）；卡片用 `article` + `aria-label`；错误 `role="alert"`；骨架 `role="status"`/`aria-busy`。
- 键盘顺序与视觉一致：Skip → 顶栏品牌（`subdeck 首页`）→ 折叠（≥1200）→ 面包屑 → 主题 → 账号 → 菜单项 → 主内容（`main#main-content`，`aria-label`=页面名）→ 页脚；焦点环 ≥2px、不被裁切；`<900` 命中区 ≥40×40，桌面图标按钮 ≥28×28。内容框仅装饰、滚动容器不是 Tab 停靠点：不产生 landmark、焦点或键盘顺序变化。键盘 PageDown/方向键在框内滚动；Skip Link 聚焦 main 时焦点环画在框外缘、≥2px 不被裁；Ctrl+F 可在框内定位。
- 状态不只靠颜色：状态 chip 有文字，健康条旁有“健康 X/Y”，菜单激活有左条 + 底色 + 图标 + 文字。
- 动效不承载信息；`prefers-reduced-motion` 下无环境循环；闪烁不超过 3Hz。

## Breakpoints & Viewports (Extension)

| 视口 | 壳 | 列表 | 编辑器/表单 | 弹窗/表格 |
| --- | --- | --- | --- | --- |
| 390 | 固定壳：顶栏 64 + body-top 16 + 常驻页脚 56–72 + 底栏 64；无菜单卡；框 8 外留、框内唯一滚动（页脚 56 时框 8–382 × 80–716） | 单列；卡片 340；统计 2×2 | 全屏；单列 | 全屏；footer 固定 |
| 720 | 同 390；框 8 外留、框内唯一滚动 | 2 列；卡片 356 | 全屏或近全屏；字段 2 列 | 居中弹窗；表格可横滚 |
| 900 | body 居中（inset 16、gap 12）：rail 卡 76（x=16、top 80、h=视口−144）+ 内容左 104；内容框 104–884、与 rail 卡同顶底；顶栏 64；框内唯一滚动 | 2 列；统计 4 列 | 框内 sticky 头（视口 96） | 弹窗 840/1080 |
| 1200 | 菜单卡 260（可收起 76，x=24）；内容左 296/112；内容框与菜单卡同顶底；框内唯一滚动；编辑页与列表统一 1600 | 3 列；数值 36 | 两栏字段；设置双栏（右栏唯一滚动） | full 1240；编辑器 1600 |
| 1440 | 同 1200，双栏整体居中；内容 296→1416（1120），内容框 296–1416 × 80–836，卡片 312–(1400−滚动条槽) | 3 列（不出现第 4 列） | 编辑器与列表同宽 | full 1240 |

框内容盒 312–1400 固定；正文盒右缘按滚动条槽扣减（Chromium 10px，overlay 平台 0），短/长页一致。

1440 不是断点，是宽屏验收视口；1200 与 1440 信息密度一致，不出现横向溢出。

## Tooling & Limitations (Extension)

- 用 `@google/design.md@0.4.0` lint；alpha 工具不进入 `dependencies`/`devDependencies`，只通过 `npx` 运行；离线时显式 skipped，不伪装通过。
- 能表达：颜色/字体/字号/间距/圆角/组件 token、实色对比度警告、结构 lint。
- 不能表达：双主题（深色 YAML + 本节外的 Theme Mapping 表）、阴影/层级（单行 `shadow-*`）、断点（`spacing` + 视口表）、侧栏/玻璃/表面分级变量、卡片自动高度/同行等高/`overflow: clip`。
- 本地规则：`docs:check` 校验 DESIGN 声明的 token 映射与 `tokens.css` 零差异；`npm run design:lint` 必须 0 errors。
- 不运行 `export` 生成 Tailwind/CSS 变量替换 `tokens.css`；DESIGN 是契约子集，不是运行时值来源。
## AI 工作台（Phase 4 批 6）与 Monitor · 看板区
- **计划卡与整体确认**：运行卡片内第 2 层（步骤用既有提案卡，不出现第 3 层）：区头 h3「计划 · N 步 · <6 态状态>」，步骤序号方标 + 「第 k 步」读屏、依赖行「依赖第 k 步的结果，无预演差异」且无预演差异步骤不展示 payload / diff；区尾「按顺序执行剩余 N 步」（弹窗：取消初始焦点、逐字正文「将依次执行第 a 到第 b 步，任一步失败即停止，执行完成的步骤不会自动撤销；每一步都会单独写审计。」、清单含类别 / 风险三档 / 需二次确认、`max-h 40dvh` 内滚）或停点说明（可定位）+「取消剩余步骤」，可重试停点显示引导与「重试执行」；执行中 / 计划执行中全部按钮不可点（`aria-disabled`）。；**TVBox 与采用草稿**：TVBox 合并 / 删除公开结构成立时专用渲染（站点标识 / 名称 / 站点类型 / 接口地址 / 直播地址 / 扩展预览），地址纯文本不可点、不走 `SafeMarkdown`，首批 8 块每次 +20；删除显示「站点 a → b」、仅按名称警告与重名行，`batch ∧ resource` 不标「不可恢复」，确认弹窗含完整清单与条件式恢复句「执行成功后记录资源版本；若版本记录成功，可在资源页版本历史或对话中回滚；版本保留受资源版本策略限制」；复盘「取证草稿」页签「采用为正文」（无草稿不显示 / 超 20000 字禁用并显示原因），点击只预填且不自动发送；adopt 提案卡「原正文 m 字 → 草稿 n 字」+ 脱敏原正文折叠 +「查看草稿」抽屉停在草稿页签，草稿正文不进卡片；新增前端自有文案不带「已」。；**Monitor 看板区**：主机 tab 汇总 4 卡与工具条之间只读「看板」（`h2` +「管理看板」链到 `#/ai`，`aria-labelledby="monitor-widgets-title"`，`ui:check` 状态「监控看板」）；仅启用 `widget` 最多 6 个按 id 升序（超出提示「另有 N 个未展示，到 AI 工作台查看」），独立查询不轮询，无启用组件或 403 整区不渲染且不请求读数，服务 tab 不挂载；普通内容卡（12 圆角 / 顶光渐变 / `shadow-card`，不套 `CardShell`、不固定高、不上浮）复用 `OutputReadings`（图表 180 / <720 150，`useId` 标题 id），无写入口 / 启停 / 导出 / 复制；390 单列 / 720 两列 / 1200 三列，`/` 不嵌入。；**AI 工作台（Phase 4 批 7）：外部 MCP 工具面板**：设置页 AI 工作台 `data-panel="external-mcp"`「外部 MCP 工具」（`roles` 之后，`#/settings?section=ai-workbench&panel=external-mcp` 聚焦 h3 并清参；不新增菜单/路由）；角色下拉仅启用角色（停用说明「停用角色不可授权」、`roles` 查询共享只读）；按服务器分组（服务器名 / `TypeBadge` 传输 / 启用停用 / stdio「传输方式不支持」/ 无缓存提示），工具行纯文本 title/description（>60 码点折叠展开、不渲染 HTML/链接）、可授权「上游只读」徽标、不可授权 9 个中文原因（复选框禁用 + `aria-describedby`）；保存「保存授权」全量替换语义（保存前预取未加载页，每页 50、最多 50 页；失败/429 中止零变更）、100 授权上限（未选禁选、>100 禁保存并提示）、成功 `role="status"`「授权保存成功」且焦点移到保存区状态节点并播报、失败 `role="alert"` 固定文案（422/404 +「刷新」、429、保存失败）；加载骨架/错误重试/空态（前往 MCP）/截断提示；每页 50「加载更多」；不做 `serverId` 筛选（L-8 边界）；只失效外部工具相关查询、`roles` 共享只读、保存成功不重置已加载页；**前端自有新增文案不带「已」，两处既定例外：面板说明「已配置」与后端 `agent_disabled`「角色已停用，请先启用后再授权」**。；**外部工具调用时间线（Phase 4 批 7）**：运行卡片内联工具行对外部调用显示「外部 MCP」徽标 + 映射工具名 + 状态/耗时 + 安全摘要（对象/数组/键名/计数，键名过滤 URL/IP/凭据/原型键，≤6 键、整串 ≤120 码点，不显示参数值/`args`/`argSummary`/结果正文/URL/host/凭据/原始外部名）；3 个新失败码（`rate_limited` / `external_unavailable` / `external_not_readonly`）固定文案；优先 `source='external-mcp'`、缺失时 `/^ext_[1-9][0-9]*_/` 兜底；SSE 与历史一致；内置工具行与事件载荷不回归。
