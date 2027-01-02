---
status: current
owner: dev
updated: 2026-12-17
canonical_for: ["api-reference"]
supersedes: []
---

# API 参考（v1）

> 本文档由 `scripts/api-reference.ts` 从 `contracts/openapi.json` 自动生成，请勿手动修改。
> 重新生成：`npm run api-reference:generate`（或 `npm run contract:generate`）。
> 漂移检查：`npm run contract:check`、`npm run api-reference:check`。

- OpenAPI 版本：`3.1.0`
- 标题：`Subdeck API (v1)`
- 契约版本：`4.42.0`（跟随 `package.json`）
- 作用域：管理 API `/api/v1`；公开聚合、AI 网关与 MCP 端点不在此契约内。

## 1. 认证

管理 API 默认使用管理员 Cookie 会话；受保护 /api/v1 路由也接受 Authorization 请求头携带 pat_ 前缀的访问令牌。出现 Authorization 头即进入 PAT 通道，无效/过期/吊销统一 401 且不回落 Cookie；PAT 不用于公开端点。各操作以 security 声明认证要求：公开认证端点无认证（security: []），Cookie-only 路由仅 sessionCookie，其余路由允许 sessionCookie 或 patBearer。

### 方案：`patBearer`

- 类型：`http`
- Scheme：`bearer`
- 令牌格式：`PAT`
- 说明：管理 API 访问令牌（pat_ 前缀 + 48 位 base62）；只读令牌仅允许 GET/HEAD，所有 PAT 禁止备份导出、secrets reveal、token/访问密钥创建轮换删除、主机安装资产、改密与 2FA、令牌管理。

### 方案：`sessionCookie`

- 类型：`apiKey`
- 位置：`cookie`
- 字段/头名称：`cd_session`
- 说明：管理员登录会话（CSRF/Origin 校验保持不变）。

### 认证通道与边界

- 管理员 Cookie 会话（`sessionCookie`，Cookie 名 `cd_session`）用于浏览器管理端；非 `GET`/`HEAD` 写请求继续校验 `Origin` 与 `Sec-Fetch-Site`，并保持 CSRF 保护。
- 管理 API 也接受 PAT：请求头 `Authorization: Bearer pat_<token>`。受保护的 `/api/v1` 路由只要出现 `Authorization` 请求头即进入 PAT 通道；无效、过期、吊销或格式错误统一返回 `401`，不回落 Cookie 会话。
- 只读 PAT 仅允许 `GET`/`HEAD`；所有 PAT 禁止备份导出、secrets reveal、token/访问密钥创建轮换删除、主机安装资产、改密与 2FA、令牌管理等敏感路由（高敏感路由一律返回 `403`）。PAT 不用于公开端点。
- 公开聚合、AI 网关、公开上报与状态页端点不走管理员会话/PAT，按各自访问令牌或公开规则鉴权。

## 2. 错误模型

错误响应统一使用 `ApiError` 结构：

```json
{
  "error": {
    "code": "<string>",
    "message": "<string>",
    "fieldErrors": [
      {
        "path": "<string>",
        "message": "<string>"
      }
    ],
    "requestId": "<string>",
    "details": {
      "parameter": "<string>",
      "index": 0,
      "length": 1,
      "missing": [
        "<string>"
      ],
      "status": "queued",
      "activeRunId": "<string>"
    }
  }
}
```

- `error.code`：稳定的机器可读错误码；`error.message`：面向用户的中文说明。
- `error.fieldErrors`：参数校验失败时的字段路径与说明数组（`path`、`message`）。
- `error.requestId`：请求标识，便于对照日志排查。
- `error.details`：可选详情对象（如 `parameter`、`index`、`length`、`missing`、`status`、`activeRunId`、`type`、`reasons`、`reason`、`nextAllowedAt`、`tool`）。

常见状态码语义：

| 状态码 | 语义 |
| --- | --- |
| `400` | 请求格式错误 |
| `401` | 未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误） |
| `403` | 来源校验失败、权限不足或 PAT 访问高敏感路由 |
| `405` | 方法不被允许（响应带 Allow） |
| `409` | 状态冲突 |
| `413` | 请求体过大 |
| `415` | 不支持的内容类型 |
| `422` | 参数校验失败（fieldErrors 给出字段路径） |
| `429` | 请求过于频繁；Retry-After 仅在响应头，不进入响应体 |
| `500` | 服务器内部错误 |
| `502` | 上游服务错误（固定安全文案） |
| `504` | 上游服务超时（固定安全文案） |

- `429` 的 `Retry-After` 只通过响应头返回，不出现在响应体中。
- `ApiError` 与 `FieldError` 的字段定义来自 `contracts/openapi.json` 的 `components.schemas`。

## 3. 操作摘要

本文覆盖 `contracts/openapi.json` 中全部 229 条路径、286 条操作，按模块分组（同组按路径与方法排序）。

### aggregates（聚合）

#### `GET /api/v1/aggregates` — `aggregatesList`

- 摘要：聚合列表
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `kind`（string，可选）；`query` 参数 `enabled`（string，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AggregateListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates` — `aggregatesCreate`

- 摘要：创建聚合
- 参数：无
- 请求体：`AggregateCreate`（`application/json`，必填）
- 响应：
  - `201`：`AggregateMutationResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/preview` — `aggregatesPreview`

- 摘要：预览聚合输出
- 参数：无
- 请求体：`AggregateCreate`（`application/json`，必填）
- 响应：
  - `200`：`AggregatePreviewResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `GET /api/v1/aggregates/{id}` — `aggregateGet`

- 摘要：聚合详情
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/aggregates/{id}` — `aggregateUpdate`

- 摘要：更新聚合（If-Match）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateUpdate`（`application/json`，必填）
- 响应：
  - `200`：`AggregateMutationResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/aggregates/{id}` — `aggregateDelete`

- 摘要：删除聚合（If-Match）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `412`：`ApiError`（错误响应）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/{id}/actions/prepare-links` — `aggregatePrepareLinks`

- 摘要：准备隐藏订阅链接
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateEmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`AggregatePrepareLinksResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/ai-budget` — `aggregateAiBudgetGet`

- 摘要：聚合 AI 预算（只读）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateBudgetResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/aggregates/{id}/ai-budget` — `aggregateAiBudgetUpdate`

- 摘要：更新聚合 AI 预算
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateBudgetUpdate`（`application/json`，必填）
- 响应：
  - `200`：`AggregateBudgetResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/aggregates/{id}/content-cache` — `aggregateClearContentCache`

- 摘要：清除订阅内容快照
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/aggregates/{id}/enabled` — `aggregateSetEnabled`

- 摘要：启停聚合（If-Match）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateEnabledUpdate`（`application/json`，必填）
- 响应：
  - `200`：`AggregateStateResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/keys` — `aggregateKeysList`

- 摘要：聚合访问密钥列表（掩码）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateKeysResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/{id}/keys` — `aggregateKeyCreate`

- 摘要：新建访问密钥（明文只返回一次）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateKeyCreate`（`application/json`，必填）
- 响应：
  - `201`：`AggregateKeySecretResponse`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `PATCH /api/v1/aggregates/{id}/keys/{keyId}` — `aggregateKeyUpdate`

- 摘要：编辑密钥名称/备注/配额
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `keyId`（string，必填）
- 请求体：`AggregateKeyUpdate`（`application/json`，必填）
- 响应：
  - `200`：`AggregateKeyUpdateResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/aggregates/{id}/keys/{keyId}` — `aggregateKeyDelete`

- 摘要：删除访问密钥
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `keyId`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PATCH /api/v1/aggregates/{id}/keys/{keyId}/enabled` — `aggregateKeySetEnabled`

- 摘要：启停访问密钥
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `keyId`（string，必填）
- 请求体：`AggregateKeyEnabledUpdate`（`application/json`，必填）
- 响应：
  - `200`：`AggregateKeyUpdateResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/{id}/keys/{keyId}/link` — `aggregateKeyLink`

- 摘要：复制密钥专属受保护链接（写审计）
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `keyId`（string，必填）
- 请求体：`AggregateLinkRequest`（`application/json`，必填）
- 响应：
  - `200`：`AggregateKeyLinkResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/{id}/keys/{keyId}/rotate` — `aggregateKeyRotate`

- 摘要：轮换访问密钥（旧值立即失效）
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `keyId`（string，必填）
- 请求体：`AggregateKeyRotate`（`application/json`，必填）
- 响应：
  - `200`：`AggregateKeySecretResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/aggregates/{id}/links` — `aggregateLink`

- 摘要：生成完整公开链接
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateLinkRequest`（`application/json`，必填）
- 响应：
  - `200`：`AggregateLinkResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/profile/download` — `aggregateProfileDownload`

- 摘要：整包下载（只读）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateProfileDownloadResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/profile/preview` — `aggregateProfilePreview`

- 摘要：整包预览（只读）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateProfilePreviewResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/speedtest` — `aggregateSpeedtestView`

- 摘要：查询测速状态与每节点最近结果
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateSpeedtestViewResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/{id}/speedtest` — `aggregateSpeedtestTrigger`

- 摘要：触发聚合节点测速（后台作业）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateEmptyBody`（`application/json`，必填）
- 响应：
  - `202`：`AggregateSpeedtestTriggerResponse`（已接受）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/speedtest/history` — `aggregateSpeedtestHistory`

- 摘要：查询单节点最近测速记录
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `name`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateSpeedtestHistoryResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/{id}/speedtest/retest` — `aggregateSpeedtestRetest`

- 摘要：重测单个节点
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AggregateSpeedtestRetestBody`（`application/json`，必填）
- 响应：
  - `202`：`AggregateSpeedtestRetestResponse`（已接受）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/versions` — `aggregateVersionsList`

- 摘要：聚合版本列表
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AggregateVersionListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/versions/diff` — `aggregateVersionDiff`

- 摘要：聚合版本差异
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `from`（integer，可选）；`query` 参数 `to`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AggregateDiffResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/aggregates/{id}/versions/{versionId}` — `aggregateVersionGet`

- 摘要：聚合版本详情（脱敏配置文本）
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `versionId`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateVersionDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/aggregates/{id}/versions/{versionId}/actions/restore` — `aggregateVersionRestore`

- 摘要：恢复聚合版本（If-Match）
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `versionId`（string，必填）
- 请求体：`AggregateEmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`AggregateRestoreResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### ai（AI 网关）

#### `POST /api/v1/ai/models/actions/fetch` — `aiModelFetch`

- 摘要：拉取上游模型列表
- 参数：无
- 请求体：`AiModelFetchRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiModelFetchResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `POST /api/v1/ai/models/actions/test` — `aiModelTest`

- 摘要：AI 模型连通性测试
- 参数：无
- 请求体：`AiModelTestRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiModelTestResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `POST /api/v1/ai/pricing/preview` — `aiPricingPreview`

- 摘要：计费表达式试算
- 参数：无
- 请求体：`PricingPreviewRequest`（`application/json`，必填）
- 响应：
  - `200`：`PricingPreviewResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai/sampling/clear` — `aiSamplingClear`

- 摘要：清空 AI 采样数据（Cookie-only）
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`AiSamplingClearResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai/sampling/config` — `aiSamplingConfigGet`

- 摘要：AI 采样配置（Cookie-only）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`AiSamplingConfigResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/ai/sampling/config` — `aiSamplingConfigUpdate`

- 摘要：保存 AI 采样配置（Cookie-only）
- 参数：无
- 请求体：`AiSamplingConfigUpdate`（`application/json`，必填）
- 响应：
  - `200`：`AiSamplingConfigResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai/sampling/samples` — `aiSamplingSampleList`

- 摘要：AI 采样列表（Cookie-only）
- 参数：`query` 参数 `range`（string，可选）；`query` 参数 `aggregate`（string，可选）；`query` 参数 `model`（string，可选）；`query` 参数 `result`（string，可选）；`query` 参数 `errorCategory`（string，可选）；`query` 参数 `q`（string，可选）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiSamplingListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai/sampling/samples/{id}` — `aiSamplingSampleGet`

- 摘要：AI 采样详情（Cookie-only）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiSamplingSampleResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai/usage` — `aiUsage`

- 摘要：AI 预算用量报表（只读）
- 参数：`query` 参数 `scope`（string，可选）；`query` 参数 `period`（string，可选）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiUsageResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai/usage/export` — `aiUsageExport`

- 摘要：导出 AI 用量聚合报表 CSV
- 参数：`query` 参数 `section`（string，可选）；`query` 参数 `scope`（string，可选）；`query` 参数 `period`（string，可选）；`query` 参数 `range`（string，可选）；`query` 参数 `tzMinutes`（integer，可选）；`query` 参数 `channel`（string，可选）；`query` 参数 `model`（string，可选）；`query` 参数 `aggregateId`（integer，可选）；`query` 参数 `keyId`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`CsvExport`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai/usage/keys` — `aiUsageKeys`

- 摘要：AI 按访问密钥用量报表（只读）
- 参数：`query` 参数 `range`（string，可选）；`query` 参数 `aggregateId`（integer，可选）；`query` 参数 `keyId`（integer，可选）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiUsageKeysResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### ai-workbench

#### `GET /api/v1/ai-workbench/capabilities` — `aiWorkbenchCapabilities`

- 摘要：AI 能力注册表只读列表
- 参数：无
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchCapabilityListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PATCH /api/v1/ai-workbench/capabilities/{toolName}` — `aiWorkbenchCapabilityOverride`

- 摘要：管理员能力覆盖（启停 / 描述覆盖 / 角色可见性；写能力显式启用入口）
- 参数：`path` 参数 `toolName`（string，必填）
- 请求体：`AiWorkbenchCapabilityOverrideRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchCapabilityOverrideResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/config` — `aiWorkbenchConfigGet`

- 摘要：读取工作台模型配置（只回地址、模型、密钥布尔与掩码）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchConfigResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/ai-workbench/config` — `aiWorkbenchConfigUpdate`

- 摘要：保存工作台模型配置（改地址须重填密钥；审计不含密钥值）
- 参数：无
- 请求体：`AiWorkbenchConfigUpdateRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchConfigUpdateResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/config/test` — `aiWorkbenchConfigTest`

- 摘要：测试已保存的工作台模型连接（空请求体，只测已存配置）
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`AiTestResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `GET /api/v1/ai-workbench/conversations` — `aiWorkbenchConversationList`

- 摘要：工作台会话列表（游标分页）
- 参数：`query` 参数 `limit`（integer，可选）；`query` 参数 `cursor`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchConversationListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/conversations` — `aiWorkbenchConversationCreate`

- 摘要：新建工作台会话
- 参数：无
- 请求体：`AiWorkbenchConversationCreateRequest`（`application/json`，必填）
- 响应：
  - `201`：`AiWorkbenchConversationResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/conversations/{id}` — `aiWorkbenchConversationGet`

- 摘要：工作台会话详情（含消息时间线）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchConversationDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/ai-workbench/conversations/{id}` — `aiWorkbenchConversationDelete`

- 摘要：删除工作台会话（级联消息并中止在途运行）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/conversations/{id}/export` — `aiWorkbenchConversationExport`

- 摘要：导出会话为脱敏 Markdown（服务端清洗链、1 MiB 上限、成功写审计）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：string（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/conversations/{id}/messages` — `aiWorkbenchMessageCreate`

- 摘要：发送消息并创建运行（202 返回运行视图）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AiWorkbenchMessageCreateRequest`（`application/json`，必填）
- 响应：
  - `202`：`AiWorkbenchRunResponse`（已接受）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/external-tools` — `aiWorkbenchExternalToolsList`

- 摘要：列出外部 MCP 工具候选与角色授权状态（安全窄投影、零外呼/零解密/零写库）
- 参数：`query` 参数 `agentId`（integer，必填）；`query` 参数 `serverId`（integer，可选）；`query` 参数 `cursor`（string，可选）；`query` 参数 `limit`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchExternalToolsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/ai-workbench/external-tools/grants` — `aiWorkbenchExternalToolsGrantsUpdate`

- 摘要：全量替换角色的外部 MCP 工具授权（封闭体、单事务原子、幂等、写审计）
- 参数：无
- 请求体：`AiWorkbenchExternalToolsGrantsUpdateRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchExternalToolsGrantsUpdateResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/feedback` — `aiWorkbenchFeedbackList`

- 摘要：反馈列表（按消息编号倒序游标分页）与全局汇总
- 参数：`query` 参数 `rating`（string，可选）；`query` 参数 `agentId`（integer，可选）；`query` 参数 `limit`（integer，可选）；`query` 参数 `cursor`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchFeedbackListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/access-errors` — `aiWorkbenchForensicAccessErrors`

- 摘要：访问错误与回退命中取证（按时间窗）
- 参数：`query` 参数 `range`（enum，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicAccessErrorsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/ai-budget-status` — `aiWorkbenchBudgetStatus`

- 摘要：按角色与用途的预算状态（聚合 / 密钥计数 / 模型 / 角色）
- 参数：`query` 参数 `scope`（enum，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchBudgetStatusResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/ai-failures` — `aiWorkbenchForensicAiFailures`

- 摘要：AI 网关失败序列与聚合×模型熔断状态取证
- 参数：`query` 参数 `range`（enum，可选）；`query` 参数 `aggregateId`（integer，可选）；`query` 参数 `model`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicAiFailuresResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/ai-spend-anomaly` — `aiWorkbenchBudgetSpendAnomaly`

- 摘要：异常消费探测（基线对比 / 固定阈值 / 只读）
- 参数：`query` 参数 `days`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchBudgetSpendAnomalyResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/ai-usage-analysis` — `aiWorkbenchBudgetUsageAnalysis`

- 摘要：AI 用量趋势与调用质量分析（窗口 / 构成 / 质量 / 固定码建议）
- 参数：`query` 参数 `days`（integer，可选）；`query` 参数 `aggregateId`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchBudgetUsageAnalysisResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/chaos-ai-failover` — `aiWorkbenchChaosAiFailover`

- 摘要：AI 故障转移混沌自检（4 场景沙箱演练 / 只读评估）
- 参数：`query` 参数 `aggregateId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchChaosAiFailoverResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/chaos-notification-retry` — `aiWorkbenchChaosNotificationRetry`

- 摘要：通知重试混沌自检（4 场景沙箱演练 / 只读评估）
- 参数：`query` 参数 `channelId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchChaosNotificationRetryResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/chaos-subscription` — `aiWorkbenchChaosSubscription`

- 摘要：订阅快照回退混沌自检（5 场景沙箱演练 / 只读评估）
- 参数：`query` 参数 `aggregateId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchChaosSubscriptionResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/client-ai-gateway` — `aiWorkbenchClientAiGateway`

- 摘要：AI 网关兼容客户端视角模拟（OpenAI / Anthropic 模型清单）
- 参数：`query` 参数 `aggregateId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchClientAiGatewayResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/client-legado` — `aiWorkbenchClientLegado`

- 摘要：Legado 书源客户端视角模拟（状态 / 格式 / 书源计数与响应头核对）
- 参数：`query` 参数 `aggregateId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchClientLegadoResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/client-mcp` — `aiWorkbenchClientMcp`

- 摘要：MCP 客户端视角模拟（匿名探针 / 初始化 / 工具清单分页计数）
- 参数：`query` 参数 `targetType`（enum，必填）；`query` 参数 `targetId`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchClientMcpResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/client-mihomo` — `aiWorkbenchClientMihomo`

- 摘要：mihomo 客户端视角模拟（profile 整包状态 / 格式 / 计数）
- 参数：`query` 参数 `aggregateId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchClientMihomoResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/client-tvbox` — `aiWorkbenchClientTvbox`

- 摘要：TVBox 客户端视角模拟（多仓与单仓状态 / 格式 / 计数 / 快照提示）
- 参数：`query` 参数 `aggregateId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchClientTvboxResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/config-changes` — `aiWorkbenchForensicConfigChanges`

- 摘要：配置变更时间线（按时间窗，含对象 / 动作 / 操作者 / 来源）
- 参数：`query` 参数 `range`（enum，可选）；`query` 参数 `objectType`（enum，可选）；`query` 参数 `objectId`（integer，可选）；`query` 参数 `subscriptionId`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicConfigChangesResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/config-diff` — `aiWorkbenchForensicConfigDiff`

- 摘要：配置版本对比（资源行级差异 / 聚合字段类别与前后字节数）
- 参数：`query` 参数 `objectType`（enum，必填）；`query` 参数 `id`（integer，必填）；`query` 参数 `fromVersionNo`（integer，必填）；`query` 参数 `toVersionNo`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicConfigDiffResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/config-impact` — `aiWorkbenchForensicConfigImpact`

- 摘要：配置影响分析（引用聚合 / 公开链接 / 缓存 / 绑定令牌计数）
- 参数：`query` 参数 `objectType`（enum，必填）；`query` 参数 `id`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicConfigImpactResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/diagnose` — `aiWorkbenchForensicDiagnose`

- 摘要：确定性全链路诊断（时间线 / 判定 / 根因 / 修复步骤）
- 参数：`query` 参数 `range`（enum，必填）；`query` 参数 `objectType`（enum，可选）；`query` 参数 `objectId`（integer，可选）；`query` 参数 `subscriptionId`（string，可选）；`query` 参数 `hint`（enum，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicDiagnoseResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/mcp-checks` — `aiWorkbenchForensicMcpChecks`

- 摘要：MCP 服务器与聚合成员最近检查状态
- 参数：`query` 参数 `serverId`（integer，可选）；`query` 参数 `aggregationId`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicMcpChecksResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/notification-channels` — `aiWorkbenchForensicsNotificationChannels`

- 摘要：通知渠道只读窄投影（编号 / 名称 / 类型 / 启用 / 可发送）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicsNotificationChannelsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/object-history` — `aiWorkbenchForensicObjectHistory`

- 摘要：对象变更历史（版本记录 + 审计轨迹）
- 参数：`query` 参数 `range`（enum，可选）；`query` 参数 `objectType`（enum，必填）；`query` 参数 `objectId`（integer，可选）；`query` 参数 `subscriptionId`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicObjectHistoryResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/status-event` — `aiWorkbenchForensicStatusEvent`

- 摘要：状态页事件详情（字段 / 更新 / 监控状态变化）
- 参数：`query` 参数 `eventId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicStatusEventResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/forensics/subscription-checks` — `aiWorkbenchForensicSubscriptionChecks`

