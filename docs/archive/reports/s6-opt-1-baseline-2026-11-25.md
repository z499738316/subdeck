---
status: archived
owner: dev
updated: 2026-11-25
canonical_for: []
supersedes: []
---

# S6-Opt-1 依赖健康与性能基线报告（2026-11-25）

> 时点报告，`status: archived`，不是现行规范，也不作为 `docs/archive/**` 的历史规范引用。本报告是 S6-Opt-1（依赖健康）+ S6-Opt-2（只读性能基线）的测量记录：研发本地只读测量 + product 阶段 deploy 角色对生产 `access_logs` 的 30 天只读聚合。未启动生产写、未复制生产 DB、未部署、未外发通知。生产数字唯一来源为 `.claude/pipeline/<task>/prep/prod-baseline.md`（下称 prep），本报告逐项照抄原始 JSON，未重新取整。

## 1. 结论摘要与快照

- 依赖：20 个同 major devDependencies 升级完成；`npm audit` 由 **0 high / 0 critical / 9 moderate** 降为 **total 0**；`npm ls --depth=0` 0 invalid / 0 missing；运行时依赖仍为空。
- 契约守卫：两份契约测试新增显式 `DEV_DEPENDENCY_UPGRADES`，只授权 BASE 冻结集内的 `eslint` 与 `prettier` 两项，未列依赖仍严格等于 BASE；另按 S6-8 先例在白名单登记本报告。
- 启动：空库冷启动 5 次 `[222, 214, 213, 212, 214]` ms，**p50 214 ms / p95 222 ms**（Node v26.13.0，临时 DATA_DIR，仅 127.0.0.1）。
- bundle：升级后 64 文件、原始 **2,675,687 B**、gzip **809,749 B**；升级前快照（00 实测）64 文件、2,619,878 B、793,579 B。原始字节 **+55,809 B（+2.13%）**。
- SQLite：本地空库与生产口径分列；`kind + created_at` 排序查询在生产与本地均为 `SEARCH ... USING COVERING INDEX idx_access_logs_kind_created` + `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`。
- 生产 30 天窗口（实际约 21.2 天）245,088 行；TOP 慢路由首位 `POST /cc/:slug/v1/messages` n=225,074、p95=23,731 ms；AI 首字节整体 p50=377 ms / p95=4,316 ms。
- 本批**不实施任何优化**；改进项见第 7 节，按 Opt-3（慢接口/SQL/缓存）与 Opt-4（启动/bundle）排序。

| 项 | 值 |
| --- | --- |
| 测量日期 | 2026-11-25（本地）；生产采集 2026-11-24T21:51:22.874Z |
| base commit | `599dd4b`（S6-8，HEAD） |
| `origin/main` | `b28822b`（tag `v2.5.12`）；本地 ahead 18 |
| 生产版本 | 2.5.12（镜像 tag `2.5.12`）；本地 HEAD 为未发布提交 |
| Node / SQLite | v26.13.0 / 3.54.0（生产同版本） |
| `package.json.version` | 2.5.12（本批不升版） |
| 工作区 | 测量时 clean；本批改动仅 `package.json`、`package-lock.json`、`scripts/perf-baseline.mjs`、两份契约测试、`test/perf-baseline.test.js`、本报告与 `docs` 同步 |

## 2. 依赖健康

### 2.1 audit 前后

| 时点 | info | low | moderate | high | critical | total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 升级前（2026-11-25 实测） | 0 | 0 | 9 | 0 | 0 | 9 |
| 升级后（实测） | 0 | 0 | 0 | 0 | 0 | **0** |

