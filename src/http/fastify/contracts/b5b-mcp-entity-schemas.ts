/* B5b MCP 实体 schema：token/profile/diff/check/tool。纯常量。 */
import { arr, bool, int, nullable, obj, str } from './b5b-mcp-base-schemas.js';
import { MCP_MEMBER_VIEW } from './b5b-mcp-view-schemas.js';

export const MCP_TOKEN_VIEW = obj(
  {
    id: int({ minimum: 1 }),
    name: str(),
    endpointType: str({ enum: ['resource', 'aggregation'] }),
    endpointId: int({ minimum: 0 }),
    tokenPrefix: str(),
    prefix: str(),
    profile: str(),
    scope: str(),
    scopes: str(),
    toolScope: arr(str()),
    rateLimit: int({ minimum: 1 }),
    expiresAt: nullable(str()),
    permanent: bool(),
    revokedAt: nullable(str()),
    lastUsedAt: nullable(str()),
    createdAt: str(),
    status: str({ enum: ['active', 'expired', 'revoked'] }),
    enabled: bool(),
  },
  [
    'id',
    'name',
    'endpointType',
    'endpointId',
    'tokenPrefix',
    'prefix',
    'profile',
    'scope',
    'scopes',
    'toolScope',
    'rateLimit',
    'expiresAt',
    'permanent',
    'revokedAt',
    'lastUsedAt',
    'createdAt',
    'status',
    'enabled',
  ],
);

export const MCP_PROFILE_VIEW = obj(
  {
    key: str(),
    name: str(),
    description: str(),
    readonly: bool(),
    toolCount: int({ minimum: 0 }),
    scopes: arr(str()),
    available: bool(),
  },
  ['key', 'name', 'description', 'readonly', 'toolCount', 'scopes', 'available'],
);

export const DIFF = obj(
  {
    added: arr(str()),
    removed: arr(str()),
    toolCount: int({ minimum: 0 }),
  },
  ['added', 'removed', 'toolCount'],
);

export const CHECK_RESULT = obj(
  {
    status: str(),
    httpStatus: int({ minimum: 0 }),
    toolCount: int({ minimum: 0 }),
    error: str(),
    errorCode: str(),
    durationMs: int({ minimum: 0 }),
    checkedAt: str(),
    diff: nullable(DIFF),
  },
  ['status', 'httpStatus', 'toolCount', 'error', 'errorCode', 'durationMs', 'checkedAt', 'diff'],
);

export const MCP_TOOL_BASE = {
  name: str(),
  title: str(),
  description: str(),
  inputSchema: {},
  annotations: {},
  enabled: bool(),
  defaultEnabled: bool(),
  available: bool(),
  unavailableReason: str(),
};

export const MCP_RESOURCE_TOOL_VIEW = obj(
  {
    ...MCP_TOOL_BASE,
    originalName: str(),
    firstSeen: bool(),
  },
  [
    'name',
    'originalName',
    'title',
    'description',
    'inputSchema',
    'annotations',
    'enabled',
    'defaultEnabled',
    'available',
    'unavailableReason',
    'firstSeen',
  ],
);

export const MCP_AGGREGATION_TOOL_VIEW = obj(
  {
    ...MCP_TOOL_BASE,
    serverId: int({ minimum: 1 }),
    serverName: str(),
    serverSlug: str(),
    memberEnabled: bool(),
    finalName: str(),
    originalName: str(),
    toolName: str(),
  },
  [
    'serverId',
    'serverName',
    'serverSlug',
    'memberEnabled',
    'name',
    'finalName',
    'originalName',
    'toolName',
    'title',
    'description',
    'inputSchema',
    'annotations',
    'enabled',
    'defaultEnabled',
    'available',
    'unavailableReason',
  ],
);

export const TOOL_PREVIEW_VIEW = obj(
  {
    name: str(),
    title: str(),
    label: str(),
    category: str(),
    permission: str(),
    risk: str(),
  },
  ['name', 'title', 'label', 'category', 'permission', 'risk'],
);

/*
 * 工具配置行（内置/资源/聚合共用视图）：只声明服务端实际下发的非敏感字段；
 * inputSchema/annotations 保持自由对象，不复制上游原始值到其他字段。
 */
export const MCP_TOOL_CONFIG_VIEW = obj({
  name: str(),
  originalName: str(),
  title: str(),
  label: str(),
  description: str(),
  category: str(),
  permission: str(),
  risk: str(),
  riskKind: str(),
  riskNotes: str(),
  scopes: arr(str()),
  mcpExposed: bool(),
  defaultEnabled: bool(),
  enabled: bool(),
  available: bool(),
  dependencyAvailable: bool(),
  unavailableReason: str(),
  lastUsedAt: str(),
  settingsHash: str(),
  firstSeen: bool(),
  serverId: int({ minimum: 0 }),
  serverName: str(),
  serverSlug: str(),
  memberEnabled: bool(),
  finalName: str(),
  toolName: str(),
  inputSchema: {},
  annotations: {},
});

export const MCP_AGGREGATION_CHECK_RESULT = obj({
  member: MCP_MEMBER_VIEW,
  diff: nullable(DIFF),
  result: CHECK_RESULT,
});
