/*
 * 虚拟客户端模拟器 5 条只读路由的契约响应 schema（Phase 4 批 2）：
 * 响应为显式字段白名单（封闭对象），与工具投影逐键一致；查询 schema 复用 TOOL_INPUT_SCHEMAS。
 * 纯常量，不 import Fastify/db/service/环境。
 */
import { TOOL_INPUT_SCHEMAS } from '../../../modules/ai-workbench/tools/schemas.js';

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const num = (extra: Schema = {}): Schema => ({ type: 'number', ...extra });
const bool = (): Schema => ({ type: 'boolean' });
const arrayOf = (items: Schema, maxItems?: number): Schema => ({
  type: 'array',
  ...(maxItems ? { maxItems } : {}),
  items,
});
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const dataResponse = (schema: Schema): Schema => obj({ data: schema }, ['data']);

const CLIENT_TARGET = obj({ kind: str(), id: num(), name: str() }, ['kind', 'id', 'name']);
const CLIENT_ERROR = obj({ step: str(), errorCode: str(), httpStatus: num(), message: str() }, [
  'step',
  'errorCode',
  'httpStatus',
  'message',
]);
const CLIENT_BASE_FIELDS = {
  ok: bool(),
  summary: str(),
  target: CLIENT_TARGET,
  checkedAt: str(),
  latencyMs: num(),
  errors: arrayOf(CLIENT_ERROR),
  notes: arrayOf(str()),
};
const CLIENT_BASE_REQUIRED = [
  'ok',
  'summary',
  'target',
  'checkedAt',
  'latencyMs',
  'errors',
  'notes',
];
const clientResponse = (extra: Schema, extraRequired: string[]): Schema => {
  const properties: Schema = { ...CLIENT_BASE_FIELDS, ...extra };
  return obj(properties, [...CLIENT_BASE_REQUIRED, ...extraRequired]);
};

const CLIENT_MIHOMO_RESPONSE = clientResponse(
  {
    status: num(),
    contentTypeOk: bool(),
    bytes: num(),
    counts: obj(
      {
        nodes: num(),
        nodeProviders: num(),
        groups: num(),
        rules: num(),
        ruleProviders: num(),
      },
      ['nodes', 'nodeProviders', 'groups', 'rules', 'ruleProviders'],
    ),
  },
  ['status', 'contentTypeOk', 'bytes', 'counts'],
);

const CLIENT_TVBOX_RESPONSE = clientResponse(
  {
    variants: arrayOf(
      obj(
        {
          variant: str(),
          status: num(),
          contentTypeOk: bool(),
          bytes: num(),
          latencyMs: num(),
          stale: bool(),
          partial: bool(),
          countsConsistent: bool(),
          counts: obj({ sources: num(), sites: num(), parses: num(), lives: num() }, [
            'sources',
            'sites',
            'parses',
            'lives',
          ]),
        },
        [
          'variant',
          'status',
          'contentTypeOk',
          'bytes',
          'latencyMs',
          'stale',
          'partial',
          'countsConsistent',
          'counts',
        ],
      ),
    ),
  },
  ['variants'],
);

const CLIENT_LEGADO_RESPONSE = clientResponse(
  {
    status: num(),
    contentTypeOk: bool(),
    bytes: num(),
    counts: obj({ bookSources: num(), skipped: num() }, ['bookSources', 'skipped']),
    countsConsistent: bool(),
  },
  ['status', 'contentTypeOk', 'bytes', 'counts', 'countsConsistent'],
);

const CLIENT_AI_GATEWAY_RESPONSE = clientResponse(
  {
    protocols: arrayOf(
      obj(
        {
          protocol: str(),
          status: num(),
          latencyMs: num(),
          bytes: num(),
          modelCount: num(),
          structureOk: bool(),
        },
        ['protocol', 'status', 'latencyMs', 'bytes', 'modelCount', 'structureOk'],
      ),
    ),
  },
  ['protocols'],
);

const CLIENT_MCP_RESPONSE = clientResponse(
  {
    virtualIdentity: bool(),
    profile: str(),
    scopeLimited: bool(),
    anonymousProbe: obj({ status: num(), rejected: bool() }, ['status', 'rejected']),
    initialize: obj({ status: num(), latencyMs: num(), ok: bool(), protocolVersionOk: bool() }, [
      'status',
      'latencyMs',
      'ok',
      'protocolVersionOk',
    ]),
    toolsList: obj(
      { status: num(), latencyMs: num(), ok: bool(), toolCount: num(), truncated: bool() },
      ['status', 'latencyMs', 'ok', 'toolCount', 'truncated'],
    ),
  },
  ['virtualIdentity', 'profile', 'scopeLimited', 'anonymousProbe', 'initialize', 'toolsList'],
);

export const AI_WORKBENCH_CLIENT_SCHEMAS: Record<string, Schema> = {
  AiWorkbenchClientMihomoQuery: TOOL_INPUT_SCHEMAS.simulate_mihomo_client,
  AiWorkbenchClientTvboxQuery: TOOL_INPUT_SCHEMAS.simulate_tvbox_client,
  AiWorkbenchClientLegadoQuery: TOOL_INPUT_SCHEMAS.simulate_legado_client,
  AiWorkbenchClientAiGatewayQuery: TOOL_INPUT_SCHEMAS.simulate_ai_gateway_client,
  AiWorkbenchClientMcpQuery: TOOL_INPUT_SCHEMAS.simulate_mcp_client,
  AiWorkbenchClientMihomoResponse: dataResponse(CLIENT_MIHOMO_RESPONSE),
  AiWorkbenchClientTvboxResponse: dataResponse(CLIENT_TVBOX_RESPONSE),
  AiWorkbenchClientLegadoResponse: dataResponse(CLIENT_LEGADO_RESPONSE),
  AiWorkbenchClientAiGatewayResponse: dataResponse(CLIENT_AI_GATEWAY_RESPONSE),
  AiWorkbenchClientMcpResponse: dataResponse(CLIENT_MCP_RESPONSE),
};
