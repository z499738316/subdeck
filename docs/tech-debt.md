---
status: current
owner: dev
updated: 2026-11-25
canonical_for: ["tech-debt"]
supersedes: []
---

# Subdeck 技术债清单

本页登记规模类技术债（大文件、长函数、legacy 根模块、导入环）、豁免/白名单与前端可访问性（a11y）存量债务，给出「什么算债」的口径、统计复现命令与拆分/清理顺序。规则本身见 `docs/coding-standards.md` 第 2、5、19、24 节；债务判定与批次目标以本页 §0 与 §9 为准。

- 统计快照（S6-0 刷新）：2026-11-24；HEAD `6096953`（S6-Opt-6b）；最近发版 tag `v2.5.12` = `b28822b`（`git rev-list -n1 v2.5.12`）；`origin/main` 落后 3 个未推送提交（`fee5fd2`、`985a567`、`6096953`）；工作区 clean；`package.json.version` = 2.5.12（以文件为准）。上一快照为 2026-11-14 提交 `f6205f6`。
- 历史变更记录（2026-11-14 快照原文，保留追溯）：以下数字是该快照的实测值，**以重新统计为准**，不作为门禁阈值。S3-6b2（2026-11-16）改到的文件行数已按改后 `wc -l` 更新；S4-1（2026-11-17）拆出 `getTrafficStats` 后 `src/logs.js` 按改后 `wc -l` 更新为 846 行（移入第 3 节）；S4-2（2026-11-17）拆出 `normalizeProfileConfig`/`buildProfileContent` 后 `src/profile.js` 按改后 `wc -l` 更新为 124 行（移出第 2 节，第 5 节同步）；S4-3（2026-11-18）拆出 `normalizeAggregateInput` 后 `src/aggregates.js` 按改后 `wc -l` 更新为 1201 行（仍在第 2 节，按行数重排，第 5 节同步）；S4-4（2026-11-18）拆出 `normalizeAiPricing`/`normalizeAiTypeConfig`/`normalizeAiModelConfig` 及其专用 helper 后 `src/resources.js` 按改后 `wc -l` 更新为 719 行（移出第 2 节，第 4、5 节同步）；S4-5（2026-11-18）拆出 `normalizeResourceInput` 后 `src/resources.js` 按改后 `wc -l` 更新为 442 行（第 4、5 节同步）；S4-6（2026-11-18）把 `paths.js`、`client-ip.js` 从 `src/` 根移至 `src/infra/` 后第 5 节 46→44 个、第 6 节白名单 18→15 条（`proxy-socket` 行消化完毕）；S4-7（2026-11-19）拆出 `buildTvboxConfig`/`buildTvboxIndex` 后 `src/tvbox.js` 按改后 `wc -l` 更新为 1361 行（仍在第 2 节，按行数重排）、`src/tvbox-aggregates.js` 更新为 323 行（第 4、5 节同步）；S4-5b（2026-11-20）把 `crypto.js` 从 `src/` 根归位 `src/infra/`（纯搬移，保 git 历史）后第 5 节 44→43 个、第 6 节白名单 15→14 条（`crypto` 边消化完毕）——S4 计划承诺批次至此全部完成、S4 收官；S4-10（2026-11-20）拆出配置生成域与统计/行映射后 `src/aggregates.js` 按改后 `wc -l` 更新为 402 行（移出第 2 节，第 5 节同步）；S4-11（2026-11-20）拆出 logs 查询过滤域与 tvbox 归一化/合并域后 `src/logs.js` 按改后 `wc -l` 更新为 365 行（移出第 3 节，第 5 节同步）、`src/tvbox.js` 更新为 503 行（移出第 2 节，第 5 节同步）；同日 P1 修正补回两文件拆分时丢失的末换行，行数口径统一为 `wc -l`；S4-12（2026-11-20）拆出 profile/偏好与风险标注域后 `src/mcp-server.js` 按改后 `wc -l` 更新为 384 行（第 5 节同步）；S4-13（2026-11-20）拆出隐藏链接/访问令牌域与 settings 更新域后 `src/substore.js` 按改后 `wc -l` 更新为 752 行（移出第 3 节，第 5 节同步）、`src/settings.js` 更新为 325 行（第 5 节同步，`updateSettings#0` 函数豁免已消化删除）；拆分顺序与优先级不变；S4-14（2026-11-21）拆出版本 diff 与恢复域后 `src/versions.js` 按改后 `wc -l` 更新为 1321 行（仍在第 2 节，按行数重排，第 5 节同步），共享 `splitLines`、脱敏、摘要、历史/快照、列表、集合统计、清理/保留策略留根门面；S4-15（2026-11-21）拆出渠道归一化域与事件派发/投递域后 `src/notifications.js` 按改后 `wc -l` 更新为 695 行（移出第 2 节，第 4、5 节同步），CRUD/公开投影/审计/发送记录/测试通知留根门面，原 S3-6b2 文件级 size 豁免条目已删除；S4-16（2026-11-21）按五类审计对象拆出 `src/modules/audit-detail/{resources,aggregates,subscriptions,notifications,ai}/` 后 `src/audit-detail.js` 按改后 `wc -l` 更新为 998 行（移出第 2 节，第 5 节同步），构建内核、预算常量与共享清洗/掩码、设置/凭据/初始化留根门面；S4-17（2026-11-21）拆出单地址重定向探测内核与探测组合/批次执行/启动/取消/单条复检域后 `src/book-source-checks.js` 按改后 `wc -l` 更新为 1382 行（移出第 2 节，第 4、5 节同步），常量/timing 单例/L1-L2 构造/全集与 DB/看板/详情/导出/自动体检留根门面，SSRF/重定向/超时/取消语义零改动；S4-18（2026-11-21）拆出输入归一化域与客户端配置导出域后 `src/mcp.js` 按改后 `wc -l` 更新为 1082 行（仍在第 2 节，第 4、5 节同步），`decodeMcpConfig`/`nowIso`/`failInput`、公共常量、DB 行查询与 CRUD/序列化/缓存/工具开关留根门面，归一化/导出语义零改动；S4-19（2026-11-21）拆出 family 归一化/探测/渲染三域后 `src/family.js` 按改后 `wc -l` 更新为 676 行（移出第 3 节，第 5 节同步），全部导出常量、安全链（`METADATA_HOSTS`/`normalizedHostname`/`isMetadataHost`/`assertFamilyUrl`）、checks 编排、状态页 token 与 `familyStatusPageData`/`overallStatus` 留根门面，探测 SSRF/重定向/超时语义与渲染输出零改动；同批 commit 2 把 `src/auth.js`/`src/resource-import.js`/`src/resource-sync.js` 实现整迁 `src/modules/auth/core/` 与 `src/modules/resources/{import,sync}/`（sessions/attempts/interval、running/timer 单例随实现唯一；`importResourceFromUrl`/`syncDueResources` 按原顺序分段 ≤60 行；`sync/` 经根门面取 `importResourceFromUrl`），三根收敛纯 re-export 门面 30/15/14 行，四根合计 735 行（任务 ≤1000 口径达成），原 `syncDueResources#0` 函数豁免随分段删除；S4-20（2026-11-22）把 `src/mcp-upstream.js`、`src/mcp-gateway.js`、`src/mcp-tokens.js` 分别整迁 `src/modules/mcp/{upstream,gateway,token-store}/`，三根按 `wc -l` 实测 49/22/31 行（合计 102），mcp-gateway 文件级 size 豁免删除；mcp-upstream 的 13 个常量字面留根，其余公开常量随实现归位；单例、SQL/审计与分段求值顺序不变；S4-21（2026-11-22）拆出订阅体检探测/错误/userinfo 与单条/批次/自动/清理域，`src/subscription-checks.js` 按 `wc -l` 更新为 808 行（移出第 2 节、移入第 3 节，第 5 节同步），active/runs/auto 六状态只在 `run/state.js`，DB 行映射/统计/阈值/通知构造及共享时间常量留根，原 `runSubscriptionCheck#0` 函数豁免随迁出删除；S4-22（2026-11-22）拆出 TVBox 体检探测安全链/预览与 run 生命周期域，`src/tvbox-checks.js` 按 `wc -l` 更新为 400 行（移出第 2 节，第 4、5 节同步），`activeRuns`/`activeRunId` 唯一于 `run/state.js`（改 `activeRunState.id` 容器），timing 单例与 `LOG_MODULE`/`checkLogger` 留根经 `RUN_DEPS` 注入（S4-17 同款），`rowToCheck`/`rowToChannel`/`invalidateTvboxLiveChannels` 留根查询侧、`insertCheckRow`/`replaceCachedChannels` 单副本随迁 `run/rows.js`，fetch/run 域零互引零反引根，原 `startTvboxCheckRun#0`/`executeRun#0`/`worker#1` 三条函数豁免与文件级 size 豁免条目随本批删除；S4-23（2026-11-23）拆出假日解析/拉取/窗口缓存域并把 `src/infra/{holiday-calendar,holiday-describe,holidays}.js` 整迁 `src/modules/holidays/`，`src/holiday-fetch.js` 按 `wc -l` 收敛为 276 行（移出第 2 节，第 4、5 节同步），19 个公共常量、`refreshState`/`cacheVersion`、设置/清缓存/调度与测试钩子留根，parse/fetch/window 三私有目录 owner 均为根门面，五条 holiday allowlist（14→9）与文件级 size 豁免条目随本批删除；S4-24（2026-11-23）拆出 Legado 书源解析域与规则归一化域，`src/legado.js` 按 `wc -l` 收敛为 88 行、`src/legado-rules.js` 收敛为 114 行（第 4 节拆行 14→13、第 5 节同步），`parseBookSourceDocument` 211 行长函数按 6 段（最长 50 行）归位 `src/modules/legado/parse/`，规则域归位 `src/modules/legado/rules/`（最长 56 行），merge/stringify 四函数与 3 个字面常量留根门面，`sourceKey` 对 owner 导出单副本，PRIVATE_DIRS 42→44，解析/去重/ID 唯一化语义零改动。S4-25（2026-11-23）把 proxy-rules、client-guide、source-eval 三个 legacy 根模块整迁 `src/modules/{proxy,clients,resources}/`（proxy 域新建、域公共入口即 service.js；无门面、importer 直连，除 import 白名单行与 source-eval 的 REPO_ROOT 相对深度行外零改动），三文件 format 豁免条目随路径 re-key，第 5 节 43→40 个；aggregate-versions 归位延期（用户裁决 D2 终：db 私有目录 + p2cd 双锁，待 db 域扩展后归位，见第 5 节该行）。S4-26（2026-11-23）把 rule-formats、opml、tvbox-templates、public-url、http-conditional、substore-embedded、resource-audit、mcp-slugs、slug-input、family-status-slug 十个无注记 legacy 根模块整迁各归位层（rule-formats、slug 新建域且公共入口即 service.js；opml 归 shared、public-url/substore-embedded 归 infra、http-conditional 归 http；importer 直连无门面，除 import 白名单行与 substore-embedded 的 APP_ROOT 相对深度行外零改动），六条 format 豁免条目随路径 re-key，第 5 节 40→30 个；substore-embedded 归位 infra 后 lifecycle/shutdown 两条 infra→legacy 白名单边随迁移删除（9→7）。S6-1（2026-11-24）拆出看板概览/CSV 导出/详情历史与聚合预览/保留策略/自动体检五域至 `src/modules/book-source-checks/{overview,export,detail,maintenance,auto}/` 后，`src/book-source-checks.js` 按 `wc -l` 收敛为 724 行（移出第 2 节，第 4、5 节同步；≤780 中间门槛达成），`itemFromEntry` 迁入 overview 并分段（最长 30 行），`buildBookSourceUniverse` 73 行留根不变，文件级 size 豁免条目随本批删除、PRIVATE_DIRS 44→49。S6-2（2026-11-24）拆出 payload/redact/summary/record/retention 五业务域与私有 `shared.js` 六处落位至 `src/modules/versions/`，`src/versions.js` 按 `wc -l` 收敛为 290 行（移出第 2 节，第 4、5 节同步；≤500 中间门槛达成），`computeVersionSummary` 迁入 summary 并分段（最长 58 行），字面量/公共导出面/键序零变化，PRIVATE_DIRS 不变（父目录已覆盖）。S6-3（2026-11-24）拆出配置解析/行查询/序列化/工具缓存/资源 CRUD/聚合 CRUD/工具开关七个域与私有 `shared.js` 落位至 `src/modules/mcp/core/`（8 文件），`src/mcp.js` 按 `wc -l` 收敛为 220 行（移出第 2 节，第 4、5 节同步；≤300 中间门槛达成），`saveAggregationToolPrefs` 迁入 prefs.js 并按原求值顺序/异常/返回键序分段（69→25 行，分段 helper `collectAggregationToolChanges` 48 行），字面量/公共导出面/键序零变化，PRIVATE_DIRS 49→50。S6-4（2026-11-24）拆出白名单常量/基础清洗与结构构建/系统设置与账号审计三域至 `src/modules/audit-detail/core/`（constants/sanitize/settings，3 文件）与体检 DB 行读写/概览详情两域至 `src/modules/subscription-checks/core/`（rows/overview，2 文件），`src/audit-detail.js`、`src/subscription-checks.js` 按 `wc -l` 收敛为 503/461 行（移出第 2、3 节，第 4、5 节同步；≤600/≤520 中间门槛达成），`getSubscriptionCheckOverview#0`（101 行）/`getSubscriptionCheckDetail#0`（82 行）迁入 overview.js 并按原求值顺序/异常文案/返回键序分段（43/51 行），详情历史 SELECT 抽为 `recentCheckRows`（SQL 原样 `LIMIT 10`，`limit=10` 形参截断），字面量/公共导出面/键序零变化，PRIVATE_DIRS 50→52，文件级 size 豁免 1→0。S6-5（2026-11-24）把 `src/infra/lifecycle.js`、`src/infra/shutdown.js` 对 7 个 legacy 根的 import 改为由组装根 `server.js` 注入 8 个符号（启动 5 个：`ensureAdminPassword`/`ensureMcpProfiles`/`readAiConfig`/`isSubStoreConfigured`/`setSubStoreApiUrl`；关闭 3 个：`db`/`flushAccessLogs`/`stopFamilyChecks`），漏注入在任何副作用前 fail-fast；`.quality/layer-allowlist.json` 7→0，启动/关闭顺序、日志文案、退出码与 5s 兜底零变化，新增 `test/lifecycle-shutdown-deps.test.js`。S6-6（2026-11-24）按方案 A+ 完成 aggregate-versions 归属：11 处 SQL/3 次事务逐字迁入 `src/db/aggregate-versions.js`（db 私有子域，仅经 `src/db.js` 新增 re-export 门面暴露）、业务编排/row 映射/日志/保留定时器迁入 `src/modules/aggregate-versions/{shared,operations,retention}.js`（3 文件）、`src/aggregate-versions.js` 收敛为 27 行纯 re-export 门面（12 导出名称/typeof/arity 与常量值不变），`PRIVATE_DIRS` 52→53（新增 `src/modules/aggregate-versions/`，owner 根门面），新增 `test/aggregate-versions-ownership.test.js`；行为/日志文案/保留策略/定时器周期零变化，不转 S6-6b。
- 重新统计：按 §0.7 的冻结命令复跑；数字以本页表格为准，不作为门禁阈值。`npm run check:size:all` 只判相对 base 的改动行，工作区 clean 时不产出全仓函数清单，不能作为第 4 节来源。
- 负责人：拆分任务立项时由助理指派；未立项前为 `dev`（研发角色）。
- 状态取值：`待拆分` / `待迁移` / `待处理` / `进行中` / `已完成` / `免债保留`。

