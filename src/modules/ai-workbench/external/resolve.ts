/*
 * 外部 MCP 独立解析器（Phase 4 批 7 / F9，Q-11 / R-19）：
 * 不并入 selectAgentCapabilities；仅在会话运行 planStart 合入 allowedTools / toolDefinitions /
 * toolRiskMix.read。每次解析实时复核：角色启用、授权行存在与双指纹匹配、服务器存在启用非内置、
 * 传输支持、缓存含工具、开关开启、严格只读、schema 合法、映射名合法且不与内置/同批冲突。
 * 触发器 runner 不调用本解析器（保持内置能力清单）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { ExternalMcpPort } from '../../../shared/external-mcp/port.js';
import { evaluateServerTools, type EvaluatedExternalTool } from './evaluate.js';
import { listGrantRows } from './grants-store.js';

export interface ResolveExternalToolsInput {
  db: PlatformDatabase;
  port: ExternalMcpPort;
  reservedNames: ReadonlySet<string>;
  agentId: number;
  agentEnabled: boolean;
  existingNames: ReadonlySet<string>;
}

export interface ResolvedExternalTools {
  allowedTools: string[];
  toolDefinitions: Array<Record<string, unknown>>;
  readCount: number;
}

const EMPTY: ResolvedExternalTools = { allowedTools: [], toolDefinitions: [], readCount: 0 };

function grantMatches(
  tool: EvaluatedExternalTool,
  grant: { tool_fingerprint: string; state_fingerprint: string },
): boolean {
  if (!tool.available || tool.workbenchName === null) return false;
  if (tool.toolFingerprint === null || tool.stateFingerprint === null) return false;
  return (
    grant.tool_fingerprint === tool.toolFingerprint &&
    grant.state_fingerprint === tool.stateFingerprint
  );
}

function collectForServer(
  port: ExternalMcpPort,
  serverId: number,
  reservedNames: ReadonlySet<string>,
): Map<string, EvaluatedExternalTool> {
  const server = port.getServer(serverId);
  if (!server) return new Map();
  const tools = port.listTools(serverId);
  const evaluated = evaluateServerTools(server, tools, { reservedNames });
  return new Map(evaluated.map((tool): [string, EvaluatedExternalTool] => [tool.toolName, tool]));
}

export function resolveExternalToolsForAgent(
  input: ResolveExternalToolsInput,
): ResolvedExternalTools {
  if (!input.agentEnabled) return EMPTY;
  const grants = listGrantRows(input.db, input.agentId);
  if (grants.length === 0) return EMPTY;
  const toolsByServer = new Map<number, Map<string, EvaluatedExternalTool>>();
  const chosenNames = new Set<string>(input.existingNames);
  const allowedTools: string[] = [];
  const toolDefinitions: Array<Record<string, unknown>> = [];
  for (const grant of grants) {
    const serverId = Number(grant.server_id);
    let tools = toolsByServer.get(serverId);
    if (!tools) {
      tools = collectForServer(input.port, serverId, input.reservedNames);
      toolsByServer.set(serverId, tools);
    }
    const tool = tools.get(grant.tool_name);
    if (!tool || !grantMatches(tool, grant)) continue;
    const workbenchName = tool.workbenchName as string;
    if (chosenNames.has(workbenchName)) continue;
    if (tool.schema === null) continue;
    chosenNames.add(workbenchName);
    allowedTools.push(workbenchName);
    toolDefinitions.push({
      type: 'function',
      function: {
        name: workbenchName,
        description: tool.modelDescription,
        parameters: tool.schema,
      },
    });
  }
  return { allowedTools, toolDefinitions, readCount: allowedTools.length };
}
