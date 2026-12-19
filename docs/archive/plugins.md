---
status: archived
owner: dev
updated: 2026-12-20
canonical_for: []
supersedes: []
---

> 已归档（2026-12-20）：L1 受限转换插件系统已于 4.26.0 移除（迁移 012 drop 两表、设置页分区与 `/api/v1/plugins*` 一并移除），插件统一由 L2 插件宿主提供（`docs/plugin-host.md`）。本文保留为历史参考，不作为现行规范。


# 插件（L1 受限转换插件）

Subdeck 的 L1 插件系统只提供一个纯数据转换扩展点：**规则聚合公开输出变换**（`rules.output.transform`，接口版本 `1`）。插件是管理员安装的单文件 JSON 包（manifest + `index.mjs` 源码），在受限隔离子进程中执行，只把绑定规则聚合的公开输出做字符串变换；不提供网络、文件、数据库、密钥、环境变量或通用生命周期能力。L2 受控插件宿主与插件管理已另行启动并保持与 L1 完全独立（不同表/配置/数据/入口/API/审计）：见 [`plugin-host.md`](plugin-host.md)；决策见 [`plugin-system-decision.md`](plugin-system-decision.md)。

## 1. 插件包与 manifest

单个 JSON 对象，仅允许顶层键 `manifest`、`source`；安装/更新请求体额外允许并必须携带 `acknowledgeRisk: true`（启用接口同样要求 `acknowledgeRisk: true`）；试运行请求体仅 `{content, contentType?, format?}`（额外键如 `acknowledgeRisk`、`ruleType` 一律 422）。不支持 zip/tar、多文件、路径、远程拉取或 npm 依赖。

manifest 仅允许以下 7 个字段（未知字段拒绝）：

| 字段 | 规则 |
| --- | --- |
| `id` | 必填，`^[a-z][a-z0-9-]{0,38}[a-z0-9]$`（总长 2–40）；小写字母/数字/连字符；安装后不可修改 |
| `name` | 必填，1–60 字符纯文本，无控制字符/换行 |
| `version` | 必填，`^\d+\.\d+\.\d+$`，1–20 字符；更新可同版本或变更版本 |
| `apiVersion` | 必填，整数 `1` |
| `entry` | 必填，固定 `"index.mjs"` |
| `description` | 必填，1–200 字符纯文本，无控制字符/换行（按文本渲染，不解析 HTML） |
| `hook` | 必填，固定 `"rules.output.transform"` |

大小上限互相独立、无合计预算：

- manifest JSON ≤ 16 KiB（按 manifest 对象的 UTF-8 JSON 序列化字节计）；
- `source` 非空 UTF-8 ESM 单模块源码，≤ 256 KiB；
- 安装/更新/试运行 HTTP 请求体 ≤ 1 MiB（超出 413 `payload_too_large`）；
- 运行时插件输入/输出 ≤ 4 MiB（试运行输入另限 ≤ 256 KiB）。

数量与绑定：最多 20 个插件；每插件最多绑定 100 个规则聚合；每个规则聚合同一时刻最多绑定 1 个插件。更新自动停用并保留绑定；卸载或删除聚合时绑定级联清理。

## 2. 扩展点输入输出

插件默认导出同步或异步函数 `(input) => string | Promise<string>`；输入对象固定 4 个键，不含 slug、聚合 id/名称、访问密钥、请求头、query、IP、环境变量或宿主对象：

- `content`：完整公开正文（UTF-8 字符串，最大 4 MiB；超过不执行插件，按 `input_too_large` fail-open）；
- `contentType`：归一化 MIME（无 charset），`text/plain` | `text/yaml` | `application/json`；
- `ruleType`：`proxy` | `replacerule` | `tocrule`；
- `format`：`proxy-list` | `proxy-sing-box` | `proxy-adguard` | `replacerule-legado` | `tocrule-legado`。

公开路径映射（响应头保持既有值，不因插件新增或改写）：

