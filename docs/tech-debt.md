---
status: current
owner: dev
updated: 2027-01-01
canonical_for: ["tech-debt"]
supersedes: []
---

# Subdeck 技术债清单

本页登记**当前仍存在**的规模、门禁、可访问性与全项目审计发现的待处理债务；已销项的历史台账已归档，本页不再展开。规则本身见 `docs/coding-standards.md` 第 2、5、19、24 节。

## 1. 当前规模快照（2026-12-26 复核）

| 项 | 当前值 | 守护 |
| --- | --- | --- |
| `src/*.js` 根门面 | 0 个 | `test/b7-legacy-removal.test.ts`、`test/s6-closing-invariants.test.ts` |
| `src/**` 文件 >600 行 | 0 个 | `npm run check:size`、`test/s6-closing-invariants.test.ts` |
| 全仓函数 >60 行 | 0 个 | `scripts/check-size.ts`、`test/function-size-s6-*.test.ts` |
| 导入环 | 0 | `npm run lint`（内置全图检查）、`node scripts/check-import-cycles.ts` |
| `.quality/size-exempt.json` | 0 条 | `npm run check:size` |
| `.quality/layer-allowlist.json` | 0 条 | `npm run lint` |
| `.quality/format-exempt.json` | 0 条 | `npm run format:check` |
| jsx-a11y error/warning | 0 / 0 | `npm run lint:all` + `e2e/a11y/axe-smoke.spec.ts` |
| axe 15 项默认态页面 × 1440/390 × 浅/深 + 弹窗/错误态 critical/serious | 0（基线为空） | `e2e/a11y/axe-smoke.spec.ts` |

复现命令：`npm run check:size:all`、`node scripts/check-import-cycles.ts`、`npx eslint . -f json`、`npm run e2e -- e2e/a11y/axe-smoke.spec.ts`。数字以当前命令输出为准，不写入门禁阈值。

## 2. 门禁现状与已知限制

- **变更集口径**：format/size 默认只检查相对任务 base 的新增/修改/未跟踪文件；存量文件按阈值判定，不要求一次性清理历史违规。新文件仍严判。全仓 full 模式检查同样可用且可阻断（发现违规非零退出并接入可阻断校验点）；`.quality/size-exempt.json` 与 `.quality/format-exempt.json` 保持为空、不得新增或扩大。
- **测试文件规模**：`test/**` 不设文件行数上限，只检查函数 ≤60 行；这是为承载既有契约测试而保留的明确授权，需在评审时关注生产逻辑混入 `test/` 的风险。
- **lint 警告**：全量 `eslint .` 只拦 error；warning 只报告。`complexity`（30）与 `max-params`（6）为 warn，2026-12-15 实测 0，但阈值不阻断 gate。
- **格式增量**：脏格式存量文件的逐行新增不做 Prettier 拦截（空白错误仍由 `git diff --check` 覆盖）；`.quality/format-exempt.json` 为空后新增例外必须写明理由。
- **e2e 并发**：`workers: 1`、`retries: 0`；视觉锚点只在单机单 Chromium、`deviceScaleFactor=1` 下比较，不承诺跨机器字体差异。
- **布局自检**：`ui:check` 仅在相对 base 改动 `web/` 时执行；`e2e/ui-check/**` 与 `scripts/ui-check.ts` 自身改动靠评审把关，不触发布局自检。
- **结构提示**：嵌套层级、HTML/Markdown 格式未纳入门禁；函数规模按 AST 名称 + 出现顺序近似匹配，重命名/移动按新函数严判。
- **gate 复用**：`gate:test` 复用要求记录存在、指纹一致且工作区干净；任一条件不满足即全量重跑，不跳过任何测试步骤。
- **gate base 解析**：`scripts/lib/gate-common.ts` 的单一 `resolveBase` 供所有脚本、指纹与条件步骤共用（顺序 `GATE_BASE_REF` → `merge-base HEAD origin/main` → `HEAD`，非 git/无效 ref 失败关闭，支持 env 注入测试）；复用记录字段与指纹口径不变。
- **测试临时目录**：测试/脚本统一在系统临时目录创建并在成功、失败、setup 异常与信号退出时清理（只处理自身前缀/归属，不跟随符号链接，不删除外部传入 `DATA_DIR` 或仓库 `data/`）；残留门禁只阻断本次运行新增目录（不误报预存/并发目录，输出不含密钥内容），历史残留走显式安全清理路径且不导致门禁失败。
- **e2e 失败产物**：默认保留最近 5 份自有运行产物目录（`E2E_KEEP_RUNS` 可配 1–50），按运行标识/时间确定性清理最旧；不删除当前运行目录、无关文件或符号链接，删除失败仅告警不破坏当前测试结果。
- **受控真实环境用例**：默认 PR/push 不运行 realdata/perf；受控 `schedule`/`workflow_dispatch` job 在环境/凭据齐全时执行目标套件并要求 0 跳过，缺失时明确报告 skipped/unavailable；skip 基线登记默认跳过及原因，未登记新增跳过失败。
- **受控性能基准与 bundle 基线执行口径（复核日期 2027-01-01）**：`test/w1-1-bench.test.ts`（`W1_BENCH=1`，无时间预算，median 只记任务产物）与 `test/fixture-perf.test.ts`（`FIXTURE_PERF=1`，4 条测试内预算均在预算内）由 `scripts/run-controlled-tests.ts` 驱动，只在 `.github/workflows/nightly.yml` 的 `cron` 与手动 `workflow_dispatch` 运行，默认 PR/push 不跑（`test/skip-baseline.test.ts` 锁定）；首屏 bundle 基线由 `scripts/check-bundle-baseline.ts` 只读核对（`--update` 才写 `.quality/bundle-baseline.json`），不在 `gate:dev`/`gate:test` 步骤清单内，由 `test/frontend-bundle-baseline.test.ts` 覆盖；启动分段 `SUB_DECK_STARTUP_TRACE` 开关已不存在、慢接口无当前采集脚本（仅登记，不宣称已验证）；统计数据缓存（`src/modules/logs/traffic-stats/service.ts`，TTL 10s / 32 条）有代码证据、无直接单测锚点；访问日志有界队列有代码证据与 `test/infra-bounded-log-queue.test.ts` 守卫。

