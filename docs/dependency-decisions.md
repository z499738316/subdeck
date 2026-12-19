---
status: current
owner: dev
updated: 2026-12-19
canonical_for: ["dependency-decisions"]
supersedes: []
---

# 依赖与工具链裁决记录（A0 治理 + A1 P0 + A2 P1 全量替换 + A3 供应链验收）

本页记录 2026-12-16 C 批 3/3、2026-12-18 新基线（`subdeck-dependency-and-platform-2026-12-18`）A0/A1/A2/A3 的逐项裁决、证据与重评触发条件；所有新依赖均为精确版本（`package.json` 精确版本 + `package-lock.json`）。

**依赖选型顺序（2026-12-19 用户确认，长期规范，新增/替换依赖必须按此评估并在本页登记）**：

1. **官方插件 / 官方 SDK / 官方维护包**：如 Fastify 官方 `@fastify/*`、GitHub 官方 `@octokit/*`、npm 官方 `@npmcli/*`/`npm-package-arg`/`ssri`、Node 官方 `undici` 与 WHATWG API、MCP 官方 `@modelcontextprotocol/sdk` 等；
2. **官方标准 / 平台内置 API**：Web 标准、Node 内置模块（`node:*`）与运行时官方能力；
3. **活跃社区库**：优先纯 JS/WASM、无原生构建、维护活跃、许可证与供应链清晰；
4. **自研薄策略层**：仅当以上均无法满足安全边界或行为契约时保留，必须在本页记录实测依据与重评条件。

在所有情况下，优先使用库自身的配置、hooks、插件点、可注入 fetch/agent 等扩展能力做薄适配，**不修改第三方或官方依赖源码**；能换尽换，不以“收益低/语法子集小/只是 dev 工具”为由保留自研；每次新增/替换依赖都需按上述顺序评估并记录未选前序方案的原因、薄层边界与重评条件。

**2026-12-18 政策变化（A0）**：取消旧的精确依赖数量清单与「不新增运行时依赖」约束，改为**默认用成熟维护中的库 + 保留必要安全策略薄层 + 依赖治理门禁**。依赖不再按数量限制，而按以下约束治理：

- `package.json.dependencies` 是唯一声明来源；与 `package-lock.json` 根依赖（名称 + spec）一致，且不得与 `devDependencies` 重复；
- 运行时源码（`server.ts` + `src/**`）裸模块 import 只能解析到当前 `dependencies` 或 `node:` 内置，禁止 devDependency / 未声明模块 / 生成器；按目录/文件保留 Node 内置逐文件登记；
- Docker 运行镜像只含生产依赖；`licenses:check` + `THIRD_PARTY_NOTICES.md` + `licenses/`、SBOM、`npm audit --omit=dev --audit-level=high`、`public:check` 继续作为阻断门禁；
- 新增/升级依赖使用精确版本、更新 lockfile、走许可证/安全/来源评审，并同步本页与第三方通知；不再修改白名单常量；
- 优先纯 JS/WASM，避免原生 addon 在 amd64/arm64 与 Node 26 的构建/维护成本；所有新增直接依赖均无安装脚本、无原生 `.node`；
- 负向自测固定：未声明运行时依赖被拒绝、devDependency 被运行时 import 被拒绝、package.json 与 lockfile 根依赖不一致被拒绝（`test/fastify-runtime-deps.test.ts`）。

## 1. 结论总览

