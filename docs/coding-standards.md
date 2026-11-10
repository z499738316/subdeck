# Sub-Deck 代码规范 v2.0

- 生效日期：2026-11-09
- 适用范围：`server.js`、`src/`、`public/`、`scripts/`、`test/`
- 强制级别：**必须**（违反即不合并）、**应该**（默认遵守，偏离需说明）、**可以**（建议）
- 存量代码：不要求一次性改完；**新代码必须达标，改动存量文件时不得恶化**
- v2 变更：增加前端规范、密钥强制规则、前端目录与页面契约

---

## 0. 三条总原则

1. **先可读，再可测，最后才是“优雅”。** 设计模式只在能消除重复分支、隔离变化时使用。
2. **一个文件只服务一个变化原因。** 文件变大通常不是“代码多”，而是职责混在一起。
3. **行为和契约变更必须显式。** 不写兼容层，但必须列「旧 → 新」清单。

---

## 1. 运行时与模块

- Node.js `>=26.13.0`，ESM（`"type": "module"`），只使用稳定 API。
- 内置模块必须带 `node:` 前缀：`import fs from 'node:fs'`。
- 生产运行时不引入第三方依赖；新增运行时依赖必须单独评审（供应链、镜像体积、许可证）。
- 开发期允许 `devDependencies`（ESLint、Prettier 等），不得进入运行镜像。
- 禁止 CommonJS `require` / `module.exports`；唯一例外是第三方 `.cjs` bundle（如 Sub-Store）。
- 使用**命名导出**；禁止 `export default`。
- 顶层 `await` 只在入口使用；业务函数返回 Promise，由调用方决定等待。

```js
// 好
import path from 'node:path';
import { readSettings } from './settings.js';

// 不好
const path = require('path');
module.exports = { ... };
```

---

## 2. 目录与依赖边界

### 2.1 目标结构

```text
server.js                 # 组装根：读配置、装配、启动、优雅退出（≤300 行）
src/
  http/                   # 路由、鉴权、请求体、响应、错误映射
    router.js
    response.js
    middleware/
      auth.js
      body.js
      access-log.js
      error.js
      access-token.js
  modules/
    auth/                 # routes / service / repository
    settings/
    resources/
      kinds/              # 每种资源类型的校验、渲染、公开路径
    aggregates/
      formats/            # mihomo / sing-box / json / ...
      public-routes.js
    subscriptions/        # Sub-Store 对接与订阅检查
    ai-gateway/
      protocol/           # openai-chat / responses / anthropic / gemini
      routing/            # weighted / first / normal / fallback
      billing/            # 价格、预算、表达式
      usage/              # token / 字符 / 秒 / 张
      stream/             # SSE 与分块转换
      providers/          # TTS / ASR / 图片 / 视频
    ai-tools/
      tools/
    mcp/
      tools/
    family/
    notifications/
    logs/
  infra/
    db.js
    crypto.js
    logger.js
    http-client.js
    clock.js
    scheduler.js
  shared/
    slug.js
    errors.js
    validation.js
    text.js
```

### 2.2 依赖方向（必须）

```text
server.js / modules  ->  infra  ->  shared
modules A            -/->  modules B        # 需要协作时走 service 接口或 shared
shared               -/->  infra / modules  # shared 必须无副作用、无 IO
public/js            -/->  src              # 前端不得引用服务端文件
```

- 禁止循环依赖（`import-x/no-cycle` 必须为 0）。
- `shared/` 只放纯函数与常量：不读环境变量、不读写文件、不访问数据库、不打日志。
- 跨模块调用只能通过对方 `service` 的公开函数；不得直接读对方表。
- 一个模块的 `repository` 只能被本模块 `service` 调用。

### 2.3 文件归属

- 新增能力先决定属于哪个模块；没有归属说明模块边界没想清楚。
- 跨模块复用的工具进 `shared/`；只有一个模块用的工具留在模块内，不提前抽象。
- 一次性迁移/修复脚本放 `scripts/`，必须支持 `--dry-run`，默认不写数据。

