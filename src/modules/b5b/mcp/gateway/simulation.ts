/*
 * B5b MCP 虚拟客户端模拟 seam 门面（Phase 4 批 2，F-3）：
 * 只接受端点标识；方法集合固定 initialize / tools/list；cache-only，无写、无上游、无旁路。
 */
import { parseToolScope } from './rpc.js';
import { MCP_SIMULATED_METHODS, type McpSimulationFn } from './simulation-target.js';
import type { AdminService } from '../admin-service.js';
import {
  baseResult,
  resolveTarget,
  selectActiveToken,
  buildVirtualContext,
  parseProfile,
} from './simulation-target.js';
import { runInitialize, runToolsList } from './simulation-tools.js';

/** 构造 MCP 虚拟模拟函数（只读；无 outbound、无缓存写、无令牌写）。 */
export function createMcpSimulation({
  admin,
  clock = Date.now,
}: {
  admin: AdminService;
  clock?: () => number;
}): McpSimulationFn {
  return (input) => {
    const target = resolveTarget(admin, input, clock);
    if (target.status === 'not_found' || target.status === 'invalid') {
      return baseResult(target, 'unavailable');
    }
    if (target.status === 'disabled' || target.status === 'expired') {
      return baseResult(target, 'skipped');
    }
    const endpoint = target.endpoint;
    const endpointType = target.endpointType;
    if (!endpoint || !endpointType) return baseResult(target, 'unavailable');
    const token = selectActiveToken(admin, endpointType, target.endpointId, clock);
    if (!token) return baseResult(target, 'unavailable');
    const scopeLimited = parseToolScope(token).length > 0;
    const ctx = buildVirtualContext(endpoint, token);
    const initialize = runInitialize(admin, endpoint, clock);
    const toolsList = runToolsList(admin, target, ctx.token, clock);
    return {
      ...baseResult(target, 'ok'),
      profile: parseProfile(token),
      scopeLimited,
      initialize,
      toolsList,
    };
  };
}

/** 暴露给同域测试：确认方法白名单始终为 initialize / tools/list。 */
export { MCP_SIMULATED_METHODS };
export function simulatedMethodAllowed(method: unknown): boolean {
  return (
    typeof method === 'string' && (MCP_SIMULATED_METHODS as readonly string[]).includes(method)
  );
}