| 项 | 结论 | 关键理由/库版本 | 重评触发条件 |
| --- | --- | --- | --- |
| A1 `configSchema.pattern` | 替换为 `re2js` 2.11.0 | 纯 JS RE2 线性引擎、0 传递依赖；薄层保留结构白名单/长度/输入上限 | 上游停止维护或需要 RE2 不支持的安全语法 |
| A1 插件包 tar/tar.gz | 替换为 `tar@8.1.9` Parser + Header + 共享严格扫描 | 通用解码/PAX/结束块由库；薄层保留类型/路径/PAX 全局头/尾部/体积/条目边界；A2 已与备份/离线包统一到 `src/shared/tar-ustar.ts` | `tar` Parser 无法满足边界或库停止维护 |
| A1 插件包 zip | 替换为 `yauzl` 3.4.0 + `node:zlib` crc32 | 流式 lazy entries；薄层保留 zip64/方法/flags/体积/CRC/安全落盘 | `yauzl` 停止维护或需要 zip64 |
| A1 SSRF/IP/CIDR | 统一为 `ipaddr.js` 2.5.0 + `proxy-addr` 2.0.8 | 地址解析/规范化/range 由库；薄层保留严格 IPv4/无 zone/内嵌 IPv4/元数据 fail-closed | `ipaddr.js` range 语义不满足边界 |
| A1 semver | 替换为 `semver` 7.8.6 | 比较/约束由库；仍要求严格 `x.y.z` | 需要区间语法扩展 |
| A1 manifest/configSchema | 迁移为 `zod` 4.6.7 | 结构校验由 zod；语义 refine 与 `fieldErrors` 形状保持 | zod 大版本升级改变路径/语义 |
| A1 lockfile | 替换为 `ssri` 14.0.0 + `npm-package-arg` 14.0.0 | integrity 与包名/spec 由库；薄层保留 registry/递归/深度/键形状 | lockfile 新版本或 workspace 协议 |
| A2-1 受限 YAML | 替换为 `yaml` 2.9.1（ISC，0 依赖） | Lexer/Parser/Composer 增量驱动 + 256 token checkpoint；薄层投影 `proxies` 与安全策略；旧自写解析器删除 | `yaml` 变更 token/AST 或需要非同步解析能力 |
| A2-2 WebDAV PROPFIND XML | 替换为 `fast-xml-parser` 5.12.1（MIT） | `preserveOrder` 迭代遍历 + `XMLValidator` + 单次实体解码；传输层未替换 | 需要替换传输层（须安全适配评审）或库语义变化 |
| A2-3 HTML/正文 | 替换为 `htmlparser2` 12.0.0 + `he` 2.0.0 | 流式 Parser 替代正则标签/属性/正文；薄层保留 Legado 语法/预算/深度/转义与自有属性 JSON 读取 | HTML5 分词器/Parser API 变化或 Legado 规则扩展 |
| A2-4 SSE | 替换为 `eventsource-parser` 4.1.3（MIT，0 依赖） | 块内字段解析由库；薄层保留 idle/取消/8 MiB 上限/CRLF/EOF/仅 event 帧与 MCP 差异 | 库转向异步流 API 或不再支持自定义缓冲上限 |
| A2-5 WAV/MP3 时长 | 替换为 `music-metadata` 13.6.1（MIT） | 容器/帧/格式/时长由库；薄层保留头字段自洽、data 边界、CBR/Xing 与旧估算公式 | 库暴露声明字段/同步 API 或其他等价库可完整覆盖计费边界 |
| A2-6 TOTP/Base32 | 替换为 `otplib` 13.6.0（MIT） | Base32/HMAC/时间步/常量时间由库；薄层保留归一化、`lastStep` 业务与错误映射 | 需要 `node:crypto.timingSafeEqual` 或库取消自定义 guardrails |
| A2-7 计费表达式解析 | 保留自研（候选不兼容） | `jsep@1.6.0` 无节点 start/end、UTF-16 偏移、接受 JS 超集且无中文/码点错误；`expr-eval` 依赖动态 Function/member；保留现有语法/码点/上限/求值器 | 候选库支持受限语法、码点位置、错误映射、节点/步数上限；或引擎重写 |
| A2-8 tar 统一 | 统一为 `src/shared/tar-ustar.ts` + `tar@8.1.9` | 备份/离线包/插件包共用头写入、严格字段/PAX 校验与单块扫描器；插件仍用 `tar` Parser 取体；旧备份字节兼容 | `tar` 提供严格字段/尾部/PAX 策略钩子，或 `tar-stream` 重新评审 |
| A2-9 CSV | 替换为 `csv-stringify` 6.9.0（MIT，0 依赖） | 同步 API 负责 RFC 4180 引号/转义/分行；薄层保留清洗/截断/公式前缀/数值格式/BOM/CRLF | 导出 API 需流式改造或库默认转义变化 |
| A2-10 OPML XML | 替换为 `fast-xml-parser` 5.12.1 XMLBuilder | 仅引入 XMLBuilder 负责输出；规范化/限制/容错不变；不新增 XML 解析入口 | Builder 输出/转义语义变化或新增导入需求 |
| A2-11 随机 base62/token | 替换为 `nanoid` 6.0.2（MIT，0 依赖） | `customRandom` + `node:crypto.randomBytes` 无偏拒绝采样；保留两模块字母表/长度契约与 `timingSafeEqual` | `nanoid` 改变采样算法或需要 RNG 注入评测 |
| A2-12 断言 JSONPath | 保留自研（候选不兼容） | `jsonpath-plus@11.3.0` 扩大语法且带 eval/sandbox/过滤/递归；现有受限语法仅点键+下标+16 段+自有属性，保留更小攻击面 | 库提供禁用扩展语法的严格模式且可证明无原型/脚本路径 |
| A2-13 slug 规范化 | 保留自研（候选不兼容） | `slugify@1.6.9` 对分隔符/`ß`/中文/长度规则不等价，会改变公开 slug 映射；保留 NFKD/ASCII 规则 | 库可配置为当前 NFKD/连字符合并/截断/保留字/冲突语义 |
| A2-14 Git 源解析 | 保留自研（安全边界） | `parse-github-url` 校验过宽；`@octokit/rest` 自动重定向/全局 fetch；`giget` 任意 URL/自动重定向/临时落盘；保留 `outboundFetch` 固定 IP/逐跳边界 | 候选库支持注入固定地址、禁用自动重定向与超时/大小回调 |
| A2-15 导入环检查 | 保留自研（零依赖） | `madge@8`/`dpdm@5`/`dependency-cruiser@18` 增加较多 dev 依赖并改变 TS 别名/type-only/最短链/导出面；保留现有 Tarjan 与相对 POSIX 输出 | 工具支持等价扫描口径、确定性最短链与现有导出面且接受 dev 依赖成本 |

