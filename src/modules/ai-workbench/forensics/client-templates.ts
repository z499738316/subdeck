/*
 * 虚拟客户端模拟器 5 个只读工具的出参白名单模板（Phase 4 批 2，01 §6.1）：
 * - 每个键显式保留声明；键名避开复扫词根（不含 url/host/endpoint/ip/key/secret/
 *   token/password/cookie/authorization/bearer/proxy）；
 * - 文本叶子经 shortText/str({max,redact:true}) 归零 URL / IPv4 并截断；
 *   所有值再经 finishForensicsResult 的 scanSensitive 兜底失败关闭；
 * - 不含 slug、公开路径、凭据明文/哈希/前缀、正文派生串与上游地址。
 */
import {
  arr,
  bool,
  num,
  obj,
  shortText,
  str,
  strArr,
  type TemplateFields,
} from '../tools/templates.js';

const COMMON: TemplateFields = {
  ok: bool(),
  summary: str({ max: 200, redact: true }),
  target: obj({
    kind: str({ max: 20 }),
    id: num(),
    name: shortText(),
  }),
  checkedAt: str({ max: 40 }),
  latencyMs: num(),
  errors: arr({
    step: str({ max: 20 }),
    errorCode: str({ max: 40 }),
    httpStatus: num(),
    message: str({ max: 120, redact: true }),
  }),
  notes: strArr(),
};

const MIHOMO_COUNTS: TemplateFields = {
  nodes: num(),
  nodeProviders: num(),
  groups: num(),
  rules: num(),
  ruleProviders: num(),
};

const TVBOX_COUNTS: TemplateFields = {
  sources: num(),
  sites: num(),
  parses: num(),
  lives: num(),
};

const TVBOX_VARIANT: TemplateFields = {
  variant: str({ max: 10 }),
  status: num(),
  contentTypeOk: bool(),
  bytes: num(),
  latencyMs: num(),
  stale: bool(),
  partial: bool(),
  countsConsistent: bool(),
  counts: obj(TVBOX_COUNTS),
};

const AI_PROTOCOL: TemplateFields = {
  protocol: str({ max: 10 }),
  status: num(),
  latencyMs: num(),
  bytes: num(),
  modelCount: num(),
  structureOk: bool(),
};

const MCP_ANONYMOUS: TemplateFields = {
  status: num(),
  rejected: bool(),
};

const MCP_INITIALIZE: TemplateFields = {
  status: num(),
  latencyMs: num(),
  ok: bool(),
  protocolVersionOk: bool(),
};

const MCP_TOOLS_LIST: TemplateFields = {
  status: num(),
  latencyMs: num(),
  ok: bool(),
  toolCount: num(),
  truncated: bool(),
};

export const CLIENT_TEMPLATES: Readonly<Record<string, TemplateFields>> = Object.freeze({
  simulate_mihomo_client: {
    ...COMMON,
    status: num(),
    contentTypeOk: bool(),
    bytes: num(),
    counts: obj(MIHOMO_COUNTS),
  },
  simulate_tvbox_client: {
    ...COMMON,
    variants: arr(TVBOX_VARIANT),
  },
  simulate_legado_client: {
    ...COMMON,
    status: num(),
    contentTypeOk: bool(),
    bytes: num(),
    counts: obj({ bookSources: num(), skipped: num() }),
    countsConsistent: bool(),
  },
  simulate_ai_gateway_client: {
    ...COMMON,
    protocols: arr(AI_PROTOCOL),
  },
  simulate_mcp_client: {
    ...COMMON,
    virtualIdentity: bool(),
    profile: str({ max: 10 }),
    scopeLimited: bool(),
    anonymousProbe: obj(MCP_ANONYMOUS),
    initialize: obj(MCP_INITIALIZE),
    toolsList: obj(MCP_TOOLS_LIST),
  },
});
