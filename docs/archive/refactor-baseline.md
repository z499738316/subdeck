> **已归档，禁止作为当前规范。** 归档日期：2026-11-13。本文件是 2026-11 重构前的基线快照，行号、旧路径与结论均已过期。替代文档：`docs/architecture.md`、`docs/coding-standards.md`。

# Sub-Deck 重构基线（P0）

> 本文件是 P1–P9 重构的对照基线，不是执行方案。P0 只记录现状，不改任何业务行为。

| 项 | 值 |
|---|---|
| 任务 | `20261109110953-重构-P0-基线与契约清单` |
| 生成时间（UTC） | 2026-11-09T11:31:14Z |
| 产品版本 | 1.34.1（`package.json`） |
| HEAD | `ea40e5d80dbe7e473df84319f3eb0c740853869b` |
| origin/main | `ea40e5d80dbe7e473df84319f3eb0c740853869b` |
| 工作区 | 生成时仅有 `docs/refactor-plan.md` 第 8 行状态说明修改；业务代码零改动（见第 11 节） |
| Node.js | v22.23.4 |
| OS | Debian GNU/Linux 13 (trixie)，Linux 6.12.113+deb13-cloud-amd64 x86_64 |
| CPU / 内存 | 4 vCPU（12th Gen Intel Core i5-1240P）/ 约 16 GB |
| Chrome | Google Chrome for Testing 156.0.8078.4（`/root/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell`，测试自动发现） |
| 规范 | `docs/coding-standards.md` v2.0，sha256 `7c2ad53016bd5d006f9cb5527cb1b924168e56a561819195bc6f3b52fdd69dd3` |
| 方案 | `docs/refactor-plan.md` v2.0，P0 状态行更新后 sha256 `51d5509c7abb21be506b291676aa7bb8b591a9ffb0740870fb823b52aa53f306`（更新前 `ddc6205dc709bb095c5531d1d0c844312e4a888a44ff5b526938869064bfa2d9`） |
| 开发库备份 | `data/backups/p0-2026-11-09T11-14-08-128Z/`（`data/` 已 gitignore，不入库） |
| 生产预备份 | P0 05b，由部署角色执行并记录在 `05-deploy.md`；截至本文件生成时尚未完成，不作为本文件的既有事实 |
| 文档状态 | P0 基线事实；不包含 P1–P9 的任何实现授权 |

## 1. 基线摘要

- **测试**：`test/*.test.js` 共 118 个文件；`npm test` 两次均退出 0，各执行 1213 个测试，通过 1213、失败 0、跳过 0、取消 0、todo 0；两次失败/跳过集合完全一致（均为空），无 flaky。墙钟耗时 69.936s / 67.424s（Node 内部 duration 69836.66ms / 67321.46ms）。
- **工作台 API**：`server.js` 的 `apiRoutes` 注册表实际有 **152** 条路由对象（66 条单行写法 + 86 条多行写法）；`01-requirements.md` AC-02 给出的 `grep -cE "^\s*\{ method: '"` 只匹配单行写法，结果 66 是口径缺陷，不是注册表总数。清单按 152 条输出（见附录 A），否则会漏 86 条接口。
- **公开端点**：覆盖 17 个需求家族及额外分支；共 122 行主矩阵 + 17 条补充探针。公开内容 token 缺失/错误统一 404；`/cc` 统一 401 + `WWW-Authenticate: Bearer`；`/mcp` 按 endpoint → method → Bearer → 绑定 → 启用顺序判定。未配置 `accessToken` 的规则/TVBox/书源/OPML/raw 公开内容当前可匿名访问（P6 收敛）。
- **数据库**：35 张表，`src/db.js` 的 `CREATE TABLE` 计数 35，表名与快照一致；schema 逐列比对 35/35 匹配。开发库仅 `settings` 2 行，其余 34 张表均为 0 行。
- **slug**：6 处必需字段（`resources.slug`、`aggregates.slug`、`mcp_servers.slug`、`mcp_aggregations.slug`、`mcp_aggregation_servers.slug`、`settings.family_status_page_slug`）存在至少 6 套实现，规则、长度、回退、命名空间不一致；开发库现有值均为 0 条。
- **密钥**：盘点 13 类访问密钥/Token 存储；开发库全部为 0 行，未输出任何明文。资源/聚合 `access_token` 为明文落库且管理端 API 返回明文；其余敏感配置多为 AES-256-GCM。
- **备份**：开发库一致快照 `subdeck.db`（sha256 `a531ca58…6200`）通过 `PRAGMA integrity_check=ok`，临时目录恢复演练通过（`settings`/`resources`/`aggregates` 行数与 sha256 均一致）。备份生成时刻（`2026-11-09T11:14:08Z`）`-wal`/`-shm`/`secret.key` 均不存在；当前 `data/` 下的 `-wal`（0B）/`-shm`（32KB）是备份后（`11:14:50Z`）由新连接重新生成的，不属于备份内容，也不影响快照恢复（取证见 7.1.1）。备份目录只含独立快照与清单。
- **P0 未完成项**：生产预备份（05b，部署角色）与测试阶段复核（04）。开发侧 P0 在此两项完成前不得宣称闭环。

## 2. 口径与限制

- 所有结论以最终 HEAD `ea40e5d` 为准；`03-dev.md` 的提交状态可能过期，测试阶段必须以最终 `git rev-parse HEAD` 与工作区为准。
- “开发库”指 `/data/myProject/subdeck/data/subdeck.db` 的只读快照；P0 未连接生产、未写原开发库。
- 开发库数据接近空库：仅 `settings` 2 行，`resources`/`aggregates`/全部 `mcp_*`/密钥表均为 0 行。因此 slug 长度分布、token 行数、启用状态等“现有值统计”在开发库上是空集；生产真实分布必须由部署角色在生产侧只读盘点或 P6 迁移 dry-run 获取（见第 8 节 G11）。
- 测试命令与并发口径由 `package.json` 固定，P0 未修改测试、环境变量口径或 `package.json`。
- Chrome 不在 `PATH` 中，但测试会扫描 `~/.cache/ms-playwright` 自动发现 Chrome；本次 UI 用例真实执行，未跳过。
- 共享上下文曾写产品版本 1.32.0，已过期；本基线以仓库 `package.json` 的 1.34.1 为准。
- 公开端点清单与状态码来自源码 + 隔离实例真实 curl；源码是契约的唯一事实来源，实测用于核对。未覆盖项在附录 B1.5 明确列出。

## 3. 测试基线（AC-01）

### 3.1 环境快照

```bash
git rev-parse HEAD            # ea40e5d80dbe7e473df84319f3eb0c740853869b
git rev-parse origin/main     # ea40e5d80dbe7e473df84319f3eb0c740853869b
git status --porcelain        # 空（测试开始时）
node --version                # v22.23.4
node -p "require('./package.json').version"   # 1.34.1
ls test/*.test.js | wc -l     # 118
cat /etc/os-release           # Debian GNU/Linux 13 (trixie)
uname -a                      # Linux 6.12.113+deb13-cloud-amd64 x86_64
nproc                         # 4
```

Chrome：`Google Chrome for Testing 156.0.8078.4`，路径
`/root/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell`。
`command -v google-chrome/chromium` 为空，但测试辅助函数会扫描 Playwright 缓存；UI 用例实际执行。

### 3.2 命令

```bash
cd /data/myProject/subdeck
npm test
```

`npm test` 在 `package.json` 中固定为：

```bash
SUB_DECK_HOLIDAY_SCHEDULER=0 node --no-warnings --test --test-concurrency=2 test/*.test.js
```

未修改命令、环境变量、测试文件或 `package.json`。输出重定向时为 TAP 格式，可用 `grep '^not ok'` / `grep '# SKIP'` 提取失败与跳过。

### 3.3 两次运行结果（同一 HEAD）

| 运行 | 退出码 | 墙钟耗时 | Node 内部 duration_ms | tests | pass | fail | skipped | cancelled | todo |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 第 1 次 | 0 | 69936ms | 69836.66 | 1213 | 1213 | 0 | 0 | 0 | 0 |
| 第 2 次 | 0 | 67424ms | 67321.46 | 1213 | 1213 | 0 | 0 | 0 | 0 |

两次运行均在 `HEAD=ea40e5d`、`origin/main=ea40e5d`、工作区干净时执行；测试文件数 118 与 `test/*.test.js` 实际数量一致。

### 3.4 失败、跳过、取消名单

- 失败：无（两次均为空集）。
- 跳过：无（`# SKIP` 0 条）。
- 取消：无（`# cancelled 0`）。
- todo：无（`# todo 0`）。
- flaky：无。两次失败集合与跳过集合完全一致（均为空集），没有需要单独标记的不稳定用例。

说明：AC-01 要求“因缺少 Chrome 导致的 UI 用例跳过必须显式列出”。本次环境 Chrome 可用，UI 用例真实执行（例如 `真实 Chrome 通过：…390px 无横向滚动…` 用例通过），因此跳过名单为空是实际结果，不是静默通过。若在无 Chrome 环境复跑，测试会以 `未找到 Chrome；设置 CHROME_BIN 后重跑` 跳过对应 UI 套件，必须记录到跳过名单。

### 3.5 与任务起点的一致性

- 118 个测试文件与 AC-01 基线一致；1213 个测试全部通过，无新增失败。
- P0 期间未执行 `npm run lint:baseline`、`npm run format:baseline`，未改 `.quality/**`、测试、环境变量口径。

### 3.6 复现步骤

```bash
cd /data/myProject/subdeck
git rev-parse HEAD
git rev-parse origin/main
git status --porcelain          # 必须为空
node --version                  # >= 22.20.0
ls test/*.test.js | wc -l       # 118
npm test                        # 预期：exit 0；tests/pass 1213，fail/skip/cancelled 0
```

耗时允许因机器负载不同而变化；失败/跳过集合应与上表一致。需要逐条核对时：

```bash
npm test > /tmp/subdeck-test.tap 2>&1
grep '^not ok' /tmp/subdeck-test.tap
grep '# SKIP' /tmp/subdeck-test.tap
tail -10 /tmp/subdeck-test.tap
```

## 4. 工作台 API 清单口径（AC-02）

- 方案/需求中写作 `/deck/api/*` 的是“工作台 API”的对外叫法；`server.js` 注册表实际写 `/api/*`。
- `/deck` 是面板静态入口：`/deck` → `public/index.html`；`/deck/<file>` → 静态文件；`/deck/api/*` 会先去掉 `/deck` 前缀，再交给 `handleApi` 分发；直接访问 `/api/*` 走同一入口。
- 前端 `public/js/api.js` 的 `API_BASE = '/deck/api'`，`request()` 把 `/api/...` 重写为 `/deck/api/...`。
- 注册表位置：`server.js` 第 3681–4264 行（`const apiRoutes = [` 到 `];`）。

机械核对（HEAD ea40e5d）：

```bash
grep -cE "^\s*\{ method: '" server.js                    # 66（只匹配单行写法）
sed -n '3681,4264p' server.js | grep -c 'method:'        # 152
sed -n '3681,4264p' server.js | grep -c 'handler:'       # 152
sed -n '3681,4264p' server.js | grep -c 'path:'          # 86（多行写法）
sed -n '3681,4264p' server.js | grep -oE 'auth: (true|false)' | sort | uniq -c
# 4 auth: false；148 auth: true
```

**口径修正**：AC-02 写的“清单行数 = `grep -cE "^\s*\{ method: '" server.js`（基线 66）”只统计整条路由写在一行的 66 个对象，漏掉 86 个多行对象。为满足“零遗漏、零多余”，附录 A 按真实注册表 **152 条**输出，并保留 66/152 两个口径备查。该差异是验收标准中的机械核对命令缺陷，不是产品行为变化；P1 契约测试应使用修正后的命令（`method:`/`handler:` 计数或直接解析注册表）。

附录 A 另核对 `public/js/api.js`：静态 `/api/...` 路径 61 条（另有 1 条 `/api/` 前缀判断），全部映射到清单行，未匹配 0；带模板变量的路径 52 条 + 1 条直接 `fetch(${API_BASE}/...)`，全部映射，未匹配 0。4 条 `auth: false` 的 `/api/auth/*` 已标注为“公开 API（非公开内容链接）”，不是公开内容链接。

## 5. 公开端点与匿名状态码（AC-03）

- 覆盖家族：`/health`、`/deck` 静态与登录页、`/rules/proxy`（`.list`/`.sing-box.json`/`.adguard.txt`）、`/rules/replacerule`、`/rules/tocrule`、`/tvbox`、`/booksource`、`/opml`、`/raw`、`/sub/<slug>`、`/sub/<slug>.yaml`、`/profile`、`/status`、`/cc`、`/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>`。
- 额外分支：`/health` 探活、根 `public/` 静态兜底、`/deck/api/*` 与 `/api/*` 管理 API、`/tvbox?format=single`、`/cc` 裸路径与 OPTIONS/`/v1/*` 子路由、`/mcp` 内置 endpoint、`/profile` 自动创建的隐藏 `substore` 聚合派生的 `/sub/<派生 slug>`、最终 404 兜底。
- 鉴权与失败语义：
  - 公开内容（规则/TVBox/书源/OPML/raw/订阅）：query `token` → 头 `x-access-token` → 头 `x-token`；缺失/错误/停用/不存在统一 `404 text/plain`，不区分“无权限”和“不存在”。对象没有 `accessToken` 时匿名可读。
  - `/profile/<slug>.yaml`、`/status/<slug>`：强制 token，无匿名模式；`/cc` 强制访问密钥（`x-api-key` / `Bearer` / `x-access-token` / query `token`）；`/mcp` 只接受 `Authorization: Bearer`。
  - `/health`：GET/HEAD 200 JSON；其他方法 405。`/deck` 登录页与静态资源匿名可读。
- 实测矩阵：122 行主矩阵 + 17 条补充探针；状态分布 `200×54、202×1、204×2、400×2、401×14、403×2、404×36、405×6、409×1、415×1、503×3`。
- 匿名 200（不含用正确用户名+密码登录）：`/health`（GET/HEAD）、`/deck` 系列登录页与静态、根静态、`/deck/api/auth/me`、`/api/auth/me`、`/api/auth/logout`（POST）、替换规则/目录规则/TVBox/书源/OPML/raw 的匿名公开内容，以及未配置 `accessToken` 的代理规则。
- 已知待收敛（P6）：未配置 `accessToken` 的规则/TVBox/书源/OPML/raw 公开内容可匿名访问；这是现状事实，P0 只记录不修复。
- 未验证项：`/sub` 成功 200（本机缺少 `sub-store.bundle.cjs`，带正确 token 也只到 503 `All Subscriptions Disabled`）；AI 网关上游成功/流式响应（无真实上游 key）；`/profile` 409 分支。详见附录 B1.5。

验证方法：开发库只读快照复制到临时 `DATA_DIR`，随机空闲端口启动隔离实例，通过管理 API 创建 `p0test-` 前缀测试对象，匿名 curl 逐条采集；结束后停止实例并删除临时目录，未访问生产、未写原开发库。清理证据见附录 B2 末尾。

## 6. 数据库、slug、密钥（AC-04）

- **表**：快照 `sqlite_master` 中 35 张业务表，与 `src/db.js` 的 `CREATE TABLE` 计数 35 一致；`CREATE TABLE` + `ensureColumn()` 与快照逐列比对 35/35 匹配、0 差异。外键集中在 7 张表，全部 `ON DELETE CASCADE`；连接初始化 `PRAGMA foreign_keys = ON`。
- **行数**：`settings` 2 行（键 `ai_holiday_overrides`、`mcp_schema_version`），其余 34 张表均 0 行。开发库没有 `password_hash`、`family_status_page_*`、`ai_api_key` 等设置键，说明该库未初始化管理员、未配置家庭状态页与 AI 助手 key。
- **slug**：6 处必需字段的实际实现并不统一：
  - `resources.slug` / `aggregates.slug`：用户提交为主，`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`（1–64 位），允许大写/点/下划线；普通 API 不接受中文；AI/隐藏订阅链接有自动回退。资源与聚合只在公开 URL 前缀会互相遮蔽时做 kind 配对冲突检查，不是完全共享命名空间。
  - MCP 三层：`mcp_servers.slug` 与 `mcp_aggregations.slug` 各自全局唯一，`mcp_aggregation_servers.slug` 仅聚合内唯一；统一 `^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$`（1–40 位，仅小写/数字/短横线），保留 `subdeck`。
  - `settings.family_status_page_slug`：设置键，独立命名空间，1–64 位，允许大写/点/下划线；空值启用时回退 `family`。
  - 开发库现有 slug 值：0 条；无长度分布、大小写、下划线或空值样本可统计（未伪造样本）。
- **密钥/Token**：盘点 13 类存储，必需覆盖的 8 类均在附录 D；开发库全部 0 行、无明文可披露。关键差异：
  - `resources.access_token` / `aggregates.access_token` 明文落库，管理端 API 返回明文；`safeEqual` 比较。
  - `subscription_access_tokens.secret_encrypted` 为 AES-256-GCM，读取只回 `hasAccessToken` + 掩码；同时把明文镜像到隐藏聚合的 `aggregates.access_token`，两步非事务（P6 收敛）。
  - `mcp_tokens` 只存 SHA-256 哈希 + 12 位前缀，强制 Bearer。
  - 家庭状态页 token、通知渠道配置、AI 上游 key 池、MCP 配置、家庭服务 URL、版本快照均为 AES-256-GCM 或哈希；AI `auth: none` 只接受精确小写 `none`，不会清理已保存的 `ai_key`。
  - 开发库无 `secret.key`；当前无密文行，不影响本次盘点。后续任何含密文的备份必须同时包含 `secret.key`，否则不可恢复。
- 生产侧真实 token 行数、启用状态、历史残留无法从开发库推断，需部署角色在生产只读盘点或 P6 迁移 dry-run 补充（G11）。

## 7. 备份与恢复（AC-05a；05b 由部署角色）

### 7.1 开发库备份

- 备份目录：`/data/myProject/subdeck/data/backups/p0-2026-11-09T11-14-08-128Z/`
- 目录权限 `700`，文件权限 `600`；`data/` 已在 `.gitignore`，备份不入库、不发群。
- 文件清单：
  - `subdeck.db`：一致快照，417792 字节，sha256 `a531ca585dfa8862f486ab687c9705dd0154b77b06a520049ecab049bc406200`
  - `SHA256SUMS`：上述快照校验和
  - `manifest.json`：任务、HEAD、origin/main、工作区状态、源路径/大小/mtime、包含/未包含文件、快照方法、integrity_check、35 张表行数、sha256、恢复演练结果、权限
- 源数据库：421888 字节，mtime `2026-11-08T15:54:40.708Z`，mode 644；源库 WAL 模式，备份前 `PRAGMA wal_checkpoint(FULL)`。
- 未包含文件及原因：`-wal`、`-shm`、`secret.key` 在快照生成时刻均不存在（checkpoint 后最后一个写连接关闭，SQLite 删除 WAL/SHM；开发库从未创建 `secret.key`）。`manifest.json` 的 `source` 段是 checkpoint 前采集的历史 stat；`skipped_absent` 记录的是“纳入备份时不存在”，不代表“备份时存在但未包含”，时间线取证见 7.1.1。
- 快照方法（与 `src/db.js:1146` 既有迁移备份口径一致）：

```bash
# 伪代码：实际脚本在 P0 临时目录执行，未写入仓库
node --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const src = new DatabaseSync('data/subdeck.db');
src.exec('PRAGMA wal_checkpoint(FULL)');
src.prepare('VACUUM INTO ?').run('data/backups/p0-<UTC>/subdeck.db');
src.close();
const copy = new DatabaseSync('data/backups/p0-<UTC>/subdeck.db', { readOnly: true });
console.log(copy.prepare('PRAGMA integrity_check').get());
copy.close();
"
sha256sum data/backups/p0-<UTC>/subdeck.db > data/backups/p0-<UTC>/SHA256SUMS
```

- 校验结果：`PRAGMA integrity_check = ok`；`PRAGMA foreign_key_check` 0 条；快照表数 35；`settings` 2 行，`resources`/`aggregates` 0 行；`sha256sum -c SHA256SUMS` → `subdeck.db: OK`。

### 7.1.1 WAL/SHM 取证时间线与 AC-05a 判定

背景：`prep/test-plan.md` 观察到备份后 `data/subdeck.db-wal`（0B）与 `data/subdeck.db-shm`（32KB）存在，而 manifest 记为 `skipped_absent`。2026-11-09T11:35Z 以只读命令复核，结论是**备份时不存在、备份后由新连接生成**，不是漏备。

