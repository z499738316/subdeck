// 通知渠道公开投影/审计状态（S6-6b-1 自 src/notifications.js 搬入）。
// 掩码与 targetRaw/tokenRaw 等审计字段的暴露面保持 base：审计字段仅供比较，不序列化。
import { db } from '../../../db.js';
import { BARK_LEVELS } from './shared-deps.js';
import {
  channelAllowPrivate,
  fixedTarget,
  hasSecret,
  isSupportedType,
  maskChannelTarget,
  parseConfig,
  parseEvents,
} from './channel-utils.js';
import { LEGACY_TYPE_LABEL, TYPE_LABELS } from './constants.js';

export function publicChannel(row) {
  if (!row) return null;
  const config = parseConfig(row);
  const events = parseEvents(row.events);
  const legacy = !isSupportedType(row.type);
  const configAvailable = Boolean(config);
  let meta = {};
  if (config && row.type === 'webhook') {
    meta = {
      headerName: String(config.headerName || ''),
      hasSigningSecret: Boolean(config.signingSecret),
      hasHeaderValue: Boolean(config.headerValue),
    };
  } else if (config && row.type === 'ntfy') {
    const priority = Number(config.priority);
    meta = {
      priority: Number.isInteger(priority) && priority >= 1 && priority <= 5 ? priority : 3,
      tags: Array.isArray(config.tags)
        ? config.tags.slice(0, 10).map((tag) => String(tag).slice(0, 32))
        : [],
    };
  } else if (config && row.type === 'bark') {
    meta = {
      group: String(config.group || '').slice(0, 64),
      sound: String(config.sound || '').slice(0, 64),
      level: BARK_LEVELS.includes(config.level) ? config.level : 'active',
    };
  } else if (config && row.type === 'gotify') {
    const priority = Number(config.priority);
    meta = {
      priority: Number.isInteger(priority) && priority >= 0 && priority <= 10 ? priority : 5,
    };
  }
  return {
    id: Number(row.id),
    name: row.name,
    type: row.type,
    typeLabel: legacy ? LEGACY_TYPE_LABEL : TYPE_LABELS[row.type] || row.type,
    legacy,
    sendable: !legacy && configAvailable,
    enabled: legacy ? false : Boolean(row.enabled),
    events,
    allowPrivate: legacy ? false : channelAllowPrivate(row.type, row.allow_private, config),
    configAvailable,
    maskedTarget: config ? fixedTarget(row.type, config) || maskChannelTarget(config) : '',
    hasSecret: !legacy && hasSecret(row.type, config),
    meta,
    lastTestAt: row.last_test_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listChannels() {
  const rows = db.prepare('SELECT * FROM notification_channels ORDER BY id ASC').all();
  return rows.map(publicChannel);
}

export function getChannel(id) {
  const row = db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(Number(id));
  return row ? publicChannel(row) : null;
}

export function getChannelRow(id) {
  return db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(Number(id)) || null;
}

/**
 * 审计专用状态：安全展示值 + 仅用于比较的原始秘密字段。
 * 调用方只能把 mask/状态交给 audit-detail；targetRaw/tokenRaw 等绝不可序列化。
 */
export function channelAuditState(idOrRow) {
  const row = idOrRow && typeof idOrRow === 'object' ? idOrRow : getChannelRow(idOrRow);
  if (!row) return null;
  const config = parseConfig(row);
  const type = String(row.type || '');
  const headerName = config && type === 'webhook' ? String(config.headerName || '').trim() : '';
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    type,
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    allowPrivate: channelAllowPrivate(type, row.allow_private, config),
    configAvailable: Boolean(config),
    targetMask: config ? fixedTarget(type, config) || maskChannelTarget(config) : '',
    targetRaw: config && typeof config.url === 'string' ? config.url : '',
    headerName,
    headerValueRaw:
      config && type === 'webhook' && typeof config.headerValue === 'string'
        ? config.headerValue
        : '',
    tokenRaw: config && type === 'pushplus' && typeof config.token === 'string' ? config.token : '',
    signingSecretRaw:
      config && type === 'webhook' && typeof config.signingSecret === 'string'
        ? config.signingSecret
        : '',
    // 仅用于审计比较的秘密原文，绝不序列化到接口/日志。
    ntfyTokenRaw: config && type === 'ntfy' && typeof config.token === 'string' ? config.token : '',
    barkKeyRaw: config && type === 'bark' && typeof config.key === 'string' ? config.key : '',
    gotifyTokenRaw:
      config && type === 'gotify' && typeof config.token === 'string' ? config.token : '',
  };
}
