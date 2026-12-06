---
status: archived
owner: assistant
updated: 2026-12-04
canonical_for: []
---

# Subdeck 3.0 开源差距报告

- 日期：2026-12-04
- 分支：`feat/fastify-3.0`（基线 2.10.2）
- 范围：只读调研当前仓库；未修改源码与既有文档
- 方法：阅读代码/文档、`git log` 全历史模式扫描、`npm audit`、`package-lock` 许可证统计、`web/src` import 闭包统计
- 证据口径：`文件:行号`；缺失项写“缺失”；敏感信息只写文件与类型，不写值

## 0. 结论速览

- **P0 阻断开源（7 项）**：生产拓扑/真实地址随仓库发布；git 历史含生产信息与个人身份；Docker 构建依赖私钥且无公开镜像；Fastify 静态插件 high 漏洞在 Fastify 5 线无修复版；3.0 运行镜像缺 `node_modules`；许可证/第三方通知不完整；双许可无 CLA/DCO。
- **P1 开源前应做（12 项）**：社区文件、CI/发布、版权头与 AGPL 源码入口、英文/i18n、CSRF/安全头/限流、文档与截图一致性、版本/CHANGELOG/tag、Docker 运行加固、配置/API/DB 文档、品牌与前缀硬编码、仓库元数据、依赖审计与供应链。
- **P2 开源后迭代（10 项）**：OpenAPI、DB schema 文档、完整 i18n、插件 API、多用户/RBAC、demo、SBOM/签名、社区运营、性能文档、兼容/LTS 策略。

---

## 1. P0：阻断开源

### P0-1 [仓库卫生] 生产拓扑与真实地址随仓库发布

- `.claude/agents/context/deploy.md:13-25` 记录生产主机、SSH 端口、站点域名、镜像仓库、数据目录与凭据路径；`.claude/project-profile.json:55-56` 记录生产镜像与健康检查 URL；`.claude/settings.json:9,19,29` 写死内部 `/opt/feishu-claude` 钩子路径。`.claude/` 当前有 42 个文件被跟踪。
- `docs/usage.md:1137` 反向代理示例含真实内网 IP；`CHANGELOG.md:791,805,945,950`、`test/helpers/fixture-synthetic.js:50`、`docs/archive/relay-qa-review-2026-11-04.html:551,693,696,699,706`、`docs/archive/product-mcp-gateway-next.md:386,722` 含真实生产域名（不列值）。
- 处理要求：公开前移除或彻底脱敏 `.claude/`；文档/测试/归档统一改用 `example.com` 与占位 IP；`docs/reports` 的时点报告逐篇评估是否保留。

### P0-2 [仓库卫生] git 历史仍携带生产信息与个人身份

- `git rev-list --all --count` = 361 个提交；`git log --all --format='%ae'` 唯一作者邮箱为公司邮箱（不列值）。若直接公开现有历史，作者身份与公司关系会随提交永久公开。
- 历史提交中出现真实生产域名，涉及 `README.md`、`public/js/app.js`、`CLAUDE.md`、`.claude/**` 等路径；内网 IP 出现在 `CLAUDE.md` 等历史版本（只列路径/类型，不列值）。
- 当前树未跟踪 `data/`、`tmp/`、`test-results/`、`secret.key`、`.env`（`git ls-files` 对应结果为空；`.gitignore:1-24` 已覆盖 `data/`、`tmp/`、`test-results/`、`.env`、`/public/`、`.claude/pipeline/`）。
- 建议：3.0 当作新项目使用全新 git 历史；若必须保留历史，先 `git filter-repo` 清理域名/IP/邮箱，再公开。

### P0-3 [发布] 外部用户无法构建 Docker 镜像

- `Dockerfile:48-58` 的 agent 阶段使用 `--mount=type=secret,id=agent_signing_key,required=true`，缺私钥构建直接失败；`scripts/build-agent.mjs:215-246` 要求私钥位于仓库外、0600、Ed25519，且必须与 `agent/upgrade_trust.go` 内置生产公钥一致。
- `docker-compose.yml:5-10` 的 build 没有 secrets 配置；`README.md:29` 的镜像地址仍是 `ghcr.io/your-org/subdeck:latest` 占位；`docker-compose.yml:11` 只构建本地 `sub-deck:latest`。
- 结果：既无公开镜像，也不能从源码构建，外部用户无法部署。发布前必须提供公开镜像（CI 签名）或提供无签名/测试签名构建路径并写入文档。

