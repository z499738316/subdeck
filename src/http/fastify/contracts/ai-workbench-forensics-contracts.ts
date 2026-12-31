/*
 * 7 个取证 / 诊断只读能力契约（Phase 3 批次 2，R17 / R18 / R19 / AC-09）：
 * - 全部挂在 `/api/v1/ai-workbench` 前缀下、GET + risk=read，经工作台前缀能力声明例外逐条
 *   精确登记（不设通配）；Cookie-only（policy.ts 逐条登记）、no-store；
 * - 入参 schema 与工具分发共用 TOOL_INPUT_SCHEMAS（封闭对象、枚举、正整数编号、range 枚举、
 *   无自由文本查询字段）；响应为显式字段白名单（封闭对象），与工具投影逐键一致；
 * - 纯常量，不 import Fastify/db/service/环境。
 */
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
  type ToolName,
} from '../../../modules/ai-workbench/tools/schemas.js';
import { FORENSICS_AND_CONFIG_TOOL_NAMES } from '../../../modules/ai-workbench/forensics/config-tool-names.js';
import {
  CLIENT_TOOL_NAMES,
  type ClientToolName,
} from '../../../modules/ai-workbench/forensics/client-tool-names.js';

const QUERY_NAME: Record<(typeof FORENSICS_AND_CONFIG_TOOL_NAMES)[number], string> = {
  diagnose_issue: 'AiWorkbenchForensicDiagnoseQuery',
  get_access_errors: 'AiWorkbenchForensicAccessErrorsQuery',
  get_subscription_checks: 'AiWorkbenchForensicSubscriptionChecksQuery',
  get_ai_failure_timeline: 'AiWorkbenchForensicAiFailuresQuery',
  get_mcp_check_status: 'AiWorkbenchForensicMcpChecksQuery',
  get_object_history: 'AiWorkbenchForensicObjectHistoryQuery',
  get_status_event: 'AiWorkbenchForensicStatusEventQuery',
  get_config_changes: 'AiWorkbenchForensicConfigChangesQuery',
  diff_config_version: 'AiWorkbenchForensicConfigDiffQuery',
  analyze_config_impact: 'AiWorkbenchForensicConfigImpactQuery',
};
const RESPONSE_NAME: Record<(typeof FORENSICS_AND_CONFIG_TOOL_NAMES)[number], string> = {
  diagnose_issue: 'AiWorkbenchForensicDiagnoseResponse',
  get_access_errors: 'AiWorkbenchForensicAccessErrorsResponse',
  get_subscription_checks: 'AiWorkbenchForensicSubscriptionChecksResponse',
  get_ai_failure_timeline: 'AiWorkbenchForensicAiFailuresResponse',
  get_mcp_check_status: 'AiWorkbenchForensicMcpChecksResponse',
  get_object_history: 'AiWorkbenchForensicObjectHistoryResponse',
  get_status_event: 'AiWorkbenchForensicStatusEventResponse',
  get_config_changes: 'AiWorkbenchForensicConfigChangesResponse',
  diff_config_version: 'AiWorkbenchForensicConfigDiffResponse',
  analyze_config_impact: 'AiWorkbenchForensicConfigImpactResponse',
};
const SUMMARY: Record<(typeof FORENSICS_AND_CONFIG_TOOL_NAMES)[number], string> = {
  diagnose_issue: '确定性全链路诊断（时间线 / 判定 / 根因 / 修复步骤）',
  get_access_errors: '访问错误与回退命中取证（按时间窗）',
  get_subscription_checks: '订阅拉取与体检记录取证（按时间窗）',
  get_ai_failure_timeline: 'AI 网关失败序列与聚合×模型熔断状态取证',
  get_mcp_check_status: 'MCP 服务器与聚合成员最近检查状态',
  get_object_history: '对象变更历史（版本记录 + 审计轨迹）',
  get_status_event: '状态页事件详情（字段 / 更新 / 监控状态变化）',
  get_config_changes: '配置变更时间线（按时间窗，含对象 / 动作 / 操作者 / 来源）',
  diff_config_version: '配置版本对比（资源行级差异 / 聚合字段类别与前后字节数）',
  analyze_config_impact: '配置影响分析（引用聚合 / 公开链接 / 缓存 / 绑定令牌计数）',
};

export const FORENSIC_AI_REASON = '只读取证：本地只读投影与封闭枚举入参，不含凭据与地址';

