/*
 * 插件服务共享上下文：DB、注入时钟、内存运行状态、沙箱执行器、日志与审计端口。
 */
import type { PlatformDatabase } from '../../types/db.js';
import type { PluginRuntimeState } from './state.js';
import type { PluginRunner } from './runner.js';
import { bindingViewOf, listBindingRows, parseLastError, summaryOfRow } from './repository.js';
import { getPluginRow } from './repository.js';
import { pluginNotFoundError } from './errors.js';
import type { PluginDetail } from './types.js';

export interface PluginLoggerLike {
  warn(message: string, context?: unknown): unknown;
  info?(message: string, context?: unknown): unknown;
}

export interface PluginAuditWriterLike {
  write(entry: Record<string, unknown>): unknown;
}

export interface PluginServiceContext {
  db: PlatformDatabase;
  clock: () => number;
  state: PluginRuntimeState;
  runner: PluginRunner;
  logger: PluginLoggerLike;
  auditWriter: PluginAuditWriterLike | null;
}

export function detailOf(ctx: PluginServiceContext, id: string): PluginDetail {
  const row = getPluginRow(ctx.db, id);
  if (!row) throw pluginNotFoundError();
  return {
    ...summaryOfRow(row),
    source: row.source,
    bindings: listBindingRows(ctx.db, id).map(bindingViewOf),
  };
}

export function nowIso(ctx: PluginServiceContext): string {
  return new Date(ctx.clock()).toISOString();
}

export function writeAutoDisableAudit(
  ctx: PluginServiceContext,
  detail: { id: string; version: string; errorCategory: string; failures: number },
): void {
  if (!ctx.auditWriter || typeof ctx.auditWriter.write !== 'function') return;
  try {
    ctx.auditWriter.write({
      action: 'plugin.auto_disable',
      targetType: 'plugin',
      targetId: null,
      targetName: detail.id,
      detail,
      username: 'system',
      ip: '',
      userAgent: '',
      requestId: '',
    });
  } catch {
    /* 审计失败不影响熔断/公开输出 */
  }
}

export { parseLastError };