## 0. 债务口径（S6 起生效，后续批次沿用）

本节四条口径按用户 2026-11-24 裁决冻结；S6-1~8 的批次目标、验收与打回均以本节为唯一判定依据。判定只使用二元条件与明确计数，不使用「视情况/酌情」类措辞。

### 0.1 口径一：门面（免债判定）

根文件（`src/*.js`）同时满足以下四条才免债，单列「免债门面清单」，不登记为债：

1. `wc -l` ≤100（含）；
2. 语句仅限：import；re-export（`export … from`、`export *`、`export const 字面量`）；字面量常量声明（允许 `Object.freeze({…})` 包裹字面量）；
3. 无函数/类定义、无分支/循环/try、无模块级可变状态；
4. 无工厂调用、依赖注入、解构导出、IO/DB 访问、领域规则。

任一条不满足即债。证据要求：行数 + 逐语句分类计数 + 所有非白名单语句的行号与类型；判债时必须同时给处置方向（门面化或整迁）。

免债门面（30 个，四条全满足）：`src/logs.js` 26 行、`src/aggregates.js` 34 行、`src/mcp-server.js` 36 行、`src/substore.js` 38 行、`src/resources.js` 40 行、`src/settings.js` 41 行、`src/notifications.js` 45 行、`src/db.js` 66 行（以上 8 个 S6-6b-1）、`src/resource-sync.js` 14 行、`src/resource-import.js` 15 行、`src/mcp-gateway.js` 22 行、`src/aggregate-versions.js` 27 行、`src/auth.js` 30 行、`src/mcp-tokens.js` 31 行（以上 14 个为 S6-6b-1 及更早）、S6-6b-2 新增 8 个：`src/tvbox.js` 30 行、`src/book-source-checks.js` 56 行、`src/versions.js` 34 行、`src/mcp.js` 76 行、`src/audit-detail.js` 45 行、`src/subscription-checks.js` 35 行、`src/tvbox-checks.js` 49 行、`src/tvbox-aggregates.js` 20 行、S6-6b-3 新增 8 个：`src/family.js` 59 行、`src/holiday-fetch.js` 40 行、`src/app.js` 5 行、`src/profile.js` 33 行、`src/legado-rules.js` 30 行、`src/legado.js` 16 行、`src/mcp-upstream.js` 30 行、`src/errors.js` 5 行（合计 218 行，base 1503 行）——均为注释 + `export … from`（`src/profile.js` 另含 1 个字面量 `PROFILE_KIND`），无函数/类/分支/循环/try/常量容器/工厂调用/模块级可变状态。`aggregate-versions` 证据（S6-6）：27 行；注释 1–7、3 个 re-export 块 8–12 / 14–20 / 22–27；无 import、无函数/分支/IO/DB、无模块级可变状态。

S6-6b-2 逐文件证据（`wc -l` + espree 顶层语句分类，非白名单 0、`export *` 0）：`tvbox.js` 30 行 / re-export 2（net-guard 常量与函数 2 项 + core 入口 19 项）；`book-source-checks.js` 56 / re-export 1；`versions.js` 34 / 1；`mcp.js` 76 / 1；`audit-detail.js` 45 / 1；`subscription-checks.js` 35 / 1；`tvbox-checks.js` 49 / 1；`tvbox-aggregates.js` 20 / 1。8 根均无 import/函数/类/分支/循环/try/IO/DB/模块级可变状态；实现整迁各自 `src/modules/<domain>/core/`（TVBox 聚合索引目录迁 `src/modules/tvbox-aggregates/index/`）。

S6-6b-3 逐文件证据（`wc -l` + espree 顶层语句分类，非白名单 0、`export *` 0）：`family.js` 59 行 / re-export 2；`holiday-fetch.js` 40 / 1；`app.js` 5 / 1；`profile.js` 33 / 5 + 字面量 1；`legado-rules.js` 30 / 2；`legado.js` 16 / 1；`mcp-upstream.js` 30 / 3；`errors.js` 5 / 1。8 根均无 import/函数/类/分支/循环/try/IO/DB/模块级可变状态；实现分别整迁 `src/modules/{family,holidays,profile,legado}/core/`、`src/modules/legado/rules/merge.js`、`src/modules/mcp/upstream/{constants,bind}.js`、`src/composition/app.js`、`src/infra/errors.js`；导出面 140 项名称/typeof/arity/常量值与 base `1bef0c1` 一致。

S6-6b-1 逐文件证据（`wc -l` + espree 顶层语句分类，非白名单 0）：`logs.js` 26 行 / re-export 1；`aggregates.js` 34 / 1；`mcp-server.js` 36 / 1；`substore.js` 38 / 1；`resources.js` 40 / 1；`settings.js` 41 / 1；`notifications.js` 45 / 1；`db.js` 66 / re-export 11（末项 `export { migrateAiModelTypes } from './db/bootstrap.js'` 保证 bootstrap 求值在其余 db 子模块之后）。8 根均无 import/函数/类/分支/循环/try/IO/DB/模块级可变状态。`db.js` 处置证据：base 的 `migrateAiModelTypes` 包装（原 58–60 行）与模块级 `runMigrations(DB_BOOT_DEPS)`（原 62–63 行）移入 `src/db/bootstrap.js`（19 行），`runMigrations` 仍在导入期执行且仅一次（`test/db-boot.test.js` 与 `test/root-facade-s6-6b-1.test.js` 断言）。

已冻结归类（证据行号于 2026-11-24 HEAD `6096953` 逐行核对）：

| 文件 | 行数 | 白名单语句（行号） | 非白名单语句（行号 + 类型） | 结论 | 处置方向 / 批次 |
| --- | ---: | --- | --- | --- | --- |
| `src/errors.js` | 8 | 无 | 1–8 `class HttpError extends Error`；构造器赋值属逻辑 | 免债门面（S6-6b-3 完成：5 行、re-export 1、非白名单 0；类定义移 `src/infra/errors.js` 单副本） | 已完成；S6-6b-3 |
| `src/mcp-upstream.js` | 49 | import 2（5、6）、re-export 1（8）、`export const` 字面量 13（10–22） | 24–40 `Object.freeze` 引用常量（依赖注入容器）、41 工厂调用 `createMcpUpstream(...)`、43–49 解构导出 | 免债门面（S6-6b-3 完成：30 行、re-export 3、非白名单 0；13 常量移 `modules/mcp/upstream/constants.js`，deps/工厂/解构导出移 `bind.js`） | 已完成；S6-6b-3 |
| `src/legado.js` | 88 | import 2（8、9–13）、re-export 1（16）、`export const` 字面量 2（15、17） | 20–22 `stringifyBookSources`、25–88 `mergeBookSources`（业务函数） | 免债门面（S6-6b-3 完成：16 行、re-export 1、非白名单 0；stringify/merge 分段移 `modules/legado/core/merge.js`，`mergeBookSources` 64→≤60） | 已完成；S6-6b-3 |
| `src/legado-rules.js` | 114 | import 2（10、11–16）、re-export 1（18–32）、`export const` 字面量 1（34） | 37–39 `stringifyLegadoRules`、42–114 `mergeLegadoRules`；行数 >100 | 免债门面（S6-6b-3 完成：30 行、re-export 2、非白名单 0；stringify/merge 分段移 `modules/legado/rules/merge.js`，`mergeLegadoRules` 73→≤60） | 已完成；S6-6b-3 |
| `src/family.js` | 676 | import 9（9–24）、re-export 1（19）、`export const` 字面量 15（26–46） | 48–62 设置键/元数据集合、64–66 模块级状态、68–676 函数/冻结 deps 工厂调用/薄包装/解构导出 | 免债门面（S6-6b-3 完成：59 行、re-export 2、非白名单 0；实现按域迁 `src/modules/family/core/` 11 文件，13 处 SQL 随迁） | 已完成；S6-6b-3 |
| `src/holiday-fetch.js` | 276 | import 7（14–27）、`export const` 字面量 19（29–47） | 49–58 `refreshState`/`cacheVersion`、66–276 函数/冻结 deps 工厂调用/`__holidayFetchTest` | 免债门面（S6-6b-3 完成：40 行、re-export 1、非白名单 0；实现迁 `src/modules/holidays/core/index.js`，1 处 SQL 随迁） | 已完成；S6-6b-3 |
| `src/app.js` | 168 | import 37（1–37） | 39 `LOG_MODULE`、42–168 装配函数（`createApp` 等 5 个） | 免债门面（S6-6b-3 完成：5 行、re-export 1、非白名单 0；装配实现迁 `src/composition/app.js`，`COMPOSITION_ROOTS` 登记） | 已完成；S6-6b-3 |
| `src/profile.js` | 124 | import 3（1–8）、re-export 3（21–36）、`export const` 字面量 1（38） | 40–124 函数（默认配置/`{{BASE}}` 替换/版本快照） | 免债门面（S6-6b-3 完成：33 行、re-export 5 + 字面量 1、非白名单 0；函数迁 `src/modules/profile/core/index.js`） | 已完成；S6-6b-3 |
| `src/db.js` | 63 | import 4（1–4）、re-export 10（6、7、8、9、10–24、25、26–38、39–44、45–56） | 58–60 `migrateAiModelTypes` 包装函数、62–63 `Object.freeze` deps + 模块级 `runMigrations(...)` 启动调用 | 免债门面（S6-6b-1 完成：66 行、re-export 11、非白名单 0；包装/启动移入 `src/db/bootstrap.js`，证据见上） | 已完成；S6-6b-1 |

若用户认为「纯错误类型声明」应免债，可显式扩展白名单；默认按用户原文归债，本文档不自行放宽。

### 0.2 口径二：函数

- >60 行即债，全仓口径：`src/**`、`web/**`、`test/**`（含测试辅助/夹具）、`scripts/**`、`e2e/**`；不因测试辅助豁免。>190 行单独逐条列表。
- 61–190 行按文件聚合登记（文件 → 个数、最长函数、域、批次）；完整逐条清单由 §0.7 的冻结命令复现，不逐条入库。
- 当前基线：338 个（>190 的 7 个 + 61–190 的 331 个；非 test 160（src 0、web 154、tools 6）、test 171）；解析失败 0。base `84f88c1` 同口径复测 358（src 20、web 154、test 178、tools 6），S6-6b-1 分段 4 个后 −4；S6-6b-2 分段 5 个（`fetchRemoteText`/`buildBookSourceUniverse`/`buildItem`/`buildTvboxAggregateBody`/`buildTvboxMergedBody`）后 −5；S6-6b-3 分段 2 个（`mergeBookSources`/`mergeLegadoRules`）后 −2；S6-6c 分段 9 个（`normalizeOpmlContent`/`collectFeedItem`/`renderOpmlXml`/`runLiveEvaluation`/`runOfflineEvaluation`/`renderAdGuard`/`parseRuleSource`/`analyzeProxyRules`/`getClientStatus`）后 −9，src 9→0；旧记 357/361 为 S6-4/S6-0 时点值，S6-7 的 web 长函数行数变化导致 ±1，以本行为准。
- Q2 未裁决前按方案 A（统一 >60）：`.tsx` render 61–80 行共 153 个（全部为 web 域），按方案 A 计入债、按方案 B 不计债；该数不改变 flat 361。方案 A 与 `docs/coding-standards.md` §5「单 render 函数 ≤80」存在阈值冲突，待 S6-7 前统一（建议同批把 §5 render 上限收紧为 60，保持单一事实源）；本文档不擅自修改 §5。
- 不为达标删测试、压行或放阈值；拆分保持公共导出名/typeof/arity 与行为不变。

### 0.3 口径三：a11y

- jsx-a11y 警告按 rule id 分类计数（S5-3 快照 106 条 / 48 文件 / 9 规则 / 0 error；S6-7 起 0 条并转 error），只减不增。
- axe `critical`/`serious` 为高优债（S5-3 快照 critical 0、serious 7；S6-7 起基线清空、必须为 0）；`moderate`/`minor` 只登记（S5-3 快照 11 / 0，不新增）。
- S6-7 目标取严：critical/serious 0 且 jsx-a11y 0；基线条目与本节编号双向可检索，同一提交修改。

### 0.4 口径四：规模目标（S6 完成标准）

- `src` 下 >800 行文件 0；`.quality/size-exempt.json` 0 条；`.quality/layer-allowlist.json` 0 条。
- legacy 根表 0 待办：非门面根文件 0（全部 ≤100 纯门面或整迁）；免债门面可保留并单列。
- >60 行函数 0（全仓）；导入环保持 0。
- 与 S6-plan 完成标准 1–8 一一对应；两处阈值冲突一律取严（见 §9）。

### 0.5 长函数登记方式（冻结）

- >190：逐条 7 行，列文件、函数名#序号、起始行、行数、域、批次。
- 61–190：按文件聚合，每个有 >60 函数的文件一行（文件、个数、最长函数名+行数、域、批次）；表尾给总数 355 与域汇总；不逐条铺开。
- 非债项（仅 Q2=B 时可能存在）：`.tsx` render 61–80 行单列数量，不从 flat 362 中删除，避免统计口径混淆。
- 历史完成项（S4 已销项的 src >190 行函数）不以「待处理/待拆分」状态保留；只保留一行汇总，不逐条占表。
- `node:test` 的回调函数由 `parseFunctions` 记为 `(anonymous)#序号`（按出现顺序编号），不是用例标题；需要定位时按文件 + 起始行检索。

### 0.6 快照基准（冻结写法）

统计快照 2026-11-24；HEAD `6096953`（S6-Opt-6b）；最近发版 tag `v2.5.12` = `b28822b`；`origin/main` 落后 3 个未推送提交（`fee5fd2`、`985a567`、`6096953`）；工作区 clean；`package.json.version` = 2.5.12（以文件为准）。不得只写日期或只写旧快照 `f6205f6`。

### 0.7 统计命令（冻结形式，可复现）

所有命令只读；允许写 `/tmp`，不得在仓库生成临时文件；不新增仓库脚本。

**文件行数**（第 2、3 节）：

```bash
find src -name '*.js' -print0 | xargs -0 wc -l | sort -rn | head -7
# 输出摘要：1382 src/book-source-checks.js、1321 src/versions.js、1082 src/mcp.js、
# 998 src/audit-detail.js、808 src/subscription-checks.js、752 src/substore.js；src 合计 74155 行（total）
```

**全仓函数**（第 4 节）：在仓库根目录一次执行；基于 `scripts/lib/function-size.js` 的 `parseFunctions`（与 `check:size` 同源），用 `git ls-files` 枚举 `.js/.mjs/.cjs/.ts/.tsx`：

