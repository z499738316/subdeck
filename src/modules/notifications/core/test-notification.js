// 测试通知（S6-6b-1 自 src/notifications.js 搬入）。
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { isSupportedType, nowIso, parseConfig, parseEvents } from './channel-utils.js';
import { recordDelivery } from './deliveries.js';
import { deliverOnce } from './dispatch.js';
import { getChannelRow } from './public-channel.js';
import { normalizeChannelInput } from './channels.js';
import { ERROR_MESSAGES, errorReason } from './shared-deps.js';

export const TEST_NOTIFICATION_PAYLOAD = {
  eventType: 'test',
  objectName: '',
  title: '订阅控制台（Sub-Deck）· 测试通知',
  message: '这是一条来自订阅控制台（Sub-Deck）的测试通知。测试只尝试 1 次，最长 10 秒。',
};

function buildTestChannelFromInput(input, existingRow) {
  const existingConfig = existingRow ? parseConfig(existingRow) : null;
  const existing = existingRow
    ? {
        type: existingRow.type,
        name: existingRow.name,
        enabled: Boolean(existingRow.enabled),
        events: parseEvents(existingRow.events),
        allowPrivate: Boolean(existingRow.allow_private),
        config: existingConfig,
      }
    : null;
  const { errors, value } = normalizeChannelInput(input, existing);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  return {
    id: existingRow ? Number(existingRow.id) : null,
    name: value.name,
    type: value.type,
    allowPrivate: value.allowPrivate,
    config: value.config,
    unsaved: !existingRow,
  };
}

function testSuccessMessage(type) {
  return type === 'pushplus' ? '测试通知已提交至 PushPlus，请在微信中确认' : '测试通知已发送';
}

async function runTest(channel, { unsaved }) {
  const started = Date.now();
  const result = await deliverOnce({ channel, payload: TEST_NOTIFICATION_PAYLOAD });
  const channelName = unsaved ? `${channel.name}（未保存）` : channel.name;
  const deliveryId = recordDelivery({
    eventType: 'test',
    objectName: '',
    channelId: channel.id,
    channelName,
    result: result.ok ? 'success' : 'failed',
    reason: result.ok ? '' : result.message || errorReason(result.kind, { status: result.status }),
    attempts: 1,
    durationMs: Date.now() - started,
  });
  if (channel.id) {
    db.prepare('UPDATE notification_channels SET last_test_at = ? WHERE id = ?').run(
      nowIso(),
      channel.id,
    );
  }
  return {
    ok: result.ok,
    kind: result.kind,
    status: result.status,
    message: result.ok ? testSuccessMessage(channel.type) : `测试失败：${result.message}`,
    errorKind: result.kind,
    durationMs: Date.now() - started,
    deliveryId,
  };
}

/** 测试已保存渠道：绕过启停、事件订阅与去重，只尝试 1 次。 */
export async function testSavedChannel(id) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  if (!isSupportedType(row.type)) {
    throw new HttpError(400, '该通知渠道类型已下线，无法发送测试');
  }
  const config = parseConfig(row);
  if (!config) {
    const deliveryId = recordDelivery({
      eventType: 'test',
      objectName: '',
      channelId: row.id,
      channelName: row.name,
      result: 'failed',
      reason: ERROR_MESSAGES.secret_unavailable,
    });
    return {
      ok: false,
      kind: 'secret_unavailable',
      status: 0,
      message: `测试失败：${ERROR_MESSAGES.secret_unavailable}`,
      errorKind: 'secret_unavailable',
      durationMs: 0,
      deliveryId,
    };
  }
  return runTest(
    {
      id: Number(row.id),
      name: row.name,
      type: row.type,
      allowPrivate: Boolean(row.allow_private),
      config,
    },
    { unsaved: false },
  );
}

/** 测试草稿渠道：表单未保存时也可测试；编辑时留空的字段取已保存值。 */
export async function testDraftChannel(input = {}) {
  const id =
    input.id === undefined || input.id === null || input.id === '' ? null : Number(input.id);
  const existingRow = id ? getChannelRow(id) : null;
  if (id && !existingRow) throw new HttpError(404, '通知渠道不存在');
  const requestedType =
    input.type === undefined || input.type === null ? '' : String(input.type).trim();
  if (
    (requestedType && !isSupportedType(requestedType)) ||
    (!requestedType && existingRow && !isSupportedType(existingRow.type))
  ) {
    throw new HttpError(400, '该通知渠道类型已下线，无法发送测试');
  }
  const channel = buildTestChannelFromInput(input, existingRow);
  return runTest(channel, { unsaved: channel.unsaved });
}
