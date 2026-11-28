export type JsonObject = Record<string, unknown>;
export type ResourceKind =
  'rules' | 'tvbox_json' | 'legado_book_source' | 'opml' | 'raw' | 'ai_model';
export type RuleType = 'proxy' | 'replace' | 'toc';
export type ResourceBehavior = 'classical' | 'domain' | 'ipcidr';
export type ResourceFormat = 'text' | 'yaml';
export type AiProtocol = 'openai' | 'anthropic';
export type AiAuthMode = 'auto' | 'none';
export type AiThinkingPolicy = 'auto' | 'always' | 'never';
export type AggregateKind =
  'substore' | 'rules' | 'tvbox' | 'ai' | 'book_source' | 'profile' | 'file';

export interface AuthMe {
  authenticated: boolean;
  initialized: boolean;
  version: string;
  icpNumber: string;
  policeNumber: string;
  username: string;
}

export interface LoginResult extends AuthMe {
  token?: never;
}

export interface ValidationIssue {
  id?: number;
  slug?: string;
  name?: string;
  kind?: string;
  severity?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ValidationResponse {
  items?: ValidationIssue[];
  issues?: ValidationIssue[];
  summary?: JsonObject;
  checkedAt?: string;
  [key: string]: unknown;
}

export interface TrafficStats {
  [key: string]: unknown;
}

export interface PagedLogs<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  range?: string;
  retentionDays?: number;
  [key: string]: unknown;
}

export interface OneTimeLinkResponse {
  link: string;
  [key: string]: unknown;
}