```bash
node --input-type=module -e '
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseFunctions } from "./scripts/lib/function-size.js";

// 全仓函数规模一次性统计（只读）：git ls-files 枚举 js/mjs/cjs/ts/tsx，
// 用 scripts/lib/function-size.js 的 parseFunctions（与 check:size 同源）算物理行数。
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter((f) => /\.(js|mjs|cjs|ts|tsx)$/.test(f));
const domainOf = (f) =>
  f.startsWith("src/") ? "src"
  : f.startsWith("web/") ? "web"
  : f.startsWith("test/") ? "test"
  : f.startsWith("e2e/") ? "e2e"
  : f.startsWith("scripts/") ? "scripts"
  : "other";
// 与 scripts/check-size.js 的 isRenderFunction 同口径：name 以 render 开头，或 .tsx 中大驼峰。
const isRender = (f, name) => name.startsWith("render") || (f.endsWith(".tsx") && /^[A-Z]/.test(name));
const fns = [];
const failures = [];
for (const file of files) {
  const result = parseFunctions(readFileSync(file, "utf8"), file);
  if (!result.ok) { failures.push(result.error); continue; }
  for (const fn of result.functions) {
    fns.push({ file, key: fn.key, start: fn.startLine, length: fn.length, domain: domainOf(file), render: isRender(file, fn.name) });
  }
}
const over190 = fns.filter((f) => f.length > 190).sort((a, b) => b.length - a.length || a.file.localeCompare(b.file));
const band = fns.filter((f) => f.length > 60 && f.length <= 190);
const byFile = new Map();
for (const f of band) {
  const row = byFile.get(f.file) || { file: f.file, domain: f.domain, count: 0, longest: f };
  row.count += 1;
  if (f.length > row.longest.length) row.longest = f;
  byFile.set(f.file, row);
}
const rows = [...byFile.values()].sort((a, b) => b.count - a.count || b.longest.length - a.longest.length || a.file.localeCompare(b.file));
const countBy = (list, key) => list.reduce((m, f) => ((m[f[key]] = (m[f[key]] || 0) + 1), m), {});
console.log("扫描文件数:", files.length, "解析失败:", failures.length);
if (failures.length) console.log(failures.join("\n"));
console.log("\n== >190 行函数（逐条） ==");
for (const f of over190) console.log(`${f.file} | ${f.key} | 起始 ${f.start} | ${f.length} 行 | ${f.domain}`);
console.log("\n>190 域汇总:", JSON.stringify(countBy(over190, "domain")), "合计", over190.length);
console.log("\n== 61-190 行函数（按文件聚合，个数降序） ==");
console.log("文件 | 个数 | 最长函数 | 域");
for (const r of rows) console.log(`${r.file} | ${r.count} | ${r.longest.key} ${r.longest.length} 行 | ${r.domain}`);
console.log("\n61-190 域汇总:", JSON.stringify(countBy(band, "domain")), "合计", band.length, "| 聚合文件数", rows.length);
console.log("\n>60 合计:", over190.length + band.length);
const tsxRender = band.filter((f) => f.file.endsWith(".tsx") && f.render);
const tsxRender61to80 = tsxRender.filter((f) => f.length <= 80);
const tsxRenderOver80 = tsxRender.filter((f) => f.length > 80);
console.log("\n== Q2 参考：.tsx render 61-80 行 ==");
console.log("数量:", tsxRender61to80.length, "（.tsx render 81-190 行另有", tsxRenderOver80.length, "个，本行不影响 flat 362）");
for (const f of tsxRender61to80.sort((a, b) => b.length - a.length || a.file.localeCompare(b.file))) console.log(`${f.file} | ${f.key} | ${f.length} 行`);
'
# 输出摘要：扫描文件数 1497、解析失败 0；>190 共 7 个（全部 test/）；
# 61–190 共 355 个 / 200 个文件（src 25、web 153、tools 6、test 171）；>60 合计 362；
# .tsx render 61–80 共 153 个（Q2 参考，不改变 flat 362）。
```

**根模块**（第 5 节）：

```bash
ls src/*.js | wc -l   # 30
```

**改动次数**（第 2、3、5 节）：`git log --oneline -- <file> | wc -l`；仓库可查历史自 2026-11-01 起，含未推送提交。

```bash
for f in src/book-source-checks.js src/versions.js src/mcp.js src/audit-detail.js src/subscription-checks.js src/aggregate-versions.js; do printf '%s %s\n' "$f" "$(git log --oneline -- "$f" | wc -l)"; done
# 输出摘要：book-source-checks 11、versions 10、mcp 10、audit-detail 8、subscription-checks 8、aggregate-versions 5
```

**豁免/白名单**（第 6 节）：

```bash
node -e '
const fs = require("fs");
const size = JSON.parse(fs.readFileSync(".quality/size-exempt.json", "utf8"));
const layer = JSON.parse(fs.readFileSync(".quality/layer-allowlist.json", "utf8"));
console.log("size-exempt:", Object.keys(size.files).length, "条");
for (const [f, v] of Object.entries(size.files)) console.log(`  ${f} maxLines=${v.maxLines} baseLines=${v.baseLines} task=${v.task}`);
console.log("layer-allowlist:", layer.entries.length, "条");
for (const e of layer.entries) console.log(`  ${e.from} -> ${e.to} task=${e.task}`);
'
# 输出摘要：size-exempt 2 条（book-source-checks 1382、subscription-checks 808）；
# layer-allowlist 7 条（lifecycle→auth/mcp-server/settings/substore；shutdown→db/family/logs）。
```

**a11y**（第 8 节）：

```bash
npx eslint . -f json -o /tmp/s6-0-eslint.json
node -e '
const data = require("/tmp/s6-0-eslint.json");
const rules = new Map(); const files = new Set(); let jsx = 0; let errors = 0; let warnings = 0;
for (const f of data) for (const m of f.messages) {
  if (m.severity === 2) errors++; else warnings++;
  if ((m.ruleId || "").startsWith("jsx-a11y/")) { jsx++; files.add(f.filePath); rules.set(m.ruleId, (rules.get(m.ruleId) || 0) + 1); }
}
console.log("files:", data.length, "errors:", errors, "warnings:", warnings, "jsx-a11y:", jsx, "files:", files.size, "rules:", rules.size);
for (const [r, n] of [...rules.entries()].sort((a, b) => b[1] - a[1])) console.log(r, n);
'
# 输出摘要：files 1497、errors 0、warnings 138、jsx-a11y 106、48 文件、9 规则；
# 分规则：label-has-for 52、label-has-associated-control 24、no-autofocus 12、
# click-events-have-key-events 7、no-static-element-interactions 4、
# no-noninteractive-element-interactions 3、no-noninteractive-tabindex 2、
# heading-has-content 1、media-has-caption 1。
```

**导入环**（第 7 节）：

```bash
node scripts/check-import-cycles.mjs
# 输出：导入环检查通过：扫描 1142 个文件，0 个导入环。
```

**快照**（§0.6）：

```bash
git rev-parse --short HEAD          # 6096953
git rev-list -n1 v2.5.12            # b28822b94586a602b30a4dcdf4d9f88c9108f4ee（短 b28822b）
git log --oneline origin/main..HEAD # 3 行：6096953、985a567、fee5fd2
```

注意：`v2.5.12` 是 annotated tag，取提交必须用 `git rev-list -n1 v2.5.12`；`git rev-parse --short v2.5.12` 返回 tag 对象 `f821f86`，不是提交。

**aggregate-versions SQL 数**（§10.1）：

```bash
grep -c '\.prepare(' src/aggregate-versions.js      # 0（S6-6 起 SQL 归 db 私有子域）
grep -c '\.prepare(' src/db/aggregate-versions.js   # 11
```

### 0.8 仓库外计划引用（冻结写法）

- `S6-plan.md`（仓库外只读计划，定稿 2026-11-24）：`/data/myProject/feishubot/plans/subdeck-remediation-2026-11-14/S6-plan.md`。
- 不写成 Markdown 链接（`docs:check` 会按仓库内相对路径校验并报 D007）；不复制计划全文，只摘要批次表与完成标准。
- 数字、口径、分类的唯一在库事实源是本页；计划更新不自动改本页，需另立任务。

## 1. 拆分顺序（S4 历史记录）

> 本节保留 2026-11-14 快照的 S4 历史拆分顺序与改动次数，仅用于追溯；S6 的拆分优先级以第 5 节根表（2026-11-24 刷新、按改动次数降序）与第 9 节批次表为准，不再沿用本节数字。

依据：按 git 改动次数从高到低（改动越频繁，拆分收益越大、继续恶化风险越高）；同频次按行数从大到小。仓库可查历史自 2026-11-01 起。

1. `src/db.js`（30 次，**已完成**：S4-8/S4-9 两批归位 `src/db/`，门面 51 行；S6-6 追加 re-export 后 63 行，见 §0.1/§5）→ 2. `src/resources.js`（25）→ 3. `src/aggregates.js`（24）→ 4. `src/logs.js`（17）→ 5. `src/tvbox.js`（10，导入环已在 S3-1b 解开）→ 6. `src/substore.js`（9）→ 7. `src/versions.js`（7）→ 8. `src/notifications.js`（7）→ 9. `src/audit-detail.js`（6）→ 10. `src/book-source-checks.js`（5）→ 11. `src/mcp.js`（5）→ 12. `src/family.js`（4）→ 13. `src/profile.js`（3）→ 14. `src/mcp-gateway.js`（3，**已完成**：S4-20 整迁 `src/modules/mcp/gateway/`）→ 15. `src/subscription-checks.js`（2）→ 16. `src/tvbox-checks.js`（1，**已完成**：S4-22 拆出探测安全链/预览与 run 生命周期，门面 400 行）→ 17. `src/mcp-upstream.js`（1，**已完成**：S4-20 整迁 `src/modules/mcp/upstream/`）→ 18. `src/holiday-fetch.js`（1，**已完成**：S4-23 拆出解析/拉取/窗口缓存并整迁 infra 假日三文件，门面 276 行）。

长函数随所在文件一起拆；不在上表中的文件（`src/tvbox-aggregates.js`）的长函数在改动该文件时先拆。

## 2. src 下 >1000 行文件（0 个）

数字由 §0.7「文件行数」命令复现；行数 = `wc -l`，改动次数 = `git log --oneline -- <file> | wc -l`。S6-1~3 的 ≤800 是行数中间门槛；根表销项仍以 ≤100 纯门面或整迁为准（见 §9）。

S6-3 把 `src/mcp.js` 从 1082 行拆至 220 行；S6-4 把 `src/audit-detail.js` 998→503、`src/subscription-checks.js` 808→461 行；S6-6b-1 把 8 个高频根（`mcp-server`/`db`/`resources`/`aggregates`/`logs`/`substore`/`notifications`/`settings`）收敛为 ≤100 行纯门面（36/66/40/34/26/38/45/41）。S6-6b-2 把体检/版本/TVBox 组 8 根（`tvbox`/`book-source-checks`/`versions`/`mcp`/`audit-detail`/`subscription-checks`/`tvbox-checks`/`tvbox-aggregates`，base 3424 行）收敛为 ≤100 行纯门面（30/56/34/76/45/35/49/20）。至此 src 下已无 >800 行文件，下一档为 §5 的 600–800 行文件（如 `src/family.js` 676 行，归 S6-6b-3）。

## 3. src 下 800–1000 行文件（0 个）

S6-4 已把最后两个 800–1000 行文件拆出：`src/audit-detail.js` 998→503、`src/subscription-checks.js` 808→461，分别移入 `src/modules/audit-detail/core/` 与 `src/modules/subscription-checks/core/`（见 §1/§5）。本节暂无条目。

## 4. 长函数（全仓 >60 行，338 个）

统计口径见 §0.2/§0.7：`git ls-files` 枚举 1497 个 `.js/.mjs/.cjs/.ts/.tsx`，`parseFunctions` 算物理行数，解析失败 0。历史完成项：S4 已销项的 src >190 行函数（旧表 14 行——`db`、`logs`、`profile`×2、`aggregates`、`tvbox`、`resources`×4、`book-source-checks`、`tvbox-aggregates`、`notifications`、`mcp`）均已标「已完成」，本文档只保留本行汇总，不逐条占表；旧口径称 13 个、旧表实列 14 行，差异属历史计数笔误，不影响当前 361 基线。S6-1 把 `itemFromEntry#0`（79 行）迁入 `src/modules/book-source-checks/overview/` 并分段（最长 30 行），>60 计数 362→361。S6-2 把 `computeVersionSummary#0`（74 行）迁入 `src/modules/versions/summary/` 并按原求值顺序/返回键序分段（最长 58 行），>60 计数 361→360。S6-3 把 `saveAggregationToolPrefs#0`（69 行）迁入 `src/modules/mcp/core/prefs.js` 并按原求值顺序/异常/返回键序分段（25 行；分段 helper `collectAggregationToolChanges` 48 行），>60 计数 360→359。S6-4 把 `getSubscriptionCheckOverview#0`（101 行）与 `getSubscriptionCheckDetail#0`（82 行）迁入 `src/modules/subscription-checks/core/overview.js` 并按原求值顺序/异常文案/返回键序分段（43/51 行），>60 计数 359→357（`buildItem#0` 113 行留根，归 S6-6c）。S6-6b-1 把 `updateMcpToolPrefs#0`（78 行）、`builtinMcpServerItem#0`（71 行）迁入 `src/modules/mcp-server/core/{tool-prefs,builtin-server}.js` 并分段（14/54 行），把 `renderPublicContent#0`（93 行）、`computeStats#0`（79 行）迁入 `src/modules/resources/core/content.js` 并分段（27/29 行），>60 计数 358→354（base 同口径复测 358；旧记 357 为 S6-4 时点值，S6-7 a11y 改造后 web 行数变化 +1）。S6-6b-2 把 `fetchRemoteText#0`（66 行）迁入 `src/modules/tvbox/core/fetch.js`（拆 `requestOnce`）、`buildBookSourceUniverse#0`（73 行）迁入 `src/modules/book-source-checks/core/universe.js`（拆选择/收集两段）、`buildItem#0`（113 行）迁入 `src/modules/subscription-checks/core/item.js`（拆 context/流量/到期/阈值/TTFB/状态/限频/组装）、`buildTvboxAggregateBody#0`（85 行）与 `buildTvboxMergedBody#0`（64 行）迁入 `src/modules/tvbox-aggregates/core/{aggregate-body,merged-body}.js`（拆缓存命中/任务构建），每段 ≤60，>60 计数 354→349（src 16→11）。S6-6b-3 把 `mergeBookSources#0`（64 行）与 `mergeLegadoRules#0`（73 行）随根门面化迁入 `src/modules/legado/core/merge.js` 与 `src/modules/legado/rules/merge.js` 并按原求值顺序/异常文案/返回键序分段（收集/错误/组装，每段 ≤60），>60 计数 349→347（src 11→9）。S6-6c 对 src 剩余 9 个函数（`normalizeOpmlContent`、`feeds.forEach` 匿名回调提为 `collectFeedItem`、`renderOpmlXml`、`runLiveEvaluation`、`runOfflineEvaluation`、`renderAdGuard`、`parseRuleSource`、`analyzeProxyRules`、`getClientStatus`）全部在原文件内分段（导出名/typeof/arity、错误与 warning 文案及顺序、SQL 与返回键序不变；新增 helper 最长 45 行；`src/modules/proxy/service.js` 577→597 行仍 ≤600），>60 计数 347→338（src 9→0）。

