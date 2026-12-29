/*
 * 取证 / 诊断工具名清单（纯常量；契约、路由、执行器与角色同步共用同一来源）。
 */
export type ForensicsToolName =
  | 'diagnose_issue'
  | 'get_access_errors'
  | 'get_subscription_checks'
  | 'get_ai_failure_timeline'
  | 'get_mcp_check_status'
  | 'get_object_history'
  | 'get_status_event';

export const FORENSICS_TOOL_NAMES: readonly ForensicsToolName[] = Object.freeze([
  'diagnose_issue',
  'get_access_errors',
  'get_subscription_checks',
  'get_ai_failure_timeline',
  'get_mcp_check_status',
  'get_object_history',
  'get_status_event',
]);
