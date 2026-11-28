---
version: alpha
name: Subdeck
description: Subdeck 订阅聚合与 AI 聚合管理台的设计契约；深色 Graphite Cyan 为默认，浅色 Steel Cyan 为第二主题；2.6.0 起采用参考 FastNet 的浮动玻璃菜单卡 + 顶栏品牌胶囊 + 会话 pill 标签 + 右侧大面板内容壳。
status: current
owner: ui
updated: 2026-11-27
canonical_for: ["design"]
supersedes: []
colors:
  primary: "#35e4ff"
  primary-strong: "#7defff"
  on-primary: "#04161e"
  on-danger: "#1b120c"
  bg: "#050913"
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

Subdeck 是给技术用户长期使用的自托管订阅与 AI 聚合控制台：信息密度高、操作明确、状态可信。2.6.0 壳层 v3 参考 FastNet Stream Console 的「左侧浮动菜单卡 + 右侧大面板」：深色蓝黑画布 + 青蓝主色，浅色浅钢蓝画布 + 近白玻璃；菜单卡、顶栏、标签条、页脚使用玻璃 chrome，内容卡用渐变 + 描边 + 阴影。颜色、字体、圆角、阴影、组件全部由 Subdeck 自有 token 与 React 19 + shadcn/Radix 实现；不引入 Vue/Element/若依/Yudao 的代码、组件、CSS、类名、iframe 或运行时依赖。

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
| bg | #050913 | #dbe8f2 |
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

## Typography

系统 UI 字体优先，中文回退 PingFang SC / Microsoft YaHei / Noto Sans CJK SC；等宽只用于路径、slug、标签和元信息。字号阶梯 10–36px：正文 15px/1.6，大正文 16px，卡片标题 18px/600，分区标题 22px/600，统计数值 32px（≥1200 36px）/600，元信息 13px，弱提示 12px；菜单标题 14px/600、描述 12px、分组标题 11px mono、品牌副行 10px mono。

- 字重只保留 400/500/600；数字用 600，不用 700 装饰。同一视图最多 3 种字重。
- 页面只允许一个 `h1`；列表页 `h1` 仅 sr-only，编辑器/详情用可见 `PageHeader`。不恢复大号 PageHero 标题。
- 路径、公开地址、slug 单行截断并保留 `title`；描述最多 2 行。

## Layout

- 应用壳（≥1200）：浮动菜单卡 `left 24 / top 120 / bottom 64`、宽 260（收起 76）、圆角 16；顶栏 64、标签条 40、内容左偏移 292/108；固定页脚 48 从内容左缘开始。
- 900–1199：恒 rail 76 浮动卡（left 16、top 120、bottom 64），内容左偏移 100；<900 无菜单卡：顶栏 64 + 标签条 48 + 底部导航 64 + 内容末尾静态页脚（最小高 56）。
- 内容最大宽 1600px，编辑器 1760px，正文 820px；页面 gutter 与上下 padding 统一 16px（390–1440）。
- 断点固定 `390 / 720 / 900 / 1200`；1440 是宽屏验收视口，不新增断点。390 单列，720 起双列，900 起三列/rail，1200 起三列封顶（不出现第 4 列）。
- 卡片：自动高度 + 最小高 260（<720）/280（≥720），内边距 16/24，槽位间距 16/24，操作条 48；同行等高由 grid `items-stretch` 保证，骨架同最小高。
- 控件：桌面 32/36/44px，移动 44px；40/44px 是命中区验收底线。`--tap-min: 40px` 由 Button/Switch 消费（`<900` 的 40px 命中区）；命中区必须是可点击元素自身的盒子（伪元素不算），增大部分用等量负 margin 抵消。
- 界面间距只用 8 的倍数：8/16/24/32/40/48；12 只用于控件内部（图标与文字）。
- `z-sticky: 10`，页脚 15，菜单卡 20，标签条 25，顶栏 30，弹窗 60。
- 壳层几何由 `--layout-shell-inset/-width/-gap` 与 `--layout-shell`（三者之和）驱动；内容、顶栏、标签条、桌面页脚、整包保存条统一用 `--layout-shell`，不写死 76/260。菜单卡开合瞬时切换，不做宽度动画。

## Elevation & Depth

用层叠表面 + 克制阴影表达层级；玻璃（backdrop blur）只用于壳层 chrome（菜单卡 18px、顶栏/标签条/页脚 12px），内容卡不使用模糊。`surface-sunken` 是凹层（表头/输入/代码），壳面板 18px 用渐变 + 1px 描边 + `shadow-panel-deep`，内容卡 12px 用顶光渐变 + `shadow-card`，内嵌井 10px 用半透明底 + 细边、无阴影。卡片 hover 上浮 2px 并换 `shadow-card-hover`；下拉/气泡用 `shadow-pop`，弹窗用 `shadow-modal`。

