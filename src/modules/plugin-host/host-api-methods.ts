/* L2 宿主 API 方法实现：配置、KV、聚合、资源、出站 HTTP、日志与通知（订阅走独立模块）。 */
import { pluginError, messageOfCategory } from './errors.js';
import { kvDelete, kvGet, kvList, kvSet } from './kv.js';
import { mergedPluginConfig, secretValues } from './config.js';
import { LOG_LEVELS, type LogLevel } from './logging.js';
import {
  getAggregate,
  getResource,
  listAggregates,
  listResources,
  updateAggregate,
} from './host-data.js';
import { auditDenied, ensureMaps, errorCategoryOf, runWrite } from './host-api-helpers.js';
import type { HostApiContext, HostApiPluginIdentity } from './host-api.js';

type Dict = Record<string, unknown>;

function configMethod(ctx: HostApiContext, plugin: HostApiPluginIdentity): unknown {
  return mergedPluginConfig(ctx.getStoredConfig(plugin.id));
}

function kvMethod(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  params: Dict,
): unknown {
  if (method === 'storage.kv.get') return kvGet(ctx.dataDir, plugin.id, params.key);
  if (method === 'storage.kv.list') return { keys: kvList(ctx.dataDir, plugin.id, params.prefix) };
  return null;
}

function kvWrite(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  params: Dict,
): Promise<unknown> {
  if (method === 'storage.kv.set') {
    return runWrite(ctx, plugin, 'storage.kv', 'kv', String(params.key || ''), null, () => {
      kvSet(ctx.dataDir, plugin.id, params.key, params.value);
      return { ok: true };
    });
  }
  return runWrite(ctx, plugin, 'storage.kv', 'kv', String(params.key || ''), null, () => ({
    deleted: kvDelete(ctx.dataDir, plugin.id, params.key),
  }));
}

function numericId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function numericRevision(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function aggregateRead(ctx: HostApiContext, method: string, params: Dict): unknown {
  if (method === 'aggregates.list') return { items: listAggregates(ctx.db) };
  return getAggregate(ctx.db, params.id);
}

function aggregateWrite(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  params: Dict,
): Promise<unknown> {
  const now = new Date(ctx.clock()).toISOString();
  return runWrite(
    ctx,
    plugin,
    'aggregates.write',
    'aggregate',
    numericId(params.id),
    numericRevision(params.expectedRevision),
    () => updateAggregate(ctx.db, params.id, params.input, params.expectedRevision, now).value,
  );
}

function resourceRead(ctx: HostApiContext, method: string, params: Dict): unknown {
  if (method === 'resources.list') return { items: listResources(ctx.db, params.filter) };
  return getResource(ctx.db, params.id);
}

async function httpMethod(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  params: Dict,
): Promise<unknown> {
  ensureMaps(ctx);
  const inflight = ctx.httpInflight as Map<string, number>;
  const current = inflight.get(plugin.id) || 0;
  if (current >= 8) {
    auditDenied(ctx, plugin, 'http.request', 'rate_limited');
    throw pluginError('rate_limited', { message: messageOfCategory('rate_limited') });
  }
  inflight.set(plugin.id, current + 1);
  try {
    return await ctx.httpClient.request(plugin.permissions, params);
  } catch (err) {
    const category = errorCategoryOf(err);
    if (category === 'network_denied') auditDenied(ctx, plugin, 'http.request', 'network_denied');
    throw err;
  } finally {
    inflight.set(plugin.id, Math.max(0, (inflight.get(plugin.id) || 1) - 1));
  }
}

function logWriteMethod(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  params: Dict,
): Promise<unknown> {
  return runWrite(ctx, plugin, 'log.write', 'log', null, null, () => {
    const level = String(params.level || '');
    if (!LOG_LEVELS.includes(level as LogLevel)) {
      throw pluginError('invalid_params', { message: '日志级别无效' });
    }
    if (typeof params.message !== 'string' || Buffer.byteLength(params.message, 'utf8') > 8192) {
      throw pluginError('invalid_params', { message: '日志消息无效或超过 8 KiB' });
    }
    let metaText = '';
    if (params.meta !== undefined) {
      try {
        metaText = JSON.stringify(params.meta);
      } catch {
        throw pluginError('invalid_params', { message: '日志 meta 无法序列化' });
      }
      if (Buffer.byteLength(metaText, 'utf8') > 4096) {
        throw pluginError('invalid_params', { message: '日志 meta 超过 4 KiB' });
      }
    }
    const message =
      metaText && metaText !== '{}' ? `${params.message} ${metaText}` : params.message;
    const secrets = secretValues(ctx.getStoredConfig(plugin.id));
    ctx.logManager.write(plugin.id, level as LogLevel, 'log.write', message, secrets);
    return { ok: true };
  });
}

async function notificationsEmit(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  params: Dict,
): Promise<unknown> {
  if (typeof params.title !== 'string' || params.title.length < 1 || params.title.length > 100) {
    throw pluginError('invalid_params', { message: 'title 需为 1–100 字符' });
  }
  if (
    typeof params.message !== 'string' ||
    params.message.length < 1 ||
    params.message.length > 2000
  ) {
    throw pluginError('invalid_params', { message: 'message 需为 1–2000 字符' });
  }
  const level = params.level === undefined ? 'info' : params.level;
  if (level !== 'info' && level !== 'warn' && level !== 'error') {
    throw pluginError('invalid_params', { message: 'level 仅支持 info/warn/error' });
  }
  return runWrite(ctx, plugin, 'notifications.emit', 'notification', null, null, async () => {
    if (!ctx.notify) return { matched: 0, queued: 0 };
    const result = await ctx.notify.emit({
      pluginId: plugin.id,
      version: plugin.version,
      title: params.title as string,
      message: params.message as string,
      level,
    });
    return { matched: Number(result.matched || 0), queued: Number(result.queued || 0) };
  });
}

export async function dispatchKnown(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  params: Dict,
): Promise<unknown> {
  if (method === 'config.get') return configMethod(ctx, plugin);
  if (method.startsWith('storage.kv.')) {
    if (method.endsWith('.get') || method.endsWith('.list'))
      return kvMethod(ctx, plugin, method, params);
    return kvWrite(ctx, plugin, method, params);
  }
  if (method === 'http.request') return httpMethod(ctx, plugin, params);
  if (method.startsWith('aggregates.')) {
    if (method.endsWith('.list') || method.endsWith('.get'))
      return aggregateRead(ctx, method, params);
    return aggregateWrite(ctx, plugin, params);
  }
  if (method.startsWith('resources.')) return resourceRead(ctx, method, params);
  if (method === 'log.write') return logWriteMethod(ctx, plugin, params);
  if (method === 'notifications.emit') return notificationsEmit(ctx, plugin, params);
  throw pluginError('permission_denied', { message: messageOfCategory('permission_denied') });
}
