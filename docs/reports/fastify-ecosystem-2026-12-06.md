---
status: current
owner: dev
updated: 2026-12-06
canonical_for: ["fastify-ecosystem"]
supersedes: []
---

# Fastify 生态化改造报告（2026-12-06）

## 1. 背景与原则

用户要求：有成熟依赖就不要自研，采用最新最好；只有自研确实优于现成方案时才保留。

本轮以 Fastify 5.12.8 + Node 26.13 为基线，逐个评估横切层自研点；所有替换必须保持外部契约（公开订阅、错误体、404/405、限流、CORS、ETag、静态资源、上传）零变化，并通过全量测试与门禁。

## 2. 替换矩阵

### 2.1 已替换

| 自研点 | 现成方案 | 版本 | 说明 |
| --- | --- | --- | --- |
| `src/infra/logger.js` | pino | 10.4.0 | 保留 JSON 字段契约与全部脱敏规则；pino 负责级别/序列化/child/destination |
| `src/http/fastify/security.js` 基础头 | @fastify/helmet | 13.2.1 | 条件 HSTS、HTML CSP、Permissions-Policy 仍由自研逻辑按请求/类型设置 |
| requestId 上下文 | @fastify/request-context | 7.0.6 | requestId 写入 AsyncLocalStorage；日志未显式传 requestId 时自动补充 |

### 2.2 评估后保留（自研更优或契约不可变）

| 自研点 | 官方/生态方案 | 保留理由 |
| --- | --- | --- |
| `src/http/fastify/rate-limit.js` | @fastify/rate-limit 11.3.0 | 插件不支持注入时钟；6 个测试文件依赖 `rateLimitNow` 做确定性窗口验证。替换需要改用真实时间等待并重写测试基础设施 |
| `src/http/fastify/static.js` | @fastify/static 11.0.0 | 现实现逐级 lstat 拒绝符号链接、拒绝目录列表、仅根路径返回 index.html、按文件类型设置缓存、API 404 纯文本；插件默认跟随符号链接/提供 index/统一 404，替换需重新实现同等安全与语义 |
| AI 网关 multipart 解析（426 行） | @fastify/multipart 10.1.9 | 现实现按 RFC 2046 严格校验 Content-Disposition/boundary/控制字符/字段上限；busboy 语义更宽松，替换会改变 ASR 错误契约 |
| 公开订阅 CORS（`modules/b6a/public/util.js`） | @fastify/cors 11.4.3 | 现契约仅 200/304 带 `Access-Control-Allow-Origin: *`，404 无 CORS、无 OPTIONS 预检；插件会给所有响应加头并处理 OPTIONS |
| `src/shared/conditional-request.js` | @fastify/etag 6.2.2 | 公开订阅 ETag 为 `"sha1(content)"` 且与旧实现逐字节对齐，响应经 `reply.hijack()` 手写 200/304；插件在 onSend 阶段改写，parity 风险高 |
| `src/http/fastify/csrf.js` | @fastify/csrf-protection 8.0.2 | 当前只用 Origin 白名单，不引入 token 状态；插件以 token 为核心，替换会增加复杂度 |
| `src/http/fastify/errors.js` | @fastify/error / @fastify/sensible | 统一错误体 `{error:{code,message,fieldErrors,requestId,details?}}`、404/405+Allow、脱敏是一等契约，插件仍需大量定制 |
| `src/infra/config.js` | @fastify/env 7.0.1 | 配置加载与默认值/报错逻辑简单，引入 schema 校验收益有限 |
| — | @fastify/compress / @fastify/under-pressure | 会新增 `content-encoding` 头或改变 `/health` 行为，属于外部行为变化，未纳入本次“等价替换” |

### 2.3 结论

- 运行时依赖白名单：`fastify`、`@fastify/cookie`、`@fastify/helmet`、`@fastify/request-context`、`pino`。
- 其余自研点均为业务契约、安全边界或确定性测试需要，已在 2.2 登记理由；若未来要强制替换，应单独立项并明确接受外部行为变化。

## 3. 验证

- `npm test`：2239 用例 / 2202 通过 / 0 失败 / 37 跳过。
- `gate:dev`：10/10 通过（ui:check 因未改 web 自动跳过）。
- 定向：logger 21/21、安全头 7/7、request-id/access-log/logger 37/37、白名单/许可证 49/49。
- `licenses:check`：184 组件 / 184 条通知 / 0 错误；`public:check`：hits=0。
- 提交：`162642b`（pino + helmet）、`8c96cc3`（request-context），分支 `chore/fastify-ecosystem`。

## 4. 发布

- 3.0.1 已发布：发布 commit `1c2fe39`，tag `v3.0.1`，已推送 gitee。
- 镜像：`docker.gow.cc/subdeck:3.0.1`，digest `sha256:c106657863ad5d1f54436ef536a2ef80a539829273d00e3b3c17d8a768abe80f`，生产容器 healthy。
- 冒烟：`/health` 返回 `{"status":"ok","version":"3.0.1"}`；根路径 200；`/deck/` 200；`/mcp` 401（无 token）；安全头齐全（CSP/HSTS/Permissions-Policy）；pino JSON 日志无 error/fatal。
- 回滚点：compose 备份 `docker-compose.yml.bak-3.0.1`；3.0.0 镜像保留，可回退。

## 5. 后续

- 后续如需继续替换 2.2 中的项目，应接受相应外部行为变化并补充契约测试；新项目建议直接采用 Fastify 官方插件的默认语义作为契约。

## 6. 第二轮：全部官方插件（2026-12-06，分支 `feat/fastify-native`）

用户进一步要求：横切层全部用 Fastify 官方插件改造，不保留历史契约与历史包袱，不合理的旧实现直接弃用。§2.2 的保留决策仅代表 3.0.1 当时口径，已被本轮推翻。

### 6.1 已替换

| 能力 | 插件 | 提交 |
| --- | --- | --- |
| 限流 | @fastify/rate-limit 11.3.0（共享 store 保证根/`/deck` 同额度；测试改用真实窗口） | `a61f172` |
| 公开订阅 ETag/304 | @fastify/etag 6.2.2（sha1 hex hashFn；删除 `conditional-request` 与 parity 测试） | `2f10379` |
| 公开订阅 CORS | @fastify/cors 11.4.3（origin `*`，preflight false；删除手写头） | `2f10379` |
| 静态资源 | @fastify/static 11.0.0（allowedPath 保留 agent/符号链接/根外安全钩子） | `dfbdd4a` |

### 6.2 待办（需单独任务）

- **@fastify/multipart**：ASR 链路当前依赖原始 multipart body 原样转发上游，并从文件字节本地估算音频时长；替换需要重构转录转发链（插件解析 → FormData/流式上游请求），不是横切层一处替换。
- **@fastify/csrf-protection**：当前 Origin 校验与前端无 token；切换 token 方案需要前端与所有写请求配合。
- **@fastify/error + @fastify/sensible**：统一错误体已是前端契约，替换需同步前端解析与全部契约测试。
- **@fastify/env**：可独立替换配置校验。
- **@fastify/compress / @fastify/under-pressure**：会新增响应头或改变 `/health` 行为，需明确接受后引入。

### 6.3 验证

每批均通过 `npm test` 全量与 `gate:dev` 10/10；第二轮最终全量：2234 用例 / 2197 通过 / 0 失败 / 37 跳过。
