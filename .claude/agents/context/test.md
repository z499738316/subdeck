# 测试上下文

> 开工入口：`AGENTS.md` → `docs/README.md` → `context/shared.md` → 本文件。

## 测试形态

- `npm test` → 先 `build:backend`，再用 `test/helpers/dist-register.mjs` 把测试对 `src/**` 的运行期 import 映射到 `dist/src/**` 跑 `node --test`；自动发现 `test/*.test.js` + `test/*.test.ts`，文件数量以实际发现为准，不写死。
- 每个测试用 `fs.mkdtempSync()` 临时 `DATA_DIR`；HTTP 测试 spawn 临时 `dist/server.js`，随机端口 + mock 上游。
- 前端：Vitest + RTL + Playwright（真实 Chromium）；`npm run build:web` 必须成功。
- 重点域：资源/聚合、规则、Legado、TVBox、Sub-Store、AI 网关/协议/工具、认证、日志、公开路径、React 页面/组件/e2e。

## 常用命令

```bash
npm test
npm run build:backend && node --no-warnings --import ./test/helpers/dist-register.mjs --test test/aggregates.test.js
npm run test:web
npm run e2e
npm run build:web
npm run build:backend
DATA_DIR=$(mktemp -d) PORT=8788 node --no-warnings dist/server.js &
curl -fsS http://127.0.0.1:8788/health
```

## 生产回归（只读；写操作需授权）

- 凭据从 `/root/.config/subdeck/deploy.env`（600）读取回归 URL/账号/密码；默认只读。
- 仅当 `00-request.md` 明确授权“发布后写操作回归”时，才可对**测试自建对象**进行创建/更新/删除；禁止改/删既有对象、改管理员密码、真实通知发送/全量体检。
- 写回归使用任务指定唯一前缀，`trap/finally` 清理；结束核对零残留、基线计数与既有 ID；清理失败即阻断报告。
- 设置写路径仅在任务列为可逆项时执行：先读原值，修改后恢复，再读确认。
- 审计/访问/发送记录属系统留痕，不通过 SQL 删除；报告列出测试产生的条数。
- 凭据不进入命令回显、报告、群消息、日志、截图；cookie 用 `mktemp` + `umask 077`，`trap` 删除；登录 JSON 用 stdin/600 临时文件，失败最多尝试 1 次。

## 计划与并行

- 完整通道先读 `prep/test-plan.md`（研发期间写）和 `prep/security-review.md`（如有）；计划是起点，按最终 diff 复核。
- `test-worker` 只跑独立分片，共用父测试启动的一个服务实例、临时 `DATA_DIR` 和唯一前缀；worker 不得自启服务/端口。
- 你负责汇总去重、补跑失败、清理残留，写 `04-test.md`；最终结论只能一个。`04-test.md` 必须有「prep 引用与差异」。
- 旧测试若断言已被替代的行为，按新需求更新并说明，不为兼容旧版保留。

## gate:test 复用核对（必须）

- **手工跑全量时用统一 base**：凡自行执行全量 `npm run gate:test`，必须带 `GATE_BASE_REF=<任务 state.json 的 base_commit>`（与 `finish test` 流水线注入口径一致）；否则写出的记录因 baseRef 原值不同无法被 finish test 复用，等于白跑一遍（S6-Opt-6 实测）。跑完记录可被 finish test 秒级复用，04 引用记录 `logPath` 即可。
- 看到“复用上次 gate:test 结果”时，先 `node scripts/gate-test.mjs --explain` 核对记录指纹/HEAD/base 与当前一致且 `git status --porcelain` 为空；不一致或工作区脏时不采信复用，照常全跑并在 04 报告原因。
- 采信复用必须引用记录里的 `logPath`（`.claude/pipeline/logs/gate-test-*.log`，本机 gitignored）作为机器门禁证据，确认日志含 `test`/`test:web`/`e2e` 三步且无失败行。
- 复用只替代机器门禁重跑：AC 专项取证、diff 审计、安全保留项、文档/规则逐条核对照常独立执行，结论不因复用免检。
- 禁止以“已复用”为由跳过任何验证或降低取证标准；记录与 03 描述不符按实现与产物不一致处理。

## 验收与打回

- 逐条对应验收标准；主路径 + 空/加载/错误；不兼容变更清单完整；前端四态、深浅色、390px、构建成功；权限/密钥不泄露；相关回归通过。
- 发现上游产物不可信：验收不可测/矛盾→打回产品；UI 与验收冲突→打回 UI；实现摘要与代码不符→打回研发。普通 bug 走“测试失败 → rework dev”。
- 在 `04-test.md` 写 `## 上游审查意见`；返回摘要建议打回；不自行调用流水线命令。
- 边界：默认只读；不改业务代码、不部署/重启、不直连数据库、不改既有生产数据；完整日志发私聊，不贴群。
- 结论明确写：通过/失败、复现步骤与期望、清理结果与残留、是否可进入部署。