- 升级前 9 条 moderate 全部来自 `minimatch` GHSA-g3hv-75wg-m249（DoS，range `>=7.0.0 <11.0.1`）的传递链：`eslint@10.14.0`、`typescript-eslint@8.72.2`，并波及 `@eslint/config-array@0.23.5`、`@typescript-eslint/{eslint-plugin,parser,type-utils,typescript-estree,utils}`。未使用 overrides/resolutions（`eslint 10.14.0` 与 `minimatch 11` 不兼容，必须升直接依赖）。
- 升级后 `npm audit` 输出 `found 0 vulnerabilities`；`npm audit --omit=dev` 同为 0。
- 锁文件：`package-lock.json` 8,661 → **8,685 行**；packages 546 → **547**（新增传递包 `@isaacs/nonrecursive-glob-match`）；lockfileVersion 3；根 `version` 仍 2.5.12、`engines.node` 仍 `>=26.13.0`；根 `packages[""].devDependencies` 与 `package.json` 逐键一致（67 项）。`package.json` diff 仅 20 个 devDependencies 版本值（40 行增删），`dependencies` 仍不存在、无 `overrides`/`resolutions`、无 `^`/`~`。
- 传递依赖范围：锁 diff 共 41 个版本变化条目 = 20 个直接包 + 21 个必要传递项（`@eslint/config-array 0.23.5→0.23.6`、`minimatch 10.2.6→11.0.9`、`brace-expansion 5.0.12→5.1.0`、`@isaacs/nonrecursive-glob-match` 新增、`@typescript-eslint/*` 10 项 8.72.2→8.74.0、`ignore 7.0.14→7.0.16`、`@tanstack/query-core`、`@vitest/mocker`、`@vitest/spy`、`playwright`、`playwright-core`、`react-router` 随直接包同版本）。无无关包漂移；新增 `hasInstallScript` 0 条；新增 `resolved` 全部指向 `https://registry.npmjs.org/`。

### 2.2 20 项升级（from → to）

| # | 包 | from → to | 类型 | 理由 |
| ---: | --- | --- | --- | --- |
| 1 | `eslint` | 10.14.0 → 10.15.0 | minor（安全修复） | minimatch 安全链 |
| 2 | `typescript-eslint` | 8.72.2 → 8.74.0 | minor（安全修复） | typescript-estree 的 minimatch 安全链 |
| 3 | `@axe-core/playwright` | 4.14.0 → 4.14.1 | patch | 例行 |
| 4 | `@codemirror/lint` | 6.9.7 → 6.9.8 | patch | 例行 |
| 5 | `@hookform/resolvers` | 7.0.5 → 7.0.9 | patch | 例行 |
| 6 | `@playwright/test` | 1.65.0 → 1.65.1 | patch | 例行（浏览器二进制同 minor） |
| 7 | `@tanstack/react-query` | 5.107.1 → 5.108.4 | minor | 例行 |
| 8 | `@testing-library/user-event` | 14.6.9 → 14.6.13 | patch | 例行 |
| 9 | `@types/node` | 26.6.6 → 26.6.7 | patch | 类型定义 |
| 10 | `@types/react` | 19.3.0 → 19.3.1 | patch | 类型定义 |
| 11 | `eslint-plugin-react-refresh` | 0.5.7 → 0.5.8 | patch | 例行 |
| 12 | `jsdom` | 31.0.0 → 31.0.1 | patch | 例行 |
| 13 | `lucide-react` | 1.71.0 → 1.79.0 | minor | 例行 |
| 14 | `prettier` | 3.9.10 → 3.10.1 | minor | 例行 |
| 15 | `react-hook-form` | 7.91.0 → 7.92.0 | minor | 例行 |
| 16 | `react-router-dom` | 7.18.5 → 7.18.7 | patch | 例行 |
| 17 | `recharts` | 3.10.1 → 3.11.1 | minor | 例行 |
| 18 | `tailwind-merge` | 3.7.0 → 3.7.1 | patch | 例行 |
| 19 | `vite` | 8.3.7 → 8.3.8 | patch | 例行 |
| 20 | `vitest` | 5.1.0 → 5.1.1 | patch | 例行 |

- **major 延期**：`@testing-library/jest-dom` 7.0.1 → 8.0.0 未升级（major 破坏面评估单独批）。
- peer 兼容：`.npmrc` 的 `legacy-peer-deps=true` 未改；`eslint-plugin-jsx-a11y@6.10.2` 仍只声明 eslint `^3–^9`，属既有有条件接受（S5-3 裁决），本次 eslint 仅 minor 升级，全量 lint 与 e2e 通过（见 03-dev.md）。
- 干净安装验证：升级前 `rm -rf node_modules && npm ci --ignore-scripts` 通过（锁可解析、不依赖安装脚本）；升级后 `npm install` 生成锁，`npm ls --depth=0` 0 invalid / 0 missing。

### 2.3 契约测试同步