### 4.1 >190 行函数（7 个，全部在 test/）

| 文件 | 函数名#序号 | 起始行 | 行数 | 域 | 批次 |
| --- | --- | ---: | ---: | --- | --- |
| `test/ai-gateway-http.test.js` | `(anonymous)#5` | 109 | 1061 | test | S6-7c |
| `test/ai-gateway-http.test.js` | `(anonymous)#6` | 110 | 829 | test | S6-7c |
| `test/ai-gateway-http.test.js` | `(anonymous)#8` | 115 | 823 | test | S6-7c |
| `test/ai-gateway-nonchat-http.test.js` | `(anonymous)#12` | 232 | 330 | test | S6-7c |
| `test/ai-gateway-http.test.js` | `(anonymous)#103` | 3640 | 238 | test | S6-7c |
| `test/profile-api.test.js` | `(anonymous)#12` | 168 | 207 | test | S6-7c |
| `test/versions.test.js` | `(anonymous)#23` | 371 | 201 | test | S6-7c |

> 7 条均为测试辅助匿名回调（`(anonymous)#序号`）：5 条为 `node:test` 用例回调，`test/ai-gateway-http.test.js` 的 `#6`、`#8` 分别为 `http.createServer` 与 `req.on('end')` 回调。分布：`test/ai-gateway-http.test.js` 4 条（1061/829/823/238）、`test/ai-gateway-nonchat-http.test.js` 1 条（330）、`test/profile-api.test.js` 1 条（207）、`test/versions.test.js` 1 条（201）。>190 域汇总：test 7；合计 7。

### 4.2 61–190 行函数（331 个 / 185 个文件，按文件聚合）

每个有 >60 行函数的文件一行；最长函数取该文件 61–190 区间内的最长者。完整逐条清单用 §0.7 的冻结命令复现，不逐条入库。批次：src → S6-6c、web → S6-7b、test/tools → S6-7c（tools/ 属脚本类，归 S6-7c）。S6-6b-1 删除 `src/resources.js`、`src/mcp-server.js` 两行（4 个长函数分段后均 ≤60，根门面已无函数），文件数 198→196；base `84f88c1` 复测 61–190 区间 351 个（本批 −4 → 347），S6-7 后 web 三个文件的行数/个数变化（`tools-dialog-body`、`server-cards`、`client-rename-dialog`）已随本行同步。S6-6b-2 删除 `src/tvbox.js`、`src/book-source-checks.js`、`src/subscription-checks.js`、`src/tvbox-aggregates.js` 四行（5 个长函数分段后均 ≤60），个数 347→342、文件数 196→192。S6-6b-3 删除 `src/legado.js`、`src/legado-rules.js` 两行（2 个长函数分段后均 ≤60），个数 342→340、文件数 192→190。S6-6c 删除 `src/shared/opml.js`、`src/modules/resources/source-eval.js`、`src/modules/rule-formats/service.js`、`src/modules/proxy/service.js`、`src/modules/clients/client-guide.js` 五行（9 个长函数分段后均 ≤60），个数 340→331、文件数 190→185。

| 文件 | 个数 | 最长函数（行数） | 域 | 批次 |
| --- | ---: | --- | --- | --- |
| `test/ai-gateway.test.js` | 10 | `(anonymous)#111` 171 | test | S6-7c |
| `test/ai-gateway-http.test.js` | 9 | `(anonymous)#68` 190 | test | S6-7c |
| `test/aggregates.test.js` | 8 | `(anonymous)#15` 189 | test | S6-7c |
| `test/audit-detail-api.test.js` | 8 | `(anonymous)#27` 157 | test | S6-7c |
| `test/versions.test.js` | 8 | `(anonymous)#1` 145 | test | S6-7c |
| `test/mcp-endpoints.test.js` | 7 | `(anonymous)#19` 104 | test | S6-7c |
| `test/ai-tts-providers.test.js` | 7 | `(anonymous)#35` 97 | test | S6-7c |
| `test/versions-api.test.js` | 6 | `(anonymous)#13` 160 | test | S6-7c |
| `test/audit-detail.test.js` | 6 | `(anonymous)#15` 149 | test | S6-7c |
| `test/book-source-checks.test.js` | 6 | `(anonymous)#63` 121 | test | S6-7c |
| `test/w2-remaining-api.test.js` | 5 | `(anonymous)#19` 164 | test | S6-7c |
| `test/ai-pricing.test.js` | 5 | `(anonymous)#1` 125 | test | S6-7c |
| `test/logs.test.js` | 5 | `(anonymous)#37` 109 | test | S6-7c |
| `test/ai-pricing-api.test.js` | 4 | `(anonymous)#21` 162 | test | S6-7c |
| `test/ai-billing-units.test.js` | 4 | `(anonymous)#14` 153 | test | S6-7c |
| `test/ai-tools-p0.test.js` | 4 | `(anonymous)#18` 97 | test | S6-7c |
| `test/ai-protocol.test.js` | 4 | `(anonymous)#40` 95 | test | S6-7c |
| `test/notification-channels-new.test.js` | 4 | `(anonymous)#25` 86 | test | S6-7c |
| `web/src/pages/aggregates/profile-editor-parts.tsx` | 4 | `ProfileEditorHeader#0` 74 | web | S6-7b |
| `test/ai-tools.test.js` | 4 | `(anonymous)#26` 72 | test | S6-7c |
| `test/ai-speech-gateway.test.js` | 3 | `(anonymous)#63` 121 | test | S6-7c |
| `test/ai-expression.test.js` | 3 | `(anonymous)#35` 104 | test | S6-7c |
| `test/book-source-checks-api.test.js` | 3 | `(anonymous)#17` 91 | test | S6-7c |
| `test/subscription-access-token-api.test.js` | 3 | `startFakeEngine#0` 85 | test | S6-7c |
| `web/src/pages/settings/notify/channel-type-extra-fields.tsx` | 3 | `NtfyOptionsFields#0` 80 | web | S6-7b |
| `web/src/pages/services/status-page-panel.tsx` | 3 | `StatusPagePanel#0` 77 | web | S6-7b |
| `test/ai-budget-e2e.test.js` | 3 | `(anonymous)#8` 76 | test | S6-7c |
| `web/src/pages/mcp/servers/server-cards.tsx` | 2 | `BuiltinServerCard#0` 76 | web | S6-7b |
| `web/src/pages/aggregates/ai-gateway-dialog.tsx` | 3 | `TokenPanel#0` 73 | web | S6-7b |
| `test/ai-gateway-nonchat-http.test.js` | 2 | `(anonymous)#13` 141 | test | S6-7c |
| `test/migration-130.test.js` | 2 | `(anonymous)#7` 132 | test | S6-7c |
| `test/ai-resource.test.js` | 2 | `(anonymous)#26` 101 | test | S6-7c |
| `test/ai-budget.test.js` | 2 | `(anonymous)#12` 98 | test | S6-7c |
| `test/notifications-api.test.js` | 2 | `(anonymous)#23` 92 | test | S6-7c |
| `test/family-api.test.js` | 2 | `(anonymous)#24` 91 | test | S6-7c |
| `test/mcp-upstream-resilience.test.js` | 2 | `startSseUpstream#0` 84 | test | S6-7c |
| `web/src/components/mcp/token-dialog.tsx` | 2 | `McpTokenDialog#0` 80 | web | S6-7b |
| `web/src/pages/ai/ai-action-card.tsx` | 2 | `AiActionCard#0` 80 | web | S6-7b |
| `web/src/pages/resources/editor/resource-settings-dialog.tsx` | 2 | `SourceFields#0` 80 | web | S6-7b |
| `web/src/pages/aggregates/aggregate-card.tsx` | 2 | `AggregateTypeAction#0` 79 | web | S6-7b |
| `web/src/components/mcp/export-dialog.tsx` | 2 | `McpExportDialog#0` 77 | web | S6-7b |
| `web/src/pages/resources/list/resources-page-list.tsx` | 2 | `ResourcesEmptyState#0` 77 | web | S6-7b |
| `web/src/pages/aggregates/aggregate-editor-parts.tsx` | 2 | `EditorBody#0` 76 | web | S6-7b |
| `web/src/pages/aggregates/profile-list-sections.tsx` | 2 | `ProfileSubscriptionsSection#0` 76 | web | S6-7b |
| `web/src/pages/mcp/servers/server-editor-fields.tsx` | 2 | `IdentityFields#0` 76 | web | S6-7b |
| `tools/fixture-audit.mjs` | 2 | `buildChecks#0` 75 | other | S6-7c |
| `web/src/components/common/secret-field.tsx` | 2 | `SecretInput#0` 75 | web | S6-7b |
| `test/profile.test.js` | 2 | `(anonymous)#17` 74 | test | S6-7c |
| `web/src/pages/aggregates/aggregates-page.tsx` | 2 | `AggregatesPageDialogs#0` 74 | web | S6-7b |
| `web/src/pages/mcp/aggregations/member-editor-fields.tsx` | 2 | `MemberIdentityFields#0` 74 | web | S6-7b |
| `web/src/pages/resources/editor/editor-page-view.tsx` | 2 | `EditorPageView#0` 71 | web | S6-7b |
| `test/conditional-request.test.js` | 2 | `(anonymous)#14` 70 | test | S6-7c |
| `web/src/pages/aggregates/profile-sections.tsx` | 2 | `ProfileBaseSection#0` 69 | web | S6-7b |
| `test/tvbox-checks-api.test.js` | 2 | `(anonymous)#12` 68 | test | S6-7c |
| `web/src/pages/aggregates/aggregate-link-dialog.tsx` | 2 | `SubstoreFormats#0` 65 | web | S6-7b |
| `web/src/pages/aggregates/kind-fields-ai.tsx` | 2 | `AiModelRow#0` 65 | web | S6-7b |
| `web/src/components/mcp/tools-dialog-parts.tsx` | 2 | `ToolRow#0` 63 | web | S6-7b |
| `web/src/pages/resources/ai-model/upstream-keys-panel.tsx` | 2 | `KeyRow#0` 61 | web | S6-7b |
| `test/ai-legacy-migration-http.test.js` | 1 | `(anonymous)#10` 184 | test | S6-7c |
| `test/ai-gateway-alerts-e2e.test.js` | 1 | `(anonymous)#5` 144 | test | S6-7c |
| `test/family-status-page-clear.test.js` | 1 | `(anonymous)#13` 136 | test | S6-7c |
| `test/mcp-migration.test.js` | 1 | `(anonymous)#7` 132 | test | S6-7c |
| `test/mcp-delete-atomicity.test.js` | 1 | `(anonymous)#3` 117 | test | S6-7c |
| `test/ai-model-types.test.js` | 1 | `(anonymous)#25` 109 | test | S6-7c |
| `test/ai-video-gateway.test.js` | 1 | `(anonymous)#23` 97 | test | S6-7c |
| `test/subscription-checks.test.js` | 1 | `(anonymous)#17` 93 | test | S6-7c |
| `test/book-source-checks-export.test.js` | 1 | `(anonymous)#3` 90 | test | S6-7c |
| `test/profile-api.test.js` | 1 | `(anonymous)#16` 86 | test | S6-7c |
| `test/client-guide-api.test.js` | 1 | `(anonymous)#22` 80 | test | S6-7c |
| `tools/fixture/audit-content.mjs` | 1 | `auditSettingsValues#0` 80 | other | S6-7c |
| `web/src/pages/aggregates/aggregate-editor-dialog.tsx` | 1 | `AggregateEditorDialog#0` 80 | web | S6-7b |
| `web/src/pages/resources/list/new-resource-dialog.tsx` | 1 | `NewResourceDialog#0` 80 | web | S6-7b |
| `test/ai-token-stats.test.js` | 1 | `(anonymous)#15` 79 | test | S6-7c |
| `test/ai-tts-audition.test.js` | 1 | `(anonymous)#6` 79 | test | S6-7c |
| `web/src/pages/services/family-history-dialog.tsx` | 1 | `HistoryPanel#0` 79 | web | S6-7b |
| `web/src/pages/settings/notify/channel-row.tsx` | 1 | `ChannelRow#0` 79 | web | S6-7b |
| `test/ai-channel-stats.test.js` | 1 | `(anonymous)#1` 78 | test | S6-7c |
| `tools/fixture-snapshot.mjs` | 1 | `generateFixture#0` 78 | other | S6-7c |
| `web/src/pages/resources/ai-model/capability-picker.tsx` | 1 | `CapabilityPicker#0` 78 | web | S6-7b |
| `web/src/pages/resources/list/resource-card.tsx` | 1 | `ResourceCard#0` 78 | web | S6-7b |
| `web/src/components/common/copy-button.tsx` | 1 | `CopyButton#0` 77 | web | S6-7b |
| `web/src/pages/services/family-service-dialog.tsx` | 1 | `FamilyServiceInputs#0` 77 | web | S6-7b |
| `web/src/components/common/data-table.tsx` | 1 | `DataTable#0` 76 | web | S6-7b |
| `web/src/pages/aggregates/selector-list.tsx` | 1 | `SelectorList#0` 76 | web | S6-7b |
| `web/src/pages/mcp/aggregations/member-list.tsx` | 1 | `MemberRow#0` 76 | web | S6-7b |
| `web/src/pages/resources/list/resources-page-content.tsx` | 1 | `ResourcesPageContent#0` 76 | web | S6-7b |
| `web/src/pages/services/client-rename-dialog.tsx` | 2 | `ClientRenameDialog#0` 76 | web | S6-7b |
| `tools/feishu-pipeline.mjs` | 1 | `validateRequest#0` 75 | other | S6-7c |
| `web/src/pages/resources/editor/editor-inspector.tsx` | 1 | `EditorInspector#0` 75 | web | S6-7b |
| `test/ai-budget-config.test.js` | 1 | `(anonymous)#3` 74 | test | S6-7c |
| `test/fixtures/mcp-mock-stdio.mjs` | 1 | `handle#0` 74 | test | S6-7c |
| `web/src/components/mcp/tool-test-call-dialog.tsx` | 1 | `McpToolTestCallDialog#0` 74 | web | S6-7b |
| `web/src/pages/resources/ai-model/billing/pricing-preview-panel.tsx` | 1 | `ExpressionPreview#0` 74 | web | S6-7b |
| `web/src/pages/services/clients-section.tsx` | 1 | `ClientsSection#0` 74 | web | S6-7b |
| `web/src/pages/logs/logs-page.tsx` | 1 | `LogsPage#0` 73 | web | S6-7b |
| `web/src/pages/resources/editor/tvbox/tvbox-detail-dialog.tsx` | 1 | `ChecksTable#0` 73 | web | S6-7b |
| `web/src/pages/settings/service/retention-panel.tsx` | 1 | `RetentionPanel#0` 73 | web | S6-7b |
| `web/src/components/common/data-table-parts.tsx` | 1 | `TableBody#0` 72 | web | S6-7b |
| `web/src/components/mcp/tools-dialog.tsx` | 1 | `McpToolsDialog#0` 72 | web | S6-7b |
| `web/src/pages/aggregates/profile-preview-section.tsx` | 1 | `ProfilePreviewSection#0` 72 | web | S6-7b |
| `web/src/pages/ai/ai-settings-dialog.tsx` | 1 | `AiSettingsDialog#0` 72 | web | S6-7b |
| `web/src/pages/login/login-forms.tsx` | 1 | `SetupForm#0` 72 | web | S6-7b |
| `web/src/pages/resources/editor/book-source/book-source-detail-dialog.tsx` | 1 | `BookSourceDetailDialog#0` 72 | web | S6-7b |
| `web/src/pages/resources/editor/book-source/book-source-history-dialog.tsx` | 1 | `BookSourceHistoryDialog#0` 72 | web | S6-7b |
| `web/src/pages/services/family-service-list.tsx` | 1 | `FamilyServiceList#0` 72 | web | S6-7b |
| `web/src/components/access/access-wizard-surface.tsx` | 1 | `WizardSurface#0` 71 | web | S6-7b |
| `web/src/pages/resources/list/resources-page-toolbar.tsx` | 1 | `ResourcesPageToolbar#0` 71 | web | S6-7b |
| `web/src/components/common/confirm-dialog.tsx` | 1 | `ConfirmDialog#0` 70 | web | S6-7b |
| `web/src/components/common/page-header.tsx` | 1 | `PageHeader#0` 70 | web | S6-7b |
| `web/src/pages/logs/ai-budget-panel.tsx` | 1 | `AiBudgetPanel#0` 70 | web | S6-7b |
| `web/src/pages/resources/book-source-check-panel.tsx` | 1 | `BookSourcePanelShell#0` 70 | web | S6-7b |
| `web/src/pages/resources/editor/editor-toolbar.tsx` | 1 | `ContentActions#0` 70 | web | S6-7b |
| `web/src/pages/resources/editor/tvbox/tvbox-dialogs.tsx` | 1 | `TvboxStartDialog#0` 70 | web | S6-7b |
| `web/src/pages/resources/list/new-resource-ai-fields.tsx` | 1 | `AiSecretFields#0` 70 | web | S6-7b |
| `web/src/pages/settings/ai-budget/ai-budget-section.tsx` | 1 | `AiBudgetSection#0` 70 | web | S6-7b |
| `web/src/pages/settings/appearance/password-panel.tsx` | 1 | `CredentialFields#0` 70 | web | S6-7b |
| `web/src/pages/settings/notify/channel-type-fields.tsx` | 1 | `WebhookFields#0` 70 | web | S6-7b |
| `test/settings-migration-api.test.js` | 1 | `(anonymous)#10` 69 | test | S6-7c |
| `web/src/components/common/secret-field-stored.tsx` | 1 | `StoredSecret#0` 69 | web | S6-7b |
| `web/src/components/mcp/check-result-dialog.tsx` | 1 | `CheckResultDialog#0` 69 | web | S6-7b |
| `web/src/pages/aggregates/profile-groups-section.tsx` | 1 | `GroupCard#0` 69 | web | S6-7b |
| `web/src/pages/ai/ai-settings-fields.tsx` | 1 | `AiThinkingFields#0` 69 | web | S6-7b |
| `web/src/pages/login/login-fields.tsx` | 1 | `PasswordField#0` 69 | web | S6-7b |
| `web/src/pages/logs/log-settings-dialog.tsx` | 1 | `RetentionSettingsForm#0` 69 | web | S6-7b |
| `web/src/pages/resources/editor/opml-editor.tsx` | 1 | `OpmlEditor#0` 69 | web | S6-7b |
| `web/src/app/app-shell.tsx` | 1 | `AppShell#0` 68 | web | S6-7b |
| `web/src/components/common/section-nav.tsx` | 1 | `SectionNav#0` 68 | web | S6-7b |
| `web/src/pages/aggregates/kind-fields-tvbox.tsx` | 1 | `TvboxFields#0` 68 | web | S6-7b |
| `web/src/pages/ai/ai-new-resource-card.tsx` | 1 | `AiNewResourceCard#0` 68 | web | S6-7b |
| `web/src/pages/logs/access-filters.tsx` | 1 | `AccessFilters#0` 68 | web | S6-7b |
| `web/src/pages/resources/list/validation-banner.tsx` | 1 | `ValidationBanner#0` 68 | web | S6-7b |
| `web/src/pages/settings/ai-billing/holiday-remote-panel.tsx` | 1 | `RemoteControls#0` 68 | web | S6-7b |
| `test/tvbox.test.js` | 1 | `(anonymous)#20` 67 | test | S6-7c |
| `web/src/components/common/endpoint-row-editor.tsx` | 1 | `EndpointRowEditor#0` 67 | web | S6-7b |
| `web/src/components/common/loading-state.tsx` | 1 | `LoadingState#0` 67 | web | S6-7b |
| `web/src/components/mcp/check-feedback.tsx` | 1 | `CheckFeedbackPanel#0` 67 | web | S6-7b |
| `web/src/pages/mcp/aggregations/aggregation-editor-dialog.tsx` | 1 | `AggregationEditorFields#0` 67 | web | S6-7b |
| `web/src/pages/resources/ai-model/api-key-field.tsx` | 1 | `StoredKeyPanel#0` 67 | web | S6-7b |
| `web/src/pages/resources/ai-model/test-result-panel.tsx` | 1 | `ResultSummary#0` 67 | web | S6-7b |
| `web/src/pages/resources/editor/book-source/book-source-list.tsx` | 1 | `BookSourceRow#0` 67 | web | S6-7b |
| `web/src/pages/resources/list/new-resource-fields.tsx` | 1 | `NewResourceFields#0` 67 | web | S6-7b |
| `test/fixtures/mcp-mock-http.mjs` | 1 | `(anonymous)#0` 66 | test | S6-7c |
| `web/src/components/access/access-wizard-parts.tsx` | 1 | `PrimaryGuidePanel#0` 66 | web | S6-7b |
| `web/src/pages/aggregates/profile-editor-screen.tsx` | 1 | `ProfileEditorScreen#0` 66 | web | S6-7b |
| `web/src/pages/login/login-page.tsx` | 1 | `LoginPage#0` 66 | web | S6-7b |
| `web/src/pages/settings/notify/notify-policy-panel.tsx` | 1 | `NotifyPolicyPanel#0` 66 | web | S6-7b |
| `web/src/pages/resources/ai-model/editor-header-actions.tsx` | 1 | `HeaderButtons#0` 65 | web | S6-7b |
| `web/src/pages/resources/list/availability-dialog.tsx` | 1 | `AvailabilityDialog#0` 65 | web | S6-7b |
| `web/src/pages/settings/notify/channel-dialog.tsx` | 1 | `ChannelDialogForm#0` 65 | web | S6-7b |
| `test/ai-tts-migration.test.js` | 1 | `(anonymous)#4` 64 | test | S6-7c |
| `web/src/app/shell-footer.tsx` | 1 | `ShellFooter#0` 64 | web | S6-7b |
| `web/src/components/common/search-input.tsx` | 1 | `SearchInput#0` 64 | web | S6-7b |
| `web/src/pages/aggregates/aggregate-grid.tsx` | 1 | `GridBody#0` 64 | web | S6-7b |
| `web/src/pages/aggregates/kind-fields-book-source.tsx` | 1 | `BookSourceFields#0` 64 | web | S6-7b |
| `web/src/pages/aggregates/kind-fields-rules.tsx` | 1 | `RulesBehaviorFields#0` 64 | web | S6-7b |
| `web/src/pages/aggregates/subscription-editor-sheet.tsx` | 1 | `SubscriptionEditorSheet#0` 64 | web | S6-7b |
| `web/src/pages/ai/ai-message-item.tsx` | 1 | `AiAssistantDetails#0` 64 | web | S6-7b |
| `web/src/pages/settings/service/filing-panel.tsx` | 1 | `FilingPanel#0` 64 | web | S6-7b |
| `web/src/components/common/filter-bar.tsx` | 1 | `FilterBar#0` 63 | web | S6-7b |
| `web/src/components/common/form-field.tsx` | 1 | `FormField#0` 63 | web | S6-7b |
| `web/src/components/mcp/tool-test-call-fields.tsx` | 1 | `SchemaFieldControl#0` 63 | web | S6-7b |
| `web/src/pages/aggregates/subscription-editor-form.tsx` | 1 | `SubscriptionTokenFields#0` 63 | web | S6-7b |
| `web/src/pages/aggregates/subscription-list.tsx` | 1 | `SubscriptionRow#0` 63 | web | S6-7b |
| `web/src/pages/logs/audit-logs-tab.tsx` | 1 | `AuditLogsTab#0` 63 | web | S6-7b |
| `web/src/pages/resources/ai-model/tts-config-fields.tsx` | 1 | `TtsProviderFields#0` 63 | web | S6-7b |
| `web/src/pages/resources/editor/book-source/book-source-start-dialog.tsx` | 1 | `BookSourceStartDialog#0` 63 | web | S6-7b |
| `web/src/pages/resources/editor/editor-bar.tsx` | 1 | `EditorMoreMenu#0` 63 | web | S6-7b |
| `web/src/pages/resources/editor/version-history/version-list.tsx` | 1 | `VersionList#0` 63 | web | S6-7b |
| `web/src/pages/resources/tvbox-check-panel.tsx` | 1 | `TvboxPanelShell#0` 63 | web | S6-7b |
| `web/src/pages/services/family-services-section.tsx` | 1 | `FamilyServicesSection#0` 63 | web | S6-7b |
| `test/ai-nonchat-gateway.test.js` | 1 | `(anonymous)#26` 62 | test | S6-7c |
| `test/legado.test.js` | 1 | `(anonymous)#24` 62 | test | S6-7c |
| `tools/fixture/mask-settings-resources.mjs` | 1 | `maskSettingRow#0` 62 | other | S6-7c |
| `web/src/components/access/access-wizard.tsx` | 1 | `AccessWizard#0` 62 | web | S6-7b |
| `web/src/components/mcp/tools-dialog-body.tsx` | 2 | `ToolsBodyContent#0` 62 | web | S6-7b |
| `web/src/pages/mcp/aggregations/aggregation-card.tsx` | 1 | `McpCardActions#0` 62 | web | S6-7b |
| `web/src/pages/resources/ai-model/billing/unit-pricing-fields.tsx` | 1 | `UnitPricingFields#0` 62 | web | S6-7b |
| `web/src/components/common/chart-data-table.tsx` | 1 | `ChartDataTable#0` 61 | web | S6-7b |
| `web/src/components/common/one-time-secret.tsx` | 1 | `OneTimeSecret#0` 61 | web | S6-7b |
| `web/src/components/mcp/token-scope-cell.tsx` | 1 | `TokenScopeCell#0` 61 | web | S6-7b |
| `web/src/pages/ai/ai-compose.tsx` | 1 | `AiCompose#0` 61 | web | S6-7b |
| `web/src/pages/logs/notification-logs-tab.tsx` | 1 | `NotificationLogsTab#0` 61 | web | S6-7b |
| `web/src/pages/mcp/servers/mcp-resources-view.tsx` | 1 | `McpResourcesView#0` 61 | web | S6-7b |
| `web/src/pages/resources/editor/editor-page-dialogs.tsx` | 1 | `EditorSettingsDialogs#0` 61 | web | S6-7b |
| `web/src/pages/settings/service/validation-panel.tsx` | 1 | `ValidationPanel#0` 61 | web | S6-7b |

