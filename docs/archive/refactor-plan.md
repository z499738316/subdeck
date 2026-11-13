> **已归档，禁止作为当前规范。** 归档日期：2026-11-13。本文件是历史重构方案，其中 v2.0 规范、旧文件路径与阶段计划均已过期。替代文档：`docs/architecture.md`、`docs/coding-standards.md`（v3.1）。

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

> 2026-11-11 P8-R3 起，既有对象迁移统一采用一次性全量重随机；P8-R1 的名称型迁移脚本 `scripts/migrate-slugs.js` 已被取代，保留仅作历史入口。§7.2 的描述是 P8-R1 的名称型方案，既有数据以本节 R3 口径为准。

### 8.1 脚本

```bash
node scripts/migrate-slug-rerandom.js            # 默认 --dry-run：只读，不写 DB/文件/备份/标记
node scripts/migrate-slug-rerandom.js --report   # 只读 DB，写 0600 旧→新清单（stdout/JSON 输出 plan_sha256）
node scripts/migrate-slug-rerandom.js --apply --plan data/slug-rerandom-<timestamp>.json --plan-sha256 <64hex>
node scripts/migrate-slug-rerandom.js --recover  # 只补“已提交但报告未落盘”的报告
```

- 新值统一为 `<前缀>-<8位小写 base36>`，由 `src/shared/slug.js` 的 `allocateSlug` 生成；同一命名空间内新值集合与旧值集合不得相交，旧链接全部 404、无 301/302 兼容。
- 冻结计划：`--report` JSON 可作为 `--apply --plan`；备份前逐条校验 schema/mode/`table/id/kind/rule_type/aggregation_id/hidden/old_slug` 与当前 DB 源一致，并校验 new 合法/唯一/非保留/新旧不相交。任何不一致非零中止，不备份、不写 DB、不生成报告；事务内使用冻结的旧→新值，不重新随机。生产 apply 必须提供 `--plan-sha256`（`PLAN_SHA256_REQUIRED` / `PLAN_SHA256_MISMATCH`，备份前中止）；`--plan` 必须是非符号链接普通文件、≤32 MiB，生产权限不宽于 0600 且属主为当前执行用户（`PLAN_FILE_TOO_LARGE` / `PLAN_FILE_MODE` / `PLAN_FILE_OWNER`；副本模式权限与属主仅告警）。
- 生产目标（默认 DATA_DIR、`--db-kind prod`、显式 `--db`）的 apply 必须 `--plan` 与 `--plan-sha256`；显式 `--db` 默认按生产处理，副本演练必须加 `--db-kind copy`，可不带 plan，但报告/stdout 标注“非预审计划”并输出 `PLAN_NOT_REVIEWED`。生产 apply/recover 仍需 `--confirm-production` + `SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1`；realpath/dev/ino 命中默认库按生产处理，命中 `/var/lib/subdeck-realtest` 母本拒绝。`--report` 同样拒绝 `/var/lib/subdeck-realtest` 与 `SUBDECK_REALTEST_DIR` 母本目录（realpath/dev/ino，`REALTEST_TARGET_FORBIDDEN`），且检查先于任何 chmod/报告写入。
- `secret.key` 默认必须存在，缺失时在创建备份目录前中止且 DB 不变；仅 `--allow-missing-secret-key` 允许并在 manifest/报告/输出中给 `SECRET_KEY_MISSING` 警告。备份目录用非递归 `mkdir` 独占分配（同毫秒并发自动使用 `-2`、`-3`…），失败进程只清理自己创建的目录；备份失败清理部分目录。
- 生产 apply 默认 `--require-quiet`：无活动写连接、无非空 `-wal/-shm`；快照/备份/事务前比较主库与 WAL 哈希，变化即中止。提交关闭后 `PRAGMA wal_checkpoint(TRUNCATE)` 再算 `sha256_after`；失败保留 0600 临时报告并提示 `--recover`。生产顺序：停服务 → 备份并 checkpoint → `--report` → 再 checkpoint 并确认无侧车 → `--apply --plan --plan-sha256`；`--report` 后残留侧车输出 `REPORT_SIDECAR_PRESENT` 提示。生产目标不自动 chmod 数据目录，只输出 `REPORT_DIR_MODE` 警告。
- 再次全量重随机必须显式 `--force-rerandom`，仍校验冻结计划；`--json` 输出计数与警告，详见脚本 `--help`。
- 报告产物生命周期：临时文件实际为 `data/.slug-rerandom-*.tmp-*`（前导点，普通 `data/slug-rerandom-*` glob 匹配不到），承载事务内报告内容，崩溃/中断后供 `--recover` 使用，不得删除。最终 `.json` / `.md` 由 `openSync(..., 'wx')` 以 0600 空文件独占占位；事务前或写临时报告前中断会残留 0 字节占位，`--recover` 只发现空占位时返回 `RECOVER_PLACEHOLDER_ONLY` 且不删除任何文件，需人工确认无对应临时文件后再清理。正式报告以非空 JSON 为准；P9 apply 前确认无 0 字节占位与 `.tmp` 残留。
- 家庭状态页三态：已有 slug 行更新；`family_status_page_enabled=1` 且缺行时生成 `status-<8位小写 base36>` 并插入；未启用且无行不生成。首次 apply 可能 settings +2（家庭 slug 行 + marker）。
- 旧入口 `scripts/migrate-slugs.js` 已被 R3 取代，保留仅为历史 / 诊断；检测到 `settings.slug_rerandom_marker` 后 `--apply` / `--recover` 以 `SLUG_RERANDOM_ALREADY_APPLIED` 拒绝，`--dry-run` / `--report` 只读提示。`scripts/migrate-access-tokens.js` 是独立历史工具，R3 不调用、不补齐任何 Token。

