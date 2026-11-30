export interface PublicUrlWarning {
  code?: string;
  message?: string;
  [key: string]: unknown;
}

export interface McpServer {
  id: number;
  name: string;
  slug: string;
  builtin: boolean;
  locked: boolean;
  transport: 'http' | 'stdio' | string;
  command?: string;
  args?: string[];
  url?: string;
  host?: string;
  directPath: string;
  aliasPath?: string;
  aliasUrl?: string;
  path?: string;
  directEnabled: boolean;
  enabled: boolean;
  allowPrivate: boolean;
  status?: string;
  effectiveToolCount?: number;
  availableToolCount?: number;
  exposedToolCount?: number;
  readonlyToolCount?: number;
  totalToolCount?: number;
  toolCount: number;
  tokenCount: number;
  activeTokenCount: number;
  expiredTokenCount: number;
  revokedTokenCount: number;
  health: {
    status: string;
    lastCheckAt: string;
    lastError: string;
    lastErrorCode?: string;
    toolCount?: number;
  };
  envKeys?: string[];
  headerKeys?: string[];
  envCount?: number;
  headerCount?: number;
  hasConfig?: boolean;
  timeout?: number;
  lastCheckStatus?: string;
  lastCheckAt?: string;
  lastError?: string;
  lastErrorCode?: string;
  toolCacheAt?: string;
  urlConfigured?: boolean;
  urlSource?: string;
  publicUrlAvailable?: boolean;
  warning?: string | PublicUrlWarning | null;
  createdAt: string;
  updatedAt: string;
  notice?: string;
  [key: string]: unknown;
}

export interface McpServerListResponse {
  items: McpServer[];
  baseUrl: string;
  urlSource: string;
  publicUrlAvailable: boolean;
  warning: string | PublicUrlWarning | null;
  configuredInvalid: boolean;
  builtin: McpServer;
}

export interface McpServerResponse {
  server: McpServer;
  warnings?: string[];
}

export interface McpAggregationMember {
  serverId: number;
  name?: string;
  slug?: string;
  enabled?: boolean;
  prefix?: string;
  lastCheckStatus?: string;
  lastCheckAt?: string;
  lastError?: string;
  lastErrorCode?: string;
  [key: string]: unknown;
}

export interface McpAggregation {
  id: number;
  name: string;
  slug: string;
  description: string;
  enabled: boolean;
  /** 有效期绝对时刻（ISO）；null = 永久。到期后与手动停用一致。 */
  expiresAt?: string | null;
  path: string;
  directPath: string;
  url: string;
  urlSource?: string;
  publicUrlAvailable?: boolean;
  warning?: string | PublicUrlWarning | null;
  serverCount: number;
  enabledServerCount: number;
  toolCount: number;
  health: {
    status: string;
    lastCheckAt: string;
    lastError: string;
    lastErrorCode?: string;
    toolCount?: number;
  };
  tokenCount: number;
  activeTokenCount: number;
  expiredTokenCount: number;
  revokedTokenCount: number;
  members: McpAggregationMember[];
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}

export interface McpAggregationListResponse {
  items: McpAggregation[];
  baseUrl: string;
  urlSource: string;
  publicUrlAvailable: boolean;
  warning: string | PublicUrlWarning | null;
  configuredInvalid: boolean;
  aggregationCount: number;
}

export interface McpAggregationResponse {
  aggregation: McpAggregation;
  warnings?: string[];
}

export interface McpProfile {
  key: string;
  name: string;
  description: string;
  readonly: boolean;
  toolCount: number;
  scopes: string[];
  available: boolean;
}

export interface McpToken {
  id: number;
  name: string;
  prefix?: string;
  profile: string;
  endpointType?: string;
  endpointId?: number;
  enabled?: boolean;
  status?: string;
  createdAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
  scope?: string;
  rateLimit?: number;
  permanent?: boolean;
  tokenPrefix?: string;
  toolScope?: string[] | null;
  revokedAt?: string;
  token?: string;
  [key: string]: unknown;
}

export interface McpTokenListResponse {
  items: McpToken[];
  summary: { active: number; expired: number; revoked: number };
  endpointType: string;
  endpointId: number;
  profiles: McpProfile[];
}

export interface McpTokenCreateResponse {
  token: string;
  item?: McpToken;
}

export interface McpTool {
  name: string;
  title: string;
  label: string;
  description: string;
  category: string;
  permission: string;
  risk: string;
  riskKind: string;
  riskNotes: string;
  scopes: string[];
  mcpExposed: boolean;
  defaultEnabled: boolean;
  enabled: boolean;
  available: boolean;
  dependencyAvailable: boolean;
  unavailableReason: string;
  lastUsedAt: string;
  settingsHash: string;
  originalName?: string;
  finalName?: string;
  toolName?: string;
  serverId?: number;
  serverSlug?: string;
  serverName?: string;
  memberEnabled?: boolean;
  inputSchema?: JsonSchemaLike;
  annotations?: McpToolAnnotations;
}

export interface JsonSchemaLike {
  type?: string;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
  [key: string]: unknown;
}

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

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  [key: string]: unknown;
}

export interface McpToolDiff {
  added: string[];
  removed: string[];
  toolCount?: number;
}

export interface McpCheckResult {
  status: string;
  httpStatus?: number;
  toolCount: number;
  error?: string;
  errorCode?: string;
  durationMs?: number;
  checkedAt?: string;
  diff?: McpToolDiff;
}

export interface McpCheckResponse {
  server?: McpServer;
  member?: McpAggregationMember;
  diff?: McpToolDiff;
  result?: McpCheckResult;
}

export interface McpAggregationCheckResponse {
  aggregation?: McpAggregation;
  results?: McpCheckResponse[];
}

export interface McpTestCallInput {
  tool: string;
  arguments?: Record<string, unknown>;
  timeoutMs?: number;
  confirm?: boolean;
}

export interface McpTestCallSuccess {
  ok: true;
  tool: { name: string; originalName: string };
  durationMs: number;
  result?: unknown;
  resultChars: number;
  truncated: boolean;
  notice?: string;
}

export interface McpTestCallFailure {
  ok: false;
  errorCode: string;
  durationMs: number;
}

export type McpTestCallResponse = McpTestCallSuccess | McpTestCallFailure;

export interface McpToolsResponse {
  tools: McpTool[];
  [key: string]: unknown;
}
