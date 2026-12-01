---
status: draft
owner: dev
updated: 2026-12-01
canonical_for: []
---

# 代理订阅内容快照兜底（Subscription Content Snapshot）

> 状态：draft，只作讨论与任务输入，未实现。实现后由研发按本文更新为 current 文档。

## 背景

2026-12-01 生产事故：聚合订阅「洪勇-体验」的唯一成员源 `server-cc` 的上游订阅地址返回 404，
内置 Sub-Store 引擎在缓存过期后重新下载失败，公开链接持续返回 `502 Format Unavailable`，
即使容器重启、客户端重试也无法恢复。

现有能力对比：

| 类型 | 数据来源 | 失败兜底 |
| --- | --- | --- |
| 书源聚合 | 直接从 SQLite `resources` 表构建 | 天然本地，无远程依赖 |
| TVBox 聚合 | 内存 + SQLite `aggregate_tvbox_cache` | 成功写库；失败按签名回退上次成功结果；重启仍可用 |
| 代理订阅聚合 | 实时调用内置 Sub-Store 引擎抓上游 | 无。引擎缓存默认 1 小时 TTL、重启清理过期条目、下载失败不回退 |

结论：代理订阅是唯一的缺口，需要与 TVBox 一致的内容快照兜底。

## 目标

1. 代理订阅每次成功生成的内容持久化到 SQLite，作为本地快照；
2. 上游报错（404、超时、连接失败、非 2xx）时优先返回签名匹配的快照，公开链接不中断；
3. 快照跨进程重启、容器重建仍然有效；
4. 上游恢复后下一次请求自动刷新快照并覆盖旧内容；
5. 失败后设置冷却窗口，避免每次请求都等待上游超时。

## 非目标

- 不改变内置 Sub-Store 引擎自身的缓存实现与 TTL；
- 不改动 TVBox / 书源的既有兜底逻辑；
- 不做跨聚合、跨格式的快照共享；
- 不引入外部存储（对象存储、Redis 等）。

## 方案

### 数据表

```sql
CREATE TABLE IF NOT EXISTS subscription_content_cache (
  aggregate_id   INTEGER NOT NULL,
  format_id      TEXT    NOT NULL,
  signature      TEXT    NOT NULL,
  content        TEXT    NOT NULL,
  cached_at      TEXT    NOT NULL,
  last_error     TEXT,
  last_failed_at TEXT,
  PRIMARY KEY (aggregate_id, format_id),
  FOREIGN KEY(aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);
```

- 每个「聚合 × 输出格式」保留最近一次成功内容；成功即覆盖；
- `last_error` 只保存截断后的错误摘要（≤1000 字符），不写完整 URL、查询串或凭据；
- 聚合删除时级联删除；发布迁移时清空（旧内容可能含旧凭据/旧直链，与 TVBox 发布迁移一致）。

### 签名

`signature = sha1(JSON({ generator, aggregate: { id, slug, revision, accessToken }, format, options: { includeUnsupportedProxy, prettyYaml, noFlow }, publicBaseUrl }))`

- 聚合配置、访问令牌、输出格式、查询参数或公开域名变化后签名失配，旧快照不再命中，避免回退过期配置；
- 签名只使用 Sub-Deck 侧已有信息，故障路径不依赖引擎查询，保证回退可用；
- 签名失配时不回退，直接按现有逻辑返回 502。

### 请求流程

```
1. 读取 subscription_content_cache 中 (aggregate_id, format_id) 行
2. 若行存在、签名匹配且 last_failed_at 在冷却窗口内
   → 直接返回快照（stale），不请求上游
3. 否则实时生成
   a. 成功 → 写入/覆盖快照，清空 last_error 与 last_failed_at
   b. 失败（上游 404/超时/非 2xx/解析失败等）
      → 更新 last_failed_at 与 last_error（仅当行签名匹配）
      → 行存在且签名匹配：返回快照（stale）
      → 否则：维持现状，返回 502
   c. 引擎返回 503（All Subscriptions Disabled，用户主动停用）
      → 维持现状返回 503，不使用快照（尊重主动停用）
```

### 参数约定

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 失败冷却 | 300 秒 | 失败后该窗口内直接返回快照；常量实现，后续可配置 |
| 快照保留 | 永久 | 不设过期删除；与 TVBox 的 stale 回退一致 |
| 成功覆盖 | 立即 | 上游恢复后下一次请求即刷新 |
| 清理时机 | 聚合配置变更/删除、发布迁移、管理端手动清理 | 与 TVBox `clearTvboxCache` 对齐 |

### 响应头

| 头 | 取值 | 说明 |
| --- | --- | --- |
| `X-SubDeck-Cache` | `fresh` / `stale` | 内容来自实时生成还是快照回退 |
| `X-SubDeck-Cache-Age` | 秒 | 仅 stale 时返回，快照年龄 |

不新增暴露上游地址、错误详情或凭据的响应头；`last_error` 只在管理端可见。

### 管理端

- 聚合详情的统计接口增加缓存信息：大小、缓存时间、上次错误（参照 `getTvboxCacheInfo`）；
- 提供手动「清除内容快照」操作，写操作日志；
- 公开链接的访问日志保持现有字段，可增加非敏感的 `cache=stale` 标记。

### 隐私

快照内容包含节点凭据（如 uuid、reality 公钥、协议口令），以明文存入本地 SQLite，
与现有 `resources`、`aggregate_tvbox_cache` 同级（宿主目录 600、仅本机可读）；
不写入日志、响应头、错误信息或审计详情。

## 验收标准

1. 源正常：生成成功并写入快照，响应头 `X-SubDeck-Cache: fresh`，内容与改动前一致；
2. 源返回 404/超时：在无新成功内容时返回最近快照，HTTP 200，头 `stale` + `Age`；
3. 冷却：失败后 300 秒内重复请求不触达上游（以引擎/上游日志验证），直接返回快照；
4. 重启：重启进程后源仍故障时依旧返回快照；
5. 配置变更：聚合 revision/slug/访问令牌变化后签名失配，旧快照不命中，源故障时返回 502；
6. 主动停用：全部订阅停用返回 503，不使用快照；
7. 多格式隔离：shadowrocket、mihomo 等格式各自独立快照，互不覆盖；
8. 删除：删除聚合后快照级联清理；
9. 隐私：快照凭据不出现在日志、错误体、响应头与审计记录中；
10. 门禁：`gate:dev`、`gate:test`、`docs:check` 全部通过。

## 测试要点

- 单测：签名计算与失配、冷却窗口边界（299/300/301 秒）、成功覆盖、失败不覆盖、503 分支；
- 集成：模拟上游 404/超时，验证回退与响应头；重启进程后回退仍生效；
- 回归：现有订阅公开链接（正常源）行为、ETag/304、各 target 输出不变；
- 迁移：发布迁移清空快照表后首次请求正常写入。

## 发布与回滚

- 发布：随版本发布，无配置变更；首次请求自动建快照；
- 回滚：恢复上一镜像即可，旧版本不读取该表，无兼容风险；
- 数据：回滚不删除表，重新发布后继续使用；如需清理可在管理端手动清除。

## 风险

| 风险 | 处置 |
| --- | --- |
| 快照长期过旧仍返回 | 响应头标记 stale 与年龄，管理端可见；聚合配置变更即失效 |
| 上游超时拖慢请求 | 失败冷却 300 秒；后续可配置 |
| 凭据明文入库 | 与现有资源/缓存同策略；限制文件权限，不进入日志与备份外发 |
| 旧内容回流 | 签名包含 revision/令牌/格式/参数/域名；发布迁移清空 |
