/*
 * 插件管理操作（安装/更新/绑定/启停/卸载/试运行）。
 * 所有写操作事务化；校验失败/冲突无副作用；更新自动停用且保留绑定。
 */
import { PLUGIN_MAX_COUNT } from './types.js';
import type { PluginDetail, PluginDryRunResult, PluginPackageValidation } from './types.js';
import {
  countPlugins,
  deleteBindingsForPlugin,
  deletePluginRow,
  disablePluginRow,
  enablePluginRow,
  findAggregatesByIds,
  findConflictingBinding,
  getPluginRow,
  insertBindingRow,
  insertPluginRow,
  listBindingRows,
  replacePluginRow,
  touchPluginRow,
  transaction,
} from './repository.js';
import {
  pluginAggregateConflictError,
  pluginExistsError,
  pluginLimitError,
  pluginNoBindingsError,
  pluginNotFoundError,
  pluginValidationError,
} from './errors.js';
import { validateBindingsBody, validateEmptyBody, validateEnableBody } from './request-bodies.js';
import { validatePluginPackage } from './validation.js';
import { validateDryRunBody } from './dry-run.js';
import { detailOf, nowIso } from './service-context.js';
import type { PluginServiceContext } from './service-context.js';
import { PLUGIN_DRY_RUN_INPUT_MAX_BYTES } from './types.js';

export interface InstallResult {
  detail: PluginDetail;
}

export interface UpdateResult {
  detail: PluginDetail;
  fromVersion: string;
}

export interface BindingsResult {
  detail: PluginDetail;
  changed: boolean;
  count: number;
  added: number;
  removed: number;
}

export interface EnableResult {
  detail: PluginDetail;
  changed: boolean;
}

export interface UninstallResult {
  version: string;
}

export interface DryRunServiceResult {
  result: PluginDryRunResult;
  version: string;
}

function isUniquePluginError(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  return /UNIQUE constraint failed: plugins\.id/i.test(message);
}

function isUniqueBindingError(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  return /UNIQUE constraint failed: plugin_aggregate_bindings\.aggregate_id/i.test(message);
}

function validatedPackage(
  body: unknown,
  options: { mode: 'install' | 'update'; pathId?: string },
): PluginPackageValidation {
  return validatePluginPackage(body, options);
}

export function installPlugin(ctx: PluginServiceContext, body: unknown): InstallResult {
  const pkg = validatedPackage(body, { mode: 'install' });
  const now = nowIso(ctx);
  try {
    transaction(ctx.db, () => {
      if (countPlugins(ctx.db) >= PLUGIN_MAX_COUNT) throw pluginLimitError();
      if (getPluginRow(ctx.db, pkg.manifest.id)) throw pluginExistsError();
      insertPluginRow(ctx.db, { ...pkg, now });
    });
  } catch (error) {
    if (isUniquePluginError(error)) throw pluginExistsError();
    throw error;
  }
  return { detail: detailOf(ctx, pkg.manifest.id) };
}

export function updatePlugin(ctx: PluginServiceContext, id: string, body: unknown): UpdateResult {
  const existing = getPluginRow(ctx.db, id);
  if (!existing) throw pluginNotFoundError();
  const pkg = validatedPackage(body, { mode: 'update', pathId: id });
  const now = nowIso(ctx);
  transaction(ctx.db, () => {
    const current = getPluginRow(ctx.db, id);
    if (!current) throw pluginNotFoundError();
    const changes = replacePluginRow(ctx.db, id, { ...pkg, now });
    if (changes !== 1) throw pluginNotFoundError();
  });
  ctx.state.clearFailures(id);
  return { detail: detailOf(ctx, id), fromVersion: existing.version };
}

function validateAggregateBindings(ctx: PluginServiceContext, ids: number[]): void {
  const rows = findAggregatesByIds(ctx.db, ids);
  if (rows.length !== ids.length) {
    throw pluginValidationError('body.aggregateIds', '绑定列表包含不存在的聚合');
  }
  if (rows.some((row) => row.kind !== 'rules')) {
    throw pluginValidationError('body.aggregateIds', '绑定列表只能包含规则聚合');
  }
}