## 2. A1 P0 替换项明细（2026-12-18 实测/核验，保留）

版本均为精确锁定版本；许可证经 `licenses:check` 与 `THIRD_PARTY_NOTICES.md`/`licenses/` 核对。

| 依赖 | 版本/许可证 | 传递依赖 | 用于 | 备注/重评 |
| --- | --- | --- | --- | --- |
| `re2js` | 2.11.0 / MIT | 0 | `manifest-common.ts` 编译与执行 `configSchema.pattern`（`.test()`，编译缓存 64） | 纯 JS ESM，无安装脚本；避免原生 `re2` 多架构/Node 26 构建风险 |
| `tar` | 8.1.9 / BlueOak-1.0.0 | 0 | A1 插件 `Parser`；A2 `src/shared/tar-ustar.ts` 的 `Header` 解码 | 与既有闭包许可证文本一致 |
| `yauzl` | 3.4.0 / MIT | `pend@1.2.0` (MIT) | `archive-zip.ts` 流式解压；CRC 用 `node:zlib` | 删除自写 CRC 表 |
| `ipaddr.js` | 2.5.0 / MIT | 0 | `net-guard`/`target-guard`/`outbound-client`/`client-ip`/`outbound-http`/`webdav/url` | 严格 IPv4/无 zone/元数据集合仍为薄策略 |
| `proxy-addr` | 2.0.8 / MIT | `forwarded@0.2.0` (MIT)、`ipaddr.js@1.9.1` (MIT，嵌套) | `infra/client-ip.ts` 的 TRUST_PROXY 匹配 | XFF/secret/缓存语义由薄层保留 |
| `semver` | 7.8.6 / ISC | 0（与 fastify/npa 去重） | `manifest-semver.ts` 比较/兼容约束 | 严格 x.y.z 前置校验保留 |
| `zod` | 4.6.7 / MIT | 0 | manifest/configSchema/permissions 结构校验 | 由 devDependencies 移入 dependencies |
| `ssri` | 14.0.0 / ISC | `minipass@7.1.3` (BlueOak-1.0.0) | lockfile integrity 校验 | 允许占位 integrity；拒绝畸形/未知算法 |
| `npm-package-arg` | 14.0.0 / ISC | `hosted-git-info@10.1.1` (ISC, `lru-cache@11.6.0`)、`proc-log@7.0.0` (ISC)、`semver@7.8.6`、`validate-npm-package-name@8.0.0` (ISC) | 包名/spec 校验 | 仅允许 version/range/tag |

## 3. A2 P1 逐项裁决（2026-12-19 实测/核验）

所有替换项保留既有安全/行为测试并新增库适配负向测试（详见各测试文件与本任务 `03-dev.md`）；新增运行时直接依赖共 9 个，全部精确版本、纯 JS/WASM 类、无安装脚本、无原生 `.node`，许可证均在 `licenses/` 与 `THIRD_PARTY_NOTICES.md` 覆盖范围。

### 3.1 替换项

