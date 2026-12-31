/*
 * 配置时光机 / 版本对比 / 影响分析 3 个只读工具的出参白名单模板（Phase 4 批 1）：
 * - 每个键显式保留声明；键名避开复扫词根（不出现 url/host/endpoint/ip/key/secret/
 *   token/password/cookie/authorization/bearer；boundTokens 复数不命中 token 词根）；
 * - 文本叶子使用 str({ redact:true })/text()/shortText()（URL/IPv4 归零 + 上限截断；
 *   所有值再经 finishForensicsResult 的 scanSensitive 兜底失败关闭）；
 * - 不含 slug、公开路径、令牌值、渠道地址、缓存内容、版本正文、审计 detail 原文、IP、UA。
 */
import {
  arr,
  bool,
  num,
  obj,
  opt,
  shortText,
  str,
  strArr,
  type TemplateFields,
} from '../tools/templates.js';

const VERSION_META_VIEW: TemplateFields = {
  versionNo: num(),
  createdAt: str({ max: 40 }),
  actor: shortText(),
  source: str({ max: 20 }),
  contentBytes: num(),
};

export const CONFIG_TEMPLATES: Readonly<Record<string, TemplateFields>> = Object.freeze({
  get_config_changes: {
    range: str({ max: 10 }),
    window: obj({ from: num(), to: num() }),
    events: arr({
      at: str({ max: 40 }),
      action: str({ max: 80 }),
      targetType: str({ max: 40 }),
      targetId: num(),
      targetName: shortText(),
      username: shortText(),
      source: str({ max: 20 }),
      proposal: str({ max: 20 }),
    }),
    total: num(),
    truncated: bool(),
    empty: bool(),
    retentionNote: str({ max: 200 }),
  },
  diff_config_version: {
    found: bool(),
    error: str({ max: 40 }),
    message: str({ max: 120 }),
    objectType: str({ max: 20 }),
    objectId: num(),
    objectKind: str({ max: 30 }),
    from: opt(VERSION_META_VIEW),
    to: opt(VERSION_META_VIEW),
    identical: bool(),
    counts: obj({
      added: num(),
      removed: num(),
      changedFields: num(),
      fromBytes: num(),
      toBytes: num(),
      truncated: bool(),
      redacted: bool(),
    }),
    lines: arr({
      type: str({ max: 8 }),
      text: str({ max: 200, redact: true }),
      sensitive: bool(),
    }),
    fields: arr({
      field: str({ max: 40 }),
      label: str({ max: 40 }),
      fromBytes: num(),
      toBytes: num(),
    }),
    note: str({ max: 200 }),
  },
  analyze_config_impact: {
    found: bool(),
    error: str({ max: 40 }),
    message: str({ max: 120 }),
    objectType: str({ max: 20 }),
    objectId: num(),
    objectKind: str({ max: 30 }),
    targetName: shortText(),
    publicLinkExists: bool(),
    aggregates: num(),
    publicLinks: num(),
    hiddenLinks: num(),
    cacheEntries: num(),
    boundTokens: num(),
    aiMappings: num(),
    subscriptions: num(),
    impactAggregates: arr({
      id: num(),
      name: shortText(),
      kind: str({ max: 30 }),
      hidden: bool(),
      note: shortText(),
    }),
    truncated: bool(),
    notes: strArr(),
  },
});