### 8.2 流程

1. 读取 `settings.slug_rerandom_marker`；已存在且未加 `--force-rerandom` 时在备份前拒绝，返回 `SLUG_RERANDOM_ALREADY_APPLIED`，DB 不变。生产 apply 默认在读取 marker 前执行停写门禁。
2. 生产 apply 在备份前加载 `--plan` 并逐条比对当前 DB 源与报告冻结值；不一致直接中止。备份数据库：`VACUUM INTO` + `secret.key` + `manifest.json` + `SHA256SUMS`，目录 `backups/pre-slug-rerandom-<timestamp>/`（目录 0700、文件 0600）；`secret.key` 缺失默认中止，校验 integrity / foreign_keys / 行数 / schema，失败在事务前中止并清理部分备份。apply 启动后先核对 stdout 的 `kind=prod`；生产库不得标成 `--db-kind copy`，发现不符立即停止并按生产流程重跑。
3. 只读快照生成迁移计划：五张表的 slug、`settings.family_status_page_slug`，资源与聚合共享命名空间，MCP server / 聚合 / 成员（聚合内）与家庭状态页各自独立；要求停写窗口，比较主库与 WAL 内容哈希，读取期间变化即中止。
4. 单事务写入：重新读取 marker 并断言；使用冻结计划更新 slug；按 `mcp_tokens` 绑定的聚合端点重写 `tool_scope` 中 `<旧成员slug>__<工具名>` 的成员前缀（条目数量 / 顺序与 Token 凭据均不变，不是 Token 轮换，未匹配条目保留并告警）；同事务失效 `aggregate_tvbox_cache` 与遗留 `aggregates.cached_content/cached_at`（只更新、不删行）；写入 `settings.slug_rerandom_marker`。
5. 提交前校验：格式 / 唯一 / 非保留字 / `new != old` / 新旧集合不相交 / 跨表不重复；schema hash 不变；settings 行数按“家庭 slug 插入数 + marker”校验，其余表行数不变；`integrity_check`、`foreign_key_check` 通过。任一步失败回滚，备份保留。
6. 提交并关闭连接后执行 `PRAGMA wal_checkpoint(TRUNCATE)`，再计算最终哈希并输出 `data/slug-rerandom-<timestamp>.json` 与同名 `.md`（0600，schema `subdeck.slug-rerandom` v1）：逐条 `table, id, kind, old_slug, new_slug, old_path, new_path, client_action`，另含 MCP 工具前缀变化、toolScope 重写与 warnings；不含名称、Token、密钥或配置原文。`plan_sha256` 是 `--report` 的 stdout/JSON 输出字段（不在报告 JSON 内），取最终 JSON 文件原始字节的 sha256，可用 `sha256sum <report.json>` 复算，作为生产 apply 的审阅锚点。同一时刻只允许一个迁移/报告进程，**禁止并发执行 `--report` 或 `--apply`**。checkpoint 失败保留 0600 临时报告，修复后 `--recover` 先 checkpoint 再算哈希；临时报告权限宽于 0600 或属主不是当前进程用户时以 `RECOVER_REPORT_UNTRUSTED` 拒绝。
7. 客户端按清单逐条替换地址；MCP 客户端重新拉取 `tools/list`，旧前缀调用返回 `tool_not_found`；Token/端点不匹配返回 403 `token_endpoint_mismatch`，端点停用返回 403 `endpoint_disabled`。

### 8.3 回滚

停止服务 → 用 `data/backups/pre-slug-rerandom-<timestamp>/` 恢复 `subdeck.db` + `secret.key` → 重启；映射报告保留。`--recover` 只补报告，不是回滚。回滚会丢失迁移后产生的业务数据，属灾难恢复，必须用户确认。

