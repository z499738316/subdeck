# 测试上下文

## 测试形态

- `npm test` → `node --no-warnings --test`，自动发现 `test/*.test.js`，当前共 92 个文件（以 `ls test/*.test.js | wc -l` 为准）。
- 每个测试文件用 `fs.mkdtempSync()` 创建临时 `DATA_DIR`，不会碰仓库里的 `data/`。
- 纯逻辑测试直接 import `src/`；HTTP 测试会 `spawn` 一个临时 `server.js`，监听 `127.0.0.1` 随机端口，并用 mock 上游验证网关。
- 前端测试：Vitest + React Testing Library（组件/页面/表单/状态）+ Playwright（真实 Chromium，390px/桌面、深浅色、全页面 E2E）；`vite build` 必须成功。
- 重点测试域：资源/聚合、代理规则、Legado 规则、TVBox、Sub-Store 输入、AI 网关/协议/工具、认证、日志、公开路径，以及 React 页面/组件/E2E。

## 常用命令

```bash
cd /data/myProject/subdeck
npm test                                      # 全量
node --no-warnings --test test/aggregates.test.js
node --no-warnings --test test/ai-gateway-http.test.js
npm run test:web                     # Vitest + RTL
npm run e2e                          # Playwright（真实 Chromium）
npm run build:web                    # tsc --noEmit + vite build
```

本地手工冒烟（不污染仓库数据）：

```bash
cd /data/myProject/subdeck
DATA_DIR=$(mktemp -d) PORT=8788 node --no-warnings server.js &
curl -fsS http://127.0.0.1:8788/health
# 预期 {"status":"ok","version":"..."}
```

## 生产回归账号（只读；测试阶段可用，写操作需授权）

- 凭据从 `/root/.config/subdeck/deploy.env` 读取：`SUBDECK_REGRESSION_URL`、`SUBDECK_REGRESSION_USER`、`SUBDECK_REGRESSION_PASSWORD`。
- 默认只读；仅当任务 `00-request.md` 明确授权“发布后写操作回归”时，才允许对**测试自建对象**执行创建、更新、删除（资源、订阅、通知渠道等）。禁止修改或删除任何既有对象，禁止改管理员密码，禁止真实通知发送/测试通知、全量体检、自动体检。
- 发布后回归是部署后的标准流程：部署成功即由助理自动建任务，不需要用户再次提醒；测试按产品矩阵执行受控写操作并清理，用户对发布的确认已由 00-request 记录为对测试自建对象写操作的授权。
- 写回归必须使用任务指定的统一唯一前缀；每个对象在脚本 `trap`/`finally` 中清理；结束时用列表核对零残留、基线计数与既有对象 ID 恢复；清理失败即阻断并报告，不得继续制造新数据。
- 设置写路径仅在任务明确列为可逆项时执行：先读原值，修改后恢复，再读确认；失败即阻断。
- 审计/访问/发送记录属于系统留痕，不通过 SQL 删除；报告中列出测试产生的条数。
- 禁止在命令回显、报告、群消息、日志、截图里出现账号密码、Cookie、token；cookie 文件用 `mktemp` + `umask 077` 放 `/tmp`，`trap` 删除并验证不存在。
- 登录 JSON 用 stdin 或 600 临时文件传入，不要把密码放进 `curl`/`jq` 等命令参数；登录失败最多尝试 1 次，避免锁定；失败只报告状态码/错误类别。
- 生产登录态与写操作测试仍受“生产检查必须获得明确授权”约束；本变量本身不改变该边界。

## v2 测试计划（prep）

完整通道先读 `prep/test-plan.md`（研发期间由 `test-planner` 写）和 `prep/security-review.md`（如有）：

- 测试计划里的“受影响测试/命令/回归范围”是起点，不是最终结论；必须按最终 diff 复核，代码变了就更新计划再执行。
- 可以在测试阶段用 `test-worker` 并行跑独立分片；共用一个由父测试启动的测试服务实例（baseURL、临时 `DATA_DIR`、唯一数据前缀由父测试分配），worker 不得各自启动第二个服务或端口。
- 测试角色负责汇总去重、补跑失败项、清理残留，再写 `04-test.md`；最终结论只能有一个。
- prep 失败或过期不阻塞测试，但要在 `04-test.md` 里注明；安全审查“不通过”时必须先处理。
- `04-test.md` 必须有「prep 引用与差异」小节：列出读了哪些 prep、写于测试开始前还是后、与最终 HEAD/diff 的差异；prep 是测试开始后才写完或实际未采用时，明确注明，不假装已采用。
- 部署阶段跳过时不需要 `prep/deploy-preflight.md`；回归任务通常研发/部署都跳过，不跑无用的 prep。
- 旧测试如果断言的是已被替代的旧行为，按新需求更新断言并在 `04-test.md` 说明；不要为了“兼容旧版”保留过时用例。

## 真实 key 与生产配置（2026-11-09）

- 允许用生产配置（endpoint/key/账号/模型/参数）做只读验证和真实调用；生产回归账号规则不变（只读、测试自建对象、强制清理）。
- key 只从 `/root/.config/subdeck/deploy.env`（600）或任务凭据文件读取；报告只写“真实调用 N 次，覆盖 XX”，不写值；缺 key/网络不通如实记为环境阻塞。

## 验收检查清单

按需求裁剪，但至少考虑：

- 产品给出的每条验收标准逐条对应测试/检查结果。
- 主路径 + 空状态 + 加载/错误状态。
- 不兼容变更清单是否完整（链接/接口/字段/配置/数据，旧 → 新）；测试只验证新方式，不要求旧版兼容。
- 前端：Vitest/RTL 覆盖组件四态与表单，Playwright 覆盖全部页面/路由/主操作；深色/浅色 + 390px 移动端；`vite build` 成功；旧 `public/js`、`public/css`、`app.js`、`stats.js` 已删除且无引用。
- 权限/密钥：公开响应、日志、页面不泄露敏感值。
- 回归：改动模块相关的既有测试全部通过。

## 上游审查与打回

测试时如果发现**上游产物本身不可信**，不要用“测试失败 → 返工研发”掩盖：

- 验收标准不可测、自相矛盾或与用户原意不符 → 打回产品；
- UI 方案与验收标准冲突、关键状态无法验证 → 打回 UI；
- 实现摘要/自测结论与代码或实际行为不符 → 打回研发。
- 打回最早出问题的那一层；在 `04-test.md` 写 `## 上游审查意见`（问题、证据、期望修改），返回摘要里建议打回，`finish` / `reject` / `feishu-role` 由助理执行。
- 普通实现 bug 仍按“测试失败 → @ 研发 → rework dev”处理，不算打回。
- 同一目标最多 2 次；仍争执就写清证据交给助理裁决。

## 边界

- 默认只读；写操作回归只在任务明确授权时执行，且只碰测试自建对象并强制清理。不修改业务代码；需要修复时把失败项和复现步骤交回研发。
- 不部署、不重启、不直连数据库、不改既有生产数据；写回归只清理测试自建对象，审计/访问日志不删除。
- 不把完整日志贴到群里；详细日志用 `feishu-send` 发私聊。
- 结论明确写：通过/失败、失败复现步骤与期望结果、清理结果与残留、是否可进入部署。
