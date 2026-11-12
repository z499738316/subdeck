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
  health: { status: string; lastCheckAt: string; lastError: string; toolCount?: number };
  envKeys?: string[];
  headerKeys?: string[];
  envCount?: number;
  headerCount?: number;
  hasConfig?: boolean;
  timeout?: number;
  lastCheckStatus?: string;
  lastCheckAt?: string;
  lastError?: string;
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
  [key: string]: unknown;
}

export interface McpAggregation {
  id: number;
  name: string;
  slug: string;
  description: string;
  enabled: boolean;
  path: string;
  directPath: string;
  url: string;
  urlSource?: string;
  publicUrlAvailable?: boolean;
  warning?: string | PublicUrlWarning | null;
  serverCount: number;
  enabledServerCount: number;
  toolCount: number;
  health: { status: string; lastCheckAt: string; lastError: string; toolCount?: number };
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
}

export interface McpToolsResponse {
  tools: McpTool[];
  [key: string]: unknown;
}