### P0-4 [安全] Fastify 静态插件有 high 漏洞，Fastify 5 线无修复版

- `package.json:109` 使用 `@fastify/static ^8.3.0`；`npm audit`（2026-12-04）报 1 high + 2 moderate：`@fastify/static` 路径穿越/路由守卫绕过等 4 个 advisory，`glob`/`minimatch` 传递依赖 2 个 moderate；审计给出唯一修复版本 11.0.0。
- 8.x 最新为 8.3.0，依赖 `fastify-plugin ^5`；9.3.0/10.1.12/11.0.0 均依赖 `fastify-plugin ^6`。3.0 方案明确要用静态插件（`docs/reports/rewrite-3.0/fastify-3.0-rewrite-plan.md:92-94,107-108`）。
- 结论：不能靠升级 8.x 修复。需二选一：改用自研静态层/直接使用 `@fastify/send`，或评估 Fastify 6 并同步全栈；不能带 high 漏洞开源。

### P0-5 [发布] 3.0 运行镜像没有 node_modules

- `Dockerfile:96-97` 运行阶段只 COPY `package.json`、`server.js`、`src`；`Dockerfile:31` 的 `npm ci` 只在 web 构建阶段；运行阶段没有安装或复制生产依赖。
- 当前 `server.js:1-3` 仍走旧 `node:http`，2.10.2 镜像不受影响；一旦 3.0 接入 `src/composition/fastify-app.js:15` 的 Fastify，镜像启动即缺模块。发布前必须新增 deps 阶段并验证 `npm ci --omit=dev`。

### P0-6 [法律] 许可证与第三方通知不完整

- `LICENSE:1-5` 是 AGPL-3.0 原文；`grep -n 'Copyright (C)' LICENSE` 只有 FSF 行（`LICENSE:4`），没有项目版权人/年份。`THIRD_PARTY_NOTICES.md:8` 只写“版权归 Sub-Deck 项目作者及各贡献者所有”，无法确定授权主体。
- `THIRD_PARTY_NOTICES.md` 只登记 Sub-Deck、Sub-Store、VictoriaMetrics、Node.js（标题行 `3/12/27/40`）；`package.json:107-110` 的 Fastify 三件套及传递依赖（MIT/ISC 等宽松许可）未登记；前端会被 Vite 打包的依赖也未登记：扫描 `web/src` 运行时 import 得到 36 个 MIT、1 个 Apache-2.0（`class-variance-authority`）、1 个 ISC（`lucide-react`），`package-lock.json` 可核对；仅构建期使用的 MPL-2.0（`lightningcss`/`axe-core`）不随 bundle 分发，可在通知中注明排除理由。
- MIT/Apache-2.0 分发要求保留版权与许可文本；镜像当前只带 `LICENSE` 与 `licenses/Apache-2.0.txt`（`Dockerfile:132-135`），`licenses/` 目录也只有 Apache 文件。发布前补 `THIRD_PARTY_NOTICES.md`、`licenses/` 与镜像内通知。

### P0-7 [法律] 宣称双许可但没有 CLA/DCO

- `README.md:164` 写明闭源商用需联系作者单独授权，但仓库没有 CLA、DCO、CONTRIBUTING 或贡献者授权条款（均缺失）。
- 外部贡献按 AGPL-3.0-only 进入后，项目方无法单方面再授权闭源。要么在接受第一个外部 PR 前落地 CLA（或明确的贡献者许可授予），要么删除双许可承诺。

---

## 2. P1：开源前应做

### P1-1 [基建] 社区文件全部缺失

- `CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md`、`SUPPORT.md`、`CODEOWNERS`、`.github/ISSUE_TEMPLATE/**`、`.github/PULL_REQUEST_TEMPLATE.md` 均缺失；`AGENTS.md:89-99` 与 `.claude/**` 是内部 AI 流水线入口，不是人类贡献者入口。
- 建议：新增 CONTRIBUTING（环境、命令、PR 规则、DCO）、SECURITY（私密报告渠道/时限/范围）、CODE_OF_CONDUCT、issue/PR 模板、CODEOWNERS；把 `.claude/` 的 AI 流水线说明移到可选附录或私有仓库。