/** 通知渠道只读窄投影路由专属理由（Phase 4 批 6，例外第 23 条）。 */
export const NOTIFICATION_CHANNEL_AI_REASON =
  '只读窄投影：仅渠道编号、名称、类型、启用状态与是否可发送，不含渠道地址与凭据';

export const AI_WORKBENCH_NOTIFICATION_CHANNEL_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/notification-channels',
    operationId: 'aiWorkbenchForensicsNotificationChannels',
    ai: {
      tool: 'list_notification_channels',
      description: TOOL_DESCRIPTIONS.list_notification_channels,
      risk: 'read' as const,
      inputSchema: TOOL_INPUT_SCHEMAS.list_notification_channels,
    },
    aiReason: NOTIFICATION_CHANNEL_AI_REASON,
    summary: '通知渠道只读窄投影（编号 / 名称 / 类型 / 启用 / 可发送）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiWorkbenchForensicsNotificationChannelsResponse' },
    errors: [401, 403, 405, 422, 500],
  },
]);

/** 5 条虚拟客户端模拟只读路由的专属理由（01 §4.9-l；≤120 字、无地址/路径）。 */
export const CLIENT_AI_REASON =
  '只读模拟：进程内命中本机公开路由，仅输出计数与类别，不携带管理员凭据，不出站';

const CLIENT_QUERY_NAME: Record<ClientToolName, string> = {
  simulate_mihomo_client: 'AiWorkbenchClientMihomoQuery',
  simulate_tvbox_client: 'AiWorkbenchClientTvboxQuery',
  simulate_legado_client: 'AiWorkbenchClientLegadoQuery',
  simulate_ai_gateway_client: 'AiWorkbenchClientAiGatewayQuery',
  simulate_mcp_client: 'AiWorkbenchClientMcpQuery',
};
const CLIENT_RESPONSE_NAME: Record<ClientToolName, string> = {
  simulate_mihomo_client: 'AiWorkbenchClientMihomoResponse',
  simulate_tvbox_client: 'AiWorkbenchClientTvboxResponse',
  simulate_legado_client: 'AiWorkbenchClientLegadoResponse',
  simulate_ai_gateway_client: 'AiWorkbenchClientAiGatewayResponse',
  simulate_mcp_client: 'AiWorkbenchClientMcpResponse',
};
const CLIENT_SUMMARY: Record<ClientToolName, string> = {
  simulate_mihomo_client: 'mihomo 客户端视角模拟（profile 整包状态 / 格式 / 计数）',
  simulate_tvbox_client: 'TVBox 客户端视角模拟（多仓与单仓状态 / 格式 / 计数 / 快照提示）',
  simulate_legado_client: 'Legado 书源客户端视角模拟（状态 / 格式 / 书源计数与响应头核对）',
  simulate_ai_gateway_client: 'AI 网关兼容客户端视角模拟（OpenAI / Anthropic 模型清单）',
  simulate_mcp_client: 'MCP 客户端视角模拟（匿名探针 / 初始化 / 工具清单分页计数）',
};
/** 5 条虚拟客户端模拟只读路由（方法 GET、risk=read、逐条精确例外、专属 aiReason）。 */
export const AI_WORKBENCH_CLIENT_ROUTES = Object.freeze(
  CLIENT_TOOL_NAMES.map((tool) => {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    return {
      method: 'GET',
      path: operation.path,
      operationId: operation.operationId,
      ai: {
        tool,
        description: TOOL_DESCRIPTIONS[tool as ToolName],
        risk: 'read' as const,
        inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
      },
      aiReason: CLIENT_AI_REASON,
      summary: CLIENT_SUMMARY[tool],
      query: CLIENT_QUERY_NAME[tool],
      success: { status: 200, schema: CLIENT_RESPONSE_NAME[tool] },
      errors: [401, 403, 405, 422, 500],
    };
  }),
);

/** 7 条取证 / 诊断只读路由（方法 GET、risk=read、逐条精确例外）。 */
export const AI_WORKBENCH_FORENSIC_ROUTES = Object.freeze(
  FORENSICS_AND_CONFIG_TOOL_NAMES.map((tool) => {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    return {
      method: 'GET',
      path: operation.path,
      operationId: operation.operationId,
      ai: {
        tool,
        description: TOOL_DESCRIPTIONS[tool as ToolName],
        risk: 'read' as const,
        inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
      },
      aiReason: FORENSIC_AI_REASON,
      summary: SUMMARY[tool],
      query: QUERY_NAME[tool],
      success: { status: 200, schema: RESPONSE_NAME[tool] },
      errors: [401, 403, 405, 422, 500],
    };
  }),
);