| 公开路径 | 聚合内部 `ruleType` | 插件 `ruleType` | 插件 `format` | 插件 `contentType` | 成功 200 既有头（节选） |
| --- | --- | --- | --- | --- | --- |
| `/rules/proxy/<slug>`（`config.format=text`） | `proxy` | `proxy` | `proxy-list` | `text/plain` | `X-SubDeck-Mode`、`X-SubDeck-Rule-Type`、`X-SubDeck-Rules`、`X-SubDeck-Skipped` |
| `/rules/proxy/<slug>`（`config.format=yaml`） | `proxy` | `proxy` | `proxy-list` | `text/yaml` | 同上 |
| `/rules/proxy/<slug>.sing-box.json` | `proxy` | `proxy` | `proxy-sing-box` | `application/json` | `X-SubDeck-Mode`、`X-SubDeck-Format`、`X-SubDeck-Converted`、`X-SubDeck-Skipped` |
| `/rules/proxy/<slug>.adguard.txt` | `proxy` | `proxy` | `proxy-adguard` | `text/plain` | 同上（含 `?strategy=` 变体） |
| `/rules/replacerule/<slug>` | `replace` | `replacerule` | `replacerule-legado` | `application/json` | `X-SubDeck-Mode`、`X-SubDeck-Rule-Type`、`X-SubDeck-Rules`、`X-SubDeck-Skipped` |
| `/rules/tocrule/<slug>` | `toc` | `tocrule` | `tocrule-legado` | `application/json` | 同上 |

执行位置：仅上述公开 GET/HEAD 在通过启用/到期/访问密钥校验并生成正文之后、响应发送与 ETag/304/Content-Length 计算之前执行一次；错误响应、管理端预览/下载/版本、`/profile/<slug>/rule/<key>`、订阅/TVBox/书源/文件/AI/MCP/状态页一律不执行。无插件、停用、自动停用、未绑定本聚合或绑定其他聚合时，不启动子进程，响应与未安装插件时逐字节一致。

ETag/304/HEAD：ETag 始终是最终正文的强哈希；`If-None-Match` 先执行插件再比较（304 不跳过执行、结果不缓存）；HEAD 与 GET 同 ETag/Content-Length 且无正文。转换成功且正文变化时移除本次响应实际存在的 `X-SubDeck-Rules`、`X-SubDeck-Skipped`、`X-SubDeck-Converted`，保留 `X-SubDeck-Mode`、`X-SubDeck-Rule-Type`、`X-SubDeck-Format`、`Last-Modified`、ETag、`Cache-Control: no-cache`、CORS/安全头，不补造缺失头、不新增插件/错误头；输出与原文相同或失败时保留全部原头。

## 3. 官方示例插件与打包

官方示例由后端内置并通过 `GET /api/v1/plugins/examples/official` 提供（`{data:{manifest, source}}`），与设置 → 插件的「安装官方示例」同源；仍必须勾选风险确认、走完整校验与审计，初始停用、无绑定。

manifest：`id=rules-append-example`、`name=规则追加示例`、`version=1.0.0`、`apiVersion=1`、`entry=index.mjs`、`description=仅处理纯文本代理规则输出（proxy-list + text/plain），其他格式原样返回。`、`hook=rules.output.transform`。

行为：仅 `format === "proxy-list" && contentType === "text/plain"` 时在内容末尾追加两条固定示例规则（`DOMAIN-SUFFIX,ads.example.com,REJECT`、`DOMAIN-SUFFIX,track.example.com,REJECT`），幂等且保证以换行结尾；YAML（`proxy-list` + `text/yaml`）、sing-box（`proxy-sing-box`）、AdGuard（`proxy-adguard`，即使 `contentType` 也是 `text/plain`）、Legado 净化/目录（`replacerule-legado`、`tocrule-legado`）一律原样返回、不追加。

完整示例源码（可直接保存为 `source` 并写入 `{manifest, source, acknowledgeRisk: true}` 的 JSON 包；或用 `GET /api/v1/plugins/examples/official` 获取同源包）：

```js
export default function transform(input) {
  if (input.format !== 'proxy-list' || input.contentType !== 'text/plain') {
    return input.content;
  }
  const rules = [
    'DOMAIN-SUFFIX,ads.example.com,REJECT',
    'DOMAIN-SUFFIX,track.example.com,REJECT',
  ];
  let base = String(input.content ?? '');
  if (base.length > 0 && !base.endsWith('\n')) base += '\n';
  const existing = new Set(base.split('\n').map((line) => line.trim()));
  const additions = rules.filter((rule) => !existing.has(rule));
  if (additions.length === 0) return base;
  return base + additions.join('\n') + '\n';
}
```

打包只需把上述 `manifest` 与 `source` 组合成一个 JSON：