- 摘要：订阅拉取与体检记录取证（按时间窗）
- 参数：`query` 参数 `range`（enum，可选）；`query` 参数 `subscriptionId`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchForensicSubscriptionChecksResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/knowledge/search` — `aiWorkbenchKnowledgeSearch`

- 摘要：知识块只读检索（工具与管理调试共用同一检索函数）
- 参数：`query` 参数 `q`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchKnowledgeSearchResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/ai-workbench/messages/{id}/feedback` — `aiWorkbenchMessageFeedbackSet`

- 摘要：提交或覆盖助手回答反馈（赞 / 踩 + 原因码 + 备注）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AiWorkbenchMessageFeedbackSetRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchFeedbackResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/ai-workbench/messages/{id}/feedback` — `aiWorkbenchMessageFeedbackClear`

- 摘要：清除助手回答反馈（无反馈仍 204）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/outputs` — `aiWorkbenchOutputList`

- 摘要：产出列表（全部行，编号倒序；不含定义正文与投递配置）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchOutputListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/outputs/{id}` — `aiWorkbenchOutputGet`

- 摘要：产出详情（含定义、投递配置与最近生成物；写操作一律经提案）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchOutputDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/outputs/{id}/readings` — `aiWorkbenchOutputReadings`

- 摘要：看板组件只读读数（受控指标键与时间窗，不接受查询参数）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchOutputReadingsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/proposals` — `aiWorkbenchProposalList`

- 摘要：提案列表（摘要投影，不含快照正文）
- 参数：`query` 参数 `status`（string，可选）；`query` 参数 `conversationId`（integer，可选）；`query` 参数 `runId`（integer，可选）；`query` 参数 `limit`（integer，可选）；`query` 参数 `cursor`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchProposalListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/proposals/{id}` — `aiWorkbenchProposalGet`

- 摘要：提案详情（不回传快照正文）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchProposalResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/proposals/{id}/approve` — `aiWorkbenchProposalApprove`

- 摘要：批准提案并同步执行（高危提案需严格布尔 confirm）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AiWorkbenchProposalApproveRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchProposalResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/proposals/{id}/cancel` — `aiWorkbenchProposalCancel`

- 摘要：取消待确认提案
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AiWorkbenchProposalDecideRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchProposalResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/proposals/{id}/reject` — `aiWorkbenchProposalReject`

- 摘要：拒绝待审批提案
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AiWorkbenchProposalDecideRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchProposalResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/roles` — `aiWorkbenchRoleList`

- 摘要：角色管理列表（全字段、含停用角色、按 id 升序）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchRolesResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/roles` — `aiWorkbenchRoleCreate`

- 摘要：创建自定义角色（字段校验、可见性残留检查与审计）
- 参数：无
- 请求体：`AiWorkbenchRoleCreateRequest`（`application/json`，必填）
- 响应：
  - `201`：`AiWorkbenchRoleResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PATCH /api/v1/ai-workbench/roles/{id}` — `aiWorkbenchRoleUpdate`

- 摘要：更新角色（部分更新、改名级联可见性、expectedRevision 乐观锁）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AiWorkbenchRoleUpdateRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchRoleResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/ai-workbench/roles/{id}` — `aiWorkbenchRoleDelete`

- 摘要：删除自定义角色（内置保护、被触发器引用拒绝、不触碰可见性名单）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/runs` — `aiWorkbenchRunList`

- 摘要：运行历史列表（按会话与状态过滤，游标分页）
- 参数：`query` 参数 `conversationId`（integer，可选）；`query` 参数 `status`（string，可选）；`query` 参数 `triggerId`（integer，可选）；`query` 参数 `limit`（integer，可选）；`query` 参数 `cursor`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchRunListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/runs/{id}` — `aiWorkbenchRunGet`

- 摘要：运行详情（含输入原文、诊断结论与预算用量）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchRunDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/runs/{id}/events` — `aiWorkbenchRunEvents`

- 摘要：运行事件流（SSE，Last-Event-ID 或 after 断线续传）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `after`（integer，可选）
- 请求体：无
- 响应：
  - `200`：string（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/runs/{id}/plan` — `aiWorkbenchRunPlanGet`

- 摘要：运行的计划视图（有序步骤、派生状态与可否整体确认）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchPlanResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/runs/{id}/plan/approve` — `aiWorkbenchRunPlanApprove`

- 摘要：整体确认计划并同步按顺序执行待处理步骤（confirm 严格布尔）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`AiWorkbenchPlanApproveRequest`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchPlanResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/ai-workbench/runs/{id}/stop` — `aiWorkbenchRunStop`

- 摘要：中止运行（立即返回，不等待在途调用）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`AiWorkbenchRunStopResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/runs/{id}/tool-calls` — `aiWorkbenchToolCallList`

- 摘要：工具调用分批读取（游标分页）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `cursor`（integer，可选）；`query` 参数 `limit`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchToolCallListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/triggers` — `aiWorkbenchTriggerList`

- 摘要：触发器列表（全部行，编号倒序；不含模板与配置正文）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchTriggerListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/ai-workbench/triggers/{id}` — `aiWorkbenchTriggerGet`

- 摘要：触发器详情（含提示词模板与投递 / 去重 / 过滤配置；修改一律经提案）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AiWorkbenchTriggerDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### auth（认证）

#### `POST /api/v1/auth/login` — `authLogin`

- 摘要：管理员登录（启用两步验证时返回挑战）
- 参数：无
- 请求体：`LoginRequest`（`application/json`，必填）
- 响应：
  - `200`：`AuthLoginResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/auth/login/2fa` — `authLoginTwoFactor`

- 摘要：两步验证登录
- 参数：无
- 请求体：`LoginTwoFactorRequest`（`application/json`，必填）
- 响应：
  - `200`：`LoginTwoFactorResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/auth/logout` — `authLogout`

- 摘要：管理员登出（幂等）
- 参数：无
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `400`：`ApiError`（请求格式错误）
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/auth/me` — `authMe`

- 摘要：当前会话与初始化状态
- 参数：无
- 请求体：无
- 响应：
  - `200`：`MeResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/auth/setup` — `authSetup`

- 摘要：首次初始化管理员账号
- 参数：无
- 请求体：`SetupRequest`（`application/json`，必填）
- 响应：
  - `201`：`AuthUserResponse`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### book-source-checks（书源体检）

#### `GET /api/v1/book-source-checks` — `bookSourceCheckList`

- 摘要：书源体检概览
- 参数：`query` 参数 `status`（string，可选）；`query` 参数 `collectionId`（integer，可选）；`query` 参数 `q`（string，可选）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`BookSourceListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/book-source-checks/aggregate-preview` — `bookSourceCheckAggregatePreview`

- 摘要：书源聚合健康预览
- 参数：`query` 参数 `mode`（string，可选）；`query` 参数 `resourceIds`（array，可选）；`query` 参数 `healthFilter`（string，可选）
- 请求体：无
- 响应：
  - `200`：`BookSourceAggregateResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/book-source-checks/estimate` — `bookSourceCheckEstimate`

- 摘要：书源体检范围预估
- 参数：`query` 参数 `mode`（string，可选）；`query` 参数 `resourceIds`（array，可选）
- 请求体：无
- 响应：
  - `200`：`BookSourceEstimateResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/book-source-checks/{hash}` — `bookSourceCheckDetail`

- 摘要：书源体检详情与历史
- 参数：`path` 参数 `hash`（string，必填）
- 请求体：无
- 响应：
  - `200`：`BookSourceDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/book-source-checks/{hash}/actions/check` — `bookSourceCheckSingle`

- 摘要：单条书源同步复检
- 参数：`path` 参数 `hash`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`BookSourceSingleResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### check-runs（检查任务）

#### `GET /api/v1/check-runs` — `checkRunList`

- 摘要：体检作业列表
- 参数：`query` 参数 `type`（string，可选）；`query` 参数 `status`（string，可选）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`CheckRunListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/check-runs` — `checkRunCreate`

- 摘要：创建体检作业（三类型统一）
- 参数：无
- 请求体：`CheckRunCreateRequest`（`application/json`，必填）
- 响应：
  - `202`：`CheckRunResponse`（已接受）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `GET /api/v1/check-runs/{id}` — `checkRunGet`

- 摘要：体检作业详情
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`CheckRunResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/check-runs/{id}/actions/cancel` — `checkRunCancel`

- 摘要：取消体检作业（cancelled 幂等）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`CheckRunResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/check-runs/{id}/export` — `checkRunExport`

- 摘要：导出书源体检 CSV
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `format`（string，必填）；`query` 参数 `status`（string，可选）
- 请求体：无
- 响应：
  - `200`：`CsvExport`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### extensions

#### `GET /api/v1/extensions/plugins` — `pluginHostList`

- 摘要：插件列表与统计（仅管理员 Cookie 会话）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`PluginHostListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins` — `pluginHostInstall`

- 摘要：安装插件（Git JSON 或 multipart 上传，需风险确认）
- 参数：无
- 请求体：`PluginHostInstallRequest`（`application/json`，必填）
- 响应：
  - `201`：`PluginHostDetailResponse`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `POST /api/v1/extensions/plugins/check-updates` — `pluginHostCheckUpdates`

- 摘要：检查 Git 来源插件更新（可选 autoApply）
- 参数：无
- 请求体：`PluginHostCheckUpdatesRequest`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostCheckUpdatesResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `POST /api/v1/extensions/plugins/preview` — `pluginHostPreview`

- 摘要：预览插件（Git JSON 或 multipart 上传，无副作用）
- 参数：无
- 请求体：`PluginHostPreviewRequest`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostPreviewResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `GET /api/v1/extensions/plugins/{id}` — `pluginHostGet`

- 摘要：插件详情（不含密钥值）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/extensions/plugins/{id}` — `pluginHostUninstall`

- 摘要：卸载插件（需输入插件名称确认；默认保留数据）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`PluginHostUninstallRequest`（`application/json`，必填）
- 响应：
  - `204`：无响应体（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins/{id}/actions/disable` — `pluginHostDisable`

- 摘要：禁用插件（先优雅停止；保留配置与数据）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins/{id}/actions/enable` — `pluginHostEnable`

- 摘要：启用插件（不自动启动）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins/{id}/actions/restart` — `pluginHostRestart`

- 摘要：重启插件
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins/{id}/actions/start` — `pluginHostStart`

- 摘要：启动插件
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins/{id}/actions/stop` — `pluginHostStop`

- 摘要：停止插件（保留配置与数据）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/extensions/plugins/{id}/config` — `pluginHostConfigGet`

- 摘要：读取配置（密码只返回是否已设置）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`PluginHostConfigResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/extensions/plugins/{id}/config` — `pluginHostConfigUpdate`

- 摘要：保存配置（密码省略保留、null 清除；可选重启）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`PluginHostConfigRequest`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostConfigResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/extensions/plugins/{id}/display-name` — `pluginHostDisplayNameUpdate`

- 摘要：设置插件自定义显示名（null 或空串清空恢复默认；不改 id/路由）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`PluginHostDisplayNameRequest`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/extensions/plugins/{id}/logs` — `pluginHostLogs`

- 摘要：查询插件日志（脱敏；默认 200 上限 1000）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `level`（string，可选）；`query` 参数 `limit`（integer，可选）；`query` 参数 `before`（string，可选）
- 请求体：无
- 响应：
  - `200`：`PluginHostLogsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/extensions/plugins/{id}/logs/download` — `pluginHostLogsDownload`

- 摘要：下载当前日志（附件，已脱敏，≤5 MiB）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：string（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins/{id}/rollback` — `pluginHostRollback`

- 摘要：回滚到上一版本（数据版本降低需确认）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`PluginHostRollbackRequest`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/extensions/plugins/{id}/settings` — `pluginHostSettingsUpdate`

- 摘要：更新自动更新/自动重启开关
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`PluginHostSettingsRequest`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/extensions/plugins/{id}/ui-token` — `pluginHostUiToken`

- 摘要：签发插件页面短期 token（TTL 300 秒）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`PluginHostTokenResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/extensions/plugins/{id}/upgrade` — `pluginHostUpgrade`

- 摘要：升级插件（Git JSON 或 multipart 上传；失败自动回滚）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`PluginHostUpgradeRequest`（`application/json`，必填）
- 响应：
  - `200`：`PluginHostDetailResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

### hosts（主机监控）

#### `GET /api/v1/hosts` — `hostsList`

- 摘要：主机列表（分页 + 搜索/筛选/排序 + 汇总）
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）；`query` 参数 `group`（string，可选）；`query` 参数 `status`（string，可选）；`query` 参数 `tag`（string，可选）；`query` 参数 `expiry`（string，可选）；`query` 参数 `sort`（string，可选）
- 请求体：无
- 响应：
  - `200`：`B4HostListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/hosts` — `hostsCreate`

- 摘要：创建主机
- 参数：无
- 请求体：`B4HostCreate`（`application/json`，必填）
- 响应：
  - `201`：`B4HostResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `GET /api/v1/hosts/{id}` — `hostsGet`

- 摘要：主机详情
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`B4HostResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/hosts/{id}` — `hostsUpdate`

- 摘要：更新主机
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4HostUpdate`（`application/json`，必填）
- 响应：
  - `200`：`B4HostResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/hosts/{id}` — `hostsDelete`

- 摘要：删除主机（confirmName）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `confirmName`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/hosts/{id}/actions/install-command` — `hostsInstallCommand`

- 摘要：生成主机安装命令
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4HostInstallCommandRequest`（`application/json`，必填）
- 响应：
  - `200`：`B4HostInstallCommandResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/hosts/{id}/actions/install-link` — `hostsInstallLink`

- 摘要：生成一次性安装短链
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4HostInstallCommandRequest`（`application/json`，必填）
- 响应：
  - `200`：`B4HostInstallLinkResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/hosts/{id}/actions/rotate-token` — `hostsRotateToken`

- 摘要：轮换主机 token
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`B4HostRotateResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `GET /api/v1/hosts/{id}/install-script` — `hostsInstallScript`

- 摘要：下载主机安装脚本
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：string（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `GET /api/v1/hosts/{id}/metrics` — `hostsMetrics`

- 摘要：主机长期指标
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `range`（string，可选）；`query` 参数 `step`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`B4MetricsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `GET /api/v1/hosts/{id}/offline-package` — `hostsOfflinePackage`

- 摘要：下载主机离线安装包
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：string（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/hosts/{id}/secrets/token/reveal` — `hostsRevealToken`

- 摘要：读取主机 token 明文（审计 + no-store）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`B4HostTokenRevealResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

### logs（日志）

#### `GET /api/v1/logs/access` — `logsAccess`

- 摘要：访问日志查询
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `range`（string，可选）；`query` 参数 `kind`（string，可选）；`query` 参数 `status`（string，可选）；`query` 参数 `q`（string，可选）；`query` 参数 `model`（string，可选）；`query` 参数 `stream`（boolean，可选）；`query` 参数 `resourceId`（integer，可选）；`query` 参数 `resourceSlug`（string，可选）；`query` 参数 `channel`（string，可选）；`query` 参数 `accessKeyId`（integer，可选）；`query` 参数 `retried`（boolean，可选）；`query` 参数 `failover`（boolean，可选）；`query` 参数 `errorCategory`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AccessLogsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/logs/access/summary` — `accessLogSummary`

- 摘要：访问日志汇总（按路由形状与状态码类别）
- 参数：`query` 参数 `range`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AccessSummaryResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/logs/access/{id}/attribution` — `accessLogAttribution`

- 摘要：AI 访问日志失败链路归因
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AccessLogAttributionResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/logs/audit` — `logsAudit`

- 摘要：操作日志查询
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `range`（string，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`AuditLogsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/logs/audit/export` — `logsAuditExport`

- 摘要：操作日志导出 CSV
- 参数：`query` 参数 `range`（string，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：string（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### mcp（MCP）

#### `GET /api/v1/mcp/aggregations` — `mcpAggregationsList`

- 摘要：MCP 聚合列表
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_AGGREGATION_LIST_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/aggregations` — `mcpAggregationsCreate`

- 摘要：创建 MCP 聚合
- 参数：无
- 请求体：`MCP_AGGREGATION_CREATE`（`application/json`，必填）
- 响应：
  - `201`：`MCP_AGGREGATION_RESPONSE`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/aggregations/{id}` — `mcpAggregationsGet`

- 摘要：读取 MCP 聚合
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`MCP_AGGREGATION_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/mcp/aggregations/{id}` — `mcpAggregationsUpdate`

- 摘要：更新 MCP 聚合
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_AGGREGATION_UPDATE`（`application/json`，必填）
- 响应：
  - `200`：`MCP_AGGREGATION_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/mcp/aggregations/{id}` — `mcpAggregationsDelete`

- 摘要：删除 MCP 聚合（必须 confirm=true）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `confirm`（boolean，可选）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/aggregations/{id}/actions/check` — `mcpAggregationsCheck`

- 摘要：检查聚合全部成员
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_EMPTY_BODY`（`application/json`，必填）
- 响应：
  - `200`：`MCP_AGGREGATION_CHECK_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/aggregations/{id}/servers` — `mcpAggregationsMembersCreate`

- 摘要：创建聚合成员
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_MEMBER_CREATE`（`application/json`，必填）
- 响应：
  - `201`：`MCP_MEMBER_RESPONSE`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/mcp/aggregations/{id}/servers/{sid}` — `mcpAggregationsMembersUpdate`

- 摘要：更新聚合成员
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `sid`（string，必填）
- 请求体：`MCP_MEMBER_UPDATE`（`application/json`，必填）
- 响应：
  - `200`：`MCP_MEMBER_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/mcp/aggregations/{id}/servers/{sid}` — `mcpAggregationsMembersDelete`

- 摘要：删除聚合成员（204）
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `sid`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/aggregations/{id}/servers/{sid}/actions/check` — `mcpAggregationsMembersCheck`

- 摘要：检查单个聚合成员
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `sid`（string，必填）
- 请求体：`MCP_EMPTY_BODY`（`application/json`，必填）
- 响应：
  - `200`：`MCP_MEMBER_CHECK_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/aggregations/{id}/tokens` — `mcpAggregationsTokensList`

- 摘要：聚合 Token 列表（掩码）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_TOKEN_LIST_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/aggregations/{id}/tokens` — `mcpAggregationsTokensCreate`

- 摘要：创建聚合 Token（明文只返回一次）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_TOKEN_CREATE`（`application/json`，必填）
- 响应：
  - `201`：`MCP_TOKEN_CREATE_RESPONSE`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/aggregations/{id}/tools` — `mcpAggregationsToolsGet`

- 摘要：读取聚合成员工具开关（refresh 触发上游刷新）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `refresh`（boolean，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_AGGREGATION_TOOLS_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/mcp/aggregations/{id}/tools` — `mcpAggregationsToolsUpdate`

- 摘要：更新聚合成员工具开关
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_AGGREGATION_TOOLS_UPDATE`（`application/json`，必填）
- 响应：
  - `200`：`MCP_TOOLS_UPDATE_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/aggregations/{id}/versions` — `mcpAggregationsVersionsList`

- 摘要：MCP 聚合版本列表
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AggregateVersionListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/aggregations/{id}/versions/diff` — `mcpAggregationsVersionDiff`

- 摘要：MCP 聚合版本差异
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `from`（integer，可选）；`query` 参数 `to`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`AggregateDiffResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/aggregations/{id}/versions/{versionId}` — `mcpAggregationsVersionGet`

- 摘要：MCP 聚合版本详情（脱敏配置文本）
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `versionId`（string，必填）
- 请求体：无
- 响应：
  - `200`：`AggregateVersionDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/aggregations/{id}/versions/{versionId}/actions/restore` — `mcpAggregationsVersionRestore`

- 摘要：恢复 MCP 聚合版本（If-Match）
- 参数：`path` 参数 `id`（string，必填）；`path` 参数 `versionId`（string，必填）
- 请求体：`MCP_EMPTY_BODY`（`application/json`，必填）
- 响应：
  - `200`：`MCP_AGGREGATION_RESTORE_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/export` — `mcpExport`

- 摘要：导出 MCP 客户端配置（JSON，无文件名）
- 参数：`query` 参数 `target`（string，可选）；`query` 参数 `id`（integer，可选）；`query` 参数 `format`（string，可选）；`query` 参数 `plaintext`（boolean，可选）；`query` 参数 `confirm`（boolean，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_EXPORT_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/preview` — `mcpPreview`

- 摘要：Profile 工具预览
- 参数：`query` 参数 `profile`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_PREVIEW_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/profiles` — `mcpProfilesList`

- 摘要：内置 MCP Profile 列表
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_PROFILES_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/public-url` — `mcpPublicUrl`

- 摘要：MCP 公开地址信息
- 参数：无
- 请求体：无
- 响应：
  - `200`：`MCP_PUBLIC_URL_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/servers` — `mcpServersList`

- 摘要：MCP 服务器列表（内置项置顶）
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_SERVER_LIST_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/servers` — `mcpServersCreate`

- 摘要：创建 MCP 服务器
- 参数：无
- 请求体：`MCP_SERVER_CREATE`（`application/json`，必填）
- 响应：
  - `201`：`MCP_SERVER_RESPONSE`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/servers/{id}` — `mcpServersGet`

- 摘要：读取 MCP 服务器（id=0 为内置）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`MCP_SERVER_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/mcp/servers/{id}` — `mcpServersUpdate`

- 摘要：更新 MCP 服务器（id=0 只允许 enabled）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_SERVER_UPDATE`（`application/json`，必填）
- 响应：
  - `200`：`MCP_SERVER_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/mcp/servers/{id}` — `mcpServersDelete`

- 摘要：删除 MCP 服务器（204，撤销其 Token）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/servers/{id}/actions/check` — `mcpServersCheck`

- 摘要：检查 MCP 服务器
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_EMPTY_BODY`（`application/json`，必填）
- 响应：
  - `200`：`MCP_SERVER_CHECK_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/servers/{id}/actions/test-call` — `mcpServersTestCall`

- 摘要：管理员试调用资源服务器工具
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_TEST_CALL_BODY`（`application/json`，必填）
- 响应：
  - `200`：`MCP_TEST_CALL_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/servers/{id}/tokens` — `mcpServersTokensList`