---

## 3. 命名

| 对象 | 规则 | 示例 |
|---|---|---|
| 文件 | kebab-case | `ai-gateway.js`、`status-page.js` |
| 目录 | kebab-case | `ai-gateway/`、`book-source/` |
| 函数/变量 | camelCase | `normalizeResourceInput` |
| 常量 | UPPER_SNAKE_CASE | `MAX_ASR_BODY_BYTES` |
| 类/错误 | PascalCase | `HttpError`、`AiUpstreamError` |
| 布尔值 | `is/has/can/should` 前缀 | `isEnabled`、`hasKey` |
| 异步函数 | 动词开头，不强制 `Async` 后缀 | `fetchUpstream` |
| 路由处理 | `handle<Domain><Action>` | `handleCreateMcpServer` |
| 事件处理 | `on<Event>` / `handle<Event>` | `onSaveClick` |
| 数据库列 | snake_case | `created_at` |
| JSON/API 字段 | camelCase | `publicPath` |

- 禁止拼音缩写、无意义缩写（`tmp`、`data2`、`obj`、`res2`）。
- 禁止 `utils.js` 这种无边界文件名；按能力命名。
- 变量名不要带类型前缀（`strName`、`arrItems`）。

---

## 4. 格式

以 Prettier 为唯一事实来源：

```json
{
  "singleQuote": true,
  "semi": true,
  "trailingComma": "all",
  "printWidth": 100,
  "tabWidth": 2,
  "useTabs": false,
  "arrowParens": "always",
  "endOfLine": "lf"
}
```

- **不要**手工对齐、手工折行与格式化工具对抗。
- 存量文件先不整体格式化；只格式化本次改动的文件，避免巨型 diff。
- 长字符串、模板 HTML、正则不受 `printWidth` 约束，允许超长，但必须可读。
- 每个文件末尾保留一个换行；不保留行尾空格。
- 注释写“为什么”，不写“是什么”；复杂分支、反直觉处理、外部协议坑必须写。
- 禁止注释掉的死代码；需要保留的历史放 git。

---

## 5. 文件与函数规模

| 指标 | 新代码 | 存量 |
|---|---|---|
| 后端单文件行数 | ≤ 400，硬上限 600 | > 1000 行不得继续增长 |
| 前端页面模块 | ≤ 600 | 同上 |
| 前端组件 | ≤ 400 | 同上 |
| CSS 单文件 | ≤ 800 | 同上 |
| 单函数行数 | ≤ 60 | 修改超过 50 行时先拆分 |
| 单 render 函数 | ≤ 80 | 超过先拆 section |
| 函数参数 | ≤ 4；更多用 options 对象 | 同上 |
| 嵌套层级 | ≤ 3（`if/for/try` 合计） | 不再新增第 4 层 |
| 圈复杂度 | ≤ 15 | 超标函数加注释并登记拆分任务 |

规则：

- 超过 800 行的文件在 `docs/refactor-plan.md` 登记；拆分前不得新增独立功能。
- 一个函数只做一件事；“校验 + 转换 + 写库 + 发通知”必须拆成四步。
- 路由 handler 目标 ≤ 30 行：解析参数 → 调 service → 返回响应。
- 超长 HTML 模板必须拆成 `render<Section>()` 子函数或独立组件文件。
- 早返回优先，避免 `if` 金字塔。

```js
// 好：路由只做编排
async function handleCreateResource(req, res) {
  const input = await readJson(req);
  const result = await resourceService.create(input, { actor: getActor(req) });
  sendJson(res, 201, result);
}
```

---

## 6. 错误处理