### P1-2 [基建] 没有 CI/CD 与自动化发布

- `.github/` 缺失，无 GitHub Actions/GitLab CI；`scripts/release.mjs:12` 明确“不执行 git commit/tag/push”；`scripts/release.mjs:252` 要求人工 commit 并打 tag。
- 建议：CI 跑 `gate:dev`/`gate:test`/`docs:check`/`npm audit`/CodeQL/Playwright；release workflow 用签名 secret 构建并推送公开镜像；Dependabot/Renovate 与 dependency review。
- 本地测试基础较好：`package.json:21` 用临时 `DATA_DIR`；`e2e/playwright.config.ts:17-24,33-38` 用临时目录、随机端口、随机管理员密码；`test/subscriptions-realdata.test.js:18` 无 `SUBDECK_REALTEST_DIR` 时跳过。

### P1-3 [法律] 版权头、SPDX、AGPL 源码入口与 OCI 标签

- 全仓 `grep SPDX-License-Identifier` 无命中；建议源文件加 SPDX 头或至少在 README/CONTRIBUTING 声明。
- `LICENSE` 补 `Copyright (C) 2026 <holder>`；`THIRD_PARTY_NOTICES.md` 补 Fastify/前端依赖与许可证文本；`licenses/` 补 MIT/Apache 文本。
- AGPL 影响：自托管内部使用通常不触发分发义务；对外提供网络服务时，修改版须按第 13 条向用户提供对应源码；分发 Docker 镜像属于分发，必须同时提供源码与许可证。`README.md:159-164` 已解释，但 UI 中没有源码入口（`web/src` 无 AGPL/源码链接），建议在页脚/About 增加 Source 链接，并给镜像加 `org.opencontainers.image.source`/`licenses` 标签。
- Sub-Store 以未修改官方 bundle 随镜像分发，`THIRD_PARTY_NOTICES.md:12-25` 已给版本、哈希、许可证与源码地址，做法正确；需确保镜像内保留对应源码入口。Fastify/前端 MIT/Apache 通知仍缺失。

### P1-4 [基建] 中文硬编码，缺少英文与 i18n

- README/docs 全中文；`web/index.html:11-13` 标题/描述中文；无 i18n 框架（`grep useTranslation|i18next|i18n.` 无命中）；后端 `src` 含 8,594 行中文，前端 `web/src` 含 12,831 行中文；错误信息硬编码中文（如 `src/modules/auth/handlers.js:29-132`、`src/http/body.js:11,16`）。
- 建议：先提供英文 README/快速开始/部署/安全文档，再引入 i18n（前端文案 + 后端稳定错误码）；即使暂不做多语言，也应为 API 错误加 `code` 字段。

### P1-5 [安全] 认证/CSRF/安全头/限流的缺口

- 现有优点：单管理员 + scrypt 密码哈希（`src/infra/crypto.js:71-90`）；会话 32 字节随机、7 天（`src/modules/auth/core/index.js:15,103-104`）；Cookie `HttpOnly`/`SameSite=Lax`，HTTPS 时加 `Secure`（`src/modules/auth/session.js:41-45`）；登录 6 次/分钟/IP 锁定（`src/modules/auth/core/index.js:21-22,175-199`）；改密销毁全部会话（`...:160-162`）；首次启动引导设置，无默认密码（`README.md:33`）；AES-256-GCM + `secret.key` 0600（`src/infra/crypto.js:58,101-112`）；日志脱敏（`src/infra/logger.js:5-58`）；SSRF 防护（`src/shared/net-guard.js:14-71`、`src/modules/monitor-services/target-guard.js:5-16`）；审计（`src/modules/auth/handlers.js` 的 audit 调用、`src/modules/settings/handlers.js:32,54`）。
- 缺口：无 CSRF token/Origin 校验；`readJson` 不校验 Content-Type（`src/http/body.js:4-16`）；安全头只有 3 个（`src/http/fastify/security.js:4-6`），无 HSTS/Permissions-Policy；CSP 只加在 HTML（`src/http/static.js:22-23,70`）；无全局 API 限流；单管理员、无 MFA/RBAC（`README.md:140` 已声明限制）；公开/AI 端点 CORS 为 `*`（`src/modules/ai-gateway/constants.js:115`、`src/http/public-content.js:18`），token 可放 URL（`docs/usage.md:1251` 已提醒）。
- 建议：补 CSRF/Origin 校验、HSTS、通用限流、`__Host-` Cookie 前缀、可选 MFA；把“单管理员/无 RBAC”写入威胁模型；继续用 SECURITY.md 承接报告。