- 摘要：资源服务器 Token 列表（掩码）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_TOKEN_LIST_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/servers/{id}/tokens` — `mcpServersTokensCreate`

- 摘要：创建资源服务器 Token（明文只返回一次）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_TOKEN_CREATE`（`application/json`，必填）
- 响应：
  - `201`：`MCP_TOKEN_CREATE_RESPONSE`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/servers/{id}/tools` — `mcpServersToolsGet`

- 摘要：读取资源服务器工具开关
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`MCP_RESOURCE_TOOLS_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/mcp/servers/{id}/tools` — `mcpServersToolsUpdate`

- 摘要：更新资源服务器工具开关
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_RESOURCE_TOOLS_UPDATE`（`application/json`，必填）
- 响应：
  - `200`：`MCP_TOOLS_UPDATE_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/tokens` — `mcpTokensList`

- 摘要：内置端点 Token 列表（固定 resource/0）
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_TOKEN_LIST_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/tokens` — `mcpTokensCreate`

- 摘要：创建内置端点 Token（明文只返回一次）
- 参数：无
- 请求体：`MCP_TOKEN_CREATE`（`application/json`，必填）
- 响应：
  - `201`：`MCP_TOKEN_CREATE_RESPONSE`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/mcp/tokens/{id}` — `mcpTokensRevoke`

- 摘要：吊销 Token（204，幂等）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/tokens/{id}/actions/rotate` — `mcpTokensRotate`

- 摘要：轮换 Token（新明文只返回一次）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`MCP_EMPTY_BODY`（`application/json`，必填）
- 响应：
  - `200`：`MCP_TOKEN_ROTATE_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/tokens/{id}/tools` — `mcpTokensTools`

- 摘要：Token 可见工具预览
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `profile`（string，可选）
- 请求体：无
- 响应：
  - `200`：`MCP_TOKEN_TOOLS_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/mcp/tools` — `mcpToolsGet`

- 摘要：内置 MCP 工具开关配置
- 参数：无
- 请求体：无
- 响应：
  - `200`：`MCP_BUILTIN_TOOLS_RESPONSE`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/mcp/tools` — `mcpToolsUpdate`

- 摘要：更新内置 MCP 工具开关
- 参数：无
- 请求体：`MCP_BUILTIN_TOOLS_UPDATE`（`application/json`，必填）
- 响应：
  - `200`：`MCP_TOOLS_UPDATE_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/mcp/tools/actions/reset` — `mcpToolsReset`

- 摘要：重置内置工具开关
- 参数：无
- 请求体：`MCP_EMPTY_BODY`（`application/json`，必填）
- 响应：
  - `200`：`MCP_TOOLS_RESET_RESPONSE`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### monitor-maintenance-windows（维护窗口）

#### `GET /api/v1/monitor-maintenance-windows` — `maintenanceList`

- 摘要：维护窗口列表
- 参数：无
- 请求体：无
- 响应：
  - `200`：`B4MaintenanceListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/monitor-maintenance-windows` — `maintenanceCreate`

- 摘要：创建维护窗口
- 参数：无
- 请求体：`B4MaintenanceCreate`（`application/json`，必填）
- 响应：
  - `201`：`B4MaintenanceResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/monitor-maintenance-windows/{id}` — `maintenanceUpdate`

- 摘要：编辑维护窗口
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4MaintenanceUpdate`（`application/json`，必填）
- 响应：
  - `200`：`B4MaintenanceResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/monitor-maintenance-windows/{id}` — `maintenanceDelete`

- 摘要：删除维护窗口（confirmTitle）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `confirmTitle`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/monitor-maintenance-windows/{id}/actions/end` — `maintenanceEnd`

- 摘要：提前结束维护窗口（confirmTitle）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4MaintenanceEndBody`（`application/json`，必填）
- 响应：
  - `200`：`B4MaintenanceResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### monitors（服务监控）

#### `GET /api/v1/monitors` — `monitorsList`

- 摘要：服务监控列表（分页 + 汇总）
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`B4MonitorListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/monitors` — `monitorsCreate`

- 摘要：创建服务监控
- 参数：无
- 请求体：`B4MonitorCreate`（`application/json`，必填）
- 响应：
  - `201`：`B4MonitorResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `GET /api/v1/monitors/{id}` — `monitorsGet`

- 摘要：服务监控详情（chart + lastNotification）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`B4MonitorDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/monitors/{id}` — `monitorsUpdate`

- 摘要：更新服务监控（目标变更需确认）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4MonitorUpdate`（`application/json`，必填）
- 响应：
  - `200`：`B4MonitorResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `DELETE /api/v1/monitors/{id}` — `monitorsDelete`

- 摘要：删除服务监控（confirmName）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `confirmName`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/monitors/{id}/enabled` — `monitorsEnabled`

- 摘要：启用/暂停服务监控（严格布尔）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4MonitorEnabled`（`application/json`，必填）
- 响应：
  - `200`：`B4MonitorResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/monitors/{id}/metrics` — `monitorsMetrics`

- 摘要：服务监控长期指标
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `range`（string，可选）；`query` 参数 `step`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`B4MetricsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/monitors/{id}/secrets/target/reveal` — `monitorsRevealTarget`

- 摘要：读取监控目标明文（审计 + no-store）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`B4MonitorTargetRevealResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

### notification-channels（通知渠道）

#### `GET /api/v1/notification-channels` — `notificationChannelsList`

- 摘要：通知渠道列表（不分页，上限 10）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`NotificationChannelListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/notification-channels` — `notificationChannelsCreate`

- 摘要：创建通知渠道
- 参数：无
- 请求体：`NotificationChannelCreate`（`application/json`，必填）
- 响应：
  - `201`：`NotificationChannelMutationResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/notification-channels/actions/test` — `notificationChannelsTestDraft`

- 摘要：测试草稿渠道（不落库配置）
- 参数：无
- 请求体：`NotificationChannelDraft`（`application/json`，必填）
- 响应：
  - `200`：`NotificationTestResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/notification-channels/{id}` — `notificationChannelUpdate`

- 摘要：更新通知渠道（局部更新）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`NotificationChannelUpdate`（`application/json`，必填）
- 响应：
  - `200`：`NotificationChannelMutationResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/notification-channels/{id}` — `notificationChannelDelete`

- 摘要：删除通知渠道（投递历史保留）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/notification-channels/{id}/actions/test` — `notificationChannelTest`

- 摘要：测试已保存渠道（单次尝试）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`NotificationEmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`NotificationTestResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/notification-channels/{id}/enabled` — `notificationChannelSetEnabled`

- 摘要：启用/停用通知渠道
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`NotificationChannelEnabled`（`application/json`，必填）
- 响应：
  - `200`：`NotificationChannelMutationResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### notification-deliveries（通知记录）

#### `GET /api/v1/notification-deliveries` — `notificationDeliveriesList`

- 摘要：通知投递记录分页
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`NotificationDeliveryListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### resources（资源）

#### `GET /api/v1/resources` — `resourcesList`

- 摘要：资源列表
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `kind`（string，可选）；`query` 参数 `ruleType`（string，可选）；`query` 参数 `enabled`（string，可选）；`query` 参数 `model`（string，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`ResourceListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources` — `resourcesCreate`

- 摘要：创建资源
- 参数：无
- 请求体：`ResourceCreate`（`application/json`，必填）
- 响应：
  - `201`：`ResourceMutationResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/import` — `resourcesImport`

- 摘要：导入资源预览
- 参数：无
- 请求体：`ResourceImportRequest`（`application/json`，必填）
- 响应：
  - `200`：`ResourceImportResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `GET /api/v1/resources/rules-audit` — `resourcesRulesAudit`

- 摘要：规则审计
- 参数：`query` 参数 `resourceId`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`ResourceRulesAuditResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/resources/validation` — `resourcesValidation`

- 摘要：资源校验
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`ResourceValidationResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/resources/{id}` — `resourcesGet`

- 摘要：资源详情
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`ResourceDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/resources/{id}` — `resourcesUpdate`

- 摘要：更新资源
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`ResourceUpdate`（`application/json`，必填）
- 响应：
  - `200`：`ResourceMutationResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/resources/{id}` — `resourcesDelete`

- 摘要：删除资源
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `412`：`ApiError`（错误响应）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/{id}/actions/sync` — `resourcesSync`

- 摘要：从来源同步
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`ResourceSyncResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `GET /api/v1/resources/{id}/ai-upstream-keys` — `resourcesUpstreamKeys`

- 摘要：上游密钥列表
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`ResourceUpstreamKeyListResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/{id}/ai-upstream-keys` — `resourcesUpstreamKeyCreate`

- 摘要：新增上游密钥
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`ResourceUpstreamKeyCreate`（`application/json`，必填）
- 响应：
  - `201`：`ResourceUpstreamKeyResponse`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/resources/{id}/ai-upstream-keys/order` — `resourcesUpstreamKeyOrder`

- 摘要：上游密钥排序
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`ResourceUpstreamKeyOrder`（`application/json`，必填）
- 响应：
  - `200`：`ResourceUpstreamKeyListResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/resources/{id}/ai-upstream-keys/{keyId}` — `resourcesUpstreamKeyUpdate`

- 摘要：更新上游密钥
- 参数：`path` 参数 `id`（integer，必填）；`path` 参数 `keyId`（integer，必填）
- 请求体：`ResourceUpstreamKeyUpdate`（`application/json`，必填）
- 响应：
  - `200`：`ResourceUpstreamKeyResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/resources/{id}/ai-upstream-keys/{keyId}` — `resourcesUpstreamKeyDelete`

- 摘要：删除上游密钥
- 参数：`path` 参数 `id`（integer，必填）；`path` 参数 `keyId`（integer，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/{id}/ai-upstream-keys/{keyId}/actions/test` — `resourcesUpstreamKeyTest`

- 摘要：测试上游密钥
- 参数：`path` 参数 `id`（integer，必填）；`path` 参数 `keyId`（integer，必填）
- 请求体：`ResourceUpstreamKeyTest`（`application/json`，必填）
- 响应：
  - `200`：`ResourceUpstreamKeyTestResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/resources/{id}/availability` — `resourcesAvailability`

- 摘要：AI 模型可用性
- 参数：`path` 参数 `id`（integer，必填）；`query` 参数 `range`（string，可选）；`query` 参数 `tzMinutes`（integer，可选）；`query` 参数 `model`（string，可选）
- 请求体：无
- 响应：
  - `200`：`ResourceAvailabilityResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/{id}/duplicate` — `resourcesDuplicate`

- 摘要：复制资源
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `201`：`ResourceMutationResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/{id}/secrets/ai-key/reveal` — `resourcesRevealAiKey`

- 摘要：读取 AI Key（审计）
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`ResourceAiKeyRevealResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/resources/{id}/tvbox-templates` — `resourcesTvboxTemplatesUpdate`

- 摘要：更新 TVBox 模板
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`ResourceTvboxTemplates`（`application/json`，必填）
- 响应：
  - `200`：`ResourceTvboxUpdateResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/{id}/tvbox-templates/preview` — `resourcesTvboxTemplatesPreview`

- 摘要：预览 TVBox 模板
- 参数：`path` 参数 `id`（integer，必填）
- 请求体：`ResourceTvboxTemplates`（`application/json`，必填）
- 响应：
  - `200`：`ResourceTvboxPreviewResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/resources/{id}/versions` — `resourcesVersions`

- 摘要：资源版本列表
- 参数：`path` 参数 `id`（integer，必填）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`ResourceVersionListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/resources/{id}/versions/diff` — `resourcesVersionDiff`

- 摘要：资源版本差异
- 参数：`path` 参数 `id`（integer，必填）；`query` 参数 `from`（integer，必填）；`query` 参数 `to`（integer，必填）
- 请求体：无
- 响应：
  - `200`：`ResourceVersionDiffResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/resources/{id}/versions/{versionId}/actions/restore` — `resourcesVersionRestore`

- 摘要：恢复资源版本
- 参数：`path` 参数 `id`（integer，必填）；`path` 参数 `versionId`（integer，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`ResourceRestoreResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `412`：`ApiError`（错误响应）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### rule-formats（规则格式）

#### `GET /api/v1/rule-formats/preview` — `resourcesRuleFormatPreview`

- 摘要：规则格式预览
- 参数：`query` 参数 `format`（string，必填）；`query` 参数 `resourceId`（integer，可选）；`query` 参数 `aggregateId`（integer，可选）；`query` 参数 `strategy`（string，可选）
- 请求体：无
- 响应：
  - `200`：`RuleFormatPreviewResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））

### settings（设置）

#### `GET /api/v1/settings` — `settingsGet`

- 摘要：读取系统设置与公开地址
- 参数：无
- 请求体：无
- 响应：
  - `200`：`SettingsResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/settings` — `settingsUpdate`

- 摘要：更新系统设置（整单校验）
- 参数：无
- 请求体：`SettingsUpdate`（`application/json`，必填）
- 响应：
  - `200`：`SettingsResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/settings/2fa` — `settingsTwoFactorStatus`

- 摘要：读取两步验证状态
- 参数：无
- 请求体：无
- 响应：
  - `200`：`TwoFactorStatusResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/2fa/disable` — `settingsTwoFactorDisable`

- 摘要：关闭两步验证
- 参数：无
- 请求体：`TwoFactorDisableRequest`（`application/json`，必填）
- 响应：
  - `200`：`TwoFactorDisableResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/2fa/enable` — `settingsTwoFactorEnable`

- 摘要：确认验证码并启用两步验证
- 参数：无
- 请求体：`TwoFactorEnableRequest`（`application/json`，必填）
- 响应：
  - `200`：`TwoFactorEnableResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/2fa/setup` — `settingsTwoFactorSetup`

- 摘要：生成两步验证密钥（临时，不落明文）
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`TwoFactorSetupResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/settings/access-tokens` — `accessTokensList`

- 摘要：访问令牌列表（固定掩码，不含明文/哈希）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`PatTokenListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/access-tokens` — `accessTokensCreate`

- 摘要：创建访问令牌（完整令牌只返回一次）
- 参数：无
- 请求体：`PatTokenCreateRequest`（`application/json`，必填）
- 响应：
  - `201`：`PatTokenCreateResponse`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/settings/access-tokens/{id}` — `accessTokensRevoke`

- 摘要：吊销访问令牌（204，幂等）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/access-tokens/{id}/actions/purge` — `accessTokensPurge`

- 摘要：删除已吊销访问令牌（物理删除，不可恢复）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/settings/ai-holidays` — `holidaysGet`

- 摘要：读取节假日日历
- 参数：无
- 请求体：无
- 响应：
  - `200`：`HolidayCalendarResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/settings/ai-holidays` — `holidaysSave`

- 摘要：保存节假日覆盖
- 参数：无
- 请求体：`HolidaySaveRequest`（`application/json`，必填）
- 响应：
  - `200`：`HolidayCalendarResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/settings/ai-holidays/cache` — `holidaysClearCache`

- 摘要：清空节假日远程缓存（幂等）
- 参数：无
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/ai-holidays/refresh` — `holidaysRefresh`

- 摘要：手动刷新远程节假日
- 参数：无
- 请求体：`HolidayRefreshRequest`（`application/json`，必填）
- 响应：
  - `200`：`HolidayRefreshResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/ai-holidays/reset` — `holidaysReset`

- 摘要：重置节假日覆盖
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`HolidayCalendarResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/settings/ai-holidays/source` — `holidaysSource`

- 摘要：更新节假日远程源配置
- 参数：无
- 请求体：`HolidaySourceRequest`（`application/json`，必填）
- 响应：
  - `200`：`HolidaySourceResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/settings/automation` — `settingsAutomationUpdate`

- 摘要：更新自动运行总开关与单触发器日上限（Cookie-only）
- 参数：无
- 请求体：`AutomationUpdate`（`application/json`，必填）
- 响应：
  - `200`：`SettingsResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/settings/backup/auto` — `settingsBackupAutoGet`

- 摘要：读取自动备份配置（Cookie-only，凭据只返回布尔）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`BackupAutoConfigResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/settings/backup/auto` — `settingsBackupAutoUpdate`

- 摘要：保存自动备份配置（Cookie-only，凭据加密存储）
- 参数：无
- 请求体：`BackupAutoUpdate`（`application/json`，必填）
- 响应：
  - `200`：`BackupAutoConfigResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/backup/auto/run` — `settingsBackupAutoRun`

- 摘要：立即执行一次备份（Cookie-only，3 次/10 分钟）
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `202`：`BackupAutoStatusResponse`（已接受）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/settings/backup/auto/status` — `settingsBackupAutoStatus`

- 摘要：读取备份运行状态与最近 5 条摘要（Cookie-only）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`BackupAutoStatusResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/settings/backup/export` — `settingsBackupExport`

- 摘要：下载数据备份（数据库 + 密钥，需二次确认）
- 参数：无
- 请求体：`BackupExportRequest`（`application/json`，必填）
- 响应：
  - `200`：string（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/settings/password` — `settingsUpdatePassword`

- 摘要：修改管理员账号或密码
- 参数：无
- 请求体：`PasswordUpdateRequest`（`application/json`，必填）
- 响应：
  - `200`：`PasswordUpdateResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### stats（统计）

#### `GET /api/v1/stats/traffic` — `statsTraffic`

- 摘要：流量统计
- 参数：`query` 参数 `range`（string，可选）；`query` 参数 `tzMinutes`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`TrafficResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### status-page-events（状态页事件）

#### `GET /api/v1/status-page-events` — `statusEventsList`

- 摘要：状态页事件列表（分页）
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`B4StatusEventListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/status-page-events` — `statusEventsCreate`

- 摘要：创建状态页事件
- 参数：无
- 请求体：`B4StatusEventCreate`（`application/json`，必填）
- 响应：
  - `201`：`B4StatusEventResponse`（已创建）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/status-page-events/{id}` — `statusEventsGet`

- 摘要：状态页事件详情（时间线）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`B4StatusEventResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/status-page-events/{id}` — `statusEventsUpdate`

- 摘要：编辑未恢复事件标题/范围
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4StatusEventUpdateBody`（`application/json`，必填）
- 响应：
  - `200`：`B4StatusEventResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `DELETE /api/v1/status-page-events/{id}` — `statusEventsDelete`

- 摘要：删除状态页事件（confirmTitle）
- 参数：`path` 参数 `id`（string，必填）；`query` 参数 `confirmTitle`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/status-page-events/{id}/actions/progress` — `statusEventsProgress`

- 摘要：推进事件状态或追加说明
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`B4StatusEventProgress`（`application/json`，必填）
- 响应：
  - `200`：`B4StatusEventResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### status-pages（状态页）

#### `GET /api/v1/status-pages/current` — `statusPagesGet`

- 摘要：读取状态页设置（不含 token）
- 参数：无
- 请求体：无
- 响应：
  - `200`：`B4StatusPageResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `PUT /api/v1/status-pages/current` — `statusPagesUpdate`

- 摘要：更新状态页设置（严格布尔）
- 参数：无
- 请求体：`B4StatusPageUpdate`（`application/json`，必填）
- 响应：
  - `200`：`B4StatusPageResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/status-pages/current/actions/reset-slug` — `statusPagesResetSlug`

- 摘要：重置状态页 slug（旧链接立即 404）
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`B4StatusPageResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/status-pages/current/actions/rotate-token` — `statusPagesRotateToken`

- 摘要：轮换状态页 token（slug 不变）
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`B4StatusPageResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/status-pages/current/secrets/token/reveal` — `statusPagesRevealToken`

- 摘要：读取状态页 token 明文（审计 + no-store）
- 参数：无
- 请求体：`EmptyBody`（`application/json`，必填）
- 响应：
  - `200`：`B4StatusPageTokenRevealResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `503`：`ApiError`（错误响应）

### subscription-checks（订阅体检）

#### `GET /api/v1/subscription-checks/overview` — `subscriptionCheckOverview`

- 摘要：订阅体检概览
- 参数：`query` 参数 `status`（string，可选）；`query` 参数 `q`（string，可选）；`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）
- 请求体：无
- 响应：
  - `200`：`SubscriptionOverviewResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `GET /api/v1/subscription-checks/{id}` — `subscriptionCheckDetail`

- 摘要：订阅体检详情（sub_ ID）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`SubscriptionDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

### subscriptions（订阅）

#### `GET /api/v1/subscriptions` — `subscriptionsList`

- 摘要：订阅列表（分页）
- 参数：`query` 参数 `page`（integer，可选）；`query` 参数 `pageSize`（integer，可选）；`query` 参数 `q`（string，可选）
- 请求体：无
- 响应：
  - `200`：`SubscriptionListResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）

#### `POST /api/v1/subscriptions` — `subscriptionsCreate`

- 摘要：创建订阅
- 参数：无
- 请求体：`SubscriptionCreate`（`application/json`，必填）
- 响应：
  - `201`：`SubscriptionMutationResponse`（已创建）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）

#### `GET /api/v1/subscriptions/overview` — `subscriptionsOverview`

- 摘要：订阅引擎总览
- 参数：无
- 请求体：无
- 响应：
  - `200`：`SubscriptionOverviewResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

#### `POST /api/v1/subscriptions/preview` — `subscriptionsPreview`

- 摘要：预览订阅处理结果
- 参数：无
- 请求体：`SubscriptionPreviewRequest`（`application/json`，必填）
- 响应：
  - `200`：`SubscriptionPreviewResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）
  - `504`：`ApiError`（上游服务超时（固定安全文案））

#### `GET /api/v1/subscriptions/{id}` — `subscriptionsGet`

- 摘要：订阅详情（含编辑字段，no-store）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `200`：`SubscriptionDetailResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）

#### `PUT /api/v1/subscriptions/{id}` — `subscriptionsUpdate`

- 摘要：局部更新订阅（name 不可改）
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`SubscriptionUpdate`（`application/json`，必填）
- 响应：
  - `200`：`SubscriptionMutationResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）

#### `DELETE /api/v1/subscriptions/{id}` — `subscriptionsDelete`

- 摘要：删除订阅并清理本地联动数据
- 参数：`path` 参数 `id`（string，必填）
- 请求体：无
- 响应：
  - `204`：无响应体（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））

#### `POST /api/v1/subscriptions/{id}/actions/create-link` — `subscriptionsCreateLink`

