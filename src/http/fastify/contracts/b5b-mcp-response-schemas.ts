/* B5b MCP 管理面响应 schema（{data}/{data,pagination,meta?} 统一包裹）。 */
import { PAGINATION, PUBLIC_BASE_VIEW } from './common-contracts.js';
import { RESTORE_VERSION } from './aggregates-version-schemas.js';
import {
  CHECK_RESULT,
  DIFF,
  MCP_AGGREGATION_CHECK_RESULT,
  MCP_AGGREGATION_TOOL_VIEW,
  MCP_AGGREGATION_VIEW,
  MCP_BUILTIN_SERVER_VIEW,
  MCP_MEMBER_VIEW,
  MCP_PROFILE_VIEW,
  MCP_RESOURCE_TOOL_VIEW,
  MCP_SERVER_VIEW,
  MCP_TOKEN_VIEW,
  MCP_TOOL_CONFIG_VIEW,
  TOOL_PREVIEW_VIEW,
  arr,
  bool,
  int,
  nullable,
  obj,
  str,
} from './b5b-mcp-common-schemas.js';

type Schema = Record<string, unknown>;

const dataOf = (properties: Schema, required: string[] = []): Schema =>
  obj({ data: obj(properties, required) }, ['data']);
const dataOfSchema = (schema: Schema): Schema => obj({ data: schema }, ['data']);

const MCP_CATEGORY_VIEW = obj(
  {
    id: str(),
    key: str(),
    name: str(),
    label: str(),
    description: str(),
    defaultEnabled: bool(),
    toolCount: int({ minimum: 0 }),
    exposedCount: int({ minimum: 0 }),
    enabledCount: int({ minimum: 0 }),
    availableCount: int({ minimum: 0 }),
    triState: str({ enum: ['on', 'off', 'partial'] }),
    state: str({ enum: ['on', 'off', 'partial'] }),
    available: bool(),
    unavailableReason: str(),
  },
  [
    'id',
    'key',
    'name',
    'label',
    'description',
    'defaultEnabled',
    'toolCount',
    'exposedCount',
    'enabledCount',
    'availableCount',
    'triState',
    'state',
    'available',
    'unavailableReason',
  ],
);

const WARNING = obj({ code: str(), message: str() }, ['code', 'message']);

export const MCP_SERVER_RESPONSE = dataOf({ server: MCP_SERVER_VIEW });
export const MCP_BUILTIN_UPDATE_RESPONSE = dataOf({ server: MCP_BUILTIN_SERVER_VIEW });

const LIST_STATS = obj(
  {
    total: int({ minimum: 0 }),
    enabled: int({ minimum: 0 }),
    builtin: int({ minimum: 0 }),
    tools: int({ minimum: 0 }),
  },
  ['total', 'enabled', 'builtin', 'tools'],
);

const SERVERS_META = obj(
  {
    baseUrl: str(),
    urlSource: str(),
    publicUrlAvailable: bool(),
    warning: nullable(WARNING),
    configuredInvalid: bool(),
    builtin: MCP_BUILTIN_SERVER_VIEW,
    builtinCount: int({ minimum: 0 }),
    serverCount: int({ minimum: 0 }),
    stats: LIST_STATS,
  },
  [
    'baseUrl',
    'urlSource',
    'publicUrlAvailable',
    'warning',
    'configuredInvalid',
    'builtin',
    'builtinCount',
    'serverCount',
    'stats',
  ],
);

export const MCP_SERVER_LIST_RESPONSE = obj(
  { data: arr(MCP_SERVER_VIEW), pagination: PAGINATION, meta: SERVERS_META },
  ['data', 'pagination', 'meta'],
);

export const MCP_RESOURCE_TOOLS_RESPONSE = dataOf({
  server: MCP_SERVER_VIEW,
  tools: arr(MCP_RESOURCE_TOOL_VIEW),
  toolCount: int({ minimum: 0 }),
  enabledCount: int({ minimum: 0 }),
  cachedAt: str(),
  lastError: str(),
  notice: str(),
});