| 证据项 | 值 | 说明 |
|---|---|---|
| 备份生成时刻 | `2026-11-09T11:14:08.152Z` | `manifest.generated_at`；备份文件 mtime `2026-11-09T11:14:08.140Z` |
| `data/subdeck.db-wal` | 0B；birth `2026-11-09T11:14:50.673Z`；mtime `2026-11-09T11:14:50.673Z`；inode 403841 | 文件创建时刻晚于备份 42.5s |
| `data/subdeck.db-shm` | 32768B；birth `2026-11-09T11:14:50.673Z`；mtime `2026-11-09T11:34:19.548Z`；inode 403944 | 同样晚于备份；mtime 后续被只读连接刷新 |
| 源库 `data/subdeck.db` | 421888B；mtime `2026-11-08T15:54:40.708Z`；sha256 `a6d88482…98d4` | 备份后无数据写入；0B WAL 表示无未提交帧 |
| manifest `source.wal`/`source.shm` | mtime `2026-11-09T11:13:39.529Z` / `11:13:53.793Z` | checkpoint 前的历史 stat；checkpoint 关闭连接后文件被 SQLite 删除，纳入备份时已不存在 |

取证命令（只读）：

```bash
ls -l --full-time data/subdeck.db data/subdeck.db-wal data/subdeck.db-shm
stat data/subdeck.db-wal data/subdeck.db-shm          # Birth 2026-11-09 19:14:50.673 +0800 = 11:14:50.673Z
stat -c '%i %n' data/subdeck.db*                      # 当前 WAL/SHM inode 与源库主文件不同
sha256sum data/subdeck.db                             # 源库主文件哈希（纯文件读取，不打开数据库连接）
```

自包含证据：

- `VACUUM INTO` 产出单文件快照，`PRAGMA journal_mode = delete`（非 WAL），不依赖 `-wal`/`-shm`。
- 在全新 `mktemp -d` 临时目录只放 `subdeck.db` 并以 readOnly 打开，打开前后目录始终只有 `subdeck.db` 一个文件，未生成 `-wal`/`-shm`；`integrity_check=ok`，35 表，`settings=2`/`resources=0`/`aggregates=0`。
- 因此恢复以 VACUUM 一致快照为准；当前活动 `-wal`/`-shm` 不得与快照混成一套备份。

**AC-05a 判定方法（测试用）**：

1. 取备份目录 `data/backups/p0-2026-11-09T11-14-08-128Z/`，执行 `sha256sum -c SHA256SUMS`，并核对目录 700、文件 600。
2. `-wal`/`-shm` 是否“备份时存在”只看 `birthtime` 是否早于 `manifest.generated_at`：当前两者均为 `11:14:50.673Z`，晚于 `11:14:08.152Z`，故备份时不存在。**不得**把“当前 `data/` 下存在 `-wal`/`-shm`”判为 AC-05a 缺文件。
3. 在独立临时目录复制快照，readOnly 打开：`integrity_check=ok`、表数 35、关键表行数与 manifest 一致；确认打开过程不生成 `-wal`/`-shm`（journal_mode=delete）。
4. 若未来某次备份的 `-wal`/`-shm` birthtime 早于该次 `generated_at`，则属于“备份时存在”，必须按 AC-05a 单独做文件级备份并更新 `SHA256SUMS`/manifest；但仍不得与 VACUUM 快照混为一套，恢复仍以一致快照为准。

### 7.2 恢复演练（临时目录，未覆盖源库）

- 将快照复制到 `mktemp -d` 临时目录，以 readOnly 打开，`PRAGMA integrity_check = ok`；
- 关键表行数与源快照一致：`settings=2`、`resources=0`、`aggregates=0`；
- 恢复副本 sha256 与快照一致；
- 演练结束后删除临时目录，源库与备份均未改动。

### 7.3 恢复步骤（供 P6/P9 使用）

```bash
# 1. 停止服务（生产由部署角色执行）
# 2. 备份当前数据（不要直接覆盖）
# 3. 恢复数据库与密钥（如果备份包含 secret.key）
cp data/backups/p0-<UTC>/subdeck.db <DATA_DIR>/subdeck.db
[ -f data/backups/p0-<UTC>/secret.key ] && cp data/backups/p0-<UTC>/secret.key <DATA_DIR>/secret.key
chmod 600 <DATA_DIR>/subdeck.db <DATA_DIR>/secret.key
# 4. 校验后启动
node -e "const {DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync('<DATA_DIR>/subdeck.db').prepare('PRAGMA integrity_check').get())"
# 预期 ok；启动后核对 settings/resources/aggregates 行数与备份 manifest 一致
```

### 7.4 生产预备份（05b）

- 责任人：部署角色；范围：只备份、不发布、不重启、不改配置；产物记录在 `.claude/pipeline/20261109110953-重构-p0-基线与契约清单/05-deploy.md`。
- 截至本文件生成时，`05-deploy.md` 尚不存在，生产备份/恢复演练结果未取得；这是 P0 闭环的外部依赖，不能由研发代做或用开发库备份替代。

## 8. 已知差距登记

> 每条都标注归属阶段；P0 只登记，不修复。归属阶段仅用 P1 / P6 / P9（括号内说明实际处理域）。

| ID | 差距 | 证据 | 归属 |
|---|---|---|---|
| G01 | `.editorconfig` 缺失；方案第 15 节 P0 清单列了 EditorConfig，但仓库只有 ESLint/Prettier/check-size | 仓库根目录无 `.editorconfig`；`docs/refactor-plan.md` 第 15 节第 5 条 | P1（第一项补齐） |
| G02 | AC-02 的注册表条数核对命令只匹配单行路由，66 ≠ 真实 152；按 66 输出会漏 86 条接口 | 第 4 节命令：`grep -cE "^\s*\{ method: '"` = 66，`method:`/`handler:` 计数 = 152 | P1（契约测试改用修正口径） |
| G03 | 未配置 `accessToken` 的代理规则/替换规则/目录规则/TVBox/书源/OPML/raw 公开内容可匿名访问 | 附录 B2 F01–F04、B16–B22、B24–B27 | P6（密钥强制启用） |
| G04 | `resources.access_token`、`aggregates.access_token` 明文落库，管理端 API 返回明文 | 附录 D 总表；`src/resources.js`/`src/aggregates.js` 序列化 | P6（统一密钥模型） |
| G05 | 订阅 token 双写（`subscription_access_tokens` 加密表 + 隐藏聚合明文镜像）为两步非事务，轮换/删除/改名可能残留旧 token | 附录 D 关键规则；`src/substore.js:375-395`、`src/profile.js:708-734` | P6（Token 迁移与轮换） |
| G06 | 隐藏订阅链接存在两套 slug 生成实现（`src/profile.js` 的 `sub-<sha1>` 与 `server.js` 的 `agg-<base36>`），截断/回退策略不一致 | 附录 C2 关键实现说明 | P1（shared/slug 统一） |
| G07 | MCP `uniqueSlug` 在 `-2`…`-999` 全部冲突后没有最终哈希回退，依赖数据库唯一约束兜底 | 附录 C2 风险；`src/mcp.js:96-106` | P1（shared/slug 统一） |
| G08 | AI `auth: none` 不会清理已保存的 `ai_key`；部分 TTS provider 明确拒绝 `auth: none` | 附录 D 关键规则；`src/ai-gateway.js` | P9（P5 重写时处理，P9 回归验收） |
| G09 | 本机缺少 `sub-store.bundle.cjs`，`/sub` 成功 200 路径未实测；只验证到 503 | 附录 B1.5、B2 B32–B36 | P9（生产回归补测） |
| G10 | AI 网关上游成功/流式响应未实测（无真实上游 key），只验证信息、模型列表、鉴权、404/405 | 附录 B1.5 | P9（P5 后用真实上游回归） |
| G11 | 开发库接近空库，生产真实 slug/token 行数、启用状态、历史残留无法推断 | 第 6 节；`manifest.json` 行数 | P6（迁移 dry-run + 部署只读盘点） |
| G12 | Chrome 仅通过 Playwright 缓存可用；CI/部署环境若没有 Chrome，UI 用例会跳过 | 第 3.1 节路径；测试辅助函数 | P1（质量门禁固定 Chrome 或显式列出跳过） |
| G13 | 附录 A 的响应/错误码为 handler 归纳，未穷举所有嵌套字段；个别降级路径（Sub-Store 502/503/504）未逐条实测 | 附录 A A.1、A.3；附录 B1.5 | P1（契约测试补齐） |
| G14 | 生产版本/HEAD 与开发基线是否一致尚未核对；生产备份未完成 | 部署阶段 05-deploy.md 待生成 | P9（部署记录并对齐） |
| G15 | `docs/refactor-plan.md` 状态行“不授权执行”与用户授权冲突 | 本任务已将第 8 行改为“P0 已授权执行”，更新前 sha256 `ddc6205d…` → 更新后 `51d5509c…` | P1（入口条件已确认） |

> flaky 测试：本次两次运行的失败/跳过集合完全一致（均为空集），未发现 flaky 用例；P1 起若出现，按质量门禁登记并归 P1。
>
> WAL/SHM 语义：`prep/test-plan.md` 观察到的当前 `data/subdeck.db-wal`/`-shm` 已核实为**备份后**（`2026-11-09T11:14:50.673Z`）生成，不属于备份缺项，也不登记为差距；取证与 AC-05a 判定见 7.1.1。

## 9. P1 入口检查（当前状态）

| 条件 | 状态 | 说明 |
|---|---|---|
| AC-01~AC-06 全部通过，`04-test.md` 给出“可进入 P1” | 待测试 | 研发侧 AC-01/02/03/04/05a/06 证据见本文件；AC-05b 待部署；04-test 未执行 |
| `docs/refactor-baseline.md` 已入库，HEAD 与基线一致 | 待提交 | 文件已生成，未 commit/push；提交需助理/用户确认 |
| 开发库备份、生产预备份完成且校验通过 | 部分完成 | 开发库备份完成并演练；生产 05b 待部署角色 |
| 无未决打回/裁决；差距已登记并归属阶段 | 满足 | G01–G15 已登记 |
| `.editorconfig` 归属确认；方案文档状态行冲突解决 | 部分满足 | `.editorconfig` 归 P1 第一项；状态行已解决（G15） |
| 无 P0 业务代码/测试/配置/数据改动 | 满足 | `git diff` 仅文档（见第 11 节） |

结论：研发侧 P0 基线已就绪；**P1 不得在本表“待测试/待部署”项完成前启动**。

## 10. 复现步骤

### 10.1 前置条件

```bash
cd /data/myProject/subdeck
git rev-parse HEAD                    # 应为 ea40e5d80dbe7e473df84319f3eb0c740853869b
git status --porcelain                # 按第 11 节，只应有本文档与方案状态行修改
node --version                        # >= 22.20.0
npm ci                                # 仅质量门禁需要 devDependencies；测试本身零运行时依赖
```

### 10.2 测试基线

```bash
ls test/*.test.js | wc -l             # 118
npm test                              # 预期 exit 0；tests/pass 1213；fail/skip/cancelled 0
```

### 10.3 API 清单核对

```bash
sed -n '3681,4264p' server.js | grep -c 'method:'          # 152
sed -n '3681,4264p' server.js | grep -c 'handler:'         # 152
grep -cE '^\| [0-9]+ \|' docs/refactor-baseline.md         # 152（附录 A 数据行）
grep -oE "['\"\`]/api/[^'\"\`]*['\"\`]" public/js/api.js \
  | tr -d "'\"\`" | grep -v -F '${' | grep -v '^/api/$' | sort -u | wc -l   # 61
```

`public/js/api.js` 的 61 条静态路径全部可在附录 A 找到；未匹配应为 0。

### 10.4 公开端点与匿名矩阵

```bash
TMP=$(mktemp -d /tmp/subdeck-p0-iso-XXXXXX)
cp data/backups/p0-2026-11-09T11-14-08-128Z/subdeck.db "$TMP/subdeck.db"
PORT=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
DATA_DIR="$TMP" PORT="$PORT" ADMIN_PASSWORD='<本地随机测试口令>' \
  SUBSTORE_EMBEDDED=false SUB_DECK_MCP_SCHEDULER=0 TRUST_PROXY=127.0.0.1 \
  node --no-warnings server.js > "$TMP/server.log" 2>&1 &
# 轮询 /health 就绪后，按附录 B2 的路径逐条 curl；测试对象使用唯一前缀
curl -sS -o /dev/null -w '%{http_code}\t%{content_type}\n' "http://127.0.0.1:$PORT/health"
# 结束：kill 实例并删除 $TMP；不得写原开发库、不得访问生产
```

### 10.5 数据库/slug/密钥盘点

```bash
node --no-warnings -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('data/backups/p0-2026-11-09T11-14-08-128Z/subdeck.db',{readOnly:true});
console.log(db.prepare(\"SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'\").get());
console.log(db.prepare('SELECT COUNT(*) c FROM settings').get());
db.close();
"
# 预期 { c: 35 } 与 { c: 2 }
grep -c 'CREATE TABLE' src/db.js      # 35
```

### 10.6 备份

按第 7.1 节的 `wal_checkpoint(FULL)` + `VACUUM INTO` + `integrity_check` 流程生成；备份目录必须在 `data/backups/` 下，权限 600/700，记录 `SHA256SUMS` 与 `manifest.json`，并在临时目录做一次恢复演练。判定是否应纳入 `-wal`/`-shm` 时，以文件 `birthtime` 与该次 `generated_at` 比较（见 7.1.1）；当前活动 WAL/SHM 不得拷入同一备份集冒充一致快照。

### 10.7 质量门禁

```bash
npm run gate:dev    # 只判定变更集；P0 文档改动应通过
npm run gate:test   # P1 起使用；P0 全量测试已单独执行两次
```

## 11. P0 无业务改动与不兼容变更

### 11.1 改动边界

允许并实际发生的改动：

- 新增 `docs/refactor-baseline.md`（本文件）。
- `docs/refactor-plan.md` 第 8 行状态说明：`仅背景资料，不授权执行` → `P0 已授权执行（2026-11-09，任务 20261109110953）`；仅此一行，正文方案未动。
- `data/backups/p0-2026-11-09T11-14-08-128Z/`（`data/` 已 gitignore，不入库）。

零改动：`server.js`、`src/**`、`public/**`、`test/**`、`scripts/**`、`package.json`、`package-lock.json`、`.quality/**`、数据库 schema、生产配置、生产数据。`git diff --stat HEAD` 与 `git status --porcelain` 证据见 `03-dev.md`。

### 11.2 不兼容变更（旧 → 新）

本次为空：

| 类型 | 旧 | 新 | 影响 | 用户动作 |
|---|---|---|---|---|
| 公开链接 | 不变 | 不变 | 无 | 无 |
| 工作台 API | 不变 | 不变 | 无 | 无 |
| 字段/配置 | 不变 | 不变 | 无 | 无 |
| 数据结构 | 不变 | 不变 | 无 | 无 |

P0 未修改任何公开链接、API 路径、字段、配置或数据结构；任何出现的变化都视为超范围。

### 11.3 界面项

P0 无前端改动（`public/**` 零改动），深色/浅色、390px 移动端与页面错误态不做界面验收；P1–P9 按各阶段标准验收。

---

# 附录 A：工作台 API 清单

## A.0 命名映射与口径

- 方案/文档中说的「工作台 API」写作 `/deck/api/*`；`server.js` 内部注册表实际写的是 `/api/*`，两者是同一组接口的两种叫法。
- `/deck` 是面板静态入口：`handleRequest` 把 `/deck` 映射到 `/index.html`，其余 `/deck/...` 走静态文件。
- 浏览器请求 `/deck/api/*` 时，`handleRequest` 先执行 `pathname.slice('/deck'.length)` 去掉 `/deck` 前缀，得到 `/api/*`，再交给 `handleApi` 分发；直接访问 `/api/*` 也走同一个 `handleApi`。
- 前端 `public/js/api.js` 的 `API_BASE = '/deck/api'`；`request()` 把以 `/api/` 开头的参数重写为 `${API_BASE}${path.slice(4)}`，即 `/deck/api/...`。
- 因此本清单的 path 列使用 `/api/*`（注册表原文）；前端调用时把 `/api` 换成 `/deck/api` 即可，路径其余部分和 method 完全一致。

## A.1 阅读约定

- path 列末尾的 `E` 表示注册表中是精确字符串匹配（`route.path !== pathname` 直接跳过）；`R` 表示注册表用 RegExp 匹配，`:id`、`:runId` 等是捕获组参数（原始正则在 `server.js` 第 3681–4264 行）。
- auth 列：`true` 表示 `handleApi` 先校验登录会话，未登录返回 401 `{error:{message:"请先登录",code:"unauthorized"}}`；`false` 表示不校验会话。4 条 `/api/auth/*` 已显式标注为「公开 API（非公开内容链接）」。
- 所有 JSON 请求体统一由 `readJson` 读取：非法 JSON 返回 400 `请求体不是合法 JSON`，超过 1 MB 返回 413 `请求体过大`；这两类错误不在每行重复。
- 未匹配任何路由返回 404 `接口不存在`；未捕获异常返回 500 `服务器内部错误`；同样不在每行重复。
- 响应列的 `resource` 指 `serializeResource()`：包含 id/slug/name/kind/ruleType/behavior/format/interval/description/accessToken/enabled/revision/sourceUrl/sourceAutoUpdate/sourceInterval/sourceSyncedAt?/sourceCheckedAt?/sourceError?/ai?/tvbox?/createdAt/updatedAt，并附加 `publicPath` 与 `stats`；列表接口不带 `content`，详情/创建/更新/同步带 `content`。
- `aggregate` 指 `serializeAggregate()`：包含 id/name/slug/kind/enabled/accessToken/hidden/collection/subscriptions/config/revision/createdAt/updatedAt，并附加 `publicPath`、`stats`、`ruleCount`、`cachedBytes`、`cache?`。
- 响应列只列关键字段，不保证穷举嵌套对象。

## A.2 清单（共 152 条注册表项）

<!-- api-inventory:start -->

