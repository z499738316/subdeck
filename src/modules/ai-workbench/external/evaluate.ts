/*
 * 外部 MCP 候选评估（Phase 4 批 7 / F9）：把端口安全投影转换为授权/列表/运行时共用的
 * 评估结果——映射名、清洗后的 title/description/模型描述、受控 schema、双指纹、
 * 9 类不可授权原因（按冻结优先级）与可授权判定。
 */
import type {
  ExternalServerProjection,
  ExternalToolProjection,
} from '../../../shared/external-mcp/port.js';
import {
  EXTERNAL_SERVER_NAME_MAX,
  EXTERNAL_SUPPORTED_TRANSPORTS,
  type ExternalUnavailableReason,
} from '../../../shared/external-mcp/constants.js';
import { toolFingerprint } from '../../../shared/external-mcp/fingerprint.js';
import { workbenchToolName, type ExternalNameIssue } from '../../../shared/external-mcp/naming.js';
import { isStrictReadonlyAnnotations } from '../../../shared/external-mcp/readonly.js';
import {
  buildExternalModelDescription,
  cleanExternalName,
  cleanExternalTitle,
  cleanExternalToolDescription,
} from '../../../shared/external-mcp/text.js';
import { cleanExternalSchema } from './schema.js';

export interface EvaluatedExternalTool {
  serverId: number;
  serverName: string;
  transport: string;
  serverEnabled: boolean;
  cacheState: ExternalServerProjection['cacheState'];
  toolName: string;
  callName: string;
  workbenchName: string | null;
  title: string;
  description: string;
  modelDescription: string;
  schema: Record<string, unknown> | null;
  readOnly: boolean;
  toolFingerprint: string | null;
  stateFingerprint: string | null;
  /** 不含 agent_disabled 的不可授权原因（null=可授权）。 */
  reason: Exclude<ExternalUnavailableReason, 'agent_disabled'> | null;
  available: boolean;
}

export interface EvaluateOptions {
  reservedNames?: ReadonlySet<string>;
}

function mapNameIssue(
  issue: ExternalNameIssue,
): Exclude<ExternalUnavailableReason, 'agent_disabled'> {
  return issue;
}

function readonlyReason(
  tool: ExternalToolProjection,
): Exclude<ExternalUnavailableReason, 'agent_disabled'> | null {
  if (
    isStrictReadonlyAnnotations({
      readOnlyHint: tool.readOnlyHint,
      destructiveHint: tool.destructiveHint,
    })
  ) {
    return null;
  }
  return tool.destructiveHint ? 'destructive' : 'readonly_missing';
}

/** 评估单个服务器的全部缓存工具（含同服映射名冲突检测）。 */
export function evaluateServerTools(
  server: ExternalServerProjection,
  tools: readonly ExternalToolProjection[],
  options: EvaluateOptions = {},
): EvaluatedExternalTool[] {
  const reserved = options.reservedNames;
  const nameResults = tools.map((tool) => {
    if (tool.identityTruncated) {
      return { ok: false as const, issue: 'name_invalid' as ExternalNameIssue };
    }
    return workbenchToolName(server.serverId, tool.toolName, tool.callName, reserved);
  });
  const nameCounts = new Map<string, number>();
  for (const result of nameResults) {
    if (result.ok)
      nameCounts.set(result.workbenchName, (nameCounts.get(result.workbenchName) ?? 0) + 1);
  }
  const serverName = cleanExternalName(
    server.name,
    EXTERNAL_SERVER_NAME_MAX,
    `服务器 ${server.serverId}`,
  );
  return tools.map((tool, index) =>
    evaluateOne({ server, serverName, tool, nameResult: nameResults[index], nameCounts }),
  );
}

function resolveReason(input: {
  server: ExternalServerProjection;
  tool: ExternalToolProjection;
  schemaOk: boolean;
  nameResult: ReturnType<typeof workbenchToolName>;
  nameCounts: Map<string, number>;
}): Exclude<ExternalUnavailableReason, 'agent_disabled'> | null {
  const { server, tool, schemaOk, nameResult, nameCounts } = input;
  if (!server.enabled) return 'server_disabled';
  if (!EXTERNAL_SUPPORTED_TRANSPORTS.includes(server.transport)) return 'transport_unsupported';
  if (!tool.prefEnabled) return 'tool_disabled';
  const readonly = readonlyReason(tool);
  if (readonly !== null) return readonly;
  if (!schemaOk) return 'schema_invalid';
  if (!nameResult.ok) return mapNameIssue(nameResult.issue);
  if ((nameCounts.get(nameResult.workbenchName) ?? 0) > 1) return 'name_conflict';
  return null;
}

function evaluateOne(args: {
  server: ExternalServerProjection;
  serverName: string;
  tool: ExternalToolProjection;
  nameResult: ReturnType<typeof workbenchToolName>;
  nameCounts: Map<string, number>;
}): EvaluatedExternalTool {
  const { server, serverName, tool, nameResult, nameCounts } = args;
  const schemaResult =
    tool.schemaWithinBounds && tool.inputSchema !== null
      ? cleanExternalSchema(tool.inputSchema)
      : ({ ok: false } as const);
  const schemaOk = schemaResult.ok;
  const reason = resolveReason({ server, tool, schemaOk, nameResult, nameCounts });
  const readOnly = isStrictReadonlyAnnotations({
    readOnlyHint: tool.readOnlyHint,
    destructiveHint: tool.destructiveHint,
  });
  const fingerprint =
    tool.schemaWithinBounds && tool.inputSchema !== null
      ? toolFingerprint({
          name: tool.toolName,
          callName: tool.callName,
          inputSchema: tool.inputSchema,
          annotations: { readOnlyHint: tool.readOnlyHint, destructiveHint: tool.destructiveHint },
        })
      : null;
  return {
    serverId: server.serverId,
    serverName,
    transport: server.transport,
    serverEnabled: server.enabled,
    cacheState: server.cacheState,
    toolName: tool.toolName,
    callName: tool.callName,
    workbenchName: nameResult.ok ? nameResult.workbenchName : null,
    title: cleanExternalTitle(tool.title),
    description: cleanExternalToolDescription(tool.description),
    modelDescription: buildExternalModelDescription(tool.description),
    schema: schemaResult.ok ? schemaResult.schema : null,
    readOnly,
    toolFingerprint: fingerprint,
    stateFingerprint: tool.stateFingerprint,
    reason,
    available: reason === null,
  };
}