## 3. 前端可访问性（a11y）

- jsx-a11y 自 S6-7 起为 error 门禁（3 条推荐集原值为 off 的规则除外）；例外仅 `no-autofocus`、`media-has-caption`、`no-noninteractive-tabindex` 三类带理由的行内 `eslint-disable-next-line`。
- axe 冒烟默认态为 15 项（登录、资源列表、聚合列表、设置、日志、MCP、插件管理、AI 工作台、监控主机、监控服务、统计（`#/stats` 与 `#/logs` 同组件别名路由）、订阅编辑器空态、插件详情（官方示例形态夹具，仅宿主外壳）、资源编辑器、Profile 编辑器）× 1440×900 与 390×844 × 浅/深色，并对关键弹窗（聚合编辑、新建资源/资源设置、通知渠道编辑、添加插件）与表单错误态（新建资源校验错误、聚合表单校验/保存错误）在 1440 浅/深与 390 浅色下扫描；`BASELINE` 仍为空，不新增 axe exclude/include/disable 与 `eslint-disable`。`incomplete`（needs review）不计失败。
- `moderate`/`minor` 只输出清单、不阻断；当前登记的 `region` 与 `heading-order` 不作为债务计数，也不得据此新增抑制。
- 基线 target 是 axe 生成的 CSS 选择器串，页面结构调整时可能漂移；只允许在同一页面、同一 rule id、同一登记条目下更新 target，不得借更新指纹扩大抑制范围。

## 4. 全项目审计待处理（2026-12-07，2026-12-16 复核，2026-12-22 追加销项）

