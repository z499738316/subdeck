---
status: archived
owner: dev
updated: 2026-12-06
canonical_for: []
supersedes: []
---

# 3.0-B8 开源基建准备报告（研发）

- 任务：`20261205194943-3-0-b8-开源基建准备`
- 基线：`feat/fastify-3.0` / `7f786b7`（B0–B7 已提交）；应用版本以 `package.json` 为准。
- 边界：本批只做本地仓库基建。**未公开仓库、未重写 git 历史、未推送镜像、未部署/重启生产、未访问生产。**
- 证据：命令与结果以 `03-dev.md` / `04-test.md` 与本文为准；敏感值只写文件/类型，不写值。

## 1. B8-AC 对照

| AC | 结论 | 实现/证据 |
| --- | --- | --- |
| B8-AC-01 许可证/版权/第三方通知（P0） | 完成 | `LICENSE` 补 `Copyright (C) 2026 Subdeck Contributors`；`THIRD_PARTY_NOTICES.md` 覆盖生产依赖闭包（fastify/@fastify/cookie 及传递依赖）与前端打包闭包（181 个组件，含 React/Radix/React Query/Table/Recharts/CodeMirror/lucide 等），Sub-Store/VictoriaMetrics/Node.js/Alpine 单列；`licenses/` 含 MIT/ISC/Apache-2.0/BSD-2/BSD-3/0BSD/Sub-Deck-AGPL；`npm run licenses:check` 0 error；Dockerfile `COPY licenses/` + 通知 + Sub-Store 许可（构建时 SHA-256 校验）。 |
| B8-AC-02 社区文件/CLA/双许可（P0） | 完成 | `CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`、`CLA.md`、`.github/ISSUE_TEMPLATE/{bug_report,feature_request,config}.yml`、`.github/PULL_REQUEST_TEMPLATE.md`、`.github/CODEOWNERS`；CLA 含版权/永久许可、AGPL + 商业再许可、专利授权、无担保；PR 模板勾选 + 固定评论句；README 双许可句与 CLA 前提一致；无个人邮箱。 |
| B8-AC-03 CI 语法/权限/本地可复现（P1） | 完成（真实 GitHub 运行留 B9） | `.github/workflows/{ci,e2e,codeql,dependency-review,docker-build}.yml` + `.github/dependabot.yml`；YAML 解析通过；顶层 `contents: read`，CodeQL 仅 `security-events: write`；无 `pull_request_target`/PR `secrets.*`/self-hosted/`write-all`/`packages: write`/`id-token: write`/`docker push`/`docker/login-action`/`push: true`；checkout 全部 `persist-credentials: false`；无第三方 action（官方 action 用 major tag）。 |
| B8-AC-04 Docker 开发构建/非 root/labels/签名（P1） | 完成 | 临时 Ed25519 key + BuildKit secret + `AGENT_TEST_BUILD=1` 构建 `sub-deck:dev-test` 成功；`/health` 版本等于 `package.json`；node/VM/Sub-Store 长驻进程 uid=1000；OCI labels 六项齐全；镜像 `licenses/` 完整、无 `.git/data/.testdata/.claude/agent_signing_key`；compose 只使用本地镜像、不要求生产 key；官方签名/buildx 限制写入 Dockerfile/README/英文部署文档。 |
| B8-AC-05 英文文档/截图/视觉基线（P1） | 完成 | `README.en.md`、`docs/en/deployment.md`、`docs/en/security.md`；`docs/README.md` 增加英文索引；中文 README 保留；6 张 `docs/screenshots/*.png` 用一次性临时实例 + 合成数据重拍（含 390px 移动端），无真实数据/旧版本；`ui:check` 36 组合 0 违规；e2e 视觉锚点无 diff。 |
| B8-AC-06 脱敏 0 命中/报告/未重写历史（P0） | 完成 | `scripts/open-source-manifest.json` 唯一清单；`npm run public:check` 从 git 跟踪/待提交文件构建临时树，排除 `.claude/**`、`docs/archive/**`、`docs/reports/**`、`eval/**`，末行 `scanned=2157 hits=0`；生产域名/IP/邮箱/凭据路径/PEM 形态清理；`git merge-base --is-ancestor 7f786b7 HEAD` 通过；无新 tag/force-push。 |
| B8-AC-07 依赖审计/SBOM/许可证（P0） | 完成 | `npm audit --omit=dev --audit-level=high` 0 high/critical；`npm sbom --omit=dev --sbom-format=cyclonedx` 生成 CycloneDX 且含 fastify/@fastify/cookie；`npm ls --omit=dev --depth=0` 仅 2 项；`licenses:check` 由 CI audit/docs job 调用。 |
| B8-AC-08 release 预发布/严格版本（P1） | 完成 | `scripts/release.mjs` 默认接受 `X.Y.Z[-prerelease]`，`--strict` 只接受 `X.Y.Z`；SemVer 排序 `3.0.0 > rc > beta > alpha.2 > alpha.1`、`alpha.2 < alpha.10`；6 个版本位点（含 `README.en.md`）；dry-run 零写入；`--write` 只在临时夹具并提示 `contract:generate`；测试覆盖非法格式/前导零/构建元数据。 |
| B8-AC-09 文档旧路径/漂移/门禁（P0） | 完成 | B7 的 9 处旧路径改为 3.0 路径/符号；README 代码规范 v3.1→v3.3；`docs/tech-debt.md` 历史行加 `<!-- stale-path-ok -->`；`check-docs.mjs` 新增 D017 守卫（current 文档对已删除路径 0 正向命中，archive/reports 与逐行 allowlist 豁免）；`docs:check` 0 error；`contract:check` 120 路径/157 操作不变。 |
| B8-AC-10 安全基线/B8 报告/未公开未推送未部署（P0） | 完成 | `SECURITY.md` 私密报告/支持版本/范围/响应目标/单管理员/HTTPS/`secret.key`/AGPL 入口；本报告与脱敏报告；默认无密码、`.env.example` 无真实值、镜像默认无密钥；`git status` / `git log` / `git tag` 证据；未执行公开/历史重写/推镜像/部署。 |

