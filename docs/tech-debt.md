---
status: current
owner: dev
updated: 2026-11-24
canonical_for: ["tech-debt"]
supersedes: []
---

# Subdeck 技术债清单

本页登记规模类技术债（大文件、长函数、legacy 根模块、导入环）与前端可访问性（a11y）存量债务，给出拆分/清理顺序。规则本身见 `docs/coding-standards.md` 第 2、5、19、24 节；本页只记录现状与计划。

- 统计快照：2026-11-14，提交 `f6205f6`；以下数字是该快照的实测值，**以重新统计为准**，不作为门禁阈值。S3-6b2（2026-11-16）改到的文件行数已按改后 `wc -l` 更新；S4-1（2026-11-17）拆出 `getTrafficStats` 后 `src/logs.js` 按改后 `wc -l` 更新为 846 行（移入第 3 节）；S4-2（2026-11-17）拆出 `normalizeProfileConfig`/`buildProfileContent` 后 `src/profile.js` 按改后 `wc -l` 更新为 124 行（移出第 2 节，第 5 节同步）；S4-3（2026-11-18）拆出 `normalizeAggregateInput` 后 `src/aggregates.js` 按改后 `wc -l` 更新为 1201 行（仍在第 2 节，按行数重排，第 5 节同步）；S4-4（2026-11-18）拆出 `normalizeAiPricing`/`normalizeAiTypeConfig`/`normalizeAiModelConfig` 及其专用 helper 后 `src/resources.js` 按改后 `wc -l` 更新为 719 行（移出第 2 节，第 4、5 节同步）；S4-5（2026-11-18）拆出 `normalizeResourceInput` 后 `src/resources.js` 按改后 `wc -l` 更新为 442 行（第 4、5 节同步）；S4-6（2026-11-18）把 `paths.js`、`client-ip.js` 从 `src/` 根移至 `src/infra/` 后第 5 节 46→44 个、第 6 节白名单 18→15 条（`proxy-socket` 行消化完毕）；S4-7（2026-11-19）拆出 `buildTvboxConfig`/`buildTvboxIndex` 后 `src/tvbox.js` 按改后 `wc -l` 更新为 1361 行（仍在第 2 节，按行数重排）、`src/tvbox-aggregates.js` 更新为 323 行（第 4、5 节同步）；S4-5b（2026-11-20）把 `crypto.js` 从 `src/` 根归位 `src/infra/`（纯搬移，保 git 历史）后第 5 节 44→43 个、第 6 节白名单 15→14 条（`crypto` 边消化完毕）——S4 计划承诺批次至此全部完成、S4 收官；S4-10（2026-11-20）拆出配置生成域与统计/行映射后 `src/aggregates.js` 按改后 `wc -l` 更新为 402 行（移出第 2 节，第 5 节同步）；S4-11（2026-11-20）拆出 logs 查询过滤域与 tvbox 归一化/合并域后 `src/logs.js` 按改后 `wc -l` 更新为 365 行（移出第 3 节，第 5 节同步）、`src/tvbox.js` 更新为 503 行（移出第 2 节，第 5 节同步）；同日 P1 修正补回两文件拆分时丢失的末换行，行数口径统一为 `wc -l`；S4-12（2026-11-20）拆出 profile/偏好与风险标注域后 `src/mcp-server.js` 按改后 `wc -l` 更新为 384 行（第 5 节同步）；S4-13（2026-11-20）拆出隐藏链接/访问令牌域与 settings 更新域后 `src/substore.js` 按改后 `wc -l` 更新为 752 行（移出第 3 节，第 5 节同步）、`src/settings.js` 更新为 325 行（第 5 节同步，`updateSettings#0` 函数豁免已消化删除）；拆分顺序与优先级不变；S4-14（2026-11-21）拆出版本 diff 与恢复域后 `src/versions.js` 按改后 `wc -l` 更新为 1321 行（仍在第 2 节，按行数重排，第 5 节同步），共享 `splitLines`、脱敏、摘要、历史/快照、列表、集合统计、清理/保留策略留根门面；S4-15（2026-11-21）拆出渠道归一化域与事件派发/投递域后 `src/notifications.js` 按改后 `wc -l` 更新为 695 行（移出第 2 节，第 4、5 节同步），CRUD/公开投影/审计/发送记录/测试通知留根门面，原 S3-6b2 文件级 size 豁免条目已删除；S4-16（2026-11-21）按五类审计对象拆出 `src/modules/audit-detail/{resources,aggregates,subscriptions,notifications,ai}/` 后 `src/audit-detail.js` 按改后 `wc -l` 更新为 998 行（移出第 2 节，第 5 节同步），构建内核、预算常量与共享清洗/掩码、设置/凭据/初始化留根门面；S4-17（2026-11-21）拆出单地址重定向探测内核与探测组合/批次执行/启动/取消/单条复检域后 `src/book-source-checks.js` 按改后 `wc -l` 更新为 1382 行（移出第 2 节，第 4、5 节同步），常量/timing 单例/L1-L2 构造/全集与 DB/看板/详情/导出/自动体检留根门面，SSRF/重定向/超时/取消语义零改动；S4-18（2026-11-21）拆出输入归一化域与客户端配置导出域后 `src/mcp.js` 按改后 `wc -l` 更新为 1082 行（仍在第 2 节，第 4、5 节同步），`decodeMcpConfig`/`nowIso`/`failInput`、公共常量、DB 行查询与 CRUD/序列化/缓存/工具开关留根门面，归一化/导出语义零改动；S4-19（2026-11-21）拆出 family 归一化/探测/渲染三域后 `src/family.js` 按改后 `wc -l` 更新为 676 行（移出第 3 节，第 5 节同步），全部导出常量、安全链（`METADATA_HOSTS`/`normalizedHostname`/`isMetadataHost`/`assertFamilyUrl`）、checks 编排、状态页 token 与 `familyStatusPageData`/`overallStatus` 留根门面，探测 SSRF/重定向/超时语义与渲染输出零改动；同批 commit 2 把 `src/auth.js`/`src/resource-import.js`/`src/resource-sync.js` 实现整迁 `src/modules/auth/core/` 与 `src/modules/resources/{import,sync}/`（sessions/attempts/interval、running/timer 单例随实现唯一；`importResourceFromUrl`/`syncDueResources` 按原顺序分段 ≤60 行；`sync/` 经根门面取 `importResourceFromUrl`），三根收敛纯 re-export 门面 30/15/14 行，四根合计 735 行（任务 ≤1000 口径达成），原 `syncDueResources#0` 函数豁免随分段删除；S4-20（2026-11-22）把 `src/mcp-upstream.js`、`src/mcp-gateway.js`、`src/mcp-tokens.js` 分别整迁 `src/modules/mcp/{upstream,gateway,token-store}/`，三根按 `wc -l` 实测 49/22/31 行（合计 102），mcp-gateway 文件级 size 豁免删除；mcp-upstream 的 13 个常量字面留根，其余公开常量随实现归位；单例、SQL/审计与分段求值顺序不变；S4-21（2026-11-22）拆出订阅体检探测/错误/userinfo 与单条/批次/自动/清理域，`src/subscription-checks.js` 按 `wc -l` 更新为 808 行（移出第 2 节、移入第 3 节，第 5 节同步），active/runs/auto 六状态只在 `run/state.js`，DB 行映射/统计/阈值/通知构造及共享时间常量留根，原 `runSubscriptionCheck#0` 函数豁免随迁出删除；S4-22（2026-11-22）拆出 TVBox 体检探测安全链/预览与 run 生命周期域，`src/tvbox-checks.js` 按 `wc -l` 更新为 400 行（移出第 2 节，第 4、5 节同步），`activeRuns`/`activeRunId` 唯一于 `run/state.js`（改 `activeRunState.id` 容器），timing 单例与 `LOG_MODULE`/`checkLogger` 留根经 `RUN_DEPS` 注入（S4-17 同款），`rowToCheck`/`rowToChannel`/`invalidateTvboxLiveChannels` 留根查询侧、`insertCheckRow`/`replaceCachedChannels` 单副本随迁 `run/rows.js`，fetch/run 域零互引零反引根，原 `startTvboxCheckRun#0`/`executeRun#0`/`worker#1` 三条函数豁免与文件级 size 豁免条目随本批删除；S4-23（2026-11-23）拆出假日解析/拉取/窗口缓存域并把 `src/infra/{holiday-calendar,holiday-describe,holidays}.js` 整迁 `src/modules/holidays/`，`src/holiday-fetch.js` 按 `wc -l` 收敛为 276 行（移出第 2 节，第 4、5 节同步），19 个公共常量、`refreshState`/`cacheVersion`、设置/清缓存/调度与测试钩子留根，parse/fetch/window 三私有目录 owner 均为根门面，五条 holiday allowlist（14→9）与文件级 size 豁免条目随本批删除；S4-24（2026-11-23）拆出 Legado 书源解析域与规则归一化域，`src/legado.js` 按 `wc -l` 收敛为 88 行、`src/legado-rules.js` 收敛为 114 行（第 4 节拆行 14→13、第 5 节同步），`parseBookSourceDocument` 211 行长函数按 6 段（最长 50 行）归位 `src/modules/legado/parse/`，规则域归位 `src/modules/legado/rules/`（最长 56 行），merge/stringify 四函数与 3 个字面常量留根门面，`sourceKey` 对 owner 导出单副本，PRIVATE_DIRS 42→44，解析/去重/ID 唯一化语义零改动。S4-25（2026-11-23）把 proxy-rules、client-guide、source-eval 三个 legacy 根模块整迁 `src/modules/{proxy,clients,resources}/`（proxy 域新建、域公共入口即 service.js；无门面、importer 直连，除 import 白名单行与 source-eval 的 REPO_ROOT 相对深度行外零改动），三文件 format 豁免条目随路径 re-key，第 5 节 43→40 个；aggregate-versions 归位延期（用户裁决 D2 终：db 私有目录 + p2cd 双锁，待 db 域扩展后归位，见第 5 节该行）。S4-26（2026-11-23）把 rule-formats、opml、tvbox-templates、public-url、http-conditional、substore-embedded、resource-audit、mcp-slugs、slug-input、family-status-slug 十个无注记 legacy 根模块整迁各归位层（rule-formats、slug 新建域且公共入口即 service.js；opml 归 shared、public-url/substore-embedded 归 infra、http-conditional 归 http；importer 直连无门面，除 import 白名单行与 substore-embedded 的 APP_ROOT 相对深度行外零改动），六条 format 豁免条目随路径 re-key，第 5 节 40→30 个；substore-embedded 归位 infra 后 lifecycle/shutdown 两条 infra→legacy 白名单边随迁移删除（9→7）。
- 重新统计：
  - 文件行数：`find src -name '*.js' | xargs wc -l | sort -rn`
  - 函数行数：`npm run check:size:all`（函数长度口径与 `scripts/lib/function-size.js` 一致）
  - legacy 根模块：`ls src/*.js`
  - 改动频率：`git log --oneline -- <file> | wc -l`