- `test/mcp-p4-contract.test.js`（BASE `e923e6a`）与 `test/handler-modules-p2cd-contract.test.js`（BASE `83690f4`）各新增显式表 `DEV_DEPENDENCY_UPGRADES = { eslint: { from: '10.14.0', to: '10.15.0' }, prettier: { from: '3.9.10', to: '3.10.1' } }`。
- 两 BASE 的 devDependencies 实测均为 5 项（`@eslint/js`、`eslint`、`espree`、`globals`、`prettier`），本批只有 eslint 与 prettier 位于冻结集；未列的 `@eslint/js`/`espree`/`globals` 仍严格等于 BASE。package 与 lock 两处断言都使用该表，未改成 semver、未删除断言。
- 本报告为新增 docs 文件，已按 S6-8 先例在两份测试的 `DOCS_ALLOWED_CHANGES` 各加一行授权。

## 3. 启动基线（本地空库）

命令：`node --no-warnings scripts/perf-baseline.mjs startup --runs 5`

环境：Node v26.13.0、Linux、`HOST=127.0.0.1`、随机高端口、`mkdtemp` 临时 `DATA_DIR`（每次运行后删除）、`SUB_DECK_HOLIDAY_SCHEDULER=0`；T0 = spawn `server.js`，结束点 = `GET /health` 首次 200。子进程 env 显式重建（清理 `PROXY_SOCKET`/`PROXY_SECRET`/`TRUST_PROXY`/`ADMIN_PASSWORD`/`NODE_OPTIONS`/`FEISHU_*`/`SUB_DECK_*` 等继承变量）。

| run | 1 | 2 | 3 | 4 | 5 | p50 | p95 | p99 | max | avg |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ms | 222 | 214 | 213 | 212 | 214 | **214** | **222** | 222 | 222 | 215 |

- 与 00 的单次冷启动 222 ms 同口径（空库、冷启动），但**单次 ≠ p50**；本基线不设达标阈值。
- 运行后检查：无 `server.js` 孤儿进程、无 `/tmp/subdeck-perf-*` 残留。

## 4. bundle 基线

命令：`npm run build:web` 后 `node --no-warnings scripts/perf-baseline.mjs bundle --dir public/assets`。`public/` 为 gitignored 构建产物；gzip 由 `node:zlib` 的 `gzipSync` 默认级别计算，逐文件求和。

| 指标 | 升级前（00 实测快照） | 升级后（本次实测） | 差 |
| --- | ---: | ---: | ---: |
| 文件数 | 64 | 64 | 0 |
| 原始总量 | 2,619,878 B | **2,675,687 B** | +55,809 B（+2.13%） |
| gzip 总量 | 793,579 B | **809,749 B** | +16,170 B（+2.04%，口径见下） |

升级后 Top 10（原始/gzip）：

| # | 文件 | 原始 B | gzip B |
| ---: | --- | ---: | ---: |
| 1 | `chart-panel-zOXNcnZK.js` | 455,115 | 126,825 |
| 2 | `code-editor-CNKkrag_.js` | 396,598 | 129,358 |
| 3 | `index-BHggLdRP.js` | 319,641 | 100,635 |
| 4 | `resource-editor-route-SIq3mv-i.js` | 229,207 | 60,716 |
| 5 | `toast-DhQsdA80.js` | 180,446 | 55,712 |
| 6 | `schemas-DPCmfTg2.js` | 122,717 | 36,877 |
| 7 | `aggregates-page-6at1o-0u.js` | 111,900 | 30,505 |
| 8 | `resources-page-BqabYU-E.js` | 101,763 | 30,940 |
| 9 | `settings-page-BmxSP_Pb.js` | 91,807 | 27,167 |
| 10 | `index-C50Mg7fx.css` | 89,572 | 17,930 |

入口：`index-BHggLdRP.js` 319,641 B / gzip 100,635 B；`index-C50Mg7fx.css` 89,572 B / gzip 17,930 B。

差异原因与口径：

