/*
 * 工具失败固定文案（Q-13）：既有 8 条逐字不变；外部 MCP 追加 3 条（rate_limited /
 * external_unavailable / external_not_readonly）。新增一律追加，不改既有条目。
 */
import { EXTERNAL_FAILURE_TEXT } from '../../../shared/external-mcp/constants.js';

export const FAILURE_TEXT: Record<string, string> = {
  unknown_tool: '工具未注册，不可用',
  not_dispatchable: '工具停用或声明逾期，不可用',
  not_in_policy: '工具不在当前角色可用范围内',
  invalid_args: '参数不符合工具入参要求',
  shape_mismatch: '参数不符合路径形状要求',
  execution_failed: '工具执行出错',
  timeout: '工具执行超时',
  closed: '结果未通过安全复扫，已丢弃',
  rate_limited: EXTERNAL_FAILURE_TEXT.rate_limited,
  external_unavailable: EXTERNAL_FAILURE_TEXT.external_unavailable,
  external_not_readonly: EXTERNAL_FAILURE_TEXT.external_not_readonly,
};
