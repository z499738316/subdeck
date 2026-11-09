# Sub-Deck 彻底重构方案 v2.0

- 日期：2026-11-09
- 依据：`docs/coding-standards.md` v2.0
- 目标：后端彻底重写、前端结构重写、统一 slug、密钥强制启用
- 原则：不做旧版兼容；行为保持；每阶段可验证、可回滚；生产变更先备份并确认

> **状态：P0 已授权执行（2026-11-09，任务 20261109110953）。** 本文档随规范一并入库，用于说明现状审计、目标结构与分阶段思路；本次仅授权 P0 基线（只读盘点、文档与备份），P1–P9 仍须另立任务、逐阶段评审并走完整流程（高风险 + 安全审查 + 生产确认）。

---

## 1. 拍板结论

| 项目 | 决定 |
|---|---|
| 架构 | **Node.js 单语言模块化单体**，不拆 Python |
| 数据库 | 保留 SQLite（`node:sqlite`），SQL 收进 repository |
| 重写方式 | 按域重写，同阶段删除旧实现，**不做兼容层** |
| 前端 | 信息架构与路由保持；视觉/组件/交互可大胆改；内部彻底重写 |
| 公开链接 | 全部重新生成，旧链接 404 |
| 唯一保留的契约 | 当前前端调用的 `/deck/api/*` 形状（本期过渡契约，不是兼容层） |
| Sub-Store | 继续用官方 Node bundle 子进程，包一层 adapter |
| 未提交代码 | 已回滚（`app.js`、`app.css`、`tabs.js`） |

---

## 2. 现状审计

| 指标 | 现状 | 问题 |
|---|---|---|
| `server.js` | 5,991 行 | 启动、工具、路由、handler、公开端点混在一起 |
| `src/ai-gateway.js` | 6,496 行 / 239 KB | 协议、路由策略、计费、用量、流式转换耦合 |
| `src/ai-tools.js` | 4,687 行 | 工具定义与执行逻辑耦合 |
| `src/audit-detail.js` | 2,622 行 | 审计展示与业务细节耦合 |
| `src/book-source-checks.js` | 2,559 行 | 检查、导出、展示耦合 |
| `src/ai-protocol.js` | 2,349 行 | 多协议转换集中在一个文件 |
| `src/db.js` | 2,141 行 | schema、迁移、查询混在一起 |
| 后端总量 | 61,598 行 / 53 个文件 | 7 个文件 >2,000 行 |
| `public/js/app.js` | 15,551 行 | 列表、编辑、设置、聚合、弹窗全部在一个文件 |
| `public/js/stats.js` | 3,148 行 | 统计展示 |
| `public/js/book-source-checks.js` | 2,851 行 | 检查 UI |
| `public/css/app.css` | 23,357 行 | 122 个 media query、27 个 `!important`、颜色硬编码 |
| 前端总量 | 42,865 行 | 126 处 `innerHTML`、244 处 `addEventListener` |
| lint/format | 无 | 没有自动门禁 |
| slug 生成 | 至少 6 套实现 | 规则、长度、后缀、大小写、回退策略不一致 |
| 密钥开关 | 多处可选 | 访问密钥、上游密钥、MCP Token 存在启用开关 |

---

## 3. 为什么不是 Python 后端

| 因素 | 现状 | 拆 Python 的后果 |
|---|---|---|
| Sub-Store | 官方 `sub-store.bundle.js` 作为 Node 子进程内嵌（Dockerfile 固定 2.44.2） | Python 后端仍必须带 Node 运行时，拆分不减少组件 |
| 代码规模 | 后端 6.2 万行、前端 4.3 万行、测试 6.9 万行 | 重写工作量约为 Node 的 1.8–2.5 倍 |
| AI 网关 | 流式 SSE、协议转换、计费、用量，6,496 行 | Python 一样要重写全部细节，重新踩协议坑 |
| MCP | 已有完整工具/聚合/Token 实现 | 两种语言都有 SDK，无额外收益 |
| 部署 | 1 个进程、1 个镜像、1 个 SQLite | 变成 FastAPI + Uvicorn + Node sidecar + 反向代理 |
| 运维 | 1 套鉴权/日志/审计/健康检查 | 2 套鉴权、2 套配置、2 套日志、跨进程错误映射 |
| SQLite | 单进程内 `node:sqlite` | 两进程同时写库，需处理 WAL 锁、迁移竞态 |