`COMMIT` 报错后的保守处置：先核对 `settings.slug_rerandom_marker` 与 DB 实际状态（事务是否已提交、slug 是否已变），保留报告、备份与临时产物，不要盲目清理；确认已提交但报告未落盘时用 `--recover` 补报告，无法确认时按整库恢复流程还原备份。

### 8.4 风险

- 公开链接全部变化、旧链接 404（用户已确认可接受）。
- MCP 聚合成员 slug 变化会改变工具名前缀 `<成员slug>__<工具名>`，外部客户端需重新拉取工具列表；聚合 Token 的 `toolScope` 同步重写前缀，Token 凭据本身不变（非轮换）。
- 家庭状态页旧地址失效；启用但缺 slug 行的旧库会插入 `status-<8位小写 base36>`，首次 apply settings 可能 +2。
- 迁移期间必须停写；生产 P9 由部署角色备份 DB + `secret.key`、经用户确认后以 `--plan` 冻结执行，并先 checkpoint WAL。
- 残余风险：`--recover` 只能校验报告自洽性（路径推导、new_slug 与当前库一致、旧新集合不交），无法在提交后回查 old_slug 是否等于迁移前真值；临时报告 0600 且须人工保护（脚本仅额外校验权限不宽于 0600、属主为当前进程用户）。`--allow-missing-secret-key` 只用于用户明确接受的灾难演练，备份不可解密既有密文。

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

---

## 17. 2026-11-10 决策变更：P7 停止，R1 改为 React 全量重写

> 本节覆盖前文 P7/P8 的执行方式；**第 1–16 节的拍板结论、密钥/slug/链接/迁移/测试/门禁要求继续有效**，不因换框架而丢弃。

### 17.1 变更

| 项 | 原方案（P7/P8） | 新方案（R0/R1） |
|---|---|---|
| 前端实现 | 原生 ESM + 自研组件 + 无构建 | Vite + React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui |
| P7 | 前端基础层与页面壳 | 停止；工作区存档 `backup/p7-native-wip-20261110`（`b76a965`），产物留在任务目录 |
| P8 | 原生逐页重写 | 取消，并入 R1 |
| 阶段 | P7 → P8 → P9 | R0（Node 26）→ R1（React 全量重写）→ P9 |
| 兼容策略 | 不做旧版兼容 | 不变；R1 不做新旧并存、不做试点、不留过渡入口 |

### 17.2 R1 技术栈（拍板，版本按 2026-11-10 最新稳定版）

| 包 | 版本 |
|---|---|
| Node.js | **26.13.0 LTS（Lithium）** |
| react / react-dom | **19.3.1** |
| vite | **8.3.7** |
| typescript | **7.0.2** |
| tailwindcss | **4.3.5** |
| react-router-dom | **7.18.5** |
| @tanstack/react-query | **5.107.1** |
| react-hook-form | **7.91.0** |
| zod | **4.6.7** |
| @tanstack/react-table | **9.3.1** |
| zustand | **5.1.0** |
| recharts | **3.10.1** |
| shadcn/ui + Radix | 开工时按当时最新稳定版 |
| CodeMirror 6 | 开工时按当时最新稳定版 |

规则：**全部用最新稳定版**；R1 开工时重新核对一次，有更新就用更新版本，但必须全仓一致并记录。不按旧版 API 写——React 19、TS 7、Vite 8、Tailwind 4、Zod 4、TanStack Table 9 都要按各自新版本文档实现。

### 17.3 必须继承（设计、要求、验收层）

1. **第 1 节拍板结论全部有效**：Node 单语言、SQLite、不做兼容层、公开链接全部重新生成（旧链接 404）、唯一保留 `/deck/api/*` 契约、未提交代码可回滚。
2. **前端信息架构与路由保持**：`#/...` 页面清单、页面职责不变；**视觉/组件/交互按第 1 节拍板「可大胆改」，不再锁定 P7 的视觉**。用户 2026-11-10 明确授权：「给我大胆的改」——视觉语言、布局、导航形式、交互模式均可重做，不要求与 P7 或现有界面相似；只保留可用性底线（深浅色、390px 无横向溢出、键盘可达、四态齐全、密钥不回显）。
3. **密钥强制启用方案（§6）**：访问密钥、上游密钥、MCP Token 全部强制；SecretField/不回显/轮换失效。
4. **slug 统一方案（§7）**：`src/shared/slug.js` 唯一后端实现；前端校验与自动填充必须与后端一致（F-1），不产生 400。
5. **数据迁移与回滚（§8）**：迁移 dry-run/apply、行数校验、可回滚。
6. **页面重写顺序（§9.1）**：壳 → 设置 → AI 编辑器 → 资源 → 聚合 → MCP → 日志/统计 → 服务/家庭 → AI 助手 → 登录。
7. **测试矩阵（§10）**：单元/集成/契约/E2E/安全/数据/前端真实 Chrome/性能全部沿用；前端层改为 Vitest + React Testing Library + Playwright。
8. **不兼容变更清单（§11）**：R1 交付时必须逐条列旧 → 新。
9. **质量门禁（§12）**：保留全部检查项；工具链改为 ESLint + Prettier + `tsc --noEmit` + `vite build` + check-size。
10. **风险与回滚（§13）**：生产 1.34.1 不动，R1 测试通过后停住，P9 统一部署；部署前备份 + 用户确认。
11. **用户历次硬性要求**：密钥强制、UI 可改、未提交代码可回滚、公开链接可 404、真实 key 测试边界（不写生产数据、不外发通知、不部署）、生产变更确认。