本轮已销项：出站 fetch 统一 undici 并固定已校验地址（DNS rebinding，4.12.0）、MCP WebSocket（ws/wss）上游连接改为校验阶段固定 IP（每连接独立 dispatcher，保留原域名 SNI/Host 与证书校验）、12 条 ESLint 结构告警、`isPlainObject`/`clampText` 重复实现、资源自动同步 `LIMIT 20` 饿死与重入、列表刷新失败清空缓存、TVBox 失效 key、限流时钟注入失效、CI `gate-dev` 缺 Playwright、E2E 失败证据未上传、E2E teardown 所有权、访问日志 detail 裁剪、旧 `infra/crypto.js`/`infra/paths.js`、MCP/监控/versions 死副本、前端死组件与 8 个无引用夹具、文档版本漂移。2026-12-16 复核追加销项：SQLite WAL + FULL（禁止 NORMAL）、资源/聚合/MCP/体检历史/主机列表服务端分页与服务端计数（指分页参数、过滤与计数在服务端完成；SQL 级过滤、计数与分页当时仅资源列表落地，其余列表为进程内切片）、Recharts/CodeMirror 按需懒加载、API 客户端超时/取消覆盖响应体读取、size/format 全仓 full 可阻断与 `resolveBase` 单一实现、测试临时目录清理与残留门禁、e2e 失败产物保留最近 5 份（可配置）、realdata/perf 受控 nightly/manual job 与 skip 基线。2026-12-22 追加销项：访问日志改进程内有界队列（满 200 行或约 1 秒批量落库、关停前 flush，见 `src/infra/bounded-log-queue.ts`）、聚合列表 SQL 级过滤/计数/分页下推（搜索词判定仍在 JS，非 ASCII 大小写折叠不回退）、订阅列表与概览改为先过滤分页、只对页内行批量 enrich（数据源是内嵌引擎接口，不能 SQL 下推）。以下为仍需单独立项处理的债务，按优先级排列。

| 优先级 | 项 | 位置 | 下一步 |
| --- | --- | --- | --- |
| 高 | 公开 profile 读路径逐成员写库并反复全表扫描 | `src/modules/b6a/public/content.ts`、`src/modules/b3b/aggregates/{content,repository-data}.ts` | 请求内一次性加载链接/token 映射，仅在 token 变化时 UPDATE |
| 高 | 外部冻结面 500 无错误日志 | `src/http/fastify/errors.ts` 与 b4/b5a/b5b/b6a plugin 的 hijack catch | 原生 500 出口统一记录脱敏后的 `name/message` |
| 高 | 关闭时 B3c 体检 run 未取消/等待 | `src/composition/b3c-services.ts`、`src/modules/b3c/subscription/run.ts` | `dispose()` abort 活跃 run 并在关闭预算内 finalize |
| 中 | AI 失败通知 `failures` Map 无全局上限 | `src/modules/b6a/notifications.ts` | 限制全局 key 数/窗口并定期清理 |
| 中 | 后台维护任务剩余：tasks-monitor 全表扫描与分批删除 | `src/modules/b6a/tasks-monitor.ts` | 到期条件下推 SQL，删除分批并复用 prepared statement（`b6a/tasks.ts` 已于批 1 下推，`b6a/expiry-notices.ts` 已于批 2 下推） |
| 低 | 资源列表页内逐行查上游密钥计数，AI 模型类型筛选与分类统计在进程内做 | `src/modules/b3b/resources/{repository,operations}.ts` | 行数不超过每页上限、规模有界；列表规模明显增长时再评估 SQL 下推（2026-12-22 由「订阅/聚合/资源列表 N+1」窄化而来：订阅与聚合已在同批处理） |
| 低 | 工具链 peer 依赖：`eslint-plugin-jsx-a11y@6.10.2` 的 peer 只声明 `eslint ^3–^9`，项目使用 `eslint@10.15.0`，保留 `.npmrc` 的 `legacy-peer-deps=true`（Node 单一来源与 `@types/node` 26.6.12 已在 W2-4 收敛） | `.npmrc`、`docs/coding-standards.md` §24.1 | 升级 `eslint-plugin-jsx-a11y` 声明支持 ESLint 10 后移除并做干净 `npm ci` 验证；证据与重评触发条件见 `docs/dependency-decisions.md` |
| 中 | 外置 Sub-Store API 免私网校验：`SUBSTORE_API_URL` 可为远程/内网，管理员配置视为受信 | `src/modules/b3b/substore-client.ts` | 06-decision-01 裁决保持现状；4.12.0 只统一 HTTP 客户端（单次解析并绑定），如需私网校验单独立项 |
| 低 | 不支持出站环境代理（`HTTP(S)_PROXY`/`ALL_PROXY`）：应用不读取也不新增代理开关 | `src/infra/outbound-http.ts` | 06-decision-01 裁决按现状（TUN/fake-IP 由系统网络层处理）；如需环境代理另行立项 |
| 低 | 子路径反代的登录 Cookie `Path` 固定为 `/`，同域其他应用共享 `cd_session` 名 | `src/http/fastify/auth-routes.ts` | 如出现同域多应用冲突，增加 `COOKIE_PATH` 配置并补 Cookie 清理/测试；当前文档建议用独立子域名隔离 |
| 低 | 固定 `sleep` 做“未发生”负向断言 | `test/ai-gateway-alerts-e2e.test.ts`、`test/fastify-b3c-check-runs.test.ts` | 改为可等待 seam 或轮询到稳定态 |
| 低 | 两步验证挑战 nonce 与密钥派生：nonce 表在进程内，重启后 5 分钟内旧挑战可重放；挑战 HMAC 与配置加密复用同一 `secret.key`，未做密钥分离 | `src/modules/auth/core/two-factor.ts`、`src/composition/b3a-services.ts` | 若支持多实例/高安全场景，改 nonce 落库 + HKDF 派生独立签名密钥；单实例自托管暂接受 |
| 低 | 前端未使用导出/类型 | `web/src/hooks/use-ui.ts`、`web/src/lib/{query-keys,format,utils}.ts`、`web/src/components/mcp/types.ts` 等 | 用 knip/ts-prune 扫描后分批删除 |

