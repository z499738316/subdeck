---
status: current
owner: dev
updated: 2027-01-01
canonical_for: ["release-policy"]
supersedes: []
---

# 发布策略、支持窗口与弃用流程

本页定义 Subdeck 的支持线、版本语义、发布顺序、版本校验、镜像签名与验证、公开快照同步及弃用流程。版本号始终以 `package.json` 的 `version` 为唯一来源。

## 1. 支持线与支持窗口

- **当前支持线**：`4.42.x`（取 `package.json` 的 `major.minor`，即当前线 `major.minor.x`）。
- 新 `minor` 版本发布后，旧 `major.minor` 线停止安全支持；当前只维护一条支持线，**不设并行 LTS 分支**。若未来需要独立 LTS 分支或固定时长支持窗口，须由项目所有者单独确认并在本页更新。
- 安全修复范围、漏洞报告方式与 best effort 响应目标（确认收到与评估节点）见 `SECURITY.md`；英文摘要见 `docs/en/security.md` 的 Supported versions。`SECURITY.md` 的支持版本表与 `docs/en/security.md` 的 `current <major.minor>.x line` 必须与本页支持线一致。
- 预发布版本适合评估与受控自托管，不承诺生产支持；旧版本不再支持，升级前先备份。

## 2. 版本语义与升级

- `4.x` 的 `minor` 版本保持兼容：常规改动不破坏已有数据、公开链接语义、公开端点或 API 字段；确有协议、数据结构或公开契约不兼容时进入 `major` 版本，或在该任务产物与未来版本 CHANGELOG 中明确列出「旧 → 新」。
- 升级前备份数据目录（`subdeck.db` 与 `secret.key` 成对）、迁移与回滚步骤以 current 文档为准：`docs/usage.md`、`docs/en/deployment.md`。
- 版本位点由 `scripts/release.ts` 同步（`package.json`、`package-lock.json` 根与 `packages[""]`、`README.md`、`README.en.md`；`--strict` 含采集器版本；MCP 兜底常量位点已于 2026-12-22 删除）；`contracts/openapi.json`（含生成的 `docs/api-reference.md`）与 `web/src/lib/contracts/generated.ts` 通过 `npm run contract:generate` 同步。

## 3. 弃用流程

- 弃用功能、配置项、公开路径/链接或公开契约前，必须在当前文档与未来版本的 CHANGELOG 中记录：弃用项、替代方式（**旧 → 新**）、影响范围与移除条件/目标版本；不静默移除。
- 公开链接/公开接口/字段不承诺永久稳定；变更时必须在任务产物与 CHANGELOG 中逐条列出「旧 → 新」。
- 默认不做旧版兼容层或双读双写；旧路径、旧字段与旧配置直接替换，并在变更说明中写明移除语义。
- 跨版本升级说明（旧 → 新）见 `docs/usage.md` 的「跨版本升级说明（Phase 4 → 当前版本）」，英文最小要点见 `docs/en/deployment.md` 的 Upgrade notes；已知限制与保留项落点见 `docs/usage.md`、`docs/ai-workbench-mcp.md` 与 `docs/tech-debt.md`。
- 本批不改写历史 CHANGELOG 段落与 `docs/archive/**`。

## 4. 发布顺序与前置检查

标准发布顺序：**版本同步 → 前置检查 → 打 tag → 发布工作流 → 验证签名与版本一致**。

1. **版本同步**：`node --no-warnings scripts/release.ts <X.Y.Z> --strict --write`（默认 dry-run，只预览；`--write` 才写盘，仍需人工检查 diff 后 commit）；随后 `npm run contract:generate` 同步 OpenAPI 契约与 API 参考。
2. **前置检查**（只读/dry-run，不写文件、不 commit/tag/push）：`node --no-warnings scripts/release-precheck.ts`。
   - 以 `package.json` 为唯一来源，检查版本位点（`package-lock.json` 根与 `packages[""]`、`README.md`、`README.en.md`；`--strict` 含 `AGENT_VERSION`）、`SECURITY.md` 与 `docs/en/security.md` 支持线、本页支持线、`contracts/openapi.json` `info.version`、README/英文部署文档的 Docker Hub 镜像版本；
   - 检查 `CHANGELOG.md` 存在当前版本段（版本同步写入）；重复版本段或缺失均失败；`--next-version <X.Y.Z>` 可在准备下一版本时只读拒绝 CHANGELOG 中已存在的版本段；
   - 打 tag 前加 `--check-tag`：目标 tag `v<version>` 已存在（本地或远端查询结果）即拒绝并说明原因；本地确认不存在则通过；本地/远端查询失败（含非 git 仓库或损坏的 tag ref）视为无法判定并失败（fail-closed），不会按不存在处理。`--remote <url>` 只能与 `--check-tag` 同用，单独提供直接报错拒绝。不会创建或推送 tag。
