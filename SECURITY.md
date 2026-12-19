# 安全策略

## 报告漏洞

优先使用 GitHub Security Advisories 私密报告：

`https://github.com/z499738316/subdeck/security/advisories/new`

也可邮件联系 `godofwar@gow.cc`。请不要在公开 issue、讨论区或群聊披露未修复漏洞的细节、利用代码或真实生产信息；项目不要求先开公开 issue。

## 支持版本

| 版本 | 安全支持 |
| --- | --- |
| 4.25.x | 是 |
| 4.24 之前的版本 | 否（请先升级到 4.25.x） |

支持窗口、版本语义与弃用流程见 [`docs/release-policy.md`](docs/release-policy.md)：仅当前 `4.25.x` 线受安全支持，不设并行 LTS 分支。

## 范围与边界

Subdeck 是自托管、单管理员的应用：提供可选的 TOTP 两步验证（2FA），但没有 RBAC、多租户或按用户隔离；部署者负责网络边界、HTTPS 反向代理、访问控制与备份。管理员会话持久化在 SQLite `auth_sessions`（仅保存 SHA-256 哈希，默认 7 天 TTL），重启进程不会使会话失效；登录/2FA 与访问令牌的限流计数、2FA 挑战状态与 AI 配额计数保存在进程内存，重启后清零。单个实例受支持，不支持水平扩展或多副本。详见 `docs/en/security.md` 与 `docs/usage.md`。以下情形按实际情况评估：

- 应用自身的注入、越权、路径穿越、SSRF、凭据泄露等问题。
- 订阅/聚合内容解析与外部请求相关的安全问题。
- AI 网关与 AI 助手相关的问题（密钥存储、日志脱敏、上游请求边界）。
- 管理 API 访问令牌（PAT）的认证/权限/CSRF/限流/明文与哈希泄露问题（明文仅创建时显示一次，仅存 SHA-256 哈希；高敏感路由仅接受管理员 Cookie 会话，PAT 一律 403）。
- L1 受限转换插件的隔离边界、公开规则输出变换语义、`/api/v1/plugins*` 认证/CSRF/PAT/限流/审计与脱敏问题。
- L2 插件宿主与插件管理的隔离/权限/受控出站/包校验/npm ci/iframe 短期 token/审计脱敏/备份恢复问题。

以下不属于本项目漏洞处理范围：

- 针对他人生产实例的测试；项目未授权任何生产环境测试。
- 仅影响已停止支持的版本的问题。
- 需要先取得管理员权限或宿主机 root 才能触发的本地配置问题。

项目不提供漏洞赏金，响应为 best effort。

## 响应目标

- 3 个工作日内确认收到报告。
- 30 天内给出初步评估与修复计划；复杂度高时说明原因和后续节点。
- 修复发布后在 `CHANGELOG.md` 记录；公开致谢需征得报告者同意。

## 部署方安全提示