- 负责人：拆分任务立项时由助理指派；未立项前为 `dev`（研发角色）。
- 状态取值：`待拆分` / `待迁移` / `待处理` / `进行中` / `已完成`（合入后改为已完成，下次复核时删除该行）。

## 1. 拆分顺序

依据：按 git 改动次数从高到低（改动越频繁，拆分收益越大、继续恶化风险越高）；同频次按行数从大到小。仓库可查历史自 2026-11-01 起。

1. `src/db.js`（30 次，**已完成**：S4-8/S4-9 两批归位 `src/db/`，门面 51 行）→ 2. `src/resources.js`（25）→ 3. `src/aggregates.js`（24）→ 4. `src/logs.js`（17）→ 5. `src/tvbox.js`（10，导入环已在 S3-1b 解开）→ 6. `src/substore.js`（9）→ 7. `src/versions.js`（7）→ 8. `src/notifications.js`（7）→ 9. `src/audit-detail.js`（6）→ 10. `src/book-source-checks.js`（5）→ 11. `src/mcp.js`（5）→ 12. `src/family.js`（4）→ 13. `src/profile.js`（3）→ 14. `src/mcp-gateway.js`（3，**已完成**：S4-20 整迁 `src/modules/mcp/gateway/`）→ 15. `src/subscription-checks.js`（2）→ 16. `src/tvbox-checks.js`（1，**已完成**：S4-22 拆出探测安全链/预览与 run 生命周期，门面 400 行）→ 17. `src/mcp-upstream.js`（1，**已完成**：S4-20 整迁 `src/modules/mcp/upstream/`）→ 18. `src/holiday-fetch.js`（1，**已完成**：S4-23 拆出解析/拉取/窗口缓存并整迁 infra 假日三文件，门面 276 行）。