## 5. 历史

S3–S6、S6-Opt、2026-12-02 技术债修复批与统一令牌格式批的逐项证据已归档，不再在本页复述。新增债务只在确有必要时登记到 §1–§4，并在销项后删除对应行。

## 6. 冻结期 backlog（2026-12-10 起，2026-12-15 已解冻）

全量 TS 迁移冻结期（发布后观察期，见 `docs/coding-standards.md` §27.4）内新功能/新页面/新 API/新业务能力只登记不实现；2026-12-15 用户决定解冻，冻结观察期结束，新需求可重新按优先级排期。

| 日期 | 需求 | 来源 | 状态 |
| --- | --- | --- | --- |
| 2026-12-10 | 全量 TypeScript 迁移（批次 0–10l） | 用户选择「坚持全量 TS，从批次 0 开始」 | 已完成批次 0–10l，并随 4.18.0 于 2026-12-13 发布（tag `v4.18.0`）；2026-12-15 用户决定解冻（冻结观察期结束） |

## 7. AI 工作台 Phase 5 保留项与移除条件（仅登记）

Phase 5 批 1 盘点裁决与 4.39.0–4.41.0「未修、仅登记」项的技术债归口（仅登记 / 保留 / 环境阻塞，不宣称修复）；同口径见 `docs/usage.md`「已知限制与登记项（Phase 4–5 收口）」与 `docs/ai-workbench-mcp.md`「Phase 5 归口：保留项与移除条件（仅登记）」。