> 61–190 域汇总：src 0、web 154、tools 6、test 171；非 test 160 + test 171 = 331；聚合文件数 185；>60 合计 338（7 + 331）；解析失败 0。`.tsx` render 61–80 共 153 个（全部为 web 域，Q2 参考；Q2=A 计入债、Q2=B 不计债，flat 338 不变）。

## 5. legacy 根模块（`src/*.js`，30 个）

`ls src/*.js | wc -l` = 30。分类：免债纯门面 30 个 + 债 0 个；本批销项最后 8 个非门面根（base：≤100 行含逻辑 3 个 `errors` 8、`mcp-upstream` 49、`legado` 88；>100 行 5 个 `family` 676、`holiday-fetch` 276、`app` 168、`profile` 124、`legado-rules` 114），30 + 0 = 30。00 记录「纯门面 6 个（含 `db`）」；本页按 §0.1 四条曾把 `src/db.js` 归债（58–60 行包装函数、62–63 行模块级启动调用），S6-6b-1 已移入 `src/db/bootstrap.js` 转免债门面（66 行，证据见 §0.1）；S6-6 后 `aggregate-versions` 由债转免债门面（27 行）。S6-6b-1 一次销项本表 8 行（`mcp-server`/`db`/`resources`/`aggregates`/`logs`/`substore`/`notifications`/`settings`），免债门面 6→14、债 24→16。S6-6b-2 再销项 8 行（`tvbox`/`book-source-checks`/`versions`/`mcp`/`audit-detail`/`subscription-checks`/`tvbox-checks`/`tvbox-aggregates`），免债门面 14→22、债 16→8。S6-6b-3 销项最后 8 行（`family`/`holiday-fetch`/`app`/`profile`/`legado-rules`/`legado`/`mcp-upstream`/`errors`），免债门面 22→30、债 8→0，根表 0 待办。

目标：迁入 `src/modules/<domain>/`、`src/infra/` 或 `src/shared/`；免债门面保留（importer 零改动）。按改动次数降序；同频次按行数降序。

