/*
 * AI 工作台外部 MCP 工具授权契约（Phase 4 批 7 / F9，01 §4.9）：
 * - GET /api/v1/ai-workbench/external-tools（aiWorkbenchExternalToolsList）：
 *   按角色列出外部资源工具候选与授权状态；安全窄投影，零外呼/零解密/零写库；
 * - PUT /api/v1/ai-workbench/external-tools/grants（aiWorkbenchExternalToolsGrantsUpdate）：
 *   封闭体全量替换角色授权；单事务原子、幂等、成功写恰 1 条 grant_updated 审计。
 * 本前缀全部 config.ai:false（外部 MCP 授权管理面/写入面）且 Cookie-only（policy.ts 登记）。
 * 纯常量，不 import Fastify/db/service/环境。
 */
import { EXTERNAL_API_REASONS } from '../../../shared/external-mcp/constants.js';

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

export const AI_WORKBENCH_EXTERNAL_REASONS = {
  list: EXTERNAL_API_REASONS.list,
  grants: EXTERNAL_API_REASONS.grants,
} as const;

export const AI_WORKBENCH_EXTERNAL_TOOLS_QUERY = obj(
  {
    agentId: int({ minimum: 1 }),
    serverId: int({ minimum: 1 }),
    cursor: str({ maxLength: 1024 }),
    limit: int({ minimum: 1, maximum: 100 }),
  },
  ['agentId'],
);

const EXTERNAL_SERVER_ITEM = obj(
  {
    serverId: int({ minimum: 1 }),
    name: str({ maxLength: 60 }),
    transport: str({ maxLength: 32 }),
    enabled: bool(),
    cacheState: { type: 'string', enum: ['ready', 'missing', 'empty'] },
  },
  ['serverId', 'name', 'transport', 'enabled', 'cacheState'],
);

const EXTERNAL_TOOL_ITEM = obj(
  {
    serverId: int({ minimum: 1 }),
    toolName: str({ maxLength: 512 }),
    workbenchName: { type: ['string', 'null'], maxLength: 64 },
    title: str({ maxLength: 120 }),
    description: str({ maxLength: 300 }),
    granted: bool(),
    available: bool(),
    unavailableReason: { type: ['string', 'null'], maxLength: 40 },
  },
  [
    'serverId',
    'toolName',
    'workbenchName',
    'title',
    'description',
    'granted',
    'available',
    'unavailableReason',
  ],
);

export const AI_WORKBENCH_EXTERNAL_TOOLS_RESPONSE = obj(
  {
    data: obj(
      {
        agent: obj(
          {
            id: int({ minimum: 1 }),
            name: str({ maxLength: 120 }),
            enabled: bool(),
          },
          ['id', 'name', 'enabled'],
        ),
        servers: { type: 'array', maxItems: 100, items: EXTERNAL_SERVER_ITEM },
        items: { type: 'array', maxItems: 100, items: EXTERNAL_TOOL_ITEM },
        nextCursor: { type: ['string', 'null'] },
        truncatedServers: bool(),
      },
      ['agent', 'servers', 'items', 'nextCursor', 'truncatedServers'],
    ),
  },
  ['data'],
);

const EXTERNAL_GRANT_ITEM = obj(
  {
    serverId: int({ minimum: 1 }),
    toolName: str({ minLength: 1, maxLength: 200 }),
  },
  ['serverId', 'toolName'],
);

export const AI_WORKBENCH_EXTERNAL_GRANTS_REQUEST = obj(
  {
    agentId: int({ minimum: 1 }),
    grants: { type: 'array', maxItems: 100, items: EXTERNAL_GRANT_ITEM },
  },
  ['agentId', 'grants'],
);

export const AI_WORKBENCH_EXTERNAL_GRANTS_RESPONSE = obj(
  {
    data: obj(
      {
        agentId: int({ minimum: 1 }),
        count: int({ minimum: 0, maximum: 100 }),
        added: int({ minimum: 0, maximum: 100 }),
        removed: int({ minimum: 0, maximum: 100 }),
      },
      ['agentId', 'count', 'added', 'removed'],
    ),
  },
  ['data'],
);

export const AI_WORKBENCH_EXTERNAL_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/external-tools',
    operationId: 'aiWorkbenchExternalToolsList',
    ai: false,
    aiReason: AI_WORKBENCH_EXTERNAL_REASONS.list,
    summary: '列出外部 MCP 工具候选与角色授权状态（安全窄投影、零外呼/零解密/零写库）',
    query: 'AiWorkbenchExternalToolsQuery',
    success: { status: 200, schema: 'AiWorkbenchExternalToolsResponse' },
    errors: [401, 403, 405, 422, 429, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/ai-workbench/external-tools/grants',
    operationId: 'aiWorkbenchExternalToolsGrantsUpdate',
    ai: false,
    aiReason: AI_WORKBENCH_EXTERNAL_REASONS.grants,
    summary: '全量替换角色的外部 MCP 工具授权（封闭体、单事务原子、幂等、写审计）',
    query: 'EmptyQuery',
    body: 'AiWorkbenchExternalToolsGrantsUpdateRequest',
    success: { status: 200, schema: 'AiWorkbenchExternalToolsGrantsUpdateResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500],
  },
]);

export const AI_WORKBENCH_EXTERNAL_SCHEMAS = {
  AiWorkbenchExternalToolsQuery: AI_WORKBENCH_EXTERNAL_TOOLS_QUERY,
  AiWorkbenchExternalToolsResponse: AI_WORKBENCH_EXTERNAL_TOOLS_RESPONSE,
  AiWorkbenchExternalToolsGrantsUpdateRequest: AI_WORKBENCH_EXTERNAL_GRANTS_REQUEST,
  AiWorkbenchExternalToolsGrantsUpdateResponse: AI_WORKBENCH_EXTERNAL_GRANTS_RESPONSE,
};