- 升级前快照只有 00 记录的 4 个明细：`chart-panel` 402,716/113,072、`code-editor` 396,598/129,086、入口 `index-Psq_lE8q.js` 319,547/100,443、入口 CSS 89,572/17,812。
- 原始字节差的 94% 来自 `chart-panel`（402,716 → 455,115，+52,399 B）；本次同批升级了 `recharts` 3.10.1→3.11.1，图表 chunk 体积变化与该升级方向一致，但未做逐包归因（属 Opt-4 分析范围）。
- 入口 JS 文件名/哈希变化（`Psq_lE8q` → `BHggLdRP`）且原始 +94 B，说明内容随依赖升级变化；`code-editor` 原始字节不变。
- 入口 CSS 两次文件名与原始字节完全相同（同一内容哈希），但 gzip 相差 118 B，说明**升级前快照的 gzip 口径与本次 `gzipSync` 默认级别不同**；因此 gzip 总量差只作参考，原始字节差才是同口径可比数字。
- `public/` 为 gitignored，升级前产物无法从 git 重建，只能引用 00 快照；不进入提交。

## 5. SQLite 基线

### 5.1 本地空库（本次实测）

命令：以临时 `DATA_DIR` 导入 `src/db.js` 生成 schema（空库），再执行 `node --no-warnings scripts/perf-baseline.mjs db --db <temp>/subdeck.db --days 30`。只读打开（`readOnly: true` + `PRAGMA query_only=ON`，读回 `query_only=1`）；采集前后库文件 sha256 不变。

- DB 大小 421,888 B；`access_logs` 行数 0、窗口 0 行、kind 分布为空、时间范围 `null`。
- 索引 4 个：`idx_access_logs_created(created_at DESC)`、`idx_access_logs_kind_created(kind, created_at DESC)`、`idx_access_logs_target_created(target_type, target_id, created_at DESC)`、`idx_access_logs_kind_model(kind, model)`。
- 5 条关键查询的 `EXPLAIN QUERY PLAN`（与生产同 SQL 形状）：
  1. `created_at>=?` 计数 → `SEARCH access_logs USING COVERING INDEX idx_access_logs_created (created_at>?)`
  2. `kind=? AND created_at>=? ORDER BY created_at DESC, id DESC LIMIT 50` → `SEARCH ... idx_access_logs_kind_created (kind=? AND created_at>?)` + **`USE TEMP B-TREE FOR LAST TERM OF ORDER BY`**
  3. `created_at>=? GROUP BY kind` → `SCAN access_logs USING COVERING INDEX idx_access_logs_kind_created`
  4. `target_type=? AND target_id=? ORDER BY created_at DESC LIMIT 10` → `SEARCH ... idx_access_logs_target_created (target_type=? AND target_id=?)`
  5. `kind='ai' AND first_byte_ms>0 AND created_at>=?` → `SEARCH ... idx_access_logs_kind_created (kind=? AND created_at>?)`
- 空库不含数据分布，只验证计划形状；慢查询规模效应见 5.2。

### 5.2 生产（prep 原始 JSON，deploy 只读采集）

只读证据：`readOnly=true`（`openMode=readOnly`）+ `PRAGMA query_only=ON` 读回 1；只 SELECT / EXPLAIN QUERY PLAN；未复制 DB、未写库、未重启；DB 文件 209,506,304 B，WAL 4,177,712 B。路径按脱敏要求不复述。

- 窗口：30 天，cutoff `2026-10-25T21:51:19.106Z`，窗口行数 245,088（未触发 7 天降级）。
- 全量 `/ 窗口` 行数 245,088；实际时间范围 `2026-11-03T09:36:40.441Z` → `2026-11-24T21:51:15.638Z`（约 **21.2 天**，30 天窗口早段无数据）。
- kind 分布（全量 = 窗口）：ai 240,338、subscription 2,392、rules 950、tvbox 647、booksource 437、raw 114、opml 79、family 54、tocrule 39、replacerule 38。
- 索引 4 个（同 5.1 名称与 SQL）。
- 5 条查询计划（prep `queryPlans`，逐字）：
  1. `created_at-range` → `SEARCH access_logs USING COVERING INDEX idx_access_logs_created (created_at>?)`
  2. `kind-created-order` → `SEARCH access_logs USING COVERING INDEX idx_access_logs_kind_created (kind=? AND created_at>?)` + **`USE TEMP B-TREE FOR LAST TERM OF ORDER BY`**
  3. `created-group-by-kind` → `SCAN access_logs USING COVERING INDEX idx_access_logs_kind_created`
  4. `target-created-order` → `SEARCH access_logs USING COVERING INDEX idx_access_logs_target_created (target_type=? AND target_id=?)`
  5. `ai-first-byte-window` → `SEARCH access_logs USING INDEX idx_access_logs_kind_created (kind=? AND created_at>?)`

