// 通知渠道 CRUD（S6-6b-1 自 src/notifications.js 搬入）。
import { db } from '../../../db.js';
import { encryptSecret } from '../../../infra/crypto.js';
import { HttpError } from '../../../errors.js';
import {
  clampText,
  isOfficialChannelHost,
  isSupportedType,
  nowIso,
  parseConfig,
  parseEvents,
} from './channel-utils.js';
import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_MAX_CHANNELS,
  RESERVED_WEBHOOK_HEADERS,
} from './constants.js';
import { getChannel, getChannelRow } from './public-channel.js';
import { normalizeChannelFields } from './shared-deps.js';

const NOTIFY_NORMALIZE_DEPS = Object.freeze({
  NOTIFICATION_EVENTS,
  clampText,
  isOfficialChannelHost,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});

export function normalizeChannelInput(input = {}, existing = null) {
  return normalizeChannelFields(input, existing, NOTIFY_NORMALIZE_DEPS);
}

function assertUniqueName(name, excludeId = null) {
  const row = db.prepare('SELECT id FROM notification_channels WHERE name = ?').get(name);
  if (row && Number(row.id) !== Number(excludeId)) {
    throw new HttpError(409, '渠道名称已存在');
  }
}

function assertChannelLimit() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM notification_channels').get();
  if (Number(count) >= NOTIFICATION_MAX_CHANNELS) {
    throw new HttpError(400, `最多只能配置 ${NOTIFICATION_MAX_CHANNELS} 个通知渠道`);
  }
}

export function createChannel(input = {}) {
  assertChannelLimit();
  const { errors, value } = normalizeChannelInput(input, null);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  assertUniqueName(value.name);
  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO notification_channels
        (name, type, enabled, events, allow_private, config_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      value.name,
      value.type,
      value.enabled ? 1 : 0,
      JSON.stringify(value.events),
      value.allowPrivate ? 1 : 0,
      encryptSecret(JSON.stringify(value.config)),
      now,
      now,
    );
  return getChannel(result.lastInsertRowid);
}

export function updateChannel(id, input = {}) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  const existingConfig = parseConfig(row);
  const existing = {
    type: row.type,
    name: row.name,
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    allowPrivate: Boolean(row.allow_private),
    config: existingConfig,
  };
  // 旧配置无法解密时，要求重新填写必填项；否则沿用可用的旧配置。
  const { errors, value } = normalizeChannelInput(input, existing);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  assertUniqueName(value.name, row.id);
  db.prepare(
    `UPDATE notification_channels
        SET name = ?, type = ?, enabled = ?, events = ?, allow_private = ?,
            config_encrypted = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    value.name,
    value.type,
    value.enabled ? 1 : 0,
    JSON.stringify(value.events),
    value.allowPrivate ? 1 : 0,
    encryptSecret(JSON.stringify(value.config)),
    nowIso(),
    Number(row.id),
  );
  return getChannel(row.id);
}

export function setChannelEnabled(id, enabled) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  if (!isSupportedType(row.type)) {
    throw new HttpError(400, '旧类型渠道不可启用，请先转换类型或删除');
  }
  db.prepare('UPDATE notification_channels SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    nowIso(),
    Number(row.id),
  );
  return getChannel(row.id);
}

export function deleteChannel(id) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  db.prepare('DELETE FROM notification_channels WHERE id = ?').run(Number(row.id));
  // 历史发送记录保留（channel_id 不再有外键约束）。
  return true;
}