export const MCP_BUILTIN_TOOLS_RESPONSE = dataOf({
  baseUrl: str(),
  urlSource: str(),
  publicUrlAvailable: bool(),
  warning: nullable(WARNING),
  configuredInvalid: bool(),
  server: MCP_BUILTIN_SERVER_VIEW,
  tools: arr(MCP_TOOL_CONFIG_VIEW),
  categories: arr(MCP_CATEGORY_VIEW),
  profiles: arr(MCP_PROFILE_VIEW),
  effectiveCount: int({ minimum: 0 }),
  totalToolCount: int({ minimum: 0 }),
  exposedToolCount: int({ minimum: 0 }),
  readonlyToolCount: int({ minimum: 0 }),
  availableToolCount: int({ minimum: 0 }),
  toolsVersion: int({ minimum: 1 }),
  version: int({ minimum: 1 }),
  notice: str(),
  toolCount: int({ minimum: 0 }),
  enabledCount: int({ minimum: 0 }),
  cachedAt: str(),
  lastError: str(),
});

export const MCP_SERVER_TOOLS_RESPONSE = dataOf({
  server: MCP_SERVER_VIEW,
  tools: arr(MCP_TOOL_CONFIG_VIEW),
  categories: arr(MCP_CATEGORY_VIEW),
  profiles: arr(MCP_PROFILE_VIEW),
  toolCount: int({ minimum: 0 }),
  enabledCount: int({ minimum: 0 }),
  cachedAt: str(),
  lastError: str(),
  notice: str(),
  effectiveCount: int({ minimum: 0 }),
  totalToolCount: int({ minimum: 0 }),
  exposedToolCount: int({ minimum: 0 }),
  readonlyToolCount: int({ minimum: 0 }),
  availableToolCount: int({ minimum: 0 }),
  toolsVersion: int({ minimum: 1 }),
  version: int({ minimum: 1 }),
  baseUrl: str(),
  urlSource: str(),
  publicUrlAvailable: bool(),
  warning: nullable(WARNING),
  configuredInvalid: bool(),
});

export const MCP_TOOLS_UPDATE_RESPONSE = dataOf({
  changed: int({ minimum: 0 }),
  tools: arr(str()),
  categories: arr(str()),
  affectedTokens: int({ minimum: 0 }),
  version: int({ minimum: 1 }),
  effectiveCount: int({ minimum: 0 }),
  listChangedSent: bool(),
  config: {},
  serverId: int({ minimum: 0 }),
  aggregationId: int({ minimum: 1 }),
  updatedAt: str(),
});

export const MCP_TOOLS_RESET_RESPONSE = dataOf({
  changed: bool(),
  version: int({ minimum: 1 }),
  effectiveCount: int({ minimum: 0 }),
  listChangedSent: bool(),
  config: {},
});

export const MCP_TOKEN_CREATE_RESPONSE = dataOf({
  plaintext: str(),
  item: MCP_TOKEN_VIEW,
});

export const MCP_TOKEN_ROTATE_RESPONSE = dataOf({
  plaintext: str(),
  item: MCP_TOKEN_VIEW,
  previousPrefix: str(),
});

const TOKEN_META = obj(
  {
    summary: obj(
      {
        active: int({ minimum: 0 }),
        expired: int({ minimum: 0 }),
        revoked: int({ minimum: 0 }),
      },
      ['active', 'expired', 'revoked'],
    ),
    endpointType: str({ enum: ['resource', 'aggregation'] }),
    endpointId: int({ minimum: 0 }),
    profiles: arr(MCP_PROFILE_VIEW),
  },
  ['summary', 'endpointType', 'endpointId', 'profiles'],
);

export const MCP_TOKEN_LIST_RESPONSE = obj(
  { data: arr(MCP_TOKEN_VIEW), pagination: PAGINATION, meta: TOKEN_META },
  ['data', 'pagination', 'meta'],
);

export const MCP_PROFILES_RESPONSE = obj({ data: arr(MCP_PROFILE_VIEW), pagination: PAGINATION }, [
  'data',
  'pagination',
]);

const TOKEN_REF = obj(
  {
    id: int({ minimum: 1 }),
    name: str(),
    tokenPrefix: str(),
    prefix: str(),
    endpointType: str(),
    endpointId: int({ minimum: 0 }),
  },
  ['id', 'name', 'tokenPrefix', 'prefix', 'endpointType', 'endpointId'],
);

export const MCP_TOKEN_TOOLS_RESPONSE = dataOf({
  token: TOKEN_REF,
  profile: str(),
  scope: str(),
  count: int({ minimum: 0 }),
  toolCount: int({ minimum: 0 }),
  tools: arr(TOOL_PREVIEW_VIEW),
  notice: str(),
});