## 6. 生产访问日志：TOP 慢路由与 AI 首字节

口径：30 天窗口、路由先模板化再聚合、`n>=10`、按 p95 降序取 Top 20；百分位 nearest-rank、avg 保留 1 位小数；错误数按 `status>=400`。以下数字与 prep 原始 JSON 完全一致（未重新取整）。未采集 `n<10` 的路由，故“被过滤路由数”不可得。

| # | kind | method | 路由模板 | count | err | p50 | p95 | p99 | max | avg |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | ai | POST | `/cc/:slug/v1/messages` | 225074 | 1622 | 2469 | 23731 | 59564 | 809112 | 6265.7 |
| 2 | ai | POST | `/cc/:slug/v1/chat/completions` | 4866 | 54 | 2287 | 6004 | 10347 | 97589 | 2818.1 |
| 3 | ai | POST | `/cc/:slug/v1/audio/speech` | 1080 | 181 | 568 | 1338 | 1856 | 2814 | 620.9 |
| 4 | subscription | GET | `/sub/:slug.yaml` | 839 | 239 | 507 | 855 | 5006 | 8004 | 441.8 |
| 5 | subscription | GET | `/sub/:slug` | 1434 | 1213 | 0 | 474 | 5460 | 8005 | 170.9 |
| 6 | ai | POST | `/cc/:slug/v1/messages/count_tokens` | 7344 | 21 | 126 | 433 | 714 | 7959 | 169.6 |
| 7 | booksource | GET | `/booksource/:slug.json` | 417 | 68 | 94 | 169 | 237 | 329 | 77.5 |
| 8 | booksource | HEAD | `/booksource/:slug.json` | 18 | 0 | 99 | 163 | 163 | 163 | 106.4 |
| 9 | ai | POST | `/cc/:slug/v1/audio/transcriptions` | 39 | 37 | 0 | 58 | 104 | 104 | 4.4 |
| 10 | tvbox | GET | `/tvbox/:slug.json` | 616 | 83 | 2 | 21 | 39 | 63 | 5 |
| 11 | tvbox | HEAD | `/tvbox/:slug.json` | 25 | 0 | 2 | 5 | 9 | 9 | 2 |
| 12 | rules | GET | `/rules/proxy/:slug.sing-box.json` | 57 | 13 | 1 | 3 | 5 | 5 | 0.9 |
| 13 | rules | GET | `/rules/proxy/:slug.list` | 723 | 299 | 1 | 2 | 4 | 5 | 0.7 |
| 14 | subscription | GET | `/profile/:slug.yaml` | 104 | 77 | 1 | 2 | 3 | 5 | 0.7 |
| 15 | family | GET | `/status/:slug` | 54 | 35 | 1 | 2 | 3 | 3 | 0.7 |
| 16 | ai | HEAD | `/cc/:slug/api/hello` | 1099 | 1099 | 1 | 1 | 2 | 4 | 0.7 |
| 17 | ai | GET | `/cc/:slug` | 239 | 186 | 0 | 1 | 2 | 4 | 0.4 |
| 18 | ai | GET | `/cc/:slug/v1/models` | 172 | 110 | 0 | 1 | 2 | 9 | 0.4 |
| 19 | raw | GET | `/raw/:slug.txt` | 110 | 61 | 0 | 1 | 1 | 1 | 0.3 |
| 20 | rules | GET | `/rules/proxy/:slug.adguard.txt` | 96 | 12 | 0 | 1 | 8 | 8 | 0.5 |

AI `first_byte_ms`（仅 `kind='ai' AND first_byte_ms>0`；`=0` 的 7,976 行单列，占 AI 行 3.32%，不参与分位）：

| 分组 | samples | p50 | p95 | p99 | max | avg |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 整体 | 232362 | 377 | 4316 | 16811 | 81176 | 1177.5 |
| 流式 | 193747 | 334 | 4014 | 15572 | 77911 | 1042.3 |
| 非流式 | 38615 | 940 | 7069 | 20980 | 81176 | 1855.7 |

