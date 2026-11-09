import { HttpError } from '../../errors.js';
import {
  channelAuditState,
  createChannel,
  deleteChannel,
  getChannel,
  listChannels,
  listDeliveries,
  setChannelEnabled,
  testDraftChannel,
  testSavedChannel,
  updateChannel,
} from '../../notifications.js';
import {
  notificationCreateAudit,
  notificationDeleteAudit,
  notificationToggleAudit,
  notificationUpdateAudit,
} from '../../audit-detail.js';

/*
 * D5 通知渠道 handler。
 * 加密、掩码、发送与审计详情构造都在 service / audit-detail 里完成，
 * 这里只负责参数解析、调用与响应；detail 中不会出现密钥明文。
 * 工厂按查询 / 增删改 / 启停 / 测试拆分，避免单个工厂超出门禁 60 行上限。
 */
export function createNotificationsHandlers(deps) {
  return {
    ...createNotificationChannelQueryHandlers(deps),
    ...createNotificationChannelCrudHandlers(deps),
    ...createNotificationChannelToggleHandlers(deps),
    ...createNotificationTestHandlers(deps),
  };
}

function createNotificationChannelQueryHandlers({ sendJson }) {
  async function handleListNotificationChannels(req, res) {
    sendJson(res, 200, { items: listChannels() });
  }

  async function handleListNotificationDeliveries(req, res, { query }) {
    sendJson(res, 200, listDeliveries({ limit: query?.get('limit') || 100 }));
  }

  return { handleListNotificationChannels, handleListNotificationDeliveries };
}

function createNotificationChannelCrudHandlers({ sendJson, readJson, audit }) {
  async function handleCreateNotificationChannel(req, res) {
    const body = await readJson(req);
    const channel = createChannel(body);
    audit(req, 'notification.create', {
      targetType: 'notification_channel',
      targetId: channel.id,
      targetName: channel.name,
      detail: notificationCreateAudit(channelAuditState(channel.id)),
    });
    sendJson(res, 201, { channel });
  }

  async function handleUpdateNotificationChannel(req, res, { params }) {
    const id = Number(params[0]);
    const before = channelAuditState(id);
    const channel = updateChannel(id, await readJson(req));
    audit(req, 'notification.update', {
      targetType: 'notification_channel',
      targetId: channel.id,
      targetName: channel.name,
      detail: notificationUpdateAudit(before, channelAuditState(channel.id)),
    });
    sendJson(res, 200, { channel });
  }

  async function handleDeleteNotificationChannel(req, res, { params }) {
    const id = Number(params[0]);
    const before = channelAuditState(id);
    const channel = getChannel(id);
    deleteChannel(id);
    audit(req, 'notification.delete', {
      targetType: 'notification_channel',
      targetId: id,
      targetName: channel?.name || String(id),
      detail: notificationDeleteAudit(before),
    });
    sendJson(res, 200, { ok: true });
  }

  return {
    handleCreateNotificationChannel,
    handleUpdateNotificationChannel,
    handleDeleteNotificationChannel,
  };
}

function createNotificationChannelToggleHandlers({ sendJson, readJson, audit }) {
  async function handleSetNotificationChannelEnabled(req, res, { params }) {
    const id = Number(params[0]);
    const body = await readJson(req);
    if (typeof body.enabled !== 'boolean') {
      throw new HttpError(400, '启用状态必须是布尔值');
    }
    const before = channelAuditState(id);
    const channel = setChannelEnabled(id, body.enabled);
    audit(req, body.enabled ? 'notification.enable' : 'notification.disable', {
      targetType: 'notification_channel',
      targetId: channel.id,
      targetName: channel.name,
      detail: notificationToggleAudit(before, channelAuditState(channel.id)),
    });
    sendJson(res, 200, { channel });
  }

  return { handleSetNotificationChannelEnabled };
}

function createNotificationTestHandlers({ sendJson, readJson, audit }) {
  async function handleTestNotificationChannel(req, res, { params }) {
    const id = Number(params[0]);
    const channel = getChannel(id);
    const result = await testSavedChannel(id);
    audit(req, 'notification.test', {
      targetType: 'notification_channel',
      targetId: id,
      targetName: channel?.name || String(id),
      detail: { ok: result.ok, errorKind: result.errorKind || '' },
    });
    sendJson(res, 200, { result });
  }

  async function handleTestNotificationDraft(req, res) {
    const body = await readJson(req);
    const result = await testDraftChannel(body);
    audit(req, 'notification.test', {
      targetType: 'notification_channel',
      targetId:
        body.id === undefined || body.id === null || body.id === '' ? null : Number(body.id),
      targetName: String(body.name || '未保存渠道').slice(0, 100),
      detail: { ok: result.ok, errorKind: result.errorKind || '', unsaved: true },
    });
    sendJson(res, 200, { result });
  }

  return { handleTestNotificationChannel, handleTestNotificationDraft };
}
