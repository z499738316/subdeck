/*
 * 工作台发消息路由辅助（Phase 1 批次 2，从 ai-workbench-routes.ts 拆出满足文件行数上限）：
 * 端口错误到标准 HTTP 错误的映射（错误码登记见 03-dev；details 白名单见 error-details）与引用投影。
 */
import { createApiError } from '../errors.js';

export const MESSAGE_ERROR_STATUS: Record<string, [number, string]> = {
  conversation_missing: [404, 'not_found'],
  agent_missing: [422, 'agent_not_found'],
  ai_not_configured: [422, 'ai_not_configured'],
  // Phase 3 批 3 同址修复：Phase 1 03-dev 声称的引用拒绝映射（422 invalid_reference）
  // 此前漏落在本表、被兜底成 409 conflict，导致前端固定文案与清除引用分支不可达。
  invalid_reference: [422, 'invalid_reference'],
  rate_limited: [429, 'rate_limited'],
  run_concurrency_exceeded: [429, 'run_concurrency_exceeded'],
  session_active: [409, 'conversation_run_active'],
  conflict: [409, 'conflict'],
};

export function sendMessageError(result: {
  error: string;
  current?: number;
  limit?: number;
}): never {
  const [status, code] = MESSAGE_ERROR_STATUS[result.error] ?? [409, 'conflict'];
  const details =
    result.error === 'run_concurrency_exceeded'
      ? { current: Number(result.current ?? 0), limit: Number(result.limit ?? 0) }
      : undefined;
  throw createApiError(status, code, undefined, details ? { details } : undefined);
}

export function referencesOf(raw: unknown[]): Array<{ type: string; id: string }> {
  return raw.slice(0, 5).map((item) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    return { type: String(entry.type ?? ''), id: String(entry.id ?? '') };
  });
}