长函数随所在文件一起拆；不在上表中的文件（`src/tvbox-aggregates.js`）的长函数在改动该文件时先拆。

## 2. src 下 >1000 行文件（2 个）

| 文件 | 行数 | 改动次数 | 负责人 | 状态 |
| --- | ---: | ---: | --- | --- |
| `src/mcp.js` | 1082 | 5 | dev | 待拆分（S4-18 已把输入归一化域移至 `src/modules/mcp-server/normalize/`、客户端配置导出域移至 `src/modules/mcp-server/export/`，均按原顺序分段 ≤60 行；共享项/DB 查询/CRUD/缓存留根门面） |
| `src/versions.js` | 1321 | 7 | dev | 待拆分（S4-14 已拆出 diff/LCS 与恢复域；共享 `splitLines`、脱敏、摘要、历史/快照、列表、集合统计及清理/保留策略留根门面） |

## 3. src 下 800–1000 行文件（2 个）

| 文件 | 行数 | 改动次数 | 负责人 | 状态 |
| --- | ---: | ---: | --- | --- |
| `src/audit-detail.js` | 998 | 6 | dev | 待迁移（S4-16 已按五类审计对象归位 `src/modules/audit-detail/`，构建内核/预算常量/共享清洗与掩码及设置/凭据/初始化留根门面；全部改后函数 ≤60 行） |
| `src/subscription-checks.js` | 808 | 2 | dev | 待迁移（S4-21 已拆出探测/错误/userinfo 至 `src/modules/subscription-checks/probe/`，单条/批次/run/自动与清理至 `run/`；active/runs/auto 六状态唯一，DB/阈值/通知构造与共享时间常量留根门面；全部随迁/新函数 ≤60 行，文件级 size 豁免 maxLines 收敛为 808） |

（`src/substore.js` 已于 S4-13 拆出隐藏链接/访问令牌域后降至 752 行、`src/family.js` 已于 S4-19 拆出归一化/探测/渲染三域后降至 676 行，移出本表，见第 5 节。）

## 4. src 下 >190 行函数（13 个）