| 依赖 | 版本/许可证 | 传递依赖（生产闭包内） | 体积/维护 | 用于 | 薄层边界/兼容证据 | 重评 |
| --- | --- | --- | --- | --- | --- | --- |
| `yaml` | 2.9.1 / ISC | 0 | 686 KB；2026-09-11 更新；Node >=14.6 | `parse-yaml.ts`：Lexer/Parser/Composer 增量解析（`Lexer.lex` + `Parser.next` + `Composer`，`schema:'failsafe'`，静默日志） | 仅投影顶层 `proxies`；禁用 alias/anchor/tag/merge/块标量/多文档/制表符；全文档危险键/重复键/非字符串键/深度 ≤32；输入 ≤5 MiB；解析中/组合前资源预算：lexeme ≤2,000,000、流式集合条目 ≤50,000、流式嵌套 ≤32、CST 节点 ≤3,000,000/条目 ≤1,500,000、集合条目 ≤50,000、walk 节点 ≤1,000,000、proxies 条目 ≤20,000，超限固定中文 `parse_failed`（`流式集合过大`/`集合条目过多`/`YAML 结构过于复杂`/`proxies 条目过多`）；每 256 步 checkpoint 让出事件循环与 deadline/abort，CST 预检异步且组合前后检查 deadline；错误映射固定中文且不回显正文；BOM/CRLF/引号/注释/中文 emoji 兼容；旧解析器已删除 | 库变更 token 边界或需要非同步解析 |
| `fast-xml-parser` | 5.12.1 / MIT | `strnum@2.5.1` (MIT, `anynum@1.0.1` MIT)、`is-unsafe@2.0.3`、`xml-naming@0.3.1`、`fast-xml-builder@1.3.2`、`@nodable/entities@3.1.0`、`path-expression-matcher@1.6.2`（均 MIT） | 1.34 MB；2026-11-13 更新；Node 26 兼容 | WebDAV `parsePropfindHrefs`（`preserveOrder:true` + `XMLValidator`，`maxNestedTags:8192`）；OPML `XMLBuilder` | WebDAV：DTD/ENTITY 预检与畸形/截断/多根/尾随文本 fail-closed `{hrefs:[],truncated:true}`；深 5000 层可提取、超 8192 fail-closed；href 1000/1001 截断、命名空间/大小写/属性/CDATA/注释标准文本语义；单次实体解码（非法码点保持原文、不双重解码）；传输层 `https`/固定 IP/逐跳重定向/TLS/凭据不变。OPML：仅 `import { XMLBuilder }`，无 XMLParser/解析入口；转义/控制字符/空属性/空值/空 body/属性顺序逐字节兼容。**选 5.12.1 原因**：4.5.7 命中 `npm audit` 中危 ReDoS（XMLValidator attribute scanner，GHSA-7cfw-w2rf-f3jc，修复于 5.12.1） | 库 XML 语义/校验器变化或新增解析入口 |
| `htmlparser2` | 12.0.0 / MIT | `domhandler@6.0.1`/`domutils@4.1.2`/`domelementtype@3.0.0` (BSD-2-Clause)、`dom-serializer@3.2.0` (MIT)、`entities@8.1.0` (BSD-2-Clause，htmlparser2 直接依赖) + `entities@9.0.0` (BSD-2-Clause，dom-serializer 链路) | 235 KB；2026-07-17 更新；Node >=20.19 | `ai-tools/tools/html.ts`、`text.ts`：流式 Parser 标签/属性/正文/标题解析 | 保留 `HtmlNode`（raw/inner 源切片）、选择器受限子集（tag/.class/#id/[attr]/后代/逗号，拒绝伪类与超集）、5000 节点/深度 20、Legado 语法/预算/`@mode`/`[index]`/`##regex##replace`/`@json:`/`{{vars}}` 与拒绝规则；`@html` 仅服务端 tool 输出；`@json`/对象规则改用 `Object.hasOwn` 并拒绝危险键；无 eval/可执行 HTML 渲染；正文剥离 script/style/noscript/template/svg/注释（含未闭合畸形）；解析回调预算（嵌套 256/标签 400,000/属性 200,000/事件 1,000,000）超限中止 Parser，`htmlToText`/`extractTitle` 走线性 Tokenizer 回退、`extractHtmlNodes` 截断到安全前缀重解析，深度病理不拖长事件循环 | 库 API 变化或 Legado 规则扩展 |
| `he` | 2.0.0 / MIT | 0 | 142 KB；2026-11-13 更新；Node >=22 | `text.ts` 实体解码（`he.decode`） | 本地 `types/vendor-deps.d.ts` 仅声明实际使用的 `decode`（无 any/压制）；HTML5 实体集、非法数字实体不再抛 RangeError；单次解码；文本输出清洗保持 | 上游自带声明后可删本地声明；或实体语义变更 |
| `eventsource-parser` | 4.1.3 / MIT | 0 | 98 KB；2026-10-25 更新；Node >=22.12 | `shared/ai/protocol/sse.ts`、`b5b/mcp/upstream/messages.ts` 块内字段解析 | 薄层保留 idle 超时（`StreamIdleError`/取消 reader/unref/释放锁）、8 MiB 事件与 MCP 4 MiB/1 MiB 上限（`maxEventBytes` 按 UTF-8 字节增量计数，而非 UTF-16 码元）、CR/LF/CRLF 归一与跨块 CR、EOF flush、`[DONE]`/`event:error` 语义；用注入空 `data:` 兼容旧 `event:` 仅事件帧；MCP `trimStart`/`event` 默认/截断 64/id 1024/控制字符过滤 | 库默认行为/API 变更 |
| `music-metadata` | 13.6.1 / MIT | `strtok3@10.10.1` (MIT, `@tokenizer/token@1.0.0` MIT)、`token-types@6.2.1` (MIT, `ieee754@1.2.1` BSD-3-Clause、`@borewit/text-codec@0.2.3` MIT)、`obug@3.0.0`、`win-guid@0.2.1`、`media-typer@2.0.0`（均 MIT） | 1.45 MB；2026-12-16 更新；Node >=20 | `ai-gateway/providers/audio-duration.ts` 容器/帧/格式/时长解析 | 薄层保留 WAV fmt/`data` 声明 vs 实际、byteRate/blockAlign 自洽、RIFF/WAVE 限定、格式/声道/采样率/位深/6h 上限；MP3 保留 ID3 跳过/64KiB 搜索、首帧与下一帧同版本同码率 CBR、Xing 拒绝/Info 允许、旧公式 `(bytes-offset)*8/bitrate`；`parseBuffer` 限制 4 MiB 元数据分配、跳过封面/尾标签；未知/不支持/异常回退 0；`trustedAudioSeconds`/`resolveTranscriptionSeconds` 规则不变。WAV/MP3 合法输入计费数字与旧实现一致 | 库暴露声明字段/同步 API 或等价值/更薄方案 |
| `otplib` | 13.6.0 / MIT | `@otplib/{core,hotp,totp,uri,plugin-base32-scure,plugin-crypto-noble}@13.6.0` (MIT)、`@scure/base@2.5.1` (MIT)、`@noble/hashes@2.5.1` (MIT) | 561 KB；2026-10-31 更新；纯 JS | `auth/core/totp.ts` Base32/HMAC/TOTP 校验与密钥生成 | `ScureBase32Plugin` 编解码（归一化大小写/空白/`=`）、`NobleCryptoPlugin` HMAC/随机/常量时间比较、`generateSync`/`verifySync`；保留函数导出、RFC 6238 向量、±1 窗口/`window=0`、`lastStep` 跨重启防重放（业务层未动）、恢复码/挑战/限流/加密存储、空/非法密钥拒绝、错误不回显；guardrails `MIN_SECRET_BYTES:1, MAX_SECRET_BYTES:1024` 兼容旧非空短密钥；`otpauthUrl` 参数/顺序保持 | 需要 node `timingSafeEqual` 或 guardrails 策略调整 |
| `csv-stringify` | 6.9.0 / MIT | 0 | 963 KB；2026-09-25 更新 | `shared/csv.ts` 引号/逗号/RFC 4180 行生成（`csv-stringify/sync`） | 薄层保留空值/对象 JSON、CR/LF 折叠、C0/DEL 清洗保留 Tab、先截断 8000 再公式前缀（最多 8001）、数值/金额/百分比格式；BOM 与 CRLF 由调用方一次控制；逐字节测试与审计/用量导出一致；`b3c/book-source/export.ts` 私有实现未动 | 库默认转义/引号/分行行为变化 |
| `nanoid` | 6.0.2 / MIT | 0 | 15 KB；2026-10-05 更新；Node `^22 || ^24 || >=26` | `shared/base62.ts`、`shared/token-format.ts` 随机串生成 | `customRandom(alphabet, size, size => randomBytes(size))` 使用 `node:crypto` 拒绝采样无偏；保留两模块不同字母表顺序/长度校验（`base62` 正整数、`token-format` 允许 0）、`hk_`/`sk-`/`pat_` 格式、`sha256Hex`、`safeEqualText`（`timingSafeEqual`）；无 `Math.random` | 采样实现或随机源变更 |