### P1-6 [仓库卫生] 文档/截图/依赖说明漂移

- README/AGENTS/architecture 仍写“后端零 npm 运行时依赖”（`README.md:15`、`AGENTS.md:7`、`docs/architecture.md:15,84`），与 `package.json:107-110` 冲突；3.0 必须统一改为“最小运行时依赖 + 白名单”。
- 代码规范版本漂移：README 写 v3.1（`README.md:122,153`），`docs/README.md:36` 与 `AGENTS.md:81` 写 v3.3。
- 截图界面显示旧版本 v1.34.1（`README.md:82-84`、`docs/usage.md:17-27` 的图片），与当前 2.10.2 不一致；建议重拍并加演示 GIF。
- `eval/dataset-1.31.0.json` 列出真实第三方站点（版权/商标评估）；`docs/reports/*` 是内部时点报告，开源前逐篇评估。

### P1-7 [发布] 版本、CHANGELOG、tag 与镜像策略

- 版本位点 5 处：`scripts/release.mjs:35-62`（package.json、package-lock 两处、README、MCP 兜底版本）；`package.json:3`、`README.md:13`、`src/modules/mcp-server/core/constants.js:10` 可核对。发布脚本只改文件，不 commit/tag/push（`scripts/release.mjs:12`）。
- `CHANGELOG.md` 为自定义中文格式（`CHANGELOG.md:10-18` 的 `### x.y.z（date）`），约 243KB；建议采用 Keep a Changelog/SemVer，3.0.0 单独写迁移指南（README:143 已声明默认不做旧版兼容）。
- 镜像：`README.md:29` 占位、`docker-compose.yml:11` 本地 `sub-deck:latest`、`.claude/agents/context/deploy.md:19` 私有 registry；无公开镜像标签策略，无 multi-arch 流程。注意 agent 构建要求 linux-amd64 构建机（`scripts/build-agent.mjs:317`）。
- 建议公开 registry 使用 `latest` + `3.0.0` + `3.0` + `sha-<short>` + digest；CI 构建 amd64 并交叉产出 arm64；发布后自动打 `v3.0.0` tag。

### P1-8 [发布] Docker 运行与供应链加固

- 优点：entrypoint 以 root 修权限后 `su-exec node` 降权（`docker-entrypoint.sh:5-17`）；有 HEALTHCHECK（`Dockerfile:137-144`）；Sub-Store bundle 固定 SHA（`Dockerfile:12-22`）、VM 镜像固定版本（`Dockerfile:67`；`THIRD_PARTY_NOTICES.md:27-38` 记录 digest）。
- 缺口：Dockerfile 无 `USER` 行；无 read-only/cap-drop；默认端口对所有接口开放（`README.md:54-55`），文档建议 HTTPS/反代（`docs/usage.md:1251`）；无 OCI labels；签名私钥阻塞外部构建（见 P0-3）。
- 建议：提供 dev/test 构建路径；镜像加非 root USER（或保留 entrypoint 但声明）；补 labels、SBOM、provenance。

### P1-9 [扩展] 配置、测试与 API/DB 文档

- 配置：`.env.example` 完整；`docs/usage.md:145` 有环境变量章节；环境变量 + DB 设置可覆盖主要场景，建议补“配置参考”单一页。
- 测试可运行：临时 `DATA_DIR`、随机端口/密码、realtest 跳过，见 P1-2 证据；但 README 未写 `npx playwright install`（grep 无命中），外部贡献者首次跑 e2e 会卡在浏览器缺失；建议补测试矩阵与离线说明。
- API 文档：无 OpenAPI/Swagger（全仓 grep 无命中）；只有 `docs/architecture.md:137` 的公开端点摘要与 README:125 的表；MCP/AI 协议文档存在（`docs/ai-assistant-mcp.md`、`docs/usage.md` AI 网关章节）。建议补 OpenAPI 3.1 与示例。
- DB：`docs/architecture.md:32` 提到 41 张业务表，`src/db/migrations` 有 32 处 `CREATE TABLE`，但没有 ER/schema 文档；外部贡献者只能读迁移代码。建议补 schema 文档与迁移规则。