| 文件 | 函数 | 起始行 | 行数 | 负责人 | 状态 |
| --- | --- | ---: | ---: | --- | --- |
| `src/db.js` | `migrateTtsResources` | — | — | dev | 已完成（S4-8：与连接、settings/订阅及其余迁移归位 `src/db/`；行归一、备份与 CAS 分入内部 helper，最长函数满足新文件 60 行上限。S4-9 查询半边同批收官：`rowToResource`/`insertResource`/`updateResource` 以内部 helper 分段承接，查询函数归位 `src/db/ai-mapping.js`/`resources.js`/`resource-sync.js`，门面 51 行） |
| `src/logs.js` | `getTrafficStats` | 815 | 578 | dev | 已完成（S4-1：实现移至 `src/modules/logs/traffic-stats/` 6 个文件、最长函数 49 行，`logs.js` 保留同名薄包装） |
| `src/profile.js` | `normalizeProfileConfig` | 221 | 434 | dev | 已完成（S4-2：实现移至 `src/modules/profile/normalize/` 6 个文件、最长函数 55 行，`profile.js` 保留同名导出） |
| `src/aggregates.js` | `normalizeAggregateInput` | 668 | 413 | dev | 已完成（S4-3：实现移至 `src/modules/aggregates/normalize/` 10 个文件、最长函数 44 行，`aggregates.js` 保留同名导出） |
| `src/tvbox.js` | `buildTvboxConfig` | 695 | 345 | dev | 已完成（S4-7：实现移至 `src/modules/tvbox/config/` 3 个文件、最长函数 46 行，`tvbox.js` 保留同名导出并以冻结 deps 注入私有依赖；`fetchRemoteText` 安全链留在原处零改动） |
| `src/resources.js` | `normalizeResourceInput` | 201 | 283 | dev | 已完成（S4-5：实现移至 `src/modules/resources/normalize/` 6 个文件、最长函数 30 行，`resources.js` 保留同名导出） |
| `src/profile.js` | `buildProfileContent` | 821 | 269 | dev | 已完成（S4-2：实现移至 `src/modules/profile/content/` 6 个文件、最长函数 44 行，`profile.js` 保留同名导出） |
| `src/book-source-checks.js` | `fetchWithRedirects` | — | — | dev | 已完成（S4-17：实现按原顺序分段移至 `src/modules/book-source-checks/fetch/` 2 个文件、分段后最长函数 58 行，初始/每跳 `assertSafeUrl(allowPrivate:false)`、GET/manual/仅 UA、5 跳上限与超时/取消分类零改动；同批 probe 组合与批次执行/启动/取消/单条复检移至 `run/` 4 个文件、最长函数 59 行，timing/activeRuns 单主状态不变，公共导出名/typeof/arity 不变） |
| `src/tvbox-aggregates.js` | `buildTvboxIndex` | 150 | 231 | dev | 已完成（S4-7：实现移至 `src/modules/tvbox/index/` 3 个文件、最长函数 41 行，`tvbox-aggregates.js` 保留同名导出） |
| `src/notifications.js` | `normalizeChannelInput` | — | — | dev | 已完成（S4-15：实现按原字段顺序无重排分段移至 `src/modules/notifications/normalize/` 2 个文件、最长函数 41 行，`notifications.js` 保留同名导出；同批 `dispatchEvent`/`buildChannelRequest`/`deliverOnce` 及投递队列移至 `delivery/` 5 个文件、最长函数 50 行，公共导出名/typeof/arity 不变） |
| `src/resources.js` | `normalizeAiPricing` | 144 | 197 | dev | 已完成（S4-4：实现移至 `src/modules/resources/ai-config/` 8 个文件、最长函数 58 行，`resources.js` 保留同名导出） |
| `src/resources.js` | `normalizeAiTypeConfig` | 764 | 197 | dev | 已完成（S4-4：实现移至 `src/modules/resources/ai-config/` 8 个文件、最长函数 58 行，`resources.js` 保留同名导出） |
| `src/resources.js` | `normalizeAiModelConfig` | 1058 | 197 | dev | 已完成（S4-4：实现移至 `src/modules/resources/ai-config/` 8 个文件、最长函数 58 行，`resources.js` 保留同名导出） |
| `src/mcp.js` | `normalizeMcpServerInput` | 420 | 193 | dev | 已完成（S4-18：实现按原字段/分支顺序分段移至 `src/modules/mcp-server/normalize/` 4 个文件、分段后目录内最长函数 52 行（`validateUpstreamUrl`，`normalizePairs` 40 行、主体 51 行）；共享项经冻结 deps 注入，`mcp.js` 保留同名导出，公共签名/arity 不变） |

## 5. legacy 根模块（`src/*.js`，30 个）

目标是迁入 `src/modules/<domain>/`、`src/infra/` 或 `src/shared/`（零依赖纯函数）；`src/app.js`（装配）、`src/errors.js` 属基础设施，迁移时并入 `src/infra/`（S4-6 已把 `paths.js`、`client-ip.js` 移至 `src/infra/`；S4-8/S4-9 已把 `db.js` 两批归位 `src/db/` 并收成 51 行纯门面；S4-5b 已把 `crypto.js` 移至 `src/infra/`，均移出本表）。按改动次数降序：