- HTTP 业务错误统一抛 `HttpError(status, message, extra)`；禁止抛字符串/普通对象。
- 未知异常由统一错误中间件捕获：记录 `requestId + method + path + message + stack`，对外只返回通用消息。
- 禁止空 `catch`；确实要忽略时必须写原因。
- 禁止 `catch (err) { return null; }` 静默吞错；要么抛出，要么返回带 `error` 的结果。
- 异步调用必须 `await` 或显式 `.catch()`；禁止“发出去就不管”的 Promise。
- 错误信息面向用户时不含堆栈、SQL、文件路径、上游响应原文、密钥片段。
- 外部服务错误必须保留可诊断信息（状态码、上游 request id），但经过脱敏后写日志。
- 事务内失败必须回滚；多写操作必须使用事务。

---

## 7. HTTP API

- API 前缀 `/api/`；公开文件路径与 API 路径不得互相遮蔽。
- 路由集中在 `apiRoutes` 注册表；新增路由必须声明 `method`、`path`、`auth`、`handler`。
- 路径参数用正则捕获；禁止在 handler 里手工 `split('/')` 解析路径。
- 响应格式沿用现有约定：
  - 成功：`200/201` + 业务 JSON（列表用 `{ items, total }` 或现有同域格式）
  - 失败：`{ error: { message, code?, errors?, field? } }`
- 状态码：`400` 参数、`401` 未登录、`403` 无权限、`404` 不存在、`409` 冲突、`413` 过大、`429` 限流、`5xx` 服务端。
- 所有写接口必须鉴权；公开读取端点必须显式标注并做访问控制。
- 新增/修改接口必须同步更新前端 `api.js` 与测试。
- 不做旧版兼容；破坏性变更在产物中列「旧 → 新」。

---

## 8. 数据库

- 使用 `node:sqlite`，所有 SQL 放在模块 `repository`；`server.js` 与前端不得出现 SQL。
- 禁止字符串拼接 SQL；一律参数绑定。
- 多表写入、slug 变更、批量迁移必须包在事务中，并提供回滚路径。
- 迁移必须幂等：重复执行结果一致。
- 破坏性数据操作（删除、全量重写、slug 重生成）必须：
  1. 先备份数据库（含 `-wal`/`-shm` 或 `VACUUM INTO`）；
  2. 提供 `--dry-run`，输出变更摘要；
  3. 生产执行前获得用户确认；
  4. 生成旧值 → 新值映射报告，便于人工改外部链接。
- 时间统一存 ISO 8601 UTC 字符串；展示层再转本地时区。
- 布尔值存 `0/1`，在 repository 边界转换为 `boolean`。
- 不新增无索引的高频查询条件；新表必须说明主键、唯一约束与索引。

---

## 9. 密钥与访问控制（硬规则）

### 9.1 密钥即启用

- 任何保存访问密钥、Token、API Key 的字段，**不得有独立的启用开关**。
- 有密钥 = 生效；轮换 = 换新；删除对象 = 失效。
- 公开访问必须携带密钥，不允许匿名公开。
- 只有“停用整个对象”能让公开链接 404；不存在“关闭鉴权但继续公开”。

### 9.2 强制范围

| 对象 | 要求 |
|---|---|
| 资源（规则 / TVBox / 书源 / OPML / raw / profile） | 发布即自动生成访问密钥，公开访问强制校验 |
| 聚合（全部类型） | 创建/发布时自动生成访问密钥，强制校验 |
| 订阅 | 强制访问密钥 |
| 家庭状态页 | 启用即生成 token；停用=404；无“关闭鉴权” |
| MCP 服务 | 启用前必须有 Token；无 Token 自动生成 |
| MCP 聚合 | 同上；最后一个 Token 不能删除，必须先新增替代 |
| AI 上游 | 公网地址强制密钥；仅本机/私网地址允许 `auth: none` |
| AI 上游密钥池 | 无“启用该密钥”开关；有密钥即参与，删除即移除 |
| 通知渠道 | 密钥字段无独立开关；渠道启用时密钥必填；保留渠道暂停 |

### 9.3 实现要求