### P1-10 [扩展] 品牌与 `/deck` 前缀硬编码

- `/deck` 在 `src`/`web/src` 有 76 处引用（如 `src/http/server.js:71-82`、`src/http/static.js:25-26`、`src/modules/monitor-hosts/install-script.js:24`、`src/modules/monitor-hosts/upgrade-command.js:80`），不可配置；品牌 `Subdeck/Sub-Deck/订阅控制台` 约 243 处（不含测试），`web/index.html:11-13` 固定标题。
- 对“新项目”这不是错误，但会降低 fork 友好度；建议把部署前缀做成配置或明确写为产品契约，把品牌/主题抽到配置或构建变量。

### P1-11 [仓库卫生] package 元数据与依赖政策

- `package.json:5` `private: true` 阻止 npm 发布；若 3.0 只作为应用分发可保留，若要发布 npm 包需移除。
- `package.json:7-10` repository 指向个人 Gitee 账号；建议迁到组织账号（GitHub/Gitee），补 `author`/`homepage`/`bugs`/`keywords`/`funding`。
- `package.json:12-13` 要求 Node >=26.13.0（较新版本，Node 26 于 2026-10 进入 LTS），仍会抬高贡献门槛；可考虑 Node 24 LTS 或明确写“仅支持 Node 26”。
- 正面：`package-lock.json` 617 个 `resolved` 全部为 `registry.npmjs.org`，无内网 registry；`.npmrc` 的 `legacy-peer-deps` 有注释说明。

### P1-12 [安全] 依赖审计与供应链

- `npm audit` 当前 1 high + 2 moderate（P0-4）；建议 CI 跑 `npm audit --omit=dev`，用 Dependabot/Renovate 管理升级，发布前生成 SBOM（CycloneDX）并对镜像签名/证明。
- 正面：Sub-Store bundle 固定版本 + SHA-256（`Dockerfile:12-22`）、VictoriaMetrics 固定版本并在 `THIRD_PARTY_NOTICES.md:27-38` 记录 digest、Go 工具链固定 SHA（`scripts/build-agent.mjs`）。

---

## 3. P2：开源后迭代

1. **API**：OpenAPI 3.1 + 生成式参考文档 + 请求/响应示例；覆盖 174 条 `/api` 路由与公开聚合端点。
2. **DB**：schema/ER 文档、迁移指南、备份恢复演练脚本；把 41 张表按领域分组说明。
3. **i18n**：完整中英文、后端错误码、日期/时区/数字格式；先做英文 README 与 API 错误码。
4. **扩展性**：插件/扩展 API、可配置 `/deck` 前缀、品牌/主题/默认语言；明确模块边界与扩展点。
5. **多用户**：RBAC/OIDC/审计分权，或明确“单管理员”为非目标并写进路线图。
6. **演示**：公开 demo（只读夹具、无真实 key）、自动截图/GIF、文档站。
7. **供应链**：SBOM、SLSA、签名镜像、依赖更新机器人、漏洞响应 SLA。
8. **社区**：roadmap、good-first-issues、讨论区、翻译流程、发布节奏。
9. **性能/可观测**：基准、容量建议、指标/追踪文档。
10. **兼容/LTS**：3.x 兼容策略、LTS 分支、弃用流程。

---

## 4. 六个维度覆盖对照