| 文件 | 行数 | 改动次数 | 负责人 | 状态 |
| --- | ---: | ---: | --- | --- |
| `src/resources.js` | 442 | 25 | dev | 待迁移（S4-4 已把 AI 模型配置归一化与专用 helper/常量移至 `src/modules/resources/ai-config/`；S4-5 已把资源输入归一化移至 `src/modules/resources/normalize/`） |
| `src/aggregates.js` | 402 | 24 | dev | 待迁移（S4-3 已把归一化校验与共享常量、AI 策略/权重 helper 移至 `src/modules/aggregates/normalize/`；S4-10 已把配置生成域移至 `src/modules/aggregates/config-build/`、统计与行映射移至 `src/modules/aggregates/stats/`，保留薄门面与 CRUD 尾段） |
| `src/mcp-server.js` | 384 | 22 | dev | 待迁移（S4-12 已把 profile/工具开关/依赖与风险标注域移至 `src/modules/mcp-server/profiles/`，保留 19 行版本位点、常量区与 MCP 主逻辑门面） |
| `src/logs.js` | 365 | 17 | dev | 待迁移（S4-1 已把流量统计移至 `src/modules/logs/traffic-stats/`；S4-11 已把查询过滤域移至 `src/modules/logs/queries/`，保留写入域与薄门面） |
| `src/tvbox.js` | 503 | 10 | dev | 待迁移（S4-7 已把聚合构建移至 `src/modules/tvbox/config/`；S4-11 已把归一化/合并域移至 `src/modules/tvbox/{normalize,merge}/`，`fetchRemoteText` 安全链留守原处零改动） |
| `src/substore.js` | 752 | 9 | dev | 待迁移（S4-13 已把隐藏链接/访问令牌域 11 函数移至 `src/modules/substore/hidden-links/`，保留 request/归一化/CRUD/聚合组合与输出门面） |
| `src/settings.js` | 325 | 9 | dev | 待迁移（S4-13 已把更新域按原字段顺序无重排分段移至 `src/modules/settings/update/`，读取域与 `getSettingsForClient` 留根门面；原 `updateSettings#0` 函数豁免已删除） |
| `src/versions.js` | 1321 | 7 | dev | 待迁移（S4-14 已把 diff/LCS 与恢复域移至 `src/modules/versions/`，共享 `splitLines`、脱敏、摘要、历史/快照、列表、集合统计及清理/保留策略留根门面） |
| `src/notifications.js` | 695 | 7 | dev | 待迁移（S4-15 已把渠道归一化移至 `src/modules/notifications/normalize/`、事件派发/请求构造/单次投递及队列状态移至 `src/modules/notifications/delivery/`，保留 CRUD/公开投影/审计/发送记录/测试通知门面） |
| `src/audit-detail.js` | 998 | 6 | dev | 待迁移（S4-16 已按五类审计对象归位 `src/modules/audit-detail/`，构建内核/预算常量/共享清洗与掩码及设置/凭据/初始化留根门面；全部改后函数 ≤60 行） |
| `src/resource-import.js` | 15 | 6 | dev | 待迁移（S4-19 已把实现整迁 `src/modules/resources/import/`，`importResourceFromUrl` 按原顺序分段 ≤60 行（tvbox→rules→book_source→raw 分支顺序与 result 键构造时机不变）；根收敛纯 re-export 门面） |
| `src/tvbox-aggregates.js` | 323 | 5 | dev | 待迁移（S4-7 已把多仓索引构建移至 `src/modules/tvbox/index/`） |
| `src/book-source-checks.js` | 1382 | 5 | dev | 待迁移（S4-17 已把单地址重定向探测内核移至 `src/modules/book-source-checks/fetch/`、探测组合与批次执行/启动/取消/单条复检移至 `src/modules/book-source-checks/run/`，保留常量/timing 单例/L1-L2 构造/全集与 DB/看板/详情/导出/自动体检门面；原三条函数豁免 `executeRun#0`/`worker#0`/`startBookSourceCheckRun#0` 随迁出删除，文件级 size 豁免 maxLines 收敛为 1382） |
| `src/mcp.js` | 1082 | 5 | dev | 待迁移（S4-18 已把输入归一化域移至 `src/modules/mcp-server/normalize/`、客户端配置导出域移至 `src/modules/mcp-server/export/`，保留共享项、DB 行查询与 CRUD/序列化/缓存/工具开关门面） |
| `src/family.js` | 676 | 4 | dev | 待迁移（S4-19 已把归一化/探测/渲染三域移至 `src/modules/family/{normalize,probe,render}/`，均按原顺序分段 ≤60 行（render 分段 ≤80）；常量、安全链、CRUD/序列化、checks 编排、状态页 token 留根门面） |
| `src/auth.js` | 30 | 4 | dev | 待迁移（S4-19 已把实现整迁 `src/modules/auth/core/`，sessions/attempts Map、initializing 与 60s 清理 interval 单例随实现唯一；根收敛纯 re-export 门面） |
| `src/resource-sync.js` | 14 | 4 | dev | 待迁移（S4-19 已把实现整迁 `src/modules/resources/sync/`，`syncDueResources` 按原顺序分段 ≤60 行，`running`/`timer` 单例随实现唯一，经根门面取 `importResourceFromUrl` 不直连 `import/`；原 `syncDueResources#0` 函数豁免已删除；根收敛纯 re-export 门面） |
| `src/legado.js` | 88 | 3 | dev | 待迁移（S4-24 已把书源解析/校验域按 6 段归位 `src/modules/legado/parse/`、最长分段 50 行，`sourceKey` 对 owner 导出单副本；merge/stringify 与 KIND/CONTENT_TYPE 字面常量留根门面） |
| `src/profile.js` | 124 | 3 | dev | 待迁移（S4-2 已把常量、校验、生成与隐藏链接移至 `src/modules/profile/`，剩余默认配置、`{{BASE}}` 替换与版本快照） |
| `src/mcp-gateway.js` | 22 | 3 | dev | 待迁移（S4-20 已把实现整迁 `src/modules/mcp/gateway/`；限流、SSE 注册表、审计与 endpoint 分段语义不变；根收敛纯 re-export 门面，原文件级 size 豁免已删除） |
| `src/legado-rules.js` | 114 | 2 | dev | 待迁移（S4-24 已把规则解析/归一化/ID 唯一化域归位 `src/modules/legado/rules/`，`parseLegadoRuleDocument` 拆编排入口 + `validateRuleEntry` 两段、最长 56 行；merge/stringify 与 CONTENT_TYPE 字面常量留根门面） |
| `src/mcp-tokens.js` | 31 | 2 | dev | 待迁移（S4-20 已把实现整迁 `src/modules/mcp/token-store/`；归一化、哈希存储、轮换/撤销与鉴权单例不变；根收敛纯 re-export 门面） |
| `src/app.js` | 168 | 2 | dev | 待迁移 |
| `src/subscription-checks.js` | 808 | 2 | dev | 待迁移（S4-21 已拆出探测/错误/userinfo 至 `src/modules/subscription-checks/probe/`，单条/批次/run/自动与清理至 `run/`；active/runs/auto 六状态唯一，DB/阈值/通知构造与共享时间常量留根门面；全部随迁/新函数 ≤60 行，文件级 size 豁免 maxLines 收敛为 808） |
| `src/aggregate-versions.js` | 446 | 1 | dev | 待迁移（S4-25 用户裁决延期：db 私有目录 + p2cd 双锁——`src/db/` 为 PRIVATE_DIRS 私有目录（owner=`src/db.js` 门面，非 owner 引用即违规），p2cd 契约禁 aggregates 域 SQL 直访，本文件含 11 处 `db.prepare(` 无合规落位；根模块允许 SQL 且不触发 isNew 严判，原地合法；待 db 域扩展后归位） |
| `src/tvbox-checks.js` | 400 | 1 | dev | 待迁移（S4-22 已把探测安全链/预览归位 `src/modules/tvbox-checks/fetch/`、run 生命周期归位 `run/`；timing 单例与 LOG_MODULE/checkLogger 留根注入，activeRuns/activeRunId 唯一于 `run/state.js`，`rowToCheck`/`rowToChannel`/`invalidateTvboxLiveChannels` 留根查询侧，`insertCheckRow`/`replaceCachedChannels` 单副本随迁 `run/rows.js`；fetch/run 域零互引零反引根，公共导出/键序/错误文案不变） |
| `src/mcp-upstream.js` | 49 | 1 | dev | 待迁移（S4-20 已把 HTTP/SSE/WS/stdio 与工具检查整迁 `src/modules/mcp/upstream/`；根保留 13 个常量字面与冻结 deps 单次注入；锁、冷却与并发计数单例不变） |
| `src/holiday-fetch.js` | 276 | 1 | dev | 待迁移（S4-23 已把解析/拉取/窗口缓存归位 `src/modules/holidays/{parse,fetch,window}/`，`src/infra/{holiday-calendar,holiday-describe,holidays}.js` 整迁 `src/modules/holidays/`，公共入口按裁决归位 `service.js`；19 个公共常量、`refreshState`/`cacheVersion`、设置/清缓存/调度与测试钩子留根门面，公共导出/键序/错误文案不变） |
| `src/errors.js` | 8 | 1 | dev | 待迁移 |