3. **打 tag**：人工确认后由维护者执行；不在此脚本中自动创建/推送。
4. **发布工作流**：推送 tag `v*`（SemVer `v<major>.<minor>.<patch>[-prerelease]`）或手动 `workflow_dispatch` 触发 `docker-publish.yml`；`workflow_dispatch` 仅允许从 `refs/heads/main` 触发（`publish` job 在构建/推送前校验 `github.ref`，其他分支直接失败）；版本必须与 `package.json` 一致。
5. **发布后校验**：核对 `/health` 版本、`node --no-warnings scripts/release-consistency.ts ...` 的远程版本一致性与签名验证结果（见下节）。

## 5. GitHub / Gitee / Docker Hub 版本一致性校验

- 只读脚本：`node --no-warnings scripts/release-consistency.ts --github-repo <owner>/<repo> --gitee-repo <owner>/<repo> --docker-image <namespace>/<image>`；仓库/镜像标识与 API 地址均可配置，示例使用占位，不写死内部地址。`--github-repo`、`--gitee-repo`、`--docker-image` 均必填；缺必填参数、参数格式非法或 `--root`/`package.json` 读取/本地版本解析失败返回退出码 `2`，stderr 输出原因与用法。
- 仅访问公开只读接口（仅 `GET`），不读取、不发送任何生产凭据或鉴权头；API base 仅允许无凭据/查询/片段的公开 `https://` 地址，拒绝 `localhost`/单标签主机/私网、回环、链路本地、CGNAT、多播、保留段与云元数据地址（含 IPv6、IPv4 映射与内嵌 IPv4）；每次请求前校验 DNS 全部解析结果为公网地址，解析失败、无结果或任一私网结果均失败（fail-closed）。请求带超时、流式读取响应体并在超过大小上限时中止，JSON 结构校验，拒绝重定向（避免跳转内部地址），路径参数编码/字符白名单校验。
- **GitHub**：首选 `/repos/<owner>/<repo>/releases/latest` 的 `tag_name`；**仅当**该请求返回明确 HTTP `404`（仓库仅 tag、无 Release）时才回退到公开只读 `/repos/<owner>/<repo>/tags?per_page=100`，按既有 SemVer 规则（`v` 前缀归一化）取最新合法 tag 参与一致/落后/领先比较。回退请求返回 404、空列表或无任何合法 SemVer tag 记为「缺失」；回退请求 403/429/5xx/超时/网络错误/重定向/非法 JSON/响应结构非法/非公网 DNS 记为「无法查询」。非 404 的 Release 查询失败（403/429/5xx/超时/网络/非法响应/非法或缺失 `tag_name`/DNS 守卫拒绝）不得触发 tags 回退。
- **Gitee**：`--gitee-repo` 必填且 fail-closed；公开 API 返回 404 记为「缺失」并返回非 `0`。Gitee 无公开可读 API 属仓库可见性/环境阻塞，需将仓库设为公开或在可读环境重跑；不新增凭据、不改仓库可见性、不新增跳过来源或可选化必填参数。
- **本机 fake-IP/SSRF 守卫**：DNS 解析到 fake-IP（如 `fdfe:dcba:9876::*`）或任一私网/保留地址时按「无法查询」拒绝并返回 `1`；不修改、不放宽 DNS/SSRF 守卫，不改 hosts/代理/白名单绕过。该情况记为环境阻塞，应在公网 DNS 正常的环境重跑。
- 逐来源输出仍为 `[source] …（期望=…，实际=…）`，消息标明取值依据（`Release` 或 `tag 回退`）；退出码：`0` 仅当三来源均一致且末行 `release-consistency: PASSED`；`1` 任一来源「不一致（落后/领先）」「缺失」或「无法查询」（含 Gitee 404、GitHub 回退后仍缺失、DNS 守卫拒绝、超时、限流、非法响应），末行 `release-consistency: FAILED`；`2` 参数非法、缺必填参数或本地版本读取/解析失败。不得把缺参或查询失败当作通过，不回显响应体、凭据或内部地址。
- Docker Hub 校验要求存在与本地版本同名的版本 tag；`latest` 仅作附加信息，不能替代版本 tag。
- 测试通过注入 fetch stub 覆盖一致、落后、领先、缺失、错误、限流、超时、非法响应、GitHub 404 回退（一致/落后/领先、回退缺失/限流/非法结构、非 404 不回退）与 DNS/SSRF 拒绝，不发起真实网络请求。
- **流程与供应链登记项（仅登记）**：公开 CI 与 Docker Hub 多架构镜像 index digest 待后续发布任务在发布记录中补记；Gitee 公开 API 环境阻塞按上文不修登记；`npm audit` 既有 5 条公告已于 2027-01-01 复核（0 high / 0 critical，逐条理由与「本批不升级」结论见 `docs/dependency-decisions.md`），本页不改变审计门禁口径。

