# UI / 交互上下文

## 技术形态

- 原生 HTML + CSS + ES Module JS，**没有前端框架、没有构建步骤**。
- 入口：`public/index.html`；主逻辑 `public/js/app.js`；通用组件 `public/js/ui.js`；请求封装 `public/js/api.js`；统计页 `public/js/stats.js`；AI 助手 `public/js/ai.js`；主题 `public/js/theme.js`；diff `public/js/diff.js`。
- 样式全部在 `public/css/app.css`；主题由 `data-theme`（`dark` / `light`）和 `data-theme-mode`（跟随系统）控制。

## 视觉语言

- 默认跟随系统（`data-theme-mode="auto"`，无系统偏好时用深色）；浅色通过 `:root[data-theme="light"]` 覆盖同一组 CSS 变量。
- 主色 `--accent: #5b9dff`（浅色 `#2f6fed`）；成功 `--success`、警告 `--warn`、危险 `--danger`。
- 面板/卡片：`--panel`、`--card-bg`、`--border`、`--radius: 14px`、`--shadow`。
- 字体：正文 `--sans`，代码/规则 `--mono`。
- **新增样式必须用变量，不要硬编码颜色**；否则浅色主题会坏。

## 布局与组件

- 左侧固定侧栏 + 右侧 `#page`；资源页使用标签页 `[data-tab]`（资源配置、聚合配置等）。
- 可复用组件在 `public/js/ui.js`：`icon()`、`logoMark()`、`escapeHtml()`、`toast()`、`mountModal()`、`confirmDialog()`、`copyText()`、`formatBytes()`、`formatDateTime()`、`timeAgo()`、`debounce()`、`slugify()`。
- 常见结构：卡片列表、标签页、右侧/居中 modal、抽屉、行内操作按钮、空状态、骨架/加载态。
- 危险操作必须二次确认；表单错误就近提示，不用 alert。

## 响应式

- 主要断点：`1100px`、`900px`、`720px`、`640px`、`480px`；窄屏补丁到 `390px`、`360px`。
- 移动端优先保证 390px：侧栏收起、表格可横向滚动或改卡片、操作按钮不换行溢出、弹窗宽度不超出视口。
- 触摸目标至少约 40px；不要让 hover 成为唯一交互方式。

## 上游审查与打回

开工先读 `00-request.md` 和 `01-requirements.md`，逐条核对：与用户原意一致、范围清楚、验收标准可测、技术形态可实现。

发现产品需求不合理（自相矛盾、不可实现、缺少关键定义、验收标准不可测）时：

- 不要沉默照做，也不要自行改需求。
- 在 `02-ui.md` 写 `## 上游审查意见`：问题、证据（引用需求原文）、影响、期望修改；此时不必写完整 UI 方案。
- 在返回给助理的摘要里写明“建议打回产品”、具体原因和建议修改方式；`finish` / `reject` / `feishu-role --reject` 由助理执行，你不要自己调用流水线命令。
- 打回发送成功后 UI 阶段会被重置；等产品修改完，重新 `start ui` 再做完整方案。
- 同一目标最多打回 2 次；仍争执就写清证据交给助理裁决，不要反复打回或用 `rework` 绕过。
- 被 `rework` 后重做时，`02-ui.md` 要写 `## 对打回的回应`，说明如何吸收产品的新需求或裁决。

## 设计交付

- 先读现有页面和 `docs/screenshots/` 截图，沿用现有结构，不要凭空造一套新视觉。
- 输出：页面/组件结构、关键状态（空/加载/错误/成功）、交互流程、断点行为、复用点；必要时给 ASCII 线框。
- 页面路径、公开链接、交互行为变化时，在 `02-ui.md` 列「旧 → 新」；不做旧版 UI 兼容分支。
- 群消息 10 行以内；详细设计稿用文件发私聊，不贴大段 CSS/JS。
