---
status: archived
owner: dev
updated: 2026-12-05
canonical_for: []
supersedes: []
---

# 3.0-B3b 核心域迁移报告（resources / aggregates / subscriptions / notifications）

- 基线：`7ee2cc3`（B0 工程基线 + B1 契约横切 + B2 数据 3.0 + B3a 基础域），分支 `feat/fastify-3.0`。
- 范围：resources 24、aggregates 17、subscriptions 9、notifications 8，共 58 条 `/api/v1` 路由；同一插件双挂根与 `/deck`。
- 非范围：不迁移 checks/ai-admin/monitor/AI 网关/MCP/公开订阅输出；不改旧 HTTP/`server.js`/前端页面；不切换生产入口；不部署。

## 1. 结论

58 条路由全部落在 Fastify 3.0 结构上，只使用 `initDb()` 注入的 3.0 baseline 连接与平台 crypto；
旧 HTTP 面（`server.js`/`src/app.js`/`src/http/routes`/router/server/response/middleware）与
`web/src/pages` 相对 `7ee2cc3` 零 diff。四域业务通过“参数化纯核心 + 旧门面默认绑定旧依赖”
复用；新路由/管理服务/组合根的本地 import 图无旧 `src/db.js`、`infra/crypto.js`、`infra/paths.js`
与旧域门面（AC-11 测试内含递归 import 图扫描）。

契约由 `contracts/index.js` 单一 registry 生成：OpenAPI 3.1 恰 61 路径 / 77 操作
（B3a 17/19 + B3b 44/58），无 `/deck` 重复与旧路径；前端类型为单文件 `generated.ts`，
两次生成逐字节一致。定向 B3b 测试 100 通过 / 0 失败（12 个文件）。

测试打回后完成一轮加固：装配根注入 seam 恢复（`db/authService/crypto/fetchImpl/
notificationDelivery` 全链路，stub 测试证明不读旧 auth/DATA_DIR/secret.key）、A14 改为
`json_set/json_remove` 字段级 CAS（只改 `config.budget`）、资源行与 AI 密钥写入同事务
（409/500 不半写）、导入转换后 4 MiB 复检、审计 targetName 统一剥 C0/DEL、删除
`mihomo_rules` 导入别名、AI 单密钥测试 fetch seam、TVBox 预览 20 目标/20s deadline、
补资源/聚合/A15 真并发 CAS 与 A14 并发用例。

## 2. 路由清单

| 域 | 注册数 | 说明 |
| --- | --- | --- |
| resources | 24 | R1-R16、R18-R25；`PUT .../ai-budget`（R17）不注册，405 + `Allow: GET` |
| aggregates | 17 | A1-A17，含新增 `POST .../actions/prepare-links` 与 `POST .../links` |
| subscriptions | 9 | S1-S9，`{id}` 为确定性派生不可变 ID |
| notifications | 8 | N1-N8，含草稿测试 `POST /notification-channels/actions/test` |

## 3. 旧 → 新不兼容（摘要）

| 旧 | 新 |
| --- | --- |
| `/api/*` 管理路径 | `/api/v1/*`；旧路径在新应用 404，无别名/重定向 |
| `{items}` / `{resource}` / 裸对象 / `{ok:true}` | `{data}` / `{data,pagination}`；删除 204；创建 201+Location |
| 聚合列表/详情 `accessToken` 明文、`stats.hasAccessToken` | 一律不返回 token；顶层 `hasAccessToken`；完整 URL 只由 `POST /aggregates/{id}/links` 返回 |
| `GET profile/preview|download` 自动创建隐藏链接 | GET 只读；`POST .../actions/prepare-links` 或保存时创建；download 缺链接 409 |
| 资源 `GET /:id/ai-key` 读旧单密钥列 | `POST /:id/secrets/ai-key/reveal` 读 `ai_upstream_keys` 第一把启用密钥；审计 + no-store |
| 资源 `PUT /:id/ai-budget` 永久 400 | 不注册；405 `Allow: GET`；GET 仍只读 |
| 订阅名称 `(.+)` 可跨 `/` | 只接受 `sub_` + sha256 base64url 不可变 ID；名称不参与路由；改名 422 |
| 订阅 `accessTokenMask` / `oneTimeLink` | 只 `hasAccessToken`；链接只由 S9 返回体给出 |
| 聚合/通知 `PATCH enabled` | `PUT .../enabled`，body 必须严格布尔 |
| `revision`/`force` body 冲突 | ETag + If-Match；缺失/过期/`*`/多值/弱 412，不写库不审计 |
| 通知投递 `limit` | `page/pageSize`；`limit` 出现 422 |
| 通知渠道 `config`/密文/掩码字段 | `ChannelView` 白名单；只 `maskedTarget/hasSecret/meta` |
| 查询 snake_case / 宽松 `Number()`/`Boolean()` | camelCase、严格类型；未知 query/body 422 |

## 4. 数据适配

- `resources.ai_key` / `resources.access_token` / `aggregates.cached_content` / `aggregates.cached_at`
  不读不写；AI key 只走 `ai_upstream_keys`（密文 + `key_prefix`），快照元数据走
  `subscription_content_cache` / `aggregate_tvbox_cache`。