## 6. infra→legacy 分层白名单（留给 S4，7 条）

S3-6c 起分层检查纳入 `npm run lint`（规则见 coding-standards 2.2）。以下存量边登记在 `.quality/layer-allowlist.json`（`task: "S4"`），只减不增；S4 迁移（db/paths/crypto/settings 归 infra、启动/关闭步骤改注入、假日域迁入 modules）消化一条删一条，违规消失而条目未删会被判“过期”失败。S4-23 已把假日域整体迁入 `src/modules/holidays/`，五条 holiday 边（`holiday-calendar→db`、`holiday-calendar→holiday-fetch`、`holiday-describe→holiday-fetch`、`holidays→db`、`holidays→holiday-fetch`）随迁移删除，白名单 14→9。

| 源文件 | 依赖的 legacy 模块 | 条数 | 状态 |
| --- | --- | ---: | --- |
| `src/infra/lifecycle.js` | `auth`、`mcp-server`、`settings`、`substore` | 4 | 待迁移（S4-6 已消化 `client-ip`、`paths`；S4-5b 已消化 `crypto`；S4-19 后 `auth` 实现已迁 `src/modules/auth/core/`，该边仍指向根门面 `src/auth.js`，条目保留逐字节不变，留 lifecycle/shutdown 注入改造批消化） |
| `src/infra/shutdown.js` | `db`、`family`、`logs` | 3 | 待迁移（S4-19 后 `family` 实现已迁 `src/modules/family/`，该边仍指向根门面 `src/family.js`，条目保留逐字节不变，留 lifecycle/shutdown 注入改造批消化） |

