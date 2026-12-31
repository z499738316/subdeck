/*
 * 外部 MCP 领域服务装配（Phase 4 批 7 / F9）：列表、授权提交、独立解析器与分发链
 * 共用同一端口/限流器/时钟；工作台组合根注入本服务（dispatcher 与 planStart 解析）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { ExternalMcpPort } from '../../../shared/external-mcp/port.js';
import type { AuditWriter } from '../runtime/store.js';
import type { ToolDispatchInput } from '../tools/types.js';
import { dispatchExternalTool, type ExternalDispatchDeps } from './dispatch.js';
import { updateExternalGrants } from './grants-update.js';
import { listExternalTools } from './list.js';
import { createExternalRateLimiter, type ExternalRateLimiter } from './rate-limit.js';
import { resolveExternalToolsForAgent, type ResolvedExternalTools } from './resolve.js';
import type {
  ExternalGrantsUpdateData,
  ExternalRawOutcome,
  ExternalServiceResult,
  ExternalToolsListData,
  ExternalToolsListInput,
} from './types.js';

export interface ExternalMcpServiceDeps {
  db: PlatformDatabase;
  port: ExternalMcpPort;
  reservedNames: ReadonlySet<string>;
  audit?: AuditWriter;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  clock?: () => number;
  limiter?: ExternalRateLimiter;
}

export interface ExternalMcpService {
  listExternalTools(input: ExternalToolsListInput): ExternalServiceResult<ExternalToolsListData>;
  updateExternalGrants(
    input: unknown,
    actor: { username: string; ip?: string; requestId?: string },
  ): ExternalServiceResult<ExternalGrantsUpdateData>;
  resolveForAgent(input: {
    agentId: number;
    agentEnabled: boolean;
    existingNames: ReadonlySet<string>;
  }): ResolvedExternalTools;
  dispatch(input: ToolDispatchInput): Promise<ExternalRawOutcome>;
  limiter: ExternalRateLimiter;
  clock: () => number;
}

export function createExternalMcpService(deps: ExternalMcpServiceDeps): ExternalMcpService {
  const clock = deps.clock ?? Date.now;
  const limiter = deps.limiter ?? createExternalRateLimiter({ clock });
  const dispatchDeps: ExternalDispatchDeps = {
    db: deps.db,
    port: deps.port,
    limiter,
    reservedNames: deps.reservedNames,
    audit: deps.audit,
    warn: deps.warn,
    clock,
  };
  return {
    limiter,
    clock,
    listExternalTools: (input) =>
      listExternalTools({ db: deps.db, port: deps.port, reservedNames: deps.reservedNames }, input),
    updateExternalGrants: (input, actor) =>
      updateExternalGrants(
        {
          db: deps.db,
          port: deps.port,
          reservedNames: deps.reservedNames,
          audit: deps.audit,
          warn: deps.warn,
          clock,
        },
        input,
        actor,
      ),
    resolveForAgent: (input) =>
      resolveExternalToolsForAgent({
        db: deps.db,
        port: deps.port,
        reservedNames: deps.reservedNames,
        agentId: input.agentId,
        agentEnabled: input.agentEnabled,
        existingNames: input.existingNames,
      }),
    dispatch: (input) => dispatchExternalTool(dispatchDeps, input),
  };
}