| 序号 | method | path | auth | 请求 | 响应 | 主要错误码 | handler |
|---:|---|---|---|---|---|---|---|
| 1 | POST | /api/auth/setup（E） | false · 公开 API（非公开内容链接） | body: username, password | 201 {ok, username} + Set-Cookie 会话 | 400 账号/密码不合法；409 服务已初始化 | handleSetup |
| 2 | POST | /api/auth/login（E） | false · 公开 API（非公开内容链接） | body: username, password | 200 {ok} + Set-Cookie 会话 | 401 账号或密码错误；429 尝试次数过多；503 服务尚未初始化 | handleLogin |
| 3 | POST | /api/auth/logout（E） | false · 公开 API（非公开内容链接） | 无（读取 Cookie 会话） | 200 {ok}，清除会话 Cookie | 无业务错误 | handleLogout |
| 4 | GET | /api/auth/me（E） | false · 公开 API（非公开内容链接） | 无 | 200 {authenticated, initialized, version, icpNumber, policeNumber, username} | 无业务错误 | handleMe |
| 5 | GET | /api/resources（E） | true | 无 | 200 {items: [resource]}；resource 不含 content，含 id/name/slug/kind/ruleType/behavior/format/interval/description/accessToken/enabled/revision/sourceUrl/sourceAutoUpdate/sourceInterval/ai?/tvbox?/publicPath/stats/createdAt/updatedAt | 全局错误 | handleListResources |
| 6 | GET | /api/resources/validation（E） | true | 无 | 200 {summary{resources,clean,withIssues,errors,warnings}, items[{id,name,slug,kind,ruleType,enabled,errors,warnings,issues[{level,message}]}]} | 全局错误 | handleValidateResources |
| 7 | POST | /api/resources（E） | true | body: name, slug, kind, ruleType/rule_type, behavior, format, interval, description, content, accessToken, sourceUrl, sourceAutoUpdate, sourceInterval, enabled, ai{...}, origin | 201 {resource, warnings[]} | 400 校验失败 {errors,errorDetails?,field?/index?}；409 公开链接冲突 {errors:[...]} | handleCreateResource |
| 8 | POST | /api/resources/import（E） | true | body: url, kind, ruleType | 200 {kind, ruleType?, bytes, finalUrl, suggestedName, content, warnings?, stats?, decodedKind?} | 400 URL/kind 不合法；502 上游拉取失败 | handleImportResource |
| 9 | GET | /api/rule-formats/preview（E） | true | query: format, resourceId 或 aggregateId（二选一）, strategy? | 200 {format, contentType, content, stats, skipped[], lastModified} | 400 格式不支持 {formats}/id 二选一/非代理规则；404 资源或聚合不存在 | handlePreviewRuleFormat |
| 10 | GET | /api/mcp/servers（E） | true | 无 | 200 {items[], builtin, builtinCount, serverCount, baseUrl, urlSource, publicUrlAvailable, warning, configuredInvalid} | 全局错误 | handleListMcpServers |
| 11 | POST | /api/mcp/servers（E） | true | body: name, slug?, transport(stdio/http/sse/ws), enabled?, directEnabled?, config{command?,args?,url?,env?,headers?,allowPrivate?,cwd?,timeout?}（也接受平铺字段） | 201 {server} | 400 invalid_name/invalid_config/invalid_field；409 slug_conflict | handleCreateMcpServer |
| 12 | GET | /api/mcp/export（E） | true | query: target?(resource/aggregation), id?, format?(claude/ccswitch), plaintext?, confirm?, builtinOnly? | 200 {target,id,format,plaintext,baseUrl,urlSource,publicUrlAvailable,warning,serverCount,variables[],warnings[],config{mcpServers},content,notice} | 400 invalid_format/confirmation_required/invalid_target/id 无效；404 not_found | handleExportMcpConfig |
| 13 | GET | /api/mcp/public-url（E） | true | 无 | 200 {baseUrl, urlSource, publicUrlAvailable, warning, configuredInvalid} | 全局错误 | handleMcpPublicUrl |
| 14 | GET | /api/mcp/servers/:id/tools（R） | true | path id（0=内置） | 200 内置 {tools[],categories[],profiles[],effectiveCount,totalToolCount,exposedToolCount,readonlyToolCount,availableToolCount,toolsVersion,version,notice,server,toolCount,enabledCount,cachedAt,lastError}；外部 {server,tools[{name,originalName,title,description,inputSchema,annotations,enabled,defaultEnabled,available,unavailableReason}],toolCount,enabledCount,cachedAt,lastError,notice} | 400 ID 无效；404 MCP 服务器不存在 | handleGetMcpServerTools |
| 15 | PUT | /api/mcp/servers/:id/tools（R） | true | path id；body 内置 {prefs? 或 category+enabled 或 tools?+categories?}；外部 {tools:[{name/toolName,enabled}] 或 {prefs}} | 200 {changed, tools/categories, affectedTokens?, version?, listChangedSent, config} | 400 unknown_tool/unknown_category/invalid_params；404 not_found | handleUpdateMcpServerTools |
| 16 | GET | /api/mcp/servers/:id/tokens（R） | true | path id（0=内置） | 200 {items[token], summary{active,expired,revoked}, endpointType:"resource", endpointId, profiles[]} | 400 端点 ID 无效 | handleListMcpServerTokens |
| 17 | POST | /api/mcp/servers/:id/tokens（R） | true | path id；body {name, profile?, expiresInDays?/expiryDays?/validity?/permanent?, rateLimit?, toolScope?} | 201 {token, plaintext, item} | 400 invalid_name/invalid_profile/invalid_endpoint；404 MCP 服务器不存在 | handleCreateMcpServerToken |
| 18 | GET | /api/mcp/servers/:id（R） | true | path id（0=内置） | 200 {server} | 400 ID 无效；404 MCP 服务器不存在 | handleGetMcpServer |
| 19 | PUT | /api/mcp/servers/:id（R） | true | path id；id=0 仅 body {enabled}；外部同创建字段 | 200 {server} | 400 builtin_locked/invalid_name/invalid_config/invalid_field；404；409 slug_conflict | handleUpdateMcpServer |
| 20 | DELETE | /api/mcp/servers/:id（R） | true | path id | 200 {ok} | 400 builtin_locked/ID 无效；404 MCP 服务器不存在 | handleDeleteMcpServer |
| 21 | POST | /api/mcp/servers/:id/check（R） | true | path id（0=内置） | 200 {server, result{status,httpStatus,toolCount,error,errorCode,durationMs,checkedAt}} | 400 ID 无效；404 MCP 服务器不存在 | handleCheckMcpServer |
| 22 | GET | /api/mcp/aggregations（E） | true | 无 | 200 {items[aggregation], aggregationCount, baseUrl, urlSource, publicUrlAvailable, warning, configuredInvalid} | 全局错误 | handleListMcpAggregations |
| 23 | POST | /api/mcp/aggregations（E） | true | body: name, slug?, description?, enabled? | 201 {aggregation} | 400 invalid_name/invalid_field；409 slug_conflict | handleCreateMcpAggregation |
| 24 | GET | /api/mcp/aggregations/:id/tools（R） | true | path id；query refresh? | 200 {aggregation, tools[{serverId,serverName,serverSlug,memberEnabled,name,finalName,originalName,toolName,title,description,inputSchema,annotations,enabled,defaultEnabled,available,unavailableReason}], toolCount, enabledCount, notice} | 400 ID 无效；404 not_found | handleGetMcpAggregationTools |
| 25 | PUT | /api/mcp/aggregations/:id/tools（R） | true | path id；body {tools:[{serverId?,toolName?/name,enabled}] 或 tools 对象/prefs} | 200 {changed, aggregationId, updatedAt, listChangedSent, config} | 400 unknown_tool/invalid_params；404 not_found | handleUpdateMcpAggregationTools |
| 26 | GET | /api/mcp/aggregations/:id/tokens（R） | true | path id | 200 {items[token], summary, endpointType:"aggregation", endpointId, profiles} | 400 ID 无效 | handleListMcpAggregationTokens |
| 27 | POST | /api/mcp/aggregations/:id/tokens（R） | true | path id；body 同 MCP Token 创建 | 201 {token, plaintext, item} | 400 invalid_name/invalid_profile/invalid_endpoint；404 聚合不存在 | handleCreateMcpAggregationToken |
| 28 | POST | /api/mcp/aggregations/:id/check（R） | true | path id | 200 {aggregation, results[{member, result{status,toolCount,error,errorCode,durationMs,checkedAt}}]} | 400 ID 无效；404 not_found | handleCheckMcpAggregation |
| 29 | POST | /api/mcp/aggregations/:id/servers（R） | true | path id；body 成员字段（同 MCP 服务器，不含 directEnabled） | 201 {server} | 400 invalid_name/invalid_config/invalid_field；404 聚合不存在；409 slug_conflict | handleCreateAggregationServer |
| 30 | PUT | /api/mcp/aggregations/:id/servers/:serverId（R） | true | path id, serverId；body 成员字段 | 200 {server} | 400 invalid_*；404；409 slug_conflict | handleUpdateAggregationServer |
| 31 | DELETE | /api/mcp/aggregations/:id/servers/:serverId（R） | true | path id, serverId | 200 {ok} | 400 ID 无效；404 | handleDeleteAggregationServer |
| 32 | POST | /api/mcp/aggregations/:id/servers/:serverId/check（R） | true | path id, serverId | 200 {member, result{status,toolCount,error,errorCode,durationMs,checkedAt}} | 400 ID 无效；404 not_found | handleCheckAggregationServer |
| 33 | GET | /api/mcp/aggregations/:id（R） | true | path id | 200 {aggregation} | 400 ID 无效；404 聚合不存在 | handleGetMcpAggregation |
| 34 | PUT | /api/mcp/aggregations/:id（R） | true | path id；body {name, slug?, description?, enabled?} | 200 {aggregation} | 400 invalid_name/invalid_field；404；409 slug_conflict | handleUpdateMcpAggregation |
| 35 | DELETE | /api/mcp/aggregations/:id（R） | true | path id；query confirm?/confirmDelete? | 200 {ok} | 400 ID 无效；404 聚合不存在 | handleDeleteMcpAggregation |
| 36 | GET | /api/mcp/tools（E） | true | 无 | 200 内置工具配置 {tools[],categories[],profiles[],effectiveCount,totalToolCount,exposedToolCount,readonlyToolCount,availableToolCount,toolsVersion,version,notice,baseUrl,urlSource,publicUrlAvailable,warning,configuredInvalid,server} | 全局错误 | handleGetMcpTools |
| 37 | PUT | /api/mcp/tools（E） | true | body {prefs? 或 category+enabled 或 tools?+categories?} | 200 {changed, categories?, tools?, affectedTokens, version?, listChangedSent} | 400 unknown_tool/unknown_category/invalid_params | handleUpdateMcpTools |
| 38 | POST | /api/mcp/tools/reset（E） | true | 无 | 200 {changed, version, listChangedSent, config} | 全局错误 | handleResetMcpTools |
| 39 | GET | /api/mcp/profiles（E） | true | 无 | 200 {profiles[]} | 全局错误 | handleListMcpProfiles |
| 40 | GET | /api/mcp/tokens（E） | true | 无（固定 endpointType=resource, endpointId=0） | 200 {items[token], summary{active,expired,revoked}, endpointType, endpointId, profiles} | 全局错误 | handleListMcpTokens |
| 41 | POST | /api/mcp/tokens（E） | true | body {name, profile?, expiresInDays?/expiryDays?/validity?/permanent?, rateLimit?, toolScope?} | 201 {token, plaintext, item} | 400 invalid_name/invalid_profile | handleCreateMcpToken |
| 42 | GET | /api/mcp/tokens/preview（E） | true | query profile?（默认 readonly） | 200 {profile, scope:"read", count, toolCount, tools[{name,title,label,category,permission,risk}], notice} | 400 未知 Profile | handleMcpPreview |
| 43 | GET | /api/mcp/tokens/:id/tools（R） | true | path id | 200 {profile,scope,count,toolCount,tools[],notice,token{id,name,tokenPrefix,prefix,endpointType,endpointId}} | 404 Token 不存在 | handleMcpTokenTools |
| 44 | POST | /api/mcp/tokens/:id/rotate（R） | true | path id | 200 {token, plaintext, item, previousPrefix} | 400 token_revoked；404 token_not_found | handleRotateMcpToken |
| 45 | POST | /api/mcp/tokens/:id/revoke（R） | true | path id | 200 {item} | 404 token_not_found | handleRevokeMcpToken |
| 46 | DELETE | /api/mcp/tokens/:id（R） | true | path id（与 revoke 同 handler） | 200 {item} | 404 token_not_found | handleRevokeMcpToken |
| 47 | GET | /api/mcp/preview（E） | true | query profile?（默认 readonly） | 200 同 GET /api/mcp/tokens/preview | 400 未知 Profile | handleMcpPreview |
| 48 | GET | /api/family/services（E） | true | 无 | 200 {items[service], probeEnabled, statusPage{enabled,slug,hasToken,maskedToken,publicPath}} | 全局错误 | handleListFamilyServices |
| 49 | POST | /api/family/services（E） | true | body: name, group?, url, intervalSeconds?, enabled?, allowPrivate? | 201 {service} | 400 字段校验失败 {errors,errorDetails,field}；429 URL 探测限频 | handleCreateFamilyService |
| 50 | GET | /api/family/status（E） | true | 无 | 200 {probeEnabled, statusPage, overall, updatedAt, counts{online,auth,error,offline,unknown,disabled}, total} | 全局错误 | handleFamilyStatus |
| 51 | POST | /api/family/check-all（E） | true | 无 | 200 {checked,online,auth,error,offline,at} | 400 全局探测已关闭；429 全部检查过于频繁 | handleCheckAllFamilyServices |
| 52 | PUT | /api/family/status-page（E） | true | body {enabled?, slug?, rotateToken?} | 200 {statusPage, token?}（token 仅启用/轮换时返回一次） | 400 slug 不合法 | handleUpdateFamilyStatusPage |
| 53 | POST | /api/family/status-page/link（E） | true | 无 | 200 {url} | 400 状态页未启用/缺少路径/缺少访问密钥 | handleFamilyStatusPageLink |
| 54 | POST | /api/family/status-page/clear（E） | true | 无 | 200 {ok, cleared, statusPage} | 全局错误 | handleFamilyStatusPageClear |
| 55 | PUT | /api/family/probe（E） | true | body {enabled} | 200 {probeEnabled} | 400 缺少 enabled | handleUpdateFamilyProbe |
| 56 | GET | /api/family/services/:id/checks（R） | true | path id；query limit? | 200 {items[{status,httpStatus,elapsedMs,errorCode,checkedAt}]} | 400 ID 无效；404 家庭服务不存在 | handleFamilyChecks |
| 57 | POST | /api/family/services/:id/check（R） | true | path id | 200 {result, service} | 400 服务已停用；404 家庭服务不存在 | handleCheckFamilyService |
| 58 | PUT | /api/family/services/:id（R） | true | path id；body 同创建字段 | 200 {service} | 400 校验失败；404 家庭服务不存在 | handleUpdateFamilyService |
| 59 | DELETE | /api/family/services/:id（R） | true | path id | 200 {ok} | 400 ID 无效；404 家庭服务不存在 | handleDeleteFamilyService |
| 60 | GET | /api/clients/status（E） | true | query days?（默认 7） | 200 {days, updatedAt, totalRequests, entries[{family,displayName,confirmed,requestCount,latestAt,lastStatus,statusClass,targetTypes[{type,label,count}]}]} | 全局错误 | handleClientStatus |
| 61 | GET | /api/clients/labels（E） | true | 无 | 200 {labels[{family,defaultLabel,label,confirmed,customized}]} | 全局错误 | handleClientLabels |
| 62 | PUT | /api/clients/labels（E） | true | body {labels:[{family,label}]}（也接受数组） | 200 {labels[]} | 400 labels 非数组/超限/未知 family/重复/空/过长 | handleUpdateClientLabels |
| 63 | GET | /api/clients/guide（E） | true | query type(resource/aggregate), id | 200 {guide{entityType,entityId,entityKind,name,enabled,available,notice,clientType,tabLabel,scenario,steps[],publicPath,hasAccessToken,maskedUrl,snippetMasked}} | 400 type/id 不合法、该对象无接入方式；404 对象不存在 | handleClientGuide |
| 64 | POST | /api/clients/guide/copy（E） | true | body {type, id, kind?（link/token/snippet）} | 200 {kind, value} | 400 type/id/kind 不合法、对象已停用/无 token/无公开地址；404 | handleCopyClientGuide |
| 65 | GET | /api/resources/:resourceId/versions/diff（R） | true | path resourceId（数字）；query from, to | 200 {from,to,identical,truncated,fields[],lines[],counts{addedLines,removedLines,changedFields},redaction{applied,sensitiveKeys[]}} | 400 invalid_parameter/invalid_range；404 resource_not_found/version_not_found；422 payload_invalid | handleDiffResourceVersions |
| 66 | GET | /api/resources/:resourceId/versions（R） | true | path resourceId（数字）；query page?, pageSize?（<=200） | 200 {items[],page,pageSize,total,hasMore,currentVersionId,currentVersionNo,retention,note} | 400 invalid_parameter；404 resource_not_found | handleListResourceVersions |
| 67 | POST | /api/resources/:resourceId/versions/:versionId/restore（R） | true | path resourceId, versionId；body {revision} | 200 {resourceId,revision,updatedAt,version{...},warnings[]} | 400 invalid_parameter；404 version_not_found/resource_not_found；409 revision_conflict/no_change；422 payload_invalid；500 restore_failed | handleRestoreResourceVersion |
| 68 | POST | /api/resources/:id/sync（R） | true | path id（数字）；body {revision?} | 200 {resource, changed, warnings[]} | 400 未配置来源/invalid_parameter；404 resource_not_found；409 revision_conflict；502 上游拉取失败 | handleSyncResource |
| 69 | GET | /api/resources/:id/ai-key（R） | true | path id | 200 {apiKey} | 400 资源不是 AI 模型；404 AI 模型不存在；500 已保存 Key 无法解密 | handleRevealResourceAiKey |
| 70 | GET | /api/resources/:id/ai-budget（R） | true | path id | 200 {budget 或 null, keyStrategy(rotate/first), usage{day,month}} | 400 资源不是 AI 模型；404 AI 模型不存在 | handleGetResourceAiBudget |
| 71 | PUT | /api/resources/:id/ai-budget（R） | true | path id；body {budget 或 null, keyStrategy?} | 200 {budget, keyStrategy, usage{day,month}} | 400 缺少预算/invalid_ai_budget/invalid_ai_key_strategy；400/404 非 AI 模型 | updateResourceAiBudgetHandler |
| 72 | GET | /api/resources/:id/ai-upstream-keys（R） | true | path id | 200 {strategy,max,count,defaultKey{id,name,mask,enabled,weight,isDefault,...},items[key{id,name,mask,enabled,weight,cooldown...}],resource{id,name}} | 400 资源不是 AI 模型；404 AI 模型不存在 | handleListResourceUpstreamKeys |
| 73 | POST | /api/resources/:id/ai-upstream-keys（R） | true | path id；body {name, key, weight?, enabled?} | 201 {key} | 400 invalid_upstream_key/too_many_upstream_keys；404 | handleCreateResourceUpstreamKey |
| 74 | PUT | /api/resources/:id/ai-upstream-keys/:keyId（R） | true | path id,keyId；body {name?, key?, weight?, enabled?} | 200 {key} | 400 invalid_upstream_key；404 上游密钥不存在 | handleUpdateResourceUpstreamKey |
| 75 | DELETE | /api/resources/:id/ai-upstream-keys/:keyId（R） | true | path id,keyId | 200 {ok} | 404 上游密钥不存在 | handleDeleteResourceUpstreamKey |
| 76 | GET | /api/resources/:id（R） | true | path id | 200 {resource}（含 content） | 404 资源不存在 | handleGetResource |
| 77 | PUT | /api/resources/:id（R） | true | path id；body 资源字段（同创建）+ revision?, force?, origin? | 200 {resource, warnings[]} | 400 校验失败；404；409 资源已被修改 {resource} 或公开链接冲突 | handleUpdateResource |
| 78 | DELETE | /api/resources/:id（R） | true | path id | 200 {ok} | 404 资源不存在 | handleDeleteResource |
| 79 | POST | /api/resources/:id/duplicate（R） | true | path id | 201 {resource} | 404 资源不存在 | handleDuplicateResource |
| 80 | GET | /api/resources/:id/availability（R） | true | path id；query range?（默认 24h）, tz? | 200 {resourceId,resourceName,model,range,since,labels[],buckets[],current,totals} | 404 AI 模型不存在（sendError） | handleResourceAvailability |
| 81 | POST | /api/tvbox/preview（E） | true | body {config 或 content} | 200 {preview{config,urls,stats,warnings,sourceErrors,sources,bytes}} | 400 TVBox JSON 无效 | handlePreviewTvbox |
| 82 | POST | /api/ai/models/test（E） | true | body {resourceId?, ai{protocol,endpoints,baseUrl,model,modelType,capabilities,limits,auth,apiKey,...}} | 200 {result{ok,protocol,model,latencyMs,status,audio?,audioError?,results[]}, warnings[]} | 400 配置校验失败/缺 API Key/视频类型不支持；404 AI 模型不存在；502/504 上游失败 | handleTestAiModel |
| 83 | GET | /api/ai/usage（E） | true | query scope?(aggregate/model), period?(day/month) | 200 {scope,period,periodKey,resetAt,enforcement,items[{scope,scopeId,name,limits,tokens,cost,percent,status,...}]} | 全局错误 | handleAiUsage |
| 84 | GET | /api/aggregates（E） | true | 无 | 200 {items[aggregate], formats} | 全局错误 | handleListAggregates |
| 85 | POST | /api/aggregates（E） | true | body: name, slug, kind(rules/book_source/tvbox/ai/substore/profile), enabled?, accessToken?, hidden?, collection?, subscriptions?, config{...}, ruleIds?, options? | 201 {aggregate, warnings[]} | 400 校验失败 {errors,warnings,fieldErrors}；409 公开链接冲突；502/503 订阅引擎错误 | handleCreateAggregate |
| 86 | POST | /api/aggregates/preview（E） | true | body 同聚合输入 | 200 {kind, content, contentType, stats, skipped[], warnings[]}（按 kind 附加 health/tvbox/ai 字段） | 400 校验失败；502 TVBox 上游错误 | handlePreviewAggregate |
| 87 | GET | /api/aggregates/:id（R） | true | path id | 200 {aggregate} | 404 聚合配置不存在 | handleGetAggregate |
| 88 | GET | /api/aggregates/:id/profile/preview（R） | true | path id | 200 {kind:"profile", content, contentType, stats, skipped[], warnings[], tokensMasked:true} | 400 该聚合不是整包配置；404 聚合配置不存在 | handleProfilePreview |
| 89 | GET | /api/aggregates/:id/profile/download（R） | true | path id | 200 text/yaml 附件（Content-Disposition: <slug>.yaml），非 JSON | 400 该聚合不是整包配置；404 聚合配置不存在 | handleProfileDownload |
| 90 | GET | /api/aggregates/:id/profile/versions（R） | true | path id；query page?, pageSize? | 200 {items[],page,pageSize,total,hasMore,currentVersionId,currentVersionNo,retention,note} | 400 invalid；404 聚合不存在/非整包 | handleProfileVersions |
| 91 | GET | /api/aggregates/:id/profile/versions/diff（R） | true | path id；query from?, to? | 200 {identical,from,to,fromText,toText,summary,redaction,note} | 400/404 版本或聚合不存在 | handleProfileVersionDiff |
| 92 | POST | /api/aggregates/:id/profile/versions/:versionId/restore（R） | true | path id,versionId；body {revision?, force?} | 200 {aggregate, version, restoredFromVersionNo} | 400 版本损坏/非整包；404；409 revision 冲突 | handleProfileRestore |
| 93 | GET | /api/aggregates/:id/ai-budget（R） | true | path id | 200 {budget 或 null, usage{day,month}} | 400 该聚合不是 AI 聚合；404 聚合不存在 | handleGetAggregateAiBudget |
| 94 | PUT | /api/aggregates/:id/ai-budget（R） | true | path id；body {budget} | 200 {budget, usage{day,month}} | 400 缺少预算/invalid_ai_budget；400/404 非 AI 聚合 | handleUpdateAggregateAiBudget |
| 95 | PUT | /api/aggregates/:id（R） | true | path id；body 聚合字段 + revision?, force? | 200 {aggregate, warnings[]} | 400 校验失败；404；409 revision 冲突/公开链接冲突；502/503 订阅引擎 | handleUpdateAggregate |
| 96 | PATCH | /api/aggregates/:id/enabled（R） | true | path id；body {enabled?, revision?, force?} | 200 {aggregate} | 404 聚合配置不存在；409 revision 冲突 | handleSetAggregateEnabled |
| 97 | DELETE | /api/aggregates/:id（R） | true | path id | 200 {ok} | 404 聚合配置不存在 | handleDeleteAggregate |
| 98 | GET | /api/substore/overview（E） | true | 无 | 200 {configured, reachable, collections[], subscriptions[], error} | 无业务抛错（引擎不可达时 reachable:false） | handleSubStoreOverview |
| 99 | GET | /api/substore/subscriptions（E） | true | 无 | 200 {items[{name,displayName,remark,source,host,tag[],noCache,noFlow,mergeSources,processCount,enabled,link,hasAccessToken,...}]} | 502/503/504 订阅引擎请求失败 | handleListSubStoreSubscriptions |
| 100 | POST | /api/substore/subscriptions（E） | true | body: name, displayName?, remark?, source(local/remote), url?, content?, ua?, subUserinfo?, noCache?, noFlow?, mergeSources?, tag?, process?, accessToken?, clearAccessToken? | 201 {subscription} | 400 校验失败；409 同名订阅已存在；502/503/504 引擎失败 | handleCreateSubStoreSubscription |
| 101 | POST | /api/substore/subscriptions/preview（E） | true | body 同订阅输入 | 200 {originalCount, processedCount} | 400 校验失败；502/503/504 引擎失败 | handlePreviewSubStoreSubscription |
| 102 | POST | /api/substore/subscriptions/:name/link（R） | true | path name（URL 编码，(.+)）；body {target?, includeUnsupportedProxy?, prettyYaml?, noFlow?} | 200 {url, hasAccessToken, link{id,slug,name,publicPath} 或 null, format{id,label}} | 400 订阅已停用/格式或选项不合法；404 订阅不存在；502/503 引擎错误 | handleCopySubStoreSubscriptionLink |
| 103 | PATCH | /api/substore/subscriptions/:name/enabled（R） | true | path name；body {enabled:boolean} | 200 {subscription:{name,enabled}} | 400 enabled 非布尔；404 订阅不存在 | handleSetSubStoreSubscriptionEnabled |
| 104 | GET | /api/substore/subscriptions/:name（R） | true | path name（(.+)） | 200 {subscription} | 404 订阅不存在；503 引擎不可用 | handleGetSubStoreSubscription |
| 105 | PUT | /api/substore/subscriptions/:name（R） | true | path name；body 订阅字段 + accessToken?/clearAccessToken? | 200 {subscription, oneTimeLink?} | 400 校验失败；404；409 重名；502/503/504 引擎失败 | handleUpdateSubStoreSubscription |
| 106 | DELETE | /api/substore/subscriptions/:name（R） | true | path name（(.+)） | 200 {ok} | 404 订阅不存在；503 引擎不可用 | handleDeleteSubStoreSubscription |
| 107 | GET | /api/subscription-checks（E） | true | 无 | 200 {engineReady, items[], summary{total,ok,failed,unknown,local,attention,flowWarn,expireWarn,never,configChanged,running}, lastCheckedAt, settings, auto, runAllLimit, activeRun, generatedAt} | 无业务抛错（engineReady:false 降级） | handleSubscriptionCheckOverview |
| 108 | POST | /api/subscription-checks/run-all（E） | true | 无 | 202 {run:{runId,trigger,startedAt,finishedAt,finished,total,done,ok,failed,incomplete,skippedRecent,items[]}} | 429 5 分钟内重复发起；503 引擎未就绪 | handleRunAllSubscriptionChecks |
| 109 | GET | /api/subscription-checks/run/:runId（R） | true | path runId（[^/]+） | 200 {run} | 404 体检任务不存在或已过期 | handleGetSubscriptionCheckRun |
| 110 | POST | /api/subscription-checks/:name/run（R） | true | path name（URL 编码，[^/]+） | 200 {ok, check, notice, multiAddress} | 400 名称为空/本地订阅无需体检；404 订阅不存在；409 正在体检；429 5 分钟限频；503 引擎未就绪 | handleRunSubscriptionCheck |
| 111 | GET | /api/subscription-checks/:name（R） | true | path name（URL 编码，[^/]+） | 200 {engineReady, item{...multiAddress,firstHost,htmlWarning}, history[], settings, hint} | 400 名称为空；404 订阅不存在 | handleSubscriptionCheckDetail |
| 112 | GET | /api/book-source-checks（E） | true | query status?, collectionId?, q?, page?, pageSize? | 200 {summary{...scope,autoEnabled,autoIntervalHours,lastRun,lastFinishedRun}, items[], page, pageSize, total, pageCount, collections[], activeRun, rateLimit, limits} | 全局错误 | handleBookSourceCheckOverview |
| 113 | GET | /api/book-source-checks/estimate（E） | true | query mode?(all/selected), resourceIds?(逗号分隔) | 200 {mode, resourceIds[], collections, total, remaining, limitedTo, disabledSources, parseErrorCount, rateLimit, activeRun} | 全局错误 | handleEstimateBookSourceCheck |
| 114 | GET | /api/book-source-checks/aggregate-preview（E） | true | query mode?, resourceIds?, healthFilter?(all/reachable) | 200 {healthFilter, stats{merged,excluded,retained,unknown,unchecked,expired,resources}, warnings[]} | 全局错误 | handlePreviewBookSourceHealthAggregate |
| 115 | GET | /api/book-source-checks/runs（E） | true | query limit? | 200 {items[run + scopeResourceIds,skippedResources,statusLabel]} | 全局错误 | handleListBookSourceCheckRuns |
| 116 | POST | /api/book-source-checks/runs（E） | true | body {scope:{mode,resourceIds}} 或 scope 字段平铺 | 202 {run} | 400 所选范围没有可体检书源；409 已有批次运行；429 手动限频 | handleStartBookSourceCheckRun |
| 117 | GET | /api/book-source-checks/runs/:runId/export（R） | true | path runId（[^/]+）；query status?, collectionId?, q? | 200 text/csv 附件（X-Export-Rows）；非 JSON | 404 run_not_found；409 export_empty | handleExportBookSourceCheckRun |
| 118 | GET | /api/book-source-checks/runs/:runId（R） | true | path runId（[^/]+） | 200 {run} | 404 体检批次不存在或已过期 | handleGetBookSourceCheckRun |
| 119 | POST | /api/book-source-checks/runs/:runId/cancel（R） | true | path runId（[^/]+） | 200 {runId, cancelled:true} | 404 批次不存在；409 批次已结束/已中断 | handleCancelBookSourceCheckRun |
| 120 | POST | /api/book-source-checks/:hash/check（R） | true | path hash（[^/]+） | 200 {check, statusLabel} | 400 书源已停用；404 书源不存在/已移出合集；409 批次进行中；429 单书源 5 分钟限频 | handleRecheckBookSource |
| 121 | GET | /api/book-source-checks/:hash（R） | true | path hash（[^/]+） | 200 {hash,name,group,host,collections,status,statusLabel,...,history[],singleRateLimit} | 404 书源不存在或已从合集移除 | handleBookSourceCheckDetail |
| 122 | GET | /api/tvbox-checks/summary（E） | true | 无 | 200 {summary{resources,totalResources,multiRepoResources,targets,pass,suspect,unknown,unchecked,lastCheckedAt,lastRun,activeRun,parseErrors,templateResources,limits}} | 全局错误 | handleTvboxCheckSummary |
| 123 | GET | /api/tvbox-checks/runs（E） | true | query limit? | 200 {items[run]} | 全局错误 | handleListTvboxCheckRuns |
| 124 | POST | /api/tvbox-checks/runs（E） | true | body {scope:{mode,resourceIds}, sampleChannels?} 或 scope 平铺 | 202 {run} | 400 所选资源没有可体检目标；409 已有批次运行 | handleStartTvboxCheckRun |
| 125 | POST | /api/tvbox-checks/runs/:runId/cancel（R） | true | path runId（[^/]+） | 200 {runId, cancelled:true} | 404 批次不存在；409 已结束/已中断 | handleCancelTvboxCheckRun |
| 126 | GET | /api/tvbox-checks/runs/:runId（R） | true | path runId（[^/]+） | 200 {run, checks[], liveLists[], templates[]} | 404 批次不存在或已过期 | handleGetTvboxCheckDetail |
| 127 | PUT | /api/resources/:id/tvbox-templates（R） | true | path id；body {epgTemplate, logoTemplate} | 200 {resource} | 400 非 TVBox 资源/模板不合法 {field}；404 资源不存在 | handleUpdateTvboxTemplates |
| 128 | POST | /api/resources/:id/tvbox-templates/preview（R） | true | path id；body {epgTemplate, logoTemplate} | 200 {resourceId,resourceName,channels[],channelCount,truncated,source,multiRepo,warnings[]} | 400 模板不合法；404 资源不存在 | handlePreviewTvboxTemplates |
| 129 | GET | /api/notification-channels（E） | true | 无 | 200 {items[channel]} | 全局错误 | handleListNotificationChannels |
| 130 | POST | /api/notification-channels（E） | true | body: name, type(feishu/pushplus/webhook/ntfy/bark/gotify), enabled?, events?[], allowPrivate?, url?, token?, topic?, headerName?, headerValue?, signingSecret?, clearToken?, clearUrl?, clearHeaderValue?, clearSigningSecret? | 201 {channel} | 400 类型不支持/字段校验失败/渠道数量上限；409 渠道名称已存在 | handleCreateNotificationChannel |
| 131 | POST | /api/notification-channels/test（E） | true | body 草稿渠道字段 + id?（编辑时继承已保存配置） | 200 {result{ok,kind,status,message,errorKind,durationMs,deliveryId}} | 400 类型已下线；404 id 对应渠道不存在 | handleTestNotificationDraft |
| 132 | POST | /api/notification-channels/:id/test（R） | true | path id | 200 {result{ok,kind,status,message,errorKind,durationMs,deliveryId}} | 400 类型已下线；404 渠道不存在 | handleTestNotificationChannel |
| 133 | PATCH | /api/notification-channels/:id/enabled（R） | true | path id；body {enabled:boolean} | 200 {channel} | 400 enabled 非布尔/旧类型不可启用；404 渠道不存在 | handleSetNotificationChannelEnabled |
| 134 | PUT | /api/notification-channels/:id（R） | true | path id；body 渠道字段 | 200 {channel} | 400 校验失败；404；409 渠道名称已存在 | handleUpdateNotificationChannel |
| 135 | DELETE | /api/notification-channels/:id（R） | true | path id | 200 {ok} | 404 渠道不存在 | handleDeleteNotificationChannel |
| 136 | GET | /api/notification-deliveries（E） | true | query limit?（默认 100，范围 1-100） | 200 {items[{id,createdAt,eventType,eventLabel,objectName,channelId,channelName,result,reason,attempts,durationMs}], total, days} | 全局错误 | handleListNotificationDeliveries |
| 137 | GET | /api/settings（E） | true | 无 | 200 {settings{aiBaseUrl,aiModel,aiApiKeySet,aiApiKeyMask,aiThinking*,aiBudgetEnforcement,logRetentionDays,publicBaseUrl,icpNumber,policeNumber,check*/bookSourceCheck*,notificationDedupeMinutes,versionRetention*}, baseUrl,urlSource,publicUrlAvailable,warning,configuredInvalid} | 全局错误 | handleGetSettings |
| 138 | GET | /api/settings/ai-key（E） | true | 无 | 200 {apiKey} | 全局错误 | handleRevealAiKey |
| 139 | PUT | /api/settings（E） | true | body 可选字段: aiBaseUrl, aiModel, publicBaseUrl, icpNumber, policeNumber, aiThinkingOverride, aiThinkingMode, aiThinkingMinMaxTokens, logRetentionDays, checkAutoEnabled, checkIntervalHours, checkFlowThreshold, checkExpireDays, notificationDedupeMinutes, bookSourceCheckAutoEnabled, bookSourceCheckIntervalHours, aiBudgetEnforcement, aiApiKey, versionRetentionCount, versionRetentionDays | 200 {settings, baseUrl, urlSource, publicUrlAvailable, warning, configuredInvalid} | 400 invalid_public_base_url/invalid_retention | handleUpdateSettings |
| 140 | GET | /api/settings/ai-holidays（E） | true | 无 | 200 {builtin, overrides, remote, json, warnings[]} | 全局错误 | handleGetAiHolidays |
| 141 | PUT | /api/settings/ai-holidays（E） | true | body {json:string} | 200 {builtin,overrides,remote,json,warnings} | 400 invalid_holidays | handleSaveAiHolidays |
| 142 | POST | /api/settings/ai-holidays/reset（E） | true | 无 | 200 {builtin,overrides,remote,json,warnings} | 全局错误 | handleResetAiHolidays |
| 143 | POST | /api/settings/ai-holidays/refresh（E） | true | body {year?} | 200 {ok, partial, incompleteYears, results[], years, conflictYears, refreshedAt, trigger, remote} | 400/409/429 年份或远程刷新冲突/限频 | handleRefreshAiHolidays |
| 144 | PUT | /api/settings/ai-holidays/source（E） | true | body {enabled, refreshHours} | 200 {remote} | 400 配置不合法 | handleUpdateAiHolidaySource |
| 145 | DELETE | /api/settings/ai-holidays/cache（E） | true | 无 | 200 {clearedYears, remote} | 全局错误 | handleClearAiHolidayCache |
| 146 | POST | /api/ai/pricing/preview（E） | true | body {expression, usage{...}, time?} | 200 {cost, tier, holiday, workday, time, weekday, variables{...}, warnings[]} | 400 invalid_expression {field,index,length}；400 invalid_preview | handlePreviewAiPricing |
| 147 | POST | /api/settings/ai/test（E） | true | 无 | 200 {ok, model, latencyMs} | 400 缺配置/API Key；502/504 上游失败 | handleTestAi |
| 148 | PUT | /api/settings/password（E） | true | body {currentPassword, newPassword?, username?} | 200 {ok, message} | 400 当前密码错误/无更新内容/账号或密码不合法 | handleChangePassword |
| 149 | POST | /api/ai/chat（E） | true | body {messages, resourceId?, currentContent?, desiredKind?, task?} | 200 {reply, proposal 或 null, newResource 或 null, actions[], steps, model, usage, budget?} | 400 校验/预算；404 资源不存在；502/504 上游失败 | handleAiChat |
| 150 | GET | /api/stats/traffic（E） | true | query range?（默认 24h）, tz?（分钟，东八区 480） | 200 {range,since,totals{requests,bytes,errors,targets,aiRequests},series[],kinds[],targets[],variants[],ai{...}} | 全局错误 | handleTrafficStats |
| 151 | GET | /api/logs/access（E） | true | query page?,pageSize?,range?(7d),kind?,status?,q?,model?,stream?,resource_id?,resource_slug?,channel? | 200 {items[{id,createdAt,kind,targetType,targetId,targetName,slug,variant,method,path,status,bytes,durationMs,ip,userAgent,model,inputTokens,outputTokens,isStream,firstByteMs,channelName,detail}],total,page,pageSize,totalPages,range,retentionDays} | 全局错误 | handleAccessLogs |
| 152 | GET | /api/logs/audit（E） | true | query page?,pageSize?,range?(30d),q? | 200 {items[{id,createdAt,action,targetType,targetId,targetName,detail,username,ip,userAgent}],total,page,pageSize,totalPages,range} | 全局错误 | handleAuditLogs |