- 摘要：创建/读取订阅独立公开链接
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`SubscriptionLinkRequest`（`application/json`，必填）
- 响应：
  - `200`：`SubscriptionLinkResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `409`：`ApiError`（状态冲突）
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）

#### `PUT /api/v1/subscriptions/{id}/enabled` — `subscriptionsSetEnabled`

- 摘要：启用/停用订阅
- 参数：`path` 参数 `id`（string，必填）
- 请求体：`SubscriptionEnabledUpdate`（`application/json`，必填）
- 响应：
  - `200`：`SubscriptionMutationResponse`（成功）
  - `400`：`ApiError`（请求格式错误）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `404`：`ApiError`（错误响应）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）
  - `502`：`ApiError`（上游服务错误（固定安全文案））
  - `503`：`ApiError`（错误响应）

### tvbox（TVBox）

#### `POST /api/v1/tvbox/preview` — `tvboxPreview`

- 摘要：TVBox 多仓预览（只构建）
- 参数：无
- 请求体：`TvboxPreviewRequest`（`application/json`，必填）
- 响应：
  - `200`：`TvboxPreviewResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `413`：`ApiError`（请求体过大）
  - `415`：`ApiError`（不支持的内容类型）
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `429`：`ApiError`（请求过于频繁；Retry-After 仅在响应头，不进入响应体）
  - `500`：`ApiError`（服务器内部错误）

### tvbox-checks（TVBox 体检）

#### `GET /api/v1/tvbox-checks/summary` — `tvboxCheckSummary`

- 摘要：TVBox 体检汇总
- 参数：无
- 请求体：无
- 响应：
  - `200`：`TvboxSummaryResponse`（成功）
  - `401`：`ApiError`（未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误））
  - `403`：`ApiError`（来源校验失败、权限不足或 PAT 访问高敏感路由）
  - `405`：`ApiError`（方法不被允许（响应带 Allow））
  - `422`：`ApiError`（参数校验失败（fieldErrors 给出字段路径））
  - `500`：`ApiError`（服务器内部错误）

## 4. Schema 摘要

共 475 个组件 schema（`*` 表示必填字段）：

