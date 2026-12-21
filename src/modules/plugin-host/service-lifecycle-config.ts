/* L2 插件配置读写与设置更新服务操作。 */
import { pluginError, fieldError, messageOfCategory } from './errors.js';
import { configView, mergeConfigInput } from './config.js';
import type { AuditMeta } from './audit.js';
import { updateHostPlugin } from './store.js';
import { getDetail, requireRecord } from './query.js';
import type { buildDetail } from './query.js';
import type { ServiceContext } from './service-context.js';
import { buildConfigDiff } from './lifecycle-config.js';
import { normalizeDisplayNameInput } from './display-name.js';
import { nowIso, versionOf } from './lifecycle-util.js';

export function getPluginConfig(ctx: ServiceContext, id: string) {
  const record = requireRecord(ctx, id);
  return configView(record.manifest, ctx.getConfig(record));
}

interface ConfigBody {
  values: Record<string, unknown>;
  restart?: boolean;
}

function validateConfigBody(body: unknown): ConfigBody {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw pluginError('config_invalid', { fieldErrors: [fieldError('body', '请求体不合法')] });
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'values' && key !== 'restart') {
      throw pluginError('config_invalid', {
        fieldErrors: [fieldError(`body.${key}`, '不支持的字段')],
      });
    }
  }
  if (record.restart !== undefined && typeof record.restart !== 'boolean') {
    throw pluginError('config_invalid', {
      fieldErrors: [fieldError('body.restart', 'restart 必须是布尔值')],
    });
  }
  if (!record.values || typeof record.values !== 'object' || Array.isArray(record.values)) {
    throw pluginError('config_invalid', {
      fieldErrors: [fieldError('body.values', 'values 必须是对象')],
    });
  }
  return {
    values: record.values as Record<string, unknown>,
    ...(record.restart === true ? { restart: true } : {}),
  };
}

function safeRestartError(err: unknown): { code: string; message: string } {
  const raw = (err as { extra?: { code?: unknown } })?.extra?.code;
  const code = typeof raw === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(raw) ? raw : 'internal';
  return { code, message: messageOfCategory(code) };
}

export async function savePluginConfig(
  ctx: ServiceContext,
  id: string,
  body: unknown,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof configView> & { restartError?: { code: string; message: string } }> {
  const parsed = validateConfigBody(body);
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    const current = ctx.getConfig(record);
    const merged = mergeConfigInput(record.manifest, current, parsed.values, true);
    if (merged.errors.length) {
      throw pluginError('config_invalid', { fieldErrors: merged.errors });
    }
    const next = { values: merged.values, secrets: merged.secrets };
    const diff = buildConfigDiff(current, next);
    ctx.saveConfig(record, next);
    updateHostPlugin(ctx.db, id, { updatedAt: nowIso(ctx) });
    ctx.audit.write(
      'plugin_host.config_update',
      id,
      {
        pluginId: id,
        version: versionOf(record),
        changedFields: diff,
        result: 'ok',
      },
      meta,
    );
    const view = configView(record.manifest, next);
    if (parsed.restart === true && record.enabled) {
      try {
        await ctx.runtime.restart(record);
        return view;
      } catch (err) {
        return { ...view, restartError: safeRestartError(err) };
      }
    }
    if (!parsed.restart && record.enabled && record.manifest.configReload === 'live') {
      await ctx.runtime.notifyConfigChanged(id);
    }
    return view;
  });
}

export async function updatePluginSettings(
  ctx: ServiceContext,
  id: string,
  body: unknown,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw pluginError('invalid_params', { message: '请求体不合法' });
  }
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (key !== 'autoUpdate' && key !== 'autoRestart') {
      throw pluginError('invalid_params', {
        fieldErrors: [fieldError(`body.${key}`, '不支持的字段')],
      });
    }
  }
  if (input.autoUpdate === undefined && input.autoRestart === undefined) {
    throw pluginError('invalid_params', { message: '至少提供一个设置项' });
  }
  if (input.autoUpdate !== undefined && typeof input.autoUpdate !== 'boolean') {
    throw pluginError('invalid_params', {
      fieldErrors: [fieldError('body.autoUpdate', '必须是布尔值')],
    });
  }
  if (input.autoRestart !== undefined && typeof input.autoRestart !== 'boolean') {
    throw pluginError('invalid_params', {
      fieldErrors: [fieldError('body.autoRestart', '必须是布尔值')],
    });
  }
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    if (input.autoUpdate === true && record.sourceKind !== 'git') {
      throw pluginError('unsupported', {
        message: '上传来源不支持自动更新',
        fieldErrors: [fieldError('body.autoUpdate', '上传来源不支持自动更新')],
      });
    }
    const changes: Record<string, unknown> = { updatedAt: nowIso(ctx) };
    const detail: Record<string, unknown> = {
      pluginId: id,
      version: versionOf(record),
      result: 'ok',
    };
    if (typeof input.autoUpdate === 'boolean') {
      changes.autoUpdate = input.autoUpdate;
      detail.autoUpdate = input.autoUpdate;
    }
    if (typeof input.autoRestart === 'boolean') {
      changes.autoRestart = input.autoRestart;
      detail.autoRestart = input.autoRestart;
    }
    updateHostPlugin(ctx.db, id, changes);
    ctx.audit.write('plugin_host.settings_update', id, detail, meta);
    return getDetail(ctx, id);
  });
}

/**
 * 设置插件自定义显示名（AC-01/03/04/07）：null/去空白空串 = 清空恢复默认；
 * 仅在值实际变化时写库并写一条 `plugin_host.display_name_update` 审计（旧/新值留痕）；
 * 同值提交返回成功且不写审计、不改行。改名不触碰进程与运行状态。
 */
export async function updatePluginDisplayName(
  ctx: ServiceContext,
  id: string,
  body: unknown,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  const parsed = normalizeDisplayNameInput(body);
  return ctx.runtime.runExclusive(id, async () => {
    const record = requireRecord(ctx, id);
    if (parsed.value === record.displayName) return getDetail(ctx, id);
    const changes: Record<string, unknown> = { displayName: parsed.value };
    if (parsed.value !== null) changes.updatedAt = nowIso(ctx);
    updateHostPlugin(ctx.db, id, changes);
    ctx.audit.write(
      'plugin_host.display_name_update',
      id,
      {
        pluginId: id,
        version: versionOf(record),
        cleared: parsed.value === null,
        ...(record.displayName !== null ? { previousDisplayName: record.displayName } : {}),
        ...(parsed.value !== null ? { displayName: parsed.value } : {}),
        result: 'ok',
      },
      meta,
    );
    return getDetail(ctx, id);
  });
}
