> **已归档，禁止作为当前规范。** 归档日期：2026-11-13。本文件是 1.32.0 的 MCP 网关改造需求，已是历史记录；当前契约见 `docs/ai-assistant-mcp.md`。

# Sub-Deck MCP 网关与公开地址改造需求

- 状态：已在 1.32.0 实现
- 适用版本：1.32.0
- 关联需求：D9 MCP 服务器配置中心、1.31.0 内置 MCP
- 目标读者：产品、研发、测试

## 0. 一句话

把当前“MCP 配置中心 + 单个内置 MCP”升级为两层：

1. **资源层**：每个 MCP 服务可独立生成一个直连链接，单独对外提供服务；
2. **聚合层**：聚合配置独立管理自己的 MCP，可创建多个聚合，每个聚合可以有 0 个、1 个或 2 个以上 MCP，各自对外提供链接。

公开地址不再强制填写。默认按当前访问地址推导，`public_base_url` 仅作为可选覆盖。

---

## 1. 背景与现状

### 1.1 当前实现

1.31.0 的 D9 做的是 **MCP 配置中心 + 内置 MCP Server**，不是 MCP 网关：

- `src/mcp.js`：只保存外部 MCP 配置、生成 Claude Code / CC Switch 片段；不启动进程、不代理调用。
- `src/mcp-server.js`：内置 MCP 虚拟服务器 `id=0`、名称 `subdeck`，`/mcp` 只暴露 subdeck 自己的只读工具。
- `server.js`：
  - 内置项只允许修改 `enabled`；
  - `DELETE /api/mcp/servers/0` 返回 400；
  - `/mcp` 是内置 MCP 的唯一入口。
- `public_base_url`：当前是内置 MCP 生成对外 URL 的前置条件；未配置时内置项 URL 为空、导出时省略。

### 1.2 本次要解决的问题

- 单个 MCP 服务也需要能直接对外提供服务，而不是必须进入某个聚合；
- 聚合配置要独立管理自己的 MCP，不能把资源层的单 MCP 混进来；
- 聚合配置可以创建多个，每个聚合的 MCP 数量不设下限；
- 公开地址不应强制用户填写，应该按当前访问地址自动生成。

---

## 2. 术语与硬规则

| 术语 | 定义 |
|---|---|
| 资源层 MCP | 在“MCP 服务”中创建的 MCP，拥有唯一直接链接 `/mcp/s/<slug>` |
| 单 MCP 服务 | 资源层 MCP 的直连服务，只暴露这一个 MCP |
| 聚合配置 | 独立的 MCP 聚合实体，可创建多个 |
| 聚合层 MCP | 在某个聚合配置内部创建的 MCP，只属于该聚合 |
| 聚合服务 | 聚合配置对外提供的链接 `/mcp/g/<slug>` |

硬规则：

1. **资源层 MCP 不出现在任何聚合配置里。**
2. **聚合配置不引用、不显示资源层 MCP；聚合配置里的 MCP 是在聚合内新建的。**
3. **一个资源层 MCP 只有一个直连链接。**
4. **聚合配置可以有 0 个、1 个或 2 个以上 MCP，不强制至少 2 个。**
5. **聚合配置可以创建多个，每个聚合有自己的 MCP 列表、链接、Token 和启停状态。**
6. **内置 subdeck 资源固定**：不可删除、不可改名，只能启停。
7. **公开地址不是必填项**，默认按访问地址推导。

---

## 3. 产品模型

### 3.1 资源层

```text
资源层
  MCP A  →  直连链接 /mcp/s/a
  MCP B  →  直连链接 /mcp/s/b
  这些 MCP 不进入任何聚合配置
```

资源层负责：

- MCP 连接配置：stdio / http / sse / ws；
- URL / command / args / env / headers；
- 凭据加密保存；
- 启停；
- 直连服务开关；
- 工具清单、工具开关；
- 健康状态；
- 直连 Token。

内置 subdeck：