## 6. 镜像签名、SBOM/provenance 与 digest 绑定

**绑定口径**：发布与验证统一使用不可变镜像摘要 `z499738316/subdeck@sha256:<digest>`（多架构索引 digest）。标签（`latest`/版本号）只是可移动引用，不能作为签名或验证对象。

- **关键边界**：使用 Sigstore keyless 签名（GitHub Actions OIDC 临时令牌），不新增长期签名私钥或 Repository secret；仓库 secrets 仍仅 `DOCKERHUB_USERNAME`、`DOCKERHUB_TOKEN`、`AGENT_SIGNING_KEY`。`AGENT_SIGNING_KEY` 仅用于采集器构建的 BuildKit secret，不复用为镜像签名密钥。OIDC 与透明日志是外部公开依赖；接受签名事件进入公共透明日志。
- **工作流顺序与最小权限**：`docker-publish.yml` 顶层保持 `contents: read`，`workflow_dispatch` 仅允许从 `refs/heads/main` 触发，push 仅接受 SemVer `v*` tag。`license-check` job 只读运行 `npm ci --ignore-scripts` 与 `npm run licenses:check`，并生成 CycloneDX SBOM；`publish` job 依赖该 job，完成版本/tag 校验、amd64 冒烟、多架构推送及 `provenance: true`/`sbom: true`，输出并校验 `sha256:<64 位十六进制>` digest；`sign` job 依赖 `publish`，仅在 job 级申请 `id-token: write`。第三方 action（`docker/*`、`sigstore/cosign-installer`、`actions/download-artifact`）固定完整 40 位 commit SHA；`actions/*` 沿用仓库既有主版本标签规则；`cosign` 二进制版本通过 `cosign-release` 显式固定。无 `pull_request` 触发、无自托管、无凭据输出。nightly 的 `actions/*` 固定完整 40 位 commit SHA（`test/ci-workflows.test.ts` 契约锁定）；docker-publish 的 `actions/*` 沿用仓库既有主版本标签规则。固定 SHA 的对应关系以真实运行为准：v4.24.0 起 docker-publish 的 publish/sign 已多次真实执行且 `verify-release-image` PASSED。
- **签名与证明**：`sign` job 校验 digest 非空且格式合法后，对 `image@sha256:<digest>` 执行 `cosign sign --yes`、`cosign attest --yes --type cyclonedx --predicate sbom.cdx.json`（SBOM 来自 license job 的 CycloneDX artifact），并以固定身份与 issuer 立即执行 `cosign verify` 与 `cosign verify-attestation --type cyclonedx`；任何一步失败即 job 失败（fail-closed），不得 `continue-on-error`、不得 `|| true`、不得静默跳过或宣布完成。同一 digest 可幂等重试签名。
- **先推送后签名的残余风险**：`publish` 会先把 `:<version>` 与 `:latest` 推送到 Docker Hub，`sign` 随后按 digest 签名并验证；若签名/证明或验证失败，工作流整体失败且不得宣布发布完成，但已推送的镜像 tag 不会自动撤回。发布后必须以 `sign` job 与验证命令全部成功为准；回滚由后续发布任务按用户确认撤回/纠正镜像 tag，透明日志中的既有签名记录保留。
- **所需工具与只读前提**：验证需要 `cosign`（或脚本封装的命令执行器）与 Docker `buildx`，只读访问镜像仓库与 Sigstore 公共透明日志；不需要长期私钥。keyless 验证依赖网络与公开透明日志，不做离线跳过校验的模式。
- **验证命令（只读）**：