### 3.2 评估后保留自研项（A2 第 7/12/13/14/15 项）

| 项 | 候选与版本 | 实测/源码依据 | 当前实现与重评触发条件 |
| --- | --- | --- | --- |
| A2-7 计费表达式 | `jsep@1.6.0` (MIT, 0 依赖, Node>=20.16)；`expr-eval` | `jsep` 接受 JS 超集（`**`/`===`/成员/下标/字符串/`1e3`/Unicode 标识符），AST 无 start/end，错误仅 UTF-16 index 且无中文消息/`length`，无法保持 2000/500/32/1e9/20000 步与码点错误契约；`expr-eval` 走动态 Function/member 访问，违反无 `eval`/`new Function` 红线 | 保留 `src/shared/ai/pricing/lexer.ts`/`parser.ts` 与现有求值器/校验层；增测覆盖历史表达式、全部禁止语法/注入、emoji 码点位置、上限、保存/试算/统计共用、无 eval/new Function/vm。`VARIABLES` 实际为 19 键（`p,c,cr,cc,len,chars,audioSeconds,images,videoSeconds,units,requests,hour,minute,weekday,month,day,date,holiday,workday`），`FUNCTION_ARITY` 7 个；01/文档「18 个变量」为文字误差，以代码 19 键为准且不丢变量。重评：候选支持受限语法/码点 span/可配置错误且无动态执行 |
| A2-12 断言 JSONPath | `jsonpath-plus@11.3.0` (MIT, 依赖 `jsep@1.6.0` + `@jsep-plugin/regex` + `@jsep-plugin/assignment`) | 默认支持 `*`/`..`/过滤器/脚本表达式（`eval:false` 仍保留超集语法、过滤器直接抛错），语法面扩大且带 VM/eval 选项；现有受限语法仅点键/数字下标/可选 `$.`/≤16 段/≤256、危险键拒绝、`Object.hasOwn` 自有属性 | 保留 `assertions.ts` 的 `parseJsonPath`/`lookupJsonPath`（保存与运行共用）；增测危险键、原型/继承属性、数组越界、超段/超长、保存/运行一致、错误不回显值、无 eval/new Function。重评：库提供严格受限模式并证明无原型/脚本访问 |
| A2-13 slug | `slugify@1.6.9` (MIT) | 实测 `strict:true` 将 `a___b!!!c` 转为 `abc`（旧为 `a-b-c`）、`ß` 转为 `ss`（旧丢弃）、无 `maxLength` 3–56/TVBox 24/保留字/冲突 `-2…-999`/随机分配语义；替换会改变既有名称→公开 slug 映射 | 保留 `src/shared/slug.ts`；增测 14 保留字/17 前缀避免、并集、`prefix-id`、冲突耗尽、`planSlugAssignments`、`allocateSlug` 注入/耗尽、已有公开 slug 不改写、纯函数与 `crypto.randomInt`。重评：库可精确配置 NFKD/ASCII/连字符合并/截断与保留字语义 |
| A2-14 Git 源解析 | `parse-github-url@1.0.4` (MIT)；`@octokit/rest@22.0.1` (MIT, 4 直接依赖)；`giget@3.3.2` (MIT) | `parse-github-url` 接受 ssh/http/www/子路径/userinfo/query，不承担 URL 白名单与 443/凭据校验；`@octokit/rest` 默认全局 fetch/自动重定向/重试，与固定 IP/逐跳手动复检冲突；`giget` 支持任意 URL/自动重定向/临时文件 | 保留 `plugin-host/git-source.ts`（仅 GitHub/Gitee 白名单主机、HTTPS/无凭据/443、固定 commit、`redirect:'manual'` ≤3 跳逐跳复检与 3xx body cancel、30s/20 MiB/64 KiB/1 MiB 上限、`outboundFetch` 固定 IP）；增测 URL/path/ref 矩阵、重定向/大小/超时/零请求拒绝与不泄漏。重评：候选可注入固定地址且禁用自动重定向/重试 |
| A2-15 导入环检查 | `madge@8.0.0` (MIT, 12 直接依赖)、`dpdm@5.0.0` (MIT, 6)、`dependency-cruiser@18.9.1` (MIT, 18)、ESLint `import-x/no-cycle` | 现有零依赖 Tarjan 同时被 `layer-check.ts`/`disable-comments.ts` 复用，支持静态/副作用/`export from`/字面量动态 import/`@/` 别名/目录 index/`.js→.ts`、type-only/裸包/非字面量忽略、最短环链与确定性相对 POSIX 输出；替换会改变扫描口径/导出面并引入较重 dev 依赖 | 保留 `scripts/lib/import-cycles.ts`（零依赖、无 devDependencies 新增）；增测临时夹具环/自环/别名/最短链、CLI exit 1/0、输出脱敏、确定性、`package.json` 无 madge/dpdm/dependency-cruiser/import-x。重评：候选可等价口径且接受 dev 依赖成本 |