- `builtin = true`、`locked = true`；
- 固定名称 `subdeck`；
- 不可删除、不可改名、不可改传输方式；
- 只允许修改 `enabled`；
- 直连地址为 `/mcp/s/subdeck`；
- 兼容地址 `/mcp` 等价于 `/mcp/s/subdeck`；
- 默认启用直连。

### 3.2 聚合层

```text
聚合层
  聚合 1  →  /mcp/g/agg1
    ├─ MCP C（聚合内新建）
    └─ MCP D（聚合内新建）

  聚合 2  →  /mcp/g/agg2
    └─ MCP E（聚合内新建）

  聚合 3  →  /mcp/g/empty
    └─ 0 个 MCP，也可以存在
```

聚合层负责：

- 聚合配置的增删改查；
- 聚合内 MCP 的新建、编辑、删除、启停；
- MCP 数量 0 / 1 / 2+ 均可；
- 聚合级工具开关；
- 聚合级 Token；
- 聚合级启停；
- 聚合地址 `/mcp/g/<slug>`。

聚合内的 MCP：

- 只属于该聚合；
- 不生成 `/mcp/s/<slug>` 直连链接；
- 不跨聚合复用；
- 如需在另一个聚合使用同一上游，v1 采用“重新新建/复制配置”，不做引用。

### 3.3 两层完全独立

```text
资源层                              聚合层
┌─────────────────────┐        ┌─────────────────────┐
│ MCP A  /mcp/s/a      │        │ 聚合 1  /mcp/g/agg1  │
│ MCP B  /mcp/s/b      │        │   MCP C              │
│ 内置 subdeck /mcp/s/subdeck │  │   MCP D              │
└─────────────────────┘        └─────────────────────┘
          │                              │
          └──────── 不互相引用 ──────────┘
```

- 资源层不提供“加入聚合”的勾选；
- 聚合层不提供“从资源层选择 MCP”的勾选；
- 两套 MCP 的配置、凭据、工具开关、Token 完全独立。

---

## 4. 端点设计

### 4.1 地址

| 地址 | 用途 |
|---|---|
| `/mcp` | 兼容地址，等价于 `/mcp/s/subdeck` |
| `/mcp/s/<slug>` | 资源层单 MCP 直连服务 |
| `/mcp/g/<slug>` | 聚合服务 |

要求：

- `POST`：JSON-RPC 2.0；
- `GET`：SSE 通知流；
- `Authorization: Bearer <endpoint-token>`；
- 不接受查询参数传 Token；
- 协议版本沿用 MCP `2025-06-18`；
- 如果实现 `Mcp-Session-Id`，按 MCP Streamable HTTP 规范处理。

### 4.2 单 MCP 服务

`/mcp/s/<slug>`：

- 只解析到一个资源层 MCP；
- `tools/list` 返回该 MCP 的工具；
- 工具名保持原始名称；
- `tools/call` 直接路由到该 MCP；
- 资源停用或直连关闭 → `403 endpoint_disabled`；
- Token 绑定到该资源端点。

### 4.3 聚合服务

`/mcp/g/<slug>`：

- 解析到该聚合配置及其聚合内 MCP；
- MCP 数量 0：`initialize` 正常，`tools/list` 返回空数组 `[]`；
- MCP 数量 1：正常提供该 MCP 的工具；
- MCP 数量 2+：合并所有启用 MCP 的工具；
- 工具名统一加前缀：`<serverSlug>__<toolName>`；
- `tools/call` 按前缀路由到对应 MCP；
- 聚合停用 → `403 endpoint_disabled`；
- Token 绑定到该聚合端点。

### 4.4 工具命名

| 端点类型 | 工具名 |
|---|---|
| 资源直连 `/mcp/s/<slug>` | 原始工具名，例如 `list_resources` |
| 内置 `/mcp` | 原始工具名 |
| 聚合 `/mcp/g/<slug>` | 始终 `<serverSlug>__<toolName>` |

聚合即使只有 1 个 MCP，也统一加前缀。原因是后续增加第二个 MCP 时，已有工具名不会变化，避免客户端缓存和调用失效。

