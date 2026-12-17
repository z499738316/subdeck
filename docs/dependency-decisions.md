---
status: current
owner: dev
updated: 2026-12-16
canonical_for: ["dependency-decisions"]
supersedes: []
---

# 依赖与工具链裁决记录（W2-2 / W2-3 / W2-4）

本页记录 2026-12-16 C 批 3/3 对备份自研、小自研依赖与工具链的逐项裁决、证据与重评触发条件。裁决口径：只有净收益明确且完整保持既有安全边界（备份格式兼容、4.12.0 固定 IP 出站、TOTP 认证、XML/YAML 资源上限）才替换为维护中依赖；否则保留自研并补安全测试与理由。

## 1. 结论总览

| 项 | 结论 | 关键理由 | 重评触发条件 |
| --- | --- | --- | --- |
| W2-2 备份 tar | 保留自研 | 备份格式/白名单/真实解压上限/流式解密边界由自研 456 行严格控制；候选仍需全套自写校验并改变写入模型 | 候选提供内置白名单/类型白名单/总量与条目上限且能字节级保持 ustar 四件格式与同步 Buffer 写入 |
| W2-2 备份 WebDAV | 保留自研 | `webdav` 5.x 内部用 `@buttercup/fetch`（node-fetch）且自动跟随跨源重定向并转发 Authorization，无法接入统一 undici 固定 IP 边界 | 候选支持注入统一固定 IP dispatcher/自定义 fetch、逐跳重定向回调、响应体硬上限且无 node-fetch/自动重定向 |
| W2-3 TOTP | 保留自研 | 自研 132 行 `node:crypto`，认证语义（`timingSafeEqual`、`lastStep` 跨重启防重放、挑战/恢复码/限流）完整；替换需认证安全评审且仍需全部包装层 | 出现认证/会话重构（Passkey/OIDC/多用户）时统一评估 |
| W2-3 CSV | 保留自研 | 公式注入前置单引号、BOM/CRLF、C0 清洗、8000 截断口径逐字节固化；库会改变转义/格式化口径 | 需要多方言/流式超大导出且候选可逐字节兼容并过安全测试 |
| W2-3 OPML | 保留自研 | 服务端无 XML 解析：仅 JSON 规范化 + 转义渲染；引入 XML 库会增加 DTD/实体攻击面而无收益 | 服务端新增真实 OPML XML 导入解析时再评估（先安全评审） |
| W2-3 受限 YAML | 保留自研 | 只读 `proxies` 受限子集，具备 5 MiB 输入上限、深度 32、事件循环让出/超时；通用 `yaml` 库语义更宽且同步解析 | 需要放宽 YAML 语法或支持通用配置解析时再评估 |
| W2-3 固定间隔调度 | 保留自研 | `setInterval`/`unref`/停止幂等/防重/注入时钟/备份日历语义稳定；调度库为 cron 语义、净收益低 | 出现 cron 表达式或持久化调度需求时再评估 |
| W2-4 工具链 | 收敛完成 | `.node-version` 单一来源、Dockerfile/CI 一致性测试、`@types/node` 对齐 26.6.12；`legacy-peer-deps` 因真实 peer 冲突保留并记录触发条件 | 见 §5 各条 |

## 2. W2-2 tar 评估（结论：保留自研）

候选（2026-12-16 npm registry 实测）：

| 候选 | 版本/许可证 | 传递依赖与体积 | 维护 | 与现有边界差距 |
| --- | --- | --- | --- | --- |
| `tar` | 8.1.9 / BlueOak-1.0.0 | 0 依赖，解包 3.39 MiB（node_modules 4.2 MiB），无安装脚本 | 2026-12-15 仍更新；engines >=22 | v8 API 以文件/`fs` 注入与 Web Stream 为主；`Parser` 只暴露 `SymbolicLink` 等条目类型、无白名单/条目数/总解压字节上限（仅 `maxMetaEntrySize`）；写入按文件 stat 权限（示例 0644）并需临时文件或额外封装；PAX/GNU 扩展由库内部处理；抽取 API 默认语义与“先校验再回调/只允许固定四名”不同 |
| `tar-stream` | 3.3.0 / MIT | 4 直接依赖（b4a、bare-fs、streamx、fast-fifo），闭包 13 包 6.7 MiB，无安装脚本 | 2026-11-23 更新 | 提供低层 pack/extract，但仍需自写类型/名称/白名单/总量/实际解压字节/尾部校验；多 12 个传递包 |