export const MCP_PREVIEW_RESPONSE = dataOf({
  profile: str(),
  scope: str(),
  count: int({ minimum: 0 }),
  toolCount: int({ minimum: 0 }),
  tools: arr(TOOL_PREVIEW_VIEW),
  notice: str(),
});

const EXPORT_VARIABLE = obj(
  {
    name: str(),
    serverId: int({ minimum: 0 }),
    serverName: str(),
    key: str(),
    kind: str({ enum: ['builtin', 'env', 'header'] }),
  },
  ['name', 'serverId', 'serverName', 'key', 'kind'],
);

export const MCP_EXPORT_RESPONSE = dataOf({
  target: str(),
  id: nullable(int({ minimum: 0 })),
  format: str(),
  plaintext: bool(),
  baseUrl: str(),
  urlSource: str(),
  publicUrlAvailable: bool(),
  warning: nullable(WARNING),
  serverCount: int({ minimum: 0 }),
  variables: arr(EXPORT_VARIABLE),
  warnings: arr(WARNING),
  config: {},
  content: {},
  notice: str(),
});

export const MCP_PUBLIC_URL_RESPONSE = dataOfSchema(PUBLIC_BASE_VIEW);

export const MCP_AGGREGATION_RESPONSE = dataOf({ aggregation: MCP_AGGREGATION_VIEW });

export const MCP_AGGREGATION_RESTORE_RESPONSE = dataOf({
  aggregation: MCP_AGGREGATION_VIEW,
  version: RESTORE_VERSION,
  restoredFromVersionNo: int({ minimum: 1 }),
});

const AGGREGATION_STATS = obj(
  {
    total: int({ minimum: 0 }),
    enabled: int({ minimum: 0 }),
    expired: int({ minimum: 0 }),
    protected: int({ minimum: 0 }),
  },
  ['total', 'enabled', 'expired', 'protected'],
);

const AGGREGATIONS_META = obj(
  {
    baseUrl: str(),
    urlSource: str(),
    publicUrlAvailable: bool(),
    warning: nullable(WARNING),
    configuredInvalid: bool(),
    aggregationCount: int({ minimum: 0 }),
    stats: AGGREGATION_STATS,
  },
  [
    'baseUrl',
    'urlSource',
    'publicUrlAvailable',
    'warning',
    'configuredInvalid',
    'aggregationCount',
    'stats',
  ],
);

export const MCP_AGGREGATION_LIST_RESPONSE = obj(
  { data: arr(MCP_AGGREGATION_VIEW), pagination: PAGINATION, meta: AGGREGATIONS_META },
  ['data', 'pagination', 'meta'],
);

export const MCP_MEMBER_RESPONSE = dataOf({ server: MCP_MEMBER_VIEW });

export const MCP_AGGREGATION_TOOLS_RESPONSE = dataOf({
  aggregation: MCP_AGGREGATION_VIEW,
  tools: arr(MCP_AGGREGATION_TOOL_VIEW),
  toolCount: int({ minimum: 0 }),
  enabledCount: int({ minimum: 0 }),
  notice: str(),
});

export const MCP_SERVER_CHECK_RESPONSE = dataOf({
  server: MCP_SERVER_VIEW,
  diff: nullable(DIFF),
  result: CHECK_RESULT,
});

export const MCP_MEMBER_CHECK_RESPONSE = dataOf({
  member: MCP_MEMBER_VIEW,
  diff: nullable(DIFF),
  result: CHECK_RESULT,
});

export const MCP_AGGREGATION_CHECK_RESPONSE = dataOf({
  aggregation: MCP_AGGREGATION_VIEW,
  results: arr(MCP_AGGREGATION_CHECK_RESULT),
});

const TEST_CALL_TOOL = obj({ name: str(), originalName: str() }, ['name', 'originalName']);

export const MCP_TEST_CALL_RESPONSE = dataOf(
  {
    ok: bool(),
    tool: TEST_CALL_TOOL,
    durationMs: int({ minimum: 0 }),
    result: {},
    resultChars: int({ minimum: 0 }),
    truncated: bool(),
    notice: str(),
    errorCode: str(),
  },
  ['ok', 'durationMs'],
);