<!-- api-inventory:end -->

## A.3 机械核对

### A.3.1 注册表条数与清单行数

附录 A.2 已用 `<!-- api-inventory:start -->` / `<!-- api-inventory:end -->` 包裹，可直接机械核对：

```bash
grep -cE "^\s*\{ method: '" server.js
# 66（只匹配单行路由写法，不是注册表总数）
sed -n '3681,4264p' server.js | grep -c 'method:'
# 152（注册表真实条数）
sed -n '3681,4264p' server.js | grep -c 'handler:'
# 152
awk '/api-inventory:start/,/api-inventory:end/' docs/refactor-baseline.md \
  | grep -cE '^\| *[0-9]+ *\| *(GET|POST|PUT|PATCH|DELETE) *\|'
# 152（本表列顺序为「序号 | method | ...」，与方法在首列的文档相比需用此正则）
grep -cE '^\| [0-9]+ \|' docs/refactor-baseline.md
# 152
```

结论：清单数据行 152 条，与 `server.js` 第 3681–4264 行 `apiRoutes` 的真实路由对象数 152 一致。以上命令与计数均在 2026-11-09、HEAD ea40e5d、工作区干净（`git status --short` 为空）时执行。

**重要口径差异**：`01-requirements.md` AC-02 给出的 `grep -cE "^\s*\{ method: '" server.js = 66` 只能匹配「整条路由写在一行」的 66 个对象；注册表另有 86 个多行 `{ ... }` 对象（MCP、家庭服务、体检等），因此该命令的 66 不是注册表总条数。若按 66 行输出清单会漏掉 86 条接口，故本清单按注册表真实条数 152 输出，并把 66 与 152 两个口径都列在这里备查。

### A.3.2 `public/js/api.js` 静态路径映射

提取命令（去掉含 `${...}` 的模板字符串，`/api/` 是 `request()` 里的前缀判断，不是接口调用，单列说明）：

```bash
grep -oE "['\"\`]/api/[^'\"\`]*['\"\`]" public/js/api.js \
  | tr -d "'\"\`" | grep -v -F '${' | sort -u
# 62 条，其中 /api/ 为 request() 前缀判断；其余 61 条为接口路径
```

静态路径共 61 条（已排除 `/api/`），全部能映射到清单行；未匹配 **0** 条。

| api.js 静态路径 | 对应清单序号 |
|---|---|
| /api/auth/me | 4 |
| /api/auth/setup | 1 |
| /api/auth/login | 2 |
| /api/auth/logout | 3 |
| /api/resources | 5, 7 |
| /api/resources/validation | 6 |
| /api/ai/usage | 83 |
| /api/resources/import | 8 |
| /api/ai/models/test | 82 |
| /api/tvbox/preview | 81 |
| /api/tvbox-checks/summary | 122 |
| /api/tvbox-checks/runs | 123, 124 |
| /api/aggregates | 84, 85 |
| /api/aggregates/preview | 86 |
| /api/substore/overview | 98 |
| /api/substore/subscriptions | 99, 100 |
| /api/substore/subscriptions/preview | 101 |
| /api/subscription-checks | 107 |
| /api/subscription-checks/run-all | 108 |
| /api/book-source-checks | 112 |
| /api/book-source-checks/runs | 115, 116 |
| /api/book-source-checks/estimate | 113 |
| /api/book-source-checks/aggregate-preview | 114 |
| /api/notification-channels | 129, 130 |
| /api/notification-channels/test | 131 |
| /api/notification-deliveries | 136 |
| /api/settings | 137, 139 |
| /api/settings/ai-key | 138 |
| /api/settings/ai/test | 147 |
| /api/settings/password | 148 |
| /api/ai/pricing/preview | 146 |
| /api/settings/ai-holidays | 140, 141 |
| /api/settings/ai-holidays/reset | 142 |
| /api/settings/ai-holidays/refresh | 143 |
| /api/settings/ai-holidays/source | 144 |
| /api/settings/ai-holidays/cache | 145 |
| /api/ai/chat | 149 |
| /api/rule-formats/preview | 9 |
| /api/mcp/servers | 10, 11 |
| /api/mcp/export | 12 |
| /api/mcp/public-url | 13 |
| /api/mcp/tools | 36, 37 |
| /api/mcp/tools/reset | 38 |
| /api/mcp/profiles | 39 |
| /api/mcp/tokens | 40, 41 |
| /api/mcp/tokens/preview | 42 |
| /api/mcp/aggregations | 22, 23 |
| /api/family/services | 48, 49 |
| /api/family/status | 50 |
| /api/family/check-all | 51 |
| /api/family/status-page | 52 |
| /api/family/status-page/link | 53 |
| /api/family/status-page/clear | 54 |
| /api/family/probe | 55 |
| /api/clients/status | 60 |
| /api/clients/labels | 61, 62 |
| /api/clients/guide | 63 |
| /api/clients/guide/copy | 64 |
| /api/stats/traffic | 150 |
| /api/logs/access | 151 |
| /api/logs/audit | 152 |