## 7. 其他门禁缺口

| 项 | 现状 | 计划 | 负责人 | 状态 |
| --- | --- | --- | --- | --- |
| 导入环（S3-1b） | 原 `src/tvbox.js` ↔ `src/tvbox-templates.js` 1 个环已解：`isBlockedHostname`/`isPrivateIp` 抽到 `src/shared/net-guard.js`（`tvbox.js` 再导出）；零依赖全图检查 `node scripts/check-import-cycles.mjs` 已接入 `npm run lint`/`gate:dev`，全仓 0 环 | 无 | dev | 已完成 |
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
| 依赖方向 + 分层门禁（S3-6c） | `src/http/query-flag.js` 移到 `src/shared/query-flag.js`（直接改 3 处引用，不保留 re-export）；`src/http/public-content.js` 含 `res.writeHead/end`，留在 http 作为 2.2 永久例外；`src/infra/background-tasks.js` 不再 import 9 个业务模块，改由 `server.js` → `startApplication({ backgroundTasks })` → `startBackgroundTasks` 注入（顺序/间隔/日志不变，漏注入启动即报错）；`npm run lint` 新增全图分层检查（白名单 18 条，见第 6 节）与 `src/**` 关键规则禁用注释拦截；`check:size` 新增 size-exempt 只减不增（新增/放大须带当前任务短码 `SIZE_EXEMPT_TASK` → active 任务 title 首段，拿不到 base 失败关闭） | 第 6 节 18 条随 S4 消化 | dev | 已完成 |
| `test/**/*.mjs` 规模分类 | `check:size` 把 fixtures/helpers 的 `.mjs` 归为 backend 类（400/600 行），与 `test/**/*.js` 的 test 类不一致 | 门禁脚本修正留给后续任务 | dev | 待处理 |

## 8. 前端可访问性（a11y）债务（S5-3 起）

S5-3 起前端 a11y 由两条机器检查把守：`web/src/**/*.tsx`（含 `*.test.tsx`）的 jsx-a11y（warn 起步、不修存量）与 `e2e/a11y/axe-smoke.spec.ts` 六页 axe 冒烟（critical/serious 精确基线，moderate/minor 只登记）。规则与判定口径见 `docs/coding-standards.md` 第 24 节；本节只登记、不修复，清理顺序另立项。

- 测量快照：2026-11-24，基线 `88e356f` + S5-3 工作区改动。命令：`npx eslint . -f json`（jsx-a11y 聚合）与 `npx playwright test --config e2e/playwright.config.ts e2e/a11y/axe-smoke.spec.ts`（六页 impact 分布）。**数字以重新测量为准**，不作为门禁阈值；只写可核对的具体计数。
- 维护：只减不增。jsx-a11y 存量清理完成后才把规则转 error；axe 基线条目删除/收敛须与 `e2e/a11y/axe-smoke.spec.ts` 的 `BASELINE` 同一提交修改，本节编号（A11Y-NN）与基线条目 `debt` 字段双向可检索。

### 8.1 jsx-a11y（ESLint warn，0 error）

本轮全量 `npm run lint:all` 共 106 条 jsx-a11y 警告、0 error（总 warning 数含非 a11y 存量，以命令输出为准），覆盖 9 条规则、48 个文件（含 `*.test.tsx`）；`web/*.ts` 与 `e2e/**` 不纳入、0 条。

