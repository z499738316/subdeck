/*
 * AI 工作台端口外部 MCP 切片（Phase 4 批 7）：列表/授权全量替换服务方法映射，
 * 未注入外部服务时固定 503 fail-closed；从 service.ts 拆出以控制文件与函数规模。
 */
import type { RequestActor } from './service.js';
import type { ExternalMcpService } from './external/service.js';
import type {
  ExternalGrantsUpdateData,
  ExternalServiceResult,
  ExternalToolsListData,
  ExternalToolsListInput,
} from './external/types.js';

export interface ExternalServicePort {
  /** 外部 MCP 工具列表与当前角色授权（Cookie-only；零外呼/零解密/零写库）。 */
  listExternalTools(input: ExternalToolsListInput): ExternalServiceResult<ExternalToolsListData>;
  /** 外部 MCP 角色授权全量替换（Cookie-only；单事务原子/幂等/审计）。 */
  updateExternalGrants(
    input: unknown,
    actor: RequestActor,
  ): ExternalServiceResult<ExternalGrantsUpdateData>;
}

function unavailable(): { ok: false; status: number; code: string; message: string } {
  return { ok: false, status: 503, code: 'unavailable', message: 'MCP 服务暂不可用' };
}

export function externalServicePorts(deps: {
  externalMcp?: ExternalMcpService;
}): ExternalServicePort {
  return {
    listExternalTools: (input) =>
      deps.externalMcp ? deps.externalMcp.listExternalTools(input) : unavailable(),
    updateExternalGrants: (input, actor) =>
      deps.externalMcp ? deps.externalMcp.updateExternalGrants(input, actor) : unavailable(),
  };
}
