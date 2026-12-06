---
status: current
owner: dev
updated: 2026-12-06
canonical_for: ["fastify-native-rewrite"]
supersedes: []
---

# Fastify 原生推倒重来规划（3.x → 4.0）

## 1. 原则

- 横切层全部使用 Fastify 官方插件；自研仅保留业务核心（AI 聚合/计费、MCP 多租户网关、公开订阅渲染、SSRF、业务规则）。
- 对外路径按 REST/协议惯例重新设计，不再为历史链接保留不合理形态；需要平滑迁移的用 301/308，不为兼容保留旧实现。
- 每批独立提交、跑全量 `npm test` + `gate:dev`；发布前跑 `gate:test`/e2e，生产发布需用户确认。

## 2. 已完成（`feat/fastify-native` 分支）

| 能力 | 方案 | 提交 |
| --- | --- | --- |
| 日志 | pino 10.4 | `162642b` |
| 安全头 | @fastify/helmet 13.2 | `162642b` |
| 请求上下文 | @fastify/request-context 7.0 | `8c96cc3` |
| 限流 | @fastify/rate-limit 11.3 | `a61f172` |
| 公开订阅 ETag | @fastify/etag 6.2.2 | `2f10379` |
| 公开订阅 CORS | @fastify/cors 11.4.3 | `2f10379` |
| 静态资源 | @fastify/static 11.0.0 | `dfbdd4a` |

## 3. 对外路径重设计（旧 → 新）

### 3.1 管理 API

| 旧 | 新 | 处理 |
| --- | --- | --- |
| `/api/v1/*` | `/api/v1/*` | 保留（REST 惯例） |
| `/deck/api/v1/*` | 301 → `/api/v1/*` | 4.0 保留双端；迁移完成后下一版移除 |
| `/deck/*` 前端入口 | `/` | 4.0 保留 301；下一版可移除 |
| 旧 `/api/*` | 已删除 | 404 |

### 3.2 公开订阅

| 旧 | 新 | 处理 |
| --- | --- | --- |
| `/sub/:slug` | `/sub/:slug` | 保留 |
| `/profile/:slug.yaml` | `/profile/:slug` | 301 旧 → 新 |
| `/profile/:slug/rule/:name.list` | `/profile/:slug/rule/:name` | 301 |
| `/rules/:type/:slug(.list)` | `/rules/:type/:slug` | 去后缀 |
| `/tvbox/:slug`、`/booksource/:slug`、`/opml/:slug`、`/raw/:slug` | 保留 | 去 `.txt`/后缀变体 |
| `/sub/:slug.yaml`（守卫） | 404 | 保持 |

### 3.3 协议端点

| 旧 | 新 | 处理 |
| --- | --- | --- |
| `/cc/:slug/v1/messages` 等 | `/ai/:slug/v1/messages` 等 | 4.0 双端（301/同实现）；客户端迁移后下一版移除旧路径 |
| `/mcp`、`/mcp/s/:slug`、`/mcp/g/:slug` | 保留 | MCP 生态约定 |
| `/health` | `/health`（可加 `/healthz` 别名） | 保留 |
| `/i/:id` 安装短链 | `/install/:id` | 4.0 双端 301；下一版移除旧路径 |
| `/status-page` | `/status` | 4.0 双端 301；下一版移除旧路径 |
| `/api/host/report` | `/api/v1/host/report` | 4.0 服务端双端；新版采集器用新路径；旧路径保留到所有采集器升级 |
| `/api/host/agent/:version/*` | `/api/v1/host/agent/:version/*` | 4.0 双端；新版安装链接用新路径；旧路径保留到升级完成 |

### 3.4 影响面

- 前端 `web/src/lib/api/client.ts` 的 base 路径从 `/deck/api/v1` 切到 `/api/v1`；路由/静态入口从 `/deck` 切到 `/`。
- e2e/契约/文档/安装脚本/采集器全部同步；发布说明列「旧 → 新」与重定向表。
- **双端策略（用户要求）**：4.0 同时提供新旧路径（301/同实现），先让客户端与采集器迁移；等采集器全部升级、外部客户端更新完成后，再发下一版统一移除旧路径。采集器必须能通过旧路径拿到新版本，不能先断旧端。

## 4. 剩余插件替换

| 能力 | 方案 | 迁移要点 |
| --- | --- | --- |
| multipart | @fastify/multipart 10.1.9 | 重构 ASR：插件 parts → 字段/文件 → FormData 或流式上游；删除 426 行自研解析；时长估算改为本地文件 buffer |
| CSRF | @fastify/csrf-protection 8.0.2 | token 方案：前端读取 token 并随写请求发送；删除 Origin-only 自研；同步 e2e |
| 错误 | @fastify/error + @fastify/sensible | 错误类/HTTP 错误改用插件；统一错误体可保留形状，但由插件错误对象驱动；前端解析同步 |
| 配置 | @fastify/env 7.0.1 | schema 校验替换自研 config 默认值/报错；保持环境变量名 |
| 压缩 | @fastify/compress 9.3.1 | 接受新增 `content-encoding`；与 Nginx 压缩协同 |
| 健康/背压 | @fastify/under-pressure 9.2.2 | `/health` 增加压力字段/行为；需用户接受 |

## 5. 批次

1. **插件收尾 A**：@fastify/env、@fastify/compress、@fastify/under-pressure
2. **插件收尾 B**：@fastify/csrf-protection（前端 + e2e）
3. **插件收尾 C**：@fastify/error + @fastify/sensible（错误体 + 前端）
4. **插件收尾 D**：@fastify/multipart（ASR 重构）
5. **路径重构 A**：管理 API 去 `/deck` 双挂载；前端数据层切 `/api/v1`
6. **路径重构 B**：公开订阅去后缀；`/cc` → `/ai`；短链/状态页路径；301 表
7. **采集器 v2（双端）**：服务端同时支持 `/api/host/*` 与 `/api/v1/host/*`；新版采集器切新路径；旧路径保留到全部升级完成
8. **发布 4.0.0**：新路径 + 旧路径双端兼容；不兼容变更清单、迁移/回滚、生产确认
9. **后续版本（4.1）**：确认客户端/采集器迁移完成后，移除全部旧路径与 301

每批退出条件：`npm test` 全量 0 失败；`gate:dev` 10/10；涉及前端跑受影响的 e2e/ui:check；涉及公开面跑公开契约。

## 6. 发布与回滚

- 版本：4.0.0（新路径与旧路径双端；错误体/CSRF/CORS/ETag 行为变化，属不兼容）。
- 下一版（4.1）再移除旧路径；移除前需确认采集器全部升级、外部客户端已迁移。
- 回滚：保留 3.0.1 镜像与 compose 备份；数据 schema 不变则可直接回退镜像。
- 发布前：`gate:test`、e2e、迁移路径演练、生产冒烟；用户确认后执行。