```json
{
  "manifest": {
    "id": "rules-append-example",
    "name": "规则追加示例",
    "version": "1.0.0",
    "apiVersion": 1,
    "entry": "index.mjs",
    "description": "仅处理纯文本代理规则输出（proxy-list + text/plain），其他格式原样返回。",
    "hook": "rules.output.transform"
  },
  "source": "…上方的完整 ESM 源码文本…"
}
```

## 4. 隔离执行、上限与 IPC

- 每次执行使用独立 Node 子进程并启用权限模型（`--permission`）；不授予网络、写文件、子进程、worker、addons、ffi、inspector 权限；禁止 `NODE_OPTIONS` 等注入。
- 文件读取仅授予宿主固定 runner 文件与本次执行物化的单个插件文件（精确文件，不授权目录）；插件源码文件为固定文件名、随机临时目录、0600，执行后清理；不写入数据目录，不纳入备份。
- 工作目录为每次执行独立创建的空临时目录；环境变量为固定最小白名单（仅 `TZ=UTC`），不继承宿主环境；stdout/stderr 有界丢弃，不进入响应、日志或审计。
- 加载插件源码前以不可配置、不可写方式禁用 `process.kill`、`process._kill`、`process._debugProcess` 与 `process._debugEnd`（错误信息固定且不含内部细节），插件不能向宿主或其他进程发送信号，也不能通过调试控制入口对宿主或其他进程启用/关闭 inspector；`node:inspector` 的 `open()` 与 `process.binding`/`_linkedBinding` 由权限模型拒绝。仅保留子进程自身退出/崩溃路径（映射为安全类别）。
- 父子仅通过受控管道传递固定 JSON 请求与响应，带每次执行随机 nonce 防伪造；输出按 UTF-8 字节硬上限接收（超限立即终止），非字符串/孤立代理项/非法 UTF-8/额外字节/畸形协议一律安全失败。
- 资源上限：单次墙钟超时 2 秒（含启动与 IPC）；堆上限 64 MiB；父进程监控子进程 RSS 超过 256 MiB 强制终止；输出 4 MiB（UTF-8 字节）；公开输入 4 MiB（超限不启动子进程）；试运行输入 256 KiB；并发全局 4、单插件 2，繁忙不排队直接跳过。
- 超时/崩溃/超限/关闭均终止整个进程组并回收，不留孤儿或僵尸；应用关闭时终止全部在途插件子进程；启动和重启不执行插件。

## 5. 失败、自动停用与日志

失败类别（API/审计/日志/UI 共用的安全枚举）：`timeout`、`crash`、`invalid_output`、`output_too_large`、`input_too_large`、`busy`、`runner_error`。内存/信号类限制映射为 `crash`；运行器/协议异常映射为 `runner_error`；非法/非字符串/孤立代理项输出为 `invalid_output`。

- 公开链接固定 fail-open 原文 200（原状态码/原头/原 ETag），不返回 5xx、不泄漏插件异常文本/堆栈/源码/内部路径，不新增响应头，不缓存失败结果。
- 公开失败（`busy`、应用关闭时的在途取消与试运行除外）计入 10 分钟滑动窗口；窗口内连续 3 次失败原子自动停用：`enabled=false`、`autoDisabled=true`、`lastError={category, at}`，写一条 `plugin.auto_disable` 审计并继续 fail-open。成功执行、管理员启用、更新清零计数与最近错误；停用保留绑定与最近错误；卸载清理状态。
- `busy` 不计失败、不更新最近错误、不触发熔断；试运行不改启用/绑定/失败计数/最近错误/自动停用。
- 失败日志按「插件 + 类别」最多 1 条/60 秒限频，字段仅插件 id、版本、类别、耗时；不记录正文、源码、输出、slug、请求头或凭据。连续失败窗口与日志限频状态只在内存，重启清零；已持久化的 `enabled`/`autoDisabled`/`lastError` 重启保留。

## 6. 管理 API 与权限摘要

10 个操作（完整路径/方法/字段/错误码/示例见 [`api-reference.md`](api-reference.md)，规范源为 OpenAPI 契约）：

- `GET /api/v1/plugins`（列表，按 id 升序，不含源码/绑定明细）
- `GET /api/v1/plugins/examples/official`（官方示例包）
- `POST /api/v1/plugins`（安装，需 `acknowledgeRisk: true`，201 + `Location`）
- `GET /api/v1/plugins/:id`（详情，含只读 `source` 与绑定列表）
- `PUT /api/v1/plugins/:id`（更新，自动停用、保留绑定，需风险确认）
- `PUT /api/v1/plugins/:id/bindings`（整体替换绑定，≤100）
- `POST /api/v1/plugins/:id/actions/enable`（启用，需风险确认且至少 1 个绑定）
- `POST /api/v1/plugins/:id/actions/disable`（停用，保留绑定与最近错误）
- `DELETE /api/v1/plugins/:id`（卸载，204）
- `POST /api/v1/plugins/:id/actions/test`（试运行，不改变状态）

