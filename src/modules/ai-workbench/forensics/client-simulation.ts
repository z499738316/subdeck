/*
 * 虚拟客户端模拟器共享入口（Phase 4 批 2）：5 个只读工具统一校验 + 执行 + 白名单投影 + 复扫。
 * HTTP 路由与工具分发共用同一函数链（HTTP 响应不比工具结果更宽）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { finishForensicsResult } from './finish.js';
import { validateArgs } from '../tools/validate.js';
import { TOOL_INPUT_SCHEMAS, type ToolName } from '../tools/schemas.js';
import type { ClientToolName } from './client-tool-names.js';
import type { ClientSimulationPorts } from './client-simulation-types.js';
import { simulateMihomoClient } from './client-mihomo.js';
import { simulateTvboxClient } from './client-tvbox.js';
import { simulateLegadoClient } from './client-legado.js';
import { simulateAiGatewayClient } from './client-ai-gateway.js';
import { simulateMcpClient } from './client-mcp.js';
import { buildBaseReport, pushError, sealReport } from './client-simulation-common.js';
import { ToolDispatchError } from '../tools/types.js';
import { isAbortError } from '../tools/support.js';

export const EMPTY_CLIENT_SIMULATION_PORTS: ClientSimulationPorts = Object.freeze({
  request: null,
  credential: null,
  mcp: null,
});

function safeNow(now: () => number): number {
  try {
    const value = Number(now());
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function errorTargetOf(
  toolName: ClientToolName,
  args: Record<string, unknown>,
): { kind: string; id: number } {
  if (toolName === 'simulate_mcp_client') {
    const type =
      typeof args.targetType === 'string' && args.targetType.length > 0
        ? args.targetType
        : 'aggregate';
    const id = Number(args.targetId);
    return { kind: type, id: Number.isFinite(id) ? Math.trunc(id) : 0 };
  }
  const id = Number(args.aggregateId);
  return { kind: 'aggregate', id: Number.isFinite(id) ? Math.trunc(id) : 0 };
}

/** DB / 纯代码异常的外层兜底：收口为固定 internal_error 封闭报告（异常原文不外泄）。 */
function internalErrorReport(
  toolName: ClientToolName,
  args: Record<string, unknown>,
  now: () => number,
): Record<string, unknown> {
  const startedAt = safeNow(now);
  const target = errorTargetOf(toolName, args);
  const report = buildBaseReport(target.kind, target.id, '', startedAt);
  pushError(report, 'target', 'internal_error', 0);
  sealReport(
    toolName,
    toolName === 'simulate_mcp_client' ? '端点' : '聚合',
    report,
    null,
    startedAt,
    () => startedAt,
  );
  return report;
}

async function dispatchClientSimulation(
  db: PlatformDatabase,
  toolName: ClientToolName,
  args: Record<string, unknown>,
  now: () => number,
  ports: ClientSimulationPorts,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  if (toolName === 'simulate_mihomo_client') {
    return simulateMihomoClient(db, args, ports, now, signal);
  }
  if (toolName === 'simulate_tvbox_client') {
    return simulateTvboxClient(db, args, ports, now, signal);
  }
  if (toolName === 'simulate_legado_client') {
    return simulateLegadoClient(db, args, ports, now, signal);
  }
  if (toolName === 'simulate_ai_gateway_client') {
    return simulateAiGatewayClient(db, args, ports, now, signal);
  }
  return simulateMcpClient(db, args, ports, now, signal);
}

export async function computeClientSimulationRaw(
  db: PlatformDatabase,
  toolName: ClientToolName,
  args: Record<string, unknown>,
  now: () => number,
  ports: ClientSimulationPorts = EMPTY_CLIENT_SIMULATION_PORTS,
  signal: AbortSignal = new AbortController().signal,
): Promise<Record<string, unknown>> {
  try {
    return await dispatchClientSimulation(db, toolName, args, now, ports, signal);
  } catch (error) {
    if (isAbortError(error) || error instanceof ToolDispatchError) throw error;
    return internalErrorReport(toolName, args, now);
  }
}

export async function runClientSimulationRead(
  db: PlatformDatabase,
  toolName: ClientToolName,
  rawArgs: Record<string, unknown>,
  now: () => number,
  ports: ClientSimulationPorts = EMPTY_CLIENT_SIMULATION_PORTS,
  signal: AbortSignal = new AbortController().signal,
): Promise<Record<string, unknown>> {
  const args = validateArgs(TOOL_INPUT_SCHEMAS[toolName as ToolName], rawArgs);
  const raw = await computeClientSimulationRaw(db, toolName, args, now, ports, signal);
  return finishForensicsResult(toolName, raw);
}
