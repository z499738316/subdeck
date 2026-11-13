# UI / 交互上下文

> 开工入口：`AGENTS.md` → `docs/README.md` → `context/shared.md` → 本文件。

## 技术形态

- React 19 + TypeScript + Vite + Tailwind CSS v4 + shadcn/ui（Radix）。源码 `web/`，构建产物 `public/`；不写原生 `public/js`/`public/css`。
- 路由 React Router v7，沿用 `#/...` 页面清单；URL 是筛选/分页/Tab 的事实来源。
- 状态：TanStack Query（服务端）、Zustand（少量全局客户端）、React Hook Form + Zod（表单）。
- 主题：`data-theme` 切换 `dark`/`light`，默认跟随系统；Tailwind v4 `@theme` 映射 `web/src/styles/tokens.css`。

## 视觉契约

- 唯一契约 `DESIGN.md`；颜色/间距/字体/圆角/阴影/断点一律用 token，不硬编码颜色或卡片几何。
- 默认深色 Graphite & Copper，浅色 Steel；两主题共用语义 token，同一层级必须同 token。
- 视觉可大胆重做，但保留可用性底线：深浅色、390px 无横向溢出、键盘可达、四态齐全、密钥不回显。
- 卡片：资源/聚合/MCP 列表共用 `CardShell`，固定高度、固定槽位、操作区贴底；`AiCardShell` 与 MCP server 卡是明确例外，不要误统一。

## 布局与组件

- 应用壳：侧栏 + 内容区；`AppShell` 负责导航、页脚、底部导航与安全区。
- 组件：shadcn/ui（Button/Input/Select/Switch/Dialog/Sheet/Tabs/Table/Toast/Tooltip 等）+ 项目封装（SecretField、数据表、空/错状态、确认框）。
- 常见结构：卡片列表、标签页、Dialog/抽屉、行内操作、空状态、Skeleton；危险操作二次确认，表单错误就近提示。

## 响应式与可访问性

- 断点固定 `390 / 720 / 900 / 1200`，1440 是宽屏验收视口（内容最大宽 1280），不新增断点。
- 390：侧栏收起、表格转卡片或横向滚动、操作不换行溢出、弹窗不超视口；移动端触控目标 ≥40px，命中区不能只靠视觉尺寸。
- 键盘顺序与视觉一致；focus-visible 轮廓 ≥2px 且不被 `overflow: clip` 裁掉；图标按钮必须有 `aria-label`。
- 正文 AA 4.5:1、大字 3:1；状态不能只靠颜色。

## 上游审查与交付

- 先读 `00-request.md`、`01-requirements.md`，核对用户原意、范围、验收可测性、实现可行性。
- 需求不合理时，在 `02-ui.md` 写 `## 上游审查意见`（问题/证据/影响/期望修改），返回摘要建议打回；不自行改需求，不调用流水线命令。
- 被 `rework` 后写 `## 对打回的回应`。
- 输出页面/组件结构、四态、交互流程、断点行为、复用点；变更列「旧 → 新」；群消息 ≤10 行，详细稿发私聊。