model Top 10（按有效样本数降序）：

| # | model | samples | p50 | p95 | p99 | max | avg |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | `deepseek-flash` | 211273 | 343 | 1658 | 8307 | 81176 | 722.9 |
| 2 | `glm-5.3` | 10124 | 2214 | 8933 | 23523 | 77911 | 3479 |
| 3 | `k3.1-pro` | 9342 | 4986 | 27685 | 36202 | 59072 | 8247.7 |
| 4 | `deepseek-v4.1-flash-1017` | 1535 | 2093 | 21098 | 24331 | 61480 | 5445.8 |
| 5 | `regress-1321-20261108a-x` | 42 | 2 | 3 | 5 | 5 | 2 |
| 6 | `qwen3.8-max` | 18 | 12699 | 37417 | 37417 | 37417 | 13531.6 |
| 7 | `regress-1320-20261108a-x` | 14 | 2 | 5 | 5 | 5 | 2.3 |
| 8 | `reg126-model` | 10 | 2 | 3 | 3 | 3 | 1.9 |
| 9 | `regress-1321-20261108a-y` | 3 | 2 | 3 | 3 | 3 | 2 |
| 10 | `regress-1320-20261108a-y` | 1 | 2 | 2 | 2 | 2 | 2 |

最慢单请求 Top 20 全部为 `ai POST /cc/:slug/v1/messages`、status 200，duration 342,891–809,112 ms（流式长连接，duration 覆盖整个响应过程）。

## 7. S6-Opt-3/4 改进清单（本批不实施）

按影响/风险排序；每条给证据与预期收益，目标批次按 Opt-3（慢接口/SQL/缓存）与 Opt-4（启动/bundle）。

| # | 批次 | 改进项 | 证据 | 预期收益 | 风险 |
| ---: | --- | --- | --- | --- | --- |
| 1 | Opt-3 | 拆分 AI 网关「首字节」与「总时长」指标，为流式请求设可观测的结束原因/超时分层 | `/cc/:slug/v1/messages` p50 2,469 / p95 23,731 / max 809,112 ms，而 AI TTFB p95 4,316 ms；两者差距说明 duration 被流式长连接主导 | 慢接口判定不再被长连接淹没，可定位真实上游慢点 | 中：需新增日志字段/看板 |
| 2 | Opt-3 | 按 model 设上游超时/重试与告警阈值 | `k3.1-pro` TTFB p50 4,986 / p95 27,685 ms，`deepseek-flash` p50 343 / p95 1,658 ms；`qwen3.8-max` p50 12,699 ms（n=18） | 慢模型不再拖垮整体 SLA | 中：需产品定超时口径 |
| 3 | Opt-3 | 评估 `(kind, created_at DESC, id DESC)` 索引或去掉 id tiebreak | 生产与本地均为 `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`（索引未含 id） | 日志列表/查询去掉临时 B 树排序 | 低-中：需 EXPLAIN 复测与写入成本评估 |
| 4 | Opt-3 | 评估访问日志按天聚合表或调整 `log_retention_days`（默认 90，可配 7–365） | 21.2 天 245,088 行、DB 209.5 MB（AI 占 98%） | 控制单表增长与 `GROUP BY kind` 全窗口扫描成本 | 中：涉及数据保留策略 |
| 5 | Opt-3 | 治理 4xx 噪声（鉴权失败/扫描流量） | `/sub/:slug` err 1,213/1,434；`HEAD /cc/:slug/api/hello` 1,099/1,099；`GET /cc/:slug` 186/239 | 降低无效请求与日志体积 | 低：先统计来源再决定限流 |
| 6 | Opt-4 | 图表库（recharts）按需/替换评估 | `chart-panel` 455,115 B（gzip 126,825，占原始总量 17.0%），升级后 +52,399 B | 直接压缩最大 chunk | 中：需保持图表功能与 a11y |
| 7 | Opt-4 | CodeMirror 语言包与 schemas 拆分 | `code-editor` 396,598 B（gzip 129,358）、`schemas` 122,717 B | 编辑器/表单页首屏更小 | 低-中：懒加载边界调整 |
| 8 | Opt-4 | 入口依赖与 chunk 策略评估 | 入口 JS 319,641 B（100,635）、入口 CSS 89,572 B、`toast` chunk 180,446 B | 首个路由更快可交互 | 中：需 ui:check/e2e 回归 |
| 9 | Opt-4 | 启动分段计时（真实数据量） | 空库 p50 214 ms / p95 222 ms；启动含凭据、MCP Profile、密钥校验、TRUST_PROXY 解析与内嵌 Sub-Store 探测 | 区分固定开销与数据相关开销 | 低：仅测量 |