shadow-panel: inset 0 1px 0 rgba(236, 245, 255, 0.05), 0 1px 2px rgba(0, 0, 0, 0.45)
shadow-modal: 0 32px 88px rgba(0, 0, 0, 0.7)

浅色覆盖：`shadow-panel` = `inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 1px 2px rgba(20, 55, 85, 0.06)`；`shadow-modal` = `0 32px 88px rgba(15, 32, 52, 0.22), 0 10px 28px rgba(15, 32, 52, 0.12)`。

- 菜单卡使用 `shadow-shell`；页面左上青蓝 `--sd-halo` 与右上蓝 `--sd-glow` 双径向光晕为静态背景。
- 不使用发光、彩色阴影、大面积 accent 渐变；悬停只在 `@media (hover:hover)` 生效，`prefers-reduced-motion` 关闭位移与过渡。
- 不支持 `backdrop-filter` 时菜单卡用 `--sd-shell-solid`、chrome 用 `--sd-chrome-solid`，阴影保留、模糊关闭。

## Shapes

- 控件/Badge 小圆角 8–10px（`radius-xs`/`radius-sm`），卡片/筛选卡 12px（`radius-md`），壳面板/空态 18px（`radius-lg`），弹窗 20px（`radius-xl`），浮动菜单卡 16px（`radius-shell`），内嵌井 10px。
- 同一视图最多三种圆角语义：壳卡/面板大圆角、内容卡中圆角、控件/井小圆角。

## Components

- **浮动菜单卡（ShellCard）**：`fixed`、inset/宽/圆角/内边距走 token，玻璃 18 + `shadow-shell`；内含导航滚动区与 40 高版本条。品牌不在卡内。
- **菜单项（NavItem）**：56 高、10 圆角、图标方块 34、标题 14/600 + 描述 12、计数 chip 22×18；激活为渐变底 + 1px 青边 + 3px 左侧青条 + 图标/文字变色；rail 只留 34 图标与计数圆点 + tooltip。
- **顶栏**：64 高玻璃头，底部 1px 渐变淡出分隔；左侧品牌胶囊 44 高（28 BrandMark + 两行），随后折叠、面包屑、主题/账号（40 命中）。移动顶栏保留品牌标记/返回与当前页名。
- **会话标签**：容器通栏透明、无底边；与内容同列的 pill（32 / 移动 40）、激活 accent-soft + 青边 + 字重；切换/关闭/键盘/上限行为不变。
- **PageHero**：紧凑操作栏（2026-11-27 用户反馈）。不渲染 eyebrow、IconPod、大标题、描述或 `sd-hero` 背景卡；保留 sr-only `h1#page-title`，右侧放操作（新建/刷新）与可选 meta（版本 chip）。
- **PageHeader**：30/34 标题 + 一行说明 + 右侧操作；详情/编辑器用 `back` 返回链接，类型徽标与状态 chip 放 `titleAddon`。
- **CardShell**：资源/聚合/MCP 列表卡唯一外框，12 圆角 + 顶光渐变 + `shadow-card`，自动高度 + 最小高 260/280 + 同行等高；内部槽位 `CardHead` / `CardTitle` / `CardPath` / `CardDesc` / `CardFacts` / `CardMeta` / `CardActions`；图标座 28–56、状态 chip 28、事实区 2–3 项（缺项省略，每项为 10 井）。
- **StatStrip**：4 卡（390 2×2）；tile 为 10 井 + 顶部 2px tone 线 + label 13 + 数值 32/36 + hint 12；`variant="plain"` 置于面板内去边去阴影。
- **PageToolbar / FilterBar**：12 卡、顶光渐变、1px 边框、16 padding，收拢搜索/筛选 chips/视图切换/刷新/结果数。
- **PageTabs**：路由类型页签（`nav` + `aria-current`），44 高、项 40、图标 18、计数 chip；390 横向滚动。
- **DataTable**：18 壳面板、表头 48 sunken、行 48（dense 44）、正文 15（dense 14）、单元格 12×16；<900 卡片化或横滚；`caption`/`aria-sort`。
- **SectionPanel / SectionNav**：18 壳面板（渐变 + `sd-panel-border` + 深阴影）、header 64（dense 52）用 `sd-panel-header`、标题 22、body 24（dense 16）；SectionNav ≥1200 竖排 240、项 44。
- **Button**：主按钮实底 `accent-fill` + `on-accent`；次按钮表面底 + 边框；危险操作默认红字/红边，实底危险按钮用 `danger-strong`。高度 32/36/44/44 四档。
- **Switch**：轨道 40×22；根节点 = 命中区；卡片内 `hitArea="card"` 在所有宽度为 40×40；焦点环画在轨道上。
- **Input**：凹面底、1px 边框、10 圆角；聚焦用 `focus` 色 2px 轮廓；错误态用 danger 边框 + 文字，不只变色。
- **Badge / StatusChip**：Badge 8px 方角、`text-meta`、中文类型名；StatusChip 28 高、dot 6、soft 底 + 28% 边、文本必填；单卡徽标 ≤2，单行胶囊 ≤3。
- **Dialog**：raised 面、20px 圆角、modal 阴影；sm 480 / md 640 / lg 840 / xl 1080 / full 1240；header/body/footer 72/24/72；移动端全屏 + 安全区。
- **空态**：18 面板 max 560、padding 48/32、IconPod 56 + 标题 20 + 一句说明 + 一个动作；列表空态不再放新建按钮，创建入口统一在页头。
- **例外**：AI 助手内嵌 `AiCardShell`（14 圆角、左侧 2px accent）与 MCP server 卡不复用列表卡外框；内容卡不套内容卡。