`/api/`：api.js 第 24 行 `if (path.startsWith('/api/'))` 的重写前缀判断，不是一次接口调用，没有对应清单行（若忽略它，静态接口路径为 61 条）。

### A.3.3 带模板变量的路径映射

提取命令：

```bash
grep -oE "['\"\`]/api/[^'\"\`]*['\"\`]" public/js/api.js \
  | sed -E "s/^['\"\`]//; s/['\"\`]$//" | grep -F '${' | sort -u
# 52 条
grep -n 'API_BASE}' public/js/api.js
# 142: fetch(`${API_BASE}/aggregates/${id}/profile/download`, ...)
```

模板路径共 52 条，另有 1 条直接 `fetch` 使用 `API_BASE`（`/deck/api/aggregates/${id}/profile/download`）。全部能映射到清单行；未匹配 **0** 条。

| api.js 模板路径 | 对应清单序号 |
|---|---|
| /api/resources/${id} | 76, 77, 78 |
| /api/resources/${id}/ai-key | 69 |
| /api/resources/${id}/ai-budget | 70, 71 |
| /api/resources/${id}/ai-upstream-keys | 72, 73 |
| /api/resources/${id}/ai-upstream-keys/${keyId} | 74, 75 |
| /api/resources/${id}/availability | 80 |
| /api/resources/${id}/duplicate | 79 |
| /api/resources/${id}/sync | 68 |
| /api/resources/${id}/versions | 66 |
| /api/resources/${id}/versions/diff | 65 |
| /api/resources/${id}/versions/${versionId}/restore | 67 |
| /api/tvbox-checks/runs/${encodeURIComponent(runId)} | 126 |
| /api/tvbox-checks/runs/${encodeURIComponent(runId)}/cancel | 125 |
| /api/resources/${id}/tvbox-templates | 127 |
| /api/resources/${id}/tvbox-templates/preview | 128 |
| /api/aggregates/${id} | 87, 95, 97 |
| /api/aggregates/${id}/ai-budget | 93, 94 |
| /api/aggregates/${id}/enabled | 96 |
| /api/aggregates/${id}/profile/preview | 88 |
| /api/aggregates/${id}/profile/versions | 90 |
| /api/aggregates/${id}/profile/versions/diff | 91 |
| /api/aggregates/${id}/profile/versions/${versionId}/restore | 92 |
| /api/substore/subscriptions/${encodeURIComponent(name)} | 104, 105, 106 |
| /api/substore/subscriptions/${encodeURIComponent(name)}/enabled | 103 |
| /api/substore/subscriptions/${encodeURIComponent(name)}/link | 102 |
| /api/subscription-checks/${encodeURIComponent(name)} | 111 |
| /api/subscription-checks/${encodeURIComponent(name)}/run | 110 |
| /api/subscription-checks/run/${encodeURIComponent(runId)} | 109 |
| /api/book-source-checks/${encodeURIComponent(hash)} | 121 |
| /api/book-source-checks/runs/${encodeURIComponent(runId)} | 118 |
| /api/book-source-checks/runs/${encodeURIComponent(runId)}/cancel | 119 |
| /api/book-source-checks/${encodeURIComponent(hash)}/check | 120 |
| /api/notification-channels/${id} | 134, 135 |
| /api/notification-channels/${id}/enabled | 133 |
| /api/notification-channels/${id}/test | 132 |
| /api/mcp/servers/${id} | 18, 19, 20 |
| /api/mcp/servers/${id}/check | 21 |
| /api/mcp/tokens/${id}/rotate | 44 |
| /api/mcp/tokens/${id} | 46 |
| /api/mcp/tokens/${id}/tools | 43 |
| /api/mcp/servers/${id}/tools | 14, 15 |
| /api/mcp/servers/${id}/tokens | 16, 17 |
| /api/mcp/aggregations/${id} | 33, 34, 35 |
| /api/mcp/aggregations/${id}/tools | 24, 25 |
| /api/mcp/aggregations/${id}/tokens | 26, 27 |
| /api/mcp/aggregations/${id}/servers | 29 |
| /api/mcp/aggregations/${id}/servers/${serverId} | 30, 31 |
| /api/mcp/aggregations/${id}/servers/${serverId}/check | 32 |
| /api/mcp/aggregations/${id}/check | 28 |
| /api/family/services/${id} | 58, 59 |
| /api/family/services/${id}/check | 57 |
| /api/family/services/${id}/checks | 56 |
| ${API_BASE}/aggregates/${id}/profile/download | 89 |

模板变量含义：`${id}`、`${keyId}`、`${serverId}`、`${versionId}`、`${runId}` 对应清单中同名 `:param` 的数字段；`${encodeURIComponent(name|hash|runId)}` 对应清单中的 `:name`、`:hash`、`:runId`（客户端先 URL 编码，服务端再用 `decodeURIComponent` 还原）。

---

# 附录 B1：公开端点契约清单

> 基线：仓库 HEAD `ea40e5d`，隔离实例运行版本 `1.34.1`。契约以源码（`server.js`、`src/mcp-gateway.js`、`src/mcp-tokens.js`、`src/resources.js`、`src/aggregates.js`、`src/profile.js`、`src/family.js`）为准，并由本次隔离实例的真实 curl 结果核对。路径参数 `<slug>` 只匹配 `[A-Za-z0-9._-]+`，不匹配斜杠；`<token>` 为脱敏占位。

## B1.1 路由顺序（决定命中优先级）

1. `/health` 探活。
2. `/deck` 与 `/deck/*`；其中 `/deck/api/*` 走管理 API，其余走静态文件。
3. `/cc` 与 `/cc/*`：AI 模型网关。
4. `/mcp`、`/mcp/*`：MCP 网关。
5. 仅 GET/HEAD：公开内容路由 `handlePublic`（规则、TVBox、书源、OPML、raw、订阅、整包、状态页）。
6. `/api` 与 `/api/*`：管理 API。
7. 仅 GET/HEAD：`public/` 根静态兜底（`/`、`/index.html`、`/js/*`、`/favicon.svg` 等）。
8. 其余：`text/plain` 404 `Not Found`。

## B1.2 通用鉴权与失败语义

| 类别 | 密钥位置（按优先级） | 未携带/错误 | 说明 |
|---|---|---|---|
| 公开内容（资源/聚合/订阅） | query `token` → 请求头 `x-access-token` → 请求头 `x-token` | `404 text/plain Not Found` | 对象存在但停用、类型不符、slug 不存在也统一 404，不区分“无权限”和“不存在”；对象没有 `accessToken` 时匿名可读 |
| `/profile/<slug>.yaml`、`/status/<slug>` | 同上 | `404 text/plain Not Found` | 无论对象是否配置过 `accessToken`，这两类都强制要求 token，没有匿名模式 |
| `/cc` AI 网关 | 请求头 `x-api-key`、`Authorization: Bearer`、`x-access-token`、query `token`；任一匹配即可 | `401 application/json` + `WWW-Authenticate: Bearer` | slug 不存在、聚合停用、聚合没有 `accessToken` → 404；只有密钥错误才 401 |
| `/mcp` MCP 网关 | 仅 `Authorization: Bearer <token>` | `401 application/json`（JSON-RPC）+ `WWW-Authenticate: Bearer` | query token、登录 Cookie 都不参与；endpoint 不存在 → 404，方法不是 GET/POST → 405，token 与 endpoint 不匹配 → 403，endpoint 停用 → 403 |
| 管理 API | Cookie `cd_session`（`HttpOnly; SameSite=Lax; Max-Age=604800; Path=/`） | `401 application/json` | `/api/auth/setup`、`/api/auth/login`、`/api/auth/logout`、`/api/auth/me` 不需要会话；未知路由 404 JSON |
| 静态文件 | 无 | `404 text/plain` | `/health`、`/deck` 登录页、根 `public/` 静态均匿名可读 |

通用响应行为：