> 迁移说明（P8-R3，2026-11-11）：一次性全量重随机迁移会把既有 MCP server / 聚合 / 成员 slug 改写为随机格式，因此聚合端点的工具名前缀 `<serverSlug>__` 会随之变化。客户端必须重新拉取 `tools/list`，旧前缀调用返回 `tool_not_found`；Token 凭据不变，聚合 Token 的 `toolScope` 会同步重写成员前缀（属于派生数据修正，不是 Token 轮换）。资源直连 `/mcp/s/<slug>` 与内置 `/mcp` 的原始工具名不受影响。Token 与端点绑定不匹配返回 403 `token_endpoint_mismatch`，资源/聚合停用返回 403 `endpoint_disabled`。生产迁移必须先停写并 `PRAGMA wal_checkpoint(TRUNCATE)`，用 `--report` 生成清单、以 `--plan` 冻结 apply；生产目标缺 `--plan` 会被拒绝，副本演练不带的报告会标注“非预审计划”。

工具名约束：

- `serverSlug`：小写字母、数字、连字符，`^[a-z0-9][a-z0-9-]{1,40}$`；
- 最终工具名只使用 `A-Za-z0-9_-`；
- 解析 `tools/call` 时按第一个 `__` 分割：前半段是 serverSlug，后半段是原始工具名；
- 原始工具名中的非法字符按现有 `sanitize_tool_name` 规则处理。

### 4.5 空聚合

0 个 MCP 的聚合是合法配置：

- 可以创建、保存、启用；
- 可以创建 Token；
- `tools/list` 返回 `[]`；
- `tools/call` 返回 `tool_not_found`；
- UI 标记“空聚合，暂无工具”；
- 不因为 0 个 MCP 而禁止启用。

---

## 5. 功能需求

### 5.1 资源层 MCP

- 新增/编辑/删除资源层 MCP；
- 内置 subdeck 固定，仅可启停；
- 每个资源有唯一 `slug`；
- 每个资源有 `directEnabled` 开关；
- 每个资源生成唯一直接链接；
- 资源停用后：
  - 直连链接返回 `403 endpoint_disabled`；
  - Token 保留但不可用；
  - 重新启用即恢复。
- 删除资源：
  - 直连链接失效；
  - 该资源的 Token 撤销/失效；
  - 不影响任何聚合配置（因为聚合不引用资源层）。
- 外部 MCP 直连默认关闭，需显式开启；内置 subdeck 默认开启。

### 5.2 聚合配置

- 支持创建多个聚合；
- 每个聚合有唯一 `slug`；
- 聚合字段：名称、slug、描述、启停、创建/更新时间；
- 聚合内 MCP 支持新增/编辑/删除/启停；
- 聚合内 MCP 支持 stdio / http / sse / ws，与资源层使用同一套配置校验和加密模块；
- 聚合内 MCP 数量不设下限，0/1/2+ 均可；
- 聚合内 MCP 不生成直连链接；
- 聚合可单独启停；
- 聚合删除时，级联删除聚合内 MCP、工具开关、Token；
- 聚合支持复制（可选 P1）：复制配置和 MCP 列表，生成新的独立聚合。

### 5.3 工具开关

- 资源层：每个 MCP 支持工具级开关；
- 聚合层：每个聚合内 MCP 支持工具级开关；
- 默认只读工具开启，写工具默认关闭；
- 工具开关变化后：
  - 更新 `tools/list` 结果；
  - 向已连接客户端发送 `notifications/tools/list_changed`；
  - 记录审计。

### 5.4 Token 与权限

- Token 必须绑定到端点：
  - `endpointType = resource | aggregation`；
  - `endpointId`；
- 资源 Token 只能访问对应 `/mcp/s/<slug>`；
- 聚合 Token 只能访问对应 `/mcp/g/<slug>`；
- 不能用一个 Token 访问其他端点；
- Token 只存 SHA-256 哈希；
- 明文只在创建/轮换时返回一次；
- 支持有效期、撤销、轮换、限流；
- 支持 Profile / 工具范围；
- 默认不暴露写工具。