| 文件 | 行数 | 改动次数 | 分类 | 负责人 | 批次/终态 | 状态与备注 |
| --- | ---: | ---: | --- | --- | --- | --- |
| `src/mcp-server.js` | 36 | 35 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：实现迁 `src/modules/mcp-server/core/` 6 文件；`updateMcpToolPrefs` 78→14、`builtinMcpServerItem` 71→54 分段；版本位点随常量迁 `core/constants.js`，`scripts/release.mjs` 与两个版本测试同步路径；`profiles/` owner 改 `core/shared-deps.js`；根 384→36 行） |
| `src/db.js` | 66 | 35 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：`migrateAiModelTypes` 包装与 `runMigrations(DB_BOOT_DEPS)` 移 `src/db/bootstrap.js`，7 处聚合 SQL 迁 `src/db/aggregates.js`；根 63→66 行、re-export 11、非白名单 0；唯一新增导出为 7 个聚合行级函数（06-decision-01）） |
| `src/resources.js` | 40 | 30 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：实现迁 `src/modules/resources/core/` 8 文件；`renderPublicContent` 93→27、`computeStats` 79→29 分段；`ai-config/`、`normalize/` owner 改 `core/shared-deps.js`；根 442→40 行；域内 0 SQL/0 fetch/0 console） |
| `src/aggregates.js` | 34 | 27 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：7 处 SQL 逐字迁 `src/db/aggregates.js`（仅经 `src/db.js` re-export），业务迁 `src/modules/aggregates/core/` 9 文件、域内 0 SQL；`normalize/`、`config-build/`、`stats/` owner 改 `core/shared-deps.js`；根 402→34 行） |
| `src/logs.js` | 26 | 25 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：写入/访问追踪/读接口迁 `src/modules/logs/core/` 6 文件；`queries/` owner 改 `core/shared-deps.js`；队列/flush 单例与保留策略唯一；根 365→26 行） |
| `src/tvbox.js` | 30 | 16 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：实现迁 `src/modules/tvbox/core/` 7 文件；`fetchRemoteText` 66→拆分 `requestOnce` ≤60，SSRF/超时/重定向/大小上限语义零改动；`config/`/`normalize/`/`merge/` owner 改 `core/shared-deps.js`；根 503→30 行） |
| `src/substore.js` | 38 | 14 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：实现迁 `src/modules/substore/core/` 7 文件；`hidden-links/` owner 改 `core/shared-deps.js`；`apiUrlOverride` 单例唯一、`assertSubscriptionUrls` 语义不变；根 752→38 行） |
| `src/notifications.js` | 45 | 13 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：实现迁 `src/modules/notifications/core/` 9 文件（17 处 SQL 随实现）；`normalize/`、`delivery/` owner 改 `core/shared-deps.js`、两目录文件零改动；根 695→45 行） |
| `src/settings.js` | 41 | 12 | 免债门面 | dev | 终态：纯门面保留（S6-6b-1） | 销项完成（S6-6b-1：读取/校验/解析迁 `src/modules/settings/core/` 6 文件；`update/` owner 改 `core/shared-deps.js`；`getSettingsForClient` 仍只回掩码；根 325→41 行） |
| `src/book-source-checks.js` | 56 | 11 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：常量/分析/全集/DB 行与健康查询/域接线迁 `src/modules/book-source-checks/core/` 9 文件；`buildBookSourceUniverse` 73→两段 ≤60；既有 7 目录 owner 改 `core/shared-deps.js`；根 724→56 行） |
| `src/versions.js` | 34 | 10 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：列表/diff/恢复装配迁 `src/modules/versions/core/` 4 文件，4 处 SQL 逐字随迁；父条目 `src/modules/versions/` 已覆盖 core，0 owner 移交；根 290→34 行） |
| `src/mcp.js` | 76 | 10 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：normalize/export deps 与 CRUD 工厂包装迁 `src/modules/mcp/core/wiring.js`；新增 `src/modules/mcp-server/service.js` 纯转发桥（p5 跨模块唯一入口），normalize/export owner 指向该 service.js；根 220→76 行，62 导出形状不变） |
| `src/family.js` | 59 | 10 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：实现迁 `src/modules/family/core/` 11 文件（constants/url-safety/time/crud/checks/status-page/normalize/probe/render/shared-deps/index）；13 处 SQL 逐字随迁（crud 9、checks 3、status-page 1），token 清除事务边界不变；`normalize/`、`probe/`、`render/` owner 改 `core/shared-deps.js`；根 676→59 行，45 导出不变） |
| `src/tvbox-checks.js` | 49 | 9 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：常量/标签/timing 单例/行映射/频道缓存查询/看板/详情/域接线迁 `src/modules/tvbox-checks/core/` 9 文件，6 处 SQL 逐字随迁；`fetch/`/`run/` owner 改 `core/shared-deps.js`；根 400→49 行） |
| `src/auth.js` | 30 | 9 | 免债门面 | dev | 终态：纯门面保留 | 免债保留（S4-19 实现整迁 `src/modules/auth/core/`；纯 re-export 30 行） |
| `src/audit-detail.js` | 45 | 8 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：结构构建/预算压缩/字段推送/工厂装配迁 `src/modules/audit-detail/core/`（detail-builder/push/audits）；5 个既有域目录 owner 改 `core/shared-deps.js`；脱敏注入与 8KB 预算语义零改动；根 503→45 行） |
| `src/subscription-checks.js` | 35 | 8 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：常量/标签/阈值/条目组装/域接线迁 `src/modules/subscription-checks/core/`；`buildItem` 113→8 段 ≤60，字段与键序不变；`probe/`/`run/` owner 改 `core/shared-deps.js`；根 461→35 行） |
| `src/resource-import.js` | 15 | 8 | 免债门面 | dev | 终态：纯门面保留 | 免债保留（S4-19 实现整迁 `src/modules/resources/import/`；纯 re-export 15 行） |
| `src/resource-sync.js` | 14 | 8 | 免债门面 | dev | 终态：纯门面保留 | 免债保留（S4-19 实现整迁 `src/modules/resources/sync/`；纯 re-export 14 行） |
| `src/tvbox-aggregates.js` | 20 | 7 | 免债门面 | dev | 终态：纯门面保留（S6-6b-2） | 销项完成（S6-6b-2：规格解析/缓存/多仓与单仓构建/预览迁 `src/modules/tvbox-aggregates/core/`，5 处 SQL 逐字随迁；既有 `src/modules/tvbox/index/` 整目录迁 `src/modules/tvbox-aggregates/index/`，owner 改 `core/shared-deps.js`；根 323→20 行） |
| `src/mcp-gateway.js` | 22 | 7 | 免债门面 | dev | 终态：纯门面保留 | 免债保留（S4-20 实现整迁 `src/modules/mcp/gateway/`；纯 re-export 22 行） |
| `src/holiday-fetch.js` | 40 | 6 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：实现迁 `src/modules/holidays/core/index.js`（283 行）；`refreshState`/`cacheVersion` 单例、1 处 SQL 与清缓存多语句 `db.exec` 随迁；`parse/`、`fetch/`、`window/` owner 改 `core/shared-deps.js`；根 276→40 行，31 导出含 `__holidayFetchTest` 5 键不变） |
| `src/profile.js` | 33 | 6 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：默认配置、`{{BASE}}` 回调替换与版本快照迁 `src/modules/profile/core/index.js`；白名单字段/掩码语义不变；根 124→33 行，18 导出不变） |
| `src/aggregate-versions.js` | 27 | 5 | 免债门面 | dev | 终态：纯门面保留 | 销项完成（S6-6 方案 A+：11 处 SQL 归 `src/db/aggregate-versions.js`、业务编排/row 映射 3 文件入 `src/modules/aggregate-versions/`、根 27 行纯 re-export、12 导出形状不变；不转 S6-6b） |
| `src/app.js` | 5 | 5 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：`createApp`/`createHandlerDeps`/`createDomainHandlers`/`buildRouteBag`/`createLogErrorAdapter` 整迁 `src/composition/app.js`；`COMPOSITION_ROOTS` 追加该文件、新增 `src/composition/` 私有目录（owner=本门面）；153 路由快照/工厂次数/`decodeName` 注入不变；根 168→5 行，2 导出不变） |
| `src/legado.js` | 16 | 5 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：stringify/merge 迁 `src/modules/legado/core/merge.js` 并分段（`mergeBookSources` 64→≤60），parse 桥 `core/shared-deps.js`；`legado/parse/` owner 改 `core/shared-deps.js`；根 88→16 行，6 导出不变） |
| `src/mcp-upstream.js` | 30 | 5 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：13 个常量字面单一定义迁 `src/modules/mcp/upstream/constants.js`；冻结 deps、导入期 `createMcpUpstream` 调用与 5 个解构导出迁 `bind.js`；根 49→30 行，21 导出/常量值不变，`mcp/upstream/` owner 保持本门面） |
| `src/legado-rules.js` | 30 | 4 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：stringify/merge 迁 `src/modules/legado/rules/merge.js` 并分段（`mergeLegadoRules` 73→≤60），返回键序/stats/异常文案不变；根 114→30 行，16 导出不变；`legado/rules/` owner 保持本门面） |
| `src/mcp-tokens.js` | 31 | 3 | 免债门面 | dev | 终态：纯门面保留 | 免债保留（S4-20 实现整迁 `src/modules/mcp/token-store/`；纯 re-export 31 行） |
| `src/errors.js` | 5 | 1 | 免债门面 | dev | 终态：纯门面保留（S6-6b-3） | 销项完成（S6-6b-3：`HttpError` 类整迁 `src/infra/errors.js` 单副本，166 importer 路径零改动、`instanceof` 语义不变；根 8→5 行，1 导出 arity 不变） |

## 6. size 豁免与 layer 白名单

### 6.1 size 豁免（`.quality/size-exempt.json`，0 条）

S6-4 删除最后一条 `src/subscription-checks.js`（maxLines 808）豁免后为 0 条，S6 目标（§0.4）达成。

只放宽「>1000 行存量文件不得增长」这一条，函数规模不豁免；只减不增，新增/放大需当前任务短码且 maxLines 等于实际行数。

### 6.2 infra→legacy 分层白名单（`.quality/layer-allowlist.json`，0 条）

S3-6c 起分层检查纳入 `npm run lint`（规则见 coding-standards 2.2）；S6-5 注入改造后全部 infra→legacy 边已消化，`entries = []`，S6 目标（§0.4）达成。

当前无白名单条目。历史：S4-23 已消化 5 条 holiday 边（14→9）；S4-26 随 substore-embedded 归位 infra 删除 2 条（9→7）；S6-5 由 `server.js` 注入启动/关闭依赖后，lifecycle 4 条与 shutdown 3 条全部消化（7→0，见 §10.2）。

## 7. 其他门禁缺口

| 项 | 现状 | 计划 | 负责人 | 状态 |
| --- | --- | --- | --- | --- |
| 导入环（S3-1b） | 原 `src/tvbox.js` ↔ `src/tvbox-templates.js` 1 个环已解：`isBlockedHostname`/`isPrivateIp` 抽到 `src/shared/net-guard.js`（`tvbox.js` 再导出）；零依赖全图检查 `node scripts/check-import-cycles.mjs` 已接入 `npm run lint`/`gate:dev`，全仓 0 环（S6-0 复核：`node scripts/check-import-cycles.mjs` 扫描 1142 文件、0 环） | 无 | dev | 已完成 |
| 运行期 `console`（S3-6a/6b） | S3-6a 改 8 个文件 27 处、S3-6b 改 10 个文件 22 处，均为注入式 `logger`（源码 `logger.child({ module })` 设默认 module，测试只注入 sink），保留 0 处；`src/auth.js` `ensureAdminPassword` 默认参数由 `console.log` 改为 no-op；eslint 对 `src/**/*.js` 开 `no-console: error`，允许清单仅 `src/infra/{lifecycle,shutdown,proxy-socket}.js`（见规范第 10 节） | 无 | dev | 已完成 |
| infra 三文件运行期 `console` | `src/infra/lifecycle.js`、`shutdown.js`、`proxy-socket.js` 整文件在 no-console 允许清单内，其中除启动/退出横幅外仍有少量运行期 `console`（TRUST_PROXY 刷新失败、代理 socket 失败等） | 改为 `logger` 后把对应文件移出允许清单 | dev | 待处理 |
| `test/versions.test.js` module 自证 | S3-3a 用例注入 `createLogger({ base: { module: 'versions' } })` 再断言 module，测的是测试自身注入值；`src/versions.js` 尚未用 `child({ module })` 包装注入 logger | 下次改 versions.js 时按 S3-6b 写法修正 | dev | 待处理 |
| tvbox 两文件 lint 存量（S3-1a） | `src/tvbox-checks.js` 13 条、`src/tvbox.js` 6 条 error 已清零，基线条目删除；`tvbox-checks.js` 通知派发失败的 `console.warn` 已改 `logger`（只带 runId/计数/去 URL 的错误信息）；同文件其余 `console.*` 仍按上一行随拆分处理 | 无（导入环见 S3-1b） | dev | 已完成 |
| 体检域两文件 lint 存量（S3-2） | `src/book-source-checks.js` 10 条、`src/subscription-checks.js` 5 条 error 已清零（顺手清 `test/book-source-checks.test.js` 1 条），基线条目删除；书源体检通知派发失败、订阅阈值提醒派发失败两处 `console.warn` 已改注入式 `logger`（只带 runId/计数或订阅名 + 去 URL 的错误信息）；两文件其余 `console.*` 仍按「运行期 console」行随拆分处理 | 无 | dev | 已完成 |
| versions.js lint 存量（S3-3a） | `src/versions.js` 8 条 error 已清零（`no-useless-assignment` 6 条、`no-unused-vars` 2 条，需求单按行计 7 条），基线条目删除；`logVersionError` 的 `console.warn` 已改 `logger`（`recordVersionSafe` 可注入，只带资源 id/动作/错误类型名），该文件已无运行期 `console.*` | 无 | dev | 已完成 |
| mcp.js lint 存量（S3-3b） | `src/mcp.js` 7 条 error 已清零：6 处 `no-useless-assignment` 删除被覆盖的初值（右侧均为字面量或无副作用的属性读取）；`isControlFree` 的 `no-control-regex` 改为逐码点判断（判定集合仍为 U+0000–U+001F + U+007F，`test/mcp-control-chars.test.js` 遍历 BMP 冻结边界；未用 disable，因单行注释会使 >1000 行存量文件增长被 check:size 拦截），基线条目删除；`isControlFree` 已随 S4-18 归一化域移至 `src/modules/mcp-server/normalize/validation.js`，判定集合不变 | 无 | dev | 已完成 |
| src lint 第一组（S3-4a） | `src/audit-detail.js`、`src/holiday-fetch.js`、`src/notifications.js`、`src/opml.js`、`src/profile.js`、`src/resources.js`（各 3 条）与 `src/aggregate-versions.js`、`src/family.js`（各 2 条）共 22 条 error 已清零，`lint:all` error 86 → 64：未用绑定/死初值直接删（右侧无副作用丢失）；10 处 `no-control-regex` 正则不改，原行加行尾 `eslint-disable-line` 并写明理由（超 1000 行文件行数不增），`test/control-char-validation.test.js` 遍历 BMP 冻结拒绝集合与剥离语义；基线条目删除 | 无 | dev | 已完成 |
| src lint 第二组（S3-4b） | `src/legado.js`、`src/logs.js`、`src/proxy-rules.js`（各 2 条）与 `src/legado-rules.js`、`src/public-url.js`、`src/resource-import.js`、`src/rule-formats.js`、`src/substore.js`（各 1 条）共 11 条 error 已清零，`lint:all` error 64 → 53：5 处 BOM 剥离正则的字面 U+FEFF 改为 `\uFEFF` 转义；4 处 `no-control-regex` 正则不改，原行加行尾 `eslint-disable-line` 并写明理由（logs.js 行数不增）；logs `quantity` 死初值去掉；substore `normalizeCollectionInput` 删除被前一条件覆盖的 `else if (create)` 死分支；`test/control-char-bom-validation.test.js` 冻结 BOM 三态、拒绝集合与剥离语义；基线条目删除 | 无 | dev | 已完成 |
| src lint 收尾（S3-4c） | `src/auth.js` 1 条、`src/mcp-upstream.js` 2 条 error 已清零，**src/ 全目录 lint 0 error**，`lint:all` error 53 → 50（剩余 50 条全在 test/，warning 32 不变）：auth `isValidAdminUsername` 的 `/[\s\x00-\x1f]/` 正则不改，原行加行尾 `eslint-disable-line no-control-regex` 并写明理由；mcp-upstream 读流 catch 去掉未用绑定、`checkUpstream` 的 `session` 去掉未读初值（行数不增）；`test/admin-username-validation.test.js` 冻结 BMP 全码点拒绝集合（C0 + Unicode 空白，0x7f 现状不拒）；基线条目删除 | 无 | dev | 已完成 |
| AI 域测试 lint（S3-5a） | `test/ai-*.test.js` 13 个文件共 25 条 error 已清零，`lint:all` error 50 → 25（剩余 25 条全在 test/，留给 S3-5b；warning 32 不变）：辅助函数里被覆盖的 `null` 初值去掉、未用 import/变量/参数删除（有副作用的请求调用保留，只删绑定）；两处 mock 上游未读的请求体累加改为空 `data` 监听，仍把请求体读完以触发 `end`；`ai-resource` 去掉未用解构名改为拷贝后 `delete`；`ai-gateway-alerts` 断言里的控制字符正则不改，原行加行尾 `eslint-disable-line no-control-regex` 并写明理由；断言与用例数不变；基线条目删除 | 无 | dev | 已完成 |
| 其余测试 lint + 全量门禁（S3-5b） | 剩余 19 个 `test/*.test.js` 共 25 条 error 已清零，**全仓 `eslint .` 0 error**（`lint:all` error 25 → 0，warning 32 不变）：被覆盖的 `null` 初值去掉、未用变量/参数删除（有副作用的调用保留，只删绑定）；`aggregates` 正则连续空格改 `{2}`（匹配语义不变）；`logs` 断言里的控制字符正则不改，原行加行尾 `eslint-disable-line no-control-regex` 并写明理由；断言与用例数不变。门禁收紧：`gate:dev` 在变更集 `lint` 之后新增 `lint:all`（全量 0 error）步骤；lint 基线机制移除（删除 `.quality/lint-baseline.json`、`scripts/lint-baseline.js`、`npm run lint:baseline`，`lint-changed.js` 改为变更集一律 0 error）。顺带修复测试临时目录残留：`family-api` 的 after 改 finally 删除 DATA_DIR（原先 slowServer 挂起连接让 close 回调不触发），Playwright 配置在创建 `subdeck-r1-e2e-*` 的进程退出时兜底删除，覆盖 `--list` | 无 | dev | 已完成 |
| MCP 上游跨源重定向凭据泄露（P2-7） | `src/mcp-upstream.js` 重定向跟随每跳复用原请求头，跨源第二跳收到 `Authorization`/`mcp-session-id`/自定义头；SSE 消息/通知 POST 由运行时自动跟随。已改为共享纯函数 `src/shared/redirect-headers.js` + `src/modules/mcp/upstream-http.js` 手动逐跳校验、跨源剥离且不恢复、按 fetch 规范改写方法，并不采纳跨源响应的 `mcp-session-id` | 无 | dev | 已关闭（2.5.3） |
| AI 助手上游自动跟随重定向 | `src/modules/ai-assistant/upstream.js` `postChatCompletion` 带 `Authorization: Bearer <apiKey>` 发 POST，未设 `redirect: 'manual'`、初始地址也不做 `assertSafeUrl`：运行时跨源会删 Authorization，但不做逐跳 SSRF 校验，307/308 会把对话内容 POST 到任意跳转目标（含内网） | 改为 `redirect: 'manual'` 并像 AI 网关一样拒绝 3xx；属 AI 路径，需单独任务 + 安全审查 | dev | 待处理 |
| searxng 搜索逐跳 SSRF 缺口 | `src/modules/ai-tools/tools/fetch.js` `searxngSearch` 只校验初始地址，之后由运行时自动跟随，跳转目标不复检（不带凭据，无泄露） | 改为手动跟随并逐跳 `assertSafeUrl` | dev | 待处理 |
| 通知 webhook 重定向方法口径 | `src/modules/notifications/delivery/deliver.js` `deliverOnceWithDeps`（S4-15 自 `src/notifications.js` 移出）手动跟随时 301/302/303 仍以 POST + body 转发，与 `src/shared/redirect-headers.js` 的 fetch 规范口径不一致（跨源已剥离鉴权/签名头，非 webhook 跨源直接拒绝，无凭据泄露） | 改用 `buildRedirectRequest` 对齐方法改写 | dev | 待处理 |
| 日志脱敏收敛/压行还原（S3-6b2） | 各文件私有 `scoped`/`errText`/`urlFree` 与内联去 URL 表达式收敛为 `src/infra/logger.js` 导出的 `moduleLogger(name, logger?)`/`errText(err, { max, stripControl })`/`redactUrls(text, max)`，输出逐字节不变；S3-6a/6b 的 12 处压行与 `src/settings.js` 1 处存量一行多语句还原为一行一句；eslint 对 `src/**/*.js` 开 `max-statements-per-line: 1`；`check-size.js` 支持文件级 `maxLines`（只放宽 >1000 行存量增长）与函数级 `functions`（只放宽登记的存量超长函数行数，助理裁决 06-decision-01）。函数级豁免 10 个：book-source `executeRun`/`worker`/`startBookSourceCheckRun`、db `migrateTtsResources`、resource-sync `syncDueResources`、settings `updateSettings`、subscription-checks `runSubscriptionCheck`、tvbox `startTvboxCheckRun`/`executeRun`/`worker#1`（resource-sync `syncDueResources` 条目已随 S4-19 拆分删除；tvbox 三函数条目已随 S4-22 拆分删除）。文件级 size 豁免：`src/book-source-checks.js`、`src/db.js`、`src/logs.js`、`src/subscription-checks.js`（`src/notifications.js` 条目已随 S4-15 拆分删除；`src/mcp-gateway.js` 条目已随 S4-20 整迁删除；`src/tvbox-checks.js` 条目已随 S4-22 拆分删除；`src/holiday-fetch.js` 条目已随 S4-23 拆分删除） | S4 拆分对应文件时删除 `.quality/size-exempt.json` 条目 | dev | 已完成 |
| 依赖方向 + 分层门禁（S3-6c） | `src/http/query-flag.js` 移到 `src/shared/query-flag.js`（直接改 3 处引用，不保留 re-export）；`src/http/public-content.js` 含 `res.writeHead/end`，留在 http 作为 2.2 永久例外；`src/infra/background-tasks.js` 不再 import 9 个业务模块，改由 `server.js` → `startApplication({ backgroundTasks })` → `startBackgroundTasks` 注入（顺序/间隔/日志不变，漏注入启动即报错）；`npm run lint` 新增全图分层检查（白名单 18 条，见第 6 节）与 `src/**` 关键规则禁用注释拦截；`check:size` 新增 size-exempt 只减不增（新增/放大须带当前任务短码 `SIZE_EXEMPT_TASK` → active 任务 title 首段，拿不到 base 失败关闭） | 第 6 节 18 条已消化（S6-5 后 0 条） | dev | 已完成 |
| `test/**/*.mjs` 规模分类 | `check:size` 把 fixtures/helpers 的 `.mjs` 归为 backend 类（400/600 行），与 `test/**/*.js` 的 test 类不一致 | 门禁脚本修正留给后续任务 | dev | 待处理 |