```bash
# 1) 镜像签名：身份必须匹配本仓库发布工作流与允许的 ref，issuer 必须为 GitHub Actions OIDC
cosign verify \
  --certificate-identity-regexp '^https://github[.]com/z499738316/subdeck/[.]github/workflows/docker-publish[.]yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?|heads/main)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  z499738316/subdeck@sha256:<digest>

# 2) SBOM 证明：keyless 签名的 CycloneDX attestation，subject digest 必须等于镜像 digest
cosign verify-attestation --type cyclonedx \
  --certificate-identity-regexp '^https://github[.]com/z499738316/subdeck/[.]github/workflows/docker-publish[.]yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?|heads/main)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  z499738316/subdeck@sha256:<digest>

# 3) buildx provenance/SBOM 证明：读取 OCI index 与平台/attestation manifest，再查按平台输出的 provenance/SBOM
docker buildx imagetools inspect --raw z499738316/subdeck@sha256:<digest>
docker buildx imagetools inspect --format '{{json .Provenance}}' z499738316/subdeck@sha256:<digest>
docker buildx imagetools inspect --format '{{json .SBOM}}' z499738316/subdeck@sha256:<digest>

# 4) 只读封装脚本（检查签名 + SBOM attestation + provenance 绑定链）
node --no-warnings scripts/verify-release-image.ts z499738316/subdeck@sha256:<digest>
```

- **provenance/SBOM 绑定口径**：Cosign keyless 签名与 CycloneDX SBOM attestation 的 subject 必须绑定目标多架构索引 digest；buildx provenance/SBOM 以目标 OCI index 为根，index 内 `attestation-manifest`（annotations `vnd.docker.reference.type=attestation-manifest`、`vnd.docker.reference.digest=<平台 manifest digest>`）引用平台 manifest，证明清单 subject 等于对应平台 manifest digest。封装脚本要求「目标 index 内容哈希等于目标 digest → 平台 manifest 属于该 index → 每个平台有对应 attestation-manifest 且 subject 匹配 → attestation 图层含 SLSA provenance 标注 → `.Provenance` 按平台输出的 SLSA predicate 覆盖该平台 manifest 镜像层」的完整绑定，不接受仅含 index subject 的旧格式、空输出或缺失/不匹配的证明。
- 脚本只执行只读 `verify`/`inspect` 命令（`cosign verify`、`cosign verify-attestation --type cyclonedx`、`docker buildx imagetools inspect --raw` 与 `--format`），不登录、不推送、不签名、不写仓库或生产；输入镜像引用与 digest 做严格格式校验并拒绝以 `-` 开头的参数注入。签名缺失、身份或 issuer 不匹配、digest/attestation subject 不一致、证明缺失或引用不匹配、工具缺失、超时或网络不可用均输出明确分类并非 `0` 失败，不可用不得误报通过。
- **失败/跳过/回滚策略**：签名或 attestation 任一步失败即发布失败，不宣布完成、不静默跳过；OIDC/工具/网络不可用即阻塞并由人工处理；无长期私钥所以无需轮换/吊销。回滚为 revert 工作流改动，或由后续发布任务按用户确认撤回镜像 tag；已发布 digest 的签名记录保留在透明日志中，不删除历史。
- **许可证与 SBOM 联动（范围不同，不夸大一致）**：发布工作流的只读 `license-check` job 在推送/签名前阻断执行 `npm run licenses:check`，并生成用于签名的发布 CycloneDX SBOM（`npm sbom --omit=dev --sbom-format=cyclonedx > sbom.cdx.json`）。
  - `licenses:check` / `THIRD_PARTY_NOTICES.md` 清单覆盖「生产 npm 依赖闭包（`npm ls --omit=dev --all`）+ `web/src` 运行时 import 闭包（包含随 `public/` 打包进镜像、部分来自 devDependencies 的前端依赖）」；这是许可证合规的阻断口径，要求组件与许可证文本全部登记。
  - `npm sbom --omit=dev --sbom-format=cyclonedx` 只覆盖 npm 生产依赖树（含传递依赖），**不包含前端打包闭包**；该 SBOM 由 `sign` job 以 keyless `cosign attest` 绑定镜像 digest 供下游消费。
  - 两者组件范围不同、不是同一集合：不得把 SBOM 当作完整许可证清单，也不得把许可证清单当作 SBOM 的完整组件来源；`npm run licenses:check` 仍为阻断门禁，通过且不新增依赖或许可证。