| 检查项（rule id） | 来源 | 级别 | 数量 | 样例（文件:行） | 负责人 | 计划批次 | 状态 |
| --- | --- | --- | ---: | --- | --- | --- | --- |
| `jsx-a11y/label-has-for` | `web/src/**/*.tsx` | warn | 52（34 文件） | `web/src/components/common/form-field.tsx:49` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/label-has-associated-control` | `web/src/**/*.tsx` | warn | 24（19 文件） | `web/src/components/mcp/export-dialog.tsx:60` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/no-autofocus` | `web/src/**/*.tsx` | warn | 12（11 文件） | `web/src/components/common/confirm-dialog.tsx:76` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/click-events-have-key-events` | `web/src/**/*.tsx` | warn | 7（3 文件） | `web/src/components/mcp/check-feedback.test.tsx:63` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/no-static-element-interactions` | `web/src/**/*.tsx` | warn | 4（2 文件） | `web/src/components/mcp/check-feedback.test.tsx:63` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/no-noninteractive-element-interactions` | `web/src/**/*.tsx` | warn | 3（2 文件） | `web/src/components/mcp/check-feedback.tsx:78` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/no-noninteractive-tabindex` | `web/src/**/*.tsx` | warn | 2（2 文件） | `web/src/components/common/data-table.tsx:127` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/heading-has-content` | `web/src/**/*.tsx` | warn | 1（1 文件） | `web/src/components/ui/card.tsx:23` | dev | 后续清理批次（未立项） | 待处理 |
| `jsx-a11y/media-has-caption` | `web/src/**/*.tsx` | warn | 1（1 文件） | `web/src/pages/resources/ai-model/test-result-panel.tsx:58` | dev | 后续清理批次（未立项） | 待处理 |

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

### 8.2 axe 六页 critical/serious（精确基线，7 条）

六页实测 critical 0、serious 7（合计 7）。基线条目与 `e2e/a11y/axe-smoke.spec.ts` 的 `BASELINE` 一一对应：按 `(页面, rule id, target)` 精确比对节点数，新增键、节点数超出、未收敛、条目过期、impact 不一致均失败；只减不增。

| 编号 | 检查项（rule id） | 来源（页面） | 级别 | 数量 | 样例（页面 + target + 根因） | 负责人 | 计划批次 | 状态 |
| --- | --- | --- | --- | ---: | --- | --- | --- | --- |
| A11Y-01 | `label-content-name-mismatch` | `#/` | serious | 1 | `#/` + `.xl\:px-4`（壳品牌链接 aria-label 未含可见文本 Sub-Deck） | dev | 后续清理批次（未立项） | 待处理 |
| A11Y-02 | `label-content-name-mismatch` | `#/aggregates` | serious | 1 | `#/aggregates` + `.xl\:px-4`（同上） | dev | 后续清理批次（未立项） | 待处理 |
| A11Y-03 | `label-content-name-mismatch` | `#/settings` | serious | 1 | `#/settings` + `.xl\:px-4`（同上） | dev | 后续清理批次（未立项） | 待处理 |
| A11Y-04 | `label-content-name-mismatch` | `#/settings` | serious | 1 | `#/settings` + `button[aria-label="关闭设置迁移提示"]`（aria-label 未含可见文本「知道了」） | dev | 后续清理批次（未立项） | 待处理 |
| A11Y-05 | `label-content-name-mismatch` | `#/logs` | serious | 1 | `#/logs` + `.xl\:px-4`（同 A11Y-01） | dev | 后续清理批次（未立项） | 待处理 |
| A11Y-06 | `label-content-name-mismatch` | `#/mcp` | serious | 1 | `#/mcp` + `.px-3`（同 A11Y-01） | dev | 后续清理批次（未立项） | 待处理 |
| A11Y-07 | `label-content-name-mismatch` | `#/mcp` | serious | 1 | `#/mcp` + `.hover\:underline`（通知提示「去设置」链接 aria-label 未含可见文本「去设置」） | dev | 后续清理批次（未立项） | 待处理 |

### 8.3 axe 六页 moderate/minor（只登记，不阻断）

| 检查项（rule id） | 来源（页面） | 级别 | 数量 | 样例（页面 + rule id） | 负责人 | 计划批次 | 状态 |
| --- | --- | --- | ---: | --- | --- | --- | --- |
| `region` | `#/` | moderate | 2 | `#/` + `region` | dev | 后续清理批次（未立项） | 待处理 |
| `region` | `#/aggregates` | moderate | 2 | `#/aggregates` + `region` | dev | 后续清理批次（未立项） | 待处理 |
| `region` | `#/settings` | moderate | 2 | `#/settings` + `region` | dev | 后续清理批次（未立项） | 待处理 |
| `region` | `#/logs` | moderate | 2 | `#/logs` + `region` | dev | 后续清理批次（未立项） | 待处理 |
| `heading-order` | `#/logs` | moderate | 1 | `#/logs` + `heading-order` | dev | 后续清理批次（未立项） | 待处理 |
| `region` | `#/mcp` | moderate | 2 | `#/mcp` + `region` | dev | 后续清理批次（未立项） | 待处理 |

minor 本轮 0 条。

### 8.4 已知限制

- axe 只扫桌面 1440×900 + 页面默认主题；390px 与深色主题未纳入本批（后续候选）。
- 六页只扫各自默认态（不打开弹窗、不切 Tab、不进详情）；axe `incomplete`（needs review）不计入失败，也不在本节登记。
- jsx-a11y 现为 warn，不阻断门禁；转 error 前必须先清空本节 8.1 存量，否则 `lint:all` 会直接打红。
- 基线 target 是 axe 生成的 CSS 选择器串，页面结构调整时可能漂移；只允许在同一页面、同一 rule id、同一本节条目下更新 target，不得借“更新指纹”扩大抑制范围。
