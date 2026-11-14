---
version: alpha
name: Subdeck
description: Subdeck 订阅聚合与 AI 网关管理台的设计契约；深色 Graphite & Copper 为默认，浅色 Steel 为第二主题。
status: current
owner: ui
updated: 2026-11-13
canonical_for: ["design"]
supersedes: []
colors:
  primary: "#e2915f"
  primary-strong: "#f3b58f"
  on-primary: "#1b120c"
  on-danger: "#1b120c"
  bg: "#0e1013"
  surface: "#15181c"
  surface-raised: "#1c2025"
  surface-sunken: "#090b0d"
  text: "#eceef0"
  text-soft: "#c6cbd1"
  muted: "#99a1aa"
  border-soft: "#717b86"
  border-control: "#8b95a2"
  info: "#7cb7e8"
  success: "#63d29a"
  warn: "#efc25c"
  danger: "#f2777f"
  danger-strong: "#ff5c66"
  focus: "#f5b489"
  particle: "transparent"
  spotlight: "transparent"
typography:
  body: { fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif", fontSize: 13px, fontWeight: 400, lineHeight: 1.55 }
  body-lg: { fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif", fontSize: 14px, fontWeight: 400, lineHeight: 1.5 }
  title-sm: { fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif", fontSize: 16px, fontWeight: 600, lineHeight: 1.35 }
  meta: { fontFamily: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace", fontSize: 11px, fontWeight: 400, lineHeight: 1.35 }
rounded:
  sm: 8px
  lg: 14px
  xl: 18px
spacing:
  breakpoint-sm: 390px
  breakpoint-md: 720px
  breakpoint-lg: 900px
  breakpoint-xl: 1200px
  space-1: 4px
  space-2: 8px
  space-3: 12px
  space-4: 16px
  control-sm: 28px
  control-md: 34px
  control-lg: 40px
  control-mobile: 44px
  card-h: 232px
  card-h-md: 240px
  card-desc-h: 42px
  card-actions-h: 49px
  card-actions-h-lg: 45px
  band-overlap: 16px
  band-overlap-md: 24px
components:
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "{spacing.space-3}"
    height: "{spacing.card-h}"
  card-head:
    height: "{spacing.control-lg}"
  card-title:
    typography: "{typography.title-sm}"
    textColor: "{colors.text}"
  card-desc:
    typography: "{typography.body}"
    textColor: "{colors.muted}"
    height: "{spacing.card-desc-h}"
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
    rounded: 6px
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

Subdeck 是给技术用户长期使用的自托管控制台：信息密度高、操作明确、状态可信。视觉气质是冷静的钢蓝/石墨底加克制的铜色强调，不是营销页。默认深色（Graphite & Copper），浅色（Steel）为第二主题；两套主题共用语义 token。

界面应让人感到整齐、安静、可预期：卡片外框尺寸统一，内容按类型差异化；动效只做氛围和反馈，不承载信息；窄屏优先保证可读和可点。

## Colors

- **Primary**：深色铜色 `#e2915f`，浅色钢蓝 `#1f5c96`；只用于主操作、当前选中、关键强调。`primary-strong` 用于 hover/强调，`on-primary` 用于主色实底上的文字。
- **Info / Success / Warn / Danger**：语义状态色；`danger` 用于文字/描边，`danger-strong` 只用于实底危险按钮。状态不得只靠颜色，必须配文字或图标。
- **Surface 层级**：`bg` → `surface` → `surface-raised` → `surface-sunken` 用明度区分层级，不靠重阴影。
- **Border**：`border-soft` 用于普通分隔，`border-control` 用于输入/按钮边框；深浅语义不对称是已接受设计，同一层级必须同 token。
- **Theme-only**：`particle`/`spotlight` 深色为 `transparent`（不启用特效），浅色为半透明色调；`--color-bg-grid`、`--sd-border-card` 只按用途引用，不进入 token 映射。

### Theme Mapping

YAML `colors` 记录默认深色值；浅色覆盖如下，`docs:check` 校验与 `tokens.css` 一致。

| token | dark | light |
| --- | --- | --- |
| primary | #e2915f | #1f5c96 |
| primary-strong | #f3b58f | #174a7a |
| on-primary | #1b120c | #f4f9ff |
| on-danger | #1b120c | #f4f9ff |
| bg | #0e1013 | #dfeaf6 |
| surface | #15181c | #e9f1f9 |
| surface-raised | #1c2025 | #eef4fb |
| surface-sunken | #090b0d | #d4e2ef |
| text | #eceef0 | #17222e |
| text-soft | #c6cbd1 | #2b3a4a |
| muted | #99a1aa | #43566b |
| border-soft | #717b86 | #cfdce9 |
| border-control | #8b95a2 | #5d748b |
| info | #7cb7e8 | #0b6b70 |
| success | #63d29a | #176743 |
| warn | #efc25c | #7a5200 |
| danger | #f2777f | #ae1f2d |
| danger-strong | #ff5c66 | #8d1622 |
| focus | #f5b489 | #174a7a |
| particle | transparent | rgba(40, 96, 160, 0.22) |
| spotlight | transparent | rgba(205, 230, 255, 0.12) |

## Typography

系统 UI 字体优先，中文回退 PingFang SC / Microsoft YaHei / Noto Sans CJK SC；等宽只用于路径、slug、标签和大写元信息。字号阶梯 11–32px，正文 13px，大正文 14px，标题 16px，元信息 11px。

- 正文 400；标签 500；标题 600；仅页面主标题/展示数字可用 700。同一视图最多 3 种字重，不用字重替代层级。
- 路径、公开地址、slug 单行截断并保留 `title`；11px 小字若不用 mono，使用 `--text-meta` + `--font-sans`，不新增 token。

## Layout

- 内容最大宽 1280px，编辑器 1680px，正文 760px；侧栏 236px、收起栏 72px、顶栏 52px；移动底部导航 60px。
- 断点固定 `390 / 720 / 900 / 1200`；1440 是宽屏验收视口，不新增断点。390 单列，720 起双列，900 起三列/侧栏，1200 起四列；用 `minmax` + `gap`，不写死列宽。
- 间距基数 4px，半档 2px；页面 gutter 32/24/16px；卡片内边距 12px（<720）/16px（≥720）。
- 卡片：<720 高 232px，≥720 高 240px；头部 40px、描述槽 42px、操作槽 49px（<900）/45px（≥900）；场景带叠压 16px（<720）/24px（≥720）。上述几何只允许用 `--sd-*` token。
- 控件：桌面 28/34/40px，移动 44px；40/44px 是命中区验收底线。`--tap-min: 40px` 由 Button/Switch 消费（`<900` 的 40px 命中区）；命中区必须是可点击元素自身的盒子（伪元素不算），增大部分用等量负 margin 抵消，视觉、悬停底色与焦点环留在内层本体上。
- `z-sticky: 10`；`z-dialog: 60`。

## Elevation & Depth

用层叠表面 + 克制阴影表达层级，不用大面积玻璃/发光。`surface-sunken` 是凹层（页面底、输入框），`surface` 是普通卡片，`surface-raised` 是弹窗/浮层。边框始终存在，不能只靠阴影分层。

shadow-panel: inset 0 1px 0 rgba(236,238,240,.04), 0 1px 2px rgba(0,0,0,.36)
shadow-modal: 0 24px 64px rgba(0,0,0,.6)

浅色覆盖：`shadow-panel` = `inset 0 1px 0 rgba(255,255,255,.32), 0 1px 2px rgba(23,42,64,.07), 0 2px 8px rgba(23,42,64,.05)`；`shadow-modal` = `0 28px 72px rgba(15,32,52,.18), 0 8px 24px rgba(15,32,52,.1)`。深色更黑、更扩散；浅色更淡、带冷色。

## Shapes

- 卡片 14px（`radius-lg`），弹窗 18px（`radius-xl`），输入/按钮 8px（`radius-sm`），Badge 6px 方角 mono 标签（不是胶囊），pill 才用 999px。
- 同一视图最多两种圆角语义（容器大圆角 + 控件小圆角）；不要在同一层级混用 6/8/12/14。
- 场景头与内容之间的 16/24px 叠压由 `--sd-band-overlap` 控制，不得在页面写死。

## Components

- **CardShell**：资源/聚合/MCP 列表卡唯一外框，固定高度、固定槽位、固定操作区；内部结构为 `CardHead` / `CardTitle` / `CardPath` / `CardDesc` / `CardMeta` / `CardActions`。内容可按类型替换，但不得撑高外框；长文本单行/两行截断。
- **Button**：主按钮实底 `primary`；次按钮表面底 + 边框；危险操作默认红字/红边，实底危险按钮用 `danger-strong`。高度 28/34/40/44 四档，默认 `md` 34px；`<900` 的 sm/md 抬到 40px，lg 为 44px。
- **Switch**：轨道 36×20；根节点 = 命中区，默认形态 `<900` 为 40×40（负 margin 抵消，≥900 贴合轨道），卡片内 `hitArea="card"` 在所有宽度为 40×40；焦点环画在轨道上；视觉尺寸与命中区分离，不得只靠视觉尺寸。
- **Input**：凹面底、1px 边框；聚焦用 `focus` 色 2px 轮廓；错误态用 danger 边框 + 文本，不只变色。
- **Badge**：6px 方角、mono、uppercase、`text-meta`；用于状态/类型，不堆叠超过 3 个。
- **Dialog**：raised 面、18px 圆角、modal 阴影；header/body 内边距 20×16，footer 20×12；移动端全宽 + 安全区。
- **EmptyState**：实底 `surface` 面板；空态粒子必须在其四周可见（宿主提升到页面/列表层，面板 `max-w-[640px] mx-auto`）。
- **例外**：`AiCardShell` 是 AI 助手内嵌套卡（12px 圆角、左侧 2px accent、自动高度），不复用列表卡外框；MCP server 卡是独立 `CARD_SHELL` 体系，不与资源/聚合卡强行统一。

## Do's and Don'ts

- Do 用语义 token；除 `tokens.css` 与首屏兜底外不写 hex。
- Do 保持卡片外框等高；长文本截断并保留 `title`。
- Do 在浅色 + ≥900px + 非 reduced-motion + 非低端设备才启用粒子/聚光/漂移/视差；深色只保留静态铜光晕。
- Do 保证 WCAG AA；状态同时用文字/图标表达；保留 40/44px 命中区、可见 focus、键盘可达。
- Don't 用动效承载信息或无限循环干扰阅读。
- Don't 在页面/组件写死 16/24/232/240 等卡片几何；用 `--sd-*` token。
- Don't 混用多套圆角/阴影/字重制造层级；先调表面和间距。
- Don't 把 `AiCardShell` 当列表卡复用，也不要把列表卡塞进 AI 助手卡内。
- Don't 导出 DESIGN 替换 `tokens.css`；`tokens.css` 是运行时唯一值来源。

## Motion & Effects (Extension)

- 时长：press 100ms、fast 120ms、base 160ms、enter 200ms、exit 160ms、route-progress 320ms；只动 `transform`/`opacity`。
- 缓动：`ease-out` / `ease-enter` / `ease-exit` / `ease-in-out`；环境循环只允许 `sd-scene-drift` 28s alternate。
- 四道门槛：浅色 + `min-width: 900px` + `prefers-reduced-motion: no-preference` + 非低端（`hardwareConcurrency<=4`、`deviceMemory<=4`、`saveData` 任一命中即关闭）。
- 粒子：最多 48，30fps 上限，DPR≤2，页面隐藏暂停，canvas `aria-hidden`，卸载取消 rAF/observer；运行时颜色唯一来源是 `--sd-particle`（`warm-particles.tsx` 只读该 token）。
- 聚光：仅 fine pointer；事件委托 + rAF 写 CSS 变量，不 setState；指针离开/滚动后不得残留干扰阅读的光斑。
- 深色：不跑粒子/聚光/漂移/视差，只保留静态铜光晕；reduced-motion/低端：全部关闭，保留静态暖色背景，不得出现 canvas 或持续 rAF。

## Breakpoints & Viewports (Extension)

| 视口 | 列数/布局 | 场景头 | 卡片高 | 操作槽 | gutter |
| --- | --- | --- | --- | --- | --- |
| 390 | 单列、底部导航 | 128/88 | 232 | 49 | 16 |
| 720 | 双列 | 144/96 | 240 | 49 | 16 |
| 900 | 三列/侧栏 | 144/96 | 240 | 45 | 24 |
| 1200 | 三列、内容最大宽生效 | 144/96 | 240 | 45 | 24 |
| 1440 | 内容 1280 居中 | 144/96 | 240 | 45 | 24 |

1440 不是断点，是宽屏验收视口；1200 与 1440 信息密度一致，不出现横向溢出。

## Card Anatomy (Extension)

- 六个固定槽位：头部（40px，标题 + 类型/状态）、路径（mono 单行）、描述（42px，两行截断）、元信息、操作区（贴底）、可选进度/错误条。
- 同一网格内卡片等高、等宽；骨架与真实卡同高；卡片高度 232（<720）/240（≥720）。
- 操作区左右分组：左侧危险/次要操作，右侧主操作/Switch；`flex-wrap: nowrap`，右组贴右边缘；左组使用 `flex: 0 0 auto`，不得被右组挤压缩。
- `overflow: clip` 用于裁切内容，但必须保证 focus-visible 轮廓不被裁掉；`AiCardShell` 与 MCP server 卡不适用本解剖。

## Accessibility (Extension)

- 正文对比度 ≥4.5:1，大字 ≥3:1；两套主题都测。深色实底 danger 按钮用 `--color-on-danger`（#1b120c），两主题四组对比度单测均 ≥4.5:1。
- 所有图标按钮有 `aria-label`；卡片用 `article` + `aria-label`；错误 `role="alert"`；骨架 `aria-hidden` 或 `role="status"`。
- 键盘顺序与视觉一致；焦点环用 `focus` token、≥2px，不被 `overflow` 裁掉；`<900` 命中区 ≥40×40，桌面图标按钮 ≥28×28。
- 动效不承载信息；`prefers-reduced-motion` 下无环境循环；闪烁不超过 3Hz。

## Tooling & Limitations (Extension)

- 用 `@google/design.md@0.4.0` lint；alpha 工具不进入 `dependencies`/`devDependencies`，只通过 `npx` 运行；离线时显式 skipped，不伪装通过。
- 能表达：颜色/字体/字号/间距/圆角/组件 token、实色对比度警告、结构 lint。
- 不能表达：双主题（深色 YAML + 本节外的 Theme Mapping 表）、阴影/层级（单行 `shadow-*`）、断点（`spacing` + 视口表）、粒子/聚光/漂移/视差/30fps/DPR、卡片等高/槽位/`overflow: clip`、半透明对比度、主题切换首帧/canvas 泄漏。
- 本地规则：`docs:check` 校验 DESIGN 声明的 token 映射与 `tokens.css` 零差异；`npx @google/design.md@0.4.0 lint DESIGN.md` 必须 0 errors；`orphaned-tokens`/`token-summary` 警告需在任务产物逐条说明。
- 不运行 `export` 生成 Tailwind/CSS 变量替换 `tokens.css`；DESIGN 是契约子集，不是运行时值来源。
