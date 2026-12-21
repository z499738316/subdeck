/* L2 插件生命周期与配置/设置/卸载/日志/页面 token 服务操作。 */
import path from 'node:path';
import { pluginError, fieldError } from './errors.js';
import { HttpError } from '../../infra/errors.js';
import { missingRequiredFields } from './config.js';
import type { AuditMeta } from './audit.js';
import { updateHostPlugin, deleteHostPlugin } from './store.js';
import type { HostPluginRecord } from './store.js';
import { buildDetail, getDetail, requireRecord } from './query.js';
import type { ServiceContext } from './service-context.js';
import {
  dataRoot,
  ensurePrivateDir,
  logsRoot,
  pluginTmpRoot,
  removeTreeStrict,
  pluginRoot,
} from './paths.js';
import { deletePluginSnapshots } from './snapshots.js';
import type { OperationStage } from './types.js';
import { nowIso, versionOf } from './lifecycle-util.js';
export {
  getPluginConfig,
  savePluginConfig,
  updatePluginSettings,
  updatePluginDisplayName,
} from './service-lifecycle-config.js';

/** 卸载确认名称（AC-10）：当前显示名优先，无显示名时为 manifest 名（行为不变）。 */
export function uninstallConfirmNameOf(record: {
  displayName: string | null;
  manifest: { name: string };
}): string {
  return record.displayName || record.manifest.name;
}

function requireEnabled(record: HostPluginRecord): void {
  if (!record.enabled) throw pluginError('invalid_state', { message: '先启用插件' });
}

function requireConfigComplete(ctx: ServiceContext, record: HostPluginRecord): void {
  try {
    if (missingRequiredFields(record.manifest, ctx.getConfig(record)).length > 0) {
      throw pluginError('config_required', { message: '请先完成必填配置' });
    }
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code === 'config_required') throw err;
    throw pluginError('config_required', { message: '请先完成必填配置' });
  }
}

function requireStableStatus(status: string): void {
  if (status === 'starting' || status === 'stopping' || status === 'updating') {
    throw pluginError('plugin_busy', { message: '插件正在执行其他操作' });
  }
}

export async function enablePlugin(
  ctx: ServiceContext,
  id: string,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    requireConfigComplete(ctx, record);
    if (record.enabled) return getDetail(ctx, id);
    updateHostPlugin(ctx.db, id, { enabled: true, updatedAt: nowIso(ctx) });
    ctx.audit.write(
      'plugin_host.enable',
      id,
      {
        pluginId: id,
        version: versionOf(record),
        result: 'ok',
      },
      meta,
    );
    ctx.tokenStore.invalidatePlugin(id);
    return getDetail(ctx, id);
  });
}

async function stopForDisable(ctx: ServiceContext, record: HostPluginRecord): Promise<void> {
  const status = ctx.runtime.statusOf(record);
  if (status === 'running' || status === 'starting' || status === 'stopping') {
    await ctx.runtime.stop(record.id);
  }
}

export async function disablePlugin(
  ctx: ServiceContext,
  id: string,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    if (!record.enabled) return getDetail(ctx, id);
    await stopForDisable(ctx, record);
    updateHostPlugin(ctx.db, id, { enabled: false, updatedAt: nowIso(ctx) });
    ctx.tokenStore.invalidatePlugin(id);
    ctx.audit.write(
      'plugin_host.disable',
      id,
      {
        pluginId: id,
        version: versionOf(record),
        result: 'ok',
      },
      meta,
    );
    return getDetail(ctx, id);
  });
}

async function auditedStart(
  ctx: ServiceContext,
  record: HostPluginRecord,
  meta: AuditMeta,
): Promise<void> {
  try {
    await ctx.runtime.start(record);
    ctx.audit.write(
      'plugin_host.start',
      record.id,
      {
        pluginId: record.id,
        version: versionOf(record),
        result: 'ok',
      },
      meta,
    );
  } catch (err) {
    const category = String((err as { extra?: { code?: string } })?.extra?.code || 'internal');
    ctx.audit.write(
      'plugin_host.start',
      record.id,
      {
        pluginId: record.id,
        version: versionOf(record),
        result: 'failed',
        errorCategory: category,
      },
      meta,
    );
    throw err;
  }
}

export async function startPlugin(
  ctx: ServiceContext,
  id: string,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    const status = ctx.runtime.statusOf(record);
    requireStableStatus(status);
    requireConfigComplete(ctx, record);
    requireEnabled(record);
    if (status === 'running') throw pluginError('invalid_state', { message: '插件已在运行' });
    await auditedStart(ctx, record, meta);
    return getDetail(ctx, id);
  });
}

export async function stopPlugin(
  ctx: ServiceContext,
  id: string,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    const status = ctx.runtime.statusOf(record);
    requireStableStatus(status);
    if (status !== 'running') throw pluginError('invalid_state', { message: '当前状态不允许停止' });
    await stopAudited(ctx, record, meta);
    return getDetail(ctx, id);
  });
}

async function stopAudited(
  ctx: ServiceContext,
  record: HostPluginRecord,
  meta: AuditMeta,
): Promise<void> {
  try {
    await ctx.runtime.stop(record.id);
    ctx.audit.write(
      'plugin_host.stop',
      record.id,
      {
        pluginId: record.id,
        version: versionOf(record),
        result: 'ok',
      },
      meta,
    );
  } catch (err) {
    ctx.audit.write(
      'plugin_host.stop',
      record.id,
      {
        pluginId: record.id,
        version: versionOf(record),
        result: 'failed',
        errorCategory: String((err as { extra?: { code?: string } })?.extra?.code || 'internal'),
      },
      meta,
    );
    throw err;
  }
}

