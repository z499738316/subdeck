/*
 * 服务监控管理 API（全部 authRoute，由路由表保证会话鉴权）。
 * 列表/详情只返回目标摘要；完整目标仅 POST /:id/target 解密并写审计；
 * service_monitors 中的目标与摘要都是密文。创建/恢复/改类型或目标后 poke 调度器。
 */
import crypto from 'node:crypto';
import { HttpError } from '../../errors.js';
import {
  assertSecretKeyAvailable,
  decryptSecret,
  encryptSecret,
  maskSecret,
  randomBase62,
} from '../../infra/crypto.js';
import {
  assertCanEncrypt,
  buildMonitorItem,
  buildMonitorsSummary,
  createRowInput,
  decryptExistingTarget,
  lastNotificationOf,
  nameKeyOf,
  notifyMissing,
  nowIso,
  resolveNewTarget,
  statusPageState,
} from './index.js';
import { ensurePingCapability, getPingCapability } from './probe-ping.js';
import { pokeMonitor } from './scheduler.js';
import * as store from './store.js';
import { validateGroup, validateMonitorOptions, validateName, validateType } from './validation.js';

const MAX_MONITORS = 50;

function safeAudit(req, audit, action, info) {
  if (typeof audit === 'function') audit(req, action, info);
}

function monitorOr404(id) {
  const row = store.getMonitorRow(id);
  if (!row) throw new HttpError(404, '监控项不存在');
  return row;
}

function assertNameAvailable(name, excludeId = null) {
  const existing = store.findMonitorByNameKey(nameKeyOf(name));
  if (existing && Number(existing.id) !== Number(excludeId)) {
    throw new HttpError(409, '监控名称已存在（不区分大小写）');
  }
}

async function listMonitors(req, res, ctx) {
  const rows = store.listMonitorRows();
  if (!getPingCapability().checked) void ensurePingCapability().catch(() => {});
  ctx.sendJson(res, 200, {
    monitors: rows.map((row) => buildMonitorItem(row)),
    summary: buildMonitorsSummary(rows),
    pingSupported: Boolean(getPingCapability().supported),
    notifyMissing: notifyMissing(rows),
    statusPage: statusPageState(),
  });
}

function assertBooleanField(value, field) {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, `${field} 必须是布尔值`, { errors: [`${field} 必须是布尔值`] });
  }
}

async function createMonitor(req, res, ctx) {
  const body = await ctx.readJson(req);
  // enabled 严格布尔：非布尔 400，且在任何落库/审计之前拒绝；缺省仍按启用。
  if (body.enabled !== undefined) assertBooleanField(body.enabled, 'enabled');
  const name = validateName(body.name);
  if (name.error) throw new HttpError(400, name.error);
  const group = validateGroup(body.group);
  if (group.error) throw new HttpError(400, group.error);
  const type = validateType(body.type);
  if (type.error) throw new HttpError(400, type.error);
  const options = validateMonitorOptions(body);
  if (options.errors.length)
    throw new HttpError(400, options.errors[0], { errors: options.errors });
  if (store.countMonitors() >= MAX_MONITORS) {
    throw new HttpError(400, `最多只能创建 ${MAX_MONITORS} 个监控项`);
  }
  assertNameAvailable(name.value);
  const resolved = await resolveNewTarget(type.value, body.target);
  const enabled = body.enabled === undefined ? true : body.enabled;
  const row = createRowInput({
    name: name.value,
    group: group.value,
    type: type.value,
    options: options.value,
    canonical: resolved.canonical,
    summary: resolved.summary,
    enabled,
    // 仅布尔 true 视为开启；缺省/其他值都按关闭处理（2.10.1）。
    notifyEnabled: body.notifyEnabled === true,
  });
  const id = store.insertMonitorRow(row);
  pokeMonitor(id);
  safeAudit(req, ctx.audit, 'monitor.create', {
    targetType: 'monitor',
    targetId: id,
    targetName: name.value,
    detail: {
      type: type.value,
      intervalSeconds: options.value.intervalSeconds,
      timeoutSeconds: options.value.timeoutSeconds,
      retries: options.value.retries,
      enabled,
    },
  });
  ctx.sendJson(res, 201, { monitor: buildMonitorItem(store.getMonitorRow(id)) });
}