### 3.3 继续保留自研清单（非 A2 项，按新政策登记）

| 项 | 实现位置 | 为何保留 | 重评触发条件 |
| --- | --- | --- | --- |
| 业务脱敏规则 | `src/shared/version-redaction*.ts`、`src/shared/pat-redact.ts`、`src/infra/logger.ts`（`pino` 为底座） | 业务字段/版本/URL/PAT 的脱敏口径与公开树红线是项目契约，通用日志库不提供等价语义 | 出现可配置、可证明等价的脱敏中间件且测试逐字节通过 |
| 插件子进程隔离/权限令牌生命周期/路径安全/代理 socket | `src/modules/plugin-host/**`（子进程、IPC、`paths.ts`、`token-store.ts` 等）、`src/infra/proxy-socket.ts` | Node 26 `--permission` 边界、token 生命周期与路径 `O_NOFOLLOW` 安全策略是产品安全核心 | Node 权限模型或宿主抽象提供等价隔离原语时 |
| 视频签名短 token | `src/modules/ai-gateway/providers/video-signing.ts` | 紧凑签名 URL token 需与现有路由/过期/取消语义一致；标准 JWT 无收益且体积更大 | 需要标准 JWT/JOSE 互操作或密钥轮换需求 |
| 领域格式解析 | `src/modules/legado/**`、`src/modules/tvbox/**`、`src/modules/holidays/**` | 领域语法与容错/合并/告警口径高度定制，无成熟等价库 | 出现覆盖同口径的领域库 |
| Clash/配置生成模板 | `src/modules/b3b/aggregates/config-build/yaml.ts` 等 | 保序/注释/模板拼装与现有公开输出逐字节绑定；`yaml` 仅用于受限输入解析 | 需要结构化 YAML 输出且测试逐字节等价时 |
| 固定间隔调度 | `setInterval` + 注入时钟（`src/modules/b3b/aggregates/node-stats/queue.ts`、`scheduler-keep`、节假日/监控/备份调度） | 依赖注入时钟/关闭/中止语义与测试可控性；调度库不提供收益 | 需要 cron/时区/持久化调度统一抽象时 |