## 2. 改动清单（按领域）

- 许可证/元数据：`LICENSE`、`licenses/*`、`THIRD_PARTY_NOTICES.md`、`package.json`（repository/homepage/bugs/author/keywords、`licenses:check`/`public:check`）。
- 社区/CI：`CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`、`CLA.md`、`.github/**`。
- 公开树/脱敏：`scripts/open-source-manifest.json`、`scripts/public-check.mjs`、`scripts/check-licenses.mjs`、`docs/open-source.md`、`docs/reports/rewrite-3.0/b8-redaction-report.md`、docs/test/fixtures/tools/src/web 的占位替换。
- Docker：`Dockerfile`、`docker-compose.yml`、`docker-entrypoint.sh`、`.dockerignore`、Docker 静态契约测试。
- 英文文档/截图：`README.en.md`、`docs/en/**`、`docs/screenshots/*.png`。
- release：`scripts/release.mjs`、`test/release.test.js`。
- 文档修正：`docs/ai-assistant-mcp.md`、`docs/test-data-fixture.md`、`docs/tech-debt.md`、`docs/pipeline-artifacts.md`、`README.md`、`AGENTS.md`、`CLAUDE.md`、`docs/README.md`、`CHANGELOG.md`。
- 测试：新增/扩展公开树、许可证、CI、Docker、英文文档、release、docs-check 契约测试。

## 3. 审计/SBOM

- `npm audit --omit=dev --audit-level=high`：0 vulnerabilities（本地实跑，2026-12-06）；全量 `npm audit` 仅 1 个 dev low（minimatch，非运行时）。
- `npm sbom --omit=dev --sbom-format=cyclonedx`：`bomFormat=CycloneDX`，48 个组件，含 `fastify` 与 `@fastify/cookie`；SBOM 为 CI/发布附件，不强制入库。
- 生产依赖仍仅 `fastify` + `@fastify/cookie`；前端依赖全部在 `devDependencies` 并打包进 `public/`，由 `licenses:check` 的 `web/src` 运行时 import 闭包覆盖。
- lockfile `resolved` 仅 `registry.npmjs.org`；`.npmrc` 无 auth token。

## 4. CI

- `ci.yml`：docs-static（docs:check/licenses:check/public:check/contract:check/check:size）、backend-test、web-test、gate-dev、audit（npm audit + SBOM artifact）。
- `e2e.yml`：Playwright Chromium + `e2e:sharded`；失败才尝试上传报告。
- `codeql.yml`：javascript-typescript；仅 `security-events: write`。
- `dependency-review.yml`：`fail-on-severity: high`，只读权限。
- `docker-build.yml`：job 内临时 Ed25519 key + BuildKit secret + `AGENT_TEST_BUILD=1`，`docker build` 本地镜像 + `ls /app/licenses`；不登录、不推送、不引用 secrets。
- 首次真实 GitHub Actions 运行、分支保护、secret scanning、private vulnerability reporting 属 B9/公开后待办。

## 5. Docker