### 17.4 不继承（实现层）

- `public/js`、`public/css`、`app.js`、`stats.js`、旧组件、旧路由入口、旧前端测试断言：R1 全部删除/重写。
- P7 的原生组件与 CSS 实现：只保留设计 tokens 与视觉规范供 UI 参考，不保留代码。

### 17.5 执行要求

- R1 的 `00-request.md` 必须引用本节与 §1/§6/§7/§9.1/§10/§11/§12。
- 产品/UI 阶段先读本节 + P7 的 `01-requirements.md`/`02-ui.md` + `docs/coding-standards.md` 再出方案。
- R1 dev 内部按 §9.1 顺序并行；最后一次性集成，不做新旧并存。

### 17.6 R1 执行方式（2026-11-10 用户要求）

- **产品一次性出全**：一次把全部页面、功能、用户要求整理成完整需求清单与验收标准（`01-requirements.md`），不分批、不试点、不留待定项。
- **UI 一次性出全**：一次出完全部视觉/交互方案（tokens、布局、组件规格、响应式、深浅色、动效），不逐页出稿；按「大胆改」授权执行。
- **研发一次性写完**：dev 内部按 §9.1 页面/模块并行，**最多 16 个无冲突 `dev-worker`，无冲突时尽量多开**（用户 2026-11-10 授权）；一次集成、一次交付；不做新旧并存、不做分页上线、不留过渡入口。
- **测试一次性测全**：全量功能/契约/E2E/安全/真实 Chrome/视觉回归，覆盖所有页面与用户要求的改动。
- **并行测试共用实例**：dev/test 并行时由父角色统一启动**一个** Node 测试服务，所有 worker 共用；不允许多个子代理各起一个服务（用户 2026-11-10 要求）。
- **先交付可运行 demo**：R1 测试通过后部署到**测试环境**（非生产、非 1.34.1 实例），供用户完整走查全部功能；生产 1.34.1 全程不动。
- **demo 之后的小优化逐个改**：用户走查发现的问题和小优化，逐条登记、逐条修复、逐条验证，走快速通道；不重开大重构、不合并成新的大批次。

### 17.7 R1 研发状态与 P9 发布口径（2026-11-11）

- **已实现**：`web/` 完成 React 全量前端（壳/登录/设置/资源/聚合/MCP/日志统计/服务/AI 编辑器/AI 助手），旧 `public/js`、`public/css`、旧入口与旧前端测试全部删除；`public/` 改为 Vite 构建产物并 gitignore。
- **门禁**：`npm run lint`、`format:check`、`typecheck`、`build:web`、`check:size`、`test:web`、`e2e`、`npm test` 通过；Docker 多阶段本地构建通过，`/deck` 与 `/deck/api/auth/me` 健康检查正常；后端 API/DB/schema 保持零改动。
- **P9 发布准备（2026-11-11）**：版本号冻结并统一为 **2.0.0**（`package.json`、`package-lock.json`、`src/mcp-server.js` 兜底、README/文档与版本测试）；运行镜像补充 `scripts/migrate-slug-rerandom.js` 及其 import 闭包，镜像内可直接执行 `node scripts/migrate-slug-rerandom.js --help`（`WORKDIR /app`、`DATA_DIR=/data`）；README 补齐 2.0.0 发布说明、旧→新清单、生产迁移顺序（`--report` → 用户审阅 → `--apply --plan --plan-sha256`）与回滚。R3 迁移算法、冻结计划/`plan_sha256` 门禁、DB schema、AI Key 存储与 AI 工具注册表均未改。
- **未做**：生产部署、备份、`--report`/`--apply` 与发布后回归由 P9 部署/回归阶段执行；仍须用户审阅旧→新清单、确认生产窗口并逐条确认 `plan_sha256`。
- **不兼容清单**：见 README「前端重写（P8-R1，已并入 2.0.0）」与「2.0.0（2026-11-11）」小节；`?token=` 鉴权契约不变，公开 slug 由 P8-R3 全量迁移改写。