| 维度 | 结论 | 主要证据 |
| --- | --- | --- |
| 1. 法律与许可 | P0：无版权人、通知缺 Fastify/前端、双许可无 CLA；AGPL/SaaS 说明已有但 UI 无源码入口 | `LICENSE:4`、`THIRD_PARTY_NOTICES.md:3,12,27,40`、`README.md:157-164`、`package.json:107-110` |
| 2. 仓库卫生 | P0：`.claude/` 生产拓扑、真实域名/IP、git 历史身份；当前无 data/tmp/secret 跟踪 | `.claude/agents/context/deploy.md:13-25`、`docs/usage.md:1137`、`CHANGELOG.md:791,805,945,950`、`.gitignore:1-24` |
| 3. 开源基建 | P1：社区文件、CI、英文/i18n、demo 缺失；README/截图/配置基础较好 | `.github/` 缺失、`README.md:19-60,82-84`、`.env.example`、`package.json:21` |
| 4. 安全基线 | P0：静态插件 high；P1：CSRF/HSTS/限流缺失；认证/SSRF/日志/密钥基础较强 | `npm audit`、`src/modules/auth/**`、`src/infra/logger.js:5-58`、`src/shared/net-guard.js:14-71` |
| 5. 可扩展性 | P1：无 OpenAPI/DB schema 文档、中文硬编码、`/deck`/品牌硬编码；模块划分与测试基础好 | `docs/architecture.md:32,137`、`web/index.html:11-13`、`src/http/server.js:71-82` |
| 6. 发布与运维 | P0：私钥阻塞构建、无公开镜像、3.0 镜像缺 deps；版本位点/备份/回滚文档已有 | `Dockerfile:48-58,96-97`、`README.md:29`、`scripts/release.mjs:35-62`、`docs/usage.md:1158` |

---

## 5. 外部安全研究者会先检查的点

1. **SECURITY.md/披露流程**：缺失；无维护者联系方式（`package.json` 无 author/homepage/bugs）。
2. **依赖审计**：`npm audit` 1 high + 2 moderate，`@fastify/static` 路径穿越；会直接作为 issue 提交。
3. **认证模型**：单管理员、scrypt、会话 7 天、Cookie 标志正确；但无 MFA/RBAC、无 CSRF token、`readJson` 不校验 Content-Type（`src/http/body.js:4-16`）。
4. **CORS 与 token 位置**：公开/AI 端点 `Access-Control-Allow-Origin: *`（`src/modules/ai-gateway/constants.js:115`、`src/http/public-content.js:18`），token 支持 `?token=`；会检查 Referrer/日志泄漏。
5. **SSRF**：`src/shared/net-guard.js` 与 `src/modules/monitor-services/target-guard.js` 覆盖元数据/私网/重定向；但 AI 上游按设计允许本机/局域网、通知渠道允许内网（`docs/usage.md:1251` 有说明），会尝试 DNS rebinding/重定向绕过。
6. **限流**：登录 6 次/分钟/IP、主机上报、MCP 有；无全局 API 限流/预算默认关闭。
7. **密钥与日志**：AES-256-GCM、`secret.key` 0600、日志脱敏较强；会检查备份、`ADMIN_PASSWORD` 环境变量、错误体是否泄漏上游信息。
8. **安全头/CSP**：CSP 仅 HTML，无 HSTS/Permissions-Policy；`X-Frame-Options: DENY` 已有。
9. **公开信息泄漏**：`/health` 返回版本；`/api/auth/me` 返回版本/备案信息；状态页默认关闭、带 CSP/noindex。
10. **Docker/默认配置**：entrypoint 降权为 node；无默认密码；默认监听 `0.0.0.0:8787`，文档建议 HTTPS/反代。
11. **许可证合规**：AGPL 源码入口、Sub-Store 通知、Fastify/前端通知；会检查镜像内 `licenses/` 与源码链接。

---

## 6. 最重要的 5 个发现

1. **仓库当前就是“生产环境说明书”**：`.claude/`、CHANGELOG、docs/usage、归档和 git 历史里同时存在真实生产域名、内网 IP、SSH/镜像/凭据路径与公司邮箱作者身份；不清理会直接暴露生产拓扑。
2. **外部用户现在既不能拉镜像也不能自己构建**：README 镜像是占位地址，Dockerfile 的 agent 阶段强制要求维护者私钥（`Dockerfile:48-58`），而公开镜像/CI 都不存在。
3. **3.0 的安全基线有一个硬冲突**：`@fastify/static` 8.x 在 Fastify 5 线没有修复版，`npm audit` high；计划中的静态插件必须改为自研/换方案或升级 Fastify 6。
4. **3.0 的 Docker 运行镜像还没跟上 Fastify**：`Dockerfile:96-97` 没有 `node_modules`，旧 `server.js` 掩盖了问题；接入 Fastify 后镜像会启动失败。
5. **法律与治理不完整**：LICENSE 无项目版权人、第三方通知缺 Fastify/前端依赖、README 宣称双许可却没有 CLA/DCO、SECURITY.md/CI/社区文件全缺；这些不补，项目即使公开也难以被外部贡献者信任和维护。
