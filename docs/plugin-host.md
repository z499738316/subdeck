---
status: current
owner: dev
updated: 2026-12-19
canonical_for: ["plugin-host"]
supersedes: []
---

# 插件宿主与插件管理（L2 受控业务插件平台）

L2 为管理员提供受控业务插件宿主与插件管理：从公开 Git 仓库（GitHub / Gitee）或上传的 zip / tar 包安装插件，逐项确认清单、权限与风险；插件以独立 Node 子进程运行在 Subdeck 现有容器内，由 Node 权限模型与宿主白名单 IPC 约束；配置密钥加密保存在主库；数据、日志、升级快照隔离存储；插件页面嵌入 Subdeck 内容框。4.26.0 起 L1 受限转换插件已移除，本宿主为唯一插件系统。

## 1. 范围与边界

- **不做**：插件市场/商店/评分/排行/推荐安装/远程一键安装第三方市场插件；运行时 `npm install` 或每次启动临时安装；多租户、复杂 RBAC、任意事件全量钩子、任意 React 组件注入；原生 addon/FFI、生命周期脚本；插件自带第二套壳层。
- 最多安装 50 个 L2 插件。仓库不预装任何 L2 插件，初始列表为空。
- 插件代码与依赖只在安装/升级阶段一次性安装，启动/重启/健康检查/回滚/配置 live 通知不执行 npm。
- 隔离是 Node 权限模型 + 独立子进程 + 最小环境 + 受控 IPC 的纵深防御，**不是内核级隔离或强沙箱**；插件与宿主使用同一 OS 用户运行，不能承诺绝对无法逃逸。

## 2. Manifest 与插件包

