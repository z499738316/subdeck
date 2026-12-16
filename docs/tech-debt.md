---
status: current
owner: dev
updated: 2026-12-16
canonical_for: ["tech-debt"]
supersedes: []
---

# Subdeck 技术债清单

本页登记**当前仍存在**的规模、门禁、可访问性与全项目审计发现的待处理债务；已销项的历史台账已归档，本页不再展开。规则本身见 `docs/coding-standards.md` 第 2、5、19、24 节。

## 1. 当前规模快照（2026-12-15 复核）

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
| axe 六页 critical/serious | 0（基线为空） | `e2e/a11y/axe-smoke.spec.ts` |

复现命令：`npm run check:size:all`、`node scripts/check-import-cycles.ts`、`npx eslint . -f json`、`npm run e2e -- e2e/a11y/axe-smoke.spec.ts`。数字以当前命令输出为准，不写入门禁阈值。

## 2. 门禁已知限制（不阻断，已接受）

- **变更集口径**：format/size 只检查相对任务 base 的新增/修改/未跟踪文件；存量文件按阈值判定，不要求一次性清理历史违规。新文件仍严判。
- **测试文件规模**：`test/**` 不设文件行数上限，只检查函数 ≤60 行；这是为承载既有契约测试而保留的明确授权，需在评审时关注生产逻辑混入 `test/` 的风险。
- **lint 警告**：全量 `eslint .` 只拦 error；warning 只报告。`complexity`（30）与 `max-params`（6）为 warn，2026-12-15 实测 0，但阈值不阻断 gate。
- **格式增量**：脏格式存量文件的逐行新增不做 Prettier 拦截（空白错误仍由 `git diff --check` 覆盖）；`.quality/format-exempt.json` 为空后新增例外必须写明理由。
- **e2e 并发**：`workers: 1`、`retries: 0`；视觉锚点只在单机单 Chromium、`deviceScaleFactor=1` 下比较，不承诺跨机器字体差异。
- **布局自检**：`ui:check` 仅在相对 base 改动 `web/` 时执行；`e2e/ui-check/**` 与 `scripts/ui-check.ts` 自身改动靠评审把关，不触发布局自检。
- **结构提示**：嵌套层级、HTML/Markdown 格式未纳入门禁；函数规模按 AST 名称 + 出现顺序近似匹配，重命名/移动按新函数严判。
- **gate 复用**：`gate:test` 复用要求记录存在、指纹一致且工作区干净；任一条件不满足即全量重跑，不跳过任何测试步骤。

## 3. 前端可访问性（a11y）

- jsx-a11y 自 S6-7 起为 error 门禁（3 条推荐集原值为 off 的规则除外）；例外仅 `no-autofocus`、`media-has-caption`、`no-noninteractive-tabindex` 三类带理由的行内 `eslint-disable-next-line`。
- axe 六页冒烟只扫桌面 1440×900 + 默认主题、每页默认态；390px 与深色主题未纳入。`incomplete`（needs review）不计失败。
- `moderate`/`minor` 只输出清单、不阻断；当前登记的 `region` 与 `heading-order` 不作为债务计数，也不得据此新增抑制。
- 基线 target 是 axe 生成的 CSS 选择器串，页面结构调整时可能漂移；只允许在同一页面、同一 rule id、同一登记条目下更新 target，不得借更新指纹扩大抑制范围。

## 4. 全项目审计待处理（2026-12-07，2026-12-15 复核）

本轮已销项：出站 fetch 统一 undici 并固定已校验地址（DNS rebinding，4.12.0）、MCP WebSocket（ws/wss）上游连接改为校验阶段固定 IP（每连接独立 dispatcher，保留原域名 SNI/Host 与证书校验）、12 条 ESLint 结构告警、`isPlainObject`/`clampText` 重复实现、资源自动同步 `LIMIT 20` 饿死与重入、列表刷新失败清空缓存、TVBox 失效 key、限流时钟注入失效、CI `gate-dev` 缺 Playwright、E2E 失败证据未上传、E2E teardown 所有权、访问日志 detail 裁剪、旧 `infra/crypto.js`/`infra/paths.js`、MCP/监控/versions 死副本、前端死组件与 8 个无引用夹具、文档版本漂移。以下为仍需单独立项处理的债务，按优先级排列。