- Token 使用 `crypto.randomBytes` 生成，长度 ≥24 字节。
- 比较使用 `safeEqual`，禁止普通字符串比较。
- 公开端点统一走 `requireAccessToken` 中间件。
- `?token=` 继续保留给订阅客户端；访问日志必须脱敏，禁止记录完整 URL。
- 列表、日志、审计、接口响应只返回掩码，不返回明文。
- 迁移补齐的 Token 明文只写入 `data/secrets/access-tokens-<timestamp>.json`（0600），不进入普通报告/日志。

---

## 10. 日志、审计与敏感信息

- 日志使用统一 `logger`（`src/infra/logger.js`），禁止散落 `console.log`。
- 日志字段：`level`、`time`、`requestId`、`module`、`message`、`context`。
- 禁止记录：API Key、token、Cookie、密码、私钥、完整上游请求头/响应体、用户隐私内容。
- 敏感字段统一脱敏：`api_key`、`authorization`、`token`、`secret`、`password`、`cookie`。
- 审计日志与运行日志分离；审计只记录“谁在何时对什么做了什么”，不记录密钥明文。
- 错误上报前再次脱敏；不要把 `err.config.headers` 原样打印。
- 用户可见错误与内部日志分离：用户看到可操作提示，日志保留诊断信息。

---

## 11. 后端测试

- 使用 `node:test` + `node:assert/strict`；测试文件 `test/<module>.test.js`。
- 每个新模块至少覆盖：正常路径、边界值、错误路径、权限/鉴权。
- Bug 修复必须先补回归用例，再改代码。
- 数据库测试使用临时目录/临时库；**禁止连接生产数据**。
- 网络测试使用本地 mock server 或注入 fetch；不得依赖真实外网。
- 测试必须可重复、可并行（`--test-concurrency=2`）；不得依赖执行顺序。
- 并行子代理测试时共用父角色启动的**一个**服务实例（固定端口、临时 `DATA_DIR`），用唯一前缀隔离测试数据；worker 不得各自 `spawn server.js`。
- 关键纯函数（slug、计费表达式、协议转换）必须有表驱动测试。
- 测试断言行为，不断言实现细节；避免过度 mock。

---

## 12. 设计模式与扩展点

只在以下场景使用，且必须能在代码里指出“变化被隔离在哪里”。

| 场景 | 模式 | 落点 |
|---|---|---|
| 多种上游协议（OpenAI/Anthropic/Responses/Gemini） | Strategy + Adapter | `modules/ai-gateway/protocol/` |
| 多供应商 TTS/ASR/图片/视频 | Strategy + Registry | `modules/ai-gateway/providers/` |
| 资源类型渲染/校验/公开路径 | Factory + Registry | `modules/resources/kinds/` |
| 聚合输出格式（mihomo/sing-box/JSON...） | Strategy | `modules/aggregates/formats/` |
| 数据库访问 | Repository | `modules/*/repository.js` |
| 请求鉴权/限流/日志 | Middleware chain | `src/http/middleware/` |
| 路由注册 | Registry | `src/http/router.js` |
| MCP 工具定义 | Registry | `modules/mcp/tools/` |

禁止：

- 为了“以后可能扩展”提前抽象；至少有两个真实实现再抽。
- 全局事件总线、隐式依赖注入容器、万能 `BaseService`。
- 深层继承；优先组合。
- 在 `shared/` 放业务规则。

扩展点要求：

- 新增一个资源类型 = 新增一个 kind 模块 + 注册，不改核心 switch。
- 新增一个上游协议 = 新增一个 adapter + 注册，不改路由与计费核心。
- 新增一个设置分区 = 新增一个 section 模块 + Tab 注册，不改设置页主模板。
- 新增一个 AI 工具 = 新增 tool 定义 + 注册，不改网关主流程。

---

## 13. 重构规则