- `plugin.json` 位于包根或唯一顶层目录，≤64 KiB；未知字段、控制字符、非法值返回 422 `manifest_invalid`。
- 必填：`apiVersion`（固定 `"host.v1"`）、`id`（`^[a-z][a-z0-9-]{0,38}[a-z0-9]$`，安装后不可变）、`name`（1–60 纯文本）、`version`（`x.y.z`）、`type`（`connector` | `ai-adapter` | `utility`）、`entry`（插件根内 `.js`/`.mjs`，禁止 `..`/绝对路径）、`compatibility`（`{subdeck}`，支持精确版本或空格连接的 `>= > <= < =`，必须匹配当前 Subdeck）。
- 可选：`description`（≤200）、`ui`（`{entry}` 为 `ui/` 下 `.html` 相对路径）、`menu`（`{label, icon?, path?}`；无 `ui` 拒绝；`path` 只能为 `/plugins/<id>`）、`dataVersion`（≥1，默认 1，升级不得降低）、`configSchema`（≤50 项）、`configReload`（`restart` 默认 | `live`）。
- `permissions`：`network`（精确主机、`*.` 后缀通配或 `*`，可带 `:port`；禁止路径/凭据）、`allowPrivateNetwork`（布尔，默认 false；为 true 时 `network` 不得为空）、`publicHttp`（布尔，默认 false；显式声明后才可经 `/plugin-http/<id>/*` 对外提供 HTTP 路由；旧 manifest 无该字段按 false 兼容且不重确认；权限摘要展示「公共 HTTP 路由」（短标签「公共路由」、warn、detail「允许通过 /plugin-http/<id>/* 对外提供 HTTP 接口，请确认插件自管鉴权」），风险提示「包含公共 HTTP 路由权限，插件将对外暴露 /plugin-http/<id>/*，请确认插件自管认证与限流。」，分类 `public_http`；升级 false→true 触发 `confirmation_required` 并写 `plugin_host.permission_confirm`，自动更新在 `publicHttpAdded` 时阻断；`HOST_API_TOKENS` 仍为 11 个）、`hostApi` 仅允许 11 个 token：`config.read`、`storage.kv`、`http.request`、`subscriptions.read`、`subscriptions.write`、`subscriptions.content.write`、`aggregates.read`、`aggregates.write`、`resources.read`、`notifications.emit`、`log.write`。缺省无权限。仅含旧 10 个 token 的已安装 manifest 仍通过校验/加载/启动，无需重新确认；升级 manifest 新增 `subscriptions.content.write` 时沿用既有 `confirmation_required` 权限差异确认（`hostApiAdded` 包含该 token），确认写 `plugin_host.permission_confirm`。`subscriptions.content.write` 在权限摘要/确认页中独立展示为「写入代理订阅内容与来源」（短标签「订阅内容」）并标记 warn，风险提示包含「可修改公开订阅输出，请确认插件可信」；`subscriptions.write` 展示为「写入代理订阅元数据」（与 `subscriptions.read` 并存显示「代理订阅读写（元数据）」）。
- `configSchema` 字段：`key`（`^[a-zA-Z][a-zA-Z0-9_]{0,63}$`）、`label`、`type`（`string|password|url|number|boolean|select|list`）、`required?`、`default?`（`password` 不允许默认值，manifest 直接 422 拒绝）、`placeholder?`、`help?`（≤200）、`pattern?`（RE2JS 线性引擎 + 安全结构子集正则，≤200）、`min?`/`max?`、`options?`（select 必填）。`password` 是唯一加密/掩码类型，永不回显。
- `pattern` 安全策略（`re2js` 线性引擎 + 薄结构子集，无下近似）：manifest/config 校验先做结构检查再编译执行；执行引擎固定为 `re2js`（RE2 线性时间，无回溯，编译缓存上限 64），不使用 JS `RegExp` 执行。仅允许字面量、**正字符类** `[...]`（不使用 `^` 取反）、简写 `\d`/`\w`/`\s`（按 `re2js`/RE2 语义）、白名单转义（`\.` 等元字符与 `\n` `\r` `\t` `\f`）、未量化的 `.`（执行按 RE2JS 默认语义；结构重叠判断使用排除 LF/CR/LS/PS 的精确集合）与顶层锚点 `^`/`$`；原子可加一个简单量词（`?`/`*`/`+`/`{n}`/`{n,}`/`{n,m}`，上界 200）；任一变长量词后只能是结尾、锚点或字符集**精确不相交**的固定宽度原子。**直接拒绝** `\D`/`\W`/`\S`、任何取反字符类 `[^...]`、空或非法字符类（含空范围/反向范围/简写与范围连写）、未知转义（`\p`/`\u`/`\x`/`\b`/反向引用等）、任何分组 `(...)`、`|` 分支、环视/命名组、嵌套/叠加/惰性量词；限制长度 ≤200、输入 ≤1000、token ≤128、变长量词 ≤10、量词上界 ≤200；任何未知构造 fail-closed 拒绝，manifest 与 `configPatternMatches` 执行前都重新校验结构子集与输入上限。
- 内置菜单图标（12 个，未知/缺失回退 `puzzle`）：`puzzle`、`server`、`terminal`、`database`、`cloud`、`shield`、`link`、`bell`、`globe`、`activity`、`plug`、`settings`。
- 来源：
  - Git：仅 `https://github.com/<owner>/<repo>` 或 `https://gitee.com/<owner>/<repo>` 公开仓库；支持仓库内路径、分支/Tag/Commit；禁止凭据/查询串/私网/本地地址/越界重定向（重定向 ≤3 跳、逐跳同平台校验且拒绝非 443 端口）。记录 `repoUrl + path + ref + commit`；预览与安装/升级分别以 `resolvedCommit` 做完整性锚点；仓库缺少 `plugin.json` 返回 `manifest_invalid`。
  - 上传：zip（仅 store/deflate，拒绝加密/其他方法/zip64/结构异常/额外尾部数据/非法 UTF-8/非普通文件类型）与 `.tar`/`.tar.gz`/`.tgz`；压缩包 ≤20 MiB；解压后（不含依赖）≤100 MiB、总条目（普通文件与目录条目合计）≤2000；`npm ci` 后版本目录 ≤300 MiB、≤20000 文件；拒绝符号链接/硬链接/设备/FIFO/`..`/绝对路径/重复路径/非法 UTF-8。tar 由 `tar` Parser 流式解析并辅以 `Header` 轻量头扫描：安全跳过标准 PAX 全局头（`g` / `pax_global_header`，GitHub 归档通用；校验校验和/记录长度/UTF-8/无控制字符、仅允许 `comment`/`hdrcharset`/时间与属主等安全键，限制 16 KiB、32 条、4 个，仅忽略不应用覆盖，`path`/`linkpath` 等键拒绝），仍拒绝 PAX 扩展头 `x`、GNU 扩展头（含 GNU longname/linkpath）与所有链接/设备/FIFO/穿越/重复/超限/尾部数据；zip 由 `yauzl` 流式解析（lazy entries），校验本地头与中央目录一致、声明/实际体积上限与 CRC（Node 内置 `node:zlib` `crc32`），失败统一 `invalid_package` 并清理临时目录。
  - 预览无副作用；安装/升级必须携带预览返回的 `expectedCommit` 或 `expectedSha256`，不一致要求重新预览。
- 依赖：若 `package.json` 声明生产依赖，`package-lock.json` 必需；仅在安装/升级阶段执行一次 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`，registry 只来自宿主配置（默认 npm 官方源，可由部署环境覆盖），递归校验 lockfile 所有层级的 `packages` 与 `dependencies`（含 v1 嵌套树与 v1 顶层键名；限制深度 32/节点 10000，拒绝 `file:`/`link:`/`git`/`workspace:`/`remote`/`alias` 等非 version/range/tag 依赖与 `bundled`/非受控 tarball/缺 integrity/畸形或未知算法 integrity/未知 lockfileVersion），integrity 由 `ssri` 校验、名称与 spec 由 `npm-package-arg` 校验；拒绝包内任意层级 `.npmrc` 与 `package.json` 的 `workspaces`/`overrides`，npm 用户级/全局配置分别指向两个独立空文件并隔离 HOME/cache/tmp，超时 120 秒；记录 lockfile SHA-256；失败清理临时目录且不切换版本。零依赖包不执行 npm。
- 版本落盘：`plugins/<id>/versions/<ver>/`；临时目录 `.tmp-<随机>` 完成下载/解压/校验/依赖/入口校验后才切换；当前版本由元数据记录（无 `current` 符号链接）；保留当前与上一成功版本（最多 2 个）。

## 3. 生命周期与资源限额

- 状态：`stopped`、`starting`、`running`、`stopping`、`error`、`updating`；派生徽标「可升级」「需配置」；`enabled` 仅控制菜单/页面/插件 API 可用性，禁用先优雅停止，开启不自动启动（安装并启动会启用并启动）。
- 安装后启用并尝试启动；启动/健康失败保留为已安装异常并给出安全摘要与日志入口；缺必填配置时返回需配置、不启用不启动。
- 启动超时 10 秒；健康检查 30 秒周期/3 秒超时，连续 2 次失败转 `error`（`health_failed`）；停止宽限 5 秒后强制回收进程组；堆上限 128 MiB、RSS 256 MiB；IPC 并发 8、单次负载默认 ≤1 MiB；`subscriptions.create`/`subscriptions.update` 方法级负载上限为 12 MiB（覆盖 4 MiB UTF-8 内容及其最坏 JSON 转义膨胀与 1 MiB `process` 上限，其余宿主 API 仍为 1 MiB），大型订阅写请求同时在途最多 2 个（插件进程与宿主分发两侧，超限 `rate_limited`）；宿主 API 调用 10 秒（`http.request` 最长 30 秒、`subscriptions.create`/`update`/`delete`/`triggerSync` 30 秒且覆盖引擎客户端 20 秒超时、插件页面 API 转发 30 秒）；日志单条 8 KiB、速率 2 MiB/分钟/插件；自动重启默认关、开启后 10 分钟内最多 1 次，手动启动重置。
- 宿主关闭时并行停止全部插件，在既有关闭预算内回收，无孤儿/僵尸进程；宿主重启仅自动恢复此前处于运行中的已启用插件（最多 3 个并发、不阻塞启动），缺失版本目录置 `version_missing` 异常且不自动运行。

## 4. 隔离模型

- 子进程以 `--permission` 启动（`--max-old-space-size=128`），仅授予：读宿主 runner、当前版本代码目录（只读，含依赖）、自身 `plugins-data/<id>/`；写仅 `plugins-data/<id>/`。不授予网络、子进程、worker、addons、FFI、inspector、WASI；权限模型不可用时 fail closed。
- 环境变量仅 `PLUGIN_ID`、`PLUGIN_VERSION`、`PLUGIN_DATA_DIR`、`PLUGIN_API_VERSION=host.v1`；不继承宿主环境、代理、`NODE_OPTIONS`；工作目录为插件数据目录；argv/execArgv 不含插件可控值。
- 加载插件源码前以不可写/不可配置方式禁用 `process.kill`、`process._kill`、`process._debugProcess`、`process._debugEnd`、`process.send` 与底层 `process._send`；`process.channel` 属性锁定为只读且底层 channel handle 符号被隐藏（保留内部消息接收但无写能力）；插件不能向宿主或其他进程发信号，也不能直接绕过宿主协议注入消息。
- 持久 IPC 使用独立 Node IPC 通道与严格消息协议（长度上限、请求 id、并发/超时、拒绝原型污染键与未知消息）；宿主按进程实例绑定插件身份，不信任消息体中的插件 id/版本。
- 已知边界：Node 权限模型是同 OS 用户子进程的纵深防御；同用户非信号能力（如 `os.setPriority`）未阻断；插件可写自身数据目录，宿主对自身写入（KV/日志/快照/备份）使用 `O_NOFOLLOW`/lstat/原子 rename 防符号链接替换，但接受插件可篡改自身数据目录内文件的边界。

## 5. 插件入口与 `host.v1.*` 宿主 API

入口 ESM 模块命名导出：`activate(host)`（必填）、`deactivate()`、`migrate(host,{from,to})`（`dataVersion` 提升时必需）、`handleApi(request)`、`configChanged(host)`（`configReload: live`）。`host` 是唯一宿主交互面（白名单 IPC），未列方法不可用。

| 方法 | 权限 | 说明 |
| --- | --- | --- |
| `config.get()` | `config.read` | 返回本插件解密配置对象；工具日志/审计不记录值 |
| `storage.kv.get/set/delete/list(prefix?)` | `storage.kv` | 插件命名空间 KV；键 `^[a-zA-Z0-9._:-]{1,128}$`；值 JSON ≤64 KiB；≤1000 键、总量 ≤1 MiB；原子写、随备份 |
| `http.request(req)` | `http.request` + `network` | 见 §6 |
| `subscriptions.list()` / `subscriptions.get(id)` | `subscriptions.read` | 真实 Sub-Store 代理订阅安全投影（15 字段白名单）；`list` 仅接受空参数、`get` 仅接受 `id`；引擎不可用固定 `engine_unavailable` |
| `subscriptions.create(input)` | `subscriptions.write` +（含内容/来源字段时）`subscriptions.content.write` | 创建真实代理订阅（元数据 + 来源/内容白名单字段）；重名 `already_exists`；默认启用，不创建访问密钥/公开链接/隐藏链接/聚合 |
| `subscriptions.update(id, input, expectedRevision)` | 元数据字段需 `subscriptions.write`；内容/来源字段需 `subscriptions.content.write`；混合需两者 | 字段级权限、名称不可变、CAS（字符串 `expectedRevision`）；同值幂等；`enabled` 仅本地启停 |
| `subscriptions.delete(id, expectedRevision)` | `subscriptions.write` | 引擎优先删除后本地联动清理；删除 404 视为已删；隐藏集合清理失败返回 `warnings:['engine_sync_pending']` |
| `subscriptions.triggerSync(id)` | `subscriptions.write` | 校验真实订阅存在并清理引用聚合（含隐藏链接）内容快照；不主动抓取远程 URL；返回 `{ok:true,id,synced:true}` |
| `aggregates.list/get/update` | `aggregates.read` / `aggregates.write` | 安全投影（id/name/kind/enabled/revision/updatedAt）；update 需 revision CAS |
| `resources.list(filter?)/get` | `resources.read` | 只读投影（id/name/kind/ruleType/format/enabled/revision/updatedAt），不含内容/凭据 |
| `notifications.emit({title,message,level?})` | `notifications.emit` | `title`≤100、`message`≤2000、`level` `info|warn|error`；由宿主渠道分发，不暴露渠道凭据；30 次/分钟/插件 |
| `log.write({level,message,meta?})` | `log.write` | `message`≤8 KiB、`meta`≤4 KiB；脱敏后写插件日志；600 次/分钟 |

- 限流：读 600 次/分钟/插件；写 60 次/分钟；`http.request` 120 次/分钟且并发 ≤8；`notifications.emit` 30 次/分钟；`log.write` 600 次/分钟；超限返回 `rate_limited`。
- 方法名与未知方法：IPC 与宿主均校验方法名 `^[a-z][A-Za-z0-9.]{0,63}$`（保留 `subscriptions.triggerSync` 等 camelCase 白名单方法）；未知/非法方法不接受为方法维度审计键，统一使用固定标签 `unknown` 并按插件总量限频 60 次/分钟，拒绝审计 60 秒节流且节流表有上限/过期清理。
- **代理订阅模型（host.v1 `subscriptions.*`）**：只作用于真实 Sub-Store 代理订阅（`DATA_DIR/substore`，经注入的订阅服务/仓库/引擎客户端/共享输入校验/内容变更与隐藏链接逻辑），不读取、创建、修改或删除 `aggregates kind='substore'` 订阅聚合条目；仅在删除/刷新/内容变化时按既有联动清理引用该订阅的聚合内容快照（含隐藏链接）。旧聚合数字 ID 不再接受，旧 `subscriptions.*` 聚合语义已移除（不保留双语义兼容）。稳定 ID 沿用 `subscriptionIdForName(name)`（`sub_` + 43 位 base64url）；名称创建后不可变；ID 在请求内对照当前引擎名称解析，格式非法 `invalid_params`，未知/非当前名称 `not_found`。
  - 读取投影字段严格为：`id`、`name`、`displayName`、`remark`、`tag`、`enabled`、`source`（`local|remote`）、`mergeSources`（`''|localFirst|remoteFirst`）、`host`（仅首个非空远程 URL 行的小写主机名，无端口/路径/查询/账号密码；本地或空为 `''`）、`urlCount`、`processCount`、`noCache`、`noFlow`、`revision`、`updatedAt`（ISO 8601 UTC 或 `null`）；列表仅返回引擎中存在且不在待清理标记内的订阅并按名称 zh-CN 升序。**绝不返回/记录** `url`、`content`、`ua`、`subUserinfo`、`process` 正文、`accessToken`、`hasAccessToken`、`clearAccessToken`、`link`、`slug`、`publicPath`、节点内容、任何完整 URL/凭据/token、`kind`（旧聚合字段）。
  - 写入白名单与校验：创建必填 `name`（trim 1–128、不含 `/`、无控制字符）；元数据字段 `displayName`（≤200）、`remark`（≤2000，允许 `	

`）、`tag`（≤100×200，严格字符串数组、trim 非空、无控制字符）、`enabled`（严格布尔）；内容/来源字段 `source`（默认 `remote`）、`url`（≤65536 字符、换行归一 LF、单行 trim ≤2048、仅 http(s)、禁止账号密码、必须有主机名、沿用页面/net-guard 拒绝本机/内网/链路本地/CGNAT/组播/保留/云元数据/IP 内嵌形式、无 tab 等控制字符）、`content`（UTF-8 字节与字符数均 ≤4 MiB，允许 `	

`）、`ua`（≤2000）、`subUserinfo`（≤4000）、`noCache`/`noFlow`（严格布尔）、`mergeSources`（`''|localFirst|remoteFirst`）、`process`（数组 ≤200 项、可 JSON 序列化、相对 `process` 根嵌套深度 ≤12、序列化后 ≤1 MiB）。更新不接受 `name`（即使相同值也 `invalid_params`，字段错误 `input.name` 为「订阅名称不可变」）；未知字段（含 `accessToken`/`clearAccessToken`/`link`/`slug`/`kind`/`id`）一律 `invalid_params` 且不回显键名/输入值；创建与更新合并既有 raw 后均执行有效状态校验（合并来源/本地来源组合/远程必须有 URL/内容校验）。
  - `revision` 为不透明字符串（`rev_` + 43 位 base64url，字符集 `[A-Za-z0-9_-]`，≤64），由有效定义（`source`/`mergeSources`/`url`/`content`/`ua`/`subUserinfo`/`noCache`/`noFlow`/`process`/`displayName`/`remark`/`tag`）+ 本地 `enabled` + 本地对象代次哈希派生；同状态稳定，任一实际变化必变，访问密钥/隐藏链接/缓存/体检/公开 slug 变化不影响，删除后同名重建代次变化必得新 revision。`expectedRevision` 缺失/非字符串/格式非法 `invalid_params`；不一致 `revision_conflict`（409 固定文案「数据已被修改，请重试」）且无任何引擎/本地/缓存/审计成功副作用。`updatedAt` 由本地订阅记录维护（页面与插件成功写入的创建/更新/启停；外部直接改引擎不更新；无本地记录为 `null`；删除后移除）。本地元数据仅存 `app_meta`（按名称 SHA-256 哈希键，不存名称明文/内容/URL；计数器键保证重建代次不同），无新增 schema 迁移。
  - 同值更新幂等（不写引擎、不清缓存、不推进 revision/updatedAt）；`enabled` 变更只改本地状态不写引擎定义；混合 `enabled` 与定义字段时引擎写成功后在同一事务落地本地状态/元数据，任一步失败不返回成功且不留半写元数据。
  - 内容/来源字段实际变化（沿用 `source`/`mergeSources`/归一化 `url`/`content`/`ua`/`subUserinfo`/`noCache`/`noFlow`/`process` 内容指纹）清空引用该订阅的 `substore` 聚合（含隐藏链接聚合）全部内容快照，下一次公开请求重新生成并刷新 ETag；仅元数据/启停/同值或仅访问密钥变化不清快照；单聚合清理失败 best-effort 仅 warn（只含聚合 id 与固定错误摘要，不含正文/URL/节点/签名）且写操作仍成功；`triggerSync` 无条件清引用快照（含隐藏链接）并执行既有待清理对账，不改变定义/revision/updatedAt/启停/访问密钥，不主动访问远程 URL。删除在 CAS 通过后先删引擎条目（404 视为已删），再事务清理本地状态/访问密钥/体检/隐藏链接与引擎隐藏集合（失败保留待清理并返回 `warnings:['engine_sync_pending']`）/引用聚合快照（含多成员隐藏聚合）/profile 引用/本地元数据；引擎删除失败（非 404）返回 `engine_unavailable` 且本地不变；重复删除 `not_found`。
  - 错误契约：`invalid_params`（422）、`permission_denied`（403）、`rate_limited`（429）、`revision_conflict`（409）、`already_exists`（409，固定文案「订阅名称已存在」）、`engine_unavailable`（503，固定文案「订阅引擎不可用」）、`not_found`（404）、`internal`（500）。引擎不可配置/不可达/网络/超时/5xx/响应格式异常 → `engine_unavailable`；更新目标缺失或引擎 404 → `not_found`；引擎 409 → `revision_conflict`；引擎 400/422/413 → `invalid_params`；错误只含固定安全文案/安全字段错误，不回显引擎正文/输入值/URL/UA/process/token/堆栈/路径/SQL。`subscriptions.create/update/delete/triggerSync` 宿主调用总预算 30 秒（含待清理对账与隐藏集合清理，覆盖引擎客户端 20 秒单次超时）；`list/get` 读调用总预算 10 秒（先于 IPC 11 秒定时器）；任一步超时/超预算立即返回固定 `engine_unavailable` 并审计失败，不返回成功、不继续后续引擎调用或副作用、不迟到写成功审计；IPC 订阅方法超时同样映射 `engine_unavailable`。宿主错误经 IPC 只透传白名单安全类别、固定文案与安全 `fieldErrors`（白名单 path/message，过滤控制字符与 URL，不回声输入值）。
  - 权限/限流/审计：字段级权限必须为宿主权威校验且在引擎/本地访问前执行（缺 token 即使入参非法也优先 `permission_denied` 并写 `plugin_host.api_denied`）；读 600 次/分钟/插件（`list`+`get` 共享桶）、写 60 次/分钟/插件（`create`/`update`/`delete`/`triggerSync` 共享桶），超限 `rate_limited` + `api_denied` 且无副作用。`plugin_host.api_write` 仅允许 `pluginId`/`version`/`method`/`capability`（内容/来源写为 `subscriptions.content.write`，其余为 `subscriptions.write`）/`targetType:'subscription'`/`targetId`（`sub_...` ID；创建成功记录新 ID，失败无 ID 省略）/`revision`（成功为结果 revision；冲突失败记录已校验安全的 `expectedRevision`；其余失败省略）/`result`/`errorCategory`；不记录订阅名/显示名/备注/host/URL/内容/UA/process/token；审计写入失败不影响业务响应（仅安全告警）；`plugin_host.*` 共 20 个动作（含 `plugin_host.http_request`、`plugin_host.http_stream`，均 60 秒节流）。
- 未声明权限/未知方法/越界参数返回安全错误（仅透传白名单领域错误类别与固定文案，原生异常统一 `internal` 不暴露宿主路径/SQL）；未授权与网络拒绝写 `plugin_host.api_denied`（按插件+方法限频 1 条/60 秒，detail 仅 pluginId/version/method/reason/result）；所有写操作（含 `log.write`）写 `plugin_host.api_write`（detail 仅 pluginId/version/method/capability/targetType/targetId/revision/result/errorCategory，不含内容/敏感值）。

## 6. 受控出站 `http.request`

- 仅当 `hostApi` 含 `http.request` 且目标匹配 `network` 白名单时允许（精确主机、`*.` 后缀通配、`*`，可带 `:port`；大小写归一）。
- 默认仅 HTTPS；`http` 仅当 `allowPrivateNetwork=true` 且目标为私网。地址解析/规范化/分类统一由 `ipaddr.js` 完成（薄策略层保留严格规范 IPv4 前置校验、拒绝 IPv6 zone 与遗留边界）；私网/回环/链路本地/未指定/组播/保留/CGNAT 地址默认拒绝，仅 `allowPrivateNetwork=true` 且 `network` 匹配时允许；IPv6 统一规范化后判定，覆盖 IPv4 映射、IPv4-translated 前缀、IPv4-compatible、NAT64、6to4、Teredo、ISATAP 与展开形式；NAT64 按 RFC 6052 精确提取 `64:ff9b::/96` 与 RFC 8215 `64:ff9b:1::/48`（含 `/48` 位布局）的内嵌 IPv4，其余 `64:ff9b::/32` 未知转换前缀 fail-closed（元数据判定始终拒绝，即使 `allowPrivateNetwork=true`）；非全局单播前缀及已知特殊用途段（6to4/Teredo/IETF 协议分配/文档/基准/ORCHID 等）fail-closed 视为内网拒绝。云元数据地址（IPv4 链路本地元数据整段与常见元数据字面量、IPv6 元数据地址及其上述所有内嵌 IPv4 形式）统一解析后**始终拒绝**，不受 `allowPrivateNetwork` 影响。
- 每次请求与每次重定向（最多 3 次）都重新解析 DNS 并校验协议/主机/端口/私网与白名单；连接固定已校验 IP；禁止 HTTPS → HTTP 降级；跨主机重定向剥离 `Authorization`/`Cookie`/`Proxy-Authorization` 等敏感头。仅 `301/302/303/307/308` 视为重定向；`304`（空响应体）与 `300/305/306` 等按普通响应返回，不要求 `Location`。
- 超时默认 10 秒、最大 30 秒；响应体上限 5 MiB；请求体 ≤1 MiB；仅 POST/PUT/PATCH/DELETE/GET/HEAD；返回受限响应头与正文；请求/响应正文、query、凭据不写日志/审计。

## 7. 配置、页面与短期 token

- 配置：`GET /api/v1/extensions/plugins/:id/config` 返回 `{schema, values(非密码), secrets:{key:{isSet}}, configReload}`；`PUT` 体 `{values, restart?}`：未知键/校验失败 422 `fieldErrors`；密码字段省略=保留、`null`=清除、字符串=设置，永不回显；密码字段用 `secret.key` 的 AES-256-GCM 加密存 `host_plugin_configs.config_cipher`；配置保存按 `configReload` 提示立即生效/需要重启，`restart: true` 在启用时保存后重启；必填缺失派生 `needsConfig` 并拒绝启用/启动（422 `config_required`）。
- 侧栏「扩展」分组固定「插件管理」入口（`/plugins`），启用且有效 `menu`+`ui` 的插件菜单与原生一级菜单同样式、按当前显示名（`displayName || menu.label || name`）zh-CN 排序、同名按 id；`/plugins/<id>` 内容框内 iframe 加载 `/plugin-ui/<id>/<ui.entry>`，sandbox 严格为 `allow-scripts allow-forms allow-modals allow-downloads`（无 `allow-same-origin`/`allow-top-navigation`/`allow-popups`）。query 传 `theme`、`lang`、`pluginId`、`basePath`、`embedded=1` 与一次性握手 `nonce`（不是 token；token 不经 URL）。
- 自定义显示名：`PUT /api/v1/extensions/plugins/:id/display-name`（管理员 Cookie+CSRF，PAT 403，限流 30/60s/IP，写 `plugin_host.display_name_update`）设置宿主侧展示名（存 `host_plugins.display_name`，迁移 013 可空列；不写 manifest、不随插件包分发）；`null`/去首尾空白空串=清空恢复默认；去首尾空白后按 Unicode 码点计数 1–60、禁止换行/制表等控制字符（C0/DEL/C1）与零宽（U+200B–200D、U+FEFF）/双向控制（U+202A–202E、U+2066–U+2069）字符，不要求唯一，非法输入 422 字段错误；同值提交返回成功且不写审计；仅在值实际变化时写库与审计（detail 仅 pluginId/version/cleared/previousDisplayName/displayName/result）。显示名仅作展示（侧栏菜单名与排序、管理页卡片与各对话框标题、插件内容页标题/iframe title、面包屑末级、移动顶栏页名、窗口标题、卸载确认名；原始 manifest 名始终可从 `name` 读到），不参与路由、插件 id、`/plugin-ui`/`/plugin-api`/`/plugin-http` 路径、页面握手、权限判定与 manifest 校验；升级（含自动升级）、回滚、启停、重启、宿主重启保留，卸载清除、重装为默认名，随数据库备份/恢复；未设显示名时各处回落 manifest 名（侧栏为 `menu.label || name`），与既有行为一致。
- `/plugin-ui/<id>/*` 服务已启用且有 ui 插件当前版本下两个静态根：`ui/`（浏览器页面资源）与 `lib/`（前后端共享的同构纯逻辑模块；入口代码 `src/` 不经 HTTP 暴露）。URL 首段决定服务根（`/plugin-ui/<id>/ui/...`、`/plugin-ui/<id>/lib/...`），其余防护对两个根逐条一致：拒绝 `..`/编码穿越/隐藏文件/符号链接/目录列举/跨根路径（`ui/../lib` 类形态被 `..` 段拒绝）；realpath 包围边界是所选根目录本身（非版本目录）；根目录非目录、文件不存在、超限、lib 根不存在一律与未找到同响应（同一 404，不泄露内部状态）；单文件上限 20 MiB、`Content-Type` 对照表与缓存规则（页面/脚本/样式 `no-store`，其余 `no-cache`）与 ui/ 时期一致。响应带专用 `Content-Security-Policy: sandbox allow-scripts allow-forms allow-modals allow-downloads; ...` 与 `X-Frame-Options: SAMEORIGIN`（`frame-ancestors 'self'`），其他路径仍为 `DENY`/`frame-ancestors 'none'`；直接顶层打开同样处于 opaque origin。CSP 的七条 URL 类指令（`default-src`/`script-src`/`style-src`/`img-src`/`font-src`/`connect-src`/`form-action`）在 `'self'` 与既有来源之外追加按请求解析的对外 origin（与公开链接同一解析链：可信反代 `X-Forwarded-Proto/Host` 或直连 `Host`/TLS，单 scheme、不带路径；`public_base_url` 配置不参与 CSP），修复 WebKit（Safari 全家）下 `'self'` 不匹配 sandbox 不透明 origin 导致的插件页请求全拦；解析不出或 Host 非法时逐字回退仅含 `'self'` 的静态 CSP，且 CSP 无条件下发（缺 CSP 等于缺 sandbox）。CORS 与 `/plugin-api` 同口径：`Vary: Origin`，仅当请求带 `Origin: null`（沙箱 iframe）时反射 `Access-Control-Allow-Origin: null`，真实来源不放行、无凭据头——插件页面以 `<script type="module">` 加载 `ui/`/`lib/` 资源属 CORS 模式请求，缺该头会导致整页脚本不执行。责任划分：宿主按约定原样分发包内静态文件，不校验 `lib/` 内容；包内模块引用完整性（如 `ui/` 资源对 `../lib/` 的导入可解析）由插件包自行保证，安装/升级流程的包校验不覆盖静态资源间的引用关系。宿主回滚到不支持 `lib/` 的旧版本时，引用 `../lib/` 的插件页面会因资源 404 呈现空白/部分失效，其余功能不受影响；插件包应通过 `compatibility.subdeck` 声明所需宿主最低版本避免该组合。
- 宿主 ↔ iframe `postMessage` 协议（文档级握手 + 不经 URL 的会话密钥；宿主只接受 `event.source === iframe.contentWindow`、`event.origin === 'null'`（CSP sandbox opaque origin）且形状合法的消息）：每次打开/重试宿主生成新的 32 位十六进制握手 `nonce` 并通过 URL query 传入（不是访问令牌）。打开时的就绪预检（签发 token → 预检静态页 → 挂载 iframe）会经 `ui-token` 接口签发一个**不交付给 iframe** 的一次性短期 token（仍受 TTL 300 秒与 60/60s/IP 限流约束）；**插件脚本必须在页面 `load` 后发送首次 `subdeck:ready`（携带 URL `nonce`）**；宿主在文档未 load（DOM 解析阶段）时忽略所有插件消息（含 `ready`/`token-request`/`theme-request`），不完成握手、不交付 token（也不会因这些消息产生新的 `ui-token`）。首次有效 `ready` 后宿主生成一次性的**文档级会话密钥 `sessionKey`**（32 位十六进制，只经 `postMessage` 下发，不经 URL），通过 `subdeck:init` 的 `payload.sessionKey` 交付并同时发送 `subdeck:theme`；宿主**不在 `ready` 时交付 token**。后续 `subdeck:token-request`/`subdeck:theme-request` 必须同时携带匹配的 URL `nonce` 与文档级 `sessionKey`；`token-request` 通过校验后才签发并发送交付给 iframe 的 `ui-token`（凭证不足前不会产生新 `ui-token` 请求）。重复 `ready` 忽略；导航后的新文档没有本会话 `sessionKey`，即使知道 URL `nonce` 也无法完成握手或重签 token；iframe 发生文档导航（第二次 `load`，含自导航）后会话立即锁定并清除 `sessionKey`/token，不再握手、交付或重签；宿主出站仍用 `postMessage(..., '*')`（opaque origin 无法指定 targetOrigin）。宿主页 CSP `frame-src 'self'` 阻断插件页面向跨源文档自导航（E2E 验证无跨源请求、无 token 泄露）。
  - 宿主 → iframe：`{source:'subdeck', type:'subdeck:init', payload:{theme,lang,pluginId,basePath,embedded:true,sessionKey}}`、`{source:'subdeck', type:'subdeck:theme', payload:{theme}}`、`{source:'subdeck', type:'subdeck:token', payload:{token,expiresAt}}`。
  - 插件 → 宿主：`{source:'plugin', type:'subdeck:ready', nonce}`（仅 load 后受理）、`{source:'plugin', type:'subdeck:token-request', nonce, sessionKey}`、`{source:'plugin', type:'subdeck:theme-request', nonce, sessionKey}`（后两类缺少/不匹配会话密钥一律忽略）。
  - 沙箱边界：iframe sandbox 无 `allow-top-navigation`，浏览器仍允许沙箱文档自身同源导航；本机制阻止正常握手后的外部/其他文档获得 token 或重签，但恶意插件可主动把 `sessionKey`/已得 token 交给其他页面或携带自身数据导航，此边界无法由宿主完全阻止（插件 UI 本身已被插件控制，且 `/plugin-api` token 只能访问该插件自身能力）。
- 插件页面 token：`GET /api/v1/extensions/plugins/:id/ui-token`（管理员 Cookie+CSRF，PAT 403，限流 60/60s/IP）仅在插件启用、运行中且有 `ui` 时签发（否则 409 `not_ready`）；随机 ≥32 字节、TTL 300 秒、绑定插件与当前运行实例代际；停用/停止/重启/升级/回滚/卸载后立即失效；token 只存内存，不写 DB/URL/日志/审计。就绪预检签发的一次性 token 不交付给 iframe；交付给 iframe 的 token 仅在携带匹配 `nonce`+`sessionKey` 的有效 `token-request` 后签发并发送。
- `/plugin-api/<id>/*`：只接受 `Authorization: Bearer <plugin-token>`，忽略管理员 Cookie 与 PAT，永不落管理员会话；方法仅 GET/POST/PUT/PATCH/DELETE；请求体 ≤1 MiB、响应体 ≤1 MiB、超时 30 秒，无流式/WebSocket；无 `handleApi` 返回 404；无效/过期 401、跨插件 403、未运行 503、超时 504；CORS 仅允许无凭据的 `Origin: null` 或无 Origin 请求与 `Authorization, Content-Type` 预检（错误响应也带同样 CORS 头），绝不返回 `Access-Control-Allow-Credentials: true`；转发请求头只含安全白名单；路由按 IP 限流（每分钟 120 次）；令牌校验通过的请求再按插件限流（每插件每分钟 240 次），未认证请求不占插件额度；「限流」拒绝审计仅已认证请求触发，按插件+原因 60 秒节流。

## 8. 数据、日志、快照与备份

- 目录（均位于 `DATA_DIR`）：
  - `plugins/<id>/versions/<ver>/`：代码、`plugin.json`、`ui/`（页面静态资源）、`lib/`（可选，前后端共享同构纯逻辑）、`node_modules`（若有）。
  - `plugins-data/<id>/`：插件私有数据、宿主 `kv.json`、`logs/`、`tmp/`；插件仅可读写此目录。
  - `plugin-snapshots/<id>/<版本>-<UTC>/`：升级前数据快照，每插件保留最近 2 份；宿主专属，不进入备份。
- 日志：stdout/stderr 与 `log.write` 统一写入 `plugins-data/<id>/logs/plugin.log`（含时间、级别、来源、脱敏正文）；保存前替换已配置密码值（含停止/崩溃刷新的半行 buffer，flush 合并旧/最新 secrets）与常见 `Authorization`/`Cookie`/Bearer/token/密码形态，清洗控制字符/ANSI；单条截断 8 KiB、速率 2 MiB/分钟；单文件 ≤5 MiB、最多 4 个轮转文件、保留 7 天、目录总量 ≤20 MiB；超限/超量 chunk 在解码清洗前丢弃，单 chunk 行数受限，避免输出洪泛占用宿主 CPU；解密后的配置密码按插件缓存，仅在配置保存/刷新密钥/生命周期事件刷新，被限流丢弃的 chunk 不触发数据库或解密；日志目录经逐级 `O_DIRECTORY|O_NOFOLLOW` 目录句柄打开并在句柄内读写/轮转/清理（文件 `O_NOFOLLOW` + `fstat` 限长）；插件密码解密仅在成功时写入按插件缓存，解密失败不缓存空数组、保留上次有效值并记安全告警，卸载/删除配置时清理缓存避免明文驻留内存；管理页可筛选（默认 200、上限 1000）、复制、下载（附件、已脱敏、≤5 MiB）；日志不进入备份。
- 备份：自动备份归档保留旧 4 条目（`subdeck.db`、`secret.key`、`manifest.json`、`SHA256SUMS`），存在插件目录时追加 `plugins/`（排除 `.tmp-*` 临时目录）与 `plugins-data/`（排除 `tmp/`、`logs/`）；在线备份/自动备份/设置页在线快照**不含 `DATA_DIR/substore/`**（代理订阅定义与内容存于引擎数据目录），完整恢复订阅内容需冷备份/冷恢复整个数据目录（含 `substore/` 或 `SUBSTORE_DATA_DIR`）；冷恢复后插件读取的真实订阅定义/内容、投影 ID/name/revision/updatedAt/启停、隐藏链接与公开链接行为一致；仅恢复在线备份（无 `substore/`）时宿主不崩溃、不返回聚合回退，`subscriptions.list` 按空引擎返回空。注意 `subdeck.db` 的 `subscription_content_cache` 可能保存公开请求生成的节点内容快照，因此在线备份并非「零订阅内容」，备份文件仍按敏感数据保护（目录 0700/文件 0600，不随日志/通知泄露）；是否排除/脱敏该派生表另行任务裁决。`plugin-snapshots/` 与日志不备份；新增条目纳入 manifest/SHA256SUMS 完整性校验；备份遍历以逐级 `O_DIRECTORY|O_NOFOLLOW` 目录句柄遍历并流式分块复制/哈希（`O_NOFOLLOW` + `fstat`，不整文件入内存），跳过符号链接（含 npm `node_modules/.bin` 内部相对链接，不进入备份）；遍历遇到任何符号链接（真实 Dirent 文件/目录链接，含 `.bin` 内部链接）跳过时无条件写宿主安全告警并按链接目标区分目录/文件文案（进入备份 summary warnings），不静默产生空列表；总字节/文件数默认上限 8 GiB / 250,000，可用环境变量 `SUBDECK_PLUGIN_BACKUP_MAX_BYTES`/`SUBDECK_PLUGIN_BACKUP_MAX_FILES` 调整，超限明确失败而不静默截断（平台错误码 `BACKUP_SOURCE_LIMIT_EXCEEDED`，与符号链接/不可备份错误 `BACKUP_SOURCE_INVALID` 区分，备份运行类别 `limit`）；tar 条目路径受 ustar 前缀+名称 255 字节限制，超长路径明确失败。旧 4 条目备份仍可恢复（自动应用迁移 011，L2 为空）；含新条目的备份无法被 4.24.0 旧程序恢复。恢复校验路径穿越/符号链接/校验和（归档内符号链接仍一律拒绝）；恢复快照使用打开目录句柄遍历并在目标根安全移除符号链接条目；缺失版本目录的插件置 `version_missing` 异常且不自动运行；畸形元数据行逐行隔离为异常不阻塞宿主启动；`secret.key` 必须与 DB 成对。
- 升级/回滚：仅更高 semver 且兼容当前 Subdeck；权限集合新增时必须重新确认（未确认 409 `confirmation_required`，`details.requiresPermissionConfirm`；确认写 `plugin_host.permission_confirm`）；新版本先在临时目录完成下载/解压/校验/`npm ci` 后才停旧→切换→启新→健康；失败自动回滚旧版本并恢复原运行状态，错误 details 含 `rolledBack`/`previousVersion`/`fromVersion`/`toVersion`，失败新版本清理。`dataVersion` 提升强制创建数据快照不可取消，新版本必须在 `activate` 前调用 `migrate(host,{from,to})`（幂等），迁移失败恢复快照并回滚旧版本。手动回滚仅允许上一已安装版本；涉及 `dataVersion` 降低需 `acknowledgeDataLoss: true`（否则 409 `data_loss_confirmation`），确认后恢复升级前快照；回滚失败自动切回原版本并置异常。上传来源不支持检查更新与自动更新，升级需再次上传新包；Git 来源按记录的 `repo+path` 读取分支最新 commit，Tag/Commit 固定不提示更新；自动更新默认关、仅 Git 来源、仅权限无新增时执行，失败自动回滚。
- 卸载：必须输入当前显示名确认（未设显示名时为 manifest `name`，行为不变；不一致 422 无副作用）；删除 `plugins/<id>`、`plugin-snapshots/<id>`、元数据（含自定义显示名）与配置（含密文）；默认保留 `plugins-data/<id>`，勾选删除数据时删除并写 `plugin_host.data_delete`；不删除其他插件。

## 9. 管理 API 与审计

- 全部端点位于 `/api/v1/extensions/plugins*`（17 路径 / 20 操作）：列表、安装、预览、检查更新、详情、卸载、启停/重启/启用/禁用、配置读写、升级、回滚、设置、显示名、日志查询/下载、`ui-token`；完整字段与错误见 `docs/api-reference.md`（规范源 `contracts/openapi.json`）。
- 全部仅管理员 Cookie 会话 + 全局 CSRF；所有 PAT 一律 403 并写 `pat.write_denied`（`reason=cookie_only`）；全部响应 `Cache-Control: no-store`；成功 `{data}`（卸载 204 空体），错误统一 `{error:{code,message,fieldErrors?,requestId,details?}}`，不泄露堆栈/源码/密钥/宿主绝对路径。
- 限流：预览/安装/升级/检查更新 10 次/60 秒/IP；其他写操作与日志下载 30 次/60 秒/IP；`ui-token` 60 次/60 秒/IP；GET 不额外限流。
- 审计动作（20 个，独立于 L1 的 `plugin.*`）：`plugin_host.install`、`plugin_host.upgrade`、`plugin_host.rollback`、`plugin_host.permission_confirm`、`plugin_host.start`、`plugin_host.stop`、`plugin_host.restart`、`plugin_host.enable`、`plugin_host.disable`、`plugin_host.config_update`、`plugin_host.settings_update`、`plugin_host.display_name_update`、`plugin_host.uninstall`、`plugin_host.data_delete`、`plugin_host.auto_update`、`plugin_host.api_write`、`plugin_host.api_denied`、`plugin_host.token_issue`、`plugin_host.http_request`、`plugin_host.http_stream`。只记录白名单字段（插件 id/版本/来源摘要/权限类别与数量/结果/错误类别/配置变更字段名/设置开关/显示名旧值与新值/是否清空/能力与目标/revision/是否删除数据/是否自动/是否回滚；公共路由与流式出站额外允许非负整数 `status`（≤599）、`durationMs`（≤2,147,483,647）、`requestBytes`（≤33,554,432）、`responseBytes`（≤134,217,728）与布尔 `streamed`；`method` 可为 `plugin-http`、`http.stream` 或 HTTP 方法），不记录密钥/配置值/token/Cookie/Authorization/源码/日志正文/敏感参数/完整仓库 URL/绝对路径/请求路径/query/正文/IP/UA；`api_denied` 按插件+方法+原因 60 秒节流；`http_request` 按插件+方法+结果+错误类别 60 秒节流；`http_stream` 按插件+结果+错误类别 60 秒节流；未知插件 404 不写插件审计；审计失败不影响业务响应。

## 10. 数据迁移与回滚

- 迁移 `011_plugin_host.sql` 只新增 `host_plugins`、`host_plugin_versions`、`host_plugin_configs` 三张表。`docs/schema-3.0.md` 3.0 baseline 契约与迁移 001–010 不变；4.26.0 的迁移 `012_drop_l1_plugins.sql` 删除 L1 两表，不影响宿主三表；自定义显示名经迁移 `013_plugin_display_name.sql` 给 `host_plugins` 加可空列 `display_name`（无默认值、不回填）。插件宿主订阅本地元数据复用 `app_meta` 内部键（按名称 SHA-256 哈希，不含名称明文/内容/URL），不复制订阅内容到插件数据目录。
- 旧 4.24.0 代码遇到已应用迁移 011 会启动失败，回滚必须「代码回退 + 恢复发布前成对 `subdeck.db` 与 `secret.key` 备份」。

## 11. 最小示例插件（文档内联）

```js
// plugin.json（节选）：apiVersion "host.v1"、id "example-hello"、ui {entry:"ui/index.html"}、
// menu {label:"示例"}、permissions {hostApi:["config.read","log.write"]}、
// configSchema [{key:"greeting",label:"问候语",type:"string",required:true}]
export async function activate(host) {
  const config = await host.config.get();
  await host.log.write({ level: 'info', message: `hello ${config.greeting}` });
}
export async function handleApi(request) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ path: request.path }) };
}
```

`ui/index.html` 从 URL 查询参数读取一次性 `nonce`，在页面 `load` 后向宿主发送 `{source:'plugin', type:'subdeck:ready', nonce}`；收到 `subdeck:init` 时保存 `payload.sessionKey` 并回发 `{source:'plugin', type:'subdeck:token-request', nonce, sessionKey}`，收到 `subdeck:token` 后以 `Authorization: Bearer` 调用 `/plugin-api/<id>/...`；token/sessionKey 不写入 URL/localStorage，不自绘顶栏/侧栏，不使用 `position: fixed` 覆盖全屏。测试/示例插件仅在测试运行时动态生成或文档内联，不提交仓库。

## 12. 已知限制

- 同 OS 用户纵深防御而非内核级沙箱；不签名、不验签，无供应链审核；自动更新仅在管理员显式开启且权限无新增时执行。
- 插件数据目录无字节配额（权限模型只控目录不控配额），备份/恢复受磁盘与体积影响；备份/快照遍历跳过符号链接（Node `.bin` 内部链接不会进入备份）；备份/恢复插件条目默认总上限 8 GiB / 250,000 文件（可配置）；tar ustar 条目标称路径上限 255 字节，超长路径会明确失败。
- `configSchema.pattern` 由 `re2js` 线性引擎执行，仅接受上述结构安全子集（拒绝分组/分支/取反字符类、`\D`/`\W`/`\S`、嵌套量词/环视/未知转义等，简写与字符集按 RE2JS 语义，限制长度 ≤200/输入 ≤1000）；插件 `http.request` 响应正文按 UTF-8 文本返回（≤5 MiB）。
- iframe 沙箱自导航边界：宿主仅在文档 `load` 后受理握手，DOM 解析阶段（load 前）的 ready/token-request 不会获得 token 或新 `ui-token`；`sessionKey` 不经 URL 下发，导航后的新文档即使持有 URL `nonce` 也无法完成握手/重签，第二次 `load` 会话锁定并清除密钥；跨源自导航被宿主页 CSP `frame-src 'self'` 阻断（E2E 验证）。但插件脚本仍可主动把 `sessionKey`/已得 token 交给其他页面或导航到同源允许路径，无法由宿主完全阻止；iframe 的 `postMessage` 出站仍为 opaque origin 所需的 `'*'`。
- 旧 4 条目备份恢复到含 L2 目录的实例时不会删除现有插件目录（元数据为空），需管理员自行清理。
- 引擎无原生 CAS：宿主通过共享锁串行化本实例页面与插件写入，并在写前重新读取有效状态/比较 revision；但本实例之外的直接引擎编辑与写入之间存在极窄竞态，无法完全消除，不能宣称强一致，重试前应重新读取 revision。
- 引擎写超时/失败后的引擎侧边界：客户端超时会中止请求并返回 `engine_unavailable`、不写本地元数据/状态/缓存且审计失败；但引擎侧请求若已被受理仍可能稍后完成（取决于引擎实现），宿主无法跨引擎回滚，需按外部变更重新读取并重试。
- `triggerSync` 不主动抓取远程 URL；经宿主写入的远程 URL 在后续公开请求时仍由引擎按需抓取，URL 校验仅为同步语法/IP 字面量校验（不做 DNS 解析）；具备 `subscriptions.content.write` 的插件可修改公开订阅输出并触发引擎访问远程地址，管理员确认权限时需审慎。


## 公共插件路由 `/plugin-http/<id>/*`

- 权限与可用性：仅「已安装 + `enabled=true` + `permissions.publicHttp=true` + 运行中 + 入口导出 `handleHttp`」才分发；未知/未安装/停用/非法 id/`/plugin-http` 根路径/无 `publicHttp`/无 `handleHttp` 一律固定 404 JSON（`not_found`，同体同码，不泄露存在/版本/原因）；已启用且有 `publicHttp` 但非运行中（含启动前能力未知）或运行中崩溃在发头前固定 503 JSON（`plugin_unavailable`）；升级/回滚等操作进行中（`updating`，含旧进程仍在运行的下载/暂存阶段）同样视为不可用：新请求固定 503 `plugin_unavailable`，活跃公共流在上层立即中止，操作完成且插件恢复运行后恢复；已发头后崩溃/停用/超时直接中止连接，不补帧、不重试。`OPTIONS` 由宿主 204 预检，不触达插件、不计限流与并发；其他不支持方法（`TRACE`/`CONNECT`/`PROPFIND` 等，含真实 TCP `CONNECT`——宿主在 HTTP 服务器 `connect` 事件处理、不建立隧道；所有 `CONNECT` 分支先挂 `error` 监听并安全销毁；非 `/plugin-http` 的 `CONNECT` 直接 `destroy` 关闭、不返回响应；`/plugin-http` 响应 flush 完成后立即 `destroy` 原始 socket，并以短时 unref 超时兜底（`connectCloseMs` 默认 1000 ms，可经 timings 注入），不等待对端 FIN；宿主关闭时 `preClose` 销毁残留 CONNECT socket，半开/RST/慢读客户端不会长期占用连接或阻塞关闭）返回 405 `method_not_allowed` + `Allow: GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS` 固定错误体、安全头/CORS，不触达插件、不落入静态/SPA；路径可定位到已安装插件时 405 同样经过插件解析与限流计数并写 `plugin_host.api_denied`（`method:'plugin-http'`、`reason:'method_not_allowed'`，按插件+方法+原因 60 秒节流），未知插件不写插件审计。
- 路径/方法/query：`/plugin-http/<id>/v1/chat/completions` → 插件 `path=/v1/chat/completions`，根/尾斜杠/大小写原样保留；原始 target ≤8192 字节、子路径原始/解码后 ≤2048、query 原始 ≤8192；raw 与解码后双查禁止 `\`、控制字符、`//`、`.`/`..` 段（含 `%2e` 等编码）、`%2f`/`%5c`/`%00`、非法 `%`、解码后 `%`、非法 UTF-8 与含 `#`，fail-closed 400 `invalid_path`/`invalid_query`；query 按严格 URLSearchParams 语义（重复键保序数组、无控制字符、≤100 键、键 1–100 字符、值 ≤2048 字符、拒绝 `__proto__`/`constructor`/`prototype`），非法 400 `invalid_query`。支持方法 `GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS`；`GET/HEAD` 带非空 body 400 `invalid_body`；非 identity `Content-Encoding` 415 `unsupported_encoding`；`Content-Type` 不白名单，≤200 字符原样转发；宿主不使用 JSON/表单解析器、不缓冲整段请求体。
- 认证隔离与请求头：不执行管理员 Cookie 会话、CSRF、PAT 通道，不建立/刷新会话，不信任 Cookie；`Cookie` 永不转发。`Authorization: Bearer pat_...`（大小写不敏感）或 `X-API-Key: pat_...` 由宿主 401 `invalid_credential`（`WWW-Authenticate: Bearer`）拒绝、不触达插件。仅转发白名单请求头（小写）：`content-type`、`accept`、`accept-language`、`authorization`、`x-api-key`、`user-agent`（截断 300）、`anthropic-version`、`anthropic-beta`、`openai-organization`、`openai-project`、`idempotency-key`、`x-session-id`，以及宿主生成 UUID 覆盖的 `x-request-id`；其余（Cookie、Referer、Origin、Sec-*、Host、Content-Length、逐跳头、`x-forwarded-*`、`x-subdeck-*`、`x-http-method-override` 等）一律剥离；单值 ≤4096、总数 ≤32、总 ≤16 KiB、控制字符/超限 400 `invalid_headers`。插件自管 `Authorization`/`X-API-Key` 原样透传，宿主不解释、不校验、不记录。响应永不产生 `Set-Cookie`、永不返回 `Access-Control-Allow-Credentials`。
- 请求体/超时/限流/并发：请求体经 IPC 流式转发，原始块 ≤16 KiB、信用窗口 4 块/64 KiB；声明或实际超过 32 MiB → 413 `payload_too_large`；请求体 idle 15 秒/总 300 秒 → 408 `request_timeout`；未发头结束的 408/413 会带 `Connection: close` 并在响应发出后显式销毁 `rawReq`、取消请求体迭代器与回收连接，不依赖 Node 默认 300 秒 requestTimeout；客户端断开取消插件请求。限流（固定 60 秒窗口，`OPTIONS` 不计）：全局每 IP 300、每插件+IP 120、每插件 600；并发流每插件 8、全局 64；超限 429 `rate_limited`/`plugin_busy` + `Retry-After`。404/503 探测计入已解析插件的计数；未知 id 404 仅计入全局 IP 限流且不写插件审计；405 同样计入全局与已解析插件的限流。宿主侧拒绝（已定位插件时的 400/401/404/405/408/413/415/429/503 等）复用 `plugin_host.api_denied`（`method:'plugin-http'`，固定 reason 枚举 `invalid_path`/`invalid_query`/`invalid_headers`/`invalid_body`/`invalid_credential`/`not_found`/`method_not_allowed`/`request_timeout`/`payload_too_large`/`unsupported_encoding`/`rate_limited`/`plugin_busy`/`plugin_unavailable`，按插件+方法+原因 60 秒节流）；408/413 同时保留 `plugin_host.http_request` failed/对应错误类别业务审计。
- 响应流式与超时/大小：首个响应头/块立即 flush；响应首包 60 秒（未发头 504 `plugin_timeout`）、响应开始后 idle 120 秒、总时长 1800 秒（30 分钟）、响应总字节 ≤64 MiB；超限/超时已发头直接中止连接，不补合成帧、不发 `[DONE]`、不重试/不换账号。单块 ≤16 KiB、信用窗口 4 块/64 KiB、宿主不整段缓冲；旧 `/plugin-api` 1 MiB/30 秒/非流式语义不变。
- 响应头/CORS/错误体：宿主固定写入且不可被插件覆盖：`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`、`Permissions-Policy`、`X-Request-Id`（宿主 UUID）、CORS（`Access-Control-Allow-Origin: *`、`Vary: Origin`、`Access-Control-Expose-Headers: X-Request-Id, Retry-After, Content-Type, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset`）、可信 HTTPS 时 HSTS。插件仅可设置白名单响应头：`content-type`（合法 `type/subtype` + 可选 `; charset=utf-8`，≤100 字符；缺省 `application/octet-stream`，204/304 可省略）、`content-disposition`（≤512）、`retry-after`（≤64）、`www-authenticate`（≤512）、`openai-processing-ms`（≤128）、`x-ratelimit-*`（值 ≤128、最多 8 个）；总数 ≤20、单值 ≤4096；值必须为 Latin-1 可见字符（拒绝控制字符与非 Latin-1，如中文；长度按 UTF-8 字节在 runner 与宿主两端一致计量）；其余一律拒绝（发头前 `invalid_response`→500 `plugin_error`，已发头中止连接）。`writeHead` 抛错且未发头时同样返回固定 500 `plugin_error`，不直接断开连接。`OPTIONS` 204 带 `Access-Control-Allow-Methods`、`Access-Control-Allow-Headers`、`Access-Control-Max-Age: 600`、无 body；OpenAI CLI/SDK（无 Origin）与浏览器 Bearer 请求可用，不支持 Cookie 跨域凭据。宿主错误体固定 `{"error":{"message":"…","type":"plugin_http_error","param":null,"code":"…"}}`，状态码覆盖 400 `invalid_path`/`invalid_query`/`invalid_headers`/`invalid_body`、401 `invalid_credential`、404 `not_found`、405 `method_not_allowed`（带 `Allow`）、408 `request_timeout`、413 `payload_too_large`、415 `unsupported_encoding`、429 `rate_limited`/`plugin_busy`（带 `Retry-After`）、500 `plugin_error`、503 `plugin_unavailable`、504 `plugin_timeout`；插件自身 4xx/5xx 状态与响应体原样透传，宿主不改写、不重试。公共路由不开启访问日志，不记录路径/query/正文/API Key/Cookie/PAT/UA/IP 到日志或审计。

## `handleHttp(request, response)` 与 IPC 流式通道

- 插件入口可选 ESM 导出 `export async function handleHttp(request, response)`；无该导出公共路由固定 404；与 `activate`/`handleApi` 等并存、可并发重入（插件不得用模块全局状态串请求）。宿主在子进程 `ready` 时记录该导出能力（缓存于运行时条目，升级/重启会刷新）。
- `request`（冻结/只读）：`method`（大写）、`path`（解码规范化子路径，`/` 开头）、`query`（`Record<string,string|string[]>`）、`headers`（小写名白名单，含宿主生成 `x-request-id`）、`requestId`（与 `x-request-id` 一致的 UUID）、`body`（`AsyncIterable<Uint8Array>`，块 ≤16 KiB，拉取驱动、受信用窗口背压；取消/超时时抛固定 `code:'aborted'`）、`signal`（`AbortSignal`，客户端断开/取消/超时/停用/关闭/响应提前结束时 aborted，与 `response.signal` 同语义）。
- `response`：`status(200–599 整数)`、`setHeader(name,value)`（仅发头前、白名单、非法/禁止头抛 `invalid_response`）、`write(chunk: string|Uint8Array): Promise<void>`（UTF-8/原始字节 ≤16 KiB；首次写自动 flush 头，默认 200 与 `application/octet-stream`；Promise 在宿主信用窗口接受后 resolve，受背压；end 后 reject `closed`，取消后 reject `aborted`）、`end(chunk?)`（幂等，尾块 ≤16 KiB）、`json(status, body)`、`text(status, body)`（分块 ≤16 KiB；序列化失败在发头前抛 `invalid_response`）、`signal`、只读 `writableEnded`。handler 返回未调用 `end` 时宿主隐式结束；未写内容返回 200 空响应；204/304 与 HEAD 丢弃 body 保留状态/头。发头前抛错或非法 API → 500 固定 `plugin_error`（不泄露异常文本/堆栈）；已发头 → 直接中止连接，不追加错误 JSON/SSE 帧，不重试。
- IPC 流式通道复用每插件 Node IPC，新增消息类型前缀 `http-stream-*`（响应/请求流）与 `outbound-stream-*`（`host.http.stream`）；不走 `host-call`/`host-response` 1 MiB 响应、不走 `/plugin-api`、不扩 1 MiB 上限；旧插件/旧消息类型完全兼容，未导出 `handleHttp` 不收到流式帧。每次会话分配 128 位随机 id 并绑定当前进程代际，帧带 `sessionId`，未知/过期/跨会话/重复/超序/超大（>32 KiB 含 JSON/base64）帧丢弃并关闭该异常会话，不影响其他会话；插件进程内会话表有上限。单帧 ≤32 KiB 双向强制（宿主发送同样校验；`http-stream-open` 的 method/path/query/headers 组合超限时在分发前返回 400 `invalid_headers`；child 对入站流式帧校验大小、base64 与请求体 seq）。帧语义：宿主→插件 `http-stream-open`（method/path/query/headers/requestId/hasBody）、`http-stream-body-chunk`（seq + base64 ≤16 KiB）、`http-stream-body-end`、`http-stream-body-error`、`http-stream-window`（信用）、`http-stream-cancel`（reason `client_aborted`/`timeout`/`plugin_stop`/`plugin_unavailable`/`host_shutdown`）；插件→宿主 `http-stream-response-head`、`http-stream-response-chunk`（seq + base64）、`http-stream-response-end`、`http-stream-response-error`（`plugin_error`/`invalid_response`）、`http-stream-body-pull`、`http-stream-body-cancel`（插件对 `request.body` 提前 `break`/`return()` 即发送，宿主停止读取并丢弃剩余请求体，响应可继续完成，不再触发请求体 idle 超时）。信用窗口初始 4 块（64 KiB），消费后归还 1 块；慢客户端使插件 `write` pending，单会话双向缓冲 ≤128 KiB（全局公共流并发 64 上界约 8 MiB + 固定开销），不整段缓冲/不落临时文件。取消/断开/超时/停止/崩溃/升级/卸载/宿主关闭会中止信号、使 pending `write` reject、停止请求体拉取、清理流表/信用/定时器/并发槽与连接；宿主绝不自动重试已开始输出的流。

## `host.http.stream(req)` 流式出站

- 权限沿用 `http.request`（`hostApi` 含 `http.request` 且 manifest `network` 权限非空；`allowPrivateNetwork` 同 `http.request`；无新 token，`HOST_API_TOKENS` 仍 11 个）。`req` 字段：`url`（≤2000，http/https，无 userinfo/控制字符/空白）、`method`（`GET|HEAD|POST|PUT|PATCH|DELETE`，缺省 GET）、`headers`（对象 ≤50，名/值同 `http.request`，拒绝逐跳头/`host`/`content-length`，≤4096、无 CR/LF/NUL）、`body`（`string | Uint8Array | AsyncIterable<Uint8Array>`，GET/HEAD 不允许，≤32 MiB，经流式 IPC 块/信用传输）、`signal`（可选 `AbortSignal`，中止上游并释放）；未知字段/非法类型/超限 `invalid_params`（内部线字段 `_streamBody` 不接受插件直接传入）。返回 `{status, headers, body, abort(reason?)}`：`status` 最终非重定向状态码，`headers` 小写过滤（去逐跳头、≤100、单值 ≤4096、`set-cookie` 换行合并 ≤16384），`body` 为拉取驱动的 `AsyncIterable<Uint8Array>`（块 ≤16 KiB，HEAD/204/304 为空；`break`/`return()`/`abort()`/`signal` 中止并释放；响应头后断流/idle/stall/超字节抛固定 `code:'network_denied'`、文案「出站响应中断」）。Promise 在收到响应头后 resolve；等待响应头上限默认 65 秒（首包 60 秒 + 5 秒余量，`hostCallWaitMs` 可经 timings 注入并同步给插件调用等待）。
- 安全边界与 `http.request` 共用同一策略薄层：仅 http/https、无 userinfo/控制字符、主机/端口必须匹配 `network`（精确/`*.`/`*`，可带端口）；每跳重新解析并校验协议/主机/端口/私网/白名单并固定已校验 IP；私网/回环/链路本地/CGNAT/组播/保留/IPv6 内嵌形式默认拒绝（仅 `allowPrivateNetwork=true` 且 `network` 匹配时允许）；云元数据地址（IPv4/IPv6 及内嵌、未知 NAT64 前缀 fail-closed）始终拒绝；重定向仅 301/302/303/307/308（304 等按普通响应处理），≤3 跳、缺/非法 Location、HTTPS→HTTP 降级均 `network_denied`；跨主机剥离 `Authorization`/`Cookie`/`Proxy-Authorization`/`x-api-key`/`x-auth-token` 及匹配 `token|secret|api-?key|auth` 头；流式请求体重定向需要重发 body 时 fail closed `network_denied`（不缓存/重放 body），303 或 301/302 POST→GET 可丢弃 body 继续；系统证书校验、不提供关闭 TLS 校验、不读取代理环境变量；不记录 URL/query/headers/body/响应正文/凭据到日志/审计/错误。
- 独立流式限额：重定向 ≤3；首响应头 60 秒；流式 idle 120 秒；消费者停滞（有数据但未拉取/未归还信用）120 秒；总时长 1800 秒；请求体 idle 15 秒/总 300 秒/≤32 MiB；响应总字节 ≤128 MiB；单块 16 KiB、信用窗口 4 块/64 KiB；请求发起限流 120 次/60 秒/插件（独立于 `http.request` 桶）；并发每插件 8、全局 32（独立于 `http.request` 并发 8）；超限 `rate_limited` + `api_denied`。`http.request` 既有 10 秒默认/30 秒最大、5 MiB 响应、1 MiB 请求体、120 次/60 秒、并发 8 完全不变。每个流式调用完成/失败/中止写 `plugin_host.http_stream`（按插件+结果+错误类别 60 秒节流；detail 仅 `pluginId`/`version`/`method:'http.stream'`/`status`/`result`/`errorCategory`/`durationMs`/`requestBytes`/`responseBytes`/`streamed:true`）；仅启动阶段（权限/参数/网络策略/限流/并发及响应头前策略/参数/请求体失败）写 `plugin_host.api_denied`（`method:'http.stream'`，reason `permission_denied`/`network_denied`/`rate_limited`/`invalid_params`），收到响应头后的运行期失败只写 `http_stream`；未知/意外错误归 `internal`（固定文案「服务暂时不可用」）。`hostCallWaitMs`（默认 65000 = 首包 60 秒 + 5 秒）可经 timings 注入并同步给宿主 IPC 等待与插件调用等待；abort 审计类别按原因区分 `client_aborted`/`plugin_timeout`/`plugin_stop`/`plugin_unavailable`（宿主关闭也记 `plugin_unavailable`），正常 end/error/abort 都会移除 `signal` 监听。

## AI 适配器接入（阶段 B）与 OAuth 现状

- **当前选择方案 B**：AI 适配器插件（`type: ai-adapter`）第一阶段通过固定公共地址 `https://<subdeck-origin>/plugin-http/<id>/v1`（子路径 `GET /v1/models`、`POST /v1/chat/completions`）对外提供 OpenAI Chat/Models 兼容面，由插件自管 API Key（如 `wbk_`，经 `Authorization: Bearer` 或 `X-API-Key` 传入）、账号池、模型动态聚合（`{object:"list",data:[{id,object:"model",created,owned_by}]}`）、额度/冷却、错误映射（401 `invalid_api_key`、400/404 `invalid_request_error`/`model_not_found`、400 `content_policy_violation`、402 `quota_exceeded`、429 `rate_limit_exceeded`、502 `upstream_error`、503 `service_unavailable`、504 `upstream_timeout`；已输出有效内容后错误只能写 SSE `data: {"error":...}` 帧并结束，不写 `[DONE]`、禁止重放/换号）以及用量/计费归属。Subdeck 仅负责公共路由传输、限流、审计与脱敏，**不写** `ai_usage_counters`、AI 预算/费用、`kind=ai` 访问日志或 `/ai/<slug>` 统计（无双重计费）；宿主不自动重试 `handleHttp`（无双重试）。插件页面经 `/plugin-api/<id>/*` 读取脱敏额度/冷却摘要。
- **不改 `/ai/<slug>` 网关**：本阶段不新增 `plugin:<id>` 上游、`host.ai.*`、AI 模型新类型或 token；未来方案 A（`/ai/<slug>` 统一 Key/预算/模型映射/日志/计费 + 插件适配器回调）另立任务。不要手工把 AI 模型资源指向本机 `/plugin-http/<id>/v1` 或 `127.0.0.1`，该做法不受支持，可能随反代/子路径失效且不属于网关契约。
- **OAuth/浏览器登录辅助保持现状**：不新增宿主外链打开、OAuth 回调路由、设备码服务或短期 state 存储；继续使用插件页展示/复制授权链接 + 插件页轮询 + 登录态/凭据导入（经插件配置/`/plugin-api` 与插件自身存储）。现有 opaque-origin iframe（`sandbox` 无 `allow-same-origin`/`allow-popups`/`allow-top-navigation`）与 CSP（含 `frame-src 'self'`）不得削弱；后续若新增必须满足来源校验、限流、短期 state、无凭据 URL 与不削弱 sandbox/CSP。

## 最小示例（片段）

```js
// 插件入口 index.mjs：可选导出 handleHttp；host 在 activate(host) 传入
let hostApi;
export async function activate(host) { hostApi = host; }
export async function handleHttp(request, response) {
  if (request.path === '/v1/models' && request.method === 'GET') {
    return response.json(200, { object: 'list', data: [] });
  }
  if (request.path === '/v1/chat/completions' && request.method === 'POST') {
    const upstream = await hostApi.http.stream({
      url: 'https://upstream.example/v1/chat/completions',
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + request.headers['x-api-key'] },
      body: JSON.stringify({ model: 'demo', messages: [], stream: true }),
      signal: request.signal,
    });
    response.status(upstream.status);
    response.setHeader('content-type', upstream.headers['content-type'] || 'text/event-stream');
    for await (const chunk of upstream.body) await response.write(chunk);
    await response.end();
    return;
  }
  response.text(404, 'not found');
}
```

## 反向代理注意（`/plugin-http/`）

生产环境反向代理 `/plugin-http/` 必须关闭响应与请求缓冲并放宽长流超时：`proxy_buffering off;`、`proxy_request_buffering off;`、`client_max_body_size 34m;`（覆盖 32 MiB 请求体与协议开销，应用仍返回固定 413）、`proxy_read_timeout 1800s;`/`proxy_send_timeout 1800s;`（覆盖 30 分钟长流；不能沿用 300s 截断）、关闭压缩（SSE 不被压缩缓冲）与缓存；反代/WAF/CDN 不得记录 `Authorization`/`X-API-Key`/请求响应正文，建议对 `/plugin-http/` 关闭访问日志；不要直接暴露 `8787`；`TRUST_PROXY`/`PROXY_SOCKET`/`PROXY_SECRET` 配置错误会导致限流桶合并或可伪造 XFF。HTTP/2/HTTP/3 反代与 CDN 需确认不缓冲流式响应且不施加更短连接/时长限制。详见 `docs/usage.md`。