### 5.5 健康检查

- 资源层 MCP：真实 MCP `initialize` + `tools/list`；
- 聚合内 MCP：同样做真实 MCP 握手；
- 健康状态：`on` / `warn` / `bad`；
- 记录 `lastCheckAt`、`lastError`、工具数量；
- 健康检查失败不阻塞网关启动；
- 聚合 `tools/list` 使用缓存，避免上游超时拖垮小智等客户端。

### 5.6 审计与限流

- 每次 `tools/call` 记录：
  - 端点类型、端点 ID、端点 slug；
  - Token 名称/ID；
  - MCP 名称/slug；
  - 工具名；
  - 参数摘要；
  - 成功/失败、错误码、耗时；
- 不记录 Token 明文、env/header 值；
- 限流维度：
  - Token；
  - IP；
  - 端点；
  - 工具（网络类工具单独限流）。

### 5.7 导入导出

- 导出资源层单 MCP 配置；
- 导出聚合配置；
- 导出格式：Claude Code / CC Switch；
- 导出时使用当前请求推导的 base URL；
- 不在数据库存绝对 URL，只存 slug / 相对路径；
- 明文导出必须二次确认，响应 `no-store`。

---

## 6. 公开地址

### 6.1 目标

`public_base_url` 不再是必填项。默认根据当前访问地址生成 MCP 链接。

### 6.2 解析优先级

```text
1. 手动配置 public_base_url（可选覆盖）
2. 可信反向代理的 X-Forwarded-Proto / X-Forwarded-Host / X-Forwarded-Prefix
3. 当前请求的 Host + 是否 TLS
4. 兜底：相对路径 /mcp
```

### 6.3 服务端解析

建议新增：

```js
function resolvePublicBaseUrl(req) {
  const configured = getPublicBaseUrlSetting();
  if (configured) return configured;

  const trusted = isTrustedProxyRequest(req);
  const proto = trusted
    ? firstHeader(req.headers['x-forwarded-proto']) || (req.socket.encrypted ? 'https' : 'http')
    : (req.socket.encrypted ? 'https' : 'http');
  const host = trusted
    ? firstHeader(req.headers['x-forwarded-host']) || req.headers.host
    : req.headers.host;
  const prefix = trusted ? firstHeader(req.headers['x-forwarded-prefix']) || '' : '';

  if (!host || !/^[A-Za-z0-9.-]+(?::\d+)?$/.test(host)) return '';
  return `${proto === 'https' ? 'https' : 'http'}://${host}${prefix.replace(/\/+$/, '')}`;
}
```

要求：

- 只有通过 `PROXY_SOCKET`、`PROXY_SECRET` 或 `TRUST_PROXY` 识别的可信代理，才采信 `X-Forwarded-*`；
- 直连请求只使用 `Host` 和 `req.socket.encrypted`；
- 校验 Host 格式，禁止用户信息、路径、控制字符；
- 解析失败返回空字符串；
- API 返回 `baseUrl`、`urlSource`（`configured` / `request` / `relative`）。

### 6.4 前端生成链接

复制按钮优先使用浏览器当前地址：

```js
const base = window.location.origin;
const url = `${base}/mcp/s/${slug}`;
```

原因：用户从哪个地址打开管理页，生成的链接就与他当前可访问的入口一致。

服务端推导主要用于：

- API 返回；
- 导出配置；
- 没有浏览器上下文的场景。

### 6.5 设置页

`public_base_url` 改为可选：

```text
对外地址（可选）
留空：按当前访问地址自动生成
填写：强制使用这个地址，例如 https://subdeck.gow.cc
```

### 6.6 移除旧警告

删除 `public_base_url_missing` 警告。

仅在既没有 `public_base_url`、又无法从请求推导 Host 时，返回：

```text
public_url_unavailable
```

提示“无法生成绝对地址，请使用相对路径或配置对外地址”。

### 6.7 nginx 要求

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host $host;
```

子路径部署时增加：

```nginx
proxy_set_header X-Forwarded-Prefix /subdeck;
```