- 开发/测试签名：临时 key（仓库外 600）、`--secret id=agent_signing_key`、`AGENT_TEST_BUILD=1`、`AGENT_TEST_PUBLIC_KEY_B64`；自动升级不可用，不用于生产发布。
- 官方签名：仓库外 600 生产 Ed25519 key、BuildKit secret、不传测试开关、必须匹配 `agent/upgrade_trust.go` 内置公钥；仅维护者/B9。
- 运行镜像：`ENTRYPOINT` root 仅做路径校验 + chown 后 `su-exec node`；node/VM/Sub-Store 长驻 uid 非 0；labels 六项；`licenses/` 完整；无 `.git/data/.testdata/.claude` 与私钥。
- compose：只使用本地镜像（`SUB_DECK_IMAGE` 覆盖），不包含 build/secrets；先按文档 `docker build` 再 `docker compose up`。
- 多架构：agent 阶段固定 linux-amd64 Go 工具链，buildx 需 `BUILDPLATFORM` 固定该阶段、arm64 交叉；B8 不推送多架构。

## 6. 英文文档与截图

- `README.en.md`：overview/features/quick start（Docker + 本地）/environment/public endpoints/docs/license；版本行由 `scripts/release.mjs` 位点同步（含 `README.en.md`），`test/english-docs.test.js` 断言与 `package.json` 一致；写明 UI 仍中文。
- `docs/en/deployment.md`：Docker/compose、反代、备份、2.10.2→3.0 升级、回滚、多架构、开发/测试签名与官方签名。
- `docs/en/security.md`：威胁模型、单管理员、HTTPS、`secret.key`、CSP/HSTS/CSRF、公开端点 CORS/token、SSRF 边界、披露、AGPL 源码入口、已知限制。
- 6 张截图：`resources/aggregates/editor/settings/ai/mobile.png`，临时实例 + `b8-` 合成数据，深色主题；桌面 1440×1200、移动端 390×844；无真实域名/IP/邮箱/密钥/旧版本。

## 7. release

- 默认接受 `X.Y.Z` 与 `X.Y.Z-<prerelease>`；`--strict` 只接受 `X.Y.Z`。
- SemVer 优先级按规范比较 numeric/alphanumeric 标识符；非法格式（`v` 前缀、前导零、空预发布、构建元数据、`3.0`）失败。
- 6 个版本位点：`package.json`、`package-lock` 根、`package-lock` `packages[""]`、`README.md`、`README.en.md`、MCP 兜底常量；CHANGELOG 插入/合并「未发布」段。
- 不执行 git commit/tag/push、npm install 或子进程；dry-run 零写入；`--write` 只在临时夹具验证。

## 8. B7 的 9 处文档旧路径

1. `docs/ai-assistant-mcp.md` §1 第 2 步 → `src/http/fastify/routes/b5a-ai-chat-routes.js`。
2. 同 §1 第 3 步 → `src/modules/b5a/ai-chat/service.js` 与 `handleChat`。
3. 同 §5.1 → `src/modules/b5a/ai-chat/service.js` 注入的 `readAiConfig` + `src/modules/ai-assistant/chat-client.js`。
4. 同 §5.1/§8 → `src/modules/ai-gateway/usage/counters-factory.js` 的 `recordAiUsage`。
5. 同 §6.1 → `src/modules/b6a/tasks.js` 的 `startMcpBackgroundRefresh` + `src/modules/b5b/mcp/check-service.js` 的 `checkResource`/`checkMember`。
6. 同 §8 证据索引 → 同 #4；旧 B3c 路由一并修正。
7. `docs/test-data-fixture.md` → `src/modules/b3b/resources/versions/redact.js`。
8. 同 §5 → `src/platform/migrations` / `docs/schema-3.0.md`；2.10.2 夹具用 `test/fixtures/2.10.2/schema.sql`。
9. 同 §6 → 同 #8。
- 扩展守卫 `D017`：current 文档出现 `src/db.js`、`src/http/server.js`、`src/http/static.js`、`counters.js`、`patrol.js`、`versions/redact/index.js` 等已删除路径即失败；`docs/archive/**`、`docs/reports/**` 整文件跳过，`docs/tech-debt.md` 历史行用 `<!-- stale-path-ok -->` 逐条豁免。

## 9. 安全基线复核（对照 open-source-gap §5）