## 8. 前端可访问性（a11y）债务（S5-3 起）

S5-3 起前端 a11y 由两条机器检查把守：`web/src/**/*.tsx`（含 `*.test.tsx`）的 jsx-a11y（S5-3~S6-6 为 warn 存量登记；S6-7 起 0 条并转 error 门禁）与 `e2e/a11y/axe-smoke.spec.ts` 六页 axe 冒烟（S6-7 起 critical/serious 基线为空、必须为 0，moderate/minor 只登记）。规则与判定口径见 `docs/coding-standards.md` 第 24 节；本节保留 S5-3 历史快照与 S6-7 清零记录。

- 测量快照：2026-11-24，基线 `88e356f` + S5-3 工作区改动。命令：`npx eslint . -f json`（jsx-a11y 聚合）与 `npx playwright test --config e2e/playwright.config.ts e2e/a11y/axe-smoke.spec.ts`（六页 impact 分布）。**数字以重新测量为准**，不作为门禁阈值；只写可核对的具体计数。
- S6-0 复核（2026-11-24，HEAD `6096953`）：`npx eslint . -f json` 全仓 1497 文件、warning 138、error 0；jsx-a11y 106 条 / 48 文件 / 9 规则 / 0 error，与本节一致。axe 沿用 S5-3 快照（critical 0、serious 7、moderate 11、minor 0），S6-0 未重跑。
- 维护：只减不增。jsx-a11y 存量清理完成后才把规则转 error；axe 基线条目删除/收敛须与 `e2e/a11y/axe-smoke.spec.ts` 的 `BASELINE` 同一提交修改，本节编号（A11Y-NN）与基线条目 `debt` 字段双向可检索。

### 8.1 jsx-a11y（S6-7 起 0 warning / 0 error）

S5-3 快照：全量 `npm run lint:all` 共 106 条 jsx-a11y 警告、0 error，覆盖 9 条规则、48 个文件（含 `*.test.tsx`）；`web/*.ts` 与 `e2e/**` 不纳入、0 条。S6-7 清零结果（2026-11-24）：`npx eslint 'web/src/**/*.tsx' -f json` 实测 jsx-a11y 0 条（0 warning/0 error），非 a11y warning 25 条与 base 持平；`eslint.config.js` 按推荐集原值落地——`label-has-for`/`anchor-ambiguous-text`/`control-has-associated-label` 3 条保持 off（推荐集原值，其中 `label-has-for` 为废弃规则、`control-has-associated-label` 保留推荐集 options），其余 31 条为 error；作用域仍仅 `web/src/**/*.tsx`。例外仅 3 类共 7 条带理由行内 disable（`no-autofocus` 4、`media-has-caption` 1、`no-noninteractive-tabindex` 2，清单见任务 03）。

| 检查项（rule id） | 来源 | 级别 | 数量 | 样例（文件:行） | 负责人 | 计划批次 | 状态 |
| --- | --- | --- | ---: | --- | --- | --- | --- |
| `jsx-a11y/label-has-for` | `web/src/**/*.tsx` | warn | 52（34 文件） | `web/src/components/common/form-field.tsx:49` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/label-has-associated-control` | `web/src/**/*.tsx` | warn | 24（19 文件） | `web/src/components/mcp/export-dialog.tsx:60` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/no-autofocus` | `web/src/**/*.tsx` | warn | 12（11 文件） | `web/src/components/common/confirm-dialog.tsx:76` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/click-events-have-key-events` | `web/src/**/*.tsx` | warn | 7（3 文件） | `web/src/components/mcp/check-feedback.test.tsx:63` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/no-static-element-interactions` | `web/src/**/*.tsx` | warn | 4（2 文件） | `web/src/components/mcp/check-feedback.test.tsx:63` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/no-noninteractive-element-interactions` | `web/src/**/*.tsx` | warn | 3（2 文件） | `web/src/components/mcp/check-feedback.tsx:78` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/no-noninteractive-tabindex` | `web/src/**/*.tsx` | warn | 2（2 文件） | `web/src/components/common/data-table.tsx:127` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/heading-has-content` | `web/src/**/*.tsx` | warn | 1（1 文件） | `web/src/components/ui/card.tsx:23` | dev | S6-7 | 已完成（S6-7） |
| `jsx-a11y/media-has-caption` | `web/src/**/*.tsx` | warn | 1（1 文件） | `web/src/pages/resources/ai-model/test-result-panel.tsx:58` | dev | S6-7 | 已完成（S6-7） |

文件分布（rule id → 文件:数量；路径相对 `web/src/`）：

- `jsx-a11y/label-has-for`（52，34 文件）：`components/mcp/export-dialog.tsx` 3、`pages/aggregates/aggregate-link-dialog.tsx` 3、`pages/aggregates/subscription-editor-form.tsx` 3、`pages/settings/notify/channel-fields.tsx` 3、`components/mcp/token-scope-status.tsx` 2、`pages/aggregates/kind-fields-ai.tsx` 2、`pages/aggregates/profile-sections.tsx` 2、`pages/aggregates/subscription-link-dialog.tsx` 2、`pages/ai/ai-compose.tsx` 2、`pages/login/login-fields.tsx` 2、`pages/resources/ai-model/upstream-keys-panel.tsx` 2、`pages/services/family-service-dialog.tsx` 2、`pages/services/status-page-panel.tsx` 2、`pages/settings/ai-billing/holiday-remote-panel.tsx` 2、`components/common/form-field.tsx` 1、`components/common/search-input.tsx` 1、`components/mcp/token-create-fields.tsx` 1、`components/mcp/token-scope-field.tsx` 1、`components/mcp/tools-dialog-body.tsx` 1、`components/mcp/tools-dialog-parts.tsx` 1、`pages/aggregates/aggregate-editor-parts.tsx` 1、`pages/aggregates/aggregate-token-field.tsx` 1、`pages/aggregates/budget-fields.tsx` 1、`pages/aggregates/kind-fields-tvbox.tsx` 1、`pages/aggregates/selector-list.tsx` 1、`pages/logs/access-filters.tsx` 1、`pages/mcp/aggregations/aggregation-detail-header.tsx` 1、`pages/resources/ai-model/model-type-grid.tsx` 1、`pages/resources/ai-model/sections/billing-section.tsx` 1、`pages/resources/ai-model/sections/upstream-section.tsx` 1、`pages/resources/editor/editor-bar.tsx` 1、`pages/services/client-rename-dialog.tsx` 1、`pages/services/family-toolbar.tsx` 1、`pages/settings/appearance/password-panel.tsx` 1
- `jsx-a11y/label-has-associated-control`（24，19 文件）：`components/mcp/export-dialog.tsx` 3、`pages/aggregates/kind-fields-ai.tsx` 2、`pages/services/family-service-dialog.tsx` 2、`pages/settings/notify/channel-fields.tsx` 2、`components/mcp/token-create-fields.tsx` 1、`components/mcp/token-scope-status.tsx` 1、`components/mcp/tools-dialog-body.tsx` 1、`pages/aggregates/aggregate-link-dialog.tsx` 1、`pages/aggregates/aggregate-token-field.tsx` 1、`pages/aggregates/budget-fields.tsx` 1、`pages/aggregates/kind-fields-tvbox.tsx` 1、`pages/aggregates/profile-sections.tsx` 1、`pages/aggregates/subscription-editor-form.tsx` 1、`pages/mcp/aggregations/aggregation-detail-header.tsx` 1、`pages/resources/editor/editor-bar.tsx` 1、`pages/services/client-rename-dialog.tsx` 1、`pages/services/family-toolbar.tsx` 1、`pages/services/status-page-panel.tsx` 1、`pages/settings/ai-billing/holiday-remote-panel.tsx` 1
- `jsx-a11y/no-autofocus`（12，11 文件）：`pages/login/login-forms.tsx` 2、`components/common/confirm-dialog.tsx` 1、`components/common/dirty-guard-dialog.tsx` 1、`components/mcp/token-create-fields.tsx` 1、`pages/aggregates/aggregate-editor-parts.tsx` 1、`pages/aggregates/subscription-editor-form.tsx` 1、`pages/login/login-fields.tsx` 1、`pages/mcp/aggregations/aggregation-editor-dialog.tsx` 1、`pages/mcp/aggregations/member-editor-fields.tsx` 1、`pages/mcp/servers/server-editor-fields.tsx` 1、`pages/resources/list/new-resource-fields.tsx` 1
- `jsx-a11y/click-events-have-key-events`（7，3 文件）：`pages/mcp/servers/server-cards.tsx` 5、`components/mcp/check-feedback.test.tsx` 1、`components/mcp/check-feedback.tsx` 1
- `jsx-a11y/no-static-element-interactions`（4，2 文件）：`pages/mcp/servers/server-cards.tsx` 3、`components/mcp/check-feedback.test.tsx` 1
- `jsx-a11y/no-noninteractive-element-interactions`（3，2 文件）：`pages/mcp/servers/server-cards.tsx` 2、`components/mcp/check-feedback.tsx` 1
- `jsx-a11y/no-noninteractive-tabindex`（2，2 文件）：`components/common/data-table.tsx` 1、`components/mcp/tool-test-call-result.tsx` 1
- `jsx-a11y/heading-has-content`（1，1 文件）：`components/ui/card.tsx` 1
- `jsx-a11y/media-has-caption`（1，1 文件）：`pages/resources/ai-model/test-result-panel.tsx` 1

### 8.2 axe 六页 critical/serious（S6-7 起 0，基线已清空）

S5-3 快照：六页实测 critical 0、serious 7（A11Y-01…A11Y-07），基线条目与 `e2e/a11y/axe-smoke.spec.ts` 的 `BASELINE` 一一对应（精确比对节点数，只减不增）。S6-7（2026-11-24）：7 条 `label-content-name-mismatch` 已按可访问名称包含可见文本修复（壳品牌链接 `订阅控制台 Sub-Deck 首页`、迁移提示关闭按钮 `知道了，关闭设置迁移提示`、MCP 通知链接 `去设置：前往通知设置勾选 MCP 告警事件`），`BASELINE` 清空为 `[]`；六页 critical/serious 必须为 0，新增直接失败。扫描面（6 页/1440×900/默认主题/默认态/page 级/无 include-exclude-withTags/无 retries-skip）与阈值口径未变。

| 编号 | 检查项（rule id） | 来源（页面） | 级别 | 数量 | 样例（页面 + target + 根因） | 负责人 | 计划批次 | 状态 |
| --- | --- | --- | --- | ---: | --- | --- | --- | --- |
| A11Y-01 | `label-content-name-mismatch` | `#/` | serious | 1 | `#/` + `.xl\:px-4`（壳品牌链接 aria-label 未含可见文本 Sub-Deck） | dev | S6-7 | 已完成（S6-7） |
| A11Y-02 | `label-content-name-mismatch` | `#/aggregates` | serious | 1 | `#/aggregates` + `.xl\:px-4`（同上） | dev | S6-7 | 已完成（S6-7） |
| A11Y-03 | `label-content-name-mismatch` | `#/settings` | serious | 1 | `#/settings` + `.xl\:px-4`（同上） | dev | S6-7 | 已完成（S6-7） |
| A11Y-04 | `label-content-name-mismatch` | `#/settings` | serious | 1 | `#/settings` + `button[aria-label="关闭设置迁移提示"]`（aria-label 未含可见文本「知道了」） | dev | S6-7 | 已完成（S6-7） |
| A11Y-05 | `label-content-name-mismatch` | `#/logs` | serious | 1 | `#/logs` + `.xl\:px-4`（同 A11Y-01） | dev | S6-7 | 已完成（S6-7） |
| A11Y-06 | `label-content-name-mismatch` | `#/mcp` | serious | 1 | `#/mcp` + `.px-3`（同 A11Y-01） | dev | S6-7 | 已完成（S6-7） |
| A11Y-07 | `label-content-name-mismatch` | `#/mcp` | serious | 1 | `#/mcp` + `.hover\:underline`（通知提示「去设置」链接 aria-label 未含可见文本「去设置」） | dev | S6-7 | 已完成（S6-7） |