替换评估：两项候选都无法替代现有严格校验，仍需保留同等规模的验证与流式限额代码，并会改变同步 Buffer 写入与条目头字段行为，备份格式/恢复兼容风险高于维护收益。结论：**保留自研**，不新增运行时依赖。本次已在自研层加固并补齐测试：

- 写路径：拒绝空名/绝对路径/`..`/`.`/多级/反斜杠/NUL/控制字符/超 100 字节名、重复条目、超量条目、模式/时间/大小字段溢出（不再截断生成畸形头）。
- 读路径：拒绝 ustar prefix、PAX/GNU/软硬链接/目录/设备/FIFO/未知 typeflag、坏校验和、空归档/仅零块、缺结束块、截断头/体/填充、尾部非零数据、重复条目与白名单外条目；逐字段严格校验 mode（≤0o7777）、uid/gid（8 字节 ≤0o7777777）、size/mtime（12 字节 ≤0o77777777777）的八进制合法性、溢出、NUL 终止符与终止符后污染（非法抛固定 `TarArchiveError`）；新增条目数上限（默认 64）、尾部零填充上限（默认 10240）、声明总量与真实解压流字节上限；回调抛错时归还有限数据源。
- 流式解密 CLI 固定 `maxEntries=4`，恶意加密包失败时不发布明文、不保留输出目录；`SDBAKENC` 头/KDF 边界/AAD/GCM `.partial` 发布语义未改。
- 测试：`test/backup-tar-security.test.ts`、既有 `backup-automation-*`/`backup-export`/`fastify-b2-backup-restore`/`b7-b8-restore-hardening`。

## 3. W2-2 WebDAV 评估（结论：保留自研）

候选：`webdav@5.12.0`（MIT，2026-12-03 更新；14 个直接依赖，闭包 34 包 15 MiB，含 `node-fetch`、`@buttercup/fetch`、`fast-xml-parser`、`minimatch` 等）。spike 证据（源码检查 + 本地回环桩，不触外网）：

- `dist/node/request.js` 固定 `import { fetch } from "@buttercup/fetch"`，node-fetch 默认自动跟随重定向；`WebDAVClientOptions` 只暴露 `httpAgent`/`httpsAgent`/`maxBodyLength`/`maxContentLength` 等，没有 undici `dispatcher`、`lookup` 固定或自定义 `fetch` 注入点。
- 本地回环桩：`createClient` 收到 302 跨源 Location 后自动跟随到第二源，且把 `Authorization` 带到第二源（两次请求均带凭据），无法满足 4.12.0 同源逐跳复检/禁止跨源凭据/固定 IP 边界。
- 接入 `node-fetch` 还违反 `test/outbound-http-unified.test.ts` 的出站统一约束，且需要自行重写重定向、响应体 1 MiB、PROPFIND 上限与 URL 矩阵。

结论：**保留自研** `src/modules/backup/webdav/**`，不引入 WebDAV 客户端依赖。本次补强与测试：

- 修复 PROPFIND 数值实体解码（原实现把 `&#x41;`/`&#65;` 解析成错误码点），非法码点/代理区/`&#0;` 保持原文不抛错；含 `<!DOCTYPE`/`<!ENTITY` 的响应按 `list_failed` fail-closed，不展开实体并跳过清理。
- 重定向目标追加拒绝 userinfo/query/fragment/超长；保持同源 https、跨源/降级拒绝、每跳重新解析并固定地址、`rejectUnauthorized: true`、域名 SNI、字面量 IP 无 SNI、不读环境代理。
- 测试：`test/backup-webdav-security.test.ts`（URL/私网/元数据/fake-IP/CGNAT 矩阵、DNS 混合地址整体拒绝、连接选项与 SNI、代理环境变量桩、重定向矩阵/最大跳数/逐跳 DNS 复检、XML DTD/畸形实体/href 上限、`nameFromHref` 矩阵、上传临时名→MOVE 与失败清理/凭据脱敏）；既有 `backup-automation-webdav/config/security`、`outbound-http-*` 全部保持。