## 4. A3 依赖与供应链验收

- **精确版本与 lock**：新增 9 个运行时直接依赖全部精确版本、写入 `package.json` + `package-lock.json`；`dependencies`（33 项）与 lock 根依赖名称/spec 一致、无 `devDependencies` 重复；新增 lock 条目 `resolved` 全部为 `https://registry.npmjs.org/` 且带 integrity，无 git/file/link/workspace/alias；`npm ci --dry-run --ignore-scripts --no-audit --no-fund` 通过（up to date）。
- **许可证/通知/SBOM**：`licenses:check` 通过（270 components / 270 notices / 0 errors），`THIRD_PARTY_NOTICES.md` 由脚本重写；`licenses/` 已覆盖新增 MIT/ISC/BSD-2/BSD-3 文本，无新增许可证文本需求；`npm sbom --omit=dev --sbom-format=cyclonedx` 生成 CycloneDX 1.5（128 components，未提交仓库）。
- **审计**：`npm audit --omit=dev --audit-level=high` 与 `npm audit --omit=dev` 均 0 vulnerabilities（含升级 `fast-xml-parser` 至 5.12.1 修复 XMLValidator ReDoS 中危）。
- **原生/安装脚本**：生产闭包以同一组命令复算：`npm ls --omit=dev --all --parseable` 154 行（含仓库根 1 行）= 153 个安装目录（与 Docker deps 阶段 `npm ci --omit=dev` 的 `added 153 packages, and audited 154 packages` 一致）；`npm ls --omit=dev --all --json` 按依赖路径展开 209 条、去重后 139 个唯一 `name@version`（`package-lock.json` 非 dev 条目同为 153 目录 / 139 唯一，无 optional）；`gypfile` 0、无原生 `.node`；lock 中唯一 `hasInstallScript` 为 dev optional `fsevents@2.3.3`；新增依赖无安装脚本/远程下载。
- **运行时依赖治理**：`test/fastify-runtime-deps.test.ts` 保留声明/lock 一致、运行时 import 仅声明依赖或 `node:` 内置、负向自测；`src/shared/ai/protocol` 18 文件规则等价迁移为允许相对模块、`node:crypto` 与已声明的 `eventsource-parser`（仍禁止未声明依赖与其他内置）；`src/shared` 顶层 34→35（新增 `tar-ustar.ts`）、受检 TS 861→862、include/listFiles 867→868、test TS 504→520，均在冻结测试中同步。
- **Docker 多架构**：按测试计划尝试本地 buildx `linux/amd64,linux/arm64`（cacheonly、不推送、临时 Ed25519 测试密钥）；实际执行结果与环境限制记录在本任务 `04-test.md`（测试阶段）与 `03-dev.md`。生产镜像依赖阶段仍 `npm ci --omit=dev`、运行阶段仅复制生产 `node_modules`（`test/dockerfile-*.test.ts` 与 `test/fastify-runtime-deps.test.ts` 覆盖）。
- **门禁**：`gate:dev`/`gate:test`、`docs:check`、`contract:check`、`api-reference:check`、`public:check`（0 命中）、`check:no-new-js` 在最终工作区真实执行并记录于 `03-dev.md`/`04-test.md`；`public:check` 因新增依赖的 npm funding 公开域名与 GitHub 公开对象主机 `objects.githubusercontent.com`（插件 Git 白名单）在 `scripts/open-source-manifest.json` 增补 allowlist 条目（均带理由），最终 `files=2883 scanned=2883 hits=0`。

