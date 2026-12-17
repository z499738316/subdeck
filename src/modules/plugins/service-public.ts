/*
 * 公开规则输出插件执行与失败语义（§4.1/§4.7）：
 * - 仅绑定且启用时执行；无绑定/停用直接返回 null（不改原文）；
 * - busy 不计失败/不更新 lastError；其他公开失败计入 10 分钟滑动窗口；
 * - 关闭时内部取消不计失败/不推进熔断/不写 lastError；
 * - 10 分钟内连续 3 次公开失败原子自动停用 + 单条 plugin.auto_disable 审计；
 * - 成功清零内存计数并无条件尝试 CAS 清空 lastError；旧 revision 在途不写回。
 */
import { findExecutionPlugin } from './repository.js';
import { autoDisableCas, clearLastErrorCas, recordFailureCas, transaction } from './repository.js';
import { PLUGIN_FAILURE_THRESHOLD, PLUGIN_RUNTIME_INPUT_MAX_BYTES, utf8Bytes } from './types.js';
import type { PluginErrorCategory, PluginInput, PluginRow } from './types.js';
import { writeAutoDisableAudit } from './service-context.js';
import type { PluginServiceContext } from './service-context.js';

function logFailure(
  ctx: PluginServiceContext,
  row: PluginRow,
  category: PluginErrorCategory,
  durationMs: number,
): void {
  if (!ctx.state.shouldLogFailure(row.id, category)) return;
  ctx.logger.warn('插件执行失败', {
    id: row.id,
    version: row.version,
    category,
    durationMs,
  });
}

function autoDisable(
  ctx: PluginServiceContext,
  row: PluginRow,
  category: PluginErrorCategory,
  failures: number,
  at: string,
): boolean {
  let changed = false;
  transaction(ctx.db, () => {
    const changes = autoDisableCas(ctx.db, row.id, row.revision, category, at, at);
    changed = changes === 1;
    if (changed) {
      writeAutoDisableAudit(ctx, {
        id: row.id,
        version: row.version,
        errorCategory: category,
        failures,
      });
    }
  });
  return changed;
}

function recordPublicFailure(
  ctx: PluginServiceContext,
  row: PluginRow,
  category: PluginErrorCategory,
  durationMs: number,
): void {
  const now = ctx.clock();
  const at = new Date(now).toISOString();
  const failures = ctx.state.recordFailure(row.id, row.revision, now);
  let applied: boolean;
  if (failures >= PLUGIN_FAILURE_THRESHOLD) {
    applied = autoDisable(ctx, row, category, failures, at);
    if (applied) ctx.state.clearFailures(row.id, row.revision);
  } else {
    applied = recordFailureCas(ctx.db, row.id, row.revision, category, at) === 1;
  }
  if (applied) logFailure(ctx, row, category, durationMs);
}

function recordPublicSuccess(ctx: PluginServiceContext, row: PluginRow): void {
  ctx.state.clearFailures(row.id, row.revision);
  // 无条件尝试 CAS：SQL 自带 last_error_category IS NOT NULL 条件，
  // 避免成功请求在途期间并发失败写入的 lastError 因请求起始快照过期而陈旧。
  clearLastErrorCas(ctx.db, row.id, row.revision);
}

/** 公开规则输出转换：成功返回输出字符串；无插件/失败/繁忙返回 null（保持原文）。 */
export async function applyRulesTransform(
  ctx: PluginServiceContext,
  aggregateId: number,
  input: PluginInput,
): Promise<string | null> {
  const row = findExecutionPlugin(ctx.db, aggregateId);
  if (!row) return null;
  if (utf8Bytes(input.content) > PLUGIN_RUNTIME_INPUT_MAX_BYTES) {
    recordPublicFailure(ctx, row, 'input_too_large', 0);
    return null;
  }
  const outcome = await ctx.runner.run({ pluginId: row.id, source: row.source, input });
  if (outcome.ok) {
    recordPublicSuccess(ctx, row);
    return outcome.output;
  }
  // 关闭时 dispose 强杀属内部取消：fail-open 原文，不计失败/不推进熔断/不写 lastError。
  if (outcome.cancelled) return null;
  if (outcome.errorCategory === 'busy') return null;
  recordPublicFailure(ctx, row, outcome.errorCategory, outcome.durationMs);
  return null;
}

/** 公开路径映射异常（防御分支）：按 runner_error 计失败且 fail-open，不启动子进程。 */
export function recordMappingFailure(ctx: PluginServiceContext, aggregateId: number): null {
  const row = findExecutionPlugin(ctx.db, aggregateId);
  if (row) recordPublicFailure(ctx, row, 'runner_error', 0);
  return null;
}