## 4. W2-3 五项小自研裁决（全部保留自研）

- **TOTP（`src/modules/auth/core/totp.ts` 132 行）**：候选 `otplib@13.6.0`（MIT，6 直接依赖/9 包 2.7 MiB，2026-10-31 更新）提供 HOTP/TOTP 原语，但不提供 `lastStep` 持久化防重放、挑战签名/一次性/5 次失败、恢复码 HMAC 一次性与失败限流；替换仍需保留全部包装与 `node:crypto` 逻辑，且认证替换需专项安全评审。净收益不明确，保留自研；加固空 Base32 密钥拒绝，并补 `test/auth-totp-security.test.ts`（旧式 Base32 大小写/空白/填充兼容、±1 窗口边界、验证码规范化、跨实例 `lastStep` 重放、恢复码大小写/分隔符归一化与明文不落库）。
- **CSV（`src/shared/csv.ts` 63 行）**：默认保留。公式注入（`= + - @`、tab 前缀单引号、截断后仍检查）、CR/LF/孤立 CR 折叠、C0 清洗、8000 截断、RFC 4180 引号、BOM 仅文件首、CRLF 行尾与数值/金额/百分比格式已逐字节固化，通用 CSV 库会改变口径；补 `test/csv-security.test.ts` 固化上述边界与审计导出 BOM/CRLF。
- **OPML（`src/shared/opml.ts` 487 行）**：候选 `fast-xml-parser@5.12.1`（MIT，2026-11-13 更新，8 包 2.2 MiB）。服务端当前 **没有 XML 解析入口**：`normalizeOpmlContent` 用 `JSON.parse` 校验并限制 feeds 500/title 100/category 50/URL 1000，`renderOpmlXml` 仅做转义渲染；引入 XML 解析库会新增 DTD/实体/外部引用攻击面而无对应需求。保留自研；补 `test/opml-security.test.ts`（DTD/实体样式字符串仅作文本转义且不二次解码、属性注入转义、控制字符剥离、超深/超大 JSON 失败但无崩溃、`__proto__`/`constructor` 不污染原型、模块无 XML 解析/网络/文件访问静态边界）。
- **受限 YAML（`src/modules/b3b/aggregates/node-stats/parse-yaml.ts`）**：候选 `yaml@2.9.1`（ISC，0 依赖，解包 1.3 MiB，2026-09 更新）。自研只接受 `proxies` 受限子集，具有 5 MiB 输入上限、`MAX_DEPTH=32`、按步让出事件循环配合 deadline 超时与严格拒绝语法；通用 `yaml` 库语义更宽、同步解析并需额外配置别名/锚点/标签/原型污染上限，兼容与安全等价性成本高。保留自研；本次补强：拒绝 `__proto__`/`constructor`/`prototype` 键与映射重复键、显式 5 MiB 输入字节上限、修复块式嵌套深度未传递的问题；补 `test/node-stats-yaml-security.test.ts`（危险键/重复键/5 MiB 上限/流式与块式深嵌套/别名炸弹/标签/合并键/多文档/块标量/制表符）。
- **固定间隔调度**：`src/modules/b6a/tasks*.ts` 的 `setInterval`+首次延迟+`unref`+幂等停止/防重/错误隔离/注入时钟，以及 `src/modules/backup/schedule.ts` 的本地日期键/每计划日一次/首次开启不补跑/错过补跑一次/时钟回拨不重复均为既有稳定语义；替换为 cron 类库不提供等价语义且增加依赖，净收益不明确，保留自研。既有 `test/background-tasks.test.ts`、`test/b6a-monitor-scheduler-concurrency.test.ts`、`test/b2-holiday-scheduler-live.test.ts`、`test/backup-automation-pipeline/config.test.ts`、`test/w1-4-shutdown.test.ts`、`test/b9-shutdown-inflight.test.ts`、`test/b7-shutdown-cleanup.test.ts` 全部保持通过。

