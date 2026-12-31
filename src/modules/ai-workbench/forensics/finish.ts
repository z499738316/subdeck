/*
 * 取证结果白名单投影 + 敏感复扫（Phase 3 批次 2，R20）：
 * 与 tools/dispatcher.ts 的 finishToolResult 同一口径（projectWhitelist + scanSensitive，
 * 命中即抛 closed）；HTTP 路由与工具分发器共用，保证 HTTP 响应不比工具结果更宽。
 */
import { projectWhitelist, scanSensitive } from '../tools/projection.js';
import { FORENSICS_TEMPLATES } from './templates.js';
import { CONFIG_TEMPLATES } from './config-templates.js';
import { CLIENT_TEMPLATES } from './client-templates.js';
import { CHAOS_TEMPLATES } from './chaos-templates.js';
import { ToolDispatchError } from '../tools/types.js';

export const FINISH_FORENSICS = true;

export function finishForensicsResult(toolName: string, raw: unknown): Record<string, unknown> {
  const template =
    FORENSICS_TEMPLATES[toolName] ??
    CONFIG_TEMPLATES[toolName] ??
    CLIENT_TEMPLATES[toolName] ??
    CHAOS_TEMPLATES[toolName];
  if (!template) throw new ToolDispatchError('unknown_tool', '工具未注册');
  const projected = projectWhitelist(template, raw);
  const hits = scanSensitive(projected);
  if (hits.length > 0) {
    throw new ToolDispatchError('closed', '结果未通过安全复扫');
  }
  return projected;
}