- 公开内容类全部只接受 GET/HEAD；其他方法不会返回 405，而是落到 404（`/health` 例外：非 GET/HEAD 返回 405 `Allow: GET, HEAD`）。
- 公开内容成功响应带 `Cache-Control: no-cache`、`ETag`、`Last-Modified`、`Access-Control-Allow-Origin: *`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`；请求带匹配的 `If-None-Match` 时返回 304。
- 规则类响应额外返回 `X-SubDeck-Mode`、`X-SubDeck-Rule-Type`、`X-SubDeck-Rules`、`X-SubDeck-Skipped`；sing-box/adguard 转换还返回 `X-SubDeck-Format`、`X-SubDeck-Converted`。
- AI 网关 CORS：`Access-Control-Allow-Origin: *`，允许方法 `GET, POST, OPTIONS`，允许请求头 `Content-Type, x-api-key, authorization, anthropic-version, anthropic-beta, x-access-token`，暴露 `request-id, x-request-id`；所有 `/cc` 请求（包括未知路径）在鉴权前先处理 OPTIONS 并返回 204。
- MCP 网关：成功 GET 是 `text/event-stream; charset=utf-8` 长连接（首个事件 `event: endpoint`）；POST 成功是 JSON-RPC；响应统一 `Cache-Control: no-store`。
- 公开内容访问日志只记录路径（`sanitizeAccessPath` 截掉 `?query`），token 不写入访问日志。

## B1.3 端点契约表

| 家族与示例路径 | 方法 | 命中对象/顺序 | 鉴权与密钥位置 | 未授权/未命中 | 成功 Content-Type | 可匿名 |
|---|---|---|---|---|---|---|
| 探活 `/health` | GET、HEAD | 固定响应 | 无 | 其他方法 405 `Allow: GET, HEAD` | `application/json; charset=utf-8`（`{"status":"ok","version":"<版本>"}`） | 是 |
| 工作台静态 `/deck`、`/deck/`、`/deck/index.html`、`/deck/js/*`、`/deck/*.css` 等 | GET、HEAD | `public/` 静态文件 | 无 | 非 GET/HEAD 或文件不存在 → 404 | `text/html`、`text/javascript`、`text/css` 等（按扩展名） | 是（登录页） |
| 工作台 API `/deck/api/*` 与 `/api/*` | 按路由 | 管理 API | Cookie `cd_session`；auth 端点免会话 | 未登录 401 JSON；未知路由 404 JSON | `application/json; charset=utf-8` | 仅 `/api/auth/setup`、`login`、`logout`、`me` |
| 根静态 `/`、`/index.html`、`/js/*`、`/favicon.svg` 等 | GET、HEAD | `public/` 静态文件 | 无 | 404 | 按扩展名（`text/html`、`text/javascript`、`image/svg+xml` 等） | 是 |
| 代理规则 `.list` `/rules/proxy/<slug>.list?token=<token>` | GET、HEAD | 先 `rules` 聚合（`ruleType=proxy`），否则 `rules` 资源（`ruleType=proxy`） | 可选；query `token` / `x-access-token` / `x-token` | 404 `Not Found` | `text/plain; charset=utf-8` | 条件：对象无 `accessToken` |
| 代理规则 sing-box `/rules/proxy/<slug>.sing-box.json?token=<token>` | GET、HEAD | 同 `.list` | 同上 | 404 `Not Found` | `application/json; charset=utf-8` | 条件：对象无 `accessToken` |
| 代理规则 adguard `/rules/proxy/<slug>.adguard.txt?token=<token>` | GET、HEAD | 同 `.list` | 同上 | 404 `Not Found` | `text/plain; charset=utf-8` | 条件：对象无 `accessToken` |
| 替换规则 `/rules/replacerule/<slug>.json?token=<token>` | GET、HEAD | 先 `rules` 聚合（`ruleType=replace`），否则 `rules` 资源（`ruleType=replace`） | 可选；同上 | 404 `Not Found` | `application/json; charset=utf-8`（数组） | 条件：对象无 `accessToken` |
| 目录规则 `/rules/tocrule/<slug>.json?token=<token>` | GET、HEAD | 先 `rules` 聚合（`ruleType=toc`），否则 `rules` 资源（`ruleType=toc`） | 可选；同上 | 404 `Not Found` | `application/json; charset=utf-8`（数组） | 条件：对象无 `accessToken` |
| TVBox `/tvbox/<slug>.json`、`/tvbox/<slug>.json?format=single` | GET、HEAD | 先 `tvbox` 聚合，否则 `tvbox_json` 资源 | 可选；同上 | 404 `Not Found` | `application/json; charset=utf-8` | 条件：对象无 `accessToken` |
| 书源 `/booksource/<slug>.json?token=<token>` | GET、HEAD | 先 `book_source` 聚合，否则 `legado_book_source` 资源 | 可选；同上 | 404 `Not Found` | `application/json; charset=utf-8`（数组） | 条件：对象无 `accessToken` |
| OPML `/opml/<slug>.xml?token=<token>` | GET、HEAD | 仅 `opml` 资源（没有 OPML 聚合路由） | 可选；同上 | 404 `Not Found` | `application/xml; charset=utf-8` | 条件：对象无 `accessToken` |
| Raw `/raw/<slug>.txt?token=<token>` | GET、HEAD | 仅 `raw` 资源（没有 raw 聚合路由） | 可选；同上 | 404 `Not Found` | `text/plain; charset=utf-8` | 条件：对象无 `accessToken` |
| 订阅 YAML `/sub/<slug>.yaml?token=<token>` | GET、HEAD | `substore` 聚合，固定 `mihomo` 格式 | 可选；同上 | 404 `Not Found`；本机引擎缺失时 503 `All Subscriptions Disabled` | `text/yaml; charset=utf-8` | 条件：对象无 `accessToken`（实测无 token 的聚合通过鉴权后返回 503，而非 404） |
| 订阅多格式 `/sub/<slug>?token=<token>&target=<format>` | GET、HEAD | `substore` 聚合；`target` 选择格式，缺省 `mihomo` | 可选；同上 | 404；未知 `target` → 400 `Unsupported Format`；引擎缺失 → 503 | 按 `target`：`text/yaml`、`application/json`、`text/plain` 等 | 条件：对象无 `accessToken` |
| 整包 `/profile/<slug>.yaml?token=<token>` | GET、HEAD | `profile` 聚合 | 强制；query `token` / `x-access-token` / `x-token` | 无 token、错 token、停用、无 `accessToken` → 一律 404 | `text/yaml; charset=utf-8` | 否 |
| 家庭状态页 `/status/<slug>?token=<token>` | GET、HEAD | family status page | 强制；同上 | 无 token、错 token、停用、slug 不存在 → 一律 404 | `text/html; charset=utf-8`（CSP、`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex, nofollow`） | 否 |
| AI 网关 `/cc/<slug>`、`/cc/<slug>/v1/*` | GET、HEAD、POST、OPTIONS | `ai` 聚合 | 强制；`x-api-key` / `Authorization: Bearer` / `x-access-token` / query `token` 任一匹配 | 未知 slug、停用、无 `accessToken` → 404 JSON；密钥错误 → 401 JSON + `WWW-Authenticate: Bearer`；方法不符 → 405 + `Allow` | 信息/模型路由 `application/json; charset=utf-8`；转发路由透传上游 `Content-Type`（JSON 或 `text/event-stream`） | 否（OPTIONS 例外，统一 204） |
| MCP 内置 `/mcp` | GET、POST | 内置 `subdeck` endpoint | 强制；仅 `Authorization: Bearer` | 401；未知 `/mcp*` 路径 404；非 GET/POST 405 `Allow: GET, POST`；其他 endpoint 的 token 403 | GET `text/event-stream; charset=utf-8`；POST JSON-RPC | 否 |
| MCP 直连 `/mcp/s/<slug>` | GET、POST | 直连 MCP server endpoint | 强制；仅 `Authorization: Bearer` | 同上；endpoint 停用 → 403 `Endpoint disabled` | GET SSE；POST JSON-RPC | 否 |
| MCP 聚合 `/mcp/g/<slug>` | GET、POST | MCP 聚合 endpoint | 强制；仅 `Authorization: Bearer` | 同上；endpoint 停用 → 403 `Endpoint disabled` | GET SSE；POST JSON-RPC | 否 |
| 兜底（未知路径/未知公开 slug） | 任意 | 无 | 无 | `404 text/plain Not Found` | `text/plain; charset=utf-8` | 是（404 本身） |

### B1.3.1 规则路由的命中细节

- 聚合优先于同名资源：`<slug>` 同时存在 `rules` 聚合和资源时，先看聚合；聚合满足 `ruleType` 就直接返回，不会回退到资源。
- 聚合存在但 `ruleType` 不匹配（如 `/rules/proxy/<slug>.list` 命中一个 replace 聚合）时，才会继续按资源查找；资源 kind/ruleType 不匹配仍 404。
- 聚合存在但停用、缺少/错误 token 时直接 404，不会回退到同名资源。
- `/tvbox`、`/booksource` 同样“聚合优先”；聚合存在但停用/鉴权失败时 404，不回退资源。
- `/opml`、`/raw` 只查资源，没有聚合分支。

### B1.3.2 `/cc` 子路由清单

- `/cc`（裸路径）→ 404 JSON；`OPTIONS` → 204（鉴权前）。
- `/cc/<slug>` 或 `/cc/<slug>/` → 聚合信息，GET/HEAD 200，其他方法 405 `Allow: GET, HEAD`。
- GET/HEAD：`/v1/models`、`/v1/models/<model-id>`、`/v1/videos/<id>`、`/v1/videos/<id>/content`。
- POST：`/v1/embeddings`、`/v1/rerank`、`/v1/audio/speech`、`/v1/audio/transcriptions`、`/v1/images/generations`、`/v1/moderations`、`/v1/videos`、`/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`、`/v1/messages`、`/v1/messages/count_tokens`。
- 未知子路径 → 404 JSON；已识别子路径的方法不符 → 405 + 对应 `Allow`。

### B1.3.3 `/mcp` 判定顺序与错误码

1. 路径/endpoint 是否存在：不存在 → HTTP 404，JSON-RPC `-32004 endpoint_not_found`。
2. 方法是否 GET/POST：否 → HTTP 405，`Allow: GET, POST`，JSON-RPC `-32600 method_not_allowed`。
3. Bearer 认证：缺失/错误 → HTTP 401，`WWW-Authenticate: Bearer`，JSON-RPC `-32001 unauthorized`。
4. token 与 endpoint 绑定：不匹配 → HTTP 403，`-32003 token_endpoint_mismatch`。
5. endpoint 是否启用：停用 → HTTP 403，`-32003 endpoint_disabled`（内置 endpoint 为 `server_disabled`）。
6. POST 还要求 `Content-Type: application/json`，否则 415 `-32700 unsupported_media_type`；非法 JSON 返回 HTTP 200 + `-32700 parse_error`；JSON 数组返回 HTTP 400 + `-32600 invalid_request`；notification 返回 202。

## B1.4 需求清单之外的额外分支

- `/health` 探活、`/deck` 工作台静态、`/deck/api/*` 与 `/api/*` 管理 API、根 `public/` 静态兜底、最终 404 兜底。
- `/rules/proxy/<slug>.sing-box.json`、`/rules/proxy/<slug>.adguard.txt` 是独立于 `.list` 的真实路由。
- `/sub/<slug>.yaml` 与 `/sub/<slug>` 是两个独立分支：前者固定 mihomo，后者按 `target` 选择格式。
- `/tvbox/<slug>.json?format=single` 是 TVBox 聚合的本地合并分支；不带 `format=single` 时返回多仓索引 JSON（`urls` 数组，URL 由请求 Host 生成）。
- `/cc` 的裸路径、OPTIONS 预检、`/v1/models/<id>`、`/v1/videos/<id>`、`/v1/videos/<id>/content`、各类 POST 转发路由。
- `/mcp` 内置别名（endpoint id 0）与 `/mcp/s/<slug>`、`/mcp/g/<slug>` 三个入口。
- `/profile` 聚合保存/生成时会自动创建隐藏的 `substore` 订阅链接聚合（slug 由订阅名派生）；该隐藏聚合同样暴露 `/sub/<派生 slug>` 公开分支。本次创建 profile 时自动生成了 `p0test-sub` 并导致用户自定义 slug 冲突（409）。
- 公开内容还有 `ETag` / `If-None-Match` 304、`Last-Modified`、CORS `*`、`X-SubDeck-*` 元数据头等行为；这些不在“路径清单”里，但属于客户端可见契约。

## B1.5 本次未覆盖或未能验证的契约

- 本机没有 `sub-store.bundle.cjs`，`/sub` 的成功 200 路径无法实测；带正确 token 和不带 token 的 `substore` 聚合都返回 503 `All Subscriptions Disabled`。成功内容类型 `text/yaml; charset=utf-8` 来自 `AGGREGATE_FORMATS` 与 `sendAggregateContent`，需在有订阅引擎的环境补测。
- AI 网关的上游成功链路未实测（测试模型指向 `https://api.example.com`，没有真实上游密钥）；本次只验证了信息、模型列表、鉴权、404/405。转发路由的成功状态码、上游错误透传、流式 `text/event-stream` 需接真实上游补测。
- `/profile` 的 409 `No Usable Members`、订阅引擎的 502 `Format Unavailable` 未构造出来。
- 隐藏订阅链接聚合（`/sub/<派生 slug>`）的实际公开内容和 token 未逐条验证。
- 根静态兜底会匿名提供 `public/` 下所有实际存在的文件；本次只抽查 `/`、`/index.html`、`/js/app.js`、`/favicon.svg`。
- 本地实例没有 HTTPS、反向代理和限流；生产环境 Cookie 的 `Secure` 属性、`X-Forwarded-*`、访问日志 IP、公网 Host 生成的 TVBox 索引 URL 可能不同，需在生产回归中复核。

# 附录 B2：匿名状态码矩阵

> 采集方式：在隔离实例上逐条执行 `curl -sS -D <headers> -o <body> -w '%{http_code}\t%{content_type}'`；默认不带 Cookie、不带任何访问密钥。`<token>`、`<wrong>`、`<slug>` 为脱敏占位，本文不含任何真实密钥。HEAD 行只记录状态与响应头，正文由服务端抑制。3 条 MCP GET SSE 行使用 `--max-time 4`，curl 退出码 28（长连接主动截断），状态码与响应头均已拿到。

## A 组：探活、工作台、管理 API、根静态（22 行）

基础入口与工作台，含匿名与未登录 API 行为。

| # | 请求（显示路径已脱敏） | 鉴权 | 实测状态 | Content-Type | Allow / WWW-Authenticate | 响应摘要（前 90 字符） |
|---|---|---|---|---|---|---|
| A01 | `GET /health` | 匿名 | 200 | `application/json; charset=utf-8` | - | `{"status":"ok","version":"1.34.1"}` |
| A02 | `HEAD /health` | 匿名 | 200 | `application/json; charset=utf-8` | - | `(HEAD; body suppressed)` |
| A03 | `POST /health` | 匿名 | 405 | `text/plain; charset=utf-8` | Allow: GET, HEAD | `Method Not Allowed` |
| A04 | `GET /deck` | 匿名 | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN" data-theme="dark" data-theme-mode="auto"> <head>   <met…` |
| A05 | `GET /deck/` | 匿名 | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN" data-theme="dark" data-theme-mode="auto"> <head>   <met…` |
| A06 | `GET /deck/index.html` | 匿名 | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN" data-theme="dark" data-theme-mode="auto"> <head>   <met…` |
| A07 | `GET /deck/js/app.js` | 匿名 | 200 | `text/javascript; charset=utf-8` | - | `import { api } from './api.js'; import {   icon,   logoMark,   escapeHtml,   toast,   moun…` |
| A08 | `GET /deck/api/auth/me` | 匿名 | 200 | `application/json; charset=utf-8` | - | `{"authenticated":false,"initialized":true,"version":"1.34.1","icpNumber":"","policeNumber"…` |
| A09 | `GET /deck/api/resources` | 匿名 | 401 | `application/json; charset=utf-8` | - | `{"error":{"message":"请先登录","code":"unauthorized"}}` |
| A10 | `GET /deck/api/nope` | 匿名 | 404 | `application/json; charset=utf-8` | - | `{"error":{"message":"接口不存在"}}` |
| A11 | `POST /deck` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| A12 | `POST /deck/api/auth/login` | 匿名 | 401 | `application/json; charset=utf-8` | - | `{"error":{"message":"账号或密码错误"}}` |
| A13 | `GET /` | 匿名 | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN" data-theme="dark" data-theme-mode="auto"> <head>   <met…` |
| A14 | `GET /index.html` | 匿名 | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN" data-theme="dark" data-theme-mode="auto"> <head>   <met…` |
| A15 | `GET /js/app.js` | 匿名 | 200 | `text/javascript; charset=utf-8` | - | `import { api } from './api.js'; import {   icon,   logoMark,   escapeHtml,   toast,   moun…` |
| A16 | `GET /favicon.svg` | 匿名 | 200 | `image/svg+xml` | - | `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">   <defs>     <linearGradient …` |
| A17 | `GET /api/auth/me` | 匿名 | 200 | `application/json; charset=utf-8` | - | `{"authenticated":false,"initialized":true,"version":"1.34.1","icpNumber":"","policeNumber"…` |
| A18 | `POST /api/auth/login` | 匿名（用户名+密码） | 200 | `application/json; charset=utf-8` | - | `{"ok":true}` |
| A19 | `POST /api/auth/logout` | 匿名 | 200 | `application/json; charset=utf-8` | - | `{"ok":true}` |
| A20 | `GET /api/resources` | 匿名 | 401 | `application/json; charset=utf-8` | - | `{"error":{"message":"请先登录","code":"unauthorized"}}` |
| A21 | `GET /api/nope` | 匿名 | 404 | `application/json; charset=utf-8` | - | `{"error":{"message":"接口不存在"}}` |
| A22 | `POST /api/auth/setup` | 匿名 | 409 | `application/json; charset=utf-8` | - | `{"error":{"message":"服务已初始化，请直接登录"}}` |

## B 组：公开资源、规则与订阅（47 行）

规则、TVBox、书源、OPML、raw、订阅、整包、状态页；含 token 位置与错误 token。

| # | 请求（显示路径已脱敏） | 鉴权 | 实测状态 | Content-Type | Allow / WWW-Authenticate | 响应摘要（前 90 字符） |
|---|---|---|---|---|---|---|
| B01 | `GET /rules/proxy/p0test-proxy.list` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B02 | `GET /rules/proxy/p0test-proxy.list?token=<token>` | access-key（query token） | 200 | `text/plain; charset=utf-8` | - | `DOMAIN,p0test.example,REJECT DOMAIN-SUFFIX,p0test-suffix.example,PROXY` |
| B03 | `GET /rules/proxy/p0test-proxy.list` | access-key（x-access-token） | 200 | `text/plain; charset=utf-8` | - | `DOMAIN,p0test.example,REJECT DOMAIN-SUFFIX,p0test-suffix.example,PROXY` |
| B04 | `GET /rules/proxy/p0test-proxy.list` | access-key（x-token） | 200 | `text/plain; charset=utf-8` | - | `DOMAIN,p0test.example,REJECT DOMAIN-SUFFIX,p0test-suffix.example,PROXY` |
| B05 | `GET /rules/proxy/p0test-proxy.list?token=<wrong>` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B06 | `HEAD /rules/proxy/p0test-proxy.list?token=<token>` | access-key（query token） | 200 | `text/plain; charset=utf-8` | - | `(HEAD; body suppressed)` |
| B07 | `GET /rules/proxy/p0test-rules.list` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B08 | `GET /rules/proxy/p0test-rules.list?token=<token>` | access-key（query token） | 200 | `text/plain; charset=utf-8` | - | `# Sub-Deck 代理规则聚合 # 规则来源：p0test proxy rules # 规则数量：2 DOMAIN,p0test.example,REJ` |
| B09 | `GET /rules/proxy/p0test-rules.list` | access-key（x-access-token） | 200 | `text/plain; charset=utf-8` | - | `# Sub-Deck 代理规则聚合 # 规则来源：p0test proxy rules # 规则数量：2 DOMAIN,p0test.example,REJ` |
| B10 | `GET /rules/proxy/p0test-rules.list?token=<wrong>` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B11 | `GET /rules/proxy/p0test-rules.sing-box.json` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B12 | `GET /rules/proxy/p0test-rules.sing-box.json?token=<token>` | access-key（query token） | 200 | `application/json; charset=utf-8` | - | `{   "version": 1,   "rules": [     {       "domain": [         "p0test.example"       ]   …` |
| B13 | `GET /rules/proxy/p0test-proxy.sing-box.json?token=<token>` | access-key（query token） | 200 | `application/json; charset=utf-8` | - | `{   "version": 1,   "rules": [     {       "domain": [         "p0test.example"       ]   …` |
| B14 | `GET /rules/proxy/p0test-rules.adguard.txt?token=<token>` | access-key（query token） | 200 | `text/plain; charset=utf-8` | - | `! Sub-Deck AdGuard DNS filter ! 策略：REJECT ! 已转换 1 条 / 跳过 1 条 \|p0test.example^` |
| B15 | `GET /rules/proxy/p0test-proxy.adguard.txt?token=<token>` | access-key（query token） | 200 | `text/plain; charset=utf-8` | - | `! Sub-Deck AdGuard DNS filter ! 策略：REJECT ! 已转换 1 条 / 跳过 1 条 \|p0test.example^` |
| B16 | `GET /rules/replacerule/p0test-replace.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `[   {     "id": 1,     "name": "p0test replace",     "group": "",     "pattern": "p0test-a…` |
| B17 | `GET /rules/replacerule/p0test-replace-res.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `[   {     "id": 1,     "name": "p0test replace",     "group": "",     "pattern": "p0test-a…` |
| B18 | `GET /rules/tocrule/p0test-toc.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `[   {     "id": 1,     "name": "p0test toc",     "rule": "第\\S+章.*",     "volumeRule": "",…` |
| B19 | `GET /rules/tocrule/p0test-toc-res.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `[   {     "id": 1,     "name": "p0test toc",     "rule": "第\\S+章.*",     "volumeRule": "",…` |
| B20 | `GET /tvbox/p0test-tvbox.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `{"urls":[{"name":"p0test tvbox source","url":"http://127.0.0.1:34775/tvbox/p0test-tvbox-re…` |
| B21 | `GET /tvbox/p0test-tvbox.json?format=single` | 匿名 | 200 | `application/json; charset=utf-8` | - | `{"sites":[{"key":"p0test","name":"p0test site","type":3,"api":"https://p0test.example/api"…` |
| B22 | `GET /tvbox/p0test-tvbox-res.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `{"sites":[{"key":"p0test","name":"p0test site","type":3,"api":"https://p0test.example/api"…` |
| B23 | `GET /tvbox/p0test-nope.json` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B24 | `GET /booksource/p0test-books.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `[   {     "bookSourceUrl": "https://p0test.example",     "bookSourceName": "p0test book", …` |
| B25 | `GET /booksource/p0test-book-res.json` | 匿名 | 200 | `application/json; charset=utf-8` | - | `[   {     "bookSourceUrl": "https://p0test.example",     "bookSourceName": "p0test book", …` |
| B26 | `GET /opml/p0test-opml.xml` | 匿名 | 200 | `application/xml; charset=utf-8` | - | `<?xml version="1.0" encoding="UTF-8"?> <opml version="2.0">   <head>     <title>p0test opm…` |
| B27 | `GET /raw/p0test-raw.txt` | 匿名 | 200 | `text/plain; charset=utf-8` | - | `p0test raw payload` |
| B28 | `POST /raw/p0test-raw.txt` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B29 | `POST /rules/proxy/p0test-proxy.list` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B30 | `GET /sub/p0test-subagg.yaml` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B31 | `GET /sub/p0test-subagg.yaml?token=<wrong>` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B32 | `GET /sub/p0test-subagg.yaml?token=<token>` | access-key（query token） | 503 | `text/plain; charset=utf-8` | - | `All Subscriptions Disabled` |
| B33 | `GET /sub/p0test-subagg.yaml` | access-key（x-access-token） | 503 | `text/plain; charset=utf-8` | - | `All Subscriptions Disabled` |
| B34 | `GET /sub/p0test-subagg` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B35 | `GET /sub/p0test-subagg?token=<token>` | access-key（query token） | 503 | `text/plain; charset=utf-8` | - | `All Subscriptions Disabled` |
| B36 | `GET /sub/p0test-subagg?token=<token>&target=nope` | access-key（query token） | 400 | `text/plain; charset=utf-8` | - | `Unsupported Format` |
| B37 | `GET /profile/p0test-profile.yaml` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B38 | `GET /profile/p0test-profile.yaml?token=<wrong>` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B39 | `GET /profile/p0test-profile.yaml?token=<token>` | access-key（query token） | 200 | `text/yaml; charset=utf-8` | - | `# Sub-Deck 整包配置 # 名称：p0test profile # 由 Sub-Deck 自动生成，请勿手动修改  mixed-port` |
| B40 | `GET /profile/p0test-profile.yaml` | access-key（x-access-token） | 200 | `text/yaml; charset=utf-8` | - | `# Sub-Deck 整包配置 # 名称：p0test profile # 由 Sub-Deck 自动生成，请勿手动修改  mixed-port` |
| B41 | `POST /profile/p0test-profile.yaml` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B42 | `GET /status/p0test-status` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B43 | `GET /status/p0test-status?token=<wrong>` | access-key（query token） | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| B44 | `GET /status/p0test-status?token=<token>` | access-key（query token） | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN"> <head> <meta charset="utf-8"> <meta name="viewport" co…` |
| B45 | `GET /status/p0test-status` | access-key（x-access-token） | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN"> <head> <meta charset="utf-8"> <meta name="viewport" co…` |
| B46 | `GET /status/p0test-status` | access-key（x-token） | 200 | `text/html; charset=utf-8` | - | `<!doctype html> <html lang="zh-CN"> <head> <meta charset="utf-8"> <meta name="viewport" co…` |
| B47 | `POST /status/p0test-status` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |

## C 组：AI 网关 `/cc`（22 行）

信息、模型列表、鉴权失败、方法不符、未知路径与 OPTIONS。

| # | 请求（显示路径已脱敏） | 鉴权 | 实测状态 | Content-Type | Allow / WWW-Authenticate | 响应摘要（前 90 字符） |
|---|---|---|---|---|---|---|
| C01 | `GET /cc` | 匿名 | 404 | `application/json; charset=utf-8` | - | `{"type":"error","error":{"type":"not_found_error","message":"Not Found"}}` |
| C02 | `OPTIONS /cc` | 匿名 | 204 | `-` | - | `-` |
| C03 | `GET /cc/p0test-ai` | access-key（query token） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"type":"error","error":{"type":"authentication_error","message":"无效的网关访问密钥"}}` |
| C04 | `GET /cc/p0test-ai?token=<wrong>` | access-key（query token） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"type":"error","error":{"type":"authentication_error","message":"无效的网关访问密钥"}}` |
| C05 | `GET /cc/p0test-ai?token=<token>` | access-key（query token） | 200 | `application/json; charset=utf-8` | - | `{   "name": "p0test ai aggregate",   "slug": "p0test-ai",   "kind": "ai",   "scene": "chat…` |
| C06 | `GET /cc/p0test-ai` | access-key（x-api-key） | 200 | `application/json; charset=utf-8` | - | `{   "name": "p0test ai aggregate",   "slug": "p0test-ai",   "kind": "ai",   "scene": "chat…` |
| C07 | `GET /cc/p0test-ai` | access-key（Authorization: Bearer） | 200 | `application/json; charset=utf-8` | - | `{   "name": "p0test ai aggregate",   "slug": "p0test-ai",   "kind": "ai",   "scene": "chat…` |
| C08 | `GET /cc/p0test-ai` | access-key（x-access-token） | 200 | `application/json; charset=utf-8` | - | `{   "name": "p0test ai aggregate",   "slug": "p0test-ai",   "kind": "ai",   "scene": "chat…` |
| C09 | `HEAD /cc/p0test-ai?token=<token>` | access-key（query token） | 200 | `application/json; charset=utf-8` | - | `(HEAD; body suppressed)` |
| C10 | `POST /cc/p0test-ai?token=<token>` | access-key（query token） | 405 | `application/json; charset=utf-8` | Allow: GET, HEAD | `{"type":"error","error":{"type":"invalid_request_error","message":"Method Not Allowed"}}` |
| C11 | `POST /cc/p0test-ai` | access-key（query token） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"type":"error","error":{"type":"authentication_error","message":"无效的网关访问密钥"}}` |
| C12 | `GET /cc/p0test-ai/v1/models?token=<token>` | access-key（query token） | 200 | `application/json; charset=utf-8` | - | `{"object":"list","data":[{"type":"model","object":"model","id":"p0test-model","display_nam…` |
| C13 | `GET /cc/p0test-ai/v1/models` | access-key（query token） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"type":"error","error":{"type":"authentication_error","message":"无效的网关访问密钥"}}` |
| C14 | `POST /cc/p0test-ai/v1/models?token=<token>` | access-key（query token） | 405 | `application/json; charset=utf-8` | Allow: GET, HEAD | `{"type":"error","error":{"type":"invalid_request_error","message":"Method Not Allowed"}}` |
| C15 | `GET /cc/p0test-ai/v1/models/p0test-model?token=<token>` | access-key（query token） | 200 | `application/json; charset=utf-8` | - | `{"type":"model","object":"model","id":"p0test-model","display_name":"p0test ai model","cre…` |
| C16 | `GET /cc/p0test-ai/v1/models/missing-model?token=<token>` | access-key（query token） | 404 | `application/json; charset=utf-8` | - | `{"type":"error","error":{"type":"not_found_error","message":"模型不存在"}}` |
| C17 | `GET /cc/p0test-ai/v1/chat/completions?token=<token>` | access-key（query token） | 405 | `application/json; charset=utf-8` | Allow: POST, OPTIONS | `{"error":{"message":"Method Not Allowed","type":"invalid_request_error","param":null,"code…` |
| C18 | `POST /cc/p0test-ai/v1/chat/completions` | access-key（query token） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"error":{"message":"无效的网关访问密钥","type":"authentication_error","param":null,"code":null}}` |
| C19 | `POST /cc/p0test-ai/v1/messages?token=<wrong>` | access-key（query token） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"type":"error","error":{"type":"authentication_error","message":"无效的网关访问密钥"}}` |
| C20 | `GET /cc/p0test-nope?token=<token>` | access-key（query token） | 404 | `application/json; charset=utf-8` | - | `{"type":"error","error":{"type":"not_found_error","message":"Not Found"}}` |
| C21 | `OPTIONS /cc/p0test-ai/v1/messages` | 匿名 | 204 | `-` | - | `-` |
| C22 | `GET /cc/p0test-ai/nope?token=<token>` | access-key（query token） | 404 | `application/json; charset=utf-8` | - | `{"type":"error","error":{"type":"not_found_error","message":"Not Found"}}` |

## D 组：MCP 网关（22 行）

Bearer 认证、绑定错配、方法/content-type 校验、JSON-RPC 错误与通知。

| # | 请求（显示路径已脱敏） | 鉴权 | 实测状态 | Content-Type | Allow / WWW-Authenticate | 响应摘要（前 90 字符） |
|---|---|---|---|---|---|---|
| D01 | `GET /mcp` | Bearer（Authorization） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"jsonrpc":"2.0","error":{"code":-32001,"message":"Unauthorized","data":{"error_code":"una…` |
| D02 | `GET /mcp` | Bearer（Authorization） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"jsonrpc":"2.0","error":{"code":-32001,"message":"Unauthorized","data":{"error_code":"una…` |
| D03 | `GET /mcp?token=<token>` | Bearer（Authorization） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"jsonrpc":"2.0","error":{"code":-32001,"message":"Unauthorized","data":{"error_code":"una…` |
| D04 | `GET /mcp` | Bearer（Authorization） | 200 | `text/event-stream; charset=utf-8` | - | `event: endpoint data: /mcp（curl rc=28，长连接截断）` |
| D05 | `PUT /mcp` | Bearer（Authorization） | 405 | `application/json; charset=utf-8` | Allow: GET, POST | `{"jsonrpc":"2.0","error":{"code":-32600,"message":"Method Not Allowed","data":{"error_code…` |
| D06 | `POST /mcp` | Bearer（Authorization） | 200 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{…` |
| D07 | `POST /mcp` | Bearer（Authorization） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"jsonrpc":"2.0","error":{"code":-32001,"message":"Unauthorized","data":{"error_code":"una…` |
| D08 | `GET /mcp/s/p0test-mcp-server` | Bearer（Authorization） | 200 | `text/event-stream; charset=utf-8` | - | `event: endpoint data: /mcp/s/p0test-mcp-server（curl rc=28，长连接截断）` |
| D09 | `GET /mcp/s/p0test-mcp-server` | Bearer（Authorization） | 401 | `application/json; charset=utf-8` | WWW-Authenticate: Bearer | `{"jsonrpc":"2.0","error":{"code":-32001,"message":"Unauthorized","data":{"error_code":"una…` |
| D10 | `GET /mcp/s/p0test-mcp-server` | Bearer（Authorization） | 403 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32003,"message":"Token endpoint mismatch","data":{"error…` |
| D11 | `POST /mcp/s/p0test-mcp-server` | Bearer（Authorization） | 200 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{…` |
| D12 | `POST /mcp/s/p0test-mcp-server` | Bearer（Authorization） | 415 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32700,"message":"Unsupported Media Type","data":{"error_…` |
| D13 | `HEAD /mcp/s/p0test-mcp-server` | Bearer（Authorization） | 405 | `application/json; charset=utf-8` | Allow: GET, POST | `(HEAD; body suppressed)` |
| D14 | `GET /mcp/g/p0test-mcp-agg` | Bearer（Authorization） | 200 | `text/event-stream; charset=utf-8` | - | `event: endpoint data: /mcp/g/p0test-mcp-agg（curl rc=28，长连接截断）` |
| D15 | `GET /mcp/g/p0test-mcp-agg` | Bearer（Authorization） | 403 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32003,"message":"Token endpoint mismatch","data":{"error…` |
| D16 | `POST /mcp/g/p0test-mcp-agg` | Bearer（Authorization） | 200 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{…` |
| D17 | `GET /mcp/nope` | Bearer（Authorization） | 404 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32004,"message":"Endpoint not found","data":{"error_code…` |
| D18 | `GET /mcp/s/p0test-nope` | Bearer（Authorization） | 404 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32004,"message":"Endpoint not found","data":{"error_code…` |
| D19 | `GET /mcp/g/p0test-nope` | Bearer（Authorization） | 404 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32004,"message":"Endpoint not found","data":{"error_code…` |
| D20 | `POST /mcp` | Bearer（Authorization） | 200 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error","data":{"error_code":"pars…` |
| D21 | `POST /mcp` | Bearer（Authorization） | 400 | `application/json; charset=utf-8` | - | `{"jsonrpc":"2.0","error":{"code":-32600,"message":"Invalid Request","data":{"error_code":"…` |
| D22 | `POST /mcp` | Bearer（Authorization） | 202 | `-` | - | `-` |

## E 组：404 兜底（9 行）

未知路径与未知公开 slug。

| # | 请求（显示路径已脱敏） | 鉴权 | 实测状态 | Content-Type | Allow / WWW-Authenticate | 响应摘要（前 90 字符） |
|---|---|---|---|---|---|---|
| E01 | `GET /p0test-nope` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E02 | `GET /rules/proxy/p0test-nope.list` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E03 | `GET /sub/p0test-nope.yaml` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E04 | `GET /profile/p0test-nope.yaml` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E05 | `GET /status/p0test-nope` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E06 | `GET /tvbox/p0test-nope.json` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E07 | `GET /booksource/p0test-nope.json` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E08 | `GET /opml/p0test-nope.xml` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |
| E09 | `GET /raw/p0test-nope.txt` | 匿名 | 404 | `text/plain; charset=utf-8` | - | `Not Found` |

## F 组：补充探针（17 行，主矩阵之外）

| # | 探针 | 条件 | 实测结果 | 结论 |
|---|---|---|---|---|
| F01 | GET `/rules/proxy/p0test-rules-open.list` | 聚合无 `accessToken`，请求不带 token | `200 text/plain; charset=utf-8`，返回 `DOMAIN,p0test-open.example,REJECT` | 代理规则聚合在没有 accessToken 时可匿名 |
| F02 | GET `/rules/proxy/p0test-proxy-open.list` | 资源无 `accessToken`，请求不带 token | `200 text/plain; charset=utf-8` | 代理规则资源可匿名 |
| F03 | GET `/rules/proxy/p0test-rules-open.sing-box.json` | 同上 | `200 application/json; charset=utf-8` | sing-box 分支同样可选鉴权 |
| F04 | GET `/rules/proxy/p0test-proxy-open.adguard.txt` | 同上 | `200 text/plain; charset=utf-8` | adguard 分支同样可选鉴权 |
| F05 | GET `/sub/p0test-sub-open.yaml` | `substore` 聚合无 `accessToken`，请求不带 token | `503 text/plain`, `All Subscriptions Disabled` | 无 token 已通过鉴权，只因本机缺少订阅引擎而 503 |
| F06 | GET `/sub/p0test-sub-open` | 同上 | `503 text/plain`, `All Subscriptions Disabled` | 同上 |
| F07 | GET `/rules/proxy/p0test-rules-open.list` + `If-None-Match: <etag>` | 无 token，首次响应带 ETag | `304` | 公开内容支持 ETag 条件请求 |
| F08 | GET `/rules/proxy/p0test-proxy-open.list` | 资源 `enabled=false` 后恢复 | 停用 `404`；恢复后 `200` | 停用资源按 404 处理 |
| F09 | GET `/profile/p0test-profile.yaml?token=<token>` | profile 聚合 `enabled=false` 后恢复 | 停用 `404`；恢复后 `200` | 停用 profile 聚合按 404 处理 |
| F10 | GET `/status/p0test-status?token=<token>` | 状态页 `enabled=false` 后恢复 | 停用 `404`；恢复后 `200` | 停用状态页按 404 处理 |
| F11 | PUT `/mcp` | 无认证 | `405 application/json`，`Allow: GET, POST` | 方法检查先于认证 |
| F12 | POST `/mcp` | 无认证 | `401 application/json`，`WWW-Authenticate: Bearer` | 方法通过后才做认证 |
| F13 | GET `/mcp/nope` | 无认证 | `404 application/json`，`-32004 endpoint_not_found` | endpoint 存在性先于认证 |
| F14 | GET `/mcp/s/p0test-nope` | 无认证 | `404 application/json`，`-32004 endpoint_not_found` | 同上 |
| F15 | GET `/mcp/s/p0test-mcp-server` | server `enabled=false` 后恢复，正确 Bearer | 停用 `403 application/json`，`Endpoint disabled`；恢复后 `200 text/event-stream` | 停用 MCP endpoint 返回 403 |
| F16 | POST `/api/auth/login` | 正确用户名+密码，无会话 | `200 application/json`；`Set-Cookie: cd_session=<redacted>; HttpOnly; SameSite=Lax; Max-Age=604800; Path=/` | 会话 Cookie 属性 |
| F17 | GET `/mcp` | 内置 endpoint 的 token，正确 Bearer | `200 text/event-stream; charset=utf-8`，首事件 `event: endpoint` | 内置 `/mcp` 别名可用 |

## 关键命令与输出摘要

### 隔离实例

```bash
TMP=$(mktemp -d /tmp/p0-iso-XXXXXX)
cp /data/myProject/subdeck/data/backups/p0-2026-11-09T11-14-08-128Z/subdeck.db "$TMP/subdeck.db"
PORT=<free-port>
DATA_DIR="$TMP" PORT="$PORT" HOST=127.0.0.1 \
  ADMIN_PASSWORD=<本地随机测试口令> SUBSTORE_EMBEDDED=false \
  SUB_DECK_MCP_SCHEDULER=0 TRUST_PROXY=127.0.0.1 \
  node --no-warnings server.js
```

- 数据目录只使用 `/tmp/p0-iso-2cjpKJ`，数据库来自开发库只读快照的副本；未写 `/data/myProject/subdeck/data/subdeck.db`。
- 启动日志：`Sub-Deck v1.34.1 已启动`、`数据目录: /tmp/p0-iso-2cjpKJ`、`订阅引擎: 未启动（缺少 sub-store.bundle.cjs，可设置 SUBSTORE_BUNDLE_PATH）`。
- `curl -s http://127.0.0.1:<port>/health` → `{"status":"ok","version":"1.34.1"}`。
- 测试对象通过真实管理 API 创建，全部使用 `p0test-` 唯一前缀；覆盖 6 种资源 kind、6 种聚合 kind，另创建无 `accessToken` 的 open 代理规则资源/聚合与 open `substore` 聚合，以及 MCP server、MCP 聚合、内置 endpoint token、家庭状态页。

### 矩阵采集

```bash
curl -sS --connect-timeout 3 --max-time 15 \
  -D headers -o body -w '%{http_code}\t%{content_type}\t%{size_download}' \
  'http://127.0.0.1:<port>/rules/proxy/<slug>.list'
curl -sS --max-time 3 -D - -o /dev/null \
  -H 'Authorization: Bearer <mcp-token>' 'http://127.0.0.1:<port>/mcp'
curl -sS -o /dev/null -w '%{http_code}\n' -H 'If-None-Match: "<etag>"' \
  'http://127.0.0.1:<port>/rules/proxy/<slug>.list'
```

- 主矩阵：`wc -l matrix.tsv` → `122` 行；加补充探针 17 行，共 139 条实测结果。
- 全部请求状态分布：200×54、202×1、204×2、400×2、401×14、403×2、404×36、405×6、409×1、415×1、503×3。
- 矩阵中 `auth=none` 的 50 条（不带 Cookie；其中 A18 为正确用户名+密码）：200×25、204×2、401×3、404×18、405×1、409×1。
- 带凭据/密钥72 条：200×29、202×1、400×2、401×11、403×2、404×18、405×5、415×1、503×3。
- 匿名 200（24 条，不含“用户名+密码”登录）：`/health`（GET/HEAD）、`/deck` 系列（3 个 HTML 路径 + `/deck/js/app.js`）、根静态（`/`、`/index.html`、`/js/app.js`、`/favicon.svg`）、`/deck/api/auth/me`、`/api/auth/me`、`/api/auth/logout`（POST）、替换规则聚合/资源、目录规则聚合/资源、TVBox 聚合（多仓与 `?format=single`）/资源、书源聚合/资源、OPML 资源、raw 资源。
- 匿名 404：所有 token 缺失/错误的公开内容入口（`/rules/proxy/*.list`、`sing-box`、`adguard`、`/sub/*`、`/profile/*`、`/status/*`）、带 token 的规则聚合、未知 slug；匿名 401：管理 API 业务路由、`/cc/<slug>`、`/mcp`（GET/POST）；匿名 405：`/health` 非 GET/HEAD、`/mcp` PUT；匿名 409：`/api/auth/setup` 已初始化。
- `/sub` 正确 token / `x-access-token` 均返回 503 `All Subscriptions Disabled`，原因见启动日志“订阅引擎尚未启动”；这是本机缺少 bundle，不是鉴权失败。

### 清理证据（实例已停止，临时数据目录已删除）

```text
kill 4029949; timeout 8s tail --pid=4029949 -f /dev/null
ss -ltnp | grep :34775              → (no listener)
ps -p 4029949 -o pid,cmd            → (process gone)
rm -rf /tmp/p0-iso-2cjpKJ
ls -ld /tmp/p0-iso-2cjpKJ           → No such file or directory
ps -eo pid,cmd | grep node.*server.js | grep -v grep → (no node server.js process)
```

- 隔离实例的 `server.js` 进程与 34775 端口监听均已消失；`/tmp/p0-iso-2cjpKJ`（含 `subdeck.db` 副本、`secret.key`、WAL/SHM）已删除。
- 测试口径：临时 `ADMIN_PASSWORD` 与 MCP/聚合/状态页 token 仅存在于 `/tmp` 下的 600 权限临时文件，未写入本文；生成结束后已清理口令与 token 临时文件。

---

# 附录 C1：数据库表

## 口径与复核

- 只读快照：`/data/myProject/subdeck/data/backups/p0-2026-11-09T11-14-08-128Z/subdeck.db`（`readOnly: true`，未写入；快照后 `sha256=a531ca58…6200`，与 `SHA256SUMS` 一致；`PRAGMA integrity_check=ok`，`PRAGMA foreign_key_check` 0 条）。
- 表名与行数以快照 `sqlite_master` 为准，排除 `sqlite_*`。
- 共 **35 张表**（`settings` 2 行，其余 34 张均 0 行；与 `manifest.json` 的 `table_count=35`、`table_row_counts` 一致）。
- `src/db.js` 中 `CREATE TABLE` 计数为 **35**：

```bash
grep -c "CREATE TABLE" src/db.js
# 35
node -e "const fs=require('fs');const src=fs.readFileSync('src/db.js','utf8').split('\n');const re=/CREATE TABLE IF NOT EXISTS\s+([a-z0-9_]+)/;src.forEach((l,i)=>{const m=l.match(re);if(m)console.log((i+1)+'\t'+m[1]);});"
# 输出 35 行，表名与快照 sqlite_master 完全一致
```

- 建表语句分布在两处：主 `db.exec`（`src/db.js:46-620`）与 MCP 建表函数 `createMcpSchema()`（`src/db.js:641-751`）。MCP 9 张表由 `migrateMcpSchema()` 按 `settings.mcp_schema_version` 一次性重建，见 `src/db.js:773-818`。
- 注意：`CREATE TABLE` 不是完整列集，`src/db.js:822-940` 的 `ensureColumn()` 会幂等补列（如 `resources.ai_key`、`access_logs.model`、`ai_usage_counters.characters`）。已用脚本把 `CREATE TABLE` + 全部 `ensureColumn` 与快照 `PRAGMA table_info` 逐列比对：35/35 表匹配，0 列差异。

## 表清单

| 表名 | `src/db.js` 建表行 | 主键（`PRAGMA table_info pk`） | 唯一约束（`PRAGMA index_list/index_info`） | 外键（`PRAGMA foreign_key_list`） | 开发库行数 |
|---|---|---|---|---|---|
| `access_logs` | 574 | `id` | — | — | 0 |
| `aggregate_tvbox_cache` | 214 | `aggregate_id` | — | `aggregate_id` → `aggregates.id`，ON DELETE CASCADE | 0 |
| `aggregate_versions` | 126 | `id` | `aggregate_id`+`version_no`（UNIQUE） | `aggregate_id` → `aggregates.id`，ON DELETE CASCADE | 0 |
| `aggregates` | 103 | `id` | `slug`（UNIQUE） | — | 0 |
| `ai_upstream_keys` | 154 | `id` | — | `resource_id` → `resources.id`，ON DELETE CASCADE | 0 |
| `ai_usage_counters` | 180 | `scope_type` + `scope_id` + `period_type` + `period_key` | `scope_type`+`scope_id`+`period_type`+`period_key`（主键自动索引） | — | 0 |
| `audit_logs` | 599 | `id` | — | — | 0 |
| `book_source_check_runs` | 324 | `run_id` | `run_id`（主键自动索引） | — | 0 |
| `book_source_checks` | 288 | `id` | — | — | 0 |
| `family_service_checks` | 555 | `id` | — | `service_id` → `family_services.id`，ON DELETE CASCADE | 0 |
| `family_services` | 539 | `id` | — | — | 0 |
| `holiday_cache` | 498 | `year` | — | — | 0 |
| `holiday_fetch_state` | 519 | `source` + `year` | `source`+`year`（主键自动索引） | — | 0 |
| `mcp_aggregation_servers` | 722 | `id` | `aggregation_id`+`slug`（UNIQUE） | `aggregation_id` → `mcp_aggregations.id`，ON DELETE CASCADE | 0 |
| `mcp_aggregation_tools` | 743 | `aggregation_id` + `server_id` + `tool_name` | `aggregation_id`+`server_id`+`tool_name`（主键自动索引） | — | 0 |
| `mcp_aggregations` | 712 | `id` | `slug`（UNIQUE） | — | 0 |
| `mcp_profile_tools` | 674 | `profile_key` + `tool_name` | `profile_key`+`tool_name`（主键自动索引） | — | 0 |
| `mcp_profiles` | 664 | `id` | `key`（UNIQUE） | — | 0 |
| `mcp_servers` | 643 | `id` | `slug`（UNIQUE） | — | 0 |
| `mcp_tokens` | 690 | `id` | `token_hash`（UNIQUE） | — | 0 |
| `mcp_tool_cache` | 751 | `server_kind` + `server_id` | `server_kind`+`server_id`（主键自动索引） | — | 0 |
| `mcp_tool_prefs` | 682 | `server_id` + `tool_name` | `server_id`+`tool_name`（主键自动索引） | — | 0 |
| `notification_channels` | 447 | `id` | `name`（UNIQUE） | — | 0 |
| `notification_deliveries` | 465 | `id` | — | — | 0 |
| `notification_event_state` | 481 | `event_type` + `event_key` | `event_type`+`event_key`（主键自动索引） | — | 0 |
| `resource_versions` | 78 | `id` | `resource_id`+`version_no`（UNIQUE） | `resource_id` → `resources.id`，ON DELETE CASCADE | 0 |
| `resources` | 53 | `id` | `slug`（UNIQUE） | — | 0 |
| `settings` | 48 | `key` | `key`（主键自动索引） | — | 2 |
| `subscription_access_tokens` | 239 | `name` | `name`（主键自动索引） | — | 0 |
| `subscription_checks` | 255 | `id` | — | — | 0 |
| `subscription_states` | 227 | `name` | `name`（主键自动索引） | — | 0 |
| `tvbox_cache` | 205 | `resource_id` | — | `resource_id` → `resources.id`，ON DELETE CASCADE | 0 |
| `tvbox_check_runs` | 392 | `run_id` | `run_id`（主键自动索引） | — | 0 |
| `tvbox_checks` | 356 | `id` | — | — | 0 |
| `tvbox_live_channels` | 425 | `id` | — | — | 0 |

## 结构摘要

- 外键共 7 张表：`aggregate_tvbox_cache`、`aggregate_versions`、`ai_upstream_keys`、`family_service_checks`、`mcp_aggregation_servers`、`resource_versions`、`tvbox_cache`；全部 `ON DELETE CASCADE`、`ON UPDATE NO ACTION`。连接初始化执行 `PRAGMA foreign_keys = ON`（`src/db.js:40-43`）。
- 显式唯一键除各表主键外集中在：`resources.slug`、`aggregates.slug`、`mcp_servers.slug`、`mcp_aggregations.slug`、`mcp_aggregation_servers(aggregation_id, slug)`、`mcp_tokens.token_hash`、`notification_channels.name`、`resource_versions(resource_id, version_no)`、`aggregate_versions(aggregate_id, version_no)`、`mcp_profiles.key`。
- `settings` 仅 2 行，键名：`ai_holiday_overrides`（空值）、`mcp_schema_version`（非空；值不在此披露）。**没有** `family_status_page_*`、`ai_api_key`、`password_hash` 等设置键。
- 快照目录没有 `data/secret.key`（`manifest.json` 的 `secretKey=null`、`skipped_absent` 含 `secretKey`）。当前库内密文字段全为空，不影响本次盘点；但后续含密文备份必须同时备份 `secret.key`，否则密文不可恢复。

## 复核命令与输出摘要

```bash
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('<snapshot>',{readOnly:true});console.log(db.prepare(\"SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'\").get());"
# { c: 35 }
node -e "...PRAGMA table_info / index_list / index_info / foreign_key_list / COUNT(*)..."
# 逐表输出见上表；settings 行数 2，其余 0
sha256sum <snapshot>
# a531ca585dfa8862f486ab687c9705dd0154b77b06a520049ecab049bc406200  subdeck.db（与 SHA256SUMS 一致）
```

# 附录 C2：slug 字段

## 总表

| 字段 | 存储/键 | 生成与校验实现 | 字符集与长度 | 中文回退 | 冲突后缀 | 命名空间 |
|---|---|---|---|---|---|---|
| `resources.slug` | 列，`TEXT NOT NULL UNIQUE`，`src/db.js:55` | 用户提交；`normalizeResourceInput` 校验（`src/resources.js:1263`、`1284`）；AI 创建兜底 `uniqueSlug`（`src/ai.js:303-306`、`src/ai-tools.js:1674-1676`） | `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`（`src/resources.js:456-460`），1–64 位；允许大写、点、下划线、短横线，首字符字母/数字 | 普通 API 不接受中文（400）；AI 生成非法时用 `ai-<base36 时间戳>` | `-2`…`-999`；超限 `config-<base36 时间戳>`（`src/resources.js:1726-1738`） | `resources` 表内唯一；与 `aggregates` 按 URL 前缀部分互斥（见下） |
| `aggregates.slug` | 列，`TEXT NOT NULL UNIQUE`，`src/db.js:105` | 用户提交；`normalizeAggregateInput` 校验（`src/aggregates.js:674`、`690`）；隐藏单订阅链接自动生成（`src/profile.js:675-738`、`server.js:1952-1982`） | 同上 `SLUG_RE`（`src/aggregates.js:20` 引用），1–64 位；允许大写/点/下划线/短横线 | 普通 API 不接受中文；隐藏订阅链接把中文转为 `-` 后为空：`sub-<sha1 12>`（profile 路径）或 `agg-<随机 base36 6>`（server 路径） | `-2`…`-999`；超限 `sub-<sha1 12>`（profile）或 `agg-<base36 时间戳>`（server） | `aggregates` 表内唯一（含 hidden 链接）；与 `resources` 按 URL 前缀部分互斥 |
| `mcp_servers.slug` | 列，`TEXT NOT NULL UNIQUE`，`src/db.js:646` | 显式提交 `assertMcpSlug` + `resourceSlugExists`（`src/mcp.js:670-678`）；自动 `uniqueSlug(name, resourceSlugExists)`（`src/mcp.js:96-106`） | `^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$`（`src/mcp.js:26`），1–40 位；仅小写字母/数字/短横线，首尾必须字母或数字；保留值 `subdeck` | 自动生成 `mcpSlugify` 非 `[a-z0-9]` 全转 `-`，为空回退 `mcp`（`src/mcp.js:67-74`）；显式中文 400 | `-2`…`-999`（`src/mcp.js:96-106`） | `mcp_servers` 表内全局唯一；与 `mcp_aggregations` 独立（路由 `/mcp/s/<slug>` vs `/mcp/g/<slug>`） |
| `mcp_aggregations.slug` | 列，`TEXT NOT NULL UNIQUE`，`src/db.js:715` | 显式 `assertMcpSlug` + `aggregationSlugExists`（`src/mcp.js:804-810`）；自动 `uniqueSlug(name, aggregationSlugExists)`（`src/mcp.js:945-946`） | 同上，1–40 位；保留 `subdeck` | 自动回退 `mcp`；显式中文 400 | `-2`…`-999` | `mcp_aggregations` 表内全局唯一；与 server 层独立 |
| `mcp_aggregation_servers.slug` | 列，`unique(aggregation_id, slug)`，`src/db.js:722-745` | 显式 `assertMcpSlug` + `memberSlugExists(aggregation.id)`（`src/mcp.js:1013-1020`）；自动 `uniqueSlug(name, memberSlugExists)` | 同上，1–40 位；保留 `subdeck` | 自动回退 `mcp`；显式中文 400 | `-2`…`-999` | **仅所属聚合内唯一**；跨聚合可重复；工具名固定 `<成员slug>__<工具名>`（`src/mcp.js:1327`） |
| `settings.family_status_page_slug` | 设置键，非列（`src/family.js:44`） | `updateFamilyStatusPage` 写入（`src/family.js:742-762`）；`statusPageSlug` 校验（`src/family.js:709-716`） | `src/family.js:47` 同款 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`，1–64 位；允许大写/点/下划线/短横线 | 无自动 slugify；显式非法中文 400。启用且 slug 为空时回退默认 `family`（`src/family.js:46`、`748`） | 无冲突后缀（单例状态页） | 独立命名空间；路由 `/status/<slug>`（`server.js:5407`），不与资源/聚合做跨表检查 |

## 关键实现说明

- `resources.slug` / `aggregates.slug` **不是自动从名称生成**：普通创建/更新接口要求客户端提交合法 slug，非法直接 400。自动生成只出现在 AI 创建资源（`ai-<时间戳>`）和隐藏单订阅链接（`sub-…` / `agg-…`）。
- `resources` 与 `aggregates` 共用同一个 64 位正则，但**不是完全共享命名空间**：`server.js` 只在 URL 前缀会互相遮蔽时拒绝同名：
  - `rules` 聚合 ↔ `rules` 资源且 `ruleType` 相同（`proxy`/`replace`/`toc`）；
  - `tvbox` 聚合 ↔ `tvbox_json` 资源；
  - `book_source` 聚合 ↔ `legado_book_source` 资源。
  - 其他组合（如 `raw` 资源与 `substore` 聚合）可以同名，因为公开路径前缀不同。实现：`aggregateConflictsWithResource`（`server.js:623-636`）、`assertAggregateSlugAvailable`（`638-647`）、`assertResourceSlugAvailable`（`649-657`）。
- 隐藏单订阅链接落在 `aggregates` 表（`kind='substore'`、`hidden=1`），因此与普通聚合共享唯一约束；两条自动生成实现并存：`src/profile.js:675-738` 与 `server.js:1952-1982`。前者后缀回退 `sub-<sha1>`，后者回退 `agg-<随机/时间戳>`，两侧边界不完全一致。
- MCP 三层命名空间：资源层 `mcp_servers.slug` 全局唯一；聚合层 `mcp_aggregations.slug` 全局唯一；成员层仅在 `aggregation_id` 内唯一。内置虚拟资源 `subdeck`（id=0，不落 `mcp_servers`，`src/mcp-server.js:492`）通过保留 slug 防止被外部资源占用。
- MCP `uniqueSlug` 在 `-2`…`-999` 全部冲突后没有最终哈希回退，循环结束会返回最后一个候选，依赖数据库唯一约束兜底（`src/mcp.js:96-106`）。属于极端边界，但契约上不是“必定唯一”。
- 家庭状态页 slug 只影响 `/status/<slug>`，不做跨表冲突检查；默认值 `family` 是固定常量，不是从家庭服务名生成。

## 开发库现有值统计（只输出计数，不输出任何 slug 原文）

```bash
# 快照 readOnly；resources/aggregates/mcp_* 均为 0 行
SELECT COUNT(*), SUM(slug IS NULL), SUM(slug=''), MIN(LENGTH(slug)), MAX(LENGTH(slug)),
       SUM(slug GLOB '*[A-Z]*'), SUM(slug LIKE '%\_%' ESCAPE '\'), COUNT(DISTINCT slug)
FROM <table>;
```

| 字段 | 行数 | NULL | 空串 | 长度 min/max | 含大写 | 含下划线 | 去重数 |
|---|---:|---:|---:|---|---:|---:|---:|
| `resources.slug` | 0 | 0 | 0 | 无 | 0 | 0 | 0 |
| `aggregates.slug` | 0 | 0 | 0 | 无 | 0 | 0 | 0 |
| `mcp_servers.slug` | 0 | 0 | 0 | 无 | 0 | 0 | 0 |
| `mcp_aggregations.slug` | 0 | 0 | 0 | 无 | 0 | 0 | 0 |
| `mcp_aggregation_servers.slug` | 0 | 0 | 0 | 无 | 0 | 0 | 0 |
| `settings.family_status_page_slug` | 0（键不存在） | — | — | — | — | — | — |

- 开发库 `resources`、`aggregates`、全部 `mcp_*` 表均为 **0 行**，因此不存在可输出的 slug；长度分布为空集，未做任何伪造样本。
- 没有可反推内容；上表只含计数。

## 风险/未覆盖点

- 资源与聚合的“部分共享命名空间”依赖 `server.js` 的 kind 配对检查，不在数据库层约束；新增公开路由/kind 时必须同步扩展 `aggregateConflictsWithResource`，否则可能出现同名遮蔽。
- 两条隐藏订阅链接自动生成实现（`profile.js` 与 `server.js`）字符集相同但截断/回退策略不同（56 vs 64、`sub-sha1` vs `agg-随机`），后续重构应收敛为一个函数。
- MCP `uniqueSlug` 缺少 999 次冲突后的最终唯一回退，属于契约缺口。
- 家庭状态页 slug 无跨表冲突检查；当前 `/status/` 前缀独立，风险低，但未来若新增 `/status` 之外的公开入口需重新评估。

# 附录 D：访问密钥/Token 字段

## 总表

| 存储位置 | 用途 | 当前是否强制 | 独立启用开关 | 存储/掩码/比较方式 | 代码位置 |
|---|---|---|---|---|---|
| `resources.access_token`（`TEXT`，可空） | 资源公开链接鉴权 | 可选；非空才校验。`ai_model` 资源强制清空该字段 | 无独立开关；随 `resources.enabled` | 明文存储；管理端 API 返回明文；公开请求 `query.token` / `x-access-token` / `x-token`，`safeEqual`（timingSafeEqual）比较 | `src/db.js:63`、`src/resources.js:1310`、`1330`、`1343`；公开校验 `server.js:5637-5642`；`src/crypto.js:107-114` |
| `aggregates.access_token`（`TEXT`，可空） | 订阅/规则/TVBox/书源/AI 聚合公开链接鉴权 | 普通聚合可选；`kind=profile` 与 `kind=ai` **强制**；缺失时自动生成 randomToken(24) | 无独立开关；随 `aggregates.enabled` | 明文存储；管理端 `serializeAggregate` 展开后返回明文；公开请求 `safeEqual`；AI 网关接受 `x-api-key` / `Bearer` / `x-access-token` / `query.token` | `src/db.js:111`；`src/aggregates.js:679`、`694`、`966-969`、`1053-1060`；校验 `server.js:4297-4308`、`4369-4378`、`4847-4865`；`src/ai-gateway.js:926-940` |
| `subscription_access_tokens.secret_encrypted`（`TEXT NOT NULL`） | 代理订阅独立链接 token | 可选；未设置则隐藏 `/sub` 链接不校验 token | 无独立开关；随隐藏聚合的 `enabled` | **AES-256-GCM**（`encryptSecret`/`decryptSecret`，密钥 `DATA_DIR/secret.key`）；读取接口只回 `hasAccessToken` + `maskSecret`；为保证公开鉴权，保存时同步镜像到隐藏聚合的 `aggregates.access_token`（明文） | 表 `src/db.js:239-243`；`getSubscriptionAccessToken` `src/db.js:1485-1499`；`setSubscriptionAccessToken` `1501-1515`；`resolveSubscriptionAccessToken` `src/substore.js:332-357`；镜像 `src/substore.js:375-395`、`src/profile.js:708-734` |
| `mcp_tokens.token_hash` / `token_prefix` | MCP 网关 Bearer Token | **强制**：所有 `/mcp`、`/mcp/s/<slug>`、`/mcp/g/<slug>` 请求必须带 Bearer Token 且匹配端点 | `enabled` 列、`revoked_at`、`expires_at`、`rate_limit`；端点自身 `enabled` 另行校验 | 只存 SHA-256 hex 哈希 + 前 12 位前缀；明文只在创建/轮换响应返回一次；比较为 SQL 精确哈希查找 + 前缀复核；仅接受 `Authorization: Bearer` | 表 `src/db.js:690-707`；`hashToken` `src/mcp-tokens.js:27-29`；`generateToken` `31-36`；`createMcpToken` `162-208`；`rotateMcpToken` `211-232`；`authenticateMcpRequest` `255-270`；网关调用 `src/mcp-gateway.js:981-1010` |
| `settings.family_status_page_token_cipher`（设置键） | 家庭状态页 `/status/<slug>?token=` 鉴权 | 状态页启用时**强制**（`enabled && slug && hasToken` 才放行）；启用/轮换时自动生成 randomToken(24) | `family_status_page_enabled` 设置键；token 可轮换/清除 | **AES-256-GCM**；配置接口只返回 `hasToken` + `maskSecret`；比较时解密后 `safeEqual(expected, provided)`，slug 也用 `safeEqual` | `src/family.js:43-46`、`718-762`、`801-812`；公开路由 `server.js:5374-5395` |
| `notification_channels.config_encrypted`（`TEXT NOT NULL`） | 通知渠道密钥：飞书 Webhook URL token、PushPlus token、Webhook `headerValue`/`signingSecret`、ntfy token、Bark key、Gotify token | 按渠道类型在保存时校验必填；运行时只使用 `enabled=1` 的渠道 | 无独立密钥开关；随渠道 `enabled` | 整个配置 JSON **AES-256-GCM**；接口只回 `targetMask`/`has*` 布尔/键名；Webhook 签名用 `HMAC-SHA256(signingSecret)` | 表 `src/db.js:447-458`；`parseConfig` `src/notifications.js:111-122`；`maskChannelTarget` `150-153`；`publicChannel` `188-255`；校验/保存 `src/notifications.js:511-799`；HMAC `1338-1344` |
| `resources.ai_key`（`TEXT`，默认空串） | AI 模型默认上游 API Key | `ai_auth != 'none'` 时必需（新建/连接测试）；`none` 时可为空 | `resources.ai_auth`（`auto`/`none`）+ `resources.ai_key_strategy`（`rotate`/`first`）+ `resources.enabled` | **AES-256-GCM** 密文；管理端只回 `hasKey` 布尔；网关解密后使用，不返回明文 | 列迁移 `src/db.js:853`；读取 `src/db.js:1680`；写入 `server.js:776`、`840-842`；解密 `src/ai-gateway.js:966-979`；auth 归一 `src/ai-protocol.js:474-493`；`none` 规则 `src/resources.js:1206-1216` |
| `ai_upstream_keys.key_cipher` / `key_prefix` / `enabled` | AI 上游额外 key 池 | 可选；有启用额外 key 时参与轮换/故障转移；无额外 key 时走默认 `resources.ai_key` | 每行 `enabled`；另有 `weight`、`cooldown_until`、`failure_count`；策略 `rotate`/`first` | `key_cipher` **AES-256-GCM**；`key_prefix` 仅 `maskSecret`（>8 位显示前 4…后 4，≤8 显示 `****`）；列表只回掩码；最多 10 个 key，单请求最多尝试 3 个 | 表 `src/db.js:154-172`；`createUpstreamKey` `src/ai-upstream-keys.js:159-189`；`updateUpstreamKey` `194-240`；`hasEnabledExtraKeys` `249-253`；`keyEntries`/`selectUpstreamKeys` `255-337` |
| `settings.ai_api_key`（设置键） | 工作台 AI 助手上游 API Key | 可选；未配置时 AI 助手不可用 | 无独立开关 | **AES-256-GCM**；设置页只回 `aiApiKeySet` + `aiApiKeyMask` | `src/settings.js:263-279`、`395-397` |
| `mcp_servers.config_cipher` / `mcp_aggregation_servers.config_cipher` | MCP 上游配置（command/args/url/env/headers 值） | 按传输类型校验；运行时随 `enabled`/`direct_enabled` | 资源 `enabled`、`direct_enabled`；成员 `enabled` | 整个配置 **AES-256-GCM**；管理端只回 `envKeys`/`headerKeys` 与计数，不回值 | 表 `src/db.js:643-661`、`722-741`；`decodeMcpConfig` `src/mcp.js:127-168`；创建/更新 `src/mcp.js:668-730`、`1007-1070`；序列化 `194-238`、`851-870` |
| `family_services.url_cipher`（`TEXT NOT NULL`） | 家庭服务探测 URL（可能含内嵌凭据） | URL 必填；探测只读 GET，不发送 Cookie/Authorization/自定义头 | 服务 `enabled`；`allow_private` 控制内网访问 | **AES-256-GCM**；列表只回 `url_host`（host:port），不回完整 URL | 表 `src/db.js:539-550`；创建/更新 `src/family.js:292-345`；解密 `src/family.js:280` |
| `resource_versions.payload_encrypted`（`TEXT NOT NULL`） | 资源版本历史快照 | 可选（有版本记录时必填） | 无 | **AES-256-GCM** 整体加密；payload 按设计不含 `ai_key`/`accessToken`/`sourceUrl`（`buildVersionPayload`），但非 AI 资源的 `content` 可能含上游 token/header，存储前不做逐字段脱敏；展示/diff 时对 `header/token/apiKey/password` 等键和 URL query 参数脱敏；接口只回摘要/diff | 表 `src/db.js:78-93`；`buildVersionPayload` `src/versions.js:183-196`；加密写入 `1036-1045`；解密读取 `990`；展示脱敏 `397-430`、`591-625` |
| `settings.password_hash` / `admin_username`（设置键） | 管理员登录凭据 | 登录必需；快照中不存在（未初始化或未写入） | 无 | 密码 `scrypt$salt$hash` + `timingSafeEqual`；用户名明文设置 | `src/auth.js:45-59`、`120-152`；`src/crypto.js:48-70` |

## 关键规则说明

- **资源/聚合 token 是明文存储**：`resources.access_token`、`aggregates.access_token` 直接落 TEXT 列，管理端已登录 API（`serializeResource` / `serializeAggregate`）会把明文带出；公开接口只做 `safeEqual` 比较，不落日志查询串（`access_logs` 不记录 query）。这与订阅 token 的“加密表 + 明文镜像”模型不同。
- **订阅 token 双写**：`subscription_access_tokens.secret_encrypted` 是权威加密副本；隐藏聚合的 `aggregates.access_token` 是公开鉴权用的明文镜像（`src/substore.js:375-395`、`src/profile.js:708-734`）。删除/轮换时需同时处理两处，否则可能残留旧 token。
- **AI `auth: none`**：只接受精确小写 `none`；其他旧值（`x-api-key`/`bearer`/空/未知）统一归一为 `auto`（`src/ai-protocol.js:481-493`）。`none` 时网关不发送任何鉴权头（`src/ai-gateway.js:985-1000`、`1312-1330`），且不参与默认 key / 额外 key 池（`resources.js:1206-1216`、`ai-gateway.js:966-969`）。注意：切换到 `none` 不会自动删除已保存的 `ai_key`，需要显式 `clearKey`；TTS 部分 provider 明确不支持 `auth=none`（`src/ai-gateway.js:4481-4482`）。
- **MCP token 比较**：先按 `token_hash` 精确查行，再检查 `enabled`/`revoked_at`/`expires_at`，最后复核前 12 位前缀；前缀比较是普通字符串比较，但哈希查找已完成认证，前缀仅作防御性复核。
- **通知渠道**：密钥不是独立列，全部在 `config_encrypted` JSON 内；不同类型必填项不同（飞书 Webhook 必须有 hook token，Gotify token 必填，PushPlus token 必填等），保存时校验，运行时只使用启用的渠道。Webhook `signingSecret` 用于出站 HMAC-SHA256 签名。
- **管理员口令**：`scrypt` 哈希 + `timingSafeEqual`；快照无 `password_hash` 键，说明该开发库尚未初始化管理员或凭据未写入此快照。

## 开发库现有值统计（只计数，不输出任何值）

```bash
# 快照 readOnly；逐表 COUNT + 密文列是否为空，不 SELECT 任何密文/明文值
SELECT COUNT(*), SUM(access_token IS NULL OR access_token='') FROM resources;
SELECT COUNT(*), SUM(access_token IS NULL OR access_token='') FROM aggregates;
SELECT COUNT(*), SUM(secret_encrypted='') FROM subscription_access_tokens;
SELECT COUNT(*), SUM(token_hash=''), SUM(token_prefix=''), SUM(enabled=1), SUM(revoked_at IS NOT NULL) FROM mcp_tokens;
SELECT key, length(value) FROM settings ORDER BY key;   -- 只输出键名与是否为空
SELECT COUNT(*), SUM(config_encrypted=''), SUM(enabled=1) FROM notification_channels;
SELECT COUNT(*), SUM(key_cipher=''), SUM(key_prefix=''), SUM(enabled=1) FROM ai_upstream_keys;
SELECT COUNT(*), SUM(url_cipher='') FROM family_services;
SELECT COUNT(*), SUM(config_cipher='') FROM mcp_servers;
SELECT COUNT(*), SUM(config_cipher='') FROM mcp_aggregation_servers;
SELECT COUNT(*), SUM(payload_encrypted='') FROM resource_versions;
```

| 存储 | 行数 | 空/未设置 | 已启用 | 备注 |
|---|---:|---:|---:|---|
| `resources.access_token` | 0 | 0 | — | `resources` 总行数 0 |
| `resources.ai_key` | 0 | 0 | — | 无 `hasKey` 行 |
| `aggregates.access_token` | 0 | 0 | — | `aggregates` 总行数 0 |
| `subscription_access_tokens` | 0 | 0 | — | 无密文行 |
| `mcp_tokens` | 0 | 0 | 0 | 无 token 行 |
| `settings.family_status_page_token_cipher` | 0 | 0（键不存在） | — | 同页 `family_status_page_enabled`/`slug` 均不存在 |
| `notification_channels.config_encrypted` | 0 | 0 | 0 | 无渠道 |
| `ai_upstream_keys` | 0 | 0 | 0 | 无额外 key |
| `settings.ai_api_key` | 0 | 0（键不存在） | — | 未配置 |
| `mcp_servers.config_cipher` | 0 | 0 | — | 无 MCP 资源 |
| `mcp_aggregation_servers.config_cipher` | 0 | 0 | — | 无聚合成员 |
| `family_services.url_cipher` | 0 | 0 | — | 无家庭服务 |
| `resource_versions.payload_encrypted` | 0 | 0 | — | 无版本历史 |
| `settings.password_hash` | 0 | 0（键不存在） | — | 未初始化 |
| `settings` 全部键 | 2 | `ai_holiday_overrides` 为空；`mcp_schema_version` 非空 | — | 仅键名/空标志，未输出值 |

- 开发库内所有密钥承载表均为 0 行，未读取、未输出任何密钥、token、密文或可反推片段。
- `manifest.json` 的 `secretKey` 为 `null`：该快照未包含 `data/secret.key`。当前无密文行，暂不受影响；后续任何含 `*_cipher`/`secret_encrypted`/`config_encrypted`/`payload_encrypted` 的备份必须同时备份 `secret.key`。

## 风险/未覆盖点

- `resources.access_token`、`aggregates.access_token` 明文落库 + 管理端 API 明文返回；若后续做“只回掩码”的契约变更，会直接影响编辑页和复制链接逻辑。
- 订阅 token 的“加密表 + 隐藏聚合明文镜像”是双存储；轮换/删除/改名时若只更新一处，会出现公开链接仍接受旧 token 或新 token 不生效。当前 `setSubscriptionAccessToken` 与 `syncHiddenLinkAccessToken` 是两步、非同一事务。
- AI `auth=none` 不会清理已保存的默认 key；如果后续审计要求“none 时不得留存密钥”，当前实现不满足。
- MCP token 前缀复核使用普通字符串比较；虽然前置哈希查找已认证，但若未来改为前缀路由或缓存键，需要重新评估侧信道。
- 本次只覆盖开发库快照；生产库的 token 行数、启用状态、历史残留无法从该快照推断，需部署/运维侧只读盘点另行确认。
