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
import { FORENSICS_TOOL_NAMES } from '../../../modules/ai-workbench/forensics/tool-names.js';

const QUERY_NAME: Record<(typeof FORENSICS_TOOL_NAMES)[number], string> = {
  diagnose_issue: 'AiWorkbenchForensicDiagnoseQuery',
  get_access_errors: 'AiWorkbenchForensicAccessErrorsQuery',
  get_subscription_checks: 'AiWorkbenchForensicSubscriptionChecksQuery',
  get_ai_failure_timeline: 'AiWorkbenchForensicAiFailuresQuery',
  get_mcp_check_status: 'AiWorkbenchForensicMcpChecksQuery',
  get_object_history: 'AiWorkbenchForensicObjectHistoryQuery',
  get_status_event: 'AiWorkbenchForensicStatusEventQuery',
};
const RESPONSE_NAME: Record<(typeof FORENSICS_TOOL_NAMES)[number], string> = {
  diagnose_issue: 'AiWorkbenchForensicDiagnoseResponse',
  get_access_errors: 'AiWorkbenchForensicAccessErrorsResponse',
  get_subscription_checks: 'AiWorkbenchForensicSubscriptionChecksResponse',
  get_ai_failure_timeline: 'AiWorkbenchForensicAiFailuresResponse',
  get_mcp_check_status: 'AiWorkbenchForensicMcpChecksResponse',
  get_object_history: 'AiWorkbenchForensicObjectHistoryResponse',
  get_status_event: 'AiWorkbenchForensicStatusEventResponse',
};
const SUMMARY: Record<(typeof FORENSICS_TOOL_NAMES)[number], string> = {
  diagnose_issue: '确定性全链路诊断（时间线 / 判定 / 根因 / 修复步骤）',
  get_access_errors: '访问错误与回退命中取证（按时间窗）',
  get_subscription_checks: '订阅拉取与体检记录取证（按时间窗）',
  get_ai_failure_timeline: 'AI 网关失败序列与聚合×模型熔断状态取证',
  get_mcp_check_status: 'MCP 服务器与聚合成员最近检查状态',
  get_object_history: '对象变更历史（版本记录 + 审计轨迹）',
  get_status_event: '状态页事件详情（字段 / 更新 / 监控状态变化）',
};

export const FORENSIC_AI_REASON = '只读取证：本地只读投影与封闭枚举入参，不含凭据与地址';

/** 7 条取证 / 诊断只读路由（方法 GET、risk=read、逐条精确例外）。 */
export const AI_WORKBENCH_FORENSIC_ROUTES = Object.freeze(
  FORENSICS_TOOL_NAMES.map((tool) => {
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