- `AccessLogAttributionResponse`（object{data}）：`data*`: object{attempts, attemptsTotal, candidates, candidatesTotal, final, request, truncated}
- `AccessLogIdParams`（object{id}）：`id*`: string
- `AccessLogQuery`（object{accessKeyId, channel, errorCategory, failover, kind, model, page, pageSize, …}）：`accessKeyId`: integer；`channel`: string；`errorCategory`: enum("none" | "client_abort" | "stream_mid_error" | "upstream_rate_limited" | "upstream_auth" | "upstream_rejected" | "upstream_unavailable" | "upstream_timeout" | "upstream_network" | "upstream_blocked" | "gateway_quota" | "gateway_budget" | "gateway_invalid" | "gateway_unavailable" | "gateway_internal")；`failover`: boolean；`kind`: enum("subscription" | "rules" | "replacerule" | "tocrule" | "tvbox" | "booksource" | "raw" | "ai" | "family")；`model`: string；`page`: integer；`pageSize`: integer；`q`: string；`range`: enum("24h" | "7d" | "30d" | "90d" | "180d" | "365d")；`resourceId`: integer；`resourceSlug`: string；…共 15 个字段
- `AccessLogsResponse`（object{data, meta, pagination}）：`data*`: array<object{accessKeyId, accessKeyMask, accessKeyName, bytes, channelName, createdAt, detail, durationMs, …}>；`meta`: object{accessKeys}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `AccessSummaryQuery`（object{range}）：`range`: enum("1h" | "24h" | "7d" | "30d")
- `AccessSummaryResponse`（object{buckets, byKind, byRoute, byStatusClass, errorFirstAt, errors, range, total, …}）：`buckets*`: array<object{at, count, errors}>；`byKind*`: array<object{count, errors, kind}>；`byRoute*`: array<object{count, errors, lastErrorAt, method, route}>；`byStatusClass*`: array<object{count, statusClass}>；`errorFirstAt*`: integer；`errors*`: integer；`range*`: object{from, label, to}；`total*`: integer；`truncated*`: boolean
- `AggregateBudgetResponse`（object{data}）：`data*`: object{budget, usage}
- `AggregateBudgetUpdate`（object{budget}）：`budget*`: unknown
- `AggregateCreate`（object{accessToken, config, enabled, expiresAt, kind, name, options, ruleIds, …}）：`accessToken`: string；`config`: object{behavior, budget, custom, customResourceIds, final, format, fullConfig, groups, …}；`enabled`: boolean；`expiresAt`: string；`kind*`: enum("substore" | "rules" | "tvbox" | "ai" | "book_source" | "profile" | "file")；`name*`: string；`options`: unknown；`ruleIds`: array<integer>；`slug`: string；`subscriptions`: array<unknown>
- `AggregateDetailResponse`（object{data}）：`data*`: object{cache, config, contentCache, createdAt, enabled, enabledKeyCount, expiresAt, hasAccessToken, …}
- `AggregateDiffQuery`（object{from, to}）：`from`: integer；`to`: integer
- `AggregateDiffResponse`（object{data}）：`data*`: object{from, fromText, identical, note, redaction, summary, to, toText, …}
- `AggregateEmptyBody`（object{}）：object{}
- `AggregateEmptyQuery`（object{}）：object{}
- `AggregateEnabledUpdate`（object{enabled}）：`enabled*`: boolean
- `AggregateIdParams`（object{id}）：`id*`: string
- `AggregateKeyBudget`（object{dailyCost, dailyTokens, enabled, hardAction, monthlyCost, monthlyTokens, softPercent}）：`dailyCost`: number；`dailyTokens`: integer；`enabled`: boolean；`hardAction`: string；`monthlyCost`: number；`monthlyTokens`: integer；`softPercent`: integer
- `AggregateKeyCreate`（object{budget, name, quota, remark, value}）：`budget`: unknown；`name`: string；`quota`: object{concurrency, enabled, rpm, tpm}；`remark`: string；`value`: string
- `AggregateKeyEmptyBody`（object{}）：object{}
- `AggregateKeyEnabledUpdate`（object{enabled}）：`enabled*`: boolean
- `AggregateKeyIdParams`（object{id}）：`id*`: string
- `AggregateKeyLinkResponse`（object{data}）：`data*`: object{url}
- `AggregateKeyParams`（object{id, keyId}）：`id*`: string；`keyId*`: string
- `AggregateKeyQuota`（object{concurrency, enabled, rpm, tpm}）：`concurrency*`: integer；`enabled*`: boolean；`rpm*`: integer；`tpm*`: integer
- `AggregateKeyRotate`（object{value}）：`value`: string
- `AggregateKeySecretResponse`（object{data}）：`data*`: object{key, secret, url}
- `AggregateKeyUpdate`（object{budget, name, quota, remark}）：`budget`: unknown；`name`: string；`quota`: object{concurrency, enabled, rpm, tpm}；`remark`: string
- `AggregateKeyUpdateResponse`（object{data}）：`data*`: object{key}
- `AggregateKeyView`（object{budget, createdAt, enabled, id, lastUsedAt, mask, name, quota, …}）：`budget*`: object{dailyCost, dailyTokens, enabled, hardAction, monthlyCost, monthlyTokens, softPercent}；`createdAt*`: string；`enabled*`: boolean；`id*`: integer；`lastUsedAt*`: string；`mask*`: string；`name*`: string；`quota*`: object{concurrency, enabled, rpm, tpm}；`remark*`: string；`requestCount*`: integer
- `AggregateKeysResponse`（object{data, meta}）：`data*`: array<object{budget, createdAt, enabled, id, lastUsedAt, mask, name, quota, …}>；`meta*`: object{enabledKeyCount, keyCount, max}
- `AggregateLinkRequest`（object{format, full, includeUnsupportedProxy, noFlow, prettyYaml}）：`format`: string；`full`: enum("mihomo" | "loon" | "surge" | "singbox" | "shadowrocket" | "quantumultx")；`includeUnsupportedProxy`: boolean；`noFlow`: boolean；`prettyYaml`: boolean
- `AggregateLinkResponse`（object{data}）：`data*`: object{format, hasAccessToken, kind, publicPath, url}
- `AggregateListQuery`（object{enabled, kind, page, pageSize, q}）：`enabled`: enum("all" | "on" | "off")；`kind`: enum("substore" | "rules" | "tvbox" | "ai" | "book_source" | "profile" | "file")；`page`: integer；`pageSize`: integer；`q`: string
- `AggregateListResponse`（object{data, meta, pagination}）：`data*`: array<object{cache, config, contentCache, createdAt, enabled, enabledKeyCount, expiresAt, hasAccessToken, …}>；`meta*`: object{formats, stats}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `AggregateMutationResponse`（object{data}）：`data*`: object{aggregate, warnings}
- `AggregatePageQuery`（object{page, pageSize}）：`page`: integer；`pageSize`: integer
- `AggregatePaginationQuery`（object{page, pageSize}）：`page`: integer；`pageSize`: integer
- `AggregatePrepareLinksResponse`（object{data}）：`data*`: object{created, links, warnings}
- `AggregatePreviewResponse`（object{data}）：`data*`: object{content, contentType, kind, multiRepo, ruleType, skipped, stats, tokensMasked, …}
- `AggregateProfileDownloadResponse`（string）：string
- `AggregateProfilePreviewResponse`（object{data}）：`data*`: object{content, contentType, kind, linksPrepared, skipped, stats, tokensMasked, warnings}
- `AggregateRestoreResponse`（object{data}）：`data*`: object{aggregate, restoredFromVersionNo, version}
- `AggregateSpeedtestHistoryQuery`（object{name}）：`name*`: string
- `AggregateSpeedtestHistoryResponse`（object{data}）：`data*`: object{nodeName, records}
- `AggregateSpeedtestRetestBody`（object{name}）：`name*`: string
- `AggregateSpeedtestRetestResponse`（object{data}）：`data*`: object{started}
- `AggregateSpeedtestTriggerResponse`（object{data}）：`data*`: object{jobId, total}
- `AggregateSpeedtestViewResponse`（object{data}）：`data*`: object{availability, lastMeasuredAt, lastRunSeq, nodes, status}
- `AggregateStateResponse`（object{data}）：`data*`: object{aggregate}
- `AggregateUpdate`（object{config, enabled, expiresAt, kind, name, options, ruleIds, slug, …}）：`config`: object{behavior, budget, custom, customResourceIds, final, format, fullConfig, groups, …}；`enabled`: boolean；`expiresAt`: string；`kind`: enum("substore" | "rules" | "tvbox" | "ai" | "book_source" | "profile" | "file")；`name*`: string；`options`: unknown；`ruleIds`: array<integer>；`slug`: string；`subscriptions`: array<unknown>
- `AggregateVersionDetailResponse`（object{data}）：`data*`: object{actor, content, contentBytes, contentFormat, contentHash, createdAt, id, isCurrent, …}
- `AggregateVersionListResponse`（object{data, meta, pagination}）：`data*`: array<object{actor, contentBytes, contentHash, createdAt, id, isCurrent, restoredFromVersionNo, source, …}>；`meta*`: object{currentVersionId, currentVersionNo, note, retention}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `AggregateVersionMeta`（object{actor, contentBytes, contentHash, createdAt, id, isCurrent, restoredFromVersionNo, source, …}）：`actor`: string；`contentBytes`: integer；`contentHash`: string；`createdAt`: string；`id`: integer；`isCurrent`: boolean；`restoredFromVersionNo`: integer；`source`: string；`sourceLabel`: string；`summary`: unknown；`versionNo`: integer
- `AggregateVersionParams`（object{id, versionId}）：`id*`: string；`versionId*`: string
- `AggregateView`（object{cache, config, contentCache, createdAt, enabled, enabledKeyCount, expiresAt, hasAccessToken, …}）：`cache`: object{bytes, cachedAt, lastError}；`config*`: unknown；`contentCache`: array<object{bytes, cachedAt, formatId, lastError, lastFailedAt}>；`createdAt*`: string；`enabled*`: boolean；`enabledKeyCount*`: integer；`expiresAt*`: string；`hasAccessToken*`: boolean；`hidden*`: boolean；`id*`: integer；`keyCount*`: integer；`kind*`: enum("substore" | "rules" | "tvbox" | "ai" | "book_source" | "profile" | "file")；…共 24 个字段
- `AiGatewayQuotaError`（object{code, retryAfter}）：`code*`: enum("ai_rpm_exceeded" | "ai_tpm_exceeded" | "ai_concurrency_exceeded")；`retryAfter*`: integer
- `AiModelFetchRequest`（object{apiKey, auth, baseUrl, resourceId}）：`apiKey`: string；`auth`: enum("auto" | "bearer" | "x-api-key" | "none")；`baseUrl*`: string；`resourceId`: integer
- `AiModelFetchResponse`（object{data}）：`data*`: object{baseUrl, count, emptyMessage, models, ok, truncated}
- `AiModelTestRequest`（object{ai, resourceId}）：`ai`: object{apiKey, auth, baseUrl, clearKey, endpoints, limits, model, modelType, …}；`resourceId`: integer
- `AiModelTestResponse`（object{data}）：`data*`: object{result, warnings}
- `AiSamplingClearResponse`（object{data}）：`data*`: object{deleted}
- `AiSamplingConfigResponse`（object{data}）：`data*`: object{enabled, maxPerHour, maxTotal, ratioPercent, retentionHours}
- `AiSamplingConfigUpdate`（object{enabled, maxPerHour, ratioPercent, retentionHours}）：`enabled*`: boolean；`maxPerHour*`: integer；`ratioPercent*`: integer；`retentionHours*`: integer
- `AiSamplingConfigView`（object{enabled, maxPerHour, maxTotal, ratioPercent, retentionHours}）：`enabled*`: boolean；`maxPerHour*`: integer；`maxTotal*`: integer；`ratioPercent*`: integer；`retentionHours*`: integer
- `AiSamplingListQuery`（object{aggregate, errorCategory, model, page, pageSize, q, range, result}）：`aggregate`: string；`errorCategory`: enum("stream_mid_error" | "upstream_rate_limited" | "upstream_rejected" | "upstream_auth_address" | "upstream_unavailable" | "gateway_internal" | "client_abort")；`model`: string；`page`: integer；`pageSize`: integer；`q`: string；`range`: enum("1h" | "6h" | "24h" | "72h" | "all")；`result`: enum("all" | "success" | "failed" | "aborted")
- `AiSamplingListResponse`（object{data, meta, pagination}）：`data*`: array<object{abortStage, aggregateId, aggregateName, attempts, cacheReadTokens, cacheWriteTokens, candidateIndex, clientModel, …}>；`meta*`: object{earliest, facets, maxTotal, retentionHours, total}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `AiSamplingSampleIdParams`（object{id}）：`id*`: string
- `AiSamplingSampleResponse`（object{data}）：`data*`: object{abortStage, aggregateId, aggregateName, attempts, cacheReadTokens, cacheWriteTokens, candidateIndex, clientModel, …}
- `AiSamplingSampleView`（object{abortStage, aggregateId, aggregateName, attempts, cacheReadTokens, cacheWriteTokens, candidateIndex, clientModel, …}）：`abortStage*`: string；`aggregateId*`: integer；`aggregateName*`: string；`attempts*`: integer；`cacheReadTokens*`: integer；`cacheWriteTokens*`: integer；`candidateIndex*`: integer；`clientModel*`: string；`clientStatus*`: integer；`createdAt*`: string；`durationMs*`: integer；`endpointType*`: string；…共 33 个字段
- `AiTestResponse`（object{data}）：`data*`: object{latencyMs, model, ok}
- `AiUsageExportQuery`（object{aggregateId, channel, keyId, model, period, range, scope, section, …}）：`aggregateId`: integer；`channel`: string；`keyId`: integer；`model`: string；`period`: enum("day" | "month")；`range`: enum("24h" | "7d" | "30d")；`scope`: enum("aggregate" | "model" | "key" | "workbench")；`section`: enum("budget" | "channels" | "keys")；`tzMinutes`: integer
- `AiUsageKeysQuery`（object{aggregateId, keyId, page, pageSize, range}）：`aggregateId`: integer；`keyId`: integer；`page`: integer；`pageSize`: integer；`range`: enum("24h" | "7d" | "30d")
- `AiUsageKeysResponse`（object{data, meta, pagination}）：`data*`: array<object{aggregateId, aggregateName, audioSeconds, billableRequests, cacheReadTokens, cacheWriteTokens, characters, cost, …}>；`meta*`: object{attributedRequests, range, since, totalRequests, unattributedRequests}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `AiUsageQuery`（object{page, pageSize, period, scope}）：`page`: integer；`pageSize`: integer；`period`: enum("day" | "month")；`scope`: enum("aggregate" | "model" | "key" | "workbench")
- `AiUsageResponse`（object{data, meta, pagination}）：`data*`: array<object{active, aggregateId, aggregateName, audioSeconds, billableRequests, characters, cost, costUnknown, …}>；`meta*`: object{enforcement, period, periodKey, resetAt, scope, workbenchTokens}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `AiWorkbenchBudgetSpendAnomalyQuery`（object{days}）：`days`: enum(7 | 30 | 90)
- `AiWorkbenchBudgetSpendAnomalyResponse`（object{data}）：`data*`: object{anomalies, checkedAt, coverage, errors, hasAnomaly, latencyMs, notes, ok, …}
- `AiWorkbenchBudgetStatusQuery`（object{scope}）：`scope`: enum("all" | "aggregate" | "model" | "key" | "workbench")
- `AiWorkbenchBudgetStatusResponse`（object{data}）：`data*`: object{accessKeys, aggregates, checkedAt, enforcement, errors, latencyMs, models, notes, …}
- `AiWorkbenchBudgetUsageAnalysisQuery`（object{aggregateId, days}）：`aggregateId`: integer；`days`: enum(7 | 30 | 90)
- `AiWorkbenchBudgetUsageAnalysisResponse`（object{data}）：`data*`: object{byAggregate, byModel, byRole, checkedAt, costNote, coverage, errors, latencyMs, …}
- `AiWorkbenchCapabilityListResponse`（object{data}）：`data*`: array<object{description, descriptionOverride, elevated, enabled, method, operationId, path, risk, …}>
- `AiWorkbenchCapabilityOverrideRequest`（object{descriptionOverride, enabled, roleVisibility}）：`descriptionOverride`: string；`enabled`: boolean；`roleVisibility`: array<string>
- `AiWorkbenchCapabilityOverrideResponse`（object{data}）：`data*`: object{enabled, roleVisibility, stale, toolName}
- `AiWorkbenchChaosAiFailoverQuery`（object{aggregateId}）：`aggregateId*`: integer
- `AiWorkbenchChaosAiFailoverResponse`（object{data}）：`data*`: object{backupCandidate, backupSlot, candidateCount, checkedAt, errors, improvements, latencyMs, notes, …}
- `AiWorkbenchChaosNotificationRetryQuery`（object{channelId}）：`channelId*`: integer
- `AiWorkbenchChaosNotificationRetryResponse`（object{data}）：`data*`: object{channelType, checkedAt, enabled, errors, improvements, latencyMs, notes, ok, …}
- `AiWorkbenchChaosSubscriptionQuery`（object{aggregateId}）：`aggregateId*`: integer
- `AiWorkbenchChaosSubscriptionResponse`（object{data}）：`data*`: object{checkedAt, enabledMemberCount, errors, improvements, latencyMs, memberCount, notes, ok, …}
- `AiWorkbenchClientAiGatewayQuery`（object{aggregateId}）：`aggregateId*`: integer
- `AiWorkbenchClientAiGatewayResponse`（object{data}）：`data*`: object{checkedAt, errors, latencyMs, notes, ok, protocols, summary, target}
- `AiWorkbenchClientLegadoQuery`（object{aggregateId}）：`aggregateId*`: integer
- `AiWorkbenchClientLegadoResponse`（object{data}）：`data*`: object{bytes, checkedAt, contentTypeOk, counts, countsConsistent, errors, latencyMs, notes, …}
- `AiWorkbenchClientMcpQuery`（object{targetId, targetType}）：`targetId`: integer；`targetType*`: enum("builtin" | "server" | "aggregation")
- `AiWorkbenchClientMcpResponse`（object{data}）：`data*`: object{anonymousProbe, checkedAt, errors, initialize, latencyMs, notes, ok, profile, …}
- `AiWorkbenchClientMihomoQuery`（object{aggregateId}）：`aggregateId*`: integer
- `AiWorkbenchClientMihomoResponse`（object{data}）：`data*`: object{bytes, checkedAt, contentTypeOk, counts, errors, latencyMs, notes, ok, …}
- `AiWorkbenchClientTvboxQuery`（object{aggregateId}）：`aggregateId*`: integer
- `AiWorkbenchClientTvboxResponse`（object{data}）：`data*`: object{checkedAt, errors, latencyMs, notes, ok, summary, target, variants}
- `AiWorkbenchConfigResponse`（object{data}）：`data*`: object{aiApiKeyMask, aiApiKeySet, aiBaseUrl, aiModel}
- `AiWorkbenchConfigUpdateRequest`（object{aiBaseUrl, aiModel, apiKey, clearKey, confirmClear}）：`aiBaseUrl`: string；`aiModel`: string；`apiKey`: string；`clearKey`: boolean；`confirmClear`: boolean
- `AiWorkbenchConfigUpdateResponse`（object{data}）：`data*`: object{aiApiKeyMask, aiApiKeySet, aiBaseUrl, aiModel}
- `AiWorkbenchConversationCreateRequest`（object{title}）：`title`: string
- `AiWorkbenchConversationDetailResponse`（object{data}）：`data*`: object{conversation, messages}
- `AiWorkbenchConversationListQuery`（object{cursor, limit, q}）：`cursor`: integer；`limit`: integer；`q`: string
- `AiWorkbenchConversationListResponse`（object{data, nextCursor}）：`data*`: array<`AiWorkbenchConversationView`>；`nextCursor*`: integer
- `AiWorkbenchConversationResponse`（object{data}）：`data*`: `AiWorkbenchConversationView`
- `AiWorkbenchConversationView`（object{createdAt, id, lastMessageAt, status, title, updatedAt}）：`createdAt*`: integer；`id*`: integer；`lastMessageAt*`: integer；`status*`: string；`title*`: string；`updatedAt*`: integer
- `AiWorkbenchExternalToolsGrantsUpdateRequest`（object{agentId, grants}）：`agentId*`: integer；`grants*`: array<object{serverId, toolName}>
- `AiWorkbenchExternalToolsGrantsUpdateResponse`（object{data}）：`data*`: object{added, agentId, count, removed}
- `AiWorkbenchExternalToolsQuery`（object{agentId, cursor, limit, serverId}）：`agentId*`: integer；`cursor`: string；`limit`: integer；`serverId`: integer
- `AiWorkbenchExternalToolsResponse`（object{data}）：`data*`: object{agent, items, nextCursor, servers, truncatedServers}
- `AiWorkbenchFeedbackItem`（object{agent, answerExcerpt, conversationId, conversationTitle, createdAt, messageId, model, note, …}）：`agent*`: object{id, name}；`answerExcerpt*`: string；`conversationId*`: integer；`conversationTitle*`: string；`createdAt*`: integer；`messageId*`: integer；`model*`: string；`note*`: string；`questionExcerpt*`: string；`rating*`: enum("up" | "down")；`reasons*`: array<enum("inaccurate" | "incomplete" | "irrelevant" | "too_slow" | "unsafe" | "tool_error" | "other")>；`runId*`: integer
- `AiWorkbenchFeedbackListQuery`（object{agentId, cursor, limit, rating}）：`agentId`: integer；`cursor`: integer；`limit`: integer；`rating`: enum("up" | "down")
- `AiWorkbenchFeedbackListResponse`（object{data, nextCursor, summary}）：`data*`: array<object{agent, answerExcerpt, conversationId, conversationTitle, createdAt, messageId, model, note, …}>；`nextCursor*`: integer；`summary*`: object{byModel, byRole, totals}
- `AiWorkbenchFeedbackResponse`（object{data}）：`data*`: object{agent, answerExcerpt, conversationId, conversationTitle, createdAt, messageId, model, note, …}
- `AiWorkbenchFeedbackSummary`（object{byModel, byRole, totals}）：`byModel*`: array<object{down, model, up}>；`byRole*`: array<object{agentId, agentName, down, up}>；`totals*`: object{down, up}
- `AiWorkbenchForensicAccessErrorsQuery`（object{range}）：`range`: enum("1h" | "24h" | "7d" | "30d")
- `AiWorkbenchForensicAccessErrorsResponse`（object{data}）：`data*`: object{byRoute, byStatusClass, fallbackByTarget, fallbackHits, range, retentionNote, targets, totalErrors, …}
- `AiWorkbenchForensicAiFailuresQuery`（object{aggregateId, model, range}）：`aggregateId`: integer；`model`: string；`range`: enum("1h" | "24h" | "7d" | "30d")
- `AiWorkbenchForensicAiFailuresResponse`（object{data}）：`data*`: object{circuits, failures, range, retentionNote, total, truncated, window}
- `AiWorkbenchForensicConfigChangesQuery`（object{objectId, objectType, range, subscriptionId}）：`objectId`: integer；`objectType`: enum("resource" | "aggregate" | "subscription" | "monitor" | "host" | "mcp_server" | "trigger" | "output" | "notification_channel" | "mcp_aggregation" | "status_event" | "maintenance_window" | "settings" | "plugin" | "ai_capability")；`range`: enum("1h" | "24h" | "7d" | "30d")；`subscriptionId`: string
- `AiWorkbenchForensicConfigChangesResponse`（object{data}）：`data*`: object{cut, empty, events, range, retentionNote, total, window}
- `AiWorkbenchForensicConfigDiffQuery`（object{fromVersionNo, id, objectType, toVersionNo}）：`fromVersionNo*`: integer；`id*`: integer；`objectType*`: enum("resource" | "aggregate")；`toVersionNo*`: integer
- `AiWorkbenchForensicConfigDiffResponse`（object{data}）：`data*`: object{counts, error, fields, found, from, identical, lines, message, …}
- `AiWorkbenchForensicConfigImpactQuery`（object{id, objectType}）：`id*`: integer；`objectType*`: enum("resource" | "aggregate")
- `AiWorkbenchForensicConfigImpactResponse`（object{data}）：`data*`: object{aggregates, aiMappings, boundTokens, cacheEntries, cut, error, found, hiddenLinks, …}
- `AiWorkbenchForensicDiagnoseQuery`（object{hint, objectId, objectType, range, subscriptionId}）：`hint`: enum("subscription_source_fallback" | "member_disabled" | "rule_error" | "ai_upstream_failure" | "mcp_check_failed")；`objectId`: integer；`objectType`: enum("resource" | "aggregate" | "subscription" | "monitor" | "host" | "mcp_server")；`range*`: enum("1h" | "24h" | "7d" | "30d")；`subscriptionId`: string
- `AiWorkbenchForensicDiagnoseResponse`（object{data}）：`data*`: object{coverage, findings, fixSteps, range, rootCause, timeline, truncated, window}
- `AiWorkbenchForensicMcpChecksQuery`（object{aggregationId, serverId}）：`aggregationId`: integer；`serverId`: integer
- `AiWorkbenchForensicMcpChecksResponse`（object{data}）：`data*`: object{history, historyAvailable, historyNote, servers, truncated}
- `AiWorkbenchForensicObjectHistoryQuery`（object{objectId, objectType, range, subscriptionId}）：`objectId`: integer；`objectType*`: enum("resource" | "aggregate" | "subscription" | "monitor" | "host" | "mcp_server")；`range`: enum("1h" | "24h" | "7d" | "30d")；`subscriptionId`: string
- `AiWorkbenchForensicObjectHistoryResponse`（object{data}）：`data*`: object{auditEvents, found, name, objectId, objectType, retentionNote, subscriptionId, truncated, …}
- `AiWorkbenchForensicStatusEventQuery`（object{eventId}）：`eventId*`: integer
- `AiWorkbenchForensicStatusEventResponse`（object{data}）：`data*`: object{event, found, monitorChanges, truncated, updates}
- `AiWorkbenchForensicSubscriptionChecksQuery`（object{range, subscriptionId}）：`range`: enum("1h" | "24h" | "7d" | "30d")；`subscriptionId`: string
- `AiWorkbenchForensicSubscriptionChecksResponse`（object{data}）：`data*`: object{items, range, retentionNote, total, truncated, window}
- `AiWorkbenchForensicsNotificationChannelsResponse`（object{data}）：`data*`: object{items}
- `AiWorkbenchIdParams`（object{id}）：`id*`: string
- `AiWorkbenchKnowledgeSearchQuery`（object{q}）：`q*`: string
- `AiWorkbenchKnowledgeSearchResponse`（object{data}）：`data*`: object{hits, message, ready}
- `AiWorkbenchMessageCreateRequest`（object{agent, content, references}）：`agent`: string；`content*`: string；`references`: array<object{id, type}>
- `AiWorkbenchMessageFeedbackSetRequest`（object{note, rating, reasons}）：`note`: string；`rating*`: enum("up" | "down")；`reasons`: array<enum("inaccurate" | "incomplete" | "irrelevant" | "too_slow" | "unsafe" | "tool_error" | "other")>
- `AiWorkbenchMessageView`（object{content, createdAt, id, interrupted, meta, role, runId}）：`content*`: string；`createdAt*`: integer；`id*`: integer；`interrupted*`: boolean；`meta*`: object；`role*`: string；`runId*`: integer
- `AiWorkbenchOutputDetail`（object{channelNames, content, createdAt, definition, delivery, enabled, id, lastGeneratedAt, …}）：`channelNames*`: array<string>；`content*`: string；`createdAt*`: integer；`definition*`: object{display, markdown, metrics, period, range, reportKind, sourceEventId}；`delivery*`: object{channelIds, deepLink}；`enabled*`: boolean；`id*`: integer；`lastGeneratedAt*`: integer；`schedule*`: string；`scheduleDescription*`: string；`sourceEventLabel*`: string；`title*`: string；…共 14 个字段
- `AiWorkbenchOutputDetailResponse`（object{data}）：`data*`: `AiWorkbenchOutputDetail`
- `AiWorkbenchOutputListItem`（object{createdAt, enabled, id, lastGeneratedAt, schedule, scheduleDescription, title, type, …}）：`createdAt*`: integer；`enabled*`: boolean；`id*`: integer；`lastGeneratedAt*`: integer；`schedule*`: string；`scheduleDescription*`: string；`title*`: string；`type*`: enum("widget" | "report" | "postmortem")；`updatedAt*`: integer
- `AiWorkbenchOutputListResponse`（object{data}）：`data*`: array<`AiWorkbenchOutputListItem`>
- `AiWorkbenchOutputReadings`（object{coverageNote, coverageStart, empty, generatedAt, granularityMs, metrics, outputId, range, …}）：`coverageNote*`: string；`coverageStart*`: integer；`empty*`: boolean；`generatedAt*`: integer；`granularityMs*`: integer；`metrics*`: array<object{key, missing, points, summary}>；`outputId*`: integer；`range*`: enum("1h" | "24h" | "7d" | "30d")；`windowEnd*`: integer；`windowStart*`: integer
- `AiWorkbenchOutputReadingsResponse`（object{data}）：`data*`: `AiWorkbenchOutputReadings`
- `AiWorkbenchPlanApproveRequest`（object{confirm}）：`confirm`: unknown
- `AiWorkbenchPlanResponse`（object{data}）：`data*`: object{blockedReason, canApproveAll, executedCount, retryableStep, runId, seq, status, statusLabel, …}
- `AiWorkbenchPlanStepView`（object{dependsOnStep, dryRunDeferred, elevated, hasRefs, kind, number, proposalId, requiresConfirm, …}）：`dependsOnStep*`: integer；`dryRunDeferred*`: boolean；`elevated*`: boolean；`hasRefs*`: boolean；`kind*`: enum("create" | "update" | "delete" | "toggle" | "merge" | "batch" | "config")；`number*`: string；`proposalId*`: integer；`requiresConfirm*`: boolean；`retryable*`: boolean；`risk*`: enum("read" | "write" | "delete")；`status*`: enum("pending" | "awaiting_approval" | "executing" | "completed" | "failed" | "rejected" | "cancelled")；`statusLabel*`: string；…共 16 个字段
- `AiWorkbenchPlanView`（object{blockedReason, canApproveAll, executedCount, retryableStep, runId, seq, status, statusLabel, …}）：`blockedReason`: string；`canApproveAll*`: boolean；`executedCount*`: integer；`retryableStep`: integer；`runId*`: integer；`seq*`: integer；`status*`: enum("pending" | "partial" | "executing" | "stopped" | "completed" | "cancelled")；`statusLabel*`: string；`stepCount*`: integer；`steps*`: array<object{dependsOnStep, dryRunDeferred, elevated, hasRefs, kind, number, proposalId, requiresConfirm, …}>
- `AiWorkbenchProposalApproveRequest`（object{confirm, proposalRevision}）：`confirm`: boolean；`proposalRevision*`: integer
- `AiWorkbenchProposalDecideRequest`（object{proposalRevision}）：`proposalRevision*`: integer
- `AiWorkbenchProposalListQuery`（object{conversationId, cursor, limit, runId, status}）：`conversationId`: integer；`cursor`: integer；`limit`: integer；`runId`: integer；`status`: enum("pending" | "awaiting_approval" | "executing" | "completed" | "failed" | "rejected" | "cancelled")
- `AiWorkbenchProposalListResponse`（object{data, nextCursor}）：`data*`: array<object{attempts, conversationId, createdAt, createdBy, decidedAt, decidedBy, diff, elevated, …}>；`nextCursor`: integer
- `AiWorkbenchProposalResponse`（object{data}）：`data*`: object{attempts, conversationId, createdAt, createdBy, decidedAt, decidedBy, diff, elevated, …}
- `AiWorkbenchRoleCreateRequest`（object{budgetPolicy, enabled, modelOverride, name, systemPrompt, toolPolicy}）：`budgetPolicy`: object；`enabled`: boolean；`modelOverride`: string；`name*`: string；`systemPrompt*`: string；`toolPolicy`: array<string>
- `AiWorkbenchRoleItem`（object{budgetPolicy, builtin, createdAt, enabled, id, modelOverride, name, revision, …}）：`budgetPolicy*`: object；`builtin*`: boolean；`createdAt*`: integer；`enabled*`: boolean；`id*`: integer；`modelOverride*`: string；`name*`: string；`revision*`: integer；`systemPrompt*`: string；`toolPolicy*`: array<string>；`updatedAt*`: integer
- `AiWorkbenchRoleResponse`（object{data}）：`data*`: object{budgetPolicy, builtin, createdAt, enabled, id, modelOverride, name, revision, …}
- `AiWorkbenchRoleUpdateRequest`（object{budgetPolicy, enabled, expectedRevision, modelOverride, name, systemPrompt, toolPolicy}）：`budgetPolicy`: object；`enabled`: boolean；`expectedRevision*`: integer；`modelOverride`: string；`name`: string；`systemPrompt`: string；`toolPolicy`: array<string>
- `AiWorkbenchRolesResponse`（object{data}）：`data*`: object{roles}
- `AiWorkbenchRunDetail`（object{agent, budgetUsage, conversationId, createdAt, delivery, diagnosis, error, eventCursor, …}）：`agent*`: object{id, name, reason}；`budgetUsage*`: object；`conversationId*`: integer；`createdAt*`: integer；`delivery*`: object{failed, skipped, total}；`diagnosis*`: object；`error*`: string；`eventCursor*`: integer；`finishedAt*`: integer；`id*`: integer；`input*`: string；`interrupted*`: boolean；…共 23 个字段
- `AiWorkbenchRunDetailResponse`（object{data}）：`data*`: `AiWorkbenchRunDetail`
- `AiWorkbenchRunEventsQuery`（object{after}）：`after`: integer
- `AiWorkbenchRunListQuery`（object{conversationId, cursor, limit, status, triggerId}）：`conversationId`: integer；`cursor`: integer；`limit`: integer；`status`: enum("running" | "completed" | "failed" | "aborted" | "budget_exceeded")；`triggerId`: integer
- `AiWorkbenchRunListResponse`（object{data, nextCursor}）：`data*`: array<`AiWorkbenchRunView`>；`nextCursor*`: integer
- `AiWorkbenchRunResponse`（object{data}）：`data*`: `AiWorkbenchRunView`
- `AiWorkbenchRunStopResponse`（object{data}）：`data*`: object{status}
- `AiWorkbenchRunView`（object{agent, budgetUsage, conversationId, createdAt, delivery, error, eventCursor, finishedAt, …}）：`agent*`: object{id, name, reason}；`budgetUsage*`: object；`conversationId*`: integer；`createdAt*`: integer；`delivery*`: object{failed, skipped, total}；`error*`: string；`eventCursor*`: integer；`finishedAt*`: integer；`id*`: integer；`interrupted*`: boolean；`model*`: string；`source*`: string；…共 21 个字段
- `AiWorkbenchToolCallListQuery`（object{cursor, limit}）：`cursor`: integer；`limit`: integer
- `AiWorkbenchToolCallListResponse`（object{data, nextCursor}）：`data*`: array<`AiWorkbenchToolCallView`>；`nextCursor*`: integer
- `AiWorkbenchToolCallView`（object{at, call, durationMs, failure, hint, ok, seq, source, …}）：`at*`: integer；`call*`: integer；`durationMs*`: integer；`failure*`: string；`hint*`: string；`ok*`: boolean；`seq*`: integer；`source*`: string；`summary*`: object；`tool*`: string
- `AiWorkbenchToolNameParams`（object{toolName}）：`toolName*`: string
- `AiWorkbenchTriggerDetail`（object{agentName, channelNames, createdAt, dedupe, delivery, enabled, eventKey, filter, …}）：`agentName*`: string；`channelNames*`: array<string>；`createdAt*`: integer；`dedupe*`: object{cooldownSeconds, suppressDuplicate}；`delivery*`: object{channelIds, deepLink}；`enabled*`: boolean；`eventKey*`: string；`filter*`: object{field, op, value}；`id*`: integer；`lastFiredAt*`: integer；`name*`: string；`nextFireAt*`: integer；…共 18 个字段
- `AiWorkbenchTriggerDetailResponse`（object{data}）：`data*`: `AiWorkbenchTriggerDetail`
- `AiWorkbenchTriggerListItem`（object{agentName, createdAt, enabled, eventKey, id, lastFiredAt, name, nextFireAt, …}）：`agentName*`: string；`createdAt*`: integer；`enabled*`: boolean；`eventKey*`: string；`id*`: integer；`lastFiredAt*`: integer；`name*`: string；`nextFireAt*`: integer；`presetKey*`: string；`schedule*`: string；`scheduleDescription*`: string；`type*`: enum("cron" | "event")；…共 13 个字段
- `AiWorkbenchTriggerListResponse`（object{data}）：`data*`: array<`AiWorkbenchTriggerListItem`>
- `ApiError`（object{error}）：`error*`: object{code, details, fieldErrors, message, requestId}
- `AuditExportQuery`（object{q, range}）：`q`: string；`range`: enum("7d" | "30d" | "90d" | "all")
- `AuditLogQuery`（object{page, pageSize, q, range}）：`page`: integer；`pageSize`: integer；`q`: string；`range`: enum("7d" | "30d" | "90d" | "all")
- `AuditLogsResponse`（object{data, pagination}）：`data*`: array<object{action, createdAt, detail, id, ip, requestId, targetId, targetName, …}>；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `AuthLoginResponse`（object{data}）：`data`: object{challenge, mfaRequired, user}
- `AuthUserResponse`（object{data}）：`data*`: object{user}
- `AutomationUpdate`（object{aiTriggerDailyRunLimit, aiTriggerSchedulerEnabled}）：`aiTriggerDailyRunLimit`: integer；`aiTriggerSchedulerEnabled`: boolean
- `B4HostCreate`（object{expiresAt, group, name, tags}）：`expiresAt`: string；`group`: string；`name*`: string；`tags`: array<string>
- `B4HostDeleteQuery`（object{confirmName}）：`confirmName*`: string
- `B4HostInstallCommandRequest`（object{base}）：`base*`: string
- `B4HostInstallCommandResponse`（object{data}）：`data*`: object{root, sudo, uninstall, version}
- `B4HostInstallLinkResponse`（object{data}）：`data*`: object{compat, expiresAt, root, sudo, url, version}
- `B4HostListQuery`（object{expiry, group, page, pageSize, q, sort, status, tag}）：`expiry`: enum("all" | "expired" | "within7d" | "unset")；`group`: string；`page`: integer；`pageSize`: integer；`q`: string；`sort`: enum("name" | "cpu" | "memory" | "lastReport")；`status`: enum("online" | "offline" | "pending")；`tag`: string
- `B4HostListResponse`（object{data, meta, pagination}）：`data*`: array<`B4HostView`>；`meta*`: object{agentLatestVersion, groups, summary, tags}；`pagination*`: `Pagination`
- `B4HostResponse`（object{data}）：`data*`: `B4HostView`
- `B4HostRotateResponse`（object{data}）：`data*`: object{lastRotatedAt}
- `B4HostSummary`（object{avgCpu, avgMemory, netDown, netUp, offline, online, pending, total}）：`avgCpu*`: number；`avgMemory*`: number；`netDown*`: number；`netUp*`: number；`offline*`: integer；`online*`: integer；`pending*`: integer；`total*`: integer
- `B4HostTokenRevealResponse`（object{data}）：`data*`: object{token}
- `B4HostUpdate`（object{alertCpuPct, alertDiskPct, alertDurationMinutes, alertEnabled, alertLoadPerCore, alertMemoryPct, autoUpdate, expiresAt, …}）：`alertCpuPct`: integer；`alertDiskPct`: integer；`alertDurationMinutes`: integer；`alertEnabled`: boolean；`alertLoadPerCore`: number；`alertMemoryPct`: integer；`autoUpdate`: boolean；`expiresAt`: string；`group`: string；`name`: string；`tags`: array<string>
- `B4HostView`（object{agentVersion, alertCpuPct, alertDiskPct, alertDurationMinutes, alertEnabled, alertLoadPerCore, alertMemoryPct, autoUpdate, …}）：`agentVersion*`: string；`alertCpuPct*`: integer；`alertDiskPct*`: integer；`alertDurationMinutes*`: integer；`alertEnabled*`: boolean；`alertLoadPerCore*`: number；`alertMemoryPct*`: integer；`autoUpdate*`: boolean；`expiresAt*`: string；`group*`: string；`id*`: integer；`last*`: object{arch, cpuCores, cpuPct, diskTotalBytes, diskUsedBytes, ip, latencyMs, load1, …}；…共 22 个字段
- `B4IdParams`（object{id}）：`id*`: string
- `B4MaintenanceCreate`（object{endsAt, note, scopeGroup, scopeMonitorIds, scopeType, startsAt, title}）：`endsAt*`: string；`note`: string；`scopeGroup`: string；`scopeMonitorIds`: array<integer>；`scopeType*`: enum("all" | "monitors" | "group")；`startsAt*`: string；`title*`: string
- `B4MaintenanceDeleteQuery`（object{confirmTitle}）：`confirmTitle*`: string
- `B4MaintenanceEndBody`（object{confirmTitle}）：`confirmTitle*`: string
- `B4MaintenanceIdParams`（object{id}）：`id*`: string
- `B4MaintenanceListResponse`（object{data, meta}）：`data*`: array<`B4MaintenanceWindowView`>；`meta*`: object{active, ended, upcoming}
- `B4MaintenanceResponse`（object{data}）：`data*`: `B4MaintenanceWindowView`
- `B4MaintenanceUpdate`（object{endsAt, note, scopeGroup, scopeMonitorIds, scopeType, startsAt, title}）：`endsAt`: string；`note`: string；`scopeGroup`: string；`scopeMonitorIds`: array<integer>；`scopeType`: enum("all" | "monitors" | "group")；`startsAt`: string；`title`: string
- `B4MaintenanceWindowView`（object{createdAt, endsAt, id, note, scopeGroup, scopeLabel, scopeMonitorIds, scopeType, …}）：`createdAt*`: string；`endsAt*`: string；`id*`: integer；`note*`: string；`scopeGroup*`: string；`scopeLabel*`: string；`scopeMonitorIds*`: array<integer>；`scopeType*`: enum("all" | "monitors" | "group")；`startsAt*`: string；`status*`: enum("active" | "upcoming" | "ended")；`title*`: string；`updatedAt*`: string
- `B4MetricsQuery`（object{range, step}）：`range`: enum("1h" | "24h" | "7d" | "30d")；`step`: integer
- `B4MetricsResponse`（object{data}）：`data*`: object{enabled, latencyOffsetSeconds, range, series, step}
- `B4MonitorAssertions`（object{bodyContains, bodyNotContains, header, json, maxResponseMs}）：`bodyContains`: string；`bodyNotContains`: string；`header`: object{name, value}；`json`: object{mode, path, value}；`maxResponseMs`: integer
- `B4MonitorCreate`（object{assertions, enabled, expectedStatus, group, intervalSeconds, method, name, notifyEnabled, …}）：`assertions`: object{bodyContains, bodyNotContains, header, json, maxResponseMs}；`enabled`: boolean；`expectedStatus`: integer；`group`: string；`intervalSeconds`: integer；`method`: enum("GET" | "HEAD")；`name*`: string；`notifyEnabled`: boolean；`retries`: integer；`target*`: string；`timeoutSeconds`: integer；`type*`: enum("http" | "tcp" | "ping")
- `B4MonitorDeleteQuery`（object{confirmName}）：`confirmName*`: string
- `B4MonitorDetailResponse`（object{data}）：`data*`: `B4MonitorDetailView`
- `B4MonitorDetailView`（object{assertionCount, assertions, availability24h, availability30d, certExpiresAt, chart, enabled, expectedStatus, …}）：`assertionCount*`: integer；`assertions*`: object{bodyContains, bodyNotContains, header, json, maxResponseMs}；`availability24h*`: number；`availability30d*`: number；`certExpiresAt*`: string；`chart*`: array<object{at, ms}>；`enabled*`: boolean；`expectedStatus*`: integer；`group*`: string；`heartbeats*`: array<`B4MonitorHeartbeat`>；`id*`: integer；`intervalSeconds*`: integer；…共 27 个字段
- `B4MonitorEnabled`（object{enabled}）：`enabled*`: boolean
- `B4MonitorHeartbeat`（object{attempts, checkedAt, errorType, httpStatus, responseMs, status}）：`attempts*`: integer；`checkedAt*`: string；`errorType*`: string；`httpStatus*`: integer；`responseMs*`: number；`status*`: enum("up" | "down")
- `B4MonitorIdParams`（object{id}）：`id*`: string
- `B4MonitorListResponse`（object{data, meta, pagination}）：`data*`: array<`B4MonitorView`>；`meta*`: object{notifyMissing, pingSupported, statusPage, summary}；`pagination*`: `Pagination`
- `B4MonitorMaintenance`（object{endsAt, title}）：`endsAt*`: string；`title*`: string
- `B4MonitorPaginationQuery`（object{page, pageSize}）：`page`: integer；`pageSize`: integer
- `B4MonitorResponse`（object{data}）：`data*`: `B4MonitorView`
- `B4MonitorSummary`（object{down, overall, paused, pending, total, unsupported, up}）：`down*`: integer；`overall*`: enum("normal" | "abnormal" | "checking" | "none")；`paused*`: integer；`pending*`: integer；`total*`: integer；`unsupported*`: integer；`up*`: integer
- `B4MonitorTargetRevealResponse`（object{data}）：`data*`: object{target}
- `B4MonitorUpdate`（object{assertions, confirmTargetChange, expectedStatus, group, intervalSeconds, method, name, notifyEnabled, …}）：`assertions`: object{bodyContains, bodyNotContains, header, json, maxResponseMs}；`confirmTargetChange`: boolean；`expectedStatus`: integer；`group`: string；`intervalSeconds`: integer；`method`: enum("GET" | "HEAD")；`name`: string；`notifyEnabled`: boolean；`retries`: integer；`target`: string；`timeoutSeconds`: integer；`type`: enum("http" | "tcp" | "ping")
- `B4MonitorView`（object{assertionCount, assertions, availability24h, availability30d, certExpiresAt, enabled, expectedStatus, group, …}）：`assertionCount*`: integer；`assertions*`: object{bodyContains, bodyNotContains, header, json, maxResponseMs}；`availability24h*`: number；`availability30d*`: number；`certExpiresAt*`: string；`enabled*`: boolean；`expectedStatus*`: integer；`group*`: string；`heartbeats*`: array<`B4MonitorHeartbeat`>；`id*`: integer；`intervalSeconds*`: integer；`lastCheckedAt*`: string；…共 25 个字段
- `B4PaginationQuery`（object{page, pageSize}）：`page`: integer；`pageSize`: integer
- `B4StatusEventCreate`（object{note, scopeGroup, scopeMonitorIds, scopeType, title}）：`note`: string；`scopeGroup`: string；`scopeMonitorIds`: array<integer>；`scopeType*`: enum("all" | "monitors" | "group")；`title*`: string
- `B4StatusEventDeleteQuery`（object{confirmTitle}）：`confirmTitle*`: string
- `B4StatusEventIdParams`（object{id}）：`id*`: string
- `B4StatusEventListResponse`（object{data, meta, pagination}）：`data*`: array<`B4StatusEventView`>；`meta*`: object{active, resolved}；`pagination*`: `Pagination`
- `B4StatusEventProgress`（object{note, status}）：`note`: string；`status`: enum("investigating" | "identified" | "monitoring" | "resolved")
- `B4StatusEventResponse`（object{data}）：`data*`: `B4StatusEventView`
- `B4StatusEventUpdate`（object{createdAt, note, status, statusLabel}）：`createdAt*`: string；`note*`: string；`status*`: enum("investigating" | "identified" | "monitoring" | "resolved")；`statusLabel*`: string
- `B4StatusEventUpdateBody`（object{scopeGroup, scopeMonitorIds, scopeType, title}）：`scopeGroup`: string；`scopeMonitorIds`: array<integer>；`scopeType`: enum("all" | "monitors" | "group")；`title`: string
- `B4StatusEventView`（object{createdAt, id, latestAt, latestNote, resolvedAt, scopeGroup, scopeLabel, scopeMonitorIds, …}）：`createdAt*`: string；`id*`: integer；`latestAt*`: string；`latestNote*`: string；`resolvedAt*`: string；`scopeGroup*`: string；`scopeLabel*`: string；`scopeMonitorIds*`: array<integer>；`scopeType*`: enum("all" | "monitors" | "group")；`status*`: enum("investigating" | "identified" | "monitoring" | "resolved")；`statusLabel*`: string；`title*`: string；…共 15 个字段
- `B4StatusPageResponse`（object{data}）：`data*`: `B4StatusPageView`
- `B4StatusPageTokenRevealResponse`（object{data}）：`data*`: object{token}
- `B4StatusPageUpdate`（object{enabled, tokenRequired}）：`enabled*`: boolean；`tokenRequired*`: boolean
- `B4StatusPageView`（object{enabled, path, tokenHint, tokenRequired}）：`enabled*`: boolean；`path*`: string；`tokenHint*`: string；`tokenRequired*`: boolean
- `BackupAutoConfigResponse`（object{data}）：`data*`: object{config, passphrase, serverTimezone}
- `BackupAutoConfigView`（object{autoEnabled, encryptionEnabled, hasRemotePassword, hasRemoteUsername, localDir, localRetention, remoteEnabled, remoteRetention, …}）：`autoEnabled*`: boolean；`encryptionEnabled*`: boolean；`hasRemotePassword*`: boolean；`hasRemoteUsername*`: boolean；`localDir*`: string；`localRetention*`: integer；`remoteEnabled*`: boolean；`remoteRetention*`: integer；`remoteUrl*`: string；`scheduleTime*`: string
- `BackupAutoRunView`（object{category, cleanupWarning, durationMs, encrypted, filename, finishedAt, httpStatus, localFileExists, …}）：`category*`: string；`cleanupWarning*`: boolean；`durationMs*`: integer；`encrypted*`: boolean；`filename*`: string；`finishedAt*`: string；`httpStatus*`: integer；`localFileExists*`: boolean；`outcome*`: enum("succeeded" | "failed" | "interrupted")；`remoteResult*`: enum("not_configured" | "uploaded" | "failed")；`sizeBytes*`: integer；`stage*`: enum("local" | "encrypt" | "remote" | null)；…共 13 个字段
- `BackupAutoStatusResponse`（object{data}）：`data*`: object{lastFailureAt, lastSuccessAt, manualCooldownUntil, nextRunAt, recentRuns, state}
- `BackupAutoStatusView`（object{lastFailureAt, lastSuccessAt, manualCooldownUntil, nextRunAt, recentRuns, state}）：`lastFailureAt*`: string；`lastSuccessAt*`: string；`manualCooldownUntil*`: string；`nextRunAt*`: string；`recentRuns*`: array<object{category, cleanupWarning, durationMs, encrypted, filename, finishedAt, httpStatus, localFileExists, …}>；`state*`: enum("idle" | "running_local" | "running_remote" | "failed")
- `BackupAutoUpdate`（object{autoEnabled, clearRemoteCredentials, encryptionEnabled, localDir, localRetention, remoteEnabled, remotePassword, remoteRetention, …}）：`autoEnabled`: boolean；`clearRemoteCredentials`: boolean；`encryptionEnabled`: boolean；`localDir`: string；`localRetention`: integer；`remoteEnabled`: boolean；`remotePassword`: string；`remoteRetention`: integer；`remoteUrl`: string；`remoteUsername`: string；`scheduleTime`: string
- `BackupExportRequest`（object{confirm}）：`confirm*`: boolean
- `BookSourceAggregateQuery`（object{healthFilter, mode, resourceIds}）：`healthFilter`: enum("all" | "reachable")；`mode`: enum("all" | "selected")；`resourceIds`: array<integer>
- `BookSourceAggregateResponse`（object{data}）：`data*`: object{healthFilter, stats, warnings}
- `BookSourceCheckItem`（object{attemptsL1, attemptsL2, bodyBytes, checkedAt, collections, disabled, elapsedMs, expired, …}）：`attemptsL1*`: integer；`attemptsL2*`: integer；`bodyBytes*`: integer；`checkedAt*`: string；`collections*`: array<object{enabled, id, name}>；`disabled*`: boolean；`elapsedMs*`: integer；`expired*`: boolean；`group*`: string；`hash*`: string；`host*`: string；`httpStatusL1*`: integer；…共 26 个字段
- `BookSourceDetailResponse`（object{data}）：`data*`: object{history, item, singleRateLimit}
- `BookSourceEstimateQuery`（object{mode, resourceIds}）：`mode`: enum("all" | "selected")；`resourceIds`: array<integer>
- `BookSourceEstimateResponse`（object{data}）：`data*`: object{activeRun, collections, disabledSources, limitedTo, mode, parseErrorCount, rateLimit, remaining, …}
- `BookSourceHashParams`（object{hash}）：`hash*`: string
- `BookSourceListQuery`（object{collectionId, page, pageSize, q, status}）：`collectionId`: integer；`page`: integer；`pageSize`: integer；`q`: string；`status`: enum("all" | "pass" | "suspect" | "unknown" | "unchecked")
- `BookSourceListResponse`（object{data, meta, pagination}）：`data*`: array<object{attemptsL1, attemptsL2, bodyBytes, checkedAt, collections, disabled, elapsedMs, expired, …}>；`meta*`: object{activeRun, collections, limits, rateLimit, summary}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `BookSourceSingleResponse`（object{data}）：`data*`: object{check, statusLabel}
- `CheckRunCreateRequest`（object{scope, type}）：`scope`: object{mode, resourceIds, sampleChannels, subscriptionIds}；`type*`: enum("subscription" | "book-source" | "tvbox")
- `CheckRunError`（object{code, message}）：`code*`: enum("check_run_timeout" | "check_run_interrupted" | "internal_error")；`message*`: string
- `CheckRunExportQuery`（object{format, status}）：`format*`: enum("csv")；`status`: enum("all" | "pass" | "suspect" | "unknown")
- `CheckRunIdParams`（object{id}）：`id*`: string
- `CheckRunListResponse`（object{data, pagination}）：`data*`: array<object{cancelledAt, createdAt, error, finishedAt, id, partial, progress, scope, …}>；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `CheckRunProgress`（object{checked, percent, remaining, total}）：`checked*`: integer；`percent*`: integer；`remaining*`: integer；`total*`: integer
- `CheckRunQuery`（object{page, pageSize, status, type}）：`page`: integer；`pageSize`: integer；`status`: enum("all" | "queued" | "running" | "finished" | "failed" | "cancelled")；`type`: enum("subscription" | "book-source" | "tvbox")
- `CheckRunResponse`（object{data}）：`data*`: object{cancelledAt, createdAt, error, finishedAt, id, partial, progress, scope, …}
- `CheckRunScope`（object{mode, resourceIds, sampleChannels, subscriptionIds}）：`mode`: enum("all" | "selected")；`resourceIds`: array<integer>；`sampleChannels`: boolean；`subscriptionIds`: array<string>
- `CheckRunView`（object{cancelledAt, createdAt, error, finishedAt, id, partial, progress, scope, …}）：`cancelledAt*`: string；`createdAt*`: string；`error*`: object{code, message}；`finishedAt*`: string；`id*`: string；`partial*`: boolean；`progress*`: object{checked, percent, remaining, total}；`scope*`: object{mode, resourceIds, sampleChannels, subscriptionIds}；`startedAt*`: string；`status*`: enum("queued" | "running" | "finished" | "failed" | "cancelled")；`summary*`: object{badLines, cancelled, channels, durationMs, failed, incomplete, interrupted, items, …}；`type*`: enum("subscription" | "book-source" | "tvbox")
- `CsvExport`（string）：string
- `EmptyBody`（object{}）：object{}
- `EmptyQuery`（object{}）：object{}
- `FieldError`（object{message, path}）：`message*`: string；`path*`: string
- `HolidayCalendar`（object{builtin, json, overrides, remote, warnings}）：`builtin*`: object{source, version, years, yearsText}；`json*`: string；`overrides*`: object{source, version, years, yearsText}；`remote*`: object{backup, conflictYears, effectiveYears, enabled, lastAttempt, lastError, lastManualRefreshAt, nextRefreshAt, …}；`warnings*`: array<string>
- `HolidayCalendarResponse`（object{data}）：`data*`: object{builtin, json, overrides, remote, warnings}
- `HolidayRefreshRequest`（object{year}）：`year`: unknown
- `HolidayRefreshResponse`（object{data}）：`data*`: object{conflictYears, remote, results, years}
- `HolidayRemote`（object{backup, conflictYears, effectiveYears, enabled, lastAttempt, lastError, lastManualRefreshAt, nextRefreshAt, …}）：`backup*`: object{description, hosts, label, source}；`conflictYears*`: array<integer>；`effectiveYears*`: array<integer>；`enabled*`: boolean；`lastAttempt*`: string；`lastError*`: object{at, code, host, httpStatus, source, year}；`lastManualRefreshAt*`: string；`nextRefreshAt*`: string；`primary*`: object{description, hosts, label, source}；`refreshHours*`: integer；`sourceStates*`: array<object{consecutiveFailures, hosts, label, lastAttempt, lastError, lastSuccess, nextRetryAt, source}>；`windowYears*`: array<integer>；…共 13 个字段
- `HolidaySaveRequest`（object{json}）：`json`: unknown
- `HolidaySourceRequest`（object{enabled, refreshHours}）：`enabled`: unknown；`refreshHours`: unknown
- `HolidaySourceResponse`（object{data}）：`data*`: object{remote}
- `LoginRequest`（object{password, username}）：`password*`: string；`username*`: string
- `LoginTwoFactorRequest`（object{challenge, code}）：`challenge*`: string；`code*`: string
- `LoginTwoFactorResponse`（object{data}）：`data*`: object{user}
- `MCP_AGGREGATION_CHECK_RESPONSE`（object{data}）：`data*`: object{aggregation, results}
- `MCP_AGGREGATION_CREATE`（object{description, enabled, expiresAt, name, slug}）：`description`: string；`enabled`: boolean；`expiresAt`: string；`name`: string；`slug`: string
- `MCP_AGGREGATION_LIST_RESPONSE`（object{data, meta, pagination}）：`data*`: array<object{activeTokenCount, createdAt, description, directPath, enabled, enabledServerCount, expiredTokenCount, expiresAt, …}>；`meta*`: object{aggregationCount, baseUrl, configuredInvalid, publicUrlAvailable, stats, urlSource, warning}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `MCP_AGGREGATION_RESPONSE`（object{data}）：`data*`: object{aggregation}
- `MCP_AGGREGATION_RESTORE_RESPONSE`（object{data}）：`data*`: object{aggregation, restoredFromVersionNo, version}
- `MCP_AGGREGATION_TOOLS_RESPONSE`（object{data}）：`data*`: object{aggregation, enabledCount, notice, toolCount, tools}
- `MCP_AGGREGATION_TOOLS_UPDATE`（unknown）：unknown
- `MCP_AGGREGATION_UPDATE`（object{description, enabled, expiresAt, name, slug}）：`description`: string；`enabled`: boolean；`expiresAt`: string；`name`: string；`slug`: string
- `MCP_AGG_TOOLS_QUERY`（object{refresh}）：`refresh`: boolean
- `MCP_BUILTIN_TOOLS_RESPONSE`（object{data}）：`data*`: object{availableToolCount, baseUrl, cachedAt, categories, configuredInvalid, effectiveCount, enabledCount, exposedToolCount, …}
- `MCP_BUILTIN_TOOLS_UPDATE`（object{categories, category, enabled, prefs, tools}）：`categories`: object；`category`: string；`enabled`: boolean；`prefs`: object；`tools`: object
- `MCP_BUILTIN_UPDATE`（object{enabled}）：`enabled`: boolean
- `MCP_BUILTIN_UPDATE_RESPONSE`（object{data}）：`data*`: object{server}
- `MCP_DELETE_AGG_QUERY`（object{confirm}）：`confirm`: boolean
- `MCP_EMPTY_BODY`（object{}）：object{}
- `MCP_EXPORT_QUERY`（object{confirm, format, id, plaintext, target}）：`confirm`: boolean；`format`: string；`id`: integer；`plaintext`: boolean；`target`: string
- `MCP_EXPORT_RESPONSE`（object{data}）：`data*`: object{baseUrl, config, content, format, id, notice, plaintext, publicUrlAvailable, …}
- `MCP_LIST_QUERY`（object{page, pageSize, q}）：`page`: integer；`pageSize`: integer；`q`: string
- `MCP_MEMBER_CHECK_RESPONSE`（object{data}）：`data*`: object{diff, member, result}
- `MCP_MEMBER_CREATE`（object{allowPrivate, args, command, cwd, enabled, env, headers, name, …}）：`allowPrivate`: boolean；`args`: array<string>；`command`: string；`cwd`: string；`enabled`: boolean；`env`: array<object{key, value}>；`headers`: array<object{key, value}>；`name`: string；`slug`: string；`timeout`: integer；`transport`: enum("stdio" | "http" | "sse" | "ws")；`url`: string
- `MCP_MEMBER_PARAMS`（object{id, sid}）：`id*`: string；`sid*`: string
- `MCP_MEMBER_RESPONSE`（object{data}）：`data*`: object{server}
- `MCP_MEMBER_UPDATE`（object{allowPrivate, args, command, cwd, enabled, env, headers, name, …}）：`allowPrivate`: boolean；`args`: array<string>；`command`: string；`cwd`: string；`enabled`: boolean；`env`: array<object{key, value}>；`headers`: array<object{key, value}>；`name`: string；`slug`: string；`timeout`: integer；`transport`: enum("stdio" | "http" | "sse" | "ws")；`url`: string
- `MCP_POSITIVE_ID`（string）：string
- `MCP_POSITIVE_ID_PARAMS`（object{id}）：`id*`: string
- `MCP_PREVIEW_QUERY`（object{profile}）：`profile`: string
- `MCP_PREVIEW_RESPONSE`（object{data}）：`data*`: object{count, notice, profile, scope, toolCount, tools}
- `MCP_PROFILES_RESPONSE`（object{data, pagination}）：`data*`: array<object{available, description, key, name, readonly, scopes, toolCount}>；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `MCP_PUBLIC_URL_RESPONSE`（object{data}）：`data*`: object{baseUrl, configuredInvalid, publicUrlAvailable, urlSource, warning}
- `MCP_RESOURCE_TOOLS_RESPONSE`（object{data}）：`data*`: object{cachedAt, enabledCount, lastError, notice, server, toolCount, tools}
- `MCP_RESOURCE_TOOLS_UPDATE`（unknown）：unknown
- `MCP_SERVER_CHECK_RESPONSE`（object{data}）：`data*`: object{diff, result, server}
- `MCP_SERVER_CREATE`（object{allowPrivate, args, command, cwd, directEnabled, enabled, env, headers, …}）：`allowPrivate`: boolean；`args`: array<string>；`command`: string；`cwd`: string；`directEnabled`: boolean；`enabled`: boolean；`env`: array<object{key, value}>；`headers`: array<object{key, value}>；`name`: string；`slug`: string；`timeout`: integer；`transport`: enum("stdio" | "http" | "sse" | "ws")；…共 13 个字段
- `MCP_SERVER_ID`（string）：string
- `MCP_SERVER_ID_PARAMS`（object{id}）：`id*`: string
- `MCP_SERVER_LIST_RESPONSE`（object{data, meta, pagination}）：`data*`: array<object{activeTokenCount, allowPrivate, builtin, createdAt, directEnabled, directPath, enabled, envCount, …}>；`meta*`: object{baseUrl, builtin, builtinCount, configuredInvalid, publicUrlAvailable, serverCount, stats, urlSource, …}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `MCP_SERVER_RESPONSE`（object{data}）：`data*`: object{server}
- `MCP_SERVER_TOOLS_RESPONSE`（object{data}）：`data*`: object{availableToolCount, baseUrl, cachedAt, categories, configuredInvalid, effectiveCount, enabledCount, exposedToolCount, …}
- `MCP_SERVER_UPDATE`（object{allowPrivate, args, command, cwd, directEnabled, enabled, env, headers, …}）：`allowPrivate`: boolean；`args`: array<string>；`command`: string；`cwd`: string；`directEnabled`: boolean；`enabled`: boolean；`env`: array<object{key, value}>；`headers`: array<object{key, value}>；`name`: string；`slug`: string；`timeout`: integer；`transport`: enum("stdio" | "http" | "sse" | "ws")；…共 13 个字段
- `MCP_TEST_CALL_BODY`（object{arguments, confirm, timeoutMs, tool}）：`arguments`: object；`confirm`: boolean；`timeoutMs`: integer；`tool`: string
- `MCP_TEST_CALL_RESPONSE`（object{data}）：`data*`: object{durationMs, errorCode, notice, ok, result, resultChars, tool, truncated}
- `MCP_TOKEN_CREATE`（object{expiresInDays, name, permanent, profile, rateLimit, toolScope}）：`expiresInDays`: integer；`name`: string；`permanent`: boolean；`profile`: enum("readonly" | "builder" | "full" | "admin")；`rateLimit`: integer；`toolScope`: array<string>
- `MCP_TOKEN_CREATE_RESPONSE`（object{data}）：`data*`: object{item, plaintext}
- `MCP_TOKEN_LIST_RESPONSE`（object{data, meta, pagination}）：`data*`: array<object{createdAt, enabled, endpointId, endpointType, expiresAt, id, lastUsedAt, name, …}>；`meta*`: object{endpointId, endpointType, profiles, summary}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `MCP_TOKEN_ROTATE_RESPONSE`（object{data}）：`data*`: object{item, plaintext, previousPrefix}
- `MCP_TOKEN_TOOLS_QUERY`（object{profile}）：`profile`: string
- `MCP_TOKEN_TOOLS_RESPONSE`（object{data}）：`data*`: object{count, notice, profile, scope, token, toolCount, tools}
- `MCP_TOOLS_RESET_RESPONSE`（object{data}）：`data*`: object{changed, config, effectiveCount, listChangedSent, version}
- `MCP_TOOLS_UPDATE_RESPONSE`（object{data}）：`data*`: object{affectedTokens, aggregationId, categories, changed, config, effectiveCount, listChangedSent, serverId, …}
- `MCP_VERSION_PARAMS`（object{id, versionId}）：`id*`: string；`versionId*`: string
- `McpAggregationView`（object{activeTokenCount, createdAt, description, directPath, enabled, enabledServerCount, expiredTokenCount, expiresAt, …}）：`activeTokenCount*`: integer；`createdAt*`: string；`description*`: string；`directPath*`: string；`enabled*`: boolean；`enabledServerCount*`: integer；`expiredTokenCount*`: integer；`expiresAt*`: string；`health*`: object{lastCheckAt, lastError, lastErrorCode, status, toolCount}；`id*`: integer；`members*`: array<object{aggregationId, allowPrivate, createdAt, enabled, envCount, headerCount, health, host, …}>；`name*`: string；…共 24 个字段
- `McpBuiltinServerView`（object{activeTokenCount, aliasPath, aliasUrl, allowPrivate, args, availableToolCount, builtin, command, …}）：`activeTokenCount*`: integer；`aliasPath*`: string；`aliasUrl*`: string；`allowPrivate*`: boolean；`args*`: array<string>；`availableToolCount*`: integer；`builtin*`: const(true)；`command*`: string；`createdAt*`: string；`directEnabled*`: boolean；`directPath*`: string；`effectiveToolCount*`: integer；…共 37 个字段
- `McpDiff`（object{added, removed, toolCount}）：`added*`: array<string>；`removed*`: array<string>；`toolCount*`: integer
- `McpHealth`（object{lastCheckAt, lastError, lastErrorCode, status, toolCount}）：`lastCheckAt*`: string；`lastError*`: string；`lastErrorCode`: string；`status*`: string；`toolCount*`: integer
- `McpMemberView`（object{aggregationId, allowPrivate, createdAt, enabled, envCount, headerCount, health, host, …}）：`aggregationId*`: integer；`allowPrivate*`: boolean；`createdAt*`: string；`enabled*`: boolean；`envCount*`: integer；`headerCount*`: integer；`health*`: object{lastCheckAt, lastError, lastErrorCode, status, toolCount}；`host*`: string；`id*`: integer；`lastCheckAt*`: string；`lastCheckStatus*`: string；`lastError*`: string；…共 19 个字段
- `McpProfileView`（object{available, description, key, name, readonly, scopes, toolCount}）：`available*`: boolean；`description*`: string；`key*`: string；`name*`: string；`readonly*`: boolean；`scopes*`: array<string>；`toolCount*`: integer
- `McpServerView`（object{activeTokenCount, allowPrivate, builtin, createdAt, directEnabled, directPath, enabled, envCount, …}）：`activeTokenCount*`: integer；`allowPrivate*`: boolean；`builtin*`: boolean；`createdAt*`: string；`directEnabled*`: boolean；`directPath*`: string；`enabled*`: boolean；`envCount*`: integer；`expiredTokenCount*`: integer；`hasConfig*`: boolean；`headerCount*`: integer；`health*`: object{lastCheckAt, lastError, lastErrorCode, status, toolCount}；…共 34 个字段
- `McpTokenView`（object{createdAt, enabled, endpointId, endpointType, expiresAt, id, lastUsedAt, name, …}）：`createdAt*`: string；`enabled*`: boolean；`endpointId*`: integer；`endpointType*`: enum("resource" | "aggregation")；`expiresAt*`: string；`id*`: integer；`lastUsedAt*`: string；`name*`: string；`permanent*`: boolean；`prefix*`: string；`profile*`: string；`rateLimit*`: integer；…共 18 个字段
- `MeResponse`（object{data}）：`data*`: object{authenticated, csrfToken, icpNumber, initialized, policeNumber, username, version}
- `NotificationChannelCreate`（object{allowInsecureAuth, bodyFormat, bodyTemplate, enabled, events, from, headerName, headerValue, …}）：`allowInsecureAuth`: boolean；`bodyFormat`: enum("standard" | "feishu" | "feishu-card" | "custom")；`bodyTemplate`: string；`enabled`: boolean；`events`: array<enum("source_sync_failed" | "subscription_threshold" | "book_source_check_failed" | "ai_gateway_error_burst" | "tvbox_check_failed" | "mcp_check_failed" | "mcp_tools_changed" | "ai_budget_alert" | "service_down" | "service_recovered" | "host_offline" | "host_recovered" | "host_threshold_alert" | "service_cert_expiring" | "aggregate_expiring" | "aggregate_expired" | "backup_succeeded" | "backup_failed" | "subscription_nodes_dropped" | "resource_changed")>；`from`: string；`headerName`: string；`headerValue`: string；`host`: string；`name*`: string；`password`: string；`port`: integer；…共 18 个字段
- `NotificationChannelDraft`（object{allowInsecureAuth, bodyFormat, bodyTemplate, enabled, events, from, headerName, headerValue, …}）：`allowInsecureAuth`: boolean；`bodyFormat`: enum("standard" | "feishu" | "feishu-card" | "custom")；`bodyTemplate`: string；`enabled`: boolean；`events`: array<enum("source_sync_failed" | "subscription_threshold" | "book_source_check_failed" | "ai_gateway_error_burst" | "tvbox_check_failed" | "mcp_check_failed" | "mcp_tools_changed" | "ai_budget_alert" | "service_down" | "service_recovered" | "host_offline" | "host_recovered" | "host_threshold_alert" | "service_cert_expiring" | "aggregate_expiring" | "aggregate_expired" | "backup_succeeded" | "backup_failed" | "subscription_nodes_dropped" | "resource_changed")>；`from`: string；`headerName`: string；`headerValue`: string；`host`: string；`id`: integer；`name`: string；`password`: string；…共 19 个字段
- `NotificationChannelEnabled`（object{enabled}）：`enabled*`: boolean
- `NotificationChannelListResponse`（object{data}）：`data*`: array<object{configAvailable, createdAt, enabled, events, hasSecret, id, lastTestAt, maskedTarget, …}>
- `NotificationChannelMutationResponse`（object{data}）：`data*`: object{channel}
- `NotificationChannelUpdate`（object{allowInsecureAuth, bodyFormat, bodyTemplate, clearBodyTemplate, clearHeaderName, clearHeaderValue, clearPassword, clearSigningSecret, …}）：`allowInsecureAuth`: boolean；`bodyFormat`: enum("standard" | "feishu" | "feishu-card" | "custom")；`bodyTemplate`: string；`clearBodyTemplate`: boolean；`clearHeaderName`: boolean；`clearHeaderValue`: boolean；`clearPassword`: boolean；`clearSigningSecret`: boolean；`clearUrl`: boolean；`enabled`: boolean；`events`: array<enum("source_sync_failed" | "subscription_threshold" | "book_source_check_failed" | "ai_gateway_error_burst" | "tvbox_check_failed" | "mcp_check_failed" | "mcp_tools_changed" | "ai_budget_alert" | "service_down" | "service_recovered" | "host_offline" | "host_recovered" | "host_threshold_alert" | "service_cert_expiring" | "aggregate_expiring" | "aggregate_expired" | "backup_succeeded" | "backup_failed" | "subscription_nodes_dropped" | "resource_changed")>；`from`: string；…共 24 个字段
- `NotificationChannelView`（object{configAvailable, createdAt, enabled, events, hasSecret, id, lastTestAt, maskedTarget, …}）：`configAvailable*`: boolean；`createdAt*`: string；`enabled*`: boolean；`events*`: array<enum("source_sync_failed" | "subscription_threshold" | "book_source_check_failed" | "ai_gateway_error_burst" | "tvbox_check_failed" | "mcp_check_failed" | "mcp_tools_changed" | "ai_budget_alert" | "service_down" | "service_recovered" | "host_offline" | "host_recovered" | "host_threshold_alert" | "service_cert_expiring" | "aggregate_expiring" | "aggregate_expired" | "backup_succeeded" | "backup_failed" | "subscription_nodes_dropped" | "resource_changed" | "test")>；`hasSecret*`: boolean；`id*`: integer；`lastTestAt*`: string；`maskedTarget*`: string；`meta*`: object{allowInsecureAuth, bodyFormat, from, hasBodyTemplate, hasHeaderValue, hasSigningSecret, headerName, host, …}；`name*`: string；`sendable*`: boolean；`type*`: string；…共 14 个字段
- `NotificationDeliveryListResponse`（object{data, meta, pagination}）：`data*`: array<object{attempts, channelId, channelName, createdAt, durationMs, eventLabel, eventType, id, …}>；`meta*`: object{retentionDays}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `NotificationDeliveryQuery`（object{page, pageSize}）：`page`: integer；`pageSize`: integer
- `NotificationDeliveryView`（object{attempts, channelId, channelName, createdAt, durationMs, eventLabel, eventType, id, …}）：`attempts*`: integer；`channelId*`: integer；`channelName*`: string；`createdAt*`: string；`durationMs*`: integer；`eventLabel*`: string；`eventType*`: string；`id*`: integer；`objectName*`: string；`reason*`: string；`result*`: string
- `NotificationEmptyBody`（object{}）：object{}
- `NotificationEmptyQuery`（object{}）：object{}
- `NotificationIdParams`（object{id}）：`id*`: string
- `NotificationTestResponse`（object{data}）：`data*`: object{deliveryId, durationMs, errorKind, kind, message, ok, status}
- `NotificationTestResult`（object{deliveryId, durationMs, errorKind, kind, message, ok, status}）：`deliveryId*`: integer；`durationMs*`: integer；`errorKind*`: string；`kind*`: string；`message*`: string；`ok*`: boolean；`status*`: integer
- `Pagination`（object{hasMore, page, pageSize, total, totalPages}）：`hasMore*`: boolean；`page*`: integer；`pageSize*`: integer；`total*`: integer；`totalPages*`: integer
- `PasswordUpdateRequest`（object{currentPassword, newPassword, username}）：`currentPassword*`: string；`newPassword`: string；`username`: string
- `PasswordUpdateResponse`（object{data}）：`data*`: object{passwordChanged, username}
- `PatTokenCreateRequest`（object{expiresInDays, name, permission}）：`expiresInDays`: integer；`name*`: string；`permission`: enum("readonly" | "readwrite")
- `PatTokenCreateResponse`（object{data}）：`data*`: object{item, token}
- `PatTokenIdParams`（object{id}）：`id*`: string
- `PatTokenListResponse`（object{data, meta}）：`data*`: array<`PatTokenView`>；`meta*`: object{activeCount, max}
- `PatTokenView`（object{createdAt, expiresAt, id, lastUsedAt, mask, name, permission, revokedAt, …}）：`createdAt*`: string；`expiresAt*`: string；`id*`: integer；`lastUsedAt*`: string；`mask*`: const("pat_****")；`name*`: string；`permission*`: enum("readonly" | "readwrite")；`revokedAt*`: string；`status*`: enum("active" | "expired" | "revoked")
- `PluginHostCheckUpdatesRequest`（object{autoApply}）：`autoApply`: boolean
- `PluginHostCheckUpdatesResponse`（object{data}）：`data*`: object{checkedAt, results}
- `PluginHostConfigField`（object{default, help, key, label, max, min, options, pattern, …}）：`default`: string；`help`: string；`key*`: string；`label*`: string；`max`: number；`min`: number；`options`: array<object{label, value}>；`pattern`: string；`placeholder`: string；`required`: boolean；`type*`: enum("string" | "password" | "url" | "number" | "boolean" | "select" | "list")
- `PluginHostConfigRequest`（object{restart, values}）：`restart`: boolean；`values*`: object
- `PluginHostConfigResponse`（object{data}）：`data*`: object{configReload, restartError, schema, secrets, values}
- `PluginHostDetail`（object{autoRestart, autoUpdate, configComplete, configFields, configReload, currentVersion, dataBytes, dataVersion, …}）：`autoRestart*`: boolean；`autoUpdate*`: boolean；`configComplete*`: boolean；`configFields*`: array<object{key, label, required, type}>；`configReload*`: enum("restart" | "live")；`currentVersion*`: string；`dataBytes*`: integer；`dataVersion*`: integer；`description*`: string；`displayName*`: string；`enabled*`: boolean；`hasUi*`: boolean；…共 37 个字段
- `PluginHostDetailResponse`（object{data}）：`data*`: object{autoRestart, autoUpdate, configComplete, configFields, configReload, currentVersion, dataBytes, dataVersion, …}
- `PluginHostDisplayNameRequest`（object{displayName}）：`displayName*`: string
- `PluginHostError`（object{code, message}）：`code*`: string；`message*`: string
- `PluginHostIdParams`（object{id}）：`id*`: string
- `PluginHostInstallRequest`（object{acknowledgeRisk, expectedCommit, expectedSha256, path, ref, repoUrl, sourceKind}）：`acknowledgeRisk*`: boolean；`expectedCommit`: string；`expectedSha256`: string；`path`: string；`ref`: string；`repoUrl`: string；`sourceKind*`: enum("git")
- `PluginHostLastError`（object{at, category, message}）：`at*`: string；`category*`: enum("invalid_package" | "manifest_invalid" | "incompatible" | "already_installed" | "version_not_higher" | "dependency_install_failed" | "download_failed" | "start_timeout" | "health_failed" | "crash" | "memory_limit" | "config_required" | "config_invalid" | "data_migration_failed" | "snapshot_failed" | "plugin_busy" | "invalid_state" | "not_ready" | "permission_denied" | "network_denied" | "rate_limited" | "revision_conflict" | "already_exists" | "engine_unavailable" | "not_found" | "version_missing" | "unsupported" | "internal")；`message*`: string
- `PluginHostListResponse`（object{data}）：`data*`: object{items, stats}
- `PluginHostLogEntry`（object{level, message, source, time}）：`level*`: enum("debug" | "info" | "warn" | "error")；`message*`: string；`source*`: enum("stdout" | "stderr" | "log.write")；`time*`: string
- `PluginHostLogsQuery`（object{before, level, limit}）：`before`: string；`level`: enum("debug" | "info" | "warn" | "error")；`limit`: integer
- `PluginHostLogsResponse`（object{data}）：`data*`: object{items}
- `PluginHostManifest`（object{apiVersion, compatibility, configReload, configSchema, dataVersion, description, entry, id, …}）：`apiVersion*`: string；`compatibility*`: object{subdeck}；`configReload*`: enum("restart" | "live")；`configSchema*`: array<object{default, help, key, label, max, min, options, pattern, …}>；`dataVersion*`: integer；`description*`: string；`entry*`: string；`id*`: string；`menu`: object{icon, label, path}；`name*`: string；`permissions*`: object{allowPrivateNetwork, hostApi, network, publicHttp}；`type*`: enum("connector" | "ai-adapter" | "utility")；…共 14 个字段
- `PluginHostPermissions`（object{allowPrivateNetwork, hostApi, network, publicHttp}）：`allowPrivateNetwork*`: boolean；`hostApi*`: array<enum("config.read" | "storage.kv" | "http.request" | "subscriptions.read" | "subscriptions.write" | "subscriptions.content.write" | "aggregates.read" | "aggregates.write" | "resources.read" | "notifications.emit" | "log.write")>；`network*`: array<string>；`publicHttp*`: boolean
- `PluginHostPreview`（object{action, archiveSha256, compatibility, configFields, configReload, dataVersion, dataVersionChange, description, …}）：`action*`: enum("install" | "upgrade" | "error")；`archiveSha256*`: string；`compatibility*`: object{constraint, currentVersion, ok}；`configFields*`: array<object{key, label, required, type}>；`configReload*`: enum("restart" | "live")；`dataVersion*`: integer；`dataVersionChange*`: object{from, needsMigrate, to}；`description*`: string；`error`: object{code, message}；`existing*`: object{dataVersion, id, name, version}；`lockfileSha256*`: string；`manifest*`: object{apiVersion, compatibility, configReload, configSchema, dataVersion, description, entry, id, …}；…共 25 个字段
- `PluginHostPreviewRequest`（object{path, ref, repoUrl, sourceKind}）：`path`: string；`ref`: string；`repoUrl*`: string；`sourceKind*`: enum("git")
- `PluginHostPreviewResponse`（object{data}）：`data*`: object{action, archiveSha256, compatibility, configFields, configReload, dataVersion, dataVersionChange, description, …}
- `PluginHostRollbackRequest`（object{acknowledgeDataLoss, acknowledgeRisk}）：`acknowledgeDataLoss`: boolean；`acknowledgeRisk`: boolean
- `PluginHostSettingsRequest`（object{autoRestart, autoUpdate}）：`autoRestart`: boolean；`autoUpdate`: boolean
- `PluginHostSource`（object{archiveSha256, commit, lockfileSha256, path, ref, refKind, repoUrl, resolvedCommit, …}）：`archiveSha256`: string；`commit`: string；`lockfileSha256`: string；`path`: string；`ref`: string；`refKind`: enum("branch" | "tag" | "commit" | "default")；`repoUrl`: string；`resolvedCommit`: string；`sourceKind*`: enum("git" | "upload")
- `PluginHostStats`（object{error, installed, needsConfig, running, stopped, updatable}）：`error*`: integer；`installed*`: integer；`needsConfig*`: integer；`running*`: integer；`stopped*`: integer；`updatable*`: integer
- `PluginHostSummary`（object{autoRestart, autoUpdate, configReload, dataVersion, description, displayName, enabled, hasUi, …}）：`autoRestart*`: boolean；`autoUpdate*`: boolean；`configReload*`: enum("restart" | "live")；`dataVersion*`: integer；`description*`: string；`displayName*`: string；`enabled*`: boolean；`hasUi*`: boolean；`healthAt*`: string；`id*`: string；`installedAt*`: string；`lastError*`: object{at, category, message}；…共 25 个字段
- `PluginHostTokenResponse`（object{data}）：`data*`: object{expiresAt, token}
- `PluginHostUninstallRequest`（object{confirmName, deleteData}）：`confirmName*`: string；`deleteData`: boolean
- `PluginHostUpgradeRequest`（object{acknowledgePermissions, acknowledgeRisk, expectedCommit, expectedSha256, path, preUpgradeBackup, ref, repoUrl, …}）：`acknowledgePermissions`: boolean；`acknowledgeRisk*`: boolean；`expectedCommit`: string；`expectedSha256`: string；`path`: string；`preUpgradeBackup`: boolean；`ref`: string；`repoUrl`: string；`sourceKind`: enum("git")
- `PricingPreviewRequest`（object{expression, time, usage}）：`expression*`: string；`time`: string；`usage`: object{audioSeconds, cacheRead, cacheWrite, characters, images, input, output, protocol, …}
- `PricingPreviewResponse`（object{data}）：`data*`: object{cost, holiday, tier, time, usage, variables, warnings, weekday, …}
- `PublicBaseView`（object{baseUrl, configuredInvalid, publicUrlAvailable, urlSource, warning}）：`baseUrl*`: string；`configuredInvalid*`: boolean；`publicUrlAvailable*`: boolean；`urlSource*`: enum("configured" | "request" | "relative")；`warning*`: object{code, message}
- `ResourceAi`（object{auth, baseUrl, endpoints, hasKey, limits, model, modelType, models, …}）：`auth`: enum("auto" | "bearer" | "x-api-key" | "none")；`baseUrl`: string；`endpoints`: array<object{method, name, path, type}>；`hasKey`: boolean；`limits`: unknown；`model`: string；`modelType`: string；`models`: array<object{budget, enabled, endpoints, mappings, model, pricing, type}>；`pricing`: object{cacheRead, cacheWrite, configured, expression, input, mode, modeUnknown, multiplier, …}；`protocol`: string；`thinkingPolicy`: enum("auto" | "always" | "never")；`typeConfig`: unknown
- `ResourceAiInput`（object{apiKey, auth, baseUrl, clearKey, endpoints, limits, model, modelType, …}）：`apiKey`: string；`auth`: enum("auto" | "bearer" | "x-api-key" | "none")；`baseUrl`: string；`clearKey`: boolean；`endpoints`: array<object{method, name, path, type}>；`limits`: unknown；`model`: string；`modelType`: string；`models`: array<object{budget, enabled, endpoints, mappings, model, pricing, type}>；`pricing`: object{cacheRead, cacheWrite, configured, expression, input, mode, modeUnknown, multiplier, …}；`protocol`: string；`thinkingPolicy`: enum("auto" | "always" | "never")；…共 13 个字段
- `ResourceAiKeyRevealResponse`（object{data}）：`data*`: object{apiKey, enabled, keyId, keyName}
- `ResourceAvailabilityQuery`（object{model, range, tzMinutes}）：`model`: string；`range`: enum("24h" | "7d" | "30d")；`tzMinutes`: integer
- `ResourceAvailabilityResponse`（object{data}）：`data*`: object{buckets, current, labels, model, range, resourceId, resourceName, since, …}
- `ResourceCreate`（object{ai, behavior, content, description, enabled, format, interval, kind, …}）：`ai`: object{apiKey, auth, baseUrl, clearKey, endpoints, limits, model, modelType, …}；`behavior`: enum("classical" | "domain" | "ipcidr")；`content`: string；`description`: string；`enabled`: boolean；`format`: enum("text" | "yaml")；`interval`: integer；`kind*`: enum("rules" | "tvbox_json" | "legado_book_source" | "opml" | "raw" | "ai_model")；`name*`: string；`ruleType`: enum("proxy" | "replace" | "toc")；`slug`: string；`sourceAutoUpdate`: boolean；…共 14 个字段
- `ResourceDetailResponse`（object{data}）：`data*`: object{ai, behavior, content, createdAt, description, enabled, format, id, …}
- `ResourceIdParams`（object{id}）：`id*`: integer
- `ResourceImportRequest`（object{kind, ruleType, url}）：`kind*`: enum("rules" | "tvbox_json" | "legado_book_source" | "opml" | "raw")；`ruleType`: enum("proxy" | "replace" | "toc")；`url*`: string
- `ResourceImportResponse`（object{data}）：`data*`: object{bytes, content, decodedKind, finalUrl, format, kind, ruleType, stats, …}
- `ResourceKeyParams`（object{id, keyId}）：`id*`: integer；`keyId*`: integer
- `ResourceListResponse`（object{data, meta, pagination}）：`data*`: array<object{ai, behavior, createdAt, description, enabled, format, id, interval, …}>；`meta`: object{stats}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `ResourceMutationResponse`（object{data}）：`data*`: object{resource, warnings}
- `ResourceRestoreResponse`（object{data}）：`data*`: object{resourceId, revision, updatedAt, version, warnings}
- `ResourceRuleFormatQuery`（object{aggregateId, format, resourceId, strategy}）：`aggregateId`: integer；`format*`: enum("mihomo-text" | "mihomo-yaml" | "sing-box" | "adguard" | "quantumultx" | "qx" | "quantumultx-text")；`resourceId`: integer；`strategy`: string
- `ResourceRulesAuditQuery`（object{resourceId}）：`resourceId*`: integer
- `ResourceRulesAuditResponse`（object{data}）：`data*`: object{conflicts, duplicates, found, malformedLines, policyCounts, reason, resource, stats, …}
- `ResourceStats`（object{bookSources, bytes, categories, duplicates, endpointTypes, entries, feeds, hasKey, …}）：`bookSources`: integer；`bytes`: integer；`categories`: integer；`duplicates`: integer；`endpointTypes`: array<string>；`entries`: integer；`feeds`: integer；`hasKey`: boolean；`lines`: integer；`lives`: integer；`missingName`: integer；`model`: string；…共 18 个字段
- `ResourceSummary`（object{ai, behavior, createdAt, description, enabled, format, id, interval, …}）：`ai`: object{auth, baseUrl, endpoints, hasKey, limits, model, modelType, models, …}；`behavior`: string；`createdAt`: string；`description`: string；`enabled`: boolean；`format`: string；`id*`: integer；`interval`: integer；`kind*`: enum("rules" | "tvbox_json" | "legado_book_source" | "opml" | "raw" | "ai_model")；`name*`: string；`revision*`: integer；`ruleType`: string；…共 22 个字段
- `ResourceSyncResponse`（object{data}）：`data*`: object{changed, resource, warnings}
- `ResourceTvboxPreviewResponse`（object{data}）：`data*`: object{channelCount, channels, multiRepo, resourceId, resourceName, source, truncated, warnings}
- `ResourceTvboxTemplates`（object{epgTemplate, logoTemplate}）：`epgTemplate`: string；`logoTemplate`: string
- `ResourceTvboxUpdateResponse`（object{data}）：`data*`: object{resource}
- `ResourceUpdate`（object{ai, behavior, content, description, enabled, format, interval, kind, …}）：`ai`: object{apiKey, auth, baseUrl, clearKey, endpoints, limits, model, modelType, …}；`behavior`: enum("classical" | "domain" | "ipcidr")；`content`: string；`description`: string；`enabled`: boolean；`format`: enum("text" | "yaml")；`interval`: integer；`kind`: enum("rules" | "tvbox_json" | "legado_book_source" | "opml" | "raw" | "ai_model")；`name*`: string；`ruleType`: enum("proxy" | "replace" | "toc")；`slug`: string；`sourceAutoUpdate`: boolean；…共 14 个字段
- `ResourceUpstreamKey`（object{cooldownUntil, createdAt, enabled, failureCount, id, keyPrefix, lastErrorCode, lastUsedAt, …}）：`cooldownUntil`: string；`createdAt`: string；`enabled`: boolean；`failureCount`: integer；`id`: integer；`keyPrefix`: string；`lastErrorCode`: string；`lastUsedAt`: string；`name`: string；`sort`: integer；`weight`: integer
- `ResourceUpstreamKeyCreate`（object{enabled, key, name}）：`enabled`: boolean；`key*`: string；`name`: string
- `ResourceUpstreamKeyListResponse`（object{data}）：`data*`: object{count, enabledCount, items, max, resource}
- `ResourceUpstreamKeyOrder`（object{ids}）：`ids*`: array<integer>
- `ResourceUpstreamKeyResponse`（object{data}）：`data*`: object{key}
- `ResourceUpstreamKeyTest`（object{modelRowId}）：`modelRowId`: integer
- `ResourceUpstreamKeyTestResponse`（object{data}）：`data*`: object{durationMs, errorKind, key, kind, message, ok, status}
- `ResourceUpstreamKeyUpdate`（object{enabled, key, name}）：`enabled`: boolean；`key`: string；`name`: string
- `ResourceValidationQuery`（object{page, pageSize, q}）：`page`: integer；`pageSize`: integer；`q`: string
- `ResourceValidationResponse`（object{data, meta, pagination}）：`data*`: array<object{enabled, errors, id, issues, kind, name, ruleType, slug, …}>；`meta*`: object{summary}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `ResourceVersionDiffQuery`（object{from, to}）：`from*`: integer；`to*`: integer
- `ResourceVersionDiffResponse`（object{data}）：`data*`: object{counts, fields, from, identical, lines, redaction, to, truncated}
- `ResourceVersionListResponse`（object{data, meta, pagination}）：`data*`: array<object{actor, aiFlags, contentBytes, contentHash, createdAt, id, isCurrent, payloadVersion, …}>；`meta*`: object{currentVersionId, currentVersionNo, note, retention}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `ResourceVersionMeta`（object{actor, aiFlags, contentBytes, contentHash, createdAt, id, isCurrent, payloadVersion, …}）：`actor`: string；`aiFlags`: object{allowPrivate, requiresAuth}；`contentBytes`: integer；`contentHash`: string；`createdAt`: string；`id`: integer；`isCurrent`: boolean；`payloadVersion`: integer；`resourceId`: integer；`restoredFromVersionNo`: integer；`source`: string；`summary`: unknown；…共 13 个字段
- `ResourceVersionParams`（object{id, versionId}）：`id*`: integer；`versionId*`: integer
- `ResourceVersionsQuery`（object{page, pageSize}）：`page`: integer；`pageSize`: integer
- `ResourceView`（object{ai, behavior, content, createdAt, description, enabled, format, id, …}）：`ai`: object{auth, baseUrl, endpoints, hasKey, limits, model, modelType, models, …}；`behavior`: string；`content*`: string；`createdAt`: string；`description`: string；`enabled`: boolean；`format`: string；`id*`: integer；`interval`: integer；`kind*`: enum("rules" | "tvbox_json" | "legado_book_source" | "opml" | "raw" | "ai_model")；`name*`: string；`revision*`: integer；…共 23 个字段
- `ResourcesListQuery`（object{enabled, kind, model, page, pageSize, q, ruleType}）：`enabled`: enum("all" | "on" | "off")；`kind`: enum("rules" | "tvbox_json" | "legado_book_source" | "opml" | "raw" | "ai_model")；`model`: enum("chat" | "embedding" | "rerank" | "tts" | "asr" | "image" | "video" | "moderation")；`page`: integer；`pageSize`: integer；`q`: string；`ruleType`: enum("proxy" | "replace" | "toc")
- `RuleFormatPreviewResponse`（object{data}）：`data*`: object{content, contentType, format, lastModified, skipped, stats}
- `SettingsResponse`（object{data}）：`data*`: object{publicBase, retentionCleanup, settings}
- `SettingsUpdate`（object{aggregateExpiryReminderDays, aiBudgetEnforcement, aiThinkingMinMaxTokens, aiThinkingMode, aiThinkingOverride, aiWorkbenchRetentionDays, autoEnabled, bookSourceCheckAutoEnabled, …}）：`aggregateExpiryReminderDays`: integer；`aiBudgetEnforcement`: boolean；`aiThinkingMinMaxTokens`: string；`aiThinkingMode`: enum("" | "off" | "passthrough")；`aiThinkingOverride`: enum("none" | "always" | "never")；`aiWorkbenchRetentionDays`: integer；`autoEnabled`: boolean；`bookSourceCheckAutoEnabled`: boolean；`bookSourceCheckIntervalHours`: enum(24 | 72 | 168)；`expireDays`: integer；`flowThreshold`: integer；`icpNumber`: string；…共 21 个字段
- `SettingsView`（object{aggregateExpiryReminderDays, aiBudgetEnforcement, aiThinkingMinMaxTokens, aiThinkingMode, aiThinkingOverride, aiTriggerDailyRunLimit, aiTriggerSchedulerEnabled, aiWorkbenchRetentionDays, …}）：`aggregateExpiryReminderDays*`: integer；`aiBudgetEnforcement*`: boolean；`aiThinkingMinMaxTokens*`: string；`aiThinkingMode*`: enum("" | "off" | "passthrough")；`aiThinkingOverride*`: enum("none" | "always" | "never")；`aiTriggerDailyRunLimit*`: integer；`aiTriggerSchedulerEnabled*`: boolean；`aiWorkbenchRetentionDays*`: integer；`autoEnabled*`: boolean；`bookSourceCheckAutoEnabled*`: boolean；`bookSourceCheckIntervalHours*`: integer；`expireDays*`: integer；…共 23 个字段
- `SetupRequest`（object{password, username}）：`password*`: string；`username*`: string
- `SubscriptionCheckItem`（object{attention, checkState, configChanged, currentSignature, displayName, enabled, engineReady, expire, …}）：`attention*`: object{any, expireHit, flowHit, reasons}；`checkState*`: enum("checked" | "local" | "running" | "never" | "config_changed" | "failed" | "unknown")；`configChanged*`: boolean；`currentSignature*`: string；`displayName*`: string；`enabled*`: boolean；`engineReady*`: boolean；`expire*`: object{daysLeft, expired, known, noExpiry, sourceAt, stale, value}；`host*`: string；`lastSuccessAt*`: string；`latest*`: object{checkedAt, configSignature, contentType, displayName, download, errorCode, errorKind, errorLabel, …}；`mergeSources*`: enum("" | "localFirst" | "remoteFirst")；…共 23 个字段
- `SubscriptionCreate`（object{accessToken, clearAccessToken, content, displayName, mergeSources, name, noCache, noFlow, …}）：`accessToken`: string；`clearAccessToken`: boolean；`content`: string；`displayName`: string；`mergeSources`: enum("" | "localFirst" | "remoteFirst")；`name*`: string；`noCache`: boolean；`noFlow`: boolean；`process`: array<unknown>；`remark`: string；`source`: enum("local" | "remote")；`subUserinfo`: string；…共 15 个字段
- `SubscriptionDetail`（object{content, displayName, enabled, hasAccessToken, host, id, link, mergeSources, …}）：`content*`: string；`displayName*`: string；`enabled*`: boolean；`hasAccessToken*`: boolean；`host*`: string；`id*`: string；`link*`: object{id, name, publicPath, slug}；`mergeSources*`: string；`name*`: string；`noCache*`: boolean；`noFlow*`: boolean；`process*`: array<unknown>；…共 19 个字段
- `SubscriptionDetailResponse`（object{data}）：`data*`: object{engineReady, hint, history, item, settings}
- `SubscriptionEnabledUpdate`（object{enabled}）：`enabled*`: boolean
- `SubscriptionIdParams`（object{id}）：`id*`: string
- `SubscriptionLinkRequest`（object{includeUnsupportedProxy, noFlow, prettyYaml, target}）：`includeUnsupportedProxy`: boolean；`noFlow`: boolean；`prettyYaml`: boolean；`target`: string
- `SubscriptionLinkResponse`（object{data}）：`data*`: object{format, hasAccessToken, link, url}
- `SubscriptionListQuery`（object{page, pageSize, q}）：`page`: integer；`pageSize`: integer；`q`: string
- `SubscriptionListResponse`（object{data, pagination}）：`data*`: array<object{displayName, enabled, hasAccessToken, host, id, link, mergeSources, name, …}>；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `SubscriptionMutationResponse`（object{data}）：`data*`: object{subscription, warnings}
- `SubscriptionOverview`（object{collections, configured, error, reachable, subscriptions}）：`collections*`: array<object{displayName, name, remark, subscriptions}>；`configured*`: boolean；`error*`: string；`reachable*`: boolean；`subscriptions*`: array<object{displayName, enabled, hasAccessToken, host, id, link, mergeSources, name, …}>
- `SubscriptionOverviewQuery`（object{page, pageSize, q, status}）：`page`: integer；`pageSize`: integer；`q`: string；`status`: enum("all" | "ok" | "failed" | "unknown" | "local")
- `SubscriptionOverviewResponse`（object{data, meta, pagination}）：`data*`: array<object{attention, checkState, configChanged, currentSignature, displayName, enabled, engineReady, expire, …}>；`meta*`: object{activeRun, auto, engineReady, generatedAt, lastCheckedAt, settings, summary}；`pagination*`: object{hasMore, page, pageSize, total, totalPages}
- `SubscriptionPreviewRequest`（object{accessToken, clearAccessToken, content, displayName, mergeSources, name, noCache, noFlow, …}）：`accessToken`: string；`clearAccessToken`: boolean；`content`: string；`displayName`: string；`mergeSources`: enum("" | "localFirst" | "remoteFirst")；`name*`: string；`noCache`: boolean；`noFlow`: boolean；`process`: array<unknown>；`remark`: string；`source`: enum("local" | "remote")；`subUserinfo`: string；…共 15 个字段
- `SubscriptionPreviewResponse`（object{data}）：`data*`: object{originalCount, processedCount}
- `SubscriptionSummary`（object{displayName, enabled, hasAccessToken, host, id, link, mergeSources, name, …}）：`displayName*`: string；`enabled*`: boolean；`hasAccessToken*`: boolean；`host*`: string；`id*`: string；`link*`: object{id, name, publicPath, slug}；`mergeSources*`: string；`name*`: string；`noCache*`: boolean；`noFlow*`: boolean；`processCount*`: integer；`remark*`: string；…共 14 个字段
- `SubscriptionUpdate`（object{accessToken, clearAccessToken, content, displayName, mergeSources, name, noCache, noFlow, …}）：`accessToken`: string；`clearAccessToken`: boolean；`content`: string；`displayName`: string；`mergeSources`: enum("" | "localFirst" | "remoteFirst")；`name`: string；`noCache`: boolean；`noFlow`: boolean；`process`: array<unknown>；`remark`: string；`source`: enum("local" | "remote")；`subUserinfo`: string；…共 15 个字段
- `TrafficQuery`（object{range, tzMinutes}）：`range`: enum("24h" | "7d" | "30d")；`tzMinutes`: integer
- `TrafficResponse`（object{data}）：`data*`: object{ai, kinds, range, series, since, targets, totals, variants}
- `TrafficStats`（object{ai, kinds, range, series, since, targets, totals, variants}）：`ai*`: object{accessChannels, aggregates, avgFirstByteMs, billableRequests, channels, costPartial, costStatus, countRequests, …}；`kinds*`: array<object{bytes, errors, kind, requests}>；`range*`: string；`series*`: array<object{bucket, bytes, errors, label, requests}>；`since*`: string；`targets*`: array<object{bytes, errors, kind, lastAt, requests, slug, targetId, targetName, …}>；`totals*`: object{aiRequests, bytes, errors, requests, targets}；`variants*`: array<object{bytes, kind, requests, variant}>
- `TvboxPreviewRequest`（object{config, content}）：`config`: unknown；`content`: unknown
- `TvboxPreviewResponse`（object{data}）：`data*`: object{preview}
- `TvboxSummaryResponse`（object{data}）：`data*`: object{activeRun, autoEnabled, lastCheckedAt, lastRun, limits, multiRepoResources, parseErrors, passed, …}
- `TwoFactorDisableRequest`（object{code, password}）：`code*`: string；`password*`: string
- `TwoFactorDisableResponse`（object{data}）：`data*`: object{enabled}
- `TwoFactorEnableRequest`（object{code}）：`code*`: string
- `TwoFactorEnableResponse`（object{data}）：`data*`: object{enabled, recoveryCodes}
- `TwoFactorSetupResponse`（object{data}）：`data*`: object{account, otpauthUrl, secret}
- `TwoFactorStatusResponse`（object{data}）：`data*`: object{available, configured, enabled, pending, recoveryCodesRemaining, required}