## 5. 兼容、行为说明与回滚

- **对外契约默认不变**：`/api/v1` 路由/错误体/权限/认证；公开链接与 slug；配置项；DB schema/迁移（001–011 无新增）；备份包格式（ustar+gzip、四文件 + 插件目录条目）、加密头/参数、`backup-decrypt` CLI 离线解密、离线安装包 4 文件；计费表达式语法/变量/错误/历史定格；插件 manifest/包/权限；OPML/CSV 输出口径。
- **备份解密 CLI 口径更正**：实际实现允许 `BUNDLE_ENTRIES` 四文件 + 插件备份白名单条目、嵌套路径、`maxEntries: 200_000`、`maxTotalBytes: 4 GiB`；旧文档写“固定 `maxEntries=4`”与实际不符，已随本轮同步为本页与 CLI 注释口径，行为/限制未收紧或放宽。
- **内部实现/依赖变化**：9 个新增运行时依赖（上表）；`src/shared/tar-ustar.ts` 新共享封装（备份/离线包/插件包统一）；`parse-yaml.ts`、`webdav/client.ts`、`ai-tools/tools/{html,text}.ts`、`sse.ts`/`messages.ts`、`audio-duration.ts`/`transcription.ts`、`totp.ts`、`csv.ts`、`opml.ts`、`base62.ts`/`token-format.ts` 由自写通用逻辑改为库驱动 + 薄策略层；旧通用解析代码已删除/收敛，保留自研项未改。
- **已知行为差异（详见 `03-dev.md` 旧→新）**：YAML 校验扩大到整个文档并固定错误文案；WebDAV 畸形/截断/多根/尾随文本 fail-closed、CDATA 按标准文本/注释忽略、大写 `&#X` 被 XML 1.0 校验拒绝；HTML/正文改用真实 HTML 解析语义（boolean/void/未闭合/属性实体保留/实体表为 HTML5、非法数字实体为 U+FFFD 不再抛错、NBSP 规范、单次解码）；SSE 裸 `data` 行/前导 BOM/`Cc` id 按规范与库口径；音频导出函数改为 async、若干畸形 WAV/非 PCM-like 0xfffe/MP3 非 CBR 或第二帧不合法更严格但合法 CBR/WAV 计费数字不变；TOTP 非规范 Base32 拒绝、空/非法密钥 `totpCode` fail-closed、`stepMs` 需整秒 1–3600；tar 共享名称校验拒绝 NUL 尾随污染、`buildTarHeader` 固定 uid/gid 0；CSV `csvNumber` 非有限数沿用既有 `String(Number())` 输出（未改为空串）；OPML 空 body 输出保持 `<body>\n  </body>`。以上未弱化安全/计费/加密边界，外部 API/公开链接/备份旧包兼容未变；无法保持旧备份兼容时已按要求停止并回退（未发生）。
- **回滚**：本任务不发布、不部署、不升版本（保持 4.24.0），无生产数据迁移。回滚整体 DEP-P1 增量（保留 L2+A0/A1 既有成果）：同步回退 `package.json`/`package-lock.json`/`THIRD_PARTY_NOTICES.md`/`licenses/`（若新增文本）与被替换源码/测试/文档即可恢复；旧备份、历史表达式、既有 slug 与插件包格式不受影响。发布前仍需用户确认并完成成对备份（`subdeck.db` + `secret.key`）。