- **行为保持优先**：先补特征测试（characterization test），再动结构。
- **小步提交**：一次只做一类变化；功能变更与结构重构不混在一个提交。
- **不做长期 Strangler**：本项目明确不做旧版兼容；每域新实现验证通过后即删除旧代码。
- **先抽接口，再搬实现**：确定输入/输出/错误契约后再移动文件。
- **每次搬迁必须可回滚**：保留旧入口直到新入口验证通过。
- **不顺手改业务逻辑**：发现 bug 单独记录、单独修复。
- **文件拆分顺序**：纯函数 → 数据访问 → 业务服务 → 路由 handler → 启动装配。
- **删除优于保留**：旧分支、旧参数、旧字段、旧代码直接删。

---

## 14. 前端架构

### 14.1 目标结构

```text
public/js/
  core/
    api.js          # 唯一 fetch 出口
    router.js       # hash 路由
    store.js        # 跨页状态
    dom.js          # escapeHtml / 模板 / 事件委托
    a11y.js         # 焦点陷阱、键盘
    format.js       # 日期、大小、单位
  components/
    tabs.js
    modal.js
    toast.js
    form-field.js
    secret-field.js
    data-table.js
    empty-state.js
    error-state.js
    confirm.js
  pages/
    settings/
    ai-editor/
    resources/
    aggregates/
    mcp/
    logs/
    services/
    ai-assistant/
    login/
  app.js            # 启动 + 路由注册（≤300 行）
public/css/
  tokens.css        # 颜色、间距、圆角、阴影、字体
  base.css          # reset、排版、通用元素
  layout.css        # 壳层、侧边栏、页头、栅格
  components/       # 每个组件一个文件
  pages/            # 每个页面一个文件
```

### 14.2 页面模块契约

每个页面模块必须导出：

```js
export function renderSettings(ctx) { /* 返回 HTML 字符串 */ }
export function mountSettings(root, ctx) { /* 绑定事件，返回 { destroy() } */ }
```

- `render` 只负责生成 HTML，不发起请求、不写全局状态。
- `mount` 负责请求、事件、定时器；返回 `destroy()` 清理监听器、定时器、订阅。
- 页面之间不得互相 import；共享逻辑进 `core/` 或 `components/`。
- 页面入口统一注册到路由表，不在 `app.js` 里写页面细节。

---

## 15. 前端状态与 API

- URL 是筛选、分页、Tab 的事实来源；刷新后状态可恢复。
- 页面私有状态放闭包；跨页共享状态放 `core/store.js`。
- 禁止散落的 `window.*` 全局变量；禁止隐式共享可变对象。
- 所有请求走 `core/api.js`；统一处理 401、错误消息、超时。
- 页面模块不得直接 `fetch`；不得重复实现请求封装。
- 请求失败必须有用户可操作提示；禁止静默失败。
- 并发请求要防竞态：后发请求覆盖先发请求时使用序号或取消。

---

## 16. 前端 DOM 与事件

- 用户数据必须 `escapeHtml()` 或 `textContent`；禁止拼接未转义值。
- 禁止 `eval`、`new Function`、内联 `onclick`。
- 事件使用委托或统一绑定；`mount` 时绑定，`destroy` 时解绑。
- 禁止在模板里写业务逻辑；模板只做展示。
- 列表渲染使用 keyed diff 或稳定 DOM 更新，避免全量重建导致焦点丢失。
- 弹窗、抽屉、Tab 切换不得销毁表单 DOM；用 `hidden` 切换。

---

## 17. 前端表单

- 单一提交入口；禁止多个按钮各自组装请求。
- 字段级校验 + 表单级错误摘要；错误信息给动作，不只说“失败”。
- 隐藏分区内出现错误时，自动切到对应 Tab 并聚焦第一个错误字段。
- 提交中禁用按钮并显示 loading；防重复提交。
- 有未保存修改时离开页面必须确认（dirty guard）。
- 密钥字段永不回显明文；统一 `SecretField` 组件（掩码、轮换、复制）。
- 复制含密钥的链接时必须明确提示“链接包含访问密钥”。

---

## 18. 前端组件与状态

组件必须覆盖四态：