## 5. 示例

所有示例均由生成器根据契约中的路径与 schema 构造，字段名与状态码来自 OpenAPI。

### Cookie 会话认证（`sessionCookie`）

```http
GET /api/v1/auth/me
Cookie: cd_session=<admin-session>
```

响应（`200`，`MeResponse`）：

```json
{
  "data": {
    "initialized": false,
    "authenticated": false,
    "username": "<string>",
    "version": "<string>",
    "icpNumber": "<string>",
    "policeNumber": "<string>"
  }
}
```

### PAT 认证（`patBearer`）

```http
GET /api/v1/resources
Authorization: Bearer pat_<token>
```

响应（`200`，`ResourceListResponse`）：

```json
{
  "data": [
    {
      "id": 1,
      "slug": "<string>",
      "name": "<string>",
      "kind": "rules",
      "revision": 1,
      "ruleType": "<string>"
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 1,
    "total": 1,
    "totalPages": 1,
    "hasMore": false
  },
  "meta": {
    "stats": {
      "total": 0,
      "enabled": 0,
      "disabled": 0,
      "thirdParty": 0,
      "kinds": {
        "rules": 0,
        "tvbox_json": 0,
        "legado_book_source": 0,
        "opml": 0,
        "raw": 0,
        "ai_model": 0
      },
      "ruleTypes": {
        "proxy": 0,
        "replace": 0,
        "toc": 0
      }
    }
  }
}
```