| 优先级 | 项 | 位置 | 下一步 |
| --- | --- | --- | --- |
| 高 | 公开 profile 读路径逐成员写库并反复全表扫描 | `src/modules/b6a/public/content.ts`、`src/modules/b3b/aggregates/{content,repository-data}.ts` | 请求内一次性加载链接/token 映射，仅在 token 变化时 UPDATE |
| 高 | SQLite 未显式设置 `journal_mode`/`synchronous` | `src/platform/database-file.ts`、`src/platform/db.ts` | 评估 WAL + NORMAL，先补备份/恢复与并发测试 |
| 高 | 访问日志逐请求同步 INSERT（文档已改为同步口径） | `src/modules/b6a/access-log.ts`、`src/modules/b5a/gateway/access-log.ts` | 评估有界队列 + 复用 prepared statement + 关闭前 flush |
| 高 | 订阅/聚合/资源列表 N+1 与分页后 enrich | `src/modules/b3b/subscriptions/service.ts`、`b3b/aggregates/{service,stats}`、`b3b/resources/{repository,operations}.ts` | 批量预加载 Map，先分页/过滤再 enrich |
| 高 | 外部冻结面 500 无错误日志 | `src/http/fastify/errors.ts` 与 b4/b5a/b5b/b6a plugin 的 hijack catch | 原生 500 出口统一记录脱敏后的 `name/message` |
| 高 | 关闭时 B3c 体检 run 未取消/等待 | `src/composition/b3c-services.ts`、`src/modules/b3c/subscription/run.ts` | `dispose()` abort 活跃 run 并在关闭预算内 finalize |
| 中 | AI 失败通知 `failures` Map 无全局上限 | `src/modules/b6a/notifications.ts` | 限制全局 key 数/窗口并定期清理 |
| 中 | 后台维护任务全表扫描、启动即大 DELETE | `src/modules/b6a/tasks.ts`、`src/modules/b6a/tasks-monitor.ts` | 到期条件下推 SQL，删除分批并复用 prepared statement |
| 中 | release 版本位点耦合的死文件 | `src/modules/mcp-server/core/constants.ts` | 迁移 release 版本位点后删除 |
| 中 | 前端列表硬编码 `pageSize=200`，计数按已加载数 | `web/src/lib/api/{resources,aggregates,mcp,checks}.ts`、`web/src/app/app-shell.tsx` | 使用 `pagination.total`；补截断提示或加载更多 |
| 中 | Recharts/CodeMirror 静态进入非图表/非编辑器首屏 | `web/src/components/common/{chart-body,code-editor}.tsx` | 按 tab/组件 `React.lazy` |
| 中 | API 超时/取消只覆盖响应头 | `web/src/lib/api/client.ts` | 超时与外部 abort 覆盖到 body 读取完成 |
| 中 | 全仓 size/format 无阻断式 full run；gate base 两套解析 | `scripts/check-size.ts`、`scripts/check-format.ts`、`scripts/lib/gate-common.ts` 与 `gate-fingerprint.ts` | 增加可阻断 full 检查；合并 `resolveBase` |
| 中 | root-only、realdata、perf 用例默认跳过，标准 CI 无覆盖 | `test/dockerfile-open-source.test.ts`、`test/monitor-install-*.test.ts`、`test/*-realdata.test.ts`、`test/fixture-perf.test.ts` | root 容器 job + skip 基线；受控 nightly/manual job |
| 低 | 工具链 peer 依赖：`eslint-plugin-jsx-a11y@6.10.2` 的 peer 只声明 `eslint ^3–^9`，项目使用 `eslint@10.15.0`，保留 `.npmrc` 的 `legacy-peer-deps=true`（Node 单一来源与 `@types/node` 26.6.12 已在 W2-4 收敛） | `.npmrc`、`docs/coding-standards.md` §24.1 | 升级 `eslint-plugin-jsx-a11y` 声明支持 ESLint 10 后移除并做干净 `npm ci` 验证；证据与重评触发条件见 `docs/dependency-decisions.md` |
| 中 | 测试/运行临时目录残留：`/tmp` 累积 `subdeck-*` 目录与测试生成的 `secret.key`，部分测试未清理 | `test/**` teardown、`scripts/e2e-sharded.ts` | 清理残留；补测试临时目录清理与 CI/门禁检查 |
| 中 | 外置 Sub-Store API 免私网校验：`SUBSTORE_API_URL` 可为远程/内网，管理员配置视为受信 | `src/modules/b3b/substore-client.ts` | 06-decision-01 裁决保持现状；4.12.0 只统一 HTTP 客户端（单次解析并绑定），如需私网校验单独立项 |
| 低 | 不支持出站环境代理（`HTTP(S)_PROXY`/`ALL_PROXY`）：应用不读取也不新增代理开关 | `src/infra/outbound-http.ts` | 06-decision-01 裁决按现状（TUN/fake-IP 由系统网络层处理）；如需环境代理另行立项 |
| 低 | 子路径反代的登录 Cookie `Path` 固定为 `/`，同域其他应用共享 `cd_session` 名 | `src/http/fastify/auth-routes.ts` | 如出现同域多应用冲突，增加 `COOKIE_PATH` 配置并补 Cookie 清理/测试；当前文档建议用独立子域名隔离 |
| 低 | 本地 e2e 产物无保留策略 | `scripts/e2e-sharded.ts`、`scripts/lib/gate-test-run.ts` | 成功清理、失败保留最近 N 份；gate 日志轮转 |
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