- 不新增表/列：三份测试分别断言 baseline 42 表、订阅 ID 不落表、迁移后资产集合一致。
- 2.10.2 夹具迁移验证保留：资源/聚合 ID 与 slug、聚合 `access_token`、`ai_upstream_keys`
  密文/前缀（可解密）、订阅名/states/tokens、通知配置密文、资源版本密文；源库 SHA 不变。
- 平台 crypto 只读加载 `secret.key`，缺失时写密文返回固定 500，不生成新 key。

## 5. 关键安全语义

- 聚合 token：列表/详情/创建/更新/预览/版本/错误体零 token；`POST .../links` 是唯一含 token
  URL 的显式管理员入口（no-store、审计不含 token/URL、30/60s）。
- GET 无副作用：A7/A8 只读，A8 缺链接 409 `links_not_prepared`，`details.missing` 有界脱敏；
  测试断言 DB/隐藏链接计数不变。
- 并发：条件 UPDATE `WHERE id=? AND revision=?`（changes=0 → 412）；A15 只改 enabled；
  A14 用 `json_set/json_remove(..., '$.budget')` 只改预算字段，冲突时只重读 revision 重试，
  不再整份 config 覆盖。资源创建/更新把密钥查重/上限/加密提前到写行之前，资源行与
  `ai_upstream_keys` 在同一 `BEGIN IMMEDIATE` 事务提交，409/500 不留下半写。
- 外呼：导入/同步/TVBox 预览/AI 单密钥测试/Sub-Store/通知投递均通过注入 seam 或既有
  SSRF 安全链；AI 密钥测试的 `fetchImpl` 从 `buildApp` 一路透传到 `fetchAiUpstream*`；
  TVBox 模板预览最多 20 个直播源且整次 20s deadline；测试 0 真实外网、0 真实通知。
- 导入上限：拉取阶段 4 MiB+1（超限映射 422），TVBox/规则/书源转换后的最终 `content`
  再按 UTF-8 4 MiB 复检，预览与同步都不落超限内容。
- 审计：全部写操作带 `request_id`；`b3b-helpers.writeAudit` 统一对 targetName 限长 100
  并剥 C0/DEL；detail 只含状态/数量/主机/格式，不含 token/密钥/密文/完整 URL/订阅上游地址。

## 6. 测试与门禁证据

- `node --no-warnings --test test/fastify-b3b-*.test.js` → tests 100 / pass 100 / fail 0（12 个文件）。
- 旧四域 + B1/B2/B3a 回归 → tests 634 / pass 634 / fail 0。
- AI 网关回归 → tests 269 / pass 259 / fail 0 / skipped 10。
- `npm test` → tests 3900 / pass 3862 / fail 0 / skipped 38，exit 0。
- `npm run gate:dev` → EXIT=0（9/9 步；ui:check 36 组合违规 0/豁免 0，无新增）。
- 详细命令、日志与 AC 对照见任务 `03-dev.md`。

## 7. 已知限制与残余

- 订阅 ID 为确定性派生（不落库）；若 B6 需要真正重命名且 ID 不变，须新增映射表并单独立项。
- `aggregates.access_token` 仍为库内明文（B1 L8 已登记）；B3b 不新增暴露面，后续收敛另立项。
- 聚合 token 明文下载/公开链接的鉴权本身不在 B3b 改动；只改变生成方式。
- A3 聚合预览对 Sub-Store 的集合写入沿用既有引擎语义；本地 DB 只读、不建隐藏链接。
- A5 412 之前可能已 `ensureSubstoreCollection`（外部引擎副作用），本地库/审计不写。
- S6 若引擎把订阅名改掉，会先完成引擎更新再返回 409；本地旧键残留，B6/B7 需知悉。
- 3.0 入口不启动 Sub-Store 引擎/通知派发/版本保留定时器；B7 切换时统一接线。
- `mihomo_rules` 写入/导入别名已删除；读取侧（normalize/view/payload）仍把历史行映射为
  `rules`，防迁移残留行，不作为新契约。
- `SUBSTORE_API_URL` 环境兜底仍在（显式注入优先）；测试/CI 应清空该 env。
- DNS rebinding、自定义通知渠道允许内网为既有产品取舍，B3b 未放大暴露面。
- B3a 旧门面方向（旧 token 访问 3.0 app）沿用 B3a 结论，转 B7 切换前复核。

## 8. B6 前端输入

- `web/src/lib/contracts/generated.ts`（不手改）与 `contracts/openapi.json`。
- 删除前端兜底：token 拼接/`accessTokenMask`/`secret-vault` 修补、公开路径 fallback、
  订阅名称路由、`limit`、PATCH enabled、GET 下载副作用、多形状错误解析。
- 聚合链接只调用 `POST .../links`；订阅只用 `id`；profile 下载前先 `prepare-links`。

## 9. 脱敏声明

本文、契约产物、测试与代码不含真实 API Key/token/私钥/App Secret/密文/真实公开 slug/域名/
生产路径；夹具与测试使用 `example.test`、TEST-NET、`127.0.0.1` 与合成哨兵。