### 错误响应（`ApiError`）

请求体：

```json
{
  "name": "<string>",
  "kind": "rules",
  "slug": "<string>",
  "ruleType": "proxy",
  "behavior": "classical",
  "format": "text",
  "interval": 60,
  "description": "<string>",
  "content": "<string>",
  "sourceUrl": "<string>",
  "sourceAutoUpdate": false,
  "sourceInterval": 300
}
```

```http
POST /api/v1/resources
```

响应（`422`，`ApiError`）：

```json
{
  "error": {
    "code": "<string>",
    "message": "<string>",
    "fieldErrors": [
      {
        "path": "<string>",
        "message": "<string>"
      }
    ],
    "requestId": "<string>",
    "details": {
      "parameter": "<string>",
      "index": 0,
      "length": 1,
      "missing": [
        "<string>"
      ],
      "status": "queued",
      "activeRunId": "<string>"
    }
  }
}
```

### 类别示例：资源（`resourcesList`）

```http
GET /api/v1/resources
```

响应（`200`，`ResourceListResponse`）：

```json
{
  "data": [
    {
      "id": 1,
      "slug": "<string>",
      "name": "<string>",
      "kind": "rules",
      "revision": 1,
      "ruleType": "<string>"
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 1,
    "total": 1,
    "totalPages": 1,
    "hasMore": false
  },
  "meta": {
    "stats": {
      "total": 0,
      "enabled": 0,
      "disabled": 0,
      "thirdParty": 0,
      "kinds": {
        "rules": 0,
        "tvbox_json": 0,
        "legado_book_source": 0,
        "opml": 0,
        "raw": 0,
        "ai_model": 0
      },
      "ruleTypes": {
        "proxy": 0,
        "replace": 0,
        "toc": 0
      }
    }
  }
}
```