以上全部“本批不实施”；本批只交付基线与清单。

## 8. 复现命令、只读声明与数据局限

### 8.1 复现命令（本地只读）

```bash
npm audit --json                      # 依赖健康
npm ls --depth=0                      # 依赖树干净度
node --no-warnings scripts/perf-baseline.mjs startup --runs 5
npm run build:web
node --no-warnings scripts/perf-baseline.mjs bundle --dir public/assets
DATA_DIR=<temp> node --no-warnings --input-type=module -e "const m = await import('./src/db.js'); m.db.close();"
node --no-warnings scripts/perf-baseline.mjs db --db <temp>/subdeck.db --days 30
DB_PATH=<path> node --no-warnings scripts/perf-baseline.mjs db --days 30
node --no-warnings --input-type=module - db --db <path> --days 30 < scripts/perf-baseline.mjs
node --test test/perf-baseline.test.js test/mcp-p4-contract.test.js test/handler-modules-p2cd-contract.test.js
```

### 8.2 只读声明

- 生产采集仅由真实 deploy 角色执行：只 `SELECT` / `EXPLAIN QUERY PLAN`，`readOnly:true` + `query_only=1`；未写库、未复制 DB（含 `-wal`/`-shm`）、未在容器写文件、未重启/未部署。
- 研发未 SSH 生产；生产数字只引用 prep，未自行推测。脚本 `db` 模式只读打开并拒绝符号链接；`startup` 只连 `127.0.0.1`；`bundle`/`db` 零外呼。
- 报告与脚本输出只含聚合数字与路由模板；不含 IP、UA、真实 slug、target 名称、detail、域名、凭据或本地密钥文件内容。

### 8.3 数据局限

- **生产版本 vs 本地 HEAD**：生产运行 2.5.12；本地 `HEAD 599dd4b` 比 `origin/main` ahead 18 个提交（未发版）。生产基线只代表 2.5.12 现状，发版后需按同一口径重测。
- **窗口**：30 天查询窗口实际只覆盖约 21.2 天（`MIN(created_at)=2026-11-03T09:36:40Z`），30 天早段无数据；保留策略或库重建原因未查证。`n<10` 路由未采集，过滤数量不可得。
- **统计口径**：百分位 nearest-rank；`duration_ms` 为整数毫秒，AI 流式请求 duration 覆盖整个响应；错误数按 `status>=400`；`first_byte_ms=0` 视为未采集首字节，单列不参与分位；模型名是路由聚合所需标识，不含用户内容。
- **启动**：空库冷启动只代表首次启动下限，不代表生产加载真实数据/真实网络条件；单次 222 ms 与 5 次 p50 不可混用。
- **bundle**：`public/` 为 gitignored 构建产物，升级前快照只能引用 00；升级前 gzip 与本次 `gzipSync` 默认级别不同（入口 CSS 同哈希同原始字节、gzip 差 118 B 可证），gzip 差只作参考；先/后均为单机单 Node 版本。
- **SQLite**：本地为空库，只能验证计划形状；生产库为 live WAL 模式，采集总耗时 3,900 ms，不同语句之间可能有新写入。
- **脚本上限**：`db` 模式对窗口行做 200,000 行内存聚合上限（超出时 `degraded=true`）；生产数字来自 deploy 专用采集脚本，不受此上限影响。
- **路由模板差异**：本地脚本对 `/rules/proxy/*` 输出 `/rules/proxy/:slug.<fmt>`，生产 prep 保留实际格式（`.list` / `.sing-box.json` / `.adguard.txt`）；第 6 节表格按 prep 原样照抄。
- **单实例**：所有数字来自单实例、单机，不含多实例/容器编排差异。