同时配置 `TRUST_PROXY` 或 `PROXY_SECRET`，只信任自己的 nginx。

---

## 7. 数据模型

### 7.1 资源层

```sql
mcp_servers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  slug          TEXT NOT NULL UNIQUE,
  transport     TEXT NOT NULL,
  config_cipher TEXT NOT NULL,
  host          TEXT NOT NULL DEFAULT '',
  enabled       INTEGER NOT NULL DEFAULT 1,
  direct_enabled INTEGER NOT NULL DEFAULT 0,
  builtin       INTEGER NOT NULL DEFAULT 0,
  locked        INTEGER NOT NULL DEFAULT 0,
  last_check_status TEXT NOT NULL DEFAULT '',
  last_check_at TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
```

内置 subdeck 仍然不落库，使用虚拟 `id=0`；`builtin=1`、`locked=1`、`slug='subdeck'`、`direct_enabled=1`。

### 7.2 聚合层

```sql
mcp_aggregations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

mcp_aggregation_servers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregation_id INTEGER NOT NULL,
  name           TEXT NOT NULL,
  slug           TEXT NOT NULL,
  transport      TEXT NOT NULL,
  config_cipher  TEXT NOT NULL,
  host           TEXT NOT NULL DEFAULT '',
  enabled        INTEGER NOT NULL DEFAULT 1,
  last_check_status TEXT NOT NULL DEFAULT '',
  last_check_at  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (aggregation_id, slug)
);

mcp_aggregation_tools (
  aggregation_id INTEGER NOT NULL,
  server_id      INTEGER NOT NULL,
  tool_name      TEXT NOT NULL,
  enabled        INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (aggregation_id, server_id, tool_name)
);
```

### 7.3 Token

```sql
mcp_tokens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  endpoint_type TEXT NOT NULL,  -- resource / aggregation
  endpoint_id   INTEGER NOT NULL,
  profile       TEXT NOT NULL DEFAULT 'readonly',
  token_hash    TEXT NOT NULL,
  token_prefix  TEXT NOT NULL,
  scopes        TEXT NOT NULL DEFAULT 'read',
  rate_limit    INTEGER NOT NULL DEFAULT 60,
  expires_at    TEXT,
  last_used_at  TEXT,
  enabled       INTEGER NOT NULL DEFAULT 1,
  revoked_at    TEXT,
  created_at    TEXT NOT NULL
);
```

迁移：

- 现有内置 MCP Token 映射到 `endpoint_type='resource', endpoint_id=0`；
- `/mcp` 继续可用；
- 现有外部 MCP 配置迁移为资源层 MCP，`direct_enabled` 默认 0，需显式开启。

### 7.4 工具缓存

```sql
mcp_tool_cache (
  server_kind   TEXT NOT NULL,  -- resource / aggregation
  server_id     INTEGER NOT NULL,
  tools_json    TEXT NOT NULL,
  tool_count    INTEGER NOT NULL DEFAULT 0,
  last_seen_at  TEXT,
  last_error    TEXT,
  PRIMARY KEY (server_kind, server_id)
);
```

用途：

- 网关 `tools/list` 快速返回；
- 上游异常时继续使用最近缓存；
- 避免小智 10 秒初始化超时。

---

## 8. API 设计