### 类别示例：聚合（`aggregatesCreate`）

请求体：

```json
{
  "name": "<string>",
  "kind": "substore",
  "slug": "<string>",
  "enabled": false,
  "expiresAt": "<string>",
  "config": {
    "subscriptions": [
      {}
    ],
    "nodeDrop": {},
    "fullConfig": {},
    "options": {},
    "ruleType": "<string>",
    "behavior": "<string>"
  },
  "accessToken": "<token>",
  "subscriptions": [
    {}
  ],
  "ruleIds": [
    1
  ],
  "options": {}
}
```

```http
POST /api/v1/aggregates
```

响应（`201`，`AggregateMutationResponse`）：

```json
{
  "data": {
    "aggregate": {
      "id": 1,
      "slug": "<string>",
      "name": "<string>",
      "kind": "substore",
      "config": {},
      "ruleIds": [
        1
      ]
    },
    "warnings": [
      "<string>"
    ]
  }
}
```

### 类别示例：AI 工作台（`aiWorkbenchConversationCreate`）

请求体：

```json
{
  "title": "<string>"
}
```

```http
POST /api/v1/ai-workbench/conversations
```

响应（`201`，`AiWorkbenchConversationResponse`）：

```json
{
  "data": {
    "id": 1,
    "title": "<string>",
    "status": "<string>",
    "createdAt": 1,
    "updatedAt": 1,
    "lastMessageAt": 1
  }
}
```

### 类别示例：MCP（`mcpServersList`）

```http
GET /api/v1/mcp/servers
```

响应（`200`，`MCP_SERVER_LIST_RESPONSE`）：

```json
{
  "data": [
    {
      "id": 0,
      "name": "<string>",
      "slug": "<string>",
      "builtin": false,
      "locked": false,
      "transport": "stdio"
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 1,
    "total": 1,
    "totalPages": 1,
    "hasMore": false
  },
  "meta": {
    "baseUrl": "<string>",
    "urlSource": "<string>",
    "publicUrlAvailable": false,
    "warning": {
      "code": "<string>",
      "message": "<string>"
    },
    "configuredInvalid": false,
    "builtin": {
      "id": 0,
      "name": "<string>",
      "slug": "<string>",
      "builtin": true,
      "locked": true,
      "transport": "<string>"
    }
  }
}
```

### 类别示例：监控（`hostsList`）

```http
GET /api/v1/hosts
```

响应（`200`，`B4HostListResponse`）：

```json
{
  "data": [
    {
      "id": 1,
      "name": "<string>",
      "group": "<string>",
      "status": "online",
      "tokenHint": "<token>",
      "expiresAt": "<string>"
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 1,
    "total": 1,
    "totalPages": 1,
    "hasMore": false
  },
  "meta": {
    "summary": {
      "total": 1,
      "online": 1,
      "offline": 1,
      "pending": 1,
      "avgCpu": 1,
      "avgMemory": 1
    },
    "agentLatestVersion": "<string>",
    "tags": [
      "<string>"
    ],
    "groups": [
      "<string>"
    ]
  }
}
```

### 类别示例：设置（`settingsGet`）

```http
GET /api/v1/settings
```

响应（`200`，`SettingsResponse`）：

```json
{
  "data": {
    "settings": {
      "aiThinkingOverride": "none",
      "aiThinkingMode": "",
      "aiThinkingMinMaxTokens": "<token>",
      "aiBudgetEnforcement": false,
      "logRetentionDays": "<string>",
      "aiWorkbenchRetentionDays": 1
    },
    "publicBase": {
      "baseUrl": "<string>",
      "urlSource": "configured",
      "publicUrlAvailable": false,
      "warning": {
        "code": "<string>",
        "message": "<string>"
      },
      "configuredInvalid": false
    },
    "retentionCleanup": {
      "status": "done",
      "deleted": 0,
      "error": "<string>"
    }
  }
}
```