| 检查点 | 当前 3.0 事实 | 结论/处理 |
| --- | --- | --- |
| SECURITY/披露 | 新增 `SECURITY.md`；GitHub Security Advisories 优先 + `security@example.com` 占位；支持 3.0.x；best effort；不要求公开 issue | 公开前替换占位邮箱 |
| 依赖审计 | `npm audit --omit=dev` 0 high/critical；`@fastify/static` 已不在依赖（3.0 自研静态层） | 通过 |
| 认证模型 | 单管理员、scrypt、会话 32 字节/7 天、Cookie HttpOnly/SameSite=Lax、HTTPS 时 Secure；登录限流；改密销毁会话 | 已知限制：无 MFA/RBAC |
| CSRF/安全头 | `src/http/fastify/csrf.js` Origin 校验；安全头含 nosniff/Referrer-Policy/X-Frame-Options/Permissions-Policy，HSTS 仅可信 HTTPS；CSP 仅 HTML | 通过；英文安全文档不宣称全局 API 限流 |
| 公开端点/CORS | 公开与 AI 端点 CORS `*`；token 支持 `?token=`；文档提醒 Referrer/日志泄漏 | 已知限制，英文安全文档写明 |
| SSRF | `src/shared/net-guard.js` + `monitor-services/target-guard.js` 阻断元数据/私网/link-local/组播/广播；AI 上游按设计允许本机/局域网；通知渠道内网放行规则 | 已知边界，文档写明 |
| 密钥/日志 | AES-256-GCM + `secret.key` 0600；日志脱敏；备份含密文；镜像默认无密钥 | 通过；文档要求 DB+key 一起备份 |
| 默认配置 | 无默认密码；首次 setup 强制设置；`ADMIN_PASSWORD` 可选且 `docker inspect` 可见；默认监听 0.0.0.0:8787，文档建议 HTTPS/反代 | 通过；是否收紧 compose 绑定由产品确认 |
| Docker/镜像 | 非 root 长驻进程、`DATA_DIR`/`PROXY_SOCKET` 允许根与真实路径校验、licenses、无内部目录/私钥；Node.js/Alpine 与 VictoriaMetrics 基础镜像按 digest 固定 | 通过；容器负例与白名单路径变更已复核 |
| AGPL 源码入口 | README/英文文档/通知给源码地址占位；UI 暂不新增链接（不改视觉） | 公开前替换真实地址 |

## 10. 已知限制与残留

- 真实 GitHub Actions 未运行；CI 只做 YAML/权限/步骤映射与本地等价命令验证。
- 多架构镜像未实际产出/推送；agent 阶段需 `BUILDPLATFORM` 固定，B8 未改 FROM 契约。
- 官方签名镜像未构建（无生产 key）；只验证文档与测试签名路径。
- git 历史仍含作者信息与旧域名/IP；B8 不重写。公开前必须用户确认历史策略。
- `.claude/**` 含内部部署上下文/任务产物，默认排除；若公开必须先脱敏并重扫。
- 截图 `ai.png` 为“AI 尚未配置”空状态；未配置真实上游。
- 英文文档与中文 current 为人工对照；后续中文契约变更需同步英文。
- `docs/reports/**` 内部报告不进入公开树；本报告与脱敏报告默认不发布。
- B7 残余（B9 处理，不属 B8 回归）：`src/infra/crypto.js` 仍保留 `getSecretKey()` 缺失即生成新 key 的旧分支（默认入口不引用，已有 B7 守卫；公开源码含该模块，B9 评估删除或把守卫扩到全仓）；`src/http/fastify/static.js` 校验后 `createReadStream` 未使用 `O_NOFOLLOW`，B9 评估；`scripts/lib/migration-backup.js` manifest 写入绝对 `source.path`/`manifest_path`，B9 改相对标识；`tools/fixture/key-policy.mjs` 注释旧路径已修正。
- F1-F3 返工已闭环：`licenses:check` 传播退出码且未解析 import fail-closed；公开清单移除真实内部路径并由 `public:check` 扫描清单自身，敏感文件类直接失败；`release.mjs` 新增 `README.en.md` 位点并在 `--write` 后提示 `contract:generate`。

## 11. B9 输入

- `release.mjs` 预发布/严格版本能力与测试矩阵。
- `public:check` 公开树清单/allowlist/扫描报告；公开前替换占位并重跑。
- CI workflow、Docker 测试签名/官方签名文档、compose 本地镜像流程。
- 依赖审计/SBOM 结果与许可证清单；`licenses:check` 覆盖脚本。
- 安全基线已知限制（单管理员/无 MFA/无全局 API 限流/CORS `*`/token 可放 URL）。
- 首次真实 CI 运行、镜像推送/多架构、仓库公开与历史策略。

## 12. 待用户确认（不可逆操作）

1. **公开仓库**：范围、`.claude/**` 取舍、公开时机。
2. **git 历史**：保留现有历史（作者信息/旧域名永久公开）或新建全新历史/清理；B8 未执行。
3. **镜像推送**：公开 registry 地址、官方签名 key 保管、多架构产出、tag 策略；B8 未推送。
4. **占位替换**：版权主体、组织地址、镜像地址、安全/行为准则联系邮箱。
5. **CLA/双许可**：最终文本与法务确认；接受外部 PR 前完成。
6. **默认绑定**：compose 默认 8787 对所有接口开放，是否改 loopback/强制 HTTPS 由产品决定。

## 13. 未执行声明

本任务未执行：`git commit`、`git push`、`git tag`、`git filter-repo`/历史重写、force-push、仓库公开、`docker push`/`docker login`、生产部署/重启、生产访问、真实外发通知。证据见 `03-dev.md` 与 `04-test.md` 的 `git status`/`git log`/`git tag`/`git merge-base` 输出。