试运行只接收 `{content, contentType?, format?}`（额外键含 `ruleType` 拒绝 422），`ruleType` 由 `format` 推导；`proxy-list` 允许 `text/plain|text/yaml`（默认 `text/plain`），其余格式只允许对应 MIME；输入 ≤ 256 KiB（超限 413）；成功/失败均写 `plugin.test` 审计（不含 content/output）。试运行不写公开访问日志、不改变公开输出。

全部 `/api/v1/plugins*` 仅管理员 Cookie 会话 + 全局 CSRF；所有 PAT（只读/读写）一律 403 并写 `pat.write_denied`（`reason=cookie_only`）。安装/更新/试运行限流 10 次/60 秒/IP；绑定/启用/停用/卸载 30 次/60 秒/IP；GET 不额外限流。所有响应 `Cache-Control: no-store`。8 个审计动作（`plugin.install`、`plugin.update`、`plugin.bindings_update`、`plugin.enable`、`plugin.disable`、`plugin.auto_disable`、`plugin.uninstall`、`plugin.test`）只写白名单字段，不含源码/正文/输出/凭据/路径。

## 7. 存储、备份与回滚

- 插件 manifest、源码、状态（`enabled`/`autoDisabled`/`lastError`）与绑定全部存 SQLite（迁移 `010` 新增 `plugins` 与 `plugin_aggregate_bindings` 表；绑定 `aggregate_id` 唯一并对聚合/插件级联删除）。不新增数据目录插件目录或持久文件。
- 备份归档条目不变（`subdeck.db`、`secret.key`、`manifest.json`、`SHA256SUMS`），插件随数据库自动备份与恢复；恢复旧备份（无插件表）后启动自动应用迁移 `010` 得到空插件，公开输出回原文。
- 回滚说明：旧版本代码遇到已应用的迁移 `010` 会 `MIGRATION_FILE_MISSING` 启动失败，不能只换旧镜像或原地降级；回滚必须「代码回退 + 恢复发布前成对 DB 与 `secret.key` 备份」。
- 安全提示：插件源码以明文保存在数据库并进入备份文件，切勿在插件源码、名称或描述中写入密钥、令牌或个人信息；只安装可信来源的包。

## 8. 安全边界与已知限制

- 单管理员信任模型：管理员可安装任意单文件 ESM 源码（需显式确认风险）；没有签名、来源校验或供应链审核。
- 隔离是 Node 权限模型 + 独立子进程 + 最小授权/环境/工作目录 + 受限 IPC 的纵深防御，**不是内核级隔离或强沙箱**；插件与主进程使用同一 OS 用户运行，不能承诺绝对无法逃逸。
- 同 OS 用户下仍存在非信号类进程交互能力（例如通过 `node:os` 的 `os.setPriority` 调整含父进程在内的同用户进程调度优先级），不属于信号投递或 inspector 控制，未禁用；这是纵深防御而非内核级隔离的已知边界。
- 插件不能访问网络、写入文件、读取数据库/密钥/环境变量/仓库/其他插件、启动子进程/worker、加载 addon/ffi、启用 inspector 或向宿主/其他进程发送信号（由权限模型、环境隔离与 runner 预先禁用 `process.kill`/`process._kill`/`process._debugProcess`/`process._debugEnd` 保证，并经攻击性测试验证）；主进程事件循环与 `/health` 不受插件阻塞。
- 失败固定 fail-open 原文，不提供 fail-closed 开关；自动停用需管理员重新确认风险后启用。
- AI 助手与内置 MCP 不注册任何插件管理/试运行工具（见 [`ai-assistant-mcp.md`](ai-assistant-mcp.md) 的豁免说明）；插件管理只在「设置 → 插件」通过管理员 Cookie 会话操作。
- 不支持插件自定义配置/参数、多插件串联作用于同一聚合、插件结果缓存、全局总开关或事件钩子；L1 不调用 L2、L2 不调用 L1，L2 受控插件宿主与插件管理见 [`plugin-host.md`](plugin-host.md)。