- **loading**：骨架或占位，不用空白。
- **empty**：说明为什么空、下一步做什么。
- **error**：错误原因 + 重试入口。
- **disabled**：说明为什么不可用。

其他要求：

- 按钮、输入、开关、下拉、表格、弹窗、Toast、Tab 统一使用组件，不逐页重写。
- Toast 只做结果通知，不代替字段错误。
- 破坏性操作必须二次确认，说明影响范围。
- 组件必须有明确输入、输出事件、可访问名称。

---

## 19. 前端可访问性

- 交互元素必须是 `button` / `a` / 原生表单控件，禁止用 `div` 模拟。
- 所有图标按钮必须有 `aria-label`。
- 键盘可完成主要操作：Tab、Enter、Space、Esc、方向键。
- Tab 使用 `role="tablist"` / `role="tab"` / `role="tabpanel"`；支持左右方向键、Home/End。
- 弹窗打开时焦点进入弹窗，Esc 关闭，关闭后焦点回到触发元素。
- 使用 `focus-visible` 样式，不删除焦点轮廓。
- Toast / 异步结果使用 `aria-live`。
- 颜色对比度满足 WCAG AA；不能只用颜色表达状态。

---

## 20. 前端 CSS 与设计令牌

- 颜色、间距、圆角、阴影、字号只用 `tokens.css` 变量；禁止魔法值。
- 新增变量写入 `:root`，并同时提供深色/浅色值。
- CSS 分四层：tokens → base → layout → components/pages。
- 页面样式必须限定在页面根类名下，禁止泄漏到全局。
- 类名使用 `block__element--modifier` 风格；禁止无语义类名（`.box2`、`.red`）。
- 单文件 ≤800 行；超过即拆分。
- 禁止 `!important`，唯一例外是工具类 `.u-hidden` 等。
- 断点统一：390 / 720 / 900 / 1200；禁止随意新增断点。
- 移动端表格转卡片或横向滚动；页面不得横向溢出。
- 长设置页一律顶部 Tab；Tab 横向滚动不换行。

---

## 21. 前端安全

- 禁止把密钥、Token 写入 `localStorage` / `sessionStorage`。
- 禁止把密钥拼进页面 URL 历史；复制链接时单独处理。
- 所有用户输入输出必须转义；富文本必须白名单清洗。
- 不使用 `eval`、`new Function`、动态 `script` 注入。
- 第三方资源必须固定版本；不引入来源不明的 CDN。
- 错误信息不展示堆栈、接口地址、内部路径。

---

## 22. 前端性能

- 首屏只加载当前页面模块；重页面动态 `import()`。
- 列表搜索/筛选防抖；避免每次输入全量重渲染。
- 避免布局抖动：先占位后填充；图片/图表固定尺寸。
- 长列表分页或虚拟滚动；禁止一次渲染上千节点。
- 避免在循环里读写布局属性；批量更新 DOM。
- 页面切换必须清理定时器、轮询、WebSocket、事件监听。

---

## 23. 前端测试

- 每个页面至少一个真实 Chrome 冒烟：渲染、主操作、390px、深浅色。
- 组件测试覆盖：默认态、loading、empty、error、键盘操作。
- 表单测试覆盖：校验失败、错误定位、保存成功、dirty guard。
- 密钥测试覆盖：不回显明文、轮换后旧 token 失效、复制链接提示。
- 使用 CDP + 真实 `app.css`/`app.js`；无 Chrome 时明确 skip 或失败，不静默通过。
- 关键页面保留截图基线（390/900/1440，深/浅色）。

---

## 24. 质量门禁

提交/合并前必须全部通过：

```bash
npm run lint          # ESLint
npm run format:check  # Prettier check
npm run check:size    # 文件/函数规模检查
npm test              # node:test 全量
```

附加门禁：