export async function restartPlugin(
  ctx: ServiceContext,
  id: string,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    requireEnabled(record);
    requireConfigComplete(ctx, record);
    const status = ctx.runtime.statusOf(record);
    requireStableStatus(status);
    if (status === 'starting' || status === 'stopping') {
      throw pluginError('plugin_busy', { message: '插件正在执行其他操作' });
    }
    try {
      await ctx.runtime.restart(record);
      ctx.audit.write(
        'plugin_host.restart',
        id,
        {
          pluginId: id,
          version: versionOf(record),
          result: 'ok',
        },
        meta,
      );
    } catch (err) {
      ctx.audit.write(
        'plugin_host.restart',
        id,
        {
          pluginId: id,
          version: versionOf(record),
          result: 'failed',
          errorCategory: String((err as { extra?: { code?: string } })?.extra?.code || 'internal'),
        },
        meta,
      );
      throw err;
    }
    return getDetail(ctx, id);
  });
}

function validateUninstallBody(body: unknown): { confirmName: string; deleteData: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw pluginError('invalid_params', { message: '请求体不合法' });
  }
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (key !== 'confirmName' && key !== 'deleteData') {
      throw pluginError('invalid_params', {
        fieldErrors: [fieldError(`body.${key}`, '不支持的字段')],
      });
    }
  }
  if (typeof input.confirmName !== 'string') {
    throw pluginError('invalid_params', {
      fieldErrors: [fieldError('body.confirmName', '请输入插件名称以确认')],
    });
  }
  if (input.deleteData !== undefined && typeof input.deleteData !== 'boolean') {
    throw pluginError('invalid_params', {
      fieldErrors: [fieldError('body.deleteData', 'deleteData 必须是布尔值')],
    });
  }
  return { confirmName: input.confirmName, deleteData: input.deleteData === true };
}

function removeUninstallFiles(ctx: ServiceContext, id: string, deleteData: boolean): void {
  const pluginsBase = path.resolve(ctx.dataDir, 'plugins');
  const pluginDir = pluginRoot(ctx.dataDir, id);
  if (path.dirname(pluginDir) === pluginsBase) {
    removeTreeStrict(pluginsBase, pluginDir);
  }
  deletePluginSnapshots(ctx.dataDir, id);
  if (deleteData) {
    const dataBase = path.resolve(ctx.dataDir, 'plugins-data');
    removeTreeStrict(dataBase, dataRoot(ctx.dataDir, id));
  }
}

function writeUninstallAudit(
  ctx: ServiceContext,
  record: HostPluginRecord,
  deleteData: boolean,
  meta: AuditMeta,
): void {
  const id = record.id;
  const version = versionOf(record);
  ctx.audit.write(
    'plugin_host.uninstall',
    id,
    { pluginId: id, version, deleteData, result: 'ok' },
    meta,
  );
  if (deleteData) {
    ctx.audit.write('plugin_host.data_delete', id, { pluginId: id, version, result: 'ok' }, meta);
  }
}

export async function uninstallPlugin(
  ctx: ServiceContext,
  id: string,
  body: unknown,
  meta: AuditMeta = {},
): Promise<void> {
  const parsed = validateUninstallBody(body);
  await ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    if (parsed.confirmName !== uninstallConfirmNameOf(record)) {
      throw pluginError('invalid_params', {
        message: '插件名称不匹配',
        fieldErrors: [fieldError('body.confirmName', '插件名称不匹配')],
      });
    }
    if (ctx.runtime.statusOf(record) !== 'stopped') await ctx.runtime.stop(record.id);
    ctx.runtime.setOperation(id, 'cleanup' as OperationStage);
    try {
      removeUninstallFiles(ctx, id, parsed.deleteData);
      deleteHostPlugin(ctx.db, id);
      ctx.clearSecrets(id);
      ctx.tokenStore.invalidatePlugin(id);
      ctx.updateCache.delete(id);
      ctx.autoUpdateApplied.delete(id);
      writeUninstallAudit(ctx, record, parsed.deleteData, meta);
    } finally {
      ctx.runtime.setOperation(id, null);
    }
  });
}

export function getPluginConfigRaw(ctx: ServiceContext, id: string) {
  const record = requireRecord(ctx, id);
  return ctx.getConfig(record);
}

export function logsQuery(
  ctx: ServiceContext,
  id: string,
  query: { level?: string; limit?: number; before?: string },
) {
  requireRecord(ctx, id);
  return ctx.logManager.query(id, query);
}

export function logsDownload(ctx: ServiceContext, id: string) {
  requireRecord(ctx, id);
  const bytes = ctx.logManager.download(id);
  const stamp = new Date(ctx.clock()).toISOString().replace(/[-:]/g, '').slice(0, 15);
  return { bytes, filename: `${id}-logs-${stamp}.txt` };
}

export function issuePageToken(ctx: ServiceContext, id: string, meta: AuditMeta = {}) {
  const record = requireRecord(ctx, id);
  const status = ctx.runtime.statusOf(record);
  if (!record.enabled || status !== 'running' || !record.manifest.ui?.entry) {
    throw new HttpError(409, '插件尚未就绪', { code: 'not_ready' });
  }
  const generation = ctx.runtime.generationOf(id);
  const issued = ctx.tokenStore.issue(id, generation);
  ctx.audit.write(
    'plugin_host.token_issue',
    id,
    {
      pluginId: id,
      version: versionOf(record),
      result: 'ok',
    },
    meta,
  );
  return { token: issued.token, expiresAt: issued.expiresAt };
}

export function ensurePluginDataDirs(ctx: ServiceContext, id: string): void {
  ensurePrivateDir(dataRoot(ctx.dataDir, id));
  ensurePrivateDir(logsRoot(ctx.dataDir, id));
  ensurePrivateDir(pluginTmpRoot(ctx.dataDir, id));
}