function collectFieldChanges(body, row) {
  // enabled 严格布尔：与 notifyEnabled 一致，非布尔在任何写库/审计之前 400；
  // 缺省不改变（实际应用见 applyEnabledChange）。
  if (body.enabled !== undefined) assertBooleanField(body.enabled, 'enabled');
  const changes = {};
  if (body.name !== undefined) {
    const name = validateName(body.name);
    if (name.error) throw new HttpError(400, name.error);
    assertNameAvailable(name.value, row.id);
    changes.name = name.value;
    changes.name_key = nameKeyOf(name.value);
  }
  if (body.group !== undefined) {
    const group = validateGroup(body.group);
    if (group.error) throw new HttpError(400, group.error);
    changes.group_name = group.value;
  }
  const options = validateMonitorOptions(body, { partial: true });
  if (options.errors.length) {
    throw new HttpError(400, options.errors[0], { errors: options.errors });
  }
  if (options.value.intervalSeconds !== undefined) {
    changes.interval_seconds = options.value.intervalSeconds;
  }
  if (options.value.timeoutSeconds !== undefined)
    changes.timeout_seconds = options.value.timeoutSeconds;
  if (options.value.retries !== undefined) changes.retries = options.value.retries;
  if (options.value.method !== undefined) changes.method = options.value.method;
  if (options.value.expectedStatus !== undefined) {
    changes.expected_status = options.value.expectedStatus;
  }
  if (body.notifyEnabled !== undefined) {
    // 与 POST 的“仅布尔 true 开启”口径区分：编辑接口不猜真值，非布尔直接 400，
    // 且在写库前拒绝，避免 "false" 被写成 1 或与同请求其他字段部分落库。
    assertBooleanField(body.notifyEnabled, 'notifyEnabled');
    changes.notify_enabled = body.notifyEnabled ? 1 : 0;
  }
  return changes;
}

async function prepareTargetChange(body, row) {
  const typeResult = body.type === undefined ? null : validateType(body.type);
  if (typeResult?.error) throw new HttpError(400, typeResult.error);
  const nextType = typeResult ? typeResult.value : row.type;
  const changing = (body.type !== undefined && nextType !== row.type) || body.target !== undefined;
  if (!changing) return null;
  if (body.confirmTargetChange !== true) {
    throw new HttpError(409, '修改类型或目标会清空历史心跳，需确认后重试');
  }
  const rawTarget = body.target !== undefined ? String(body.target) : decryptExistingTarget(row);
  const resolved = await resolveNewTarget(nextType, rawTarget);
  const cipher = store.encryptTargetFields(resolved.canonical, resolved.summary);
  return {
    type: nextType,
    targetCipher: cipher.targetCipher,
    targetSummaryCipher: cipher.targetSummaryCipher,
  };
}

function applyEnabledChange(body, row) {
  if (body.enabled === undefined) return false;
  // collectFieldChanges 已保证此处为布尔；不再按 JS 真值猜测。
  const enabled = body.enabled;
  if (enabled === Boolean(row.enabled)) return false;
  store.setMonitorEnabled(row.id, enabled, {
    status: enabled ? 'pending' : 'paused',
    nowIso: nowIso(),
  });
  return true;
}