结论：**代码乱是结构和边界问题，不是语言问题。** 换 Python 不会自动解决 6,000 行大文件、6 套 slug、无 lint 门禁。

只有在出现明确的新能力需求（本地模型推理、向量检索、OCR、数据科学）时，才增加独立 Python sidecar，不重写主后端。

---

## 4. 目标后端架构

```text
server.js                     # ≤300 行：读配置、装配、启动、优雅退出
src/
  http/
    router.js
    response.js
    middleware/
      auth.js
      body.js
      access-log.js
      error.js
      access-token.js
  modules/
    auth/
    settings/
    resources/
      kinds/
    aggregates/
      formats/
      public-routes.js
    subscriptions/
    ai-gateway/
      protocol/
      routing/
      billing/
      usage/
      stream/
      providers/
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

依赖方向：

```text
server.js / modules  ->  infra  ->  shared
modules A            -/->  modules B
shared               -无 IO、无副作用->
public/js            -/->  src
```

### 4.1 设计模式落点

| 变化点 | 模式 | 扩展方式 |
|---|---|---|
| 上游协议 | Adapter + Strategy | 新增 `protocol/<name>.js` 并注册 |
| 路由策略 | Strategy | 新增 `routing/<name>.js` |
| TTS/ASR/图片/视频供应商 | Registry + Strategy | 新增 provider 文件并注册 |
| 资源类型 | Factory + Registry | 新增 `kinds/<kind>.js` |
| 聚合输出格式 | Strategy | 新增 `formats/<format>.js` |
| MCP 工具 | Registry | 新增 `tools/<tool>.js` |
| 数据库 | Repository | 每模块一个 repository |
| HTTP 横切 | Middleware chain | 追加中间件 |

禁止：万能基类、全局事件总线、为单一实现提前抽象。

---

## 5. 目标前端架构

```text
public/js/
  core/
    api.js
    router.js
    store.js
    dom.js
    a11y.js
    format.js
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
  tokens.css
  base.css
  layout.css
  components/
  pages/