## 5. W2-4 工具链收敛

- **Node 版本单一来源**：新增 `.node-version`（`26.15.0`，与 Dockerfile 当前固定运行镜像 `node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e` 一致）。5 个 workflow 共 10 处 `actions/setup-node` 全部改为 `node-version-file: '.node-version'`，不再硬编码版本号；`package.json engines.node` 保留 `>=26.13.0` 作为最低支持下限（同主版本且不高于来源）；`THIRD_PARTY_NOTICES.md` 的 Node 镜像行与来源/digest 一致。`scripts/check-licenses.ts --write-docker` 同步 `.node-version` 与现有派生引用，`dependabot-notices.yml` 同步 diff 检查包含 `.node-version`。新增 `test/node-version-consistency.test.ts` 校验 `.node-version`/全部 workflow/Dockerfile FROM（tag+digest）/engines/通知，并对硬编码、错误引用、tag/digest/浮动 tag、engines 越界做负向自证；`test/ci-workflows.test.ts`、`test/dockerfile-open-source.test.ts`、`test/dockerfile-vm-bundle.test.ts` 同步为新口径。
- **`@types/node` 对齐**：`26.6.7` → `26.6.12`（registry 当前 26.x 最新稳定 patch；lock 仅该包与 `undici-types` 相关条目更新，精确版本、官方 registry、sha512 integrity 保持）。`@types/node@26.6.12` 的 `node/sqlite.d.ts` 仍只声明 `DatabaseSync`，`node:sqlite` 的 `Database` 仍需本地声明；`types/node-sqlite.d.ts` 保留并更新复核基线（Node v26.15.0、@types/node 26.6.12），`docs/coding-standards.md` §24.1 同步。
- **`.npmrc legacy-peer-deps`**：**保留 `true`**。隔离空目录（仅复制 `package.json`/`package-lock.json`，无 `.npmrc`）执行 `npm ci --dry-run --ignore-scripts --no-audit --no-fund` 以 `ERESOLVE` 退出 1：`eslint-plugin-jsx-a11y@6.10.2` 的 peer 仅声明 `eslint ^3–^9`，项目根为 `eslint@10.15.0`；`typescript-eslint@8.74.0` 的 peer `typescript >=4.8.4 <6.1.0` 由根别名 `typescript@6.0.2` 满足（`@typescript/native` 为独立别名包 `typescript@7.0.2`）。重评触发条件：升级 `eslint-plugin-jsx-a11y` 至声明支持 ESLint 10 的版本后，移除 `.npmrc` 条目并以干净环境重新执行 `npm ci`/`npm ls`/门禁验证；不得用 `--force` 或手工改 lock 绕过。`.npmrc` 注释与 `docs/tech-debt.md` 债务行同步。
- **运行时依赖白名单**：维持既有 15 项（`fastify` 系 11 + `nodemailer` + `pino` + `undici`），本任务无新增/移除运行时依赖；`package.json`/lock 依赖闭包、`THIRD_PARTY_NOTICES.md`、`licenses/` 与白名单测试保持一致。

## 6. 兼容与回滚

- 备份包格式、加密头与恢复流程兼容不变（旧 `.tar.gz`/`.tar.gz.enc` 可恢复；新包保持既有 ustar+gzip 四件格式）。
- WebDAV 出站安全边界与配置语义不变；TOTP/CSV/OPML/受限 YAML/调度行为兼容，仅有更严格的安全拒绝（YAML 危险键/重复键/5 MiB 上限、WebDAV DTD/畸形实体 fail-closed、tar 更严格边界）。
- 工具链旧 → 新：CI Node `26.13.0` → `.node-version`（`26.15.0`）；本地版本管理器改读 `.node-version`；`@types/node` `26.6.7` → `26.6.12`；`.npmrc legacy-peer-deps=true` 保持不变。
- 回滚：本任务未发布，整体 revert 本任务提交即可回到基线 4.22.0（无 schema/迁移变更，无数据回滚）；如需单独回退工具链可恢复原 workflow/Dockerfile/`@types/node` 版本与 lock。