## Motion & Effects

- 壳与页面不再运行粒子、聚光、漂移、视差、canvas、rAF 循环；背景光晕与玻璃为静态。
- 保留：press 100ms、hover/fast 120ms、base 160ms、enter 200ms、exit 160ms、route-progress 320ms；只动 `transform`/`opacity`。
- 菜单 hover/激活 120–160ms 背景/边框/颜色，不做位移；侧栏展开/收起瞬时；卡片 hover 160ms；页面进入 `sd-page-enter` 200ms（<720 160ms）；弹窗/Toast 200/160ms。
- `prefers-reduced-motion: reduce`：所有过渡/动画 0ms；卡片不位移；骨架改为静态色块。

## Accessibility

- 正文对比度 ≥4.5:1，大字 ≥3:1；两套主题都测。深色实底 danger 按钮用 `--color-on-danger`。
- 所有图标按钮有 `aria-label`（含对象名）；卡片用 `article` + `aria-label`；错误 `role="alert"`；骨架 `role="status"`/`aria-busy`。
- 键盘顺序与视觉一致：Skip → 顶栏品牌 → 折叠（≥1200）→ 面包屑 → 主题 → 账号 → 会话标签 → 菜单项 → 主内容；焦点环 ≥2px、不被裁切；`<900` 命中区 ≥40×40，桌面图标按钮 ≥28×28。
- 状态不只靠颜色：状态 chip 有文字，健康条旁有“健康 X/Y”，菜单激活有左条 + 底色 + 图标 + 文字。
- 动效不承载信息；`prefers-reduced-motion` 下无环境循环；闪烁不超过 3Hz。

## Breakpoints & Viewports (Extension)

| 视口 | 壳 | 列表 | 编辑器/表单 | 弹窗/表格 |
| --- | --- | --- | --- | --- |
| 390 | 顶栏 64 + 标签条 48 + 底栏 64；静态页脚 56；无菜单卡 | 单列；卡片 260；统计 2×2 | 全屏；单列 | 全屏；footer 固定 |
| 720 | 同 390；gutter 16 | 2 列；卡片 280 | 全屏或近全屏；字段 2 列 | 居中弹窗；表格可横滚 |
| 900 | rail 卡 76（left 16、top 120、bottom 64）+ 顶栏 64 + 标签条 40；内容左 100 | 2 列；统计 4 列 | sticky 头 | 弹窗 840/1080 |
| 1200 | 菜单卡 260（可收起 76，left 24）；内容左 292/108；gutter 16 | 3 列；数值 36 | 两栏字段；设置双栏 | full 1240；编辑器 1760 |
| 1440 | 同 1200，内容居中；面板 308→1424（1116） | 3 列（不出现第 4 列） | 编辑器 max 1760 | full 1240 |

1440 不是断点，是宽屏验收视口；1200 与 1440 信息密度一致，不出现横向溢出。

## Tooling & Limitations (Extension)

- 用 `@google/design.md@0.4.0` lint；alpha 工具不进入 `dependencies`/`devDependencies`，只通过 `npx` 运行；离线时显式 skipped，不伪装通过。
- 能表达：颜色/字体/字号/间距/圆角/组件 token、实色对比度警告、结构 lint。
- 不能表达：双主题（深色 YAML + 本节外的 Theme Mapping 表）、阴影/层级（单行 `shadow-*`）、断点（`spacing` + 视口表）、侧栏/玻璃/表面分级变量、卡片自动高度/同行等高/`overflow: clip`。
- 本地规则：`docs:check` 校验 DESIGN 声明的 token 映射与 `tokens.css` 零差异；`npx @google/design.md@0.4.0 lint DESIGN.md` 必须 0 errors。
- 不运行 `export` 生成 Tailwind/CSS 变量替换 `tokens.css`；DESIGN 是契约子集，不是运行时值来源。