async function updateMonitor(req, res, ctx, params) {
  const row = monitorOr404(params[0]);
  const body = await ctx.readJson(req);
  const changes = collectFieldChanges(body, row);
  const targetChange = await prepareTargetChange(body, row);
  if (targetChange) {
    store.replaceMonitorTargetTx(row.id, { ...targetChange, nowIso: nowIso() });
  }
  if (Object.keys(changes).length > 0) store.updateMonitorRow(row.id, changes);
  const enabledChanged = applyEnabledChange(body, row);
  if (targetChange || enabledChanged) pokeMonitor(row.id);
  safeAudit(req, ctx.audit, 'monitor.update', {
    targetType: 'monitor',
    targetId: row.id,
    targetName: changes.name || row.name,
    detail: {
      fields: [
        ...Object.keys(changes),
        ...(targetChange ? ['type', 'target'] : []),
        ...(enabledChanged ? ['enabled'] : []),
      ],
    },
  });
  ctx.sendJson(res, 200, { monitor: buildMonitorItem(store.getMonitorRow(row.id)) });
}

async function detailMonitor(req, res, ctx, params) {
  const row = monitorOr404(params[0]);
  ctx.sendJson(res, 200, {
    monitor: buildMonitorItem(row),
    chart: store.chartSeries(row.id, Date.now()),
    lastNotification: lastNotificationOf(row),
  });
}

async function deleteMonitor(req, res, ctx, params) {
  const row = monitorOr404(params[0]);
  const body = await ctx.readJson(req);
  const confirmName = typeof body.confirmName === 'string' ? body.confirmName : '';
  if (confirmName !== row.name) throw new HttpError(400, '名称不一致，未删除监控项');
  store.deleteMonitorRow(row.id);
  safeAudit(req, ctx.audit, 'monitor.delete', {
    targetType: 'monitor',
    targetId: row.id,
    targetName: row.name,
    detail: { type: row.type },
  });
  ctx.sendJson(res, 200, { ok: true });
}

async function pauseMonitor(req, res, ctx, params) {
  const row = monitorOr404(params[0]);
  if (row.enabled) {
    store.setMonitorEnabled(row.id, false, { status: 'paused', nowIso: nowIso() });
  }
  safeAudit(req, ctx.audit, 'monitor.pause', {
    targetType: 'monitor',
    targetId: row.id,
    targetName: row.name,
  });
  ctx.sendJson(res, 200, { ok: true });
}

async function resumeMonitor(req, res, ctx, params) {
  const row = monitorOr404(params[0]);
  if (!row.enabled) {
    store.setMonitorEnabled(row.id, true, { status: 'pending', nowIso: nowIso() });
  }
  pokeMonitor(row.id);
  safeAudit(req, ctx.audit, 'monitor.resume', {
    targetType: 'monitor',
    targetId: row.id,
    targetName: row.name,
  });
  ctx.sendJson(res, 200, { ok: true });
}

async function viewMonitorTarget(req, res, ctx, params) {
  const row = monitorOr404(params[0]);
  const target = decryptExistingTarget(row);
  safeAudit(req, ctx.audit, 'monitor.target.view', {
    targetType: 'monitor',
    targetId: row.id,
    targetName: row.name,
    detail: { type: row.type },
  });
  ctx.sendJson(res, 200, { target });
}

function generateSlug(existing) {
  let slug;
  do {
    slug = `sp-${crypto.randomBytes(16).toString('hex')}`;
  } while (slug === existing);
  return slug;
}

function generateStatusToken() {
  return `spt_${randomBase62(32)}`;
}

function saveStatusToken(token) {
  assertCanEncrypt();
  store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.tokenCipher, encryptSecret(token));
  store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.tokenHint, maskSecret(token));
}

async function getStatusPage(req, res, ctx) {
  ctx.sendJson(res, 200, statusPageState());
}