| 编号 | 项 | 位置 | 保留理由 | 移除或复核条件 |
| --- | --- | --- | --- | --- |
| A-1 / A-2 | 一次性存量触发器 / 产出停用处置（标记 `ai_trigger_bootstrap_disabled_done` / `ai_output_bootstrap_disabled_done`） | `src/modules/ai-workbench/triggers/bootstrap.ts`、`src/modules/ai-workbench/outputs/bootstrap.ts` | 升级期安全闸门（防升级后自动外呼） | 最低支持升级版本 ≥ 含该处置版本且存量启用行只可能来自新版本时再评估（发布策略前置，不按日期） |
| D-1 | 订阅聚合 `collection` 字段 | `src/modules/b3b/aggregates/normalize/substore.ts` 与已发布契约 | 公开订阅输出依赖；契约字段 | `SELECT COUNT(*) FROM aggregates WHERE collection <> ''` = 0 且无外部调用依赖后，下一版本随契约移除（需产品立项） |
| D-2 | TVBox 旧版远程地址 `spec.sources` | `src/modules/b3b/aggregates/tvbox-index/build.ts` | 既有聚合公开多仓索引仍输出 | `SELECT COUNT(*) FROM aggregates WHERE kind = 'tvbox' AND config LIKE '%"sources"%'` = 0 后下一版本移除 |
| D-3 | Legado 旧字段别名 | `src/modules/legado/rules/index.ts` | 第三方生态历史字段名 | 长期保留，不设移除条件 |
| D-4 | 聚合成员旧写法（字符串 / 旧对象） | `src/http/fastify/contracts/aggregates-schemas.ts` | 库内历史成员形态 | 只读核对无旧形态后评估 |
| D-5 | `LEGACY_AI_STRATEGIES`（`random` / `round_robin`） | `src/modules/b3b/aggregates/normalize/constants.ts` | 历史 `strategy` 值仍在库 | `SELECT COUNT(*) FROM aggregates WHERE config LIKE '%"strategy":"random"%' OR config LIKE '%"strategy":"round_robin"%'` = 0 后评估 |
| D-6 | 旧访问令牌迁移（`access_keys_migrated` / `is_legacy` / `migrateAll`） | `src/modules/b3b/aggregates/access-keys/migrate.ts` | 迁移未完成聚合仍需清空明文旧列（安全） | `access_keys_migrated = 0` 行 = 0 且 `access_token` 非空行 = 0 后评估（安全独立性单独裁决） |
| D-7 | 启动期旧数据整理 `runLegacyStartupCleanup` 五步 | `src/composition/b3b-services.ts` | 幂等清理旧数据形态 | 逐项只读核对残量 = 0 后逐项评估，不整段删 |
| D-8b | 前端 4 组件兼容 props（`container` / `mono` / `animate` / `value` 单值） | `web/src/components/common/{card-frame,type-badge,resource-card-grid,one-time-secret}.tsx` | 有调用方，渲染语义已定型 | 调用方同步去掉传参后整版删除（需同步组件测试与 `ui:check`） |
| D-9 | `audit-detail` `aiApiKey` 分支与 `SETTINGS_FIELD_ALIASES` 短键别名 | `src/modules/audit-detail/core/settings.ts` | 可达（`/settings` 与配置端点审计依赖） | 需同步审计 detail 契约与测试并产品立项 |
| S-01…S-04 | 旧 AI 模型配置字段、历史无归因轨迹、3.0 迁移工具识别、旧审计只读展示 | 见 `docs/ai-workbench-mcp.md` Phase 5 归口 | 数据兼容 | 旧形态残量为 0 或只读展示无依赖后按需评估 |
| C-1…C-4 | 产品开关与外部协议枚举（自动运行总开关、能力可见性、外部 MCP 授权、`authMode='legacy'`） | 见 `docs/usage.md` 已知限制 | 当前功能开关 / 外部枚举 | 保留不动，不列入移除 |
| U-1 | 生产只读核查（`collection`、TVBox `config.sources`、`access_keys_migrated = 0`、旧 `strategy`、标记键） | 发布前由部署角色一次性只读执行 | 本批不碰生产 | 结果为 0 行才允许下一版本移除对应保留项 |
| U-2 | `.testdata` 夹具未重生成：仍为 2.10.2 结构（41 表、无 `schema_migrations`、工具 1.6.0），与当前工具（1.7.0 / 72 表）不匹配；唯一读取它的用例走负向分支、真实分布正向用例无夹具可用 | `docs/test-data-fixture.md` | 缺生产只读快照源（唯一可用源为生产一致快照，需用户明确授权；不得用合成库或空库冒充真实分布） | 待用户授权生产只读快照后，随批次 5 发布窗口的备份环节执行；标准步骤与判定见 `docs/test-data-fixture.md` §2.1；不宣称已验证 |
| U-3 | 真实模型 / 真实外部 HTTPS MCP 端点未验收 | 发布前环境 | 环境阻塞 | 批次 5 若提供凭据则跑真实冒烟，否则保持环境阻塞、不宣称已验证 |
| P-1 / P-3 | 演练历史持久化与趋势对比；新建聚合与聚合成员写提案 | `docs/usage.md` 已知限制 | 需新表 / 迁移与更大影响面方案 | 登记 Phase 6 候选，前置条件见 `docs/usage.md` |
| 安全次要项 | 4.40.0 安全 m-1~m-6 与疑点 X-1~X-8；4.41.0 安全 m-1~m-3 与疑点 | 对应发布记录 | 复核日期 2027-01-01：已修 F-5（4.40.0 m-1，守卫测试 `test/full-config-merge.test.ts`「F-5 守卫跳间：…」「F-5 守卫块间：…」）、F-3（4.41.0 次要 1，守卫测试 `web/src/pages/aggregates/link-dialogs.test.tsx`「确认框打开时切换聚合 → 确认框关闭且不发起链接请求」）、F-4（4.41.0 次要 2，守卫测试 `web/src/lib/qr/qr.test.ts`「超长输入在容量预检直接抛 QrCapacityError，不调用 TextEncoder.encode」）、F-1（4.40.0 m-6，文档勘误，见 `docs/usage.md` 规则聚合段）；其余保持登记（不宣称已修） | 复核日期 2027-01-01；逐条结论与证据见任务产物 `03-dev.md` 安全复核表，下次安全审查时复查 |