```

页面模块契约：

```js
export function renderSettings(ctx) { /* HTML */ }
export function mountSettings(root, ctx) { /* 绑定，返回 { destroy } */ }
```

- 页面之间不互相 import。
- URL 是筛选/分页/Tab 的事实来源。
- 所有请求走 `core/api.js`。
- 事件绑定必须在 `destroy()` 中清理。
- 密钥字段统一 `SecretField`。

---

## 6. 密钥强制启用方案

### 6.1 规则

- 有密钥 = 生效，无独立启用开关。
- 公开访问必须携带密钥，不允许匿名公开。
- 只有停用整个对象能让公开链接 404。
- 列表、日志、审计、接口响应只返回掩码。

### 6.2 改造矩阵

| 位置 | 现状 | 改为 |
|---|---|---|
| 资源访问密钥 | 可选，`启用访问密钥` 勾选框 | 发布即自动生成，强制校验；仅保留轮换 |
| 订阅访问密钥 | 可选，`checked/inputDisabled` | 强制生成；仅保留轮换 |
| 聚合访问密钥 | 部分强制（profile、AI 网关已强制） | 全部强制 |
| 家庭状态页 | 启用 + token，可停用 | 启用即生成；停用=404；无关闭鉴权 |
| MCP 服务 | 可无 Token | 启用前必须有 Token；无则自动生成 |
| MCP 聚合 | 可无 Token | 同上；最后一个 Token 不能删除 |
| AI 上游密钥池 | 每个密钥有启用开关 | 去掉开关；有密钥即参与 |
| AI 上游鉴权 | 可选 `auth: none` | 公网强制密钥；仅本机/私网允许 `auth: none` |
| 通知渠道 | 密钥 + 渠道启用开关 | 密钥字段无开关；渠道启用时密钥必填 |

### 6.3 安全实现

- `crypto.randomBytes` 生成，≥24 字节。
- `safeEqual` 比较。
- 统一 `requireAccessToken` 中间件。
- 访问日志脱敏，不记录完整 URL。
- 迁移补齐的 Token 明文只写入 `data/secrets/access-tokens-<timestamp>.json`（0600）。

### 6.4 数据影响

- 现有对象：保留已有 token；缺失的自动生成。
- 旧链接：slug 全变，旧链接 404（用户已确认）。
- 客户端：需要更新订阅地址、MCP 地址、状态页地址；Token 可通过管理页面轮换/复制。

---

## 7. slug 统一方案

### 7.1 唯一实现

`src/shared/slug.js`：

- `slugifyName(name)`
- `buildSlug({ name, prefix, id, reserved })`
- `ensureUnique(base, exists, { maxLength })`
- `isValidSlug(slug)`

### 7.2 规则

**字符集**：小写 `a-z`、数字 `0-9`、连字符 `-`；首尾必须是字母或数字。
**长度**：基础 ≤48；冲突后缀后 ≤56。
**转换**：

1. `String(name).normalize('NFKD')`，去掉组合音标。
2. 转小写。
3. 非 `[a-z0-9]+` 连续段替换为单个 `-`。
4. 去掉首尾 `-`，合并连续 `-`。
5. 截断到 48，再去掉尾部 `-`。
6. 纯中文/符号回退 `<prefix>-<id>`。
7. 冲突追加 `-2`、`-3`……按 id 升序稳定分配。

**前缀映射**：

| 对象 | 前缀 | 示例 |
|---|---|---|
| 代理规则 | `rules` | `rules-42` |
| 书源净化规则 | `rules-replace` | `rules-replace-8` |
| 书源目录规则 | `rules-toc` | `rules-toc-5` |
| TVBox 源 | `tvbox` | `tvbox-12` |
| 书源合集 | `booksrc` | `booksrc-3` |
| OPML | `opml` | `opml-2` |
| 通用文件 | `raw` | `raw-9` |
| AI 模型 | `ai` | `ai-6` |
| 订阅聚合 | `sub` | `sub-4` |
| TVBox 聚合 | `tvbox-agg` | `tvbox-agg-2` |
| 书源聚合 | `booksrc-agg` | `booksrc-agg-2` |
| 整包配置 | `profile` | `profile-1` |
| AI 网关 | `cc` | `cc-2` |
| MCP 服务 | `mcp` | `mcp-3` |
| MCP 聚合 | `mcp-agg` | `mcp-agg-1` |
| 家庭状态页 | `status` | `status`（保留可配置） |

**保留字**：`subdeck`、`api`、`deck`、`mcp`、`sub`、`rules`、`tvbox`、`booksource`、`profile`、`cc`、`raw`、`opml`、`assets`、`favicon.ico`。

**命名空间**：

- 资源与聚合共享公开路径命名空间。
- MCP 服务独立。
- MCP 聚合独立。
- 家庭状态页独立。

### 7.3 迁移范围

- `resources.slug`
- `aggregates.slug`（含隐藏订阅链接）
- `mcp_servers.slug`
- `mcp_aggregations.slug`
- `mcp_aggregation_servers.slug`（每个聚合内重新生成）
- `settings.family_status_page_slug`
- TVBox 内部 `source.slug` 渲染时生成，不落库

不迁移：`access_logs.slug`、`audit_logs` 历史。

---

## 8. 数据迁移

### 8.1 脚本

```bash
node scripts/migrate-slugs.js --dry-run   # 默认，只读
node scripts/migrate-slugs.js --apply     # 备份后写入
node scripts/migrate-slugs.js --report    # 只输出映射
```

Token 补齐单独脚本或同一迁移的分区：

```bash
node scripts/migrate-access-tokens.js --dry-run
node scripts/migrate-access-tokens.js --apply
```

### 8.2 流程

1. 备份数据库（`VACUUM INTO` 或停写后复制 `.db` + `-wal` + `-shm`）。
2. 以 id 升序生成 slug，资源与聚合共享 `used` 集合。
3. 生成 MCP 服务/聚合/成员 slug（各自命名空间）。
4. 规范化家庭状态页 slug。
5. 补齐缺失 Token，写入 0600 文件。
6. 单事务写入；任一步失败回滚。
7. 校验：无重复、无非法、无空值、保留字已避开。
8. 输出 `data/slug-migration-<timestamp>.json`：`table, id, name, oldSlug, newSlug`。
9. 生成「旧链接 → 新链接」清单。
10. 生成 Token 清单（仅 0600 文件）。

### 8.3 回滚

停止服务 → 恢复备份 → 重启；映射报告保留。

### 8.4 风险

- 公开链接全部变化（用户已确认可接受）。
- MCP 聚合成员 slug 变化会改变工具名前缀，外部客户端需重新拉取工具列表。
- 家庭状态页旧地址失效。
- 迁移期间必须停写；生产由部署角色执行并确认。

---

## 9. 分阶段实施

| 阶段 | 内容 | 交付 | 预估 |
|---|---|---|---|
| **P0 基线** | 全量测试基线、API/公开端点清单、DB 备份、规范 v2 定稿 | `docs/refactor-baseline.md`、契约清单 | 1–2 天 |
| **P1 基础设施** | ESLint/Prettier/EditorConfig/check-size、`shared/slug.js`、`infra/logger.js`、`http/response.js`、错误中间件、`requireAccessToken` | 门禁可运行、slug 单测 | 3–4 天 |
| **P2 低风险域** | auth、settings、resources、aggregates、family、notifications、logs 重写 | 新模块 + 契约测试，删旧代码 | 4–6 天 |
| **P3 订阅域** | subscriptions、Sub-Store adapter、公开端点迁移 | 公开链接行为测试 | 3–4 天 |
| **P4 MCP** | 服务、聚合、Token、工具注册表 | MCP 全链路测试 | 3–4 天 |
| **P5 AI 网关** | protocol/routing/billing/usage/stream/providers/ai-tools 重写 | 请求/响应/计费基线对比 | 6–8 天 |
| **P6 装配与迁移** | `server.js` ≤300 行；slug + Token 迁移；旧→新映射 | 迁移 dry-run/apply 报告 | 2–3 天 |
| **P7 前端基础层** | core、components、tokens、CSS 分层、页面壳 | 组件库 + 样式基线 | 3–4 天 |
| **P8 页面重写** | 设置、AI 编辑器、列表、聚合、MCP、日志、服务、AI 助手 | 逐页真实 Chrome 测试 | 6–8 天 |
| **P9 收尾** | 全量回归、安全审查、性能对比、发布/回滚演练 | 验收报告 | 2–3 天 |

**总工期**：单人串行约 6–8 周；前后端并行约 4–5 周。

### 9.1 页面重写顺序

1. App 壳层、导航、路由。
2. 设置页（服务与集成 / AI 计费 / AI 预算 / 外观与安全）。
3. AI 模型编辑器（模型与能力 / 上游连接 / 计费与预算）。
4. 资源列表与编辑器（规则、TVBox、书源、OPML、raw、profile）。
5. 聚合页（substore、rules、tvbox、book source、AI、profile、MCP）。
6. MCP 页（服务、聚合、Token、工具、内置）。
7. 日志/统计/审计详情。
8. 服务与家庭状态页、客户端指引。
9. AI 助手。
10. 登录/初始化。

---

## 10. 测试矩阵

| 层级 | 验证 |
|---|---|
| 单元 | slug 表驱动、计费表达式、协议转换、Token 生成与比较 |
| 集成 | 资源 CRUD、聚合发布、MCP Token、设置保存、通知 |
| 契约 | 所有 `/deck/api/*` 的 method/path/auth/请求/响应 |
| 端到端 | 设置页 Tab、AI 编辑保存、公开链接、MCP 连接 |
| 安全 | 匿名访问 401/404、Token 轮换失效、日志无明文、XSS |
| 数据 | 迁移前后行数、唯一约束、映射完整性、回滚 |
| 前端 | 每页真实 Chrome、390/900/1440、深浅色、键盘 |
| 性能 | 迁移前后首屏、API P95、AI 网关延迟 |

---

## 11. 不兼容变更清单（模板）

| 类型 | 旧 | 新 | 影响 | 用户动作 |
|---|---|---|---|---|
| 公开链接 | `/sub/old.yaml` | `/sub/new.yaml` | 旧链接 404 | 更新客户端订阅 |
| MCP 地址 | `/mcp/s/old` | `/mcp/s/new` | 旧地址 404 | 更新 MCP 配置 |
| 访问密钥 | 可选 | 强制 | 无 token 的公开对象自动生成 | 从迁移清单获取/轮换 |
| AI 上游 | 可选 `auth: none` | 公网强制密钥 | 无密钥公网上游保存失败 | 补密钥或改本机地址 |
| 设置页 | 长页面 | 顶部 Tab | 路径不变 | 无 |
| API | 无 | 无 | 无 | 无 |

---

## 12. 质量门禁

每个阶段必须通过：

```bash
npm run lint
npm run format:check
npm run check:size
npm test
```

附加门禁：

- 后端无文件 >600 行（存量 >1000 行不得增长，最终清零）。
- 前端无页面 >600 行、组件 >400 行、CSS >800 行。
- 无未转义用户数据；无密钥明文进入日志/响应/仓库。
- 所有公开端点匿名访问返回 401/404。
- Token 轮换后旧 Token 立即失效。
- slug 唯一、合法、无保留字冲突。
- 迁移前后行数一致、映射完整、可回滚。
- 390px 无横向溢出，键盘可完成主要操作。
- AI 网关相同请求的响应、用量、费用与基线一致。

---

## 13. 风险与回滚

| 风险 | 应对 |
|---|---|
| AI 网关行为漂移 | 先补特征测试和 golden 请求，重构前后逐项对比 |
| 强制 Token 影响外部客户端 | 迁移生成 Token 清单（0600），UI 支持轮换；旧链接本就 404 |
| Sub-Store 升级/兼容 | 固定版本 + SHA256，adapter 隔离 |
| SQLite 迁移失败 | `VACUUM INTO` 备份、单事务、dry-run、恢复即回滚 |
| 前端视觉回归 | 每页截图基线（390/900/1440，深浅色） |
| 页面重写引入功能缺失 | 每页先列功能清单和现有测试，逐项对照 |

---

## 14. 执行顺序与依赖

```text
P0 基线
  -> P1 基础设施
      -> P2 低风险域
          -> P3 订阅域
              -> P4 MCP
                  -> P5 AI 网关
                      -> P6 装配与迁移
                          -> P9 收尾
      -> P7 前端基础层（可与 P2–P5 并行）
          -> P8 页面重写
              -> P9 收尾
```

- P7/P8 与 P2–P5 可由不同执行者并行，但同一页面的 API 改动必须同阶段完成。
- P6 依赖 slug 模块、Token 中间件与全部后端域。
- P9 依赖 P6 与 P8。
- 不自动 commit/push；每阶段结束给变更摘要，确认后再提交。
- 生产发布前必须备份、dry-run、用户确认。

---

## 15. 第一阶段执行清单（P0）

1. 跑全量测试，记录通过/跳过/耗时。
2. 生成 `/deck/api/*` 与公开端点清单（method、path、auth、请求、响应）。
3. 备份开发库。
4. 定稿 `docs/coding-standards.md` v2 与本文。
5. 加 ESLint / Prettier / EditorConfig / `scripts/check-size.js` 配置。
6. 生成 `docs/refactor-baseline.md`。
7. 进入 P1。

---

## 16. 交付物

- 代码改动（小步、可回滚）
- 测试与验证记录
- 不兼容变更清单（旧 → 新）
- 回滚步骤
- 更新后的规范与方案
- 迁移报告（slug、Token）
- 生产发布前：干净工作区、已推送、备份完成、用户确认