- `git diff --check` 无空白错误。
- 后端无文件 >600 行（存量 >1000 行不得增长，最终清零）。
- 前端无页面 >600 行、组件 >400 行、CSS >800 行。
- 无未转义用户数据；无密钥明文进入日志/响应/仓库。
- 所有公开端点匿名访问返回 401/404。
- Token 轮换后旧 Token 立即失效。
- 涉及 DB/认证/MCP/路由/计费/Nginx 的改动必须走完整流程并做安全审查。
- 生产发布前工作区干净、已推送；破坏性数据变更先备份并获用户确认。
- PR/产物必须包含：改动摘要、不兼容变更、测试证据、回滚方式。

### 24.1 当前实现（2026-11-09 起）

以上规则不变；本节只说明落地方式。

- 工具：pinned devDependencies（ESLint flat config、Prettier、espree、globals）+ `scripts/` 下的变更集检查脚本；`npm ci` 可复现，不进入运行镜像。
- 门禁命令：`npm run gate:dev` = `git diff --check HEAD` → `lint` → `format:check` → `check:size`；`npm run gate:test` 再加全量 `npm test`。流水线通过项目根 `.claude/pipeline-gates.json` opt-in，失败即阻断 `finish`。
- 变更口径：只检查相对任务 base 的新增/修改文件与未跟踪文件；新文件严判，存量文件按基线/阈值判定，不要求一次性清理历史违规。
- 基线：`.quality/lint-baseline.json`（文件 + 规则计数）、`.quality/format-exempt.json`（base 即不干净的存量文件）、`.quality/size-exempt.json`（显式豁免及理由）。基线只由显式命令生成/更新，门禁内不自动写入。
- 基线读取：lint 门禁以 base 提交中的 `.quality/lint-baseline.json` 为准，工作区抬高的计数不生效；base 无基线时仅在本次变更新增该文件（或显式 `LINT_BASELINE_BOOTSTRAP=1`）时 bootstrap，并核对存量变更文件基线不高于 base 实际违规。size 豁免只对 base 已存在的文件生效，新增文件不得豁免。
- 工具类：`tools/**` 作为独立 tooling 分类，新文件 ≤1600 行、函数 ≤90 行（当前全局流水线工具 1459 行）；仍执行阈值跨越与 >1000 行不得增长规则。
- 已知限制：lint 按计数而非按行抑制，修掉同一规则的旧违规可抵消新违规；脏格式存量文件的新增行不做逐行格式拦截（空白错误仍由 `git diff --check` 覆盖）；函数规模按 AST 名称 + 出现顺序近似匹配，重命名/移动按新函数严判。后续增强（未纳入当前门禁）：导入环、参数个数、嵌套层级、圈复杂度、HTML/Markdown 格式。

---

## 25. AI 研发约定

- 开工前读 `CLAUDE.md` 与本文；产物中引用本规范版本。
- 不得自行扩大范围；需求外的“顺手重构”必须单列。
- 不得引入兼容层；破坏性变更列「旧 → 新」。
- 不得把密钥、token、生产数据写入代码、测试、日志或产物。
- 新增依赖、修改数据库 schema、改变公开路径必须显式标注并等待确认。
- 代码写完后先自检第 5、6、9、10、23 节，再交给测试。

---

## 附录 A：提交前自检清单

- [ ] 文件和函数没有超过规模上限
- [ ] 没有新增循环依赖
- [ ] 错误没有被吞掉，用户错误不含内部细节
- [ ] 日志没有密钥/token/隐私
- [ ] 密钥字段没有启用开关，公开访问强制鉴权
- [ ] SQL 参数化，多写操作有事务
- [ ] 新路由有鉴权声明与测试
- [ ] 前端用户数据已转义，Tab/弹窗可键盘操作
- [ ] 页面有 loading/empty/error/disabled 四态
- [ ] 移动端 390px 无横向溢出
- [ ] 新功能有测试，bugfix 有回归用例
- [ ] 破坏性变更已列「旧 → 新」，数据变更可回滚
- [ ] `npm run lint && npm run format:check && npm run check:size && npm test` 通过