function applyBindings(
  ctx: PluginServiceContext,
  id: string,
  ids: number[],
  now: string,
): { changed: boolean; added: number; removed: number } {
  const plugin = getPluginRow(ctx.db, id);
  if (!plugin) throw pluginNotFoundError();
  validateAggregateBindings(ctx, ids);
  if (findConflictingBinding(ctx.db, id, ids) !== null) throw pluginAggregateConflictError();
  const oldIds = listBindingRows(ctx.db, id).map((row) => Number(row.id));
  const oldSet = new Set(oldIds);
  const newSet = new Set(ids);
  const added = ids.filter((item) => !oldSet.has(item)).length;
  const removed = oldIds.filter((item) => !newSet.has(item)).length;
  if (added === 0 && removed === 0) return { changed: false, added, removed };
  deleteBindingsForPlugin(ctx.db, id);
  for (const aggregateId of ids) insertBindingRow(ctx.db, id, aggregateId, now);
  touchPluginRow(ctx.db, id, now);
  return { changed: true, added, removed };
}

export function setPluginBindings(
  ctx: PluginServiceContext,
  id: string,
  body: unknown,
): BindingsResult {
  if (!getPluginRow(ctx.db, id)) throw pluginNotFoundError();
  const ids = validateBindingsBody(body);
  const now = nowIso(ctx);
  let result: { changed: boolean; added: number; removed: number };
  try {
    result = transaction(ctx.db, () => applyBindings(ctx, id, ids, now));
  } catch (error) {
    if (isUniqueBindingError(error)) throw pluginAggregateConflictError();
    throw error;
  }
  if (result.changed) ctx.state.clearFailures(id);
  const detail = detailOf(ctx, id);
  return {
    detail,
    changed: result.changed,
    count: detail.boundCount,
    added: result.added,
    removed: result.removed,
  };
}

export function enablePlugin(ctx: PluginServiceContext, id: string, body: unknown): EnableResult {
  validateEnableBody(body);
  const now = nowIso(ctx);
  let changed = false;
  transaction(ctx.db, () => {
    const row = getPluginRow(ctx.db, id);
    if (!row) throw pluginNotFoundError();
    if (Number(row.enabled) === 1 && Number(row.auto_disabled) === 0) return;
    if (Number(row.bound_count ?? 0) === 0) throw pluginNoBindingsError();
    enablePluginRow(ctx.db, id, now);
    changed = true;
  });
  if (changed) ctx.state.clearFailures(id);
  return { detail: detailOf(ctx, id), changed };
}

export function disablePlugin(ctx: PluginServiceContext, id: string, body: unknown): EnableResult {
  validateEmptyBody(body);
  const now = nowIso(ctx);
  let changed = false;
  transaction(ctx.db, () => {
    const row = getPluginRow(ctx.db, id);
    if (!row) throw pluginNotFoundError();
    if (Number(row.enabled) === 0 && Number(row.auto_disabled) === 0) return;
    disablePluginRow(ctx.db, id, now);
    changed = true;
  });
  if (changed) ctx.state.clearFailures(id);
  return { detail: detailOf(ctx, id), changed };
}

export function uninstallPlugin(ctx: PluginServiceContext, id: string): UninstallResult {
  const row = getPluginRow(ctx.db, id);
  if (!row) throw pluginNotFoundError();
  transaction(ctx.db, () => {
    const changes = deletePluginRow(ctx.db, id);
    if (changes !== 1) throw pluginNotFoundError();
  });
  ctx.state.clearPlugin(id);
  return { version: row.version };
}

export async function dryRunPlugin(
  ctx: PluginServiceContext,
  id: string,
  body: unknown,
): Promise<DryRunServiceResult> {
  const { input, contentBytes } = validateDryRunBody(body);
  const row = getPluginRow(ctx.db, id);
  if (!row) throw pluginNotFoundError();
  const outcome = await ctx.runner.run({
    pluginId: row.id,
    source: row.source,
    input,
    maxInputBytes: PLUGIN_DRY_RUN_INPUT_MAX_BYTES,
  });
  if (outcome.ok) {
    return {
      version: row.version,
      result: {
        ok: true,
        output: outcome.output,
        inputBytes: contentBytes,
        outputBytes: Buffer.byteLength(outcome.output, 'utf8'),
        durationMs: outcome.durationMs,
      },
    };
  }
  return {
    version: row.version,
    result: {
      ok: false,
      errorCategory: outcome.errorCategory,
      inputBytes: contentBytes,
      durationMs: outcome.durationMs,
    },
  };
}