### 8.3 axe 六页 moderate/minor（只登记，不阻断）

| 检查项（rule id） | 来源（页面） | 级别 | 数量 | 样例（页面 + rule id） | 负责人 | 计划批次 | 状态 |
| --- | --- | --- | ---: | --- | --- | --- | --- |
| `region` | `#/` | moderate | 2 | `#/` + `region` | dev | S6-7 | 待处理 |
| `region` | `#/aggregates` | moderate | 2 | `#/aggregates` + `region` | dev | S6-7 | 待处理 |
| `region` | `#/settings` | moderate | 2 | `#/settings` + `region` | dev | S6-7 | 待处理 |
| `region` | `#/logs` | moderate | 2 | `#/logs` + `region` | dev | S6-7 | 待处理 |
| `heading-order` | `#/logs` | moderate | 1 | `#/logs` + `heading-order` | dev | S6-7 | 待处理 |
| `region` | `#/mcp` | moderate | 2 | `#/mcp` + `region` | dev | S6-7 | 待处理 |

minor 本轮 0 条。

### 8.4 已知限制

- axe 只扫桌面 1440×900 + 页面默认主题；390px 与深色主题未纳入本批（后续候选）。
- 六页只扫各自默认态（不打开弹窗、不切 Tab、不进详情）；axe `incomplete`（needs review）不计入失败，也不在本节登记。
- jsx-a11y 自 S6-7 起为 error（3 条推荐集原值 off 除外），新违规直接阻断 `gate:dev`；例外仅 3 类带理由行内 disable，禁止规则级/文件级 off。
- 基线 target 是 axe 生成的 CSS 选择器串，页面结构调整时可能漂移；只允许在同一页面、同一 rule id、同一本节条目下更新 target，不得借“更新指纹”扩大抑制范围。

## 9. S6 批次执行顺序与冻结目标

对照仓库外 `S6-plan.md`（定稿 2026-11-24，引用方式见 §0.8）冻结；每批仍走独立流水线任务，本表只冻结顺序与目标，不替代各批 prep 的事实核实。

| 顺序 | 批 | 内容 | 冻结目标（一次冻结） | 根表销项终态 | 状态 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S6-0 | 本任务：四表刷新 + 口径定稿 | 四表 0 偏差、口径四条、遗留三条 | — | 已完成（60a2381） |
| 2 | S6-1 | `book-source-checks` 1382 | 根文件 ≤800 | ≤100 纯门面或整迁；未达转 S6-6b | 已完成（724 行 ≤780，size 豁免已删） |
| 3 | S6-2 | `versions` 1321 | 根文件 ≤800 | 同上 | 已完成（实际 290 行 ≤500，五域 + shared，§4.2 已销项） |
| 4 | S6-3 | `mcp` 1082 | 根文件 ≤800 | 同上 | 已完成（实际 220 行 ≤300，八文件含私有 shared，§4.2 已销项） |
| 5 | S6-4 | `audit-detail` 998 + `subscription-checks` 808 | ≤800 / ≤600（取严） | 同上；size 豁免 2→0 | 已完成（实际 503/461 行，5 文件含两 core/ 目录，§4.2 已销项，size 豁免 1→0） |
| 6 | S6-5 | lifecycle/shutdown 依赖注入改造 | allowlist 7→0 | — | 已完成（8 符号注入、`entries = []`，顺序/文案/退出码不变） |
| 7 | S6-6 | aggregate-versions 归属解法 | 对应行销项，p2cd 不破 | ≤100 纯门面或整迁 | 已完成（27 行纯门面；11 SQL 归 `src/db/aggregate-versions.js`，业务域 3 文件入 `src/modules/aggregate-versions/`，PRIVATE_DIRS 52→53，根表销项） |
| 8 | S6-6b | 根模块收尾（全部非门面根，含 errors/db/mcp-upstream/legado/legado-rules） | §5 非门面行 0 | 全部 ≤100 纯门面或整迁 | 已完成（S6-6b-1 销项 8 根，免债门面 6→14、债 24→16、PRIVATE_DIRS 53→60；S6-6b-2 销项体检/版本/TVBox 组 8 根，免债门面 14→22、债 16→8、PRIVATE_DIRS 60→64；S6-6b-3 销项最后 8 根，免债门面 22→30、债 8→0、PRIVATE_DIRS 64→69，根表 0 待办） |
| 9 | S6-6c | src 61–190 长函数清零（S6-1~6 未顺手拆完的残量） | 适用上限 0 | — | 已完成（9 个函数全部同文件分段至 ≤60，src >60 = 0；§0.2 347→338、§4.2 340→331/190→185 已同步） |
| 10 | S6-7 | a11y 存量清理 | critical/serious 0；jsx-a11y 106→0 | — | 已完成（jsx-a11y 0/0、非 a11y warning 25=base；axe 六页 critical/serious 0、`BASELINE=[]`；例外 3 类 7 条） |
| 11 | S6-7b | web 61–190 长函数清零 | 适用上限 0 | — | 提议·待用户确认 |
| 12 | S6-7c | test/scripts/e2e 长函数清零（61–190 + 7 个 >190） | 适用上限 0 | — | 提议·待用户确认 |
| 13 | S6-8 | 收官核验 + 报告 | 四表 0 + 五条规模目标 + 逐项销项 | — | S6-plan |
| 14 | S6-Opt-1~6 | 依赖健康、性能基线、慢接口、启动/bundle、死代码、测试提速 | 按 S6-plan 各自口径 | — | S6-0~8 后 |

说明：

- 取严规则：S6-plan 完成标准只写「`src` 下 >800 行文件 0」；S6-4 单列 `subscription-checks` ≤600，两处阈值冲突取严 ≤600，`audit-detail` 仍 ≤800。其余阈值冲突同样取严。
- 中间门槛与终态：S6-1~4 的 ≤800/≤600 是行数中间门槛，不代表根表销项；每个根文件最终必须 ≤100 纯门面或整迁，未在本批达成的明确转入 S6-6b。
- prep 预估口径：预计根文件行数 = 留存业务行 + 门面结构性开销 25–40 行；写入该批 01/03，一次冻结。后续不得以「实际拆出更多行」上调目标或新增/放大豁免；超目标只能继续拆或另立批次。
- 新增 4 批（S6-6b/6c/7b/7c）状态原为「提议·待用户确认」，只是承接 S6-plan 已写死的完成标准（>60 函数 0、legacy 根表 0 待办），不新增目标。S6-6b-1/2/3 已全部完成（根表 0 待办），S6-6c 已完成（src >60 = 0），S6-7b/7c 仍为「提议·待用户确认」，均必须在 S6-8 前全部完成。
- S6-7 取严（serious 0 + jsx-a11y 0）依据「S6 之后清空所有技术债」与 S6-plan 完成标准第 7 条；若工作量超预期，可在 S6-7 prep 拆成两个任务，但不得留到 S6-8 后。
- S6-Opt-1~6 在 S6-0~8 全部完成后启动，避免拆完结构后重复优化。

## 10. 遗留项登记（S6-0 冻结）

### 10.1 aggregate-versions 双锁（S6-6）

- 现状：`src/aggregate-versions.js` 446 行；改动次数 5（`git log --oneline -- src/aggregate-versions.js | wc -l`）；11 处 `.prepare(` SQL（`grep -c '\.prepare(' src/aggregate-versions.js`）。`src/db/` 为 PRIVATE_DIRS 私有目录（owner = `src/db.js` 门面，非 owner 引用即违规），p2cd 契约禁 aggregates 域 SQL 直访；根模块允许 SQL 且不触发 isNew 严判，故原地合法但无法归位。
- 计数说明：01 登记为「改动 1 次」；S6-0 在 HEAD `6096953` 复测为 5 次（2026-11-14 快照 `f6205f6` 时为 1 次，其后 lint/logging 清理 4 次提交触及）。本文档按实测 5 次记录，不改期望值迁就。
- 解法方向（S6-6 prep 二选一，默认 A）：
  - A：SQL 归 `src/db/` 子域（如 `src/db/aggregate-versions/`），根文件保留编排/门面，经 db 门面取数；p2cd 与私有目录均不破。
  - B：调整 p2cd 契约边界，允许 aggregates 域持有只读 SQL；需架构裁决，评审面更大。
- 判定标准：p2cd 不破、db 私有目录不破、导入环 0、公共导出不变、11 处 SQL 每处有归属。
- 批次：S6-6；销项终态仍为 ≤100 纯门面或整迁（§9）。
- 完成标记（S6-6，2026-11-24）：方案 A+ 落地——11 处 SQL 与 3 次事务逐字归入 `src/db/aggregate-versions.js`（仅经 `src/db.js` re-export 门面，db 私有目录 owner 不变），业务编排/row 映射/日志/保留定时器落 `src/modules/aggregate-versions/{shared,operations,retention}.js`，根门面 446→27 行纯 re-export（12 导出名称/typeof/arity、3 常量值不变），`PRIVATE_DIRS` 52→53（新增 `src/modules/aggregate-versions/`，owner `src/aggregate-versions.js`），`test/profile.test.js` 原样通过，新增 `test/aggregate-versions-ownership.test.js`（根/新域 0 SQL、db 子域 11 处、根 ≤100、PRIVATE_DIRS、12 导出形状、SQL 归一化）。本批达根表销项终态，不转 S6-6b。

### 10.2 lifecycle/shutdown 注入改造范围（S6-5）

7 条边逐条登记（与 §6.2 的 `.quality/layer-allowlist.json` 一一对应）：

| 源文件 | 依赖的 legacy 根 | 批次 |
| --- | --- | --- |
| `src/infra/lifecycle.js` | `src/auth.js` | S6-5 |
| `src/infra/lifecycle.js` | `src/mcp-server.js` | S6-5 |
| `src/infra/lifecycle.js` | `src/settings.js` | S6-5 |
| `src/infra/lifecycle.js` | `src/substore.js` | S6-5 |
| `src/infra/shutdown.js` | `src/db.js` | S6-5 |
| `src/infra/shutdown.js` | `src/family.js` | S6-5 |
| `src/infra/shutdown.js` | `src/logs.js` | S6-5 |

- 倒置方向：由 `server.js` 装配根把所需能力注入 lifecycle/shutdown；infra 层不得 import legacy 根，沿用 background-tasks 注入先例（S3-6c：`server.js` → `startApplication({ backgroundTasks })` → `startBackgroundTasks`，顺序/间隔/日志不变，漏注入启动即报错）。
- 完成判据：`.quality/layer-allowlist.json` 7→0、无过期条目、分层检查 0 违规。
- 完成标记（S6-5，2026-11-24）：`.quality/layer-allowlist.json` 7→0、`entries = []`；`startApplication` 注入 5 个启动依赖、`setupGracefulShutdown` 注入 3 个关闭依赖并返回内部关闭处理函数；启动/关闭顺序、日志文案、退出码与 5s 兜底零变化；`npm run lint` 分层检查 0 违规。
- 与根表的关系：被注入的根模块若仍非纯门面，其归位归 S6-6b，两者不互相阻塞。

### 10.3 S5-3 axe 账（S6-7）

- §8.2：7 条 serious（A11Y-01…A11Y-07），critical 0；按 `(页面, rule id, target)` 精确基线只减不增。
- §8.3：11 条 moderate（`region` 10 条、`heading-order` 1 条），minor 0；只登记不阻断。
- §8.1：jsx-a11y 106 条 / 48 文件 / 9 规则 / 0 error；清空后才转 error。
- 批次 S6-7（§9）；S6-0 只复核计数、不重跑 axe、不改基线；390px/深色扫描是否纳入 S6-7 由该批 prep 决定。
- 完成标记（S6-7，2026-11-24）：三处可访问名称按冻结文案修复；`BASELINE` 清空；§8.1 九条规则清零、31 条启用规则转 error；`no-autofocus` 8 处移除 + 4 处带理由保留，`media-has-caption`/`no-noninteractive-tabindex` 各按例外登记；K-01/K-02 期望名同步为 `订阅控制台 Sub-Deck 首页`（仍精确相等）；`ui:check` 36 组合 0 违规 0 豁免、像素锚点 8/8 不变。