### 8.1 资源层

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/mcp/servers` | 资源列表，含内置项、直连 URL、Token 概览 |
| POST | `/api/mcp/servers` | 新建资源层 MCP |
| PUT | `/api/mcp/servers/:id` | 编辑资源；内置只允许 `enabled` |
| DELETE | `/api/mcp/servers/:id` | 删除资源；`id=0` 返回 400 |
| PUT | `/api/mcp/servers/:id` | body 增加 `directEnabled` |
| GET | `/api/mcp/servers/:id/tools` | 工具列表与开关 |
| PUT | `/api/mcp/servers/:id/tools` | 保存工具开关 |
| GET | `/api/mcp/servers/:id/tokens` | 该资源 Token |
| POST | `/api/mcp/servers/:id/tokens` | 创建 Token |

### 8.2 聚合层

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/mcp/aggregations` | 聚合列表，含 MCP 数量、地址、状态 |
| POST | `/api/mcp/aggregations` | 新建聚合，允许 0 个 MCP |
| GET | `/api/mcp/aggregations/:id` | 聚合详情 |
| PUT | `/api/mcp/aggregations/:id` | 编辑名称/slug/描述/启停 |
| DELETE | `/api/mcp/aggregations/:id` | 删除聚合及内部 MCP |
| POST | `/api/mcp/aggregations/:id/servers` | 在聚合内新建 MCP |
| PUT | `/api/mcp/aggregations/:id/servers/:serverId` | 编辑聚合内 MCP |
| DELETE | `/api/mcp/aggregations/:id/servers/:serverId` | 删除聚合内 MCP |
| GET | `/api/mcp/aggregations/:id/tools` | 聚合工具列表 |
| PUT | `/api/mcp/aggregations/:id/tools` | 保存工具开关 |
| GET | `/api/mcp/aggregations/:id/tokens` | 聚合 Token |
| POST | `/api/mcp/aggregations/:id/tokens` | 创建聚合 Token |

### 8.3 导出

```text
GET /api/mcp/export?target=resource&id=0&format=claude
GET /api/mcp/export?target=aggregation&id=1&format=claude
```

- 使用 `resolvePublicBaseUrl(req)`；
- 未配置 `public_base_url` 时不再省略内置项；
- 只有无法推导 Host 时才返回 `public_url_unavailable`。

### 8.4 运行时

```text
POST /mcp/s/:slug
GET  /mcp/s/:slug
POST /mcp/g/:slug
GET  /mcp/g/:slug
POST /mcp
GET  /mcp
```

---

## 9. UI 设计

### 9.1 资源页：MCP 服务

```text
MCP 服务
  [+ 新建 MCP]

  内置 subdeck 🔒
    类型：内置 HTTP
    直连服务：/mcp/s/subdeck   [复制] [启用]
    工具：26 个
    Token：2 个

  外部 MCP
    直连服务：/mcp/s/github    [复制] [启用]
    工具：12 个
    [编辑] [删除]
```

要求：

- 内置项固定置顶；
- 没有删除/改名按钮；
- 外部项有删除、编辑；
- 直连服务有独立开关；
- 复制按钮使用 `window.location.origin`；
- 不出现“加入聚合”勾选。

### 9.2 聚合页：MCP 聚合

```text
MCP 聚合
  [+ 新建聚合]

  agg1  /mcp/g/agg1   [复制] [启用] [Token]
    MCP C  [编辑] [删除]
    MCP D  [编辑] [删除]
    [+ 添加 MCP]

  empty /mcp/g/empty  [复制] [启用] [Token]
    （暂无 MCP）
```

新建聚合：

```text
名称：agg1
Slug：agg1
描述：可选

[保存]
```

- 创建时允许 0 个 MCP；
- 聚合内“添加 MCP”打开与资源层相同的 MCP 配置表单；
- 聚合内 MCP 只属于该聚合；
- 聚合列表显示 MCP 数量；
- 空聚合显示“暂无 MCP”，但仍可复制地址和启用。

### 9.3 设置页

```text
对外地址（可选）
[____________________________________]
留空：按当前访问地址自动生成
填写：强制使用该地址
```

---

## 10. 兼容与迁移

1. `/mcp` 继续可用，等价于 `/mcp/s/subdeck`。
2. 现有内置 MCP Token 迁移到 `endpoint_type='resource', endpoint_id=0`。
3. 现有外部 MCP 配置迁移为资源层 MCP：
   - `slug` 自动生成；
   - `direct_enabled=0`，需用户显式开启；
   - 不自动加入任何聚合（聚合内 MCP 必须新建）。
4. `public_base_url`：
   - 已有值继续作为覆盖；
   - 空值改为按请求推导；
   - 删除 `public_base_url_missing` 警告。
5. 现有导出：
   - 内置项不再因为缺少 `public_base_url` 被省略；
   - 外部资源导出行为保持；
   - 聚合导出为新增能力。