## 7. 私有 `main` → `public-snapshot` 同步

- 同步目标范围**只复用** `scripts/open-source-manifest.json` 与 `public:check` 规则（`listPublishFiles`、敏感路径、内部引用守卫、`docs:check` 与脱敏扫描），不维护第二份 include 清单，不绕过 `public:check`。
- 默认只读检查：`node --no-warnings scripts/public-snapshot-sync.ts [--branch public-snapshot] [--remote <name>]`。输出将新增/更新/删除/保留的文件、漂移摘要与退出码；不创建分支/commit、不推送、不重写历史、不修改工作区。无漂移返回 `0`；存在漂移、缺失、额外文件、内部路径/敏感文件违规或无法访问目标分支时返回非 `0`，不得伪装一致。
- 范围沿用 `scripts/open-source-manifest.json` 的唯一排除集（内部目录、`docs/archive/**`、内部流水线 CLI 与测试），并对 `data/`、`public/`、`dist/`、`node_modules/`、`.testdata*`、`secret.key`、`.env*`（`.env.example` 除外）及数据库/证书/私钥扩展名做显式拒绝；遇到符号链接、非普通文件、仓库外路径、内部引用违规或敏感路径即停止。
- **写/推送必须显式确认**：`--write --confirm <branch>` 才允许在目标分支上创建快进提交（`--push --push-remote <https-url 或临时本地路径>` 另需同一确认）；缺失、值不匹配或冲突即拒绝，默认拒绝。写/推送模式在写入前强制对候选公开树运行导出树门禁（与 `public:check` 同源的 `docs:check`/内部引用/脱敏扫描 + `EXPORT_STRUCTURE_TESTS` 结构测试），要求 `hits=0` 且 `export_failures=0`；任一门禁失败即拒绝写入与推送（fail-closed），无法运行导出树测试同样拒绝。脚本绝不 force-push、不重写公开历史、不强制添加 gitignore 文件；非快进推送由 git 拒绝并失败停止；不执行真实推送或同步。
- **符号链接与危险路径**：候选树、源文件与写入目标逐级校验路径组件，拒绝父目录符号链接（含悬空链接）、末级符号链接、路径穿越（`..`/绝对路径/反斜杠/控制字符）以及以 `-` 开头的路径段；不跟随链接读取或复制仓库外文件。
- **同步前人工确认**：先在私有 `main` 运行 `npm run public:check`，末行必须为 `scanned=<n> hits=0 export_failures=0`；确认没有内部目录/敏感文件/未公开内容后，再按需执行写模式并由人工确认边界。本任务不实际同步、不推送 public 仓库。
- 公开快照同步前仍以 `public:check` 为准；公开树内的已知排除项见 `docs/open-source.md`，发布后 digest 与公开 CI 结果按 §5 登记项补记。

## 8. 失败与回滚

- 本策略涉及的检查/验证/同步脚本默认只读或 dry-run，任何写/推送均需显式确认；失败即停，不部分写入。
- 发布流程失败：不宣布完成；工作流改动回滚为 revert；镜像 tag 撤回与公开仓库同步由后续发布任务按用户确认执行。
- 版本/支持策略文档与 `SECURITY.md` 不一致会阻断发布前置检查与文档测试；修改支持线时须同步本页、`SECURITY.md`、`docs/en/security.md`。
