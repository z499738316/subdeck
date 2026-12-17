import type {
  MCP_AGGREGATION_CHECK_RESPONSE,
  MCP_AGGREGATION_LIST_RESPONSE,
  MCP_AGGREGATION_RESPONSE,
  MCP_MEMBER_CHECK_RESPONSE,
  MCP_PROFILES_RESPONSE,
  MCP_SERVER_CHECK_RESPONSE,
  MCP_SERVER_LIST_RESPONSE,
  MCP_TEST_CALL_BODY,
  MCP_TEST_CALL_RESPONSE,
  MCP_TOKEN_CREATE_RESPONSE,
  MCP_TOKEN_LIST_RESPONSE,
} from '@/lib/contracts/generated';

export type McpEndpointType = 'server' | 'aggregation';

/** MCP 端点选择契约：server 用于外部/内置 MCP，aggregation 用于 MCP 聚合。 */
export interface McpEndpointRef {
  type: McpEndpointType;
  id: number;
  name: string;
}

export type McpServerListResponse = MCP_SERVER_LIST_RESPONSE;
export type McpBuiltinServer = MCP_SERVER_LIST_RESPONSE['meta']['builtin'];
export type McpServerListItem = MCP_SERVER_LIST_RESPONSE['data'][number];

export interface McpServerHealth {
  status?: string;
  lastCheckAt?: string;
  lastError?: string;
  lastErrorCode?: string;
  toolCount?: number;
}

/**
 * 页面共用 MCP 服务器视图：外部项（data）与内置项（meta.builtin）字段不同，
 * 这里取并集并把只在一侧出现的字段标为可选；`builtin` 决定渲染分支。
 */
export interface McpServer {
  id: number;
  name: string;
  slug: string;
  builtin: boolean;
  locked: boolean;
  transport: string;
  enabled: boolean;
  directEnabled: boolean;
  directPath: string;
  url?: string;
  path?: string;
  host?: string;
  command?: string;
  args?: string[];
  aliasPath?: string;
  aliasUrl?: string;
  allowPrivate?: boolean;
  status?: string;
  health?: McpServerHealth;
  toolCount?: number;
  toolCacheAt?: string;
  activeTokenCount?: number;
  expiredTokenCount?: number;
  revokedTokenCount?: number;
  tokenCount?: number;
  effectiveToolCount?: number;
  availableToolCount?: number;
  exposedToolCount?: number;
  readonlyToolCount?: number;
  totalToolCount?: number;
  envCount?: number;
  headerCount?: number;
  envKeys?: string[];
  headerKeys?: string[];
  hasConfig?: boolean;
  timeout?: number;
  lastCheckStatus?: string;
  lastCheckAt?: string;
  lastError?: string;
  lastErrorCode?: string;
  urlConfigured?: boolean;
  urlSource?: string;
  publicUrlAvailable?: boolean;
  warning?: { code?: string; message?: string } | null;
  createdAt?: string;
  updatedAt?: string;
  notice?: string;
}

export type McpAggregation = MCP_AGGREGATION_LIST_RESPONSE['data'][number] & {
  /** 配置修订号：版本恢复时作为 If-Match 提交。 */
  revision: number;
};
export type McpAggregationMember = McpAggregation['members'][number];
export type McpAggregationListResponse = MCP_AGGREGATION_LIST_RESPONSE;
export type McpAggregationResponse = MCP_AGGREGATION_RESPONSE;

export type McpProfile = MCP_PROFILES_RESPONSE['data'][number];
export interface McpToken {
  id: number;
  name: string;
  prefix?: string;
  tokenPrefix?: string;
  profile: string;
  scope?: string;
  endpointType?: string;
  endpointId?: number;
  enabled?: boolean;
  status?: string;
  createdAt: string;
  lastUsedAt?: string | null;
  expiresAt?: string | null;
  rateLimit?: number;
  permanent?: boolean;
  toolScope?: string[] | null;
  revokedAt?: string | null;
}

export type McpTokenListResponse = MCP_TOKEN_LIST_RESPONSE;
export type McpTokenCreateResult = MCP_TOKEN_CREATE_RESPONSE['data'];

/** UI 侧的 diff 只关心新增/删除；toolCount 由后端按需给出。 */
export interface McpToolDiff {
  added: string[];
  removed: string[];
  toolCount?: number;
}

export interface McpCheckResult {
  status: string;
  httpStatus?: number;
  toolCount?: number;
  error?: string;
  errorCode?: string;
  durationMs?: number;
  checkedAt?: string;
  diff?: McpToolDiff | null;
}

/** 检查响应体（已去掉 `{data}` 包裹）：资源/成员共用。 */
export interface McpCheckResponse {
  server?: McpServer;
  member?: {
    id?: number;
    aggregationId?: number;
    name?: string;
    [key: string]: unknown;
  };
  diff?: McpToolDiff | null;
  result?: McpCheckResult;
}

export type McpServerCheckData = MCP_SERVER_CHECK_RESPONSE['data'];
export type McpMemberCheckData = MCP_MEMBER_CHECK_RESPONSE['data'];

export interface McpAggregationCheckResponse {
  aggregation?: McpAggregation;
  results?: Array<{
    member?: McpCheckResponse['member'];
    diff?: McpToolDiff | null;
    result?: McpCheckResult;
  }>;
}

export type McpAggregationCheckData = MCP_AGGREGATION_CHECK_RESPONSE['data'];

export type McpTestCallInput = MCP_TEST_CALL_BODY;
export type McpTestCallResponse = MCP_TEST_CALL_RESPONSE['data'];

export interface JsonSchemaProperty {
  type?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  oneOf?: unknown[];
  anyOf?: unknown[];
  allOf?: unknown[];
  $ref?: string;
  [key: string]: unknown;
}

export interface JsonSchemaLike {
  type?: string;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
  [key: string]: unknown;
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  [key: string]: unknown;
}

/** 以下弹窗由 mcp-servers workstream 实现，MCP 聚合页只读引用。 */
export interface McpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint: McpEndpointRef;
}

export type McpExportDialogProps = McpDialogProps;
