/*
 * 外部 MCP 管理面/运行时共享类型（Phase 4 批 7 / F9）。
 */
import type { ExternalCalledErrorCode } from '../../../shared/external-mcp/constants.js';

export interface ExternalToolsListInput {
  agentId: number;
  serverId?: number;
  cursor?: string;
  limit: number;
}

export interface ExternalServerView {
  serverId: number;
  name: string;
  transport: string;
  enabled: boolean;
  cacheState: 'ready' | 'missing' | 'empty';
}

export interface ExternalToolItemView {
  serverId: number;
  toolName: string;
  workbenchName: string | null;
  title: string;
  description: string;
  granted: boolean;
  available: boolean;
  unavailableReason: string | null;
}

export interface ExternalToolsListData {
  agent: { id: number; name: string; enabled: boolean };
  servers: ExternalServerView[];
  items: ExternalToolItemView[];
  nextCursor: string | null;
  truncatedServers: boolean;
}

export interface ExternalGrantsUpdateData {
  agentId: number;
  count: number;
  added: number;
  removed: number;
}

export type ExternalServiceResult<T> =
  { ok: true; data: T } | { ok: false; status: number; code: string; message: string };

export interface ExternalCallMeta {
  runId: number;
  startedBy: string;
  agentId: number;
  agentName: string;
  serverId: number;
  serverName: string;
  workbenchToolName: string;
  externalToolName: string;
  callName: string;
  argumentKeys: string[];
  argumentCount: number;
  argumentBytes: number;
  startedAt: number;
}

export interface ExternalRawOutcome {
  result: unknown;
  meta: ExternalCallMeta;
}

export type { ExternalCalledErrorCode };