async function updateStatusPage(req, res, ctx) {
  const body = await ctx.readJson(req);
  const current = store.readStatusPageSettings();
  const enabled = body.enabled === undefined ? current.enabled : Boolean(body.enabled);
  const tokenRequired =
    body.tokenRequired === undefined ? current.tokenRequired : Boolean(body.tokenRequired);
  // 关闭后重新启用视为凭据重新签发：重置 slug 并轮换已有 token，旧分享链接不复活（C-11）。
  const reenabling = enabled && !current.enabled;
  let slug = current.slug;
  let tokenCipher = current.tokenCipher;
  let tokenHint = current.tokenHint;
  if (enabled && (!slug || reenabling)) slug = generateSlug(slug);
  if ((tokenRequired && !tokenCipher) || (reenabling && tokenCipher)) {
    // 先完成加密再写设置：secret.key 缺失/不匹配时整体返回 503，不留下半套凭据。
    assertCanEncrypt();
    const token = generateStatusToken();
    tokenCipher = encryptSecret(token);
    tokenHint = maskSecret(token);
  }
  if (slug !== current.slug) store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.slug, slug);
  if (tokenCipher !== current.tokenCipher) {
    store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.tokenCipher, tokenCipher);
    store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.tokenHint, tokenHint);
  }
  store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.enabled, enabled ? '1' : '0');
  store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.tokenRequired, tokenRequired ? '1' : '0');
  safeAudit(req, ctx.audit, 'monitor.status_page.update', {
    targetType: 'monitor',
    detail: {
      enabled,
      tokenRequired,
      ...(reenabling ? { resetSlug: true, rotatedToken: Boolean(current.tokenCipher) } : {}),
    },
  });
  ctx.sendJson(res, 200, statusPageState());
}

async function viewStatusPageToken(req, res, ctx) {
  const settings = store.readStatusPageSettings();
  if (!settings.tokenCipher) throw new HttpError(400, '状态页 Token 未启用');
  let token;
  try {
    assertSecretKeyAvailable();
    token = decryptSecret(settings.tokenCipher);
  } catch {
    token = null;
  }
  if (!token) {
    throw new HttpError(
      503,
      '本地密钥 secret.key 缺失或不可用，无法读取状态页 Token；请恢复备份后重试',
    );
  }
  safeAudit(req, ctx.audit, 'monitor.status_page.token.view', {
    targetType: 'monitor',
    detail: {},
  });
  ctx.sendJson(res, 200, { token });
}

async function rotateStatusPageToken(req, res, ctx) {
  saveStatusToken(generateStatusToken());
  safeAudit(req, ctx.audit, 'monitor.status_page.rotate', {
    targetType: 'monitor',
    detail: {},
  });
  ctx.sendJson(res, 200, statusPageState());
}

async function resetStatusPageSlug(req, res, ctx) {
  const settings = store.readStatusPageSettings();
  store.writeStatusPageSetting(store.STATUS_PAGE_KEYS.slug, generateSlug(settings.slug));
  safeAudit(req, ctx.audit, 'monitor.status_page.reset', {
    targetType: 'monitor',
    detail: {},
  });
  ctx.sendJson(res, 200, statusPageState());
}

/**
 * handler 工厂：依赖由组装根注入（sendJson/readJson/audit），
 * 路由表保证全部为 authRoute；固定路径在 :id 之前注册。
 */
export function createMonitorHandlers(deps = {}) {
  const ctx = { sendJson: deps.sendJson, readJson: deps.readJson, audit: deps.audit };
  const wrap =
    (handler) =>
    (req, res, route = {}) =>
      handler(req, res, ctx, route.params || []);
  return {
    handleListMonitors: wrap(listMonitors),
    handleCreateMonitor: wrap(createMonitor),
    handleMonitorDetail: wrap(detailMonitor),
    handleUpdateMonitor: wrap(updateMonitor),
    handleDeleteMonitor: wrap(deleteMonitor),
    handlePauseMonitor: wrap(pauseMonitor),
    handleResumeMonitor: wrap(resumeMonitor),
    handleViewMonitorTarget: wrap(viewMonitorTarget),
    handleGetStatusPage: wrap(getStatusPage),
    handleUpdateStatusPage: wrap(updateStatusPage),
    handleViewStatusPageToken: wrap(viewStatusPageToken),
    handleRotateStatusPageToken: wrap(rotateStatusPageToken),
    handleResetStatusPageSlug: wrap(resetStatusPageSlug),
  };
}