---

## 11. 安全要求

1. **Token 绑定端点**：资源 Token 不能访问聚合，聚合 Token 不能访问资源。
2. **默认不暴露写工具**：写工具必须显式开启。
3. **不转发客户端 Token 给上游**：上游凭据由服务端单独保存。
4. **stdio MCP 仅管理员可配置**：需要进程隔离、环境变量白名单、超时和资源限制。
5. **Host / X-Forwarded-* 校验**：只信任可信代理，防止 Host 注入和错误链接。
6. **Token 哈希存储**：列表只显示前缀，明文只返回一次。
7. **审计不记录密钥**：env、headers、Token 明文不得进入日志/审计。
8. **管理接口不公开**：`/api/mcp/*` 需要登录；`/mcp*` 只接受 Bearer Token。
9. **限流**：Token、IP、端点、工具四个维度。
10. **删除保护**：内置 subdeck 不可删除；聚合删除需要二次确认。

---

## 12. 验收标准

### 12.1 资源层

- [ ] 内置 subdeck 固定置顶，不可删除、不可改名，只能启停。
- [ ] `DELETE /api/mcp/servers/0` 返回 400。
- [ ] 外部 MCP 可新建、编辑、删除、启停。
- [ ] 每个资源层 MCP 有唯一 `/mcp/s/<slug>`。
- [ ] 资源直连默认关闭，开启后 Token 可调用。
- [ ] 资源停用后直连返回 403，重新启用恢复。
- [ ] 资源直连的 `tools/list` 使用原始工具名。

### 12.2 聚合层

- [ ] 可创建多个聚合。
- [ ] 聚合可以 0 个 MCP 创建、保存、启用。
- [ ] 空聚合 `tools/list` 返回 `[]`。
- [ ] 聚合可以只有 1 个 MCP，并正常提供服务。
- [ ] 聚合可以有 2 个以上 MCP，工具合并。
- [ ] 聚合工具名始终为 `<serverSlug>__<toolName>`。
- [ ] `tools/call` 能按前缀正确路由。
- [ ] 聚合内 MCP 不出现在资源层列表。
- [ ] 资源层 MCP 不出现在聚合配置里。
- [ ] 聚合 Token 不能访问其他聚合或资源直连。
- [ ] 删除聚合会清理内部 MCP、工具开关和 Token。

### 12.3 公开地址

- [ ] 不填写 `public_base_url` 时，通过 `http://host:port` 访问，链接使用该地址。
- [ ] 通过 `https://subdeck.gow.cc` 访问，链接使用该域名。
- [ ] 配置 `public_base_url` 时，始终使用配置值。
- [ ] 不可信来源伪造 `X-Forwarded-Host` 时不采信。
- [ ] 复制按钮使用 `window.location.origin`。
- [ ] 数据库不保存绝对 URL。
- [ ] 不再出现 `public_base_url_missing` 警告。
- [ ] 无法推导地址时返回 `public_url_unavailable`。

### 12.4 性能与稳定性

- [ ] 网关 `tools/list` 在 10 秒内返回（小智 MCP 初始化超时）。
- [ ] 上游离线时使用缓存工具列表，不阻塞端点启动。
- [ ] 工具开关变化发送 `notifications/tools/list_changed`。
- [ ] 100 个工具以内 `tools/list` 响应正常分页。

---

## 13. 测试矩阵