- `secret.key` 与数据库备份包含可解密凭据，按敏感文件保管；不要提交到仓库、上传到公开位置或放进日志。
- 通过 HTTPS 反向代理暴露管理入口，限制来源；不要直接把管理端口暴露到公网。
- 访问令牌明文只在创建时显示一次；不要把 `pat_...` 写进 URL、命令行历史、CI 日志或截图。反向代理/WAF/CDN 不应记录 `Authorization` 请求头；怀疑泄漏时在设置页立即吊销。
- 定期备份并验证恢复流程；升级前先备份数据目录。
- 插件安全边界：仅管理员 Cookie 会话可管理插件（PAT 一律 403）；插件在独立 Node 权限模型子进程中执行，不能访问网络、写文件、读取数据库/密钥/环境变量/仓库或其他插件，也不能向宿主或其他进程发送信号或启用 inspector（加载插件源码前已以不可写、不可配置方式禁用 `process.kill`/`process._kill`/`process._debugProcess`/`process._debugEnd`，`node:inspector` 的 `open()` 与 `process.binding`/`_linkedBinding` 由权限模型拒绝），失败固定 fail-open 原文并在连续失败后自动停用。但这是同 OS 用户子进程内的纵深防御，**不是内核级隔离/强沙箱**，没有签名/供应链校验，管理员可安装任意单文件 ESM 源码；同 OS 用户下的非信号类进程能力（如 `os.setPriority` 调整调度优先级）未阻断；插件源码以明文存于数据库并进入备份，请只安装可信来源，切勿在源码、名称或描述中写入密钥、令牌或个人信息。
- L2 插件宿主与插件管理安全边界：插件在现有容器内的独立 Node 权限模型子进程中运行（仅可读当前版本目录与自身数据目录、可写自身数据目录；最小四键环境；加载源码前禁用跨进程信号/调试入口并禁用 `process.send`/`process._send`、隐藏底层 channel handle；无网络/子进程/worker/addons/FFI/inspector 权限），出站只能经宿主 `http.request`（network 白名单、私网默认拒绝、云元数据地址始终拒绝（含 IPv4 映射/IPv4-translated/展开与 NAT64 变体；`64:ff9b:1::/48` 按 RFC 6052 /48 布局提取，`64:ff9b::/32` 未知转换前缀 fail-closed）、非全局单播与特殊用途 IPv6 段 fail-closed 拒绝、DNS 固定与逐跳重定向校验、响应 ≤5 MiB）；`npm ci --omit=dev --ignore-scripts` 仅在安装/升级阶段于临时目录执行一次，失败清理不切换版本；配置密钥用 `secret.key` AES-256-GCM 加密存储且接口不回显；`/plugin-ui/<id>/*` 使用专用 CSP sandbox + `X-Frame-Options: SAMEORIGIN`，iframe sandbox 无 `allow-same-origin`；宿主仅在 iframe 文档 `load` 后受理首次 `subdeck:ready`（携带 URL 一次性 nonce），在 `subdeck:init` 下发不经 URL 的文档级会话密钥 `sessionKey`，不因 `ready` 直接交付 token；打开时就绪预检会签发一个不交付给 iframe 的一次性短期 token，交付给 iframe 的 token 仅在 `token-request` 通过校验后才签发/发送；后续 `token-request`/`theme-request` 必须携带匹配的 nonce 与 `sessionKey`；DOM 解析阶段（load 前）的 `ready`/`token-request` 不会获得 token，也不会触发新的 `ui-token` 签发，`sessionKey` 不经 URL 下发，iframe 文档导航后锁定会话并清除密钥不再交付/重签，跨源自导航被宿主 CSP `frame-src 'self'` 拒绝（自导航外泄边界已在文档声明）；`/plugin-api/<id>/*` 只接受 300 秒短期插件 Bearer token 且不落管理员会话/PAT，CORS 无凭据；备份包含 `plugins/` 与 `plugins-data/`（排除临时/日志/快照），遍历使用受控目录句柄并 `O_NOFOLLOW`，超限映射独立安全类别，遇到真实符号链接文件/目录无条件记安全告警；tar 目录条目计入总条目上限；插件配置密码仅在成功解密时写内存缓存、解密失败保留上次有效值并记告警、卸载时清理。已知限制：同 OS 用户纵深防御而非内核级强沙箱，无签名/供应链校验，插件数据目录无字节配额，同用户非信号能力（如 `os.setPriority`）未阻断；不提供插件市场、运行时 npm install、多租户或原生 addon；详见 `docs/plugin-host.md`。
- 本项目以 AGPL-3.0-only 发布：修改后通过网络向他人提供服务时，需按许可证提供对应源码。

- 插件公共 HTTP 路由（`/plugin-http/<id>/*`）安全边界：默认关闭，需 manifest `permissions.publicHttp=true` 且启用/运行中/导出 `handleHttp`；绕过管理员 Cookie/CSRF/PAT，Cookie 永不转发，PAT 凭据 401 拒绝，插件自管 `Authorization`/`X-API-Key` 原样透传且不记录；请求头白名单与内部头剥离，路径/query 双查规范化防穿越，固定 404/503 不泄露状态，三层限流+并发与请求体/响应体/时长上限，CORS 无凭据且永不返回 `Set-Cookie`/`Access-Control-Allow-Credentials`；流式 IPC 会话隔离/信用窗口/有界缓冲，客户端断开/崩溃/停用/总时长清理且不自动重试；`host.http.stream` 复用 `http.request` 全部 DNS 固定/私网与云元数据拒绝/逐跳重定向复检/TLS/跨源敏感头剥离边界，流式 body 重定向 fail-closed；审计 `plugin_host.*` 共 19 个动作（新增 `http_request`/`http_stream`），详情白名单不含正文/URL/query/路径/Key/Cookie/IP/UA；AI 适配器阶段 B 由插件自管 Key/计费/重试，Subdeck 不写 AI 用量/预算/`kind=ai` 日志。详见 `docs/plugin-host.md`。