| 场景 | 操作 | 预期 |
|---|---|---|
| 内置保护 | `DELETE /api/mcp/servers/0` | 400，配置不变 |
| 内置启停 | `PUT /api/mcp/servers/0 {enabled:false}` | `/mcp` 返回 403 |
| 单 MCP 直连 | 创建资源，开启直连，创建 Token | `/mcp/s/<slug>` 可 `tools/list`、`tools/call` |
| 单 MCP 停用 | 停用资源 | 直连 403，Token 保留 |
| 空聚合 | 创建 0 个 MCP 的聚合并启用 | `initialize` 成功，`tools/list` 为 `[]` |
| 单 MCP 聚合 | 聚合内添加 1 个 MCP | 工具名为 `slug__tool`，调用成功 |
| 多 MCP 聚合 | 聚合内添加 2 个 MCP | 工具合并，按前缀路由 |
| 聚合隔离 | 用聚合 A 的 Token 调聚合 B | 401/403 |
| 资源隔离 | 用资源 Token 调聚合 | 401/403 |
| 工具开关 | 关闭某工具后刷新 | `tools/list` 不含该工具，调用返回 `tool_disabled` |
| 公开地址 | 不带 `public_base_url` 从 LAN 访问 | 链接为 LAN 地址 |
| 公开地址 | 通过 nginx 域名访问 | 链接为域名地址 |
| 公开地址 | 配置 `public_base_url` | 链接为配置值 |
| 伪造型头 | 非可信来源发 `X-Forwarded-Host` | 使用真实 Host，不采信伪造值 |
| 导出 | 导出内置项 | 不再因缺少 `public_base_url` 省略 |
| 兼容 | 旧客户端访问 `/mcp` | 等价 `/mcp/s/subdeck`，工具名不变 |

---

## 14. 非目标

1. 不把资源层 MCP 自动加入任何聚合。
2. 不支持聚合嵌套聚合。
3. 不要求 `public_base_url` 必填。
4. 不默认暴露写工具。
5. v1 不支持跨聚合复用同一个聚合内 MCP 配置；需要时复制配置。
6. 不改变现有内置 MCP 的只读工具边界。
7. 不把绝对 URL 写入数据库。

---

## 15. 研发触点

| 文件/模块 | 改动 |
|---|---|
| `src/db.js` | 新增 `mcp_aggregations`、`mcp_aggregation_servers`、`mcp_aggregation_tools`、`mcp_tool_cache`；`mcp_servers` 增加 `slug`、`direct_enabled`、`builtin`、`locked` |
| `src/mcp.js` | 保持资源层配置中心；增加 slug、直连开关、按端点 Token |
| `src/mcp-server.js` | 从“内置 MCP”重构为“端点解析 + 工具合并/路由” |
| 新增 `src/mcp-gateway.js` | 资源直连、聚合解析、工具前缀、`tools/list`、`tools/call` |
| 新增 `src/public-url.js` | `resolvePublicBaseUrl`、可信代理判断、Host 校验 |
| `server.js` | 新增 `/mcp/s/:slug`、`/mcp/g/:slug`；`/mcp` 兼容；API 路由 |
| `src/settings.js` | `public_base_url` 改为可选覆盖 |
| `public/js/mcp.js` | 资源页直连链接；新增聚合页；复制用 `location.origin` |
| `test/mcp-*` | 补充资源直连、聚合 0/1/2+、隔离、公开地址、兼容性测试 |
| `README.md` / `docs` | 更新 MCP 功能说明和部署说明 |

---

## 16. 关键决策记录

| 决策 | 结论 |
|---|---|
| 资源层与聚合层是否互相引用 | 不引用，完全独立 |
| 聚合配置是否必须 2 个以上 MCP | 不必须，0/1/2+ 均可 |
| 聚合内 MCP 是否生成直连链接 | 不生成，只通过聚合端点暴露 |
| 单 MCP 直连工具名 | 原始工具名 |
| 聚合工具名 | 始终 `<serverSlug>__<toolName>` |
| `/mcp` 的语义 | 兼容别名，等价 `/mcp/s/subdeck` |
| `public_base_url` | 可选覆盖，默认按请求推导 |
| 外部 MCP 直连默认值 | 默认关闭，显式开启 |
| 绝对 URL 是否入库 | 不入库，只存 slug / 相对路径 |
| 写工具默认值 | 默认关闭，显式开启 |

---

## 17. 一句话验收

**资源层每个 MCP 能独立生成唯一链接；聚合层可以独立创建多个聚合，每个聚合 0/1/2+ 个 MCP 都能对外服务；两层不互相引用；公开地址不填也能按当前访问地址生成。**
